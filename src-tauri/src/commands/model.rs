//! IPC adapters for model connectivity tests and local daemon probing.

use knox::commands::ask::{execute_ask, AskResultDto};
use knox::commands::{
    probe_local_daemons, test_model_connection as run_model_connection_test,
    LocalDaemonProbeConfig,
};
pub use knox::commands::{LocalDaemonStatus, ModelSettingsDto, ModelTestResultDto};
use tauri::State;

use crate::AppState;

/// Tests model connectivity and embedding generation for in-flight settings.
#[tauri::command]
pub async fn test_model_connection(
    state: State<'_, AppState>,
    draft: ModelSettingsDto,
) -> Result<ModelTestResultDto, String> {
    let stored_key = {
        let cfg = state.config.lock().await;
        cfg.model_api_key.clone()
    };
    tokio::task::spawn_blocking(move || {
        run_model_connection_test(stored_key, &draft).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Probes localhost ports for active local LLM daemons (Ollama, LM Studio, LocalAI).
#[tauri::command]
pub async fn check_local_daemons() -> Result<Vec<LocalDaemonStatus>, String> {
    tokio::task::spawn_blocking(|| Ok(probe_local_daemons(&LocalDaemonProbeConfig::default())))
        .await
        .map_err(|e| e.to_string())?
}

/// Executes grounded decision intelligence queries against project memory using the active model engine.
#[tauri::command]
pub async fn ask_knox(
    state: State<'_, AppState>,
    question: String,
    project: Option<String>,
    file_path: Option<String>,
) -> Result<AskResultDto, String> {
    let db_arc = state.db.clone();
    let cfg_arc = state.config.clone();

    tokio::task::spawn_blocking(move || {
        let db = db_arc.blocking_lock();
        let cfg = cfg_arc.blocking_lock();

        execute_ask(
            &db,
            &cfg,
            &question,
            project.as_deref(),
            file_path.as_deref(),
            true,
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}