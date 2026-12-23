//! IPC command handlers for querying and retrieving Knox actions and decisions.

use knox::commands::{QueryActionsParams, cmd_query_actions_store};
use knox::core::ids::ActionId;
use knox::core::types::KnoxAction;
use tauri::State;

use crate::AppState;

/// Queries actions with flexible filtering or full-text search.
#[tauri::command]
pub async fn query_actions(
    state: State<'_, AppState>,
    params: QueryActionsParams,
) -> Result<knox::core::types::QueryResult, String> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        cmd_query_actions_store(store.as_ref(), &params).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Retrieves a single KnoxAction by its ID.
#[tauri::command]
pub async fn get_action(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<KnoxAction>, String> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        store
            .get_action(&ActionId::from(id))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Retrieves code deltas associated with an action.
#[tauri::command]
pub async fn get_action_deltas(
    state: State<'_, AppState>,
    action_id: String,
) -> Result<Vec<knox::core::types::ActionDelta>, String> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        store
            .get_action_deltas(&ActionId::from(action_id))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
