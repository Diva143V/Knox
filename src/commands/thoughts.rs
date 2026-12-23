//! Quick thoughts, doubts, and micro-decisions recorded from the desktop shell.

use chrono::Utc;

use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::{ActionId, ProjectId};
use crate::core::types::KnoxAction;
use crate::git::resolve_project_identifier;
use crate::storage::db::KnoxDb;
use crate::storage::nodes::{insert_action, resolve_doubt as db_resolve_doubt};

/// KnoxAction fields derived from a UI thought category string.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThoughtCategoryMapping {
    pub action_type: String,
    pub significance: String,
    pub is_resolved: bool,
    pub tag: String,
}

/// Maps user-facing category labels to `KnoxAction` type, significance, and resolution state.
pub fn map_thought_category(category: &str) -> ThoughtCategoryMapping {
    let cat = category.trim().to_lowercase();
    let (action_type, significance, is_resolved) = match cat.as_str() {
        "doubt" | "question" => ("doubt", "minor", false),
        "minor_decision" | "minor" => ("decide", "minor", true),
        "major_decision" | "decision" | "decide" => ("decide", "major", true),
        "dialogue" | "conversation" => ("dialogue", "minor", true),
        _ => ("dialogue", "minor", true),
    };
    ThoughtCategoryMapping {
        action_type: action_type.to_string(),
        significance: significance.to_string(),
        is_resolved,
        tag: cat,
    }
}

/// Input for recording a quick thought from the desktop UI.
#[derive(Clone, Debug)]
pub struct RecordQuickThoughtParams {
    pub summary: String,
    pub category: String,
    pub actor: Option<String>,
    pub context_summary: Option<String>,
    pub files: Option<Vec<String>>,
    pub project: Option<String>,
}

/// Records a quick thought, doubt, or decision through the backend-agnostic [`crate::storage::store::KnoxStore`] seam.
pub fn cmd_record_quick_thought_store(
    store: &dyn crate::storage::store::KnoxStore,
    params: &RecordQuickThoughtParams,
) -> KnoxResult<String> {
    let trimmed_summary = params.summary.trim();
    if trimmed_summary.is_empty() {
        return Err(KnoxError::InvalidInput(
            "Summary must not be empty".to_string(),
        ));
    }
    let mapping = map_thought_category(&params.category);
    let action_id = ActionId::new();
    let actor_str = params
        .actor
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty())
        .unwrap_or("human")
        .to_string();
    let project_id = params
        .project
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(ProjectId::from);
    let action = KnoxAction {
        id: action_id.clone(),
        project_id: project_id.clone(),
        actor: actor_str.clone(),
        action_type: mapping.action_type,
        summary: trimmed_summary.to_string(),
        context_summary: params.context_summary.clone(),
        files: params.files.clone().unwrap_or_default(),
        tags: vec![mapping.tag],
        significance: Some(mapping.significance),
        is_resolved: Some(mapping.is_resolved),
        confidence: Some(1.0),
        seen_count: 1,
        ..Default::default()
    };
    let receipt = store.record_batch(crate::storage::store::WriteBatch {
        project_id,
        session_id: None,
        actor: actor_str,
        actions: vec![action],
    })?;
    Ok(receipt
        .committed_ids
        .first()
        .map(|id| id.0.clone())
        .unwrap_or(action_id.0))
}

/// Resolves an open doubt through the backend-agnostic [`crate::storage::store::KnoxStore`] seam.
pub fn cmd_resolve_doubt_store(
    store: &dyn crate::storage::store::KnoxStore,
    doubt_id: &str,
    resolution_note: &str,
    resolver_action_id: Option<&str>,
) -> KnoxResult<bool> {
    let trimmed_id = doubt_id.trim();
    if trimmed_id.is_empty() {
        return Err(KnoxError::InvalidInput(
            "Doubt ID must not be empty".to_string(),
        ));
    }
    let trimmed_note = resolution_note.trim();
    if trimmed_note.is_empty() {
        return Err(KnoxError::InvalidInput(
            "Resolution note must not be empty".to_string(),
        ));
    }
    let doubt = ActionId::from(trimmed_id);
    let resolved = store.resolve_doubt(&doubt, trimmed_note)?;
    if resolved
        && let Some(resolver) = resolver_action_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
    {
        store.link_actions(&ActionId::from(resolver), &doubt, "RESOLVES")?;
    }
    Ok(resolved)
}

/// Starts a session and returns the constructed [`crate::core::types::Session`] through [`crate::storage::store::KnoxStore`].
pub fn cmd_start_session_store(
    store: &dyn crate::storage::store::KnoxStore,
    actor: &str,
    project: Option<&str>,
) -> KnoxResult<crate::core::types::Session> {
    let session_id = crate::core::ids::SessionId::new();
    let pid = project
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ProjectId::from);
    store.start_session(&session_id, actor, pid.as_ref())?;
    Ok(crate::core::types::Session {
        id: session_id,
        actor: actor.to_string(),
        project_id: pid,
        project: project.map(ToString::to_string),
        started_at: Utc::now(),
        ended_at: None,
        is_open: true,
    })
}

