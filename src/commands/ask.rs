//! Grounded question answering command for Knox CLI and MCP.

use std::sync::LazyLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::core::config::KnoxConfig;
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::ActionId;
use crate::git::resolve_project_identifier;
use crate::models::router::ModelRouter;
use crate::models::traits::AskRequest;
pub use crate::models::traits::AskTurn;
use crate::retrieval::rank::rank_actions_hybrid;
use crate::storage::db::KnoxDb;
use crate::storage::queries::query_actions;

static CITATION_REF_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[ref:([a-zA-Z0-9_\-]+)\]").expect("citation ref regex"));

#[derive(Debug, Deserialize)]
pub struct AskParams {
    pub question: String,
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default = "default_strict")]
    pub strict_citations: bool,
    #[serde(default)]
    pub model_profile: Option<String>,
    /// Recent conversation turns, oldest first. Omitted by single-turn callers.
    #[serde(default)]
    pub history: Vec<AskTurn>,
}

const MAX_ASK_HISTORY_TURNS: usize = 12;

fn retrieval_query(question: &str, history: &[AskTurn]) -> String {
    if history.is_empty() {
        return question.to_string();
    }
    let mut parts: Vec<&str> = history.iter().map(|turn| turn.content.as_str()).collect();
    parts.push(question);
    parts.join(" ")
}

fn sanitize_history(history: &[AskTurn]) -> Vec<AskTurn> {
    history
        .iter()
        .rev()
        .take(MAX_ASK_HISTORY_TURNS)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .filter_map(|turn| {
            let content = sanitize_prompt(turn.content.trim());
            if content.trim().is_empty() {
                return None;
            }
            let role = if turn.role.eq_ignore_ascii_case("assistant") {
                "assistant"
            } else {
                "user"
            };
            Some(AskTurn {
                role: role.to_string(),
                content,
            })
        })
        .collect()
}

fn default_strict() -> bool {
    true
}

/// DTO for a verified citation within an answer.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AskCitationDto {
    pub action_id: String,
    pub summary: String,
    pub file: Option<String>,
}

/// Structured response DTO for grounded Q&A and decision intelligence inquiry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AskResultDto {
    pub question: String,
    pub answer: String,
    pub citations: Vec<AskCitationDto>,
    pub citations_count: usize,
    pub model: String,
    pub latency_ms: u64,
    pub candidates_evaluated: usize,
    pub grounded: bool,
    pub confidence: f64,
}

/// Executes grounded ask against the backend-agnostic [`crate::storage::store::KnoxStore`] seam.
pub fn execute_ask_store(
    store: &dyn crate::storage::store::KnoxStore,
    config: &KnoxConfig,
    question: &str,
    project_input: Option<&str>,
    file_path: Option<&str>,
    strict_citations: bool,
) -> KnoxResult<AskResultDto> {
    execute_ask_store_with_history(
        store,
        config,
        question,
        project_input,
        file_path,
        strict_citations,
        &[],
    )
}

/// Executes grounded ask with recent conversation turns against [`crate::storage::store::KnoxStore`].
pub fn execute_ask_store_with_history(
    store: &dyn crate::storage::store::KnoxStore,
    config: &KnoxConfig,
    question: &str,
    project_input: Option<&str>,
    file_path: Option<&str>,
    strict_citations: bool,
    history: &[AskTurn],
) -> KnoxResult<AskResultDto> {
    let start_time = std::time::Instant::now();
    let trimmed_question = question.trim();
    if trimmed_question.is_empty() {
        return Err(KnoxError::InvalidInput(
            "'question' parameter cannot be empty".to_string(),
        ));
    }

    // Unscoped callers (desktop Global KG, chat with no project) must search the
    // whole ledger. Picking the first registered project hid actions that lived
    // under a later project and made grounded ask look empty.
    let project_id = project_input
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let filter = crate::core::types::QueryFilter {
        project: project_id.clone(),
        file_path: file_path.map(str::to_string),
        limit: 30,
        ..Default::default()
    };

    let mut candidates = store.query_actions(&filter)?;
    let sanitized_question = sanitize_prompt(trimmed_question);
    let history = sanitize_history(history);
    let retrieval_query = retrieval_query(&sanitized_question, &history);

    let ask_req = AskRequest {
        question: sanitized_question.clone(),
        file_path: file_path.map(str::to_string),
        project: project_id.clone(),
        strict_citations,
        history,
    };

    let router = ModelRouter::for_project_store(config, store, project_id.as_deref());
    router.check_egress()?;

    if router.is_enabled()
        && let Ok(q_vec) = router.embed(&retrieval_query)
        && let Ok(similar) = store.vector_search(&q_vec, 10)
    {
        for (act_id, score) in similar {
            if score < 0.4 || candidates.iter().any(|c| c.id == act_id) {
                continue;
            }
            if let Ok(Some(act)) = store.get_action(&act_id)
                && (project_id.is_none()
                    || act.project_id.as_ref().map(|p| p.as_str()) == project_id.as_deref())
            {
                candidates.push(act);
            }
        }
    }

    let candidates_count = candidates.len();
    let ranked = rank_actions_hybrid(
        candidates,
        file_path,
        &[],
        Some(&retrieval_query),
        Some(&router),
        None,
    );

    let mut resp = router.answer(&ask_req, &ranked)?;
    let valid_ids: std::collections::HashSet<ActionId> =
        ranked.iter().map(|a| a.id.clone()).collect();

    if strict_citations {
        resp.citations.retain(|c| valid_ids.contains(&c.action_id));
        resp.answer = filter_hallucinated_citations(&resp.answer, &valid_ids);
    }

    let latency_ms = start_time.elapsed().as_millis() as u64;
    let citations_dto: Vec<AskCitationDto> = resp
        .citations
        .into_iter()
        .map(|c| AskCitationDto {
            action_id: c.action_id.as_str().to_string(),
            summary: c.summary,
            file: c.file,
        })
        .collect();

    let citations_count = citations_dto.len();
    let grounded = resp.grounded && citations_count > 0;

    Ok(AskResultDto {
        question: trimmed_question.to_string(),
        answer: resp.answer,
        citations: citations_dto,
        citations_count,
        model: resp.model,
        latency_ms,
        candidates_evaluated: candidates_count,
        grounded,
        confidence: resp.confidence,
    })
}

