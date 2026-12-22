use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::time::Duration;

use knox::commands::import::{HookDebounceGuard, scan_code_repo};
use knox::core::ledger::{JsonlLedgerAdapter, LedgerSummary, TokenLedger};
use knox::core::profile::{ProfileId, ProfilePaths};
use knox::core::telemetry::OtelSpan;
use knox::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};
use knox::storage::store::{ImportReceipt, KnoxStore};

#[tauri::command]
pub fn get_token_ledger_summary(profile: Option<String>) -> Result<LedgerSummary, String> {
    let profile_id = ProfileId::sanitize(profile.as_deref().unwrap_or("default"));
    let paths = ProfilePaths::resolve(profile_id);
    let adapter = JsonlLedgerAdapter::new(paths.ledger_path);
    adapter.summary().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_recent_spans(
    profile: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<OtelSpan>, String> {
    let profile_id = ProfileId::sanitize(profile.as_deref().unwrap_or("default"));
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
}

#[tauri::command]
pub fn scan_code_layer(
    repo_path: String,
    profile: Option<String>,
    cluster: Option<bool>,
) -> Result<ImportReceipt, String> {
    let repo = PathBuf::from(&repo_path);
    let project_name = repo
        .canonicalize()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
        .unwrap_or_else(|| "default".to_string());
    let profile_id = match profile {
        Some(p) if !p.trim().is_empty() => ProfileId::sanitize(&p),
        _ => ProfileId::from_repo(&repo, None),
    };
    let paths = ProfilePaths::resolve(profile_id);
    paths.ensure_dirs().map_err(|e| e.to_string())?;
    let lock_path = paths.telemetry_dir.join("code_scan.lock");
    let Some(_guard) = HookDebounceGuard::try_acquire(&lock_path, Duration::from_secs(2))
        .map_err(|e| e.to_string())?
    else {
        return Err("Code scan skipped (debounce active)".to_string());
    };
    let adapter = RelateAdapter::open(RelateConfig::new(&paths.store_dir, OpenMode::ReadWrite))
        .map_err(|e| e.to_string())?;
    let prev = adapter.active_code_keys().map_err(|e| e.to_string())?;
    scan_code_repo(
        &adapter,
        &repo,
        &project_name,
        &prev,
        cluster.unwrap_or(false),
    )
    .map_err(|e| e.to_string())
}
