use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::core::error::KnoxResult;
use crate::core::profile::{ProfilePaths, shared_decisions_path};
use crate::core::types::KnoxAction;
use crate::storage::db::KnoxDb;
use crate::storage::queries::query_actions;
use crate::storage::relate_adapter::{MigratedGuardrail, OpenMode, RelateAdapter, RelateConfig};
use crate::storage::store::{KnoxStore, WriteBatch};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MigrationParityReport {
    pub sqlite_actions: usize,
    pub relate_actions: usize,
    pub skipped_noise: usize,
    pub migrated_edges: usize,
    pub migrated_closed_sessions: usize,
    pub migrated_guardrails: usize,
    pub migrated_file_links: usize,
    pub migrated_symbol_links: usize,
    pub backup_created: bool,
    pub backup_path: Option<String>,
}

pub fn migrate_sqlite_to_relate(
    sqlite_path: &Path,
    profile: &ProfilePaths,
) -> KnoxResult<MigrationParityReport> {
    profile.ensure_dirs()?;
    let mut backup_os = sqlite_path.as_os_str().to_os_string();
    backup_os.push(".v11.bak");
    let backup_path = std::path::PathBuf::from(backup_os);
    let backup_created = if sqlite_path.exists() && !backup_path.exists() {
        fs::copy(sqlite_path, &backup_path)?;
        true
    } else {
        backup_path.exists()
    };

    let db = KnoxDb::open(sqlite_path)?;
    let mut all_actions = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let filter = crate::core::types::QueryFilter {
            limit: 1000,
            cursor,
            ..Default::default()
        };
        let res = query_actions(&db, &filter)?;
        if res.results.is_empty() {
            break;
        }
        all_actions.extend(res.results);
        if res.next.is_none() {
            break;
        }
        cursor = res.next;
    }
    let sqlite_count = all_actions.len();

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

    let migrated_file_links: usize = files_by_action.values().map(Vec::len).sum();
    let migrated_symbol_links: usize = symbols_by_action.values().map(Vec::len).sum();

    let config = RelateConfig::new(&profile.store_dir, OpenMode::ReadWrite);
    let relate = RelateAdapter::open(config)?;
    let receipt = relate.record_with_links(
        WriteBatch {
            actor: "migration".to_string(),
            actions: all_actions,
            ..Default::default()
        },
        &files_by_action,
        &symbols_by_action,
    )?;
    let (migrated_edges, migrated_closed_sessions, migrated_guardrails) =
        relate.record_migration_extras(edges, closed_sessions, guardrails)?;

    Ok(MigrationParityReport {
        sqlite_actions: sqlite_count,
        relate_actions: receipt.committed_ids.len(),
        skipped_noise: receipt.skipped_noise,
        migrated_edges,
        migrated_closed_sessions,
        migrated_guardrails,
        migrated_file_links,
        migrated_symbol_links,
        backup_created,
        backup_path: Some(backup_path.display().to_string()),
    })
}

pub fn export_shared_decisions_jsonl(
    repo_root: &Path,
    actions: &[KnoxAction],
) -> KnoxResult<usize> {
    let out_path = shared_decisions_path(repo_root);
    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&out_path)?;
    let mut count = 0usize;
    for action in actions {
        let kind = action.action_type.to_ascii_lowercase();
        if matches!(kind.as_str(), "decision" | "guardrail" | "adr") {
            writeln!(file, "{}", serde_json::to_string(action)?)?;
            count += 1;
        }
    }
    Ok(count)
}

pub fn import_shared_decisions_jsonl(
    repo_root: &Path,
    store: &dyn KnoxStore,
    actor: &str,
) -> KnoxResult<usize> {
    let in_path = shared_decisions_path(repo_root);
    if !in_path.exists() {
        return Ok(0);
    }
    let file = OpenOptions::new().read(true).open(&in_path)?;
    let reader = BufReader::new(file);
    let mut actions = Vec::new();
    for line in reader.lines() {
        let line = line?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        actions.push(serde_json::from_str::<KnoxAction>(trimmed)?);
    }
    let receipt = store.record_batch(WriteBatch {
        actor: actor.to_string(),
        actions,
        ..Default::default()
    })?;
    Ok(receipt.committed_ids.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::ids::ActionId;
    use crate::core::profile::ProfileId;

    #[test]
    fn test_migrate_sqlite_to_relate_v9_full_parity_and_pagination() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("source.db");
        let db = KnoxDb::open(&db_path).unwrap();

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
        .unwrap();

        let profile_paths = ProfilePaths::resolve_under(
            dir.path().to_path_buf(),
            ProfileId::sanitize("test-mig"),
            None,
        );

        let report = migrate_sqlite_to_relate(&db_path, &profile_paths).unwrap();
        assert_eq!(report.sqlite_actions, 1005);
        assert_eq!(report.relate_actions, 1005);
        assert_eq!(report.skipped_noise, 0);
        assert_eq!(report.migrated_file_links, 1);
        assert_eq!(report.migrated_symbol_links, 1);
        assert_eq!(report.migrated_edges, 1);
        assert_eq!(report.migrated_closed_sessions, 1);
        assert_eq!(report.migrated_guardrails, 1);
        assert!(report.backup_created);

        let relate = RelateAdapter::open(RelateConfig::new(
            &profile_paths.store_dir,
            OpenMode::Follow,
        ))
        .unwrap();
        let (actions, _, _, _) = relate.counts().unwrap();
        assert_eq!(actions, 1005);
        let trace = relate
            .trace(
                crate::storage::store::TraceAnchor::Action(ActionId::from("act-0002")),
                crate::storage::store::TraceOpts::default(),
            )
            .unwrap();
        assert!(
            trace.markdown.contains("act-0001") || trace.markdown.contains("depends_on"),
            "expected migrated v9 edge in trace output: {}",
            trace.markdown
        );
    }
}
