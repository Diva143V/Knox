use knox::core::ledger::{JsonlLedgerAdapter, LedgerSummary, TokenLedger};
use knox::core::profile::{ProfileId, ProfilePaths};

#[tauri::command]
pub fn get_token_ledger_summary(profile: Option<String>) -> Result<LedgerSummary, String> {
    let profile_id = ProfileId::sanitize(profile.as_deref().unwrap_or("default"));
    let paths = ProfilePaths::resolve(profile_id);
    let adapter = JsonlLedgerAdapter::new(paths.ledger_path);
    adapter.summary().map_err(|e| e.to_string())
}
