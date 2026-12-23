//! Project memory export and import (the escape hatch for project-local DBs).

use std::collections::HashSet;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::core::error::{KnoxError, KnoxResult};
use crate::git::resolve_project_identifier;
use crate::storage::db::KnoxDb;
use crate::storage::queries::get_actions_by_ids;
use crate::storage::transfer::{
    import_jsonl_record_conn, list_action_ids_for_export, list_projects_for_export,
    list_sessions_for_export,
};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TransferReport {
    pub projects: usize,
    pub sessions: usize,
    pub actions: usize,
    pub skipped: usize,
}

fn resolve_project_arg(db: &KnoxDb, project: Option<&str>) -> KnoxResult<Option<String>> {
    let Some(project) = project else {
        return Ok(None);
    };
    let trimmed = project.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }

    let path = Path::new(trimmed);
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let canonical_str = canonical.to_string_lossy().to_string();

    let resolved = resolve_project_identifier(db, &canonical_str)?
        .or(resolve_project_identifier(db, trimmed)?);
    match resolved {
        Some(id) => Ok(Some(id)),
        None => Err(KnoxError::InvalidInput(format!(
            "project '{project}' is not registered in this database; run 'knox init' first"
        ))),
    }
}

/// Exports projects, sessions, and actions as JSONL from [`crate::storage::store::KnoxStore`].
pub fn cmd_export_store<W: Write>(
    store: &dyn crate::storage::store::KnoxStore,
    project: Option<&str>,
    writer: &mut W,
) -> KnoxResult<TransferReport> {
    let mut report = TransferReport::default();
    let projects = store.list_projects().unwrap_or_default();
    for proj in projects {
        if project.is_some_and(|p| proj.id.as_str() != p && proj.name != p && proj.path != p) {
            continue;
        }
        writeln!(
            writer,
            "{}",
            serde_json::to_string(&json!({ "type": "project", "project": proj }))?
        )?;
        report.projects += 1;
    }
    let sessions = store.list_sessions(1000).unwrap_or_default();
    for sess in sessions {
        if project.is_some_and(|p| sess.project_id.as_ref().map(|id| id.as_str()) != Some(p)) {
            continue;
        }
        writeln!(
            writer,
            "{}",
            serde_json::to_string(&json!({ "type": "session", "session": sess }))?
        )?;
        report.sessions += 1;
    }
    let actions = store.query_actions(&crate::core::types::QueryFilter {
        project: project.map(str::to_string),
        current_only: false,
        limit: 10_000,
        ..Default::default()
    })?;
    for action in &actions {
        writeln!(
            writer,
            "{}",
            serde_json::to_string(&json!({ "type": "action", "action": action }))?
        )?;
        report.actions += 1;
    }
    writer.flush()?;
    Ok(report)
}

/// Exports JSONL from [`crate::storage::store::KnoxStore`] directly to `path`.
pub fn export_to_file_store(
    store: &dyn crate::storage::store::KnoxStore,
    project: Option<&str>,
    path: &Path,
) -> KnoxResult<TransferReport> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let mut file = fs::File::create(path)?;
    cmd_export_store(store, project, &mut file)
}

pub fn cmd_export<W: Write>(
    db: &KnoxDb,
    project: Option<&str>,
    writer: &mut W,
) -> KnoxResult<TransferReport> {
    let project_id = resolve_project_arg(db, project)?;
    let mut report = TransferReport::default();

    for project in list_projects_for_export(db, project_id.as_deref())? {
        writeln!(writer, "{}", serde_json::to_string(&project)?)?;
        report.projects += 1;
    }

    for session in list_sessions_for_export(db, project_id.as_deref())? {
        writeln!(writer, "{}", serde_json::to_string(&session)?)?;
        report.sessions += 1;
    }

    let action_ids = list_action_ids_for_export(db, project_id.as_deref())?;
    let actions = get_actions_by_ids(db, &action_ids)?;

    for action in &actions {
        writeln!(
            writer,
            "{}",
            serde_json::to_string(&json!({ "type": "action", "action": action }))?
        )?;
        report.actions += 1;
    }

    writer.flush()?;
    Ok(report)
}

