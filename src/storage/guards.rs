use chrono::{DateTime, Utc};

use crate::core::error::{KnoxError, KnoxResult};
use crate::core::types::KnoxAction;

pub const VALID_EDGE_TYPES: &[&str] = &[
    "caused_by",
    "supersedes",
    "implements",
    "depends_on",
    "verifies",
    "reverts",
    "resolves",
];

pub const MAX_WAL_CHUNK_BYTES: usize = 60 * 1024 * 1024;
pub const DEFAULT_LOGICAL_GRAPH_SIZE_LIMIT_BYTES: u64 = 512 * 1024 * 1024;

pub fn validate_edge_type(edge_type: &str) -> KnoxResult<()> {
    if VALID_EDGE_TYPES.contains(&edge_type) {
        Ok(())
    } else {
        Err(KnoxError::InvalidRelation(format!(
            "Unsupported causal edge type '{edge_type}'"
        )))
    }
}

pub fn validate_no_self_loop(from_id: &str, to_id: &str) -> KnoxResult<()> {
    if from_id == to_id {
        return Err(KnoxError::Cycle(format!(
            "Self-loop edge rejected for node '{from_id}'"
        )));
    }
    Ok(())
}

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