/// Records a quick thought, doubt, or decision into the knowledge graph.
pub fn cmd_record_quick_thought(
    db: &KnoxDb,
    params: &RecordQuickThoughtParams,
) -> KnoxResult<String> {
    let trimmed_summary = params.summary.trim();
    if trimmed_summary.is_empty() {
        return Err(KnoxError::InvalidInput(
            "Summary must not be empty".to_string(),
        ));
    }

    let mapping = map_thought_category(&params.category);
    let action_id = ActionId::new();
    let actor_str = params
        .actor
        .as_deref()
        .map(str::trim)
        .filter(|a| !a.is_empty())
        .unwrap_or("human")
        .to_string();

    let project_id = match params.project.as_deref() {
        Some(p) if !p.trim().is_empty() => {
            let resolved = resolve_project_identifier(db, p.trim())?;
            match resolved {
                Some(id) => Some(ProjectId::from(id)),
                None => {
                    return Err(KnoxError::InvalidInput(format!("Project not found: '{p}'")));
                }
            }
        }
        _ => None,
    };

    let action = KnoxAction {
        id: action_id.clone(),
        actor: actor_str,
        action_type: mapping.action_type,
        summary: trimmed_summary.to_string(),
        files: params.files.clone().unwrap_or_default(),
        tags: vec![mapping.tag],
        confidence: Some(1.0),
        is_current: true,
        timestamp: Utc::now(),
        session_id: None,
        project_id,
        parent_action_id: None,
        supersedes: None,
        relations: Vec::new(),
        symbols: Vec::new(),
        rationale: None,
        rejected_alternatives: Vec::new(),
        context_summary: params.context_summary.clone(),
        significance: Some(mapping.significance),
        is_resolved: Some(mapping.is_resolved),
        resolution_note: None,
        commit_sha: None,
        delta_summary: None,
        dedupe_key: None,
        seen_count: 1,
    };

    insert_action(db, &action)?;
    Ok(action_id.to_string())
}

/// Resolves an open doubt with a resolution note.
pub fn cmd_resolve_doubt(
    db: &KnoxDb,
    doubt_id: &str,
    resolution_note: &str,
    resolver_action_id: Option<&str>,
) -> KnoxResult<bool> {
    let trimmed_id = doubt_id.trim();
    if trimmed_id.is_empty() {
        return Err(KnoxError::InvalidInput(
            "doubt_id must not be empty".to_string(),
        ));
    }
    let trimmed_note = resolution_note.trim();
    if trimmed_note.is_empty() {
        return Err(KnoxError::InvalidInput(
            "resolution_note must not be empty".to_string(),
        ));
    }

    let action_id = ActionId::from(trimmed_id);
    let resolver_id = resolver_action_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ActionId::from);

    db_resolve_doubt(db, &action_id, trimmed_note, resolver_id.as_ref())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::nodes::get_action;

    #[test]
    fn map_thought_category_covers_known_labels() {
        let doubt = map_thought_category("doubt");
        assert_eq!(doubt.action_type, "doubt");
        assert_eq!(doubt.significance, "minor");
        assert!(!doubt.is_resolved);

        let major = map_thought_category("major_decision");
        assert_eq!(major.action_type, "decide");
        assert_eq!(major.significance, "major");
        assert!(major.is_resolved);

        let unknown = map_thought_category("  RANDOM  ");
        assert_eq!(unknown.action_type, "dialogue");
        assert_eq!(unknown.tag, "random");
    }

    #[test]
    fn record_and_resolve_doubt_roundtrip() {
        let db = KnoxDb::open_memory().unwrap();

        let id = cmd_record_quick_thought(
            &db,
            &RecordQuickThoughtParams {
                summary: "Will SQLite block async UI?".to_string(),
                category: "doubt".to_string(),
                actor: Some("engineer".to_string()),
                context_summary: Some("Architecture review".to_string()),
                files: None,
                project: None,
            },
        )
        .unwrap();

        let action = get_action(&db, &ActionId::from(id.clone()))
            .unwrap()
            .unwrap();
        assert_eq!(action.action_type, "doubt");
        assert_eq!(action.is_resolved, Some(false));

        cmd_resolve_doubt(&db, &id, "WAL mode handles concurrent readers.", None).unwrap();

        let action = get_action(&db, &ActionId::from(id)).unwrap().unwrap();
        assert_eq!(action.is_resolved, Some(true));
        assert!(action.resolution_note.is_some());
    }
}
