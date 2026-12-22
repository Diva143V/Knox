//! Write-path integrity guards replacing legacy SQLite v9 schema triggers.
//!
//! Mapping to v9 triggers in `src/storage/migrations.rs`:
//! - [`validate_edge_type`]: enforces canonical causal edge types (`edges_ai_caused_by`, `edges_au_caused_by`, `edges_au_supersedes`, `edges_ai_action_relations`).
//! - [`validate_no_self_loop`] / [`validate_action_write`]: prevents empty required fields and self-referential parent/edge cycles.
//! - [`validate_edge_targets`]: replaces `edges_bi_check_to_id` (`to_id` must exist in `actions` or `refs`/code keys, and `from_id` must exist in `actions`).
//! - [`validate_bitemporal_close`]: enforces monotonic bi-temporal close timestamps (`closed_at >= valid_from`).
//! - [`is_noise_action`]: soft write filter dropping low-signal observations while preserving high-signal records.

use std::collections::HashSet;

use chrono::{DateTime, Utc};

use crate::core::error::{KnoxError, KnoxResult};
use crate::core::types::KnoxAction;

/// Canonical causal edge types permitted in the RelateDB knowledge graph.
pub const VALID_EDGE_TYPES: &[&str] = &[
    "caused_by",
    "supersedes",
    "implements",
    "depends_on",
    "verifies",
    "reverts",
    "resolves",
];

/// Maximum WAL chunk payload size written in a single flush (60 MiB).
pub const MAX_WAL_CHUNK_BYTES: usize = 60 * 1024 * 1024;

/// Default logical graph size ceiling (snapshot + WAL) before writes are rejected (512 MiB).
pub const DEFAULT_LOGICAL_GRAPH_SIZE_LIMIT_BYTES: u64 = 512 * 1024 * 1024;

/// Validates that `edge_type` belongs to [`VALID_EDGE_TYPES`].
pub fn validate_edge_type(edge_type: &str) -> KnoxResult<()> {
    if VALID_EDGE_TYPES.contains(&edge_type) {
        Ok(())
    } else {
        Err(KnoxError::InvalidRelation(format!(
            "Unsupported causal edge type '{edge_type}'"
        )))
    }
}

/// Rejects self-loop edges where `from_id == to_id`.
pub fn validate_no_self_loop(from_id: &str, to_id: &str) -> KnoxResult<()> {
    if from_id == to_id {
        return Err(KnoxError::Cycle(format!(
            "Self-loop edge rejected for node '{from_id}'"
        )));
    }
    Ok(())
}

/// Validates polymorphic edge endpoints, replacing SQLite's `edges_bi_check_to_id` trigger.
///
/// Ensures `from_id` exists in `known_action_ids` and `to_id` exists in either
/// `known_action_ids` or `known_code_keys`.
pub fn validate_edge_targets(
    from_id: &str,
    to_id: &str,
    known_action_ids: &HashSet<String>,
    known_code_keys: &HashSet<String>,
) -> KnoxResult<()> {
    if !known_action_ids.contains(from_id) {
        return Err(KnoxError::InvalidRelation(format!(
            "Source action '{from_id}' does not exist"
        )));
    }
    if !known_action_ids.contains(to_id) && !known_code_keys.contains(to_id) {
        return Err(KnoxError::InvalidRelation(format!(
            "Foreign key integrity violation: target '{to_id}' must exist in actions or code keys"
        )));
    }
    Ok(())
}

/// Validates required fields and non-self-parenting before persisting a [`KnoxAction`].
pub fn validate_action_write(action: &KnoxAction) -> KnoxResult<()> {
    if action.actor.trim().is_empty() {
        return Err(KnoxError::InvalidInput(
            "Action actor cannot be empty".to_string(),
        ));
    }
    if action.action_type.trim().is_empty() {
        return Err(KnoxError::InvalidInput(
            "Action type cannot be empty".to_string(),
        ));
    }
    if action.summary.trim().is_empty() {
        return Err(KnoxError::InvalidInput(
            "Action summary cannot be empty".to_string(),
        ));
    }
    if let Some(ref parent) = action.parent_action_id
        && parent.0 == action.id.0
    {
        return Err(KnoxError::Cycle(format!(
            "Action '{}' cannot reference itself as parent",
            action.id.0
        )));
    }
    Ok(())
}

/// Enforces bi-temporal monotonicity (`closed_at >= valid_from`).
pub fn validate_bitemporal_close(
    valid_from: DateTime<Utc>,
    closed_at: DateTime<Utc>,
) -> KnoxResult<()> {
    if closed_at < valid_from {
        return Err(KnoxError::InvalidInput(
            "Bi-temporal closedAt cannot precede validFrom".to_string(),
        ));
    }
    Ok(())
}

/// Returns `true` for low-signal observation actions that should be skipped on write.
pub fn is_noise_action(action: &KnoxAction) -> bool {
    let kind = action.action_type.to_ascii_lowercase();
    if matches!(
        kind.as_str(),
        "decision" | "doubt" | "guardrail" | "fix" | "adr" | "handoff" | "plan"
    ) {
        return false;
    }
    let summary = action.summary.trim().to_ascii_lowercase();
    if summary.is_empty() {
        return true;
    }
    if matches!(
        summary.as_str(),
        "ok" | "done" | "thanks" | "got it" | "sure" | "acknowledged"
    ) {
        return true;
    }
    let read_only_prefixes = ["read_file ", "list_dir ", "grep ", "ls ", "cat ", "viewed "];
    kind == "observation" && read_only_prefixes.iter().any(|p| summary.starts_with(p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_validate_edge_type_rejects_parent() {
        assert!(validate_edge_type("caused_by").is_ok());
        assert!(validate_edge_type("supersedes").is_ok());
        assert!(validate_edge_type("parent").is_err());
    }

    #[test]
    fn test_validate_edge_targets() {
        let mut actions = HashSet::new();
        actions.insert("a1".to_string());
        actions.insert("a2".to_string());
        let mut code = HashSet::new();
        code.insert("src/lib.rs".to_string());

        assert!(validate_edge_targets("a1", "a2", &actions, &code).is_ok());
        assert!(validate_edge_targets("a1", "src/lib.rs", &actions, &code).is_ok());
        assert!(validate_edge_targets("missing", "a2", &actions, &code).is_err());
        assert!(validate_edge_targets("a1", "missing", &actions, &code).is_err());
    }

    #[test]
    fn test_bitemporal_close_monotonicity() {
        let now = Utc::now();
        let earlier = now - chrono::Duration::seconds(10);
        assert!(validate_bitemporal_close(earlier, now).is_ok());
        assert!(validate_bitemporal_close(now, earlier).is_err());
    }

    #[test]
    fn test_noise_filter_keeps_high_signal() {
        let decision = KnoxAction {
            actor: "agent".to_string(),
            action_type: "decision".to_string(),
            summary: "ok".to_string(),
            ..Default::default()
        };
        assert!(!is_noise_action(&decision));
        let noise = KnoxAction {
            actor: "agent".to_string(),
            action_type: "observation".to_string(),
            summary: "read_file src/main.rs".to_string(),
            ..Default::default()
        };
        assert!(is_noise_action(&noise));
    }
}
