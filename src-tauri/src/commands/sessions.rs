//! IPC command handlers for Knox session management.

use knox::commands::cmd_start_session_store;
use knox::core::ids::SessionId;
use knox::core::types::Session;
use tauri::State;

use crate::AppState;

/// Starts a new session in Knox for a given actor and project.
#[tauri::command]
pub async fn start_session(
    state: State<'_, AppState>,
    actor: String,
    project: Option<String>,
) -> Result<Session, String> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        cmd_start_session_store(store.as_ref(), &actor, project.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Ends an active session in Knox.
#[tauri::command]
pub async fn end_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<Session, String> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        store
            .end_session(&SessionId::from(session_id))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Lists open and recent sessions in Knox.
#[tauri::command]
pub async fn get_sessions(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<Session>, String> {
    let max_limit = limit.unwrap_or(20).clamp(1, 100);
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || store.list_sessions(max_limit).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}
