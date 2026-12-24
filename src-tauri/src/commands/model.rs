//! IPC adapters for model connectivity tests and local daemon probing.

use std::sync::atomic::Ordering;

use knox::commands::ask::{AskExtraOptions, AskResultDto, execute_ask_store_multihop_ext};
use knox::commands::{
    LocalDaemonProbeConfig, probe_local_daemons, test_model_connection as run_model_connection_test,
};
pub use knox::commands::{LocalDaemonStatus, ModelSettingsDto, ModelTestResultDto};
use knox::models::traits::{AskTurn, ChatAttachment, ReasoningStepDto};
use knox::retrieval::multihop::MultiHopOptions;
use tauri::{AppHandle, Emitter, State};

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

/// Executes grounded multi-hop decision intelligence queries against project memory,
/// streaming each reasoning hop via the `knox://ask-hop` event while also returning the
/// full trace in `AskResultDto`.
#[tauri::command]
pub async fn ask_knox(
    app: AppHandle,
    state: State<'_, AppState>,
    question: String,
    project: Option<String>,
    file_path: Option<String>,
    history: Option<Vec<AskTurn>>,
    max_hops: Option<usize>,
    reasoning_mode: Option<String>,
    enable_thinking: Option<bool>,
    attachments: Option<Vec<ChatAttachment>>,
) -> Result<AskResultDto, String> {
    let store = state.store.clone();
    let cfg_arc = state.config.clone();
    let cancel_flag = state.ask_cancel.clone();
    cancel_flag.store(false, Ordering::Relaxed);

    tokio::task::spawn_blocking(move || {
        let cfg = cfg_arc.blocking_lock();
        let turns = history.unwrap_or_default();
        let hop_opts = MultiHopOptions {
            max_hops,
            reasoning_mode: reasoning_mode.unwrap_or_else(|| "auto".to_string()),
            ..MultiHopOptions::default()
        };
        let extra = AskExtraOptions {
            enable_thinking,
            attachments: attachments.unwrap_or_default(),
        };
        let on_hop = move |step: &ReasoningStepDto| {
            if let Err(err) = app.emit("knox://ask-hop", step) {
                eprintln!("[knox] Failed to emit knox://ask-hop event: {err}");
            }
        };

        execute_ask_store_multihop_ext(
            store.as_ref(),
            &cfg,
            &question,
            project.as_deref(),
            file_path.as_deref(),
            true,
            &turns,
            &hop_opts,
            Some(&on_hop),
            Some(&cancel_flag),
            &extra,
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Signals any in-flight `ask_knox` multi-hop reasoning loop to stop and synthesize immediately.
#[tauri::command]
pub async fn cancel_ask_knox(state: State<'_, AppState>) -> Result<(), String> {
    state.ask_cancel.store(true, Ordering::Relaxed);
    Ok(())
}
