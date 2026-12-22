//! Full SQLite snapshot export for migrating legacy databases into `RelateAdapter`.
//!
//! Keeps raw `&rusqlite::Connection` access encapsulated inside `src/storage/`.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::core::error::KnoxResult;
use crate::core::types::{KnoxAction, QueryFilter};
use crate::storage::db::KnoxDb;
use crate::storage::queries::query_actions;
use crate::storage::relate_adapter::MigratedGuardrail;

/// Complete exported view of a SQLite `KnoxDb` used for parity checks and migration.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SqliteSnapshot {
    pub actions: Vec<KnoxAction>,
    pub files_by_action: HashMap<String, Vec<String>>,
    pub symbols_by_action: HashMap<String, Vec<String>>,
    pub edges: Vec<(String, String, String)>,
    pub closed_sessions: Vec<(String, DateTime<Utc>)>,
    pub guardrails: Vec<MigratedGuardrail>,
}

/// Exports all actions, file/symbol links, causal edges, closed sessions, and guardrails from a SQLite `KnoxDb`.
pub fn export_sqlite_snapshot(db: &KnoxDb) -> KnoxResult<SqliteSnapshot> {
    let mut all_actions = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let filter = QueryFilter {
            limit: 1000,
            cursor,
            ..Default::default()
        };
        let res = query_actions(db, &filter)?;
        if res.results.is_empty() {
            break;
        }
        all_actions.extend(res.results);
        if res.next.is_none() {
            break;
        }
        cursor = res.next;
    }

    let (files_by_action, symbols_by_action, edges, closed_sessions, guardrails) =
        db.with_conn(|conn| {
            let has_table = |name: &str| -> rusqlite::Result<bool> {
                let count: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                    [name],
                    |row| row.get(0),
                )?;
                Ok(count > 0)
            };
            let table_has_col = |table: &str, col: &str| -> rusqlite::Result<bool> {
                let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
                let cols = stmt.query_map([], |row| row.get::<_, String>(1))?;
                for c in cols {
                    if c? == col {
                        return Ok(true);
                    }
                }
                Ok(false)
            };

            let mut files_map: HashMap<String, Vec<String>> = HashMap::new();
            if has_table("action_files")? {
                let mut stmt = conn.prepare("SELECT action_id, file_path FROM action_files")?;
                let rows = stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                for row in rows {
                    let (aid, fp) = row?;
                    files_map.entry(aid).or_default().push(fp);
                }
            }

            let mut symbols_map: HashMap<String, Vec<String>> = HashMap::new();
            if has_table("action_symbols")? {
                let mut stmt = conn.prepare("SELECT action_id, symbol FROM action_symbols")?;
                let rows = stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                for row in rows {
                    let (aid, sym) = row?;
                    symbols_map.entry(aid).or_default().push(sym);
                }
            }

            let mut all_edges: Vec<(String, String, String)> = Vec::new();
            if has_table("edges")? {
                let target_col = if table_has_col("edges", "to_id")? {
                    "to_id"
                } else {
                    "to_action_id"
                };
                let sql = format!("SELECT from_action_id, {target_col}, edge_type FROM edges");
                let mut stmt = conn.prepare(&sql)?;
                let rows = stmt.query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })?;
                for row in rows {
                    all_edges.push(row?);
                }
            }
            if all_edges.is_empty() && has_table("action_relations")? {
                let mut stmt = conn.prepare(
                    "SELECT from_action_id, to_action_id, relation_type FROM action_relations",
                )?;
                let rows = stmt.query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })?;
                for row in rows {
                    all_edges.push(row?);
                }
            }

            let mut closed_sess: Vec<(String, DateTime<Utc>)> = Vec::new();
            if has_table("sessions")? {
                let mut stmt =
                    conn.prepare("SELECT id, ended_at FROM sessions WHERE is_open = 0")?;
                let rows = stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
                })?;
                for row in rows {
                    let (sid, ended_at) = row?;
                    let ts = ended_at
                        .as_deref()
                        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                        .map(|d| d.with_timezone(&Utc))
                        .unwrap_or_else(Utc::now);
                    closed_sess.push((sid, ts));
                }
            }

            let mut rules: Vec<MigratedGuardrail> = Vec::new();
            if has_table("guardrail_rules")? {
                let mut stmt = conn.prepare(
                    "SELECT id, action_id, pattern_kind, pattern, severity, active FROM guardrail_rules",
                )?;
                let rows = stmt.query_map([], |row| {
                    Ok(MigratedGuardrail {
                        id: row.get(0)?,
                        action_id: row.get(1)?,
                        pattern_kind: row.get(2)?,
                        pattern: row.get(3)?,
                        severity: row.get(4)?,
                        active: row.get::<_, i64>(5)? != 0,
                    })
                })?;
                for rule in rows {
                    rules.push(rule?);
                }
            }

            Ok((files_map, symbols_map, all_edges, closed_sess, rules))
        })?;

    Ok(SqliteSnapshot {
        actions: all_actions,
        files_by_action,
        symbols_by_action,
        edges,
        closed_sessions,
        guardrails,
    })
}

/// Populates a SQLite database with the v9 migration parity fixture (1005 actions, file/symbol links, edge, closed/open sessions, guardrail).
pub fn seed_migration_test_fixture(db: &KnoxDb) -> KnoxResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO projects (id, name, path, created_at) VALUES ('p1', 'demo', '/demo', '2026-01-01T00:00:00Z')",
            [],
        )?;
        conn.execute(
            "INSERT INTO sessions (id, actor, project_id, started_at, ended_at, is_open) VALUES ('s-closed', 'alice', 'p1', '2026-01-01T00:00:00Z', '2026-01-01T01:00:00Z', 0)",
            [],
        )?;
        conn.execute(
            "INSERT INTO sessions (id, actor, project_id, started_at, ended_at, is_open) VALUES ('s-open', 'alice', 'p1', '2026-01-01T02:00:00Z', NULL, 1)",
            [],
        )?;
        let tx = conn.unchecked_transaction()?;
        for i in 0..1005i64 {
            let id = format!("act-{i:04}");
            let ts = format!("2026-01-01T00:{:02}:{:02}Z", (i / 60) % 60, i % 60);
            let ts_ms = 1_767_225_600_000i64 + i * 1000;
            tx.execute(
                "INSERT INTO actions (id, actor, action_type, summary, timestamp, timestamp_ms, session_id, is_current) VALUES (?1, 'alice', 'decision', ?2, ?3, ?4, 's-closed', 1)",
                rusqlite::params![id, format!("Migrated decision {i}"), ts, ts_ms],
            )?;
        }
        tx.execute(
            "INSERT INTO action_files (action_id, file_path) VALUES ('act-0001', 'src/lib.rs')",
            [],
        )?;
        tx.execute(
            "INSERT INTO action_symbols (action_id, symbol) VALUES ('act-0001', 'KnoxKernel')",
            [],
        )?;
        tx.execute(
            "INSERT INTO edges (id, from_action_id, to_id, edge_type, created_at) VALUES ('e1', 'act-0002', 'act-0001', 'depends_on', '2026-01-01T00:05:00Z')",
            [],
        )?;
        tx.execute(
            "INSERT INTO guardrail_rules (id, action_id, project_id, pattern_kind, pattern, severity, active) VALUES ('g1', 'act-0001', 'p1', 'path', 'src/lib.rs', 'strict', 1)",
            [],
        )?;
        tx.commit()?;
        Ok(())
    })
}
