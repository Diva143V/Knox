//! IPC data transfer objects and conversions for the desktop shell.

use knox::core::config::KnoxConfig;
use serde::{Deserialize, Serialize};

/// Masks an API key for safe display in IPC responses.
pub fn mask_api_key(key: &str) -> String {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.chars().count() <= 8 {
        "••••••••".to_string()
    } else {
        let tail: String = trimmed
            .chars()
            .rev()
            .take(4)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        format!("••••{tail}")
    }
}

/// Safe configuration DTO returned to the frontend.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ConfigDto {
    pub kg_path: String,
    pub session_timeout_seconds: u64,
    pub global_mode: bool,
    pub model_profile: String,
    pub model_endpoint: Option<String>,
    pub model_api_key_masked: Option<String>,
    pub embedding_model: Option<String>,
    pub chat_model: Option<String>,
    pub allow_cloud_egress: bool,
    pub stray_db_prompted: bool,
}

impl ConfigDto {
    /// Builds a frontend-safe config view from the active runtime configuration.
    pub fn from_config(cfg: &KnoxConfig) -> Self {
        Self {
            kg_path: cfg.kg_path.display().to_string(),
            session_timeout_seconds: cfg.session_timeout.as_secs(),
            global_mode: cfg.global_mode,
            model_profile: cfg.model_profile.clone(),
            model_endpoint: cfg.model_endpoint.clone(),
            model_api_key_masked: cfg.model_api_key.as_ref().map(|k| mask_api_key(k)),
            embedding_model: cfg.embedding_model.clone(),
            chat_model: cfg.chat_model.clone(),
            allow_cloud_egress: cfg.allow_cloud_egress,
            stray_db_prompted: cfg.stray_db_prompted,
        }
    }
}

/// Detected legacy stray database candidate.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StrayDatabaseDto {
    pub project_path: String,
    pub db_path: String,
    pub action_count: usize,
}

impl From<knox::commands::StrayDatabase> for StrayDatabaseDto {
    fn from(value: knox::commands::StrayDatabase) -> Self {
        Self {
            project_path: value.project_path,
            db_path: value.db_path,
            action_count: value.action_count,
        }
    }
}
