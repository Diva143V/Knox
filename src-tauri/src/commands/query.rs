//! IPC command handlers for querying and retrieving Knox actions and decisions.

use knox::commands::{QueryActionsParams, cmd_query_actions};
use knox::core::ids::ActionId;
use knox::core::types::KnoxAction;
use knox::storage::nodes::get_action as db_get_action;
use tauri::State;

use crate::AppState;

/// Queries actions with flexible filtering or full-text search.
#[tauri::command]
pub async fn query_actions(
    state: State<'_, AppState>,
    params: QueryActionsParams,
) -> Result<knox::core::types::QueryResult, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db.blocking_lock();
        cmd_query_actions(&db, &params).map_err(|e| e.to_string())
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
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db.blocking_lock();
        db_get_action(&db, &ActionId::from(id)).map_err(|e| e.to_string())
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
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db.blocking_lock();
        knox::storage::nodes::get_deltas_by_action(&db, &ActionId::from(action_id))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
