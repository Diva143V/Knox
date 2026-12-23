//! IPC command handler for Knox status reports.

use knox::commands::cmd_status_store;
use knox::core::types::StatusReport;
use tauri::State;

use crate::AppState;

/// Fetches the current Knox knowledge graph status report.
#[tauri::command]
pub async fn get_status(state: State<'_, AppState>) -> Result<StatusReport, String> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || cmd_status_store(store.as_ref()).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}
