//! Context query command.
//!
//! Business logic for `knox_context`: builds a query filter, executes the
//! search, ranks results, packs within a token budget, and renders the
//! response in the requested format.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::core::budget::{
    DEFAULT_CONTEXT_BUDGET, MAX_CONTEXT_BUDGET, estimate_tokens, truncate_to_budget,
};
use crate::core::error::KnoxResult;
use crate::core::format::{format_compact_digest_with_reason, format_markdown_digest_with_reason};
use crate::core::ids::SessionId;
use crate::core::types::QueryFilter;
use crate::ingest::summary::normalize_query_file_path;
use crate::models::router::ModelRouter;
use crate::retrieval::pack::pack_actions;
use crate::retrieval::rank::rank_actions_hybrid;
use crate::storage::db::KnoxDb;
use crate::storage::queries::query_actions;

/// Input parameters for `knox_context`.
#[derive(Debug, Deserialize, Default)]
pub struct ContextParams {
    /// Optional file path filter.
    pub file_path: Option<String>,
    /// Optional list of files to inspect (alias for file_path / multiple files).
    #[serde(default)]
    pub files: Vec<String>,
    /// Project scope filter (optional in input; resolved to active session or workspace ".").
    pub project: Option<String>,
    /// Optional session identifier filter.
    pub session_id: Option<String>,
    /// Optional actor name filter.
    pub actor: Option<String>,
    /// Optional ISO 8601 timestamp string filter.
    pub since: Option<String>,
    /// Optional flag to restrict to non-superseded actions (defaults to true).
    pub current_only: Option<bool>,
    /// Optional tags filter.
    #[serde(default)]
    pub tags: Vec<String>,
    /// Optional maximum results to return (defaults to 20).
    pub limit: Option<usize>,
    /// Optional filter by action type (e.g. "decide", "write").
    #[serde(default)]
    pub action_type: Option<String>,
    /// Optional filter by touched code symbols.
    #[serde(default)]
    pub symbols: Vec<String>,
    /// Optional keyword search query across summaries and rationales.
    #[serde(default)]
    pub query: Option<String>,
    /// Output representation format ("markdown" | "json" | "compact", defaults to "markdown").
    #[serde(default)]
    pub format: Option<String>,
    /// Synthesize context into categorised decisions, symbols, and constraints.
    #[serde(default)]
    pub synthesis: Option<bool>,
    /// Optional maximum response size in estimated tokens.
    pub budget: Option<usize>,
    /// Optional pagination cursor from a previous page's `next` field.
    #[serde(default)]
    pub cursor: Option<String>,
    /// View type (e.g. "context", "file", "symbol", "query") passed from MCP schema.
    #[serde(default)]
    pub view: Option<String>,
}

/// Budgeted context response for `knox_context`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContextResult {
    pub view: String,
    pub results: Value,
    pub total_count: usize,
    pub has_more: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub markdown: Option<String>,
    pub budget: usize,
    pub budget_used: usize,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
}

