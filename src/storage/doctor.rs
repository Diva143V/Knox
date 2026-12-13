//! Storage queries backing the `knox doctor` health report.

use rusqlite::params;

use super::db::KnoxDb;
use crate::core::error::KnoxResult;

pub fn list_distinct_actors(
    db: &KnoxDb,
    project_filter: Option<&str>,
    resolved_project_id: &str,
) -> KnoxResult<Vec<String>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT DISTINCT actor FROM actions
         WHERE (?1 IS NULL OR project_id = ?1 OR project_id = ?2
                OR session_id IN (SELECT id FROM sessions WHERE project_id = ?1 OR project_id = ?2))
           AND actor IS NOT NULL AND actor != ''
         ORDER BY actor",
    )?;
    let rows = stmt.query_map(params![project_filter, resolved_project_id], |r| {
        r.get::<_, String>(0)
    })?;
    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

pub fn relation_coverage_ratio(db: &KnoxDb) -> KnoxResult<f64> {
    let (connected_actions, total_actions): (i64, i64) = db.conn().query_row(
        "SELECT 
            (SELECT COUNT(DISTINCT a.id) FROM actions a WHERE EXISTS(SELECT 1 FROM edges e WHERE e.from_action_id = a.id OR e.to_id = a.id)),
            (SELECT COUNT(*) FROM actions)",
        [],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    if total_actions == 0 {
        Ok(0.0)
    } else {
        Ok((connected_actions as f64) / (total_actions as f64))
    }
}