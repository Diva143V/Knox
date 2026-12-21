use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::time::{Duration, SystemTime};

use crate::core::error::{KnoxError, KnoxResult};
use crate::ingest::graphify::{CodeGraphImporter, GraphifyJsonAdapter};
use crate::storage::store::{ImportReceipt, KnoxStore};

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

pub struct HookDebounceGuard {
    lock_path: std::path::PathBuf,
    acquired: bool,
}

impl HookDebounceGuard {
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
        let _ = writeln!(file, "{}", std::process::id());
        let mut stamp = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&stamp_path)?;
        let _ = writeln!(stamp, "{}", std::process::id());
        Ok(Some(Self {
            lock_path: lock_path.to_path_buf(),
            acquired: true,
        }))
    }
}

impl Drop for HookDebounceGuard {
    fn drop(&mut self) {
        if self.acquired {
            let _ = fs::remove_file(&self.lock_path);
        }
    }
}
