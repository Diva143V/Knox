//! IPC adapters for recording quick thoughts and resolving doubts.

use knox::commands::{RecordQuickThoughtParams, cmd_record_quick_thought, cmd_resolve_doubt};
use knox::core::profile::AuthorIdentity;
use tauri::State;

use crate::AppState;

/// Records a quick thought, doubt, or decision from the Desktop UI.
#[tauri::command]
pub async fn record_quick_thought(
    state: State<'_, AppState>,
    summary: String,
    category: String,
    actor: Option<String>,
    context_summary: Option<String>,
    files: Option<Vec<String>>,
    project: Option<String>,
) -> Result<String, String> {
    let resolved_actor = actor
        .filter(|a| !a.trim().is_empty())
        .unwrap_or_else(|| AuthorIdentity::from_active_or_env().principal);
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db.blocking_lock();
        cmd_record_quick_thought(
            &db,
            &RecordQuickThoughtParams {
                summary,
                category,
                actor: Some(resolved_actor),
                context_summary,
                files,
                project,
            },
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Resolves an open doubt in the knowledge graph.
#[tauri::command]
pub async fn resolve_doubt(
    state: State<'_, AppState>,
    doubt_id: String,
    resolution_note: String,
    resolver_action_id: Option<String>,
) -> Result<bool, String> {
    let db = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db.blocking_lock();
        cmd_resolve_doubt(
            &db,
            &doubt_id,
            &resolution_note,
            resolver_action_id.as_deref(),
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
