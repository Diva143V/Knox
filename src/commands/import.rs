use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

use crate::core::error::{KnoxError, KnoxResult};
use crate::ingest::graphify::{CodeGraphImporter, GraphifyJsonAdapter};
use crate::ingest::treesitter::TreeSitterAdapter;
use crate::storage::store::{ImportReceipt, KnoxStore};

/// Install hint shown when the local `graphify` CLI is not found.
pub const GRAPHIFY_INSTALL_HINT: &str = "Install with `uv tool install graphify` (or `pip install graphify`), or run `knox scan --code` for native Rust tree-sitter indexing.";

/// Discovery status for a locally installed `graphify` CLI binary.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GraphifyStatus {
    pub found: bool,
    pub path: Option<String>,
    pub install_hint: String,
}

/// Searches `PATH` and standard user bin directories for a local `graphify` executable.
pub fn detect_local_graphify() -> GraphifyStatus {
    let candidates = graphify_candidate_paths();
    for candidate in candidates {
        if candidate.is_file() {
            return GraphifyStatus {
                found: true,
                path: Some(candidate.display().to_string()),
                install_hint: GRAPHIFY_INSTALL_HINT.to_string(),
            };
        }
    }
    if Command::new("graphify")
        .arg("--help")
        .output()
        .is_ok_and(|out| out.status.success())
    {
        return GraphifyStatus {
            found: true,
            path: Some("graphify".to_string()),
            install_hint: GRAPHIFY_INSTALL_HINT.to_string(),
        };
    }
    GraphifyStatus {
        found: false,
        path: None,
        install_hint: GRAPHIFY_INSTALL_HINT.to_string(),
    }
}

fn graphify_candidate_paths() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    let exe_name = if cfg!(windows) {
        "graphify.exe"
    } else {
        "graphify"
    };
    if let Some(path_env) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_env) {
            paths.push(dir.join(exe_name));
        }
    }
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        paths.push(
            PathBuf::from(home)
                .join(".local")
                .join("bin")
                .join(exe_name),
        );
    }
    paths
}

/// Options controlling a debounced `graphify update` run and import.
pub struct GraphifyRunOpts<'a> {
    pub repo_root: &'a Path,
    pub project: &'a str,
    pub previous_keys: &'a HashSet<String>,
    pub lock_path: &'a Path,
    pub debounce: Duration,
    pub force: bool,
    pub no_cluster: bool,
}

/// Runs `graphify update` when not debounced and imports the resulting `graph.json` into `store`.
pub fn run_and_import_graphify(
    store: &dyn KnoxStore,
    opts: GraphifyRunOpts<'_>,
) -> KnoxResult<Option<ImportReceipt>> {
    let Some(_guard) = HookDebounceGuard::try_acquire(opts.lock_path, opts.debounce)? else {
        return Ok(None);
    };
    let status = detect_local_graphify();
    if !status.found {
        return Err(KnoxError::InvalidInput(format!(
            "Local graphify CLI not found. {GRAPHIFY_INSTALL_HINT}"
        )));
    }
    let bin = status.path.unwrap_or_else(|| "graphify".to_string());
    let mut cmd = Command::new(bin);
    cmd.arg("update").arg(opts.repo_root);
    if opts.force {
        cmd.arg("--force");
    }
    if opts.no_cluster {
        cmd.arg("--no-cluster");
    }
    let output = cmd.output().map_err(|e| {
        KnoxError::Io(std::io::Error::other(format!(
            "Failed to run graphify: {e}"
        )))
    })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        return Err(KnoxError::InvalidInput(format!(
            "graphify update failed ({}): {} {}",
            output.status,
            stderr.trim(),
            stdout.trim()
        )));
    }
    let graph_json = opts.repo_root.join("graphify-out").join("graph.json");
    if !graph_json.is_file() {
        return Err(KnoxError::InvalidInput(format!(
            "Expected graphify output at {} after running `graphify update`",
            graph_json.display()
        )));
    }
    import_graphify_file(store, &graph_json, opts.project, opts.previous_keys).map(Some)
}

