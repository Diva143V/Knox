//! MCP JSON adapter for guardrail checks (delegates to `commands::guardrails`).

use serde_json::Value;

use crate::commands::guardrails::{CheckGuardrailsParams, cmd_check_guardrails};
use crate::core::error::{KnoxError, KnoxResult};
use crate::storage::db::KnoxDb;

pub use crate::commands::guardrails::{
    match_rejected_alternative, match_rejected_alternative_threshold,
};

/// MCP `tools/call` entry for legacy `knox_check_guardrails` routing.
pub fn handle_check_guardrails(db: &KnoxDb, params: Value) -> KnoxResult<Value> {
    let input: CheckGuardrailsParams = serde_json::from_value(params)
        .map_err(|e| KnoxError::InvalidInput(format!("Invalid check_guardrails params: {e}")))?;
    let result = cmd_check_guardrails(db, input)?;
    Ok(serde_json::to_value(result).map_err(KnoxError::Json)?)
}