//! Model layer status and diagnostic commands for Knox CLI (Workstream H).

use crate::core::config::KnoxConfig;
use crate::core::error::KnoxResult;
use crate::models::profile::ModelProfile;
use crate::models::router::ModelRouter;
use crate::models::traits::AskRequest;

/// Displays the active model configuration, profile, and endpoint health.
pub fn cmd_model_status(config: &KnoxConfig) -> KnoxResult<()> {
    let profile = ModelProfile::from_config(config);
    println!("=== Knox Model Layer Status ===");
    println!();
    println!("Active Profile    : {}", profile.kind.as_str());
    println!(
        "Clean-Machine     : {}",
        if !profile.kind.is_enabled() {
            "ENABLED (models off, zero external dependencies)"
        } else {
            "DISABLED (external/mock models active)"
        }
    );
    println!(
        "Endpoint          : {}",
        if profile.endpoint.is_empty() {
            "(none)"
        } else {
            &profile.endpoint
        }
    );
    println!("Embedding Model   : {}", profile.embedding_model);
    println!("Chat / Ask Model  : {}", profile.chat_model);
    println!(
        "API Key Configured: {}",
        if profile.api_key.is_some() {
            "yes"
        } else {
            "no"
        }
    );
    println!(
        "Cloud Egress      : {}",
        if profile.allow_cloud_egress {
            "ALLOWED"
        } else {
            "BLOCKED (requires project egress or KNOX_ALLOW_CLOUD_EGRESS=true)"
        }
    );
    println!();

    if !profile.kind.is_enabled() {
        println!("Note: Knox runs out-of-the-box with models 'off'.");
        println!("To activate local models (Ollama): export KNOX_MODEL_PROFILE=local");
        println!("To activate mock models in tests : export KNOX_MODEL_PROFILE=mock");
        println!(
            "To activate cloud models (OpenAI): export KNOX_MODEL_PROFILE=cloud KNOX_MODEL_API_KEY=sk-..."
        );
    }

    Ok(())
}

/// Tests model connectivity, embedding generation, and answering against the active profile.
pub fn cmd_model_test(config: &KnoxConfig, test_query: &str) -> KnoxResult<()> {
    let router = ModelRouter::from_config(config);
    println!(
        "=== Testing Knox Model Layer ({}) ===",
        router.profile.kind.as_str()
    );
    println!();

    // 1. Test embedding
    print!("1. Testing vector embedding generation... ");
    match router.embed("Architectural decision record: SQLite WAL mode") {
        Ok(vec) => {
            println!(
                "OK (dimensions: {}, first 3: [{:.3}, {:.3}, {:.3}])",
                vec.len(),
                vec.first().unwrap_or(&0.0),
                vec.get(1).unwrap_or(&0.0),
                vec.get(2).unwrap_or(&0.0)
            );
        }
        Err(e) => {
            println!("FALLBACK ({e})");
        }
    }

    // 2. Test answering
    print!("2. Testing grounded answering for: \"{test_query}\"... ");
    let req = AskRequest {
        question: test_query.to_string(),
        file_path: None,
        project: None,
        strict_citations: true,
        history: Vec::new(),
        edges: Vec::new(),
        enable_thinking: None,
        attachments: Vec::new(),
    };

    match router.answer(&req, &[]) {
        Ok(resp) => {
            println!("OK (model: {})", resp.model);
            println!();
            println!("Response:");
            println!("{}", resp.answer);
        }
        Err(e) => {
            println!("FAILED ({e})");
        }
    }

    Ok(())
}

/// Status for a detected local model daemon (Ollama, LM Studio, etc.).
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct LocalDaemonStatus {
    pub port: u16,
    pub is_online: bool,
    pub name: String,
}

/// A localhost TCP target used when probing for local inference daemons.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalDaemonProbeTarget {
    pub port: u16,
    pub name: String,
}