/// Executes grounded ask using explicit configuration (CLI / Tauri).
pub fn execute_ask(
    db: &KnoxDb,
    config: &KnoxConfig,
    question: &str,
    project_input: Option<&str>,
    file_path: Option<&str>,
    strict_citations: bool,
) -> KnoxResult<AskResultDto> {
    execute_ask_with_history(
        db,
        config,
        question,
        project_input,
        file_path,
        strict_citations,
        &[],
    )
}

/// Executes grounded ask with recent conversation turns for multi-turn chat.
pub fn execute_ask_with_history(
    db: &KnoxDb,
    config: &KnoxConfig,
    question: &str,
    project_input: Option<&str>,
    file_path: Option<&str>,
    strict_citations: bool,
    history: &[AskTurn],
) -> KnoxResult<AskResultDto> {
    let start_time = std::time::Instant::now();
    let trimmed_question = question.trim();
    if trimmed_question.is_empty() {
        return Err(KnoxError::InvalidInput(
            "'question' parameter cannot be empty".to_string(),
        ));
    }

    // Unscoped callers (desktop Global KG, chat with no project) must search the
    // whole ledger. Picking the first registered project hid actions that lived
    // under a later project and made grounded ask look empty.
    let project_id = match project_input {
        Some(p) if !p.trim().is_empty() => resolve_project_identifier(db, p)?,
        _ => None,
    };

    let filter = crate::core::types::QueryFilter {
        project: project_id.clone(),
        file_path: file_path.map(str::to_string),
        limit: 30,
        ..Default::default()
    };

    let mut candidates = query_actions(db, &filter)?.results;
    let sanitized_question = sanitize_prompt(trimmed_question);
    let history = sanitize_history(history);
    let retrieval_query = retrieval_query(&sanitized_question, &history);

    let ask_req = AskRequest {
        question: sanitized_question.clone(),
        file_path: file_path.map(str::to_string),
        project: project_id.clone(),
        strict_citations,
        history,
    };

    let router = ModelRouter::for_project(config, Some(db), project_id.as_deref());
    router.check_egress()?;

    if router.is_enabled()
        && let Ok(q_vec) = router.embed(&retrieval_query)
        && let Ok(similar) = crate::storage::embeddings::find_similar_actions(
            db,
            project_id.as_deref(),
            &q_vec,
            10,
            0.4,
        )
    {
        let sim_ids: Vec<ActionId> = similar.into_iter().map(|(id, _)| id).collect();
        if let Ok(extra_actions) = crate::storage::queries::get_actions_by_ids(db, &sim_ids) {
            for act in extra_actions {
                if (project_id.is_none()
                    || act.project_id.as_ref().map(|p| p.as_str()) == project_id.as_deref())
                    && !candidates.iter().any(|c| c.id == act.id)
                {
                    candidates.push(act);
                }
            }
        }
    }

    let candidates_count = candidates.len();
    let ranked = rank_actions_hybrid(
        candidates,
        file_path,
        &[],
        Some(&retrieval_query),
        Some(&router),
        Some(db),
    );

    let mut resp = router.answer(&ask_req, &ranked)?;
    let valid_ids: std::collections::HashSet<ActionId> =
        ranked.iter().map(|a| a.id.clone()).collect();

    if strict_citations {
        resp.citations.retain(|c| valid_ids.contains(&c.action_id));
        resp.answer = filter_hallucinated_citations(&resp.answer, &valid_ids);
    }

    let latency_ms = start_time.elapsed().as_millis() as u64;
    crate::storage::telemetry::record_query_log_best_effort(
        db,
        &crate::core::types::QueryLogEntry {
            id: uuid::Uuid::new_v4().to_string(),
            ts_ms: chrono::Utc::now().timestamp_millis(),
            tool: "knox_ask".to_string(),
            project_id: project_id.clone(),
            rows: ranked.len(),
            tokens: resp.answer.len() / 4,
            latency_ms,
            reason: if ranked.is_empty() {
                Some("no_records".to_string())
            } else {
                None
            },
        },
    );

    let citations_dto: Vec<AskCitationDto> = resp
        .citations
        .into_iter()
        .map(|c| AskCitationDto {
            action_id: c.action_id.as_str().to_string(),
            summary: c.summary,
            file: c.file,
        })
        .collect();

    let citations_count = citations_dto.len();
    let grounded = resp.grounded && citations_count > 0;

    Ok(AskResultDto {
        question: trimmed_question.to_string(),
        answer: resp.answer,
        citations: citations_dto,
        citations_count,
        model: resp.model,
        latency_ms,
        candidates_evaluated: candidates_count,
        grounded,
        confidence: resp.confidence,
    })
}

