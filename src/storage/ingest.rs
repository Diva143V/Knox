//! Transcript ingestion offsets, dedupe checks, and ingest log persistence.

use rusqlite::{OptionalExtension, params};

use super::db::KnoxDb;
use crate::core::error::KnoxResult;
use crate::core::ids::ActionId;

pub fn ensure_ingest_offsets_table(db: &KnoxDb) -> KnoxResult<()> {
    db.conn().execute(
        "CREATE TABLE IF NOT EXISTS ingest_offsets (
            transcript_path TEXT PRIMARY KEY,
            last_line_offset INTEGER NOT NULL DEFAULT 0,
            last_byte_offset INTEGER NOT NULL DEFAULT 0,
            last_ingested_at TEXT NOT NULL
        )",
        [],
    )?;
    Ok(())
}

pub fn get_ingest_offset(db: &KnoxDb, path_key: &str) -> KnoxResult<Option<(usize, usize)>> {
    ensure_ingest_offsets_table(db)?;
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT last_line_offset, last_byte_offset FROM ingest_offsets WHERE transcript_path = ?1",
    )?;
    let mut rows = stmt.query(params![path_key])?;
    if let Some(row) = rows.next()? {
        let line: i64 = row.get(0)?;
        let byte: i64 = row.get(1)?;
        Ok(Some((line as usize, byte as usize)))
    } else {
        Ok(None)
    }
}

pub fn set_ingest_offset(
    db: &KnoxDb,
    path_key: &str,
    line_offset: usize,
    byte_offset: usize,
) -> KnoxResult<()> {
    ensure_ingest_offsets_table(db)?;
    let now = chrono::Utc::now().to_rfc3339();
    db.conn().execute(
        "INSERT INTO ingest_offsets (transcript_path, last_line_offset, last_byte_offset, last_ingested_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(transcript_path) DO UPDATE SET
            last_line_offset = excluded.last_line_offset,
            last_byte_offset = excluded.last_byte_offset,
            last_ingested_at = excluded.last_ingested_at",
        params![path_key, line_offset as i64, byte_offset as i64, now],
    )?;
    Ok(())
}

pub fn prune_ingest_log(db: &KnoxDb, max_age_days: i64) -> KnoxResult<usize> {
    let cutoff = chrono::Utc::now() - chrono::Duration::days(max_age_days);
    let cutoff_str = cutoff.to_rfc3339();
    let deleted = db.conn().execute(
        "DELETE FROM ingest_log
         WHERE action_id IS NULL
            OR action_id IN (SELECT id FROM actions WHERE timestamp < ?1)
            OR action_id NOT IN (SELECT id FROM actions)",
        params![cutoff_str],
    )?;
    Ok(deleted)
}

pub fn is_exact_action_duplicate(
    db: &KnoxDb,
    actor: &str,
    action_type: &str,
    summary: &str,
) -> KnoxResult<bool> {
    Ok(db
        .conn()
        .query_row(
            "SELECT 1 FROM actions WHERE actor = ?1 AND action_type = ?2 AND summary = ?3 LIMIT 1",
            params![actor, action_type, summary],
            |_| Ok(true),
        )
        .is_ok())
}

pub fn find_exact_action_duplicate(
    db: &KnoxDb,
    actor: &str,
    action_type: &str,
    summary: &str,
) -> KnoxResult<Option<(ActionId, i64)>> {
    db.conn()
        .query_row(
            "SELECT id, seen_count FROM actions WHERE actor = ?1 AND action_type = ?2 AND summary = ?3 LIMIT 1",
            params![actor, action_type, summary],
            |row| Ok((ActionId::from(row.get::<_, String>(0)?), row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(Into::into)
}

pub fn bump_action_seen_count(db: &KnoxDb, id: &ActionId, seen_count: i64) -> KnoxResult<()> {
    db.conn().execute(
        "UPDATE actions SET seen_count = ?1 WHERE id = ?2",
        params![seen_count, id.as_str()],
    )?;
    Ok(())
}

pub fn record_ingest_log_deduped(
    db: &KnoxDb,
    source_hash: &str,
    source_offset: i64,
    rule_id: Option<&str>,
    reason: Option<&str>,
) -> KnoxResult<()> {
    db.conn().execute(
        "INSERT OR REPLACE INTO ingest_log
         (source_hash, source_offset, outcome, rule_id, reason, action_id)
         VALUES (?1, ?2, 'deduped', ?3, ?4, NULL)",
        params![source_hash, source_offset, rule_id, reason],
    )?;
    Ok(())
}

pub fn record_ingest_log_imported(
    db: &KnoxDb,
    source_hash: &str,
    source_offset: i64,
    rule_id: Option<&str>,
    reason: Option<&str>,
    action_id: &ActionId,
) -> KnoxResult<()> {
    db.conn().execute(
        "INSERT OR REPLACE INTO ingest_log
         (source_hash, source_offset, outcome, rule_id, reason, action_id)
         VALUES (?1, ?2, 'imported', ?3, ?4, ?5)",
        params![
            source_hash,
            source_offset,
            rule_id,
            reason,
            action_id.as_str()
        ],
    )?;
    Ok(())
}

pub fn count_ingest_log_by_outcome(db: &KnoxDb, outcome: &str) -> KnoxResult<i64> {
    Ok(db.conn().query_row(
        "SELECT COUNT(*) FROM ingest_log WHERE outcome = ?1",
        params![outcome],
        |row| row.get(0),
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ingest_offsets_round_trip() {
        let db = KnoxDb::open_memory().unwrap();
        assert!(get_ingest_offset(&db, "/tmp/t.jsonl").unwrap().is_none());
        set_ingest_offset(&db, "/tmp/t.jsonl", 10, 4096).unwrap();
        assert_eq!(
            get_ingest_offset(&db, "/tmp/t.jsonl").unwrap(),
            Some((10, 4096))
        );
    }
}
