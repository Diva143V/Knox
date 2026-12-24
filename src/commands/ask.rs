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
pub use crate::models::traits::{AskTurn, ChatAttachment, ReasoningStepDto};
use crate::retrieval::multihop::{
    MultiHopOptions, MultiHopRequest, OnHopCallback, run_multihop_reasoning,
};
use crate::retrieval::rank::{
    rank_actions_hybrid, rank_actions_hybrid_with_distances, rank_actions_with_distances,
};
use crate::storage::db::KnoxDb;
use crate::storage::queries::query_actions;
use crate::storage::store::HopEdge;

static CITATION_REF_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[ref:([a-zA-Z0-9_\-]+)\]").expect("citation ref regex"));

static ACTION_ID_MENTION_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\b([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|act[_-][a-zA-Z0-9_\-]+)\b",
    )
    .expect("action id mention regex")
});

fn extract_seed_keywords(question: &str) -> Vec<String> {
    const STOP: &[&str] = &[
        "the", "and", "for", "with", "that", "this", "from", "what", "when", "where", "which",
        "who", "why", "how", "explain", "decision", "led", "about", "into", "your", "have", "does",
        "did", "was", "were", "are", "can", "could", "would", "should", "tell", "show", "give",
        "read", "plan", "project",
    ];
    let mut out = Vec::new();
    for raw in question.split(|c: char| !c.is_alphanumeric() && c != '_' && c != '.' && c != '-') {
        let tok = raw.trim_matches(|c: char| c == '.' || c == '-' || c == '_');
        let lower = tok.to_ascii_lowercase();
        if tok.len() >= 3 && !STOP.contains(&lower.as_str()) && !out.contains(&lower) {
            out.push(lower);
        }
    }
    out.into_iter().take(6).collect()
}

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
    /// Optional explicit hop override. When omitted, the agent decides when to stop.
    #[serde(default)]
    pub max_hops: Option<usize>,
    /// Strategy selector: `"auto" | "agentic" | "deterministic" | "single_pass"`.
    #[serde(default)]
    pub reasoning_mode: Option<String>,
    /// Optional explicit thinking mode toggle for local/cloud models.
    #[serde(default)]
    pub enable_thinking: Option<bool>,
    /// Optional user-attached images or documents.
    #[serde(default)]
    pub attachments: Vec<ChatAttachment>,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reasoning_trace: Vec<ReasoningStepDto>,
    #[serde(default, skip_serializing_if = "is_zero_usize")]
    pub hops_executed: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub graph_edges: Vec<HopEdge>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub strategy: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub stopped_reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<String>,
}

fn is_zero_usize(v: &usize) -> bool {
    *v == 0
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
    execute_ask_store_multihop(
        store,
        config,
        question,
        project_input,
        file_path,
        strict_citations,
        history,
        &MultiHopOptions::default(),
        None,
        None,
    )
}

/// Detects simple greetings/small-talk that should skip graph retrieval completely.
pub fn is_conversational_only(question: &str) -> bool {
    let cleaned: String = question
        .to_ascii_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() || c.is_whitespace() { c } else { ' ' })
        .collect();
    let norm = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if norm.is_empty() {
        return true;
    }
    matches!(
        norm.as_str(),
        "hi" | "hello"
            | "hey"
            | "yo"
            | "sup"
            | "hiya"
            | "good morning"
            | "good afternoon"
            | "good evening"
            | "how are you"
            | "whats up"
            | "what is up"
            | "thanks"
            | "thank you"
            | "thx"
            | "ok"
            | "okay"
            | "cool"
            | "nice"
            | "bye"
            | "goodbye"
            | "who are you"
            | "help"
    )
}

/// Detects broad project-overview questions that legitimately need recent actions as seeds.
pub fn is_overview_query(question: &str) -> bool {
    let lower = question.to_ascii_lowercase();
    [
        "summarize",
        "summary",
        "overview",
        "what is this project",
        "what do you think of this project",
        "what do u think of this project",
        "recent actions",
        "recent changes",
        "what happened recently",
    ]
    .iter()
    .any(|p| lower.contains(p))
}

/// Extra per-request options for [`execute_ask_store_multihop`].
#[derive(Debug, Clone, Default)]
pub struct AskExtraOptions {
    pub enable_thinking: Option<bool>,
    pub attachments: Vec<ChatAttachment>,
}

/// Executes grounded multi-hop ask against [`crate::storage::store::KnoxStore`], optionally
/// streaming each reasoning hop through `on_hop` and supporting mid-flight cancellation.
#[allow(clippy::too_many_arguments)]
pub fn execute_ask_store_multihop(
    store: &dyn crate::storage::store::KnoxStore,
    config: &KnoxConfig,
    question: &str,
    project_input: Option<&str>,
    file_path: Option<&str>,
    strict_citations: bool,
    history: &[AskTurn],
    hop_opts: &MultiHopOptions,
    on_hop: Option<OnHopCallback<'_>>,
    cancel_flag: Option<&std::sync::atomic::AtomicBool>,
) -> KnoxResult<AskResultDto> {
    execute_ask_store_multihop_ext(
        store,
        config,
        question,
        project_input,
        file_path,
        strict_citations,
        history,
        hop_opts,
        on_hop,
        cancel_flag,
        &AskExtraOptions::default(),
    )
}

/// Extended multi-hop ask entry point accepting `enable_thinking` and `attachments`.
#[allow(clippy::too_many_arguments)]
pub fn execute_ask_store_multihop_ext(
    store: &dyn crate::storage::store::KnoxStore,
    config: &KnoxConfig,
    question: &str,
    project_input: Option<&str>,
    file_path: Option<&str>,
    strict_citations: bool,
    history: &[AskTurn],
    hop_opts: &MultiHopOptions,
    on_hop: Option<OnHopCallback<'_>>,
    cancel_flag: Option<&std::sync::atomic::AtomicBool>,
    extra: &AskExtraOptions,
) -> KnoxResult<AskResultDto> {
    let start_time = std::time::Instant::now();
    let trimmed_question = question.trim();
    if trimmed_question.is_empty() {
        return Err(KnoxError::InvalidInput(
            "'question' parameter cannot be empty".to_string(),
        ));
    }

    let project_id = project_input
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let sanitized_question = sanitize_prompt(trimmed_question);
    let history = sanitize_history(history);
    let router = ModelRouter::for_project_store(config, store, project_id.as_deref());
    router.check_egress()?;

    // Fast-path for simple greetings/small-talk: avoid seeding or traversing the graph.
    if is_conversational_only(&sanitized_question) && extra.attachments.is_empty() {
        let ask_req = AskRequest {
            question: sanitized_question,
            file_path: file_path.map(str::to_string),
            project: project_id,
            strict_citations: false,
            history,
            edges: Vec::new(),
            enable_thinking: extra.enable_thinking,
            attachments: Vec::new(),
        };
        let resp = if router.is_enabled() {
            router.answer(&ask_req, &[])?
        } else {
            crate::models::traits::AskResponse {
                answer: "Hi! Ask me anything about your project's recorded decisions, architecture, files, or causal history — or attach a file/image to discuss.".to_string(),
                citations: Vec::new(),
                confidence: 1.0,
                grounded: false,
                model: "direct-chat".to_string(),
                thinking: None,
            }
        };
        return Ok(AskResultDto {
            question: trimmed_question.to_string(),
            answer: resp.answer,
            citations: Vec::new(),
            citations_count: 0,
            model: resp.model,
            latency_ms: start_time.elapsed().as_millis() as u64,
            candidates_evaluated: 0,
            grounded: false,
            confidence: resp.confidence,
            reasoning_trace: Vec::new(),
            hops_executed: 0,
            graph_edges: Vec::new(),
            strategy: "direct_chat".to_string(),
            stopped_reason: "no_graph_needed".to_string(),
            thinking: resp.thinking,
        });
    }

    let retrieval_query = retrieval_query(&sanitized_question, &history);
    let mut seeds = Vec::new();

    // 1. Direct ID seeding: load any UUID or act_* ID mentioned in the prompt directly.
    for cap in ACTION_ID_MENTION_RE.captures_iter(&sanitized_question) {
        let id_str = &cap[1];
        let act_id = ActionId::from(id_str);
        if seeds.iter().any(|c: &crate::core::types::KnoxAction| c.id == act_id) {
            continue;
        }
        if let Ok(Some(act)) = store.get_action(&act_id) {
            seeds.push(act);
        }
    }

    // 2. Lexical seed query (skip full-sentence filter for overview queries or explicit file_path).
    let use_lexical_query = !is_overview_query(&sanitized_question) && file_path.is_none();
    if seeds.is_empty() || !use_lexical_query {
        let filter = crate::core::types::QueryFilter {
            project: project_id.clone(),
            file_path: file_path.map(str::to_string),
            query: use_lexical_query.then(|| sanitized_question.clone()),
            limit: 20,
            ..Default::default()
        };
        for act in store.query_actions(&filter)? {
            if !seeds.iter().any(|c| c.id == act.id) {
                seeds.push(act);
            }
        }
    }

    // 3. Keyword fallback when the full natural-language sentence matches 0 rows.
    if seeds.is_empty() && use_lexical_query {
        for kw in extract_seed_keywords(&sanitized_question) {
            let kw_filter = crate::core::types::QueryFilter {
                project: project_id.clone(),
                query: Some(kw),
                limit: 10,
                ..Default::default()
            };
            if let Ok(matches) = store.query_actions(&kw_filter) {
                for act in matches {
                    if !seeds.iter().any(|c| c.id == act.id) {
                        seeds.push(act);
                    }
                    if seeds.len() >= 20 {
                        break;
                    }
                }
            }
            if seeds.len() >= 20 {
                break;
            }
        }
    }

    if router.is_enabled()
        && let Ok(q_vec) = router.embed(&retrieval_query)
        && let Ok(similar) = store.vector_search(&q_vec, 10)
    {
        for (act_id, score) in similar {
            if score < 0.4 || seeds.iter().any(|c| c.id == act_id) {
                continue;
            }
            if let Ok(Some(act)) = store.get_action(&act_id)
                && (project_id.is_none()
                    || act.project_id.as_ref().map(|p| p.as_str()) == project_id.as_deref())
            {
                seeds.push(act);
            }
        }
    }

    let hop_res = run_multihop_reasoning(MultiHopRequest {
        store,
        router: &router,
        question: &sanitized_question,
        project_id: project_id.as_deref(),
        seeds,
        opts: hop_opts,
        on_hop,
        cancel_flag,
    });

    let candidates_count = hop_res.actions.len();
    let ranked = if router.is_enabled() {
        rank_actions_hybrid_with_distances(
            hop_res.actions,
            file_path,
            &[],
            Some(&retrieval_query),
            Some(&router),
            None,
            Some(&hop_res.distances),
        )
    } else {
        rank_actions_with_distances(
            hop_res.actions,
            file_path,
            &[],
            Some(&retrieval_query),
            Some(&hop_res.distances),
        )
    };

    let ask_req = AskRequest {
        question: sanitized_question,
        file_path: file_path.map(str::to_string),
        project: project_id,
        strict_citations,
        history,
        edges: hop_res.edges.clone(),
        enable_thinking: extra.enable_thinking,
        attachments: extra.attachments.clone(),
    };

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
        reasoning_trace: hop_res.trace,
        hops_executed: hop_res.hops_executed,
        graph_edges: hop_res.edges,
        strategy: hop_res.strategy,
        stopped_reason: hop_res.stopped_reason,
        thinking: resp.thinking,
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
        edges: Vec::new(),
        enable_thinking: None,
        attachments: Vec::new(),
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
        reasoning_trace: Vec::new(),
        hops_executed: 0,
        graph_edges: Vec::new(),
        strategy: "single_pass".to_string(),
        stopped_reason: "single_pass".to_string(),
        thinking: resp.thinking,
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
    if !val.reasoning_trace.is_empty() {
        out.push_str(&format!(
            "\nReasoning Path ({} hops, strategy: {}, stopped: {}):\n",
            val.hops_executed, val.strategy, val.stopped_reason
        ));
        for step in &val.reasoning_trace {
            out.push_str(&format!(
                "  [hop {}] {}: {}\n",
                step.hop, step.tool, step.summary
            ));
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