/// Runs the context query for `knox_context`.
///
/// Builds a `QueryFilter` from params, executes the search, ranks results,
/// packs within the token budget, and renders in the requested format.
pub fn cmd_context(db: &KnoxDb, input: ContextParams) -> KnoxResult<ContextResult> {
    let start_instant = std::time::Instant::now();

    // Early budget validation
    let budget = input.budget.unwrap_or(DEFAULT_CONTEXT_BUDGET);
    if budget == 0 || budget > MAX_CONTEXT_BUDGET {
        return Err(crate::core::error::KnoxError::InvalidInput(format!(
            "'budget' must be between 1 and {MAX_CONTEXT_BUDGET}"
        )));
    }

    // Coalesce file_path from file_path or files alias
    let resolved_file_path = input
        .file_path
        .clone()
        .or_else(|| input.files.first().cloned());

    // Validate view mode and enforce parameter contracts
    let view_mode = input.view.as_deref().unwrap_or("context");
    match view_mode {
        "context" => {}
        "file" => {
            if resolved_file_path.is_none() {
                return Err(crate::core::error::KnoxError::InvalidInput(
                    "view 'file' requires 'file_path' or 'files'".to_string(),
                ));
            }
        }
        "symbol" => {
            if input.symbols.is_empty() {
                return Err(crate::core::error::KnoxError::InvalidInput(
                    "view 'symbol' requires non-empty 'symbols'".to_string(),
                ));
            }
        }
        "query" => {
            if input
                .query
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
            {
                return Err(crate::core::error::KnoxError::InvalidInput(
                    "view 'query' requires non-empty 'query'".to_string(),
                ));
            }
        }
        other => {
            return Err(crate::core::error::KnoxError::InvalidInput(format!(
                "Invalid view '{other}': must be one of 'context', 'file', 'symbol', or 'query'"
            )));
        }
    }

    // Resolve project: explicit param -> session lookup -> "." workspace fallback -> fail closed
    let project = if let Some(ref p) = input.project {
        p.clone()
    } else if let Some(ref s_id) = input.session_id {
        if let Ok(Some(s)) = crate::storage::sessions::get_session(
            db,
            &crate::core::ids::SessionId::from(s_id.as_str()),
        ) {
            s.project_id
                .map(|pid| pid.0)
                .unwrap_or_else(|| ".".to_string())
        } else if let Ok(Some(p)) = crate::git::resolve_project_identifier(db, ".") {
            p
        } else {
            return Err(crate::core::error::KnoxError::NoScope(
                "project is required — cross-project reads are rejected. Specify 'project' or run from an initialized workspace.".to_string(),
            ));
        }
    } else if let Ok(Some(p)) = crate::git::resolve_project_identifier(db, ".") {
        p
    } else {
        return Err(crate::core::error::KnoxError::NoScope(
            "project is required — cross-project reads are rejected. Specify 'project' or run from an initialized workspace.".to_string(),
        ));
    };

    let since_dt = if let Some(ref s) = input.since {
        Some(
            DateTime::parse_from_rfc3339(s)
                .map(|dt| dt.with_timezone(&Utc))
                .map_err(|e| {
                    crate::core::error::KnoxError::InvalidInput(format!(
                        "Invalid 'since' timestamp format: {e}"
                    ))
                })?,
        )
    } else {
        None
    };

    let ranking_file = resolved_file_path.clone();
    let ranking_symbols = input.symbols.clone();
    let ranking_query = input.query.clone();
    let filter = QueryFilter {
        file_path: resolved_file_path.as_deref().map(normalize_query_file_path),
        file_path_exact: false,
        project: Some(project.clone()),
        session_id: input.session_id.map(SessionId::from),
        actor: input.actor,
        since: since_dt,
        current_only: input.current_only.unwrap_or(true),
        tags: input.tags,
        limit: input.limit.unwrap_or(20),
        action_type: input.action_type,
        symbols: input.symbols,
        query: input.query,
        cursor: input.cursor,
    };

    let mut result = query_actions(db, &filter)?;
    let config = crate::core::config::KnoxConfig::from_env();
    let router = ModelRouter::for_project(&config, Some(db), Some(&project));
    result.results = rank_actions_hybrid(
        result.results,
        ranking_file.as_deref(),
        &ranking_symbols,
        ranking_query.as_deref(),
        Some(&router),
        Some(db),
    );

    let format_mode = input
        .format
        .as_deref()
        .unwrap_or("markdown")
        .to_ascii_lowercase();
    let (packed_results, packed_truncated) = pack_actions(&result.results, budget);

    let title = match view_mode {
        "file" => format!(
            "Context for `{}`",
            resolved_file_path.as_deref().unwrap_or("")
        ),
        "symbol" => format!("Symbol Context for `{}`", ranking_symbols.join(", ")),
        "query" => format!(
            "Query Context for `{}`",
            ranking_query.as_deref().unwrap_or("")
        ),
        _ => {
            if let Some(ref fp) = resolved_file_path {
                format!("Context for `{fp}`")
            } else {
                "Active Knox Context".to_string()
            }
        }
    };
    let compact = format_compact_digest_with_reason(&packed_results, result.reason.as_deref());

    if format_mode == "json" {
        let structured = serde_json::to_value(&result)?;
        let structured_tokens = estimate_tokens(&serde_json::to_string(&structured)?);
        if structured_tokens <= budget {
            let latency_ms = start_instant.elapsed().as_millis() as u64;
            crate::storage::record_query_log_best_effort(
                db,
                &crate::core::types::QueryLogEntry {
                    id: format!("ql_{}", uuid::Uuid::new_v4().simple()),
                    ts_ms: Utc::now().timestamp_millis(),
                    tool: "knox_context".to_string(),
                    project_id: Some(project.clone()),
                    rows: result.results.len(),
                    tokens: structured_tokens,
                    latency_ms,
                    reason: result.reason.clone(),
                },
            );
            return Ok(ContextResult {
                view: view_mode.to_string(),
                results: structured,
                total_count: result.total_count,
                has_more: result.has_more,
                next: result.next,
                markdown: None,
                budget,
                budget_used: structured_tokens,
                truncated: false,
                reason: result.reason.clone(),
                mode: None,
            });
        }
    }

    let is_grouped = input.synthesis.unwrap_or(false) || format_mode == "grouped";
    let rendered = if format_mode == "compact" || format_mode == "json" {
        compact
    } else {
        format_markdown_digest_with_reason(
            &title,
            &packed_results,
            is_grouped,
            result.reason.as_deref(),
        )
    };
    let (md, budget_used, truncated) = truncate_to_budget(&rendered, budget);
    let truncated = truncated || packed_truncated;
    let next_cursor = if packed_truncated && !packed_results.is_empty() {
        packed_results.last().map(|a| {
            crate::storage::queries::encode_cursor(a.timestamp.timestamp_millis(), a.id.as_str())
        })
    } else {
        result.next.clone()
    };
    let response = ContextResult {
        view: view_mode.to_string(),
        results: if truncated {
            Value::Null
        } else {
            serde_json::to_value(&result.results)?
        },
        total_count: result.total_count,
        has_more: result.has_more || packed_truncated || truncated,
        next: next_cursor,
        markdown: Some(md),
        budget,
        budget_used,
        truncated,
        reason: result.reason.clone(),
        mode: if is_grouped {
            Some("grouped".to_string())
        } else {
            None
        },
    };

    let latency_ms = start_instant.elapsed().as_millis() as u64;
    crate::storage::record_query_log_best_effort(
        db,
        &crate::core::types::QueryLogEntry {
            id: format!("ql_{}", uuid::Uuid::new_v4().simple()),
            ts_ms: Utc::now().timestamp_millis(),
            tool: "knox_context".to_string(),
            project_id: Some(project.clone()),
            rows: packed_results.len(),
            tokens: budget_used,
            latency_ms,
            reason: result.reason.clone(),
        },
    );

    Ok(response)
}

