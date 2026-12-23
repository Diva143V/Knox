//! Guardrail pre-flight check command.
//!
//! Business logic for `knox_check`: validates target files, renames `intent`
//! to `proposed_action`, and delegates to the guardrail rule matcher with a
//! token budget (default 600).

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::commands::guardrails::{CheckGuardrailsParams, cmd_check_guardrails};
use crate::core::budget::{DEFAULT_CHECK_BUDGET, truncate_to_budget};
use crate::core::error::{KnoxError, KnoxResult};
use crate::storage::db::KnoxDb;

/// Input for `knox_check` (CLI / orchestration).
#[derive(Debug, Deserialize, Default)]
pub struct CheckParams {
    pub files: Vec<String>,
    #[serde(default)]
    pub intent: Option<String>,
    #[serde(default)]
    pub proposed_action: Option<String>,
    #[serde(default)]
    pub budget: Option<usize>,
    #[serde(default)]
    pub strict: Option<bool>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub project: Option<String>,
    #[serde(default)]
    pub symbols: Vec<String>,
}

/// Budgeted guardrail report returned by `cmd_check`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckResult {
    pub pass: bool,
    pub violations_count: usize,
    pub violations: Vec<String>,
    pub violation_details: Vec<crate::commands::guardrails::GuardrailViolationDetail>,
    pub decision_count: usize,
    pub open_doubts_count: usize,
    pub open_doubts: Vec<crate::core::types::KnoxAction>,
    pub files: Vec<String>,
    pub active_constraints_count: usize,
    pub active_constraints: Vec<crate::core::types::KnoxAction>,
    pub superseded_patterns: Vec<crate::core::types::KnoxAction>,
    pub markdown: String,
    pub budget: usize,
    pub budget_used: usize,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Runs a pre-flight guardrail check through the backend-agnostic [`crate::storage::store::KnoxStore`] seam.
pub fn cmd_check_store(
    store: &dyn crate::storage::store::KnoxStore,
    params: &CheckParams,
) -> KnoxResult<crate::storage::store::GuardrailReport> {
    store.check_guardrails(crate::storage::store::GuardrailCheck {
        project: params.project.clone(),
        files: params.files.clone(),
        symbols: params.symbols.clone(),
        intent: params
            .intent
            .clone()
            .or_else(|| params.proposed_action.clone()),
        strict: params.strict.unwrap_or(false),
    })
}

/// Runs the pre-flight guardrail check for `knox_check`.
pub fn cmd_check(db: &KnoxDb, params: CheckParams) -> KnoxResult<CheckResult> {
    let start_instant = std::time::Instant::now();
    let budget = params.budget.unwrap_or(DEFAULT_CHECK_BUDGET);

    if params.files.is_empty() || params.files.iter().any(|path| path.trim().is_empty()) {
        return Err(KnoxError::InvalidInput(
            "check requires at least one non-empty file path".to_string(),
        ));
    }

    let proposed_action = params.proposed_action.or(params.intent);

    let format = params.format.unwrap_or_else(|| "markdown".to_string());

    let guardrails = cmd_check_guardrails(
        db,
        CheckGuardrailsParams {
            files: params.files,
            proposed_action,
            strict: params.strict,
            project: params.project.clone(),
            symbols: params.symbols,
            format: Some(format),
        },
    )?;

    let markdown = guardrails.markdown.as_deref().unwrap_or("");
    let (md, budget_used, truncated) = truncate_to_budget(markdown, budget);
    let reason = guardrails.reason.clone();

    let latency_ms = start_instant.elapsed().as_millis() as u64;
    crate::storage::record_query_log_best_effort(
        db,
        &crate::core::types::QueryLogEntry {
            id: format!("ql_{}", uuid::Uuid::new_v4().simple()),
            ts_ms: chrono::Utc::now().timestamp_millis(),
            tool: "knox_check".to_string(),
            project_id: params.project,
            rows: guardrails.decision_count,
            tokens: budget_used,
            latency_ms,
            reason: reason.clone(),
        },
    );

    Ok(CheckResult {
        pass: guardrails.pass,
        violations_count: guardrails.violations_count,
        violations: guardrails.violations,
        violation_details: guardrails.violation_details,
        decision_count: guardrails.decision_count,
        open_doubts_count: guardrails.open_doubts_count,
        open_doubts: guardrails.open_doubts,
        files: guardrails.files,
        active_constraints_count: guardrails.active_constraints_count,
        active_constraints: guardrails.active_constraints,
        superseded_patterns: guardrails.superseded_patterns,
        markdown: md,
        budget,
        budget_used,
        truncated,
        reason,
    })
}

/// JSON adapter used by CLI and MCP transport boundaries.
pub fn cmd_check_from_value(db: &KnoxDb, params: Value) -> KnoxResult<CheckResult> {
    let mut input: CheckParams = serde_json::from_value(params)
        .map_err(|e| KnoxError::InvalidInput(format!("check params must be an object: {e}")))?;
    if input.proposed_action.is_none()
        && let Some(intent) = input.intent.take()
    {
        input.proposed_action = Some(intent);
    }
    cmd_check(db, input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn adapts_intent_to_guardrail_proposal() {
        let db = KnoxDb::open_memory().unwrap();
        let result = cmd_check_from_value(
            &db,
            json!({"files": ["src/parser.rs"], "intent": "change parser"}),
        )
        .unwrap();
        assert!(result.violations.is_empty());
        assert_eq!(result.files[0], "src/parser.rs");
        assert!(result.budget_used <= result.budget);
    }

    #[test]
    fn truncates_to_budget() {
        let db = KnoxDb::open_memory().unwrap();
        let result =
            cmd_check_from_value(&db, json!({"files": ["src/parser.rs"], "budget": 10})).unwrap();
        assert!(result.budget_used <= 10);
    }
}