/// Default daemon ports probed when no custom configuration is supplied.
pub const DEFAULT_LOCAL_DAEMON_TARGETS: &[(u16, &str)] =
    &[(11434, "Ollama"), (1234, "LM Studio"), (8080, "LocalAI")];

/// Builds probe targets from defaults and optional `KNOX_LOCAL_DAEMON_PROBES` overrides.
///
/// Override format: `port:Name,port:Name` (e.g. `11434:Ollama,9999:Custom`).
pub fn local_daemon_probe_targets() -> Vec<LocalDaemonProbeTarget> {
    if let Ok(raw) = std::env::var("KNOX_LOCAL_DAEMON_PROBES") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let parsed: Vec<LocalDaemonProbeTarget> = trimmed
                .split(',')
                .filter_map(|segment| {
                    let segment = segment.trim();
                    let (port_str, name) = segment.split_once(':')?;
                    let port = port_str.trim().parse().ok()?;
                    let label = name.trim();
                    if label.is_empty() {
                        return None;
                    }
                    Some(LocalDaemonProbeTarget {
                        port,
                        name: label.to_string(),
                    })
                })
                .collect();
            if !parsed.is_empty() {
                return parsed;
            }
        }
    }
    DEFAULT_LOCAL_DAEMON_TARGETS
        .iter()
        .map(|(port, name)| LocalDaemonProbeTarget {
            port: *port,
            name: (*name).to_string(),
        })
        .collect()
}

/// Configuration for localhost daemon reachability checks.
#[derive(Clone, Debug)]
pub struct LocalDaemonProbeConfig {
    pub targets: Vec<LocalDaemonProbeTarget>,
    pub connect_timeout: std::time::Duration,
}

impl Default for LocalDaemonProbeConfig {
    fn default() -> Self {
        Self {
            targets: local_daemon_probe_targets(),
            connect_timeout: std::time::Duration::from_millis(150),
        }
    }
}

/// Probes configured localhost ports for active LLM daemons.
pub fn probe_local_daemons(config: &LocalDaemonProbeConfig) -> Vec<LocalDaemonStatus> {
    config
        .targets
        .iter()
        .map(|target| {
            let addr = std::net::SocketAddr::from(([127, 0, 0, 1], target.port));
            let is_online =
                std::net::TcpStream::connect_timeout(&addr, config.connect_timeout).is_ok();
            LocalDaemonStatus {
                port: target.port,
                is_online,
                name: target.name.clone(),
            }
        })
        .collect()
}

/// Form draft values passed from the desktop Model tab when testing connectivity.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct ModelSettingsDto {
    pub profile: String,
    pub endpoint: Option<String>,
    pub api_key: Option<String>,
    pub embedding_model: Option<String>,
    pub chat_model: Option<String>,
    pub allow_cloud_egress: bool,
}

/// Structured model connection test result for the desktop UI.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct ModelTestResultDto {
    pub success: bool,
    pub latency_ms: u64,
    pub embedding_ok: bool,
    pub embedding_dim: usize,
    pub answer_preview: Option<String>,
    pub error: Option<String>,
}

/// Resolves masked API keys from UI drafts against the stored runtime secret.
pub fn resolve_model_api_key_for_test(
    stored_key: Option<String>,
    draft_key: Option<&str>,
) -> Option<String> {
    match draft_key.map(str::trim) {
        Some(k) if k.starts_with('•') || k.starts_with('*') => stored_key,
        Some(k) if !k.is_empty() => Some(k.to_string()),
        _ => stored_key,
    }
}

