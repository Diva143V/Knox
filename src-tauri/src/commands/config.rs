//! IPC command handlers for Knox runtime configuration.

use knox::commands::{UpdateConfigParams, apply_config_update};
use tauri::State;

use crate::AppState;

use super::dto::ConfigDto;

/// Fetches current Knox runtime configuration as a frontend-safe DTO.
#[tauri::command]
pub async fn get_config(state: State<'_, AppState>) -> Result<ConfigDto, String> {
    let cfg = state.config.lock().await;
    Ok(ConfigDto::from_config(&cfg))
}

/// Updates Knox runtime configuration, persisting changes to ~/.knox/config.json.
#[tauri::command]
pub async fn update_config(
    state: State<'_, AppState>,
    params: UpdateConfigParams,
) -> Result<ConfigDto, String> {
    let cfg_arc = state.config.clone();
    tokio::task::spawn_blocking(move || {
        let mut cfg = cfg_arc.blocking_lock();
        apply_config_update(&mut cfg, &params).map_err(|e| e.to_string())?;
        Ok(ConfigDto::from_config(&cfg))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Explicitly saves the entire Knox configuration DTO.
#[tauri::command]
pub async fn save_config(
    state: State<'_, AppState>,
    config: ConfigDto,
) -> Result<ConfigDto, String> {
    let existing_key = {
        let cfg = state.config.lock().await;
        cfg.model_api_key.clone()
    };
    update_config(
        state,
        UpdateConfigParams {
            session_timeout_seconds: Some(config.session_timeout_seconds),
            global_mode: Some(config.global_mode),
            kg_path: Some(config.kg_path),
            model_profile: Some(config.model_profile),
            model_endpoint: config.model_endpoint,
            model_api_key: existing_key,
            embedding_model: config.embedding_model,
            chat_model: config.chat_model,
            allow_cloud_egress: Some(config.allow_cloud_egress),
            stray_db_prompted: Some(config.stray_db_prompted),
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use knox::core::config::KnoxConfig;
    use knox::storage::db::KnoxDb;
    use std::sync::Arc;
    use tokio::sync::Mutex;

    #[tokio::test]
    async fn test_update_config_flow() {
        let config = KnoxConfig::default();
        let db = KnoxDb::open_memory().unwrap();
        let state = AppState::from_memory(db, config);

        {
            let mut cfg = state.config.lock().await;
            cfg.session_timeout = std::time::Duration::from_secs(3600);
            cfg.global_mode = true;
            cfg.model_profile = "local".to_string();
            cfg.model_endpoint = Some("http://localhost:11434".to_string());
            cfg.stray_db_prompted = true;
        }

        let cfg = state.config.lock().await;
        assert_eq!(cfg.session_timeout.as_secs(), 3600);
        assert!(cfg.global_mode);
        assert_eq!(cfg.model_profile, "local");
        assert_eq!(
            cfg.model_endpoint.as_deref(),
            Some("http://localhost:11434")
        );
        assert!(cfg.stray_db_prompted);
    }
}
