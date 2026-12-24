//! Session handoff command.
//!
//! Business logic for `knox_handoff`: computes a context digest for the
//! session, closes it if open, and returns the digest for the next session.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::commands::context::{ContextParams, ContextResult, cmd_context_compact};
use crate::core::budget::DEFAULT_HANDOFF_BUDGET;
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::SessionId;
use crate::storage::db::KnoxDb;

/// Input parameters for `knox_handoff`.
#[derive(Debug, Deserialize)]
pub struct HandoffParams {
    pub session_id: String,
    pub budget: Option<usize>,
    pub actor: Option<String>,
    pub project: Option<String>,
}

/// Response for `knox_handoff`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HandoffResult {
    pub status: String,
    pub session_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<String>,
    pub contradictions: usize,
    pub digest: ContextResult,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Runs the session handoff for `knox_handoff`.
///
/// Produces a context digest for the session, ends the session if it is
/// still open, and returns the digest along with close metadata.
pub fn cmd_handoff(db: &KnoxDb, input: HandoffParams) -> KnoxResult<HandoffResult> {
    let start_instant = std::time::Instant::now();
    let session_id = input.session_id.trim();
    if session_id.is_empty() {
        return Err(KnoxError::InvalidInput(
            "Session ID must not be empty".to_string(),
        ));
    }

    let id = SessionId::from(session_id);
    let session = crate::storage::sessions::get_session(db, &id)?
        .ok_or_else(|| KnoxError::SessionNotFound(session_id.to_string()))?;
    let requested_project = input
        .project
        .as_deref()
        .map(|project| crate::git::resolve_project_identifier(db, project))
        .transpose()?;
    if input
        .actor
        .as_deref()
        .is_some_and(|actor| actor.trim() != session.actor)
        || requested_project.is_some_and(|project| {
            project.as_deref() != session.project_id.as_ref().map(|id| id.as_str())
        })
    {
        return Err(KnoxError::SessionNotFound(session_id.into()));
    }
    let project_id_str = session.project_id.as_ref().map(|p| p.to_string());
    let digest = cmd_context_compact(
        db,
        ContextParams {
            session_id: Some(session_id.to_string()),
            project: project_id_str.clone(),
            budget: Some(input.budget.unwrap_or(DEFAULT_HANDOFF_BUDGET)),
            format: Some("compact".to_string()),
            current_only: Some(true),
            ..Default::default()
        },
    )?;
    let closed = if session.is_open {
        crate::storage::sessions::end_session(db, &id)?
    } else {
        session
    };

    let reason = digest.reason.clone();
    let latency_ms = start_instant.elapsed().as_millis() as u64;
    let rows = if digest.results.is_array() {
        digest.results.as_array().map(|a| a.len()).unwrap_or(0)
    } else {
        0
    };

    crate::storage::record_query_log_best_effort(
        db,
        &crate::core::types::QueryLogEntry {
            id: format!("ql_{}", uuid::Uuid::new_v4().simple()),
            ts_ms: chrono::Utc::now().timestamp_millis(),
            tool: "knox_handoff".to_string(),
            project_id: project_id_str,
            rows,
            tokens: digest.budget_used,
            latency_ms,
            reason: reason.clone(),
        },
    );

    let contradiction_count =
        crate::storage::handoff::count_session_contradictions(db, session_id).unwrap_or(0);

    Ok(HandoffResult {
        status: "closed".to_string(),
        session_id: session_id.to_string(),
        ended_at: closed.ended_at.map(|time| time.to_rfc3339()),
        contradictions: contradiction_count,
        digest,
        reason,
    })
}

/// JSON adapter used by CLI and MCP transport boundaries.
pub fn cmd_handoff_from_value(db: &KnoxDb, params: Value) -> KnoxResult<HandoffResult> {
    let input: HandoffParams = serde_json::from_value(params)
        .map_err(|e| KnoxError::InvalidInput(format!("Invalid handoff params: {e}")))?;
    cmd_handoff(db, input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn returns_digest_and_closes_session() {
        let db = KnoxDb::open_memory().unwrap();
        let session = crate::storage::sessions::start_session(&db, "gemini", Some("demo")).unwrap();
        let result = cmd_handoff_from_value(
            &db,
            json!({"session_id": session.id.to_string(), "budget": 100}),
        )
        .unwrap();
        assert_eq!(result.status, "closed");
        assert!(
            !crate::storage::sessions::get_session(&db, &session.id)
                .unwrap()
                .unwrap()
                .is_open
        );
    }
}
