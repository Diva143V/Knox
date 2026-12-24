//! MCP JSON adapter for `knox_ask` (delegates to `commands::ask`).

use serde_json::{Value, json};

use crate::commands::ask::{AskParams, execute_ask_with_history as knox_execute_ask_with_history};
use crate::core::config::KnoxConfig;
use crate::core::error::{KnoxError, KnoxResult};
use crate::storage::db::KnoxDb;

pub use crate::commands::ask::{
    AskCitationDto, AskResultDto, execute_ask, filter_hallucinated_citations, sanitize_prompt,
};

/// MCP `tools/call` entry enforcing explicit project scope for agents.
pub fn handle_ask(db: &KnoxDb, params: Value) -> KnoxResult<Value> {
    let input: AskParams = serde_json::from_value(params).map_err(|e| {
        KnoxError::InvalidInput(format!("Failed to parse knox_ask parameters: {e}"))
    })?;

    if input.question.trim().is_empty() {
        return Err(KnoxError::InvalidInput(
            "'question' parameter cannot be empty".to_string(),
        ));
    }

    let project_str = input.project.as_deref().unwrap_or("").trim();
    if project_str.is_empty() {
        return Err(KnoxError::NoScope(
            "no project scope provided — pass `project` to scope the call".to_string(),
        ));
    }

    let mut config = KnoxConfig::from_env();
    if let Some(ref profile) = input.model_profile {
        config.model_profile = profile.clone();
    }
    let res = knox_execute_ask_with_history(
        db,
        &config,
        &input.question,
        Some(project_str),
        input.file_path.as_deref(),
        input.strict_citations,
        &input.history,
    )?;

    Ok(json!({
        "question": res.question,
        "answer": res.answer,
        "citations": res.citations,
        "citations_count": res.citations_count,
        "grounded": res.grounded,
        "model": res.model,
        "reasoning_trace": res.reasoning_trace,
        "hops_executed": res.hops_executed,
        "graph_edges": res.graph_edges,
        "strategy": res.strategy,
        "stopped_reason": res.stopped_reason,
    }))
}
