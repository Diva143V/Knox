//! Session handoff persistence helpers.

use rusqlite::params;

use super::db::KnoxDb;
use crate::core::error::KnoxResult;

pub fn count_session_contradictions(db: &KnoxDb, session_id: &str) -> KnoxResult<usize> {
    let count: usize = db
        .conn()
        .query_row(
            "SELECT COUNT(*) FROM edges WHERE edge_type = 'contradicts' AND from_action_id IN (SELECT id FROM actions WHERE session_id = ?1)",
            params![session_id],
            |row| row.get(0),
        )
        .unwrap_or(0);
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::ids::{ActionId, SessionId};
    use crate::core::types::{Edge, KnoxAction};
    use crate::storage::edges::insert_edge;
    use crate::storage::nodes::insert_action;
    use crate::storage::sessions::start_session;
    use chrono::Utc;

    #[test]
    fn test_count_session_contradictions() {
        let db = KnoxDb::open_memory().unwrap();
        let session = start_session(&db, "agent", None).unwrap();

        let doubt = KnoxAction {
            id: ActionId::new(),
            actor: "human".to_string(),
            action_type: "doubt".to_string(),
            summary: "legacy pattern".to_string(),
            session_id: Some(session.id.clone()),
            timestamp: Utc::now(),
            ..Default::default()
        };
        let contradiction = KnoxAction {
            id: ActionId::new(),
            actor: "agent".to_string(),
            action_type: "decision".to_string(),
            summary: "reject legacy".to_string(),
            session_id: Some(session.id.clone()),
            timestamp: Utc::now(),
            ..Default::default()
        };
        insert_action(&db, &doubt).unwrap();
        insert_action(&db, &contradiction).unwrap();

        insert_edge(
            &db,
            &Edge {
                id: format!("{}:{}:contradicts", contradiction.id, doubt.id),
                from_action_id: contradiction.id.clone(),
                to_id: doubt.id.to_string(),
                edge_type: "contradicts".to_string(),
                created_at: Utc::now(),
                label: None,
                provenance: None,
                note: None,
            },
        )
        .unwrap();

        assert_eq!(
            count_session_contradictions(&db, session.id.as_str()).unwrap(),
            1
        );
        assert_eq!(
            count_session_contradictions(&db, SessionId::new().as_str()).unwrap(),
            0
        );
    }
}