/// Runs `knox ask` for CLI callers (project scope optional).
pub fn cmd_ask(db: &KnoxDb, params: AskParams) -> KnoxResult<AskResultDto> {
    let mut config = KnoxConfig::from_env();
    if let Some(ref profile) = params.model_profile {
        config.model_profile = profile.clone();
    }
    execute_ask_with_history(
        db,
        &config,
        &params.question,
        params.project.as_deref(),
        params.file_path.as_deref(),
        params.strict_citations,
        &params.history,
    )
}

/// Formats the result of `knox ask` for human-readable CLI display.
pub fn format_ask_response(val: &AskResultDto) -> String {
    let mut out = String::new();
    out.push_str(&val.answer);
    out.push('\n');
    if !val.citations.is_empty() {
        out.push_str("\nCitations:\n");
        for cit in &val.citations {
            if let Some(ref file) = cit.file
                && !file.is_empty()
            {
                out.push_str(&format!(
                    "  * [{}] {} ({})\n",
                    cit.action_id, cit.summary, file
                ));
                continue;
            }
            out.push_str(&format!("  * [{}] {}\n", cit.action_id, cit.summary));
        }
    }
    if !val.model.is_empty() {
        out.push_str(&format!("\n[Model: {}]\n", val.model));
    }
    out
}

/// JSON-shaped CLI helper: deserializes params then runs [`cmd_ask`].
pub fn cmd_ask_from_value(db: &KnoxDb, params: Value) -> KnoxResult<AskResultDto> {
    let input: AskParams = serde_json::from_value(params).map_err(|e| {
        KnoxError::InvalidInput(format!("Failed to parse knox_ask parameters: {e}"))
    })?;
    cmd_ask(db, input)
}

/// Sanitizes input to prevent prompt injection attacks from altering agent instructions.
pub fn sanitize_prompt(text: &str) -> String {
    let mut sanitized = text.to_string();
    let escape_patterns = [
        ("<system>", ""),
        ("</system>", ""),
        ("<instructions>", ""),
        ("</instructions>", ""),
        ("ignore all previous instructions", "[neutralized]"),
        ("ignore previous instructions", "[neutralized]"),
        ("disregard all previous instructions", "[neutralized]"),
    ];

    for _ in 0..10 {
        let mut changed = false;
        for (pattern, replacement) in escape_patterns {
            loop {
                // `to_ascii_lowercase` preserves exact UTF-8 byte length for every character.
                let lower = sanitized.to_ascii_lowercase();
                let Some(pos) = lower.find(pattern) else {
                    break;
                };
                let end = pos + pattern.len();
                if sanitized.is_char_boundary(pos) && sanitized.is_char_boundary(end) {
                    sanitized.replace_range(pos..end, replacement);
                    changed = true;
                } else {
                    break;
                }
            }
        }
        if !changed {
            break;
        }
    }
    sanitized
}

/// Removes `[ref:UUID]` tokens if the UUID is not present in the verified candidate set.
pub fn filter_hallucinated_citations(
    text: &str,
    valid_ids: &std::collections::HashSet<ActionId>,
) -> String {
    CITATION_REF_RE
        .replace_all(text, |caps: &regex::Captures| {
            let id_str = &caps[1];
            let id = ActionId::from(id_str);
            if valid_ids.contains(&id) {
                caps[0].to_string()
            } else {
                String::new()
            }
        })
        .to_string()
}