/// Tests model connectivity and embedding generation for in-flight desktop settings.
pub fn test_model_connection(
    stored_key: Option<String>,
    draft: &ModelSettingsDto,
) -> KnoxResult<ModelTestResultDto> {
    let effective_key = resolve_model_api_key_for_test(stored_key, draft.api_key.as_deref());
    let effective_egress = if draft.profile == "cloud" {
        true
    } else {
        draft.allow_cloud_egress
    };

    let cfg = KnoxConfig {
        model_profile: draft.profile.clone(),
        model_endpoint: draft.endpoint.clone().filter(|s| !s.trim().is_empty()),
        model_api_key: effective_key,
        embedding_model: draft
            .embedding_model
            .clone()
            .filter(|s| !s.trim().is_empty()),
        chat_model: draft.chat_model.clone().filter(|s| !s.trim().is_empty()),
        allow_cloud_egress: effective_egress,
        ..Default::default()
    };

    let start = std::time::Instant::now();
    let router = ModelRouter::from_config(&cfg);

    let embed_res = router.embed("Knox knowledge graph connectivity test");
    let (embedding_ok, embedding_dim) = match embed_res {
        Ok(vec) => (true, vec.len()),
        Err(_) => (false, 0),
    };

    let req = AskRequest {
        question: "Is model connectivity operational?".to_string(),
        file_path: None,
        project: None,
        strict_citations: false,
        history: Vec::new(),
        edges: Vec::new(),
        enable_thinking: None,
        attachments: Vec::new(),
    };

    match router.answer(&req, &[]) {
        Ok(resp) => Ok(ModelTestResultDto {
            success: true,
            latency_ms: start.elapsed().as_millis() as u64,
            embedding_ok,
            embedding_dim,
            answer_preview: Some(resp.answer),
            error: None,
        }),
        Err(e) => {
            if embedding_ok {
                Ok(ModelTestResultDto {
                    success: true,
                    latency_ms: start.elapsed().as_millis() as u64,
                    embedding_ok: true,
                    embedding_dim,
                    answer_preview: None,
                    error: Some(e.to_string()),
                })
            } else {
                Ok(ModelTestResultDto {
                    success: false,
                    latency_ms: start.elapsed().as_millis() as u64,
                    embedding_ok: false,
                    embedding_dim: 0,
                    answer_preview: None,
                    error: Some(e.to_string()),
                })
            }
        }
    }
}

#[cfg(test)]
mod desktop_tests {
    use super::*;

    #[test]
    fn test_model_connection_mock_profile() {
        let draft = ModelSettingsDto {
            profile: "mock".to_string(),
            endpoint: None,
            api_key: None,
            embedding_model: None,
            chat_model: None,
            allow_cloud_egress: false,
        };
        let res = test_model_connection(None, &draft).unwrap();
        assert!(res.success);
        assert!(res.embedding_ok);
        assert_eq!(res.embedding_dim, 64);
        assert!(res.answer_preview.is_some());
    }

    #[test]
    fn test_model_connection_masked_key_resolution() {
        let draft = ModelSettingsDto {
            profile: "mock".to_string(),
            endpoint: None,
            api_key: Some("••••••••".to_string()),
            embedding_model: None,
            chat_model: None,
            allow_cloud_egress: false,
        };
        let res = test_model_connection(Some("sk-mock-key".to_string()), &draft).unwrap();
        assert!(res.success);
        assert!(res.embedding_ok);
    }

    #[test]
    fn probe_local_daemons_returns_configured_targets() {
        let config = LocalDaemonProbeConfig {
            targets: vec![
                LocalDaemonProbeTarget {
                    port: 11434,
                    name: "Ollama".to_string(),
                },
                LocalDaemonProbeTarget {
                    port: 1234,
                    name: "LM Studio".to_string(),
                },
            ],
            connect_timeout: std::time::Duration::from_millis(50),
        };
        let statuses = probe_local_daemons(&config);
        assert_eq!(statuses.len(), 2);
        assert_eq!(statuses[0].name, "Ollama");
        assert_eq!(statuses[0].port, 11434);
    }

    #[test]
    fn local_daemon_probe_targets_default_includes_ollama() {
        let targets = local_daemon_probe_targets();
        assert!(
            targets
                .iter()
                .any(|t| t.port == 11434 && t.name == "Ollama")
        );
    }
}
