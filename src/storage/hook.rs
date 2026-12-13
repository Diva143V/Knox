//! Git hook persistence (enhance recent staged human edits instead of duplicating).

use rusqlite::{OptionalExtension, params};

use super::db::KnoxDb;
use crate::core::error::KnoxResult;
use crate::core::ids::{ActionId, ProjectId};

pub fn find_recent_staged_human_action(
    db: &KnoxDb,
    project_id: Option<&ProjectId>,
    cutoff_ms: i64,
) -> KnoxResult<Option<ActionId>> {
    let proj_str = project_id.map(|p| p.as_str());
    db.conn()
        .query_row(
            "SELECT a.id FROM actions a
             WHERE a.actor = 'human'
               AND (?1 IS NULL OR a.project_id = ?1)
               AND a.id IN (SELECT at.action_id FROM action_tags at WHERE at.tag = 'staged')
               AND a.timestamp_ms > ?2
             ORDER BY a.timestamp_ms DESC LIMIT 1",
            params![proj_str, cutoff_ms],
            |row| row.get::<_, String>(0).map(ActionId::from),
        )
        .optional()
        .map_err(Into::into)
}

pub fn enhance_staged_commit_action(
    db: &KnoxDb,
    action_id: &ActionId,
    subject: &str,
    body: Option<&str>,
    commit_sha: Option<&str>,
    files: &[String],
) -> KnoxResult<()> {
    let conn = db.conn();
    conn.execute(
        "UPDATE actions
         SET summary = ?1,
             rationale = COALESCE(?2, rationale),
             commit_sha = COALESCE(?3, commit_sha)
         WHERE id = ?4",
        params![subject, body, commit_sha, action_id.as_str()],
    )?;
    conn.execute(
        "INSERT OR IGNORE INTO action_tags (action_id, tag) VALUES (?1, 'commit')",
        params![action_id.as_str()],
    )?;
    for file in files {
        conn.execute(
            "INSERT OR IGNORE INTO action_files (action_id, file_path) VALUES (?1, ?2)",
            params![action_id.as_str(), file],
        )?;
    }
    Ok(())
}