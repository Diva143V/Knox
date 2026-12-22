//! IPC command handler for Knowledge Graph data.

use knox::core::types::{KnoxAction, QueryFilter};
use knox::storage::queries::query_actions;
use tauri::State;

use crate::AppState;

/// Fetches graph actions for rendering on the React Flow canvas.
#[tauri::command]
pub async fn get_graph_data(
    state: State<'_, AppState>,
    current_only: Option<bool>,
    limit: Option<usize>,
) -> Result<Vec<KnoxAction>, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db.blocking_lock();
        let filter = QueryFilter {
            current_only: current_only.unwrap_or(false),
            limit: limit.unwrap_or(200).clamp(1, 1000),
            ..Default::default()
        };

        let result = query_actions(&db, &filter).map_err(|e| e.to_string())?;
        Ok(result.results)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Updates an existing graph action or decision node.
#[tauri::command]
pub async fn update_action(
    state: State<'_, AppState>,
    params: knox::core::types::UpdateActionParams,
) -> Result<KnoxAction, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db.blocking_lock();
        knox::storage::nodes::update_action(&db, &params).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Explains a graph node's metadata, degree, and typed connections with provenance tags.
#[tauri::command]
pub async fn explain_node(
    state: State<'_, AppState>,
    target: String,
    max_nodes: Option<usize>,
) -> Result<knox::commands::explain::ExplainResult, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db.blocking_lock();
        knox::commands::explain::cmd_explain(&db, &target, max_nodes.unwrap_or(200))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Traces the shortest directed causal path between two action IDs with edge provenance.
#[tauri::command]
pub async fn trace_path(
    state: State<'_, AppState>,
    from: String,
    to: String,
    depth: Option<usize>,
    max_nodes: Option<usize>,
    budget: Option<usize>,
) -> Result<knox::core::types::TraceResult, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db.blocking_lock();
        let input = knox::commands::trace::TraceParams {
            from: Some(from),
            to: Some(to),
            depth: depth.or(Some(10)),
            max_nodes: max_nodes.or(Some(200)),
            budget: budget.or(Some(1200)),
            format: Some("json".to_string()),
            ..Default::default()
        };
        knox::commands::trace::cmd_trace(&db, input).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