/// Imports a `graphify-out/graph.json` file into the code layer of `store`.
pub fn import_graphify_file(
    store: &dyn KnoxStore,
    graph_json_path: &Path,
    project: &str,
    previous_keys: &HashSet<String>,
) -> KnoxResult<ImportReceipt> {
    let importer = GraphifyJsonAdapter::new();
    let delta = importer.load_delta(graph_json_path, project, previous_keys)?;
    store.import_code_graph(delta)
}

/// Scans `repo_root` with the native Rust tree-sitter adapter and imports the delta into `store`.
pub fn scan_code_repo(
    store: &dyn KnoxStore,
    repo_root: &Path,
    project: &str,
    previous_keys: &HashSet<String>,
    use_label_propagation: bool,
) -> KnoxResult<ImportReceipt> {
    let importer = TreeSitterAdapter::new().with_label_propagation(use_label_propagation);
    let delta = importer.load_delta(repo_root, project, previous_keys)?;
    store.import_code_graph(delta)
}

/// File-backed lock and debounce guard used to throttle post-commit code scans.
pub struct HookDebounceGuard {
    lock_path: std::path::PathBuf,
    acquired: bool,
}

impl HookDebounceGuard {
    /// Attempts to acquire the lock file if at least `debounce` has elapsed since the previous run.
    pub fn try_acquire(lock_path: &Path, debounce: Duration) -> KnoxResult<Option<Self>> {
        if let Some(parent) = lock_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let stamp_path = lock_path.with_extension("last_run");
        if let Ok(meta) = fs::metadata(&stamp_path)
            && let Ok(modified) = meta.modified()
            && let Ok(elapsed) = SystemTime::now().duration_since(modified)
            && elapsed < debounce
        {
            return Ok(None);
        }
        let mut file = match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(lock_path)
        {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Ok(None),
            Err(e) => return Err(KnoxError::Io(e)),
        };
        if let Err(e) = writeln!(file, "{}", std::process::id()) {
            tracing::warn!(path = %lock_path.display(), error = %e, "failed to write hook lock pid");
        }
        let mut stamp = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&stamp_path)?;
        if let Err(e) = writeln!(stamp, "{}", std::process::id()) {
            tracing::warn!(path = %stamp_path.display(), error = %e, "failed to write hook debounce stamp");
        }
        Ok(Some(Self {
            lock_path: lock_path.to_path_buf(),
            acquired: true,
        }))
    }
}

impl Drop for HookDebounceGuard {
    fn drop(&mut self) {
        if self.acquired
            && let Err(e) = fs::remove_file(&self.lock_path)
            && e.kind() != std::io::ErrorKind::NotFound
        {
            tracing::debug!(path = %self.lock_path.display(), error = %e, "failed to remove hook lock file");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::fake_store::FakeStore;
    use tempfile::tempdir;

    #[test]
    fn test_graphify_status_contains_install_hint() {
        let status = detect_local_graphify();
        assert!(status.install_hint.contains("uv tool install graphify"));
        assert!(status.install_hint.contains("knox scan --code"));
    }

    #[test]
    fn test_run_and_import_graphify_respects_debounce() {
        let dir = tempdir().unwrap();
        let lock_path = dir.path().join("graphify.lock");
        let guard = HookDebounceGuard::try_acquire(&lock_path, Duration::from_secs(60))
            .unwrap()
            .unwrap();
        drop(guard);

        let store = FakeStore::new();
        let prev = HashSet::new();
        let res = run_and_import_graphify(
            &store,
            GraphifyRunOpts {
                repo_root: dir.path(),
                project: "demo",
                previous_keys: &prev,
                lock_path: &lock_path,
                debounce: Duration::from_secs(60),
                force: false,
                no_cluster: false,
            },
        )
        .unwrap();
        assert!(res.is_none());
    }
}
