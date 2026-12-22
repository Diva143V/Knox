use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::Duration;

use tauri::State;

use crate::AppState;
use knox::broker::BrokeredRelateStore;
use knox::commands::import::{HookDebounceGuard, scan_code_repo};
use knox::core::ledger::{JsonlLedgerAdapter, LedgerSummary, TokenLedger};
use knox::core::profile::{ProfileId, ProfilePaths};
use knox::core::telemetry::OtelSpan;
use knox::storage::store::{CodeLayerSnapshot, ImportReceipt, KnoxStore};

async fn resolve_profile_id(
    profile: Option<&str>,
    repo_path: Option<&str>,
    state: Option<&State<'_, AppState>>,
) -> ProfileId {
    if let Some(p) = profile.map(str::trim).filter(|s| !s.is_empty()) {
        return ProfileId::sanitize(p);
    }
    if let Some(r) = repo_path.map(str::trim).filter(|s| !s.is_empty()) {
        return ProfileId::from_repo(Path::new(r), None);
    }
    if let Some(app_state) = state {
        let db = app_state.db.lock().await;
        if let Some(db_path) = db.path() {
            return ProfileId::from_db_path(db_path);
        }
    }
    ProfileId::sanitize("default")
}

/// Returns the aggregated token-ledger summary for the resolved profile.
#[tauri::command]
pub async fn get_token_ledger_summary(
    state: State<'_, AppState>,
    profile: Option<String>,
    repo_path: Option<String>,
) -> Result<LedgerSummary, String> {
    let profile_id =
        resolve_profile_id(profile.as_deref(), repo_path.as_deref(), Some(&state)).await;
    tokio::task::spawn_blocking(move || {
        let paths = ProfilePaths::resolve(profile_id);
        let adapter = JsonlLedgerAdapter::new(paths.ledger_path);
        adapter.summary().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Returns the most recent OpenTelemetry spans (newest first) for the resolved profile.
#[tauri::command]
pub async fn get_recent_spans(
    state: State<'_, AppState>,
    profile: Option<String>,
    repo_path: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<OtelSpan>, String> {
    let profile_id =
        resolve_profile_id(profile.as_deref(), repo_path.as_deref(), Some(&state)).await;
    tokio::task::spawn_blocking(move || {
        let paths = ProfilePaths::resolve(profile_id);
        let spans_path = paths.telemetry_dir.join("spans.jsonl");
        if !spans_path.is_file() {
            return Ok(Vec::new());
        }
        let file = File::open(&spans_path).map_err(|e| e.to_string())?;
        let reader = BufReader::new(file);
        let mut out = Vec::new();
        for line in reader.lines() {
            let line = line.map_err(|e| e.to_string())?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(span) = serde_json::from_str::<OtelSpan>(trimmed) {
                out.push(span);
            }
        }
        let cap = limit.unwrap_or(20).max(1);
        if out.len() > cap {
            let skip = out.len() - cap;
            out.drain(0..skip);
        }
        out.reverse();
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Scans `repo_path` with tree-sitter and imports the code-layer delta into the profile store.
#[tauri::command]
pub async fn scan_code_layer(
    repo_path: String,
    profile: Option<String>,
    cluster: Option<bool>,
) -> Result<ImportReceipt, String> {
    let profile_id = resolve_profile_id(profile.as_deref(), Some(&repo_path), None).await;
    tokio::task::spawn_blocking(move || {
        let repo = PathBuf::from(&repo_path);
        let project_name = repo
            .canonicalize()
            .ok()
            .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
            .unwrap_or_else(|| "default".to_string());
        let paths = ProfilePaths::resolve(profile_id);
        paths.ensure_dirs().map_err(|e| e.to_string())?;
        let lock_path = paths.telemetry_dir.join("code_scan.lock");
        let Some(_guard) = HookDebounceGuard::try_acquire(&lock_path, Duration::from_secs(2))
            .map_err(|e| e.to_string())?
        else {
            return Err("Code scan skipped (debounce active)".to_string());
        };
        let adapter = BrokeredRelateStore::open(paths).map_err(|e| e.to_string())?;
        let prev = adapter.active_code_keys().map_err(|e| e.to_string())?;
        scan_code_repo(
            &adapter,
            &repo,
            &project_name,
            &prev,
            cluster.unwrap_or(false),
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Returns a bounded snapshot of the Code Layer and bridge edges from RelateDB (`OpenMode::Follow`).
#[tauri::command]
pub async fn get_code_layer_graph(
    state: State<'_, AppState>,
    profile: Option<String>,
    repo_path: Option<String>,
    max_nodes: Option<usize>,
) -> Result<CodeLayerSnapshot, String> {
    let profile_id =
        resolve_profile_id(profile.as_deref(), repo_path.as_deref(), Some(&state)).await;
    tokio::task::spawn_blocking(move || {
        let paths = ProfilePaths::resolve(profile_id);
        let store = BrokeredRelateStore::open(paths).map_err(|e| e.to_string())?;
        store
            .export_code_layer_snapshot(max_nodes.unwrap_or(400))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
