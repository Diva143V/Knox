//! IPC command handler for Knowledge Graph data.

use knox::core::types::{KnoxAction, QueryFilter};
use tauri::State;

use crate::AppState;

/// Fetches graph actions for rendering on the React Flow canvas.
#[tauri::command]
pub async fn get_graph_data(
    state: State<'_, AppState>,
    current_only: Option<bool>,
    limit: Option<usize>,
) -> Result<Vec<KnoxAction>, String> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        let filter = QueryFilter {
            current_only: current_only.unwrap_or(false),
            limit: limit.unwrap_or(200).clamp(1, 1000),
            ..Default::default()
        };

        store.query_actions(&filter).map_err(|e| e.to_string())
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
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        let mut action = store
            .get_action(&params.id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("Action '{}' not found", params.id.as_str()))?;
        if let Some(summary) = params.summary {
            action.summary = summary;
        }
        if let Some(action_type) = params.action_type {
            action.action_type = action_type;
        }
        if let Some(files) = params.files {
            action.files = files;
        }
        if let Some(tags) = params.tags {
            action.tags = tags;
        }
        if let Some(rationale) = params.rationale {
            action.rationale = Some(rationale);
        }
        if let Some(rejected) = params.rejected_alternatives {
            action.rejected_alternatives = rejected;
        }
        if let Some(is_resolved) = params.is_resolved {
            action.is_resolved = Some(is_resolved);
        }
        if let Some(resolution_note) = params.resolution_note {
            action.resolution_note = Some(resolution_note);
        }
        if let Some(significance) = params.significance {
            action.significance = Some(significance);
        }
        store.update_action(&action).map_err(|e| e.to_string())?;
        Ok(action)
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
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        let trace = knox::commands::explain::cmd_explain_store(
            store.as_ref(),
            &target,
            max_nodes.unwrap_or(200),
        )
        .map_err(|e| e.to_string())?;
        Ok(knox::commands::explain::explain_from_trace(&target, &trace))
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
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        let input = knox::commands::trace::TraceParams {
            from: Some(from),
            to: Some(to),
            depth: depth.or(Some(10)),
            max_nodes: max_nodes.or(Some(200)),
            budget: budget.or(Some(1200)),
            format: Some("json".to_string()),
            ..Default::default()
        };
        knox::commands::trace::cmd_trace_store(store.as_ref(), &input).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