/// Compact context surface with default format and budget.
///
/// Sets `format` to `"compact"` and `budget` to `DEFAULT_CONTEXT_BUDGET`
/// when not already present, then delegates to `cmd_context`.
pub fn cmd_context_compact(db: &KnoxDb, mut input: ContextParams) -> KnoxResult<ContextResult> {
    if input.format.is_none() {
        input.format = Some("compact".to_string());
    }
    if input.budget.is_none() {
        input.budget = Some(DEFAULT_CONTEXT_BUDGET);
    }
    cmd_context(db, input)
}

/// JSON adapter used by CLI and MCP transport boundaries.
pub fn cmd_context_from_value(db: &KnoxDb, params: Value) -> KnoxResult<ContextResult> {
    let input: ContextParams = serde_json::from_value(params).map_err(|e| {
        crate::core::error::KnoxError::InvalidInput(format!("Invalid context params: {e}"))
    })?;
    cmd_context(db, input)
}

/// JSON adapter for the compact context surface.
pub fn cmd_context_compact_from_value(db: &KnoxDb, params: Value) -> KnoxResult<ContextResult> {
    let input: ContextParams = serde_json::from_value(params).map_err(|e| {
        crate::core::error::KnoxError::InvalidInput(format!("Invalid context params: {e}"))
    })?;
    cmd_context_compact(db, input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::ids::ActionId;
    use crate::core::types::KnoxAction;
    use serde_json::json;

    #[test]
    fn context_defaults_to_current_only() {
        let db = KnoxDb::open_memory().unwrap();
        let session = crate::storage::sessions::start_session(&db, "gemini", Some("demo")).unwrap();
        let project_id = crate::core::ids::ProjectId("demo".to_string());

        let old_act = KnoxAction {
            id: ActionId::new(),
            actor: "gemini".to_string(),
            action_type: "write".to_string(),
            summary: "Old summary".to_string(),
            files: vec!["src/lib.rs".to_string()],
            tags: vec![],
            confidence: None,
            is_current: false,
            timestamp: Utc::now(),
            session_id: Some(session.id.clone()),
            parent_action_id: None,
            supersedes: None,
            project_id: Some(project_id.clone()),
            ..Default::default()
        };
        crate::storage::nodes::insert_action(&db, &old_act).unwrap();

        let new_act = KnoxAction {
            id: ActionId::new(),
            actor: "gemini".to_string(),
            action_type: "write".to_string(),
            summary: "New summary".to_string(),
            files: vec!["src/lib.rs".to_string()],
            tags: vec![],
            confidence: None,
            is_current: true,
            timestamp: Utc::now(),
            session_id: Some(session.id.clone()),
            parent_action_id: None,
            supersedes: None,
            project_id: Some(project_id),
            ..Default::default()
        };
        crate::storage::nodes::insert_action(&db, &new_act).unwrap();

        let res = cmd_context_from_value(&db, json!({ "project": "demo" })).unwrap();
        assert_eq!(res.total_count, 1);
    }

    #[test]
    fn context_returns_budget_metadata_and_compact_output() {
        let db = KnoxDb::open_memory().unwrap();
        let action = KnoxAction {
            id: ActionId::new(),
            actor: "gemini".to_string(),
            action_type: "write".to_string(),
            summary: "Update parser".to_string(),
            files: vec!["src/parser.rs".to_string()],
            timestamp: Utc::now(),
            project_id: Some(crate::core::ids::ProjectId("demo".to_string())),
            ..Default::default()
        };
        crate::storage::nodes::insert_action(&db, &action).unwrap();

        let result = cmd_context_compact_from_value(&db, json!({ "project": "demo" })).unwrap();
        assert_eq!(result.budget, DEFAULT_CONTEXT_BUDGET);
        assert!(!result.markdown.as_deref().unwrap().contains("###"));
        assert!(!result.truncated);
    }

    #[test]
    fn context_rejects_invalid_budget() {
        let db = KnoxDb::open_memory().unwrap();
        let error =
            cmd_context_from_value(&db, json!({ "project": "demo", "budget": 0 })).unwrap_err();
        assert!(error.to_string().contains("between 1 and"));
    }

    #[test]
    fn json_context_falls_back_to_bounded_output() {
        let db = KnoxDb::open_memory().unwrap();
        crate::storage::nodes::insert_project(
            &db,
            &crate::core::types::Project {
                id: crate::core::ids::ProjectId("demo".to_string()),
                name: "demo".to_string(),
                path: "demo".to_string(),
                remote: None,
                created_at: Utc::now(),
            },
        )
        .unwrap();
        for index in 0..10 {
            let action = KnoxAction {
                id: ActionId::new(),
                actor: "gemini".to_string(),
                action_type: "write".to_string(),
                summary: format!("A long context summary with details {index}"),
                files: vec!["src/parser.rs".to_string()],
                timestamp: Utc::now(),
                project_id: Some(crate::core::ids::ProjectId("demo".to_string())),
                ..Default::default()
            };
            crate::storage::nodes::insert_action(&db, &action).unwrap();
        }

        let result = cmd_context_from_value(
            &db,
            json!({ "project": "demo", "format": "json", "budget": 20 }),
        )
        .unwrap();
        assert!(result.truncated);
        assert!(result.results.is_null());
        assert!(result.budget_used <= 20);
    }
}