pub fn cmd_import<R: Read>(db: &KnoxDb, mut reader: R) -> KnoxResult<TransferReport> {
    db.with_tx(|conn| {
        conn.execute_batch("PRAGMA defer_foreign_keys = ON")?;

        let mut report = TransferReport::default();
        let mut seen_actions: HashSet<String> = HashSet::new();

        let lines = BufReader::new(&mut reader).lines();
        for line in lines {
            let line = line?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let record: Value = serde_json::from_str(trimmed).map_err(|e| {
                KnoxError::InvalidInput(format!("invalid JSONL record at import: {e}"))
            })?;

            let (proj, sess, act) = import_jsonl_record_conn(conn, &record, &mut seen_actions)?;
            if proj {
                report.projects += 1;
            } else if sess {
                report.sessions += 1;
            } else if act {
                report.actions += 1;
            } else {
                report.skipped += 1;
            }
        }
        Ok(report)
    })
}

pub fn export_to_file(
    db: &KnoxDb,
    project: Option<&str>,
    path: &Path,
) -> KnoxResult<TransferReport> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let mut file = fs::File::create(path)?;
    cmd_export(db, project, &mut file)
}

pub fn import_from_file(db: &KnoxDb, path: &Path) -> KnoxResult<TransferReport> {
    let file = fs::File::open(path)?;
    cmd_import(db, file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::ids::ProjectId;
    use crate::core::types::Project;
    use crate::storage::nodes::insert_project;
    use chrono::Utc;

    fn seed(db: &KnoxDb) -> ProjectId {
        let project = Project {
            id: ProjectId::new(),
            name: "demo".to_string(),
            path: "/work/demo".to_string(),
            remote: None,
            created_at: Utc::now(),
        };
        insert_project(db, &project).unwrap();
        let session = crate::storage::sessions::start_session(db, "gemini", Some("demo")).unwrap();
        crate::commands::record::cmd_record_from_value(
            db,
            json!({
                "actor": "gemini",
                "project": "demo",
                "session_id": session.id.as_str(),
                "entries": [
                    {"ref": "p", "kind": "plan", "summary": "Plan parser", "files": ["src/parser.rs"]},
                    {"kind": "action", "summary": "Write parser", "files": ["src/parser.rs"], "caused_by": "p"}
                ]
            }),
        )
        .unwrap();
        project.id
    }

    #[test]
    fn export_import_round_trip_preserves_actions() {
        let source = KnoxDb::open_memory().unwrap();
        seed(&source);

        let mut buffer = Vec::new();
        let exported = cmd_export(&source, Some("demo"), &mut buffer).unwrap();
        assert_eq!(exported.projects, 1);
        assert_eq!(exported.sessions, 1);
        assert_eq!(exported.actions, 2);

        let target = KnoxDb::open_memory().unwrap();
        let imported = cmd_import(&target, buffer.as_slice()).unwrap();
        assert_eq!(imported.projects, 1);
        assert_eq!(imported.sessions, 1);
        assert_eq!(imported.actions, 2);

        assert_eq!(
            crate::storage::record::count_actions(&source).unwrap(),
            crate::storage::record::count_actions(&target).unwrap()
        );

        let again = cmd_import(&target, buffer.as_slice()).unwrap();
        assert_eq!(again.actions, 0);
        assert!(again.skipped >= 4);
    }

    #[test]
    fn import_rejects_malformed_jsonl() {
        let db = KnoxDb::open_memory().unwrap();
        assert!(matches!(
            cmd_import(&db, "not json\n".as_bytes()),
            Err(KnoxError::InvalidInput(_))
        ));
    }
}
