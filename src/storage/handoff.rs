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