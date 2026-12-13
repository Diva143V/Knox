//! JSONL export/import persistence for project memory transfer.

use std::collections::HashSet;

use rusqlite::params;
use serde_json::{Value, json};

use super::db::KnoxDb;
use super::nodes::insert_action_conn;
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::ActionId;
use crate::core::types::KnoxAction;

pub fn list_projects_for_export(
    db: &KnoxDb,
    project_id: Option<&str>,
) -> KnoxResult<Vec<Value>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id, name, path, created_at FROM projects
         WHERE (?1 IS NULL OR id = ?1)
         ORDER BY created_at ASC",
    )?;
    stmt.query_map(params![project_id], |row| {
        Ok(json!({
            "type": "project",
            "id": row.get::<_, String>(0)?,
            "name": row.get::<_, String>(1)?,
            "path": row.get::<_, String>(2)?,
            "created_at": row.get::<_, String>(3)?,
        }))
    })?
    .collect::<Result<Vec<_>, _>>()
    .map_err(Into::into)
}

pub fn list_sessions_for_export(
    db: &KnoxDb,
    project_id: Option<&str>,
) -> KnoxResult<Vec<Value>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id, actor, project_id, started_at, ended_at, is_open FROM sessions
         WHERE (?1 IS NULL OR project_id = ?1)
         ORDER BY started_at ASC",
    )?;
    stmt.query_map(params![project_id], |row| {
        Ok(json!({
            "type": "session",
            "id": row.get::<_, String>(0)?,
            "actor": row.get::<_, String>(1)?,
            "project_id": row.get::<_, Option<String>>(2)?,
            "started_at": row.get::<_, String>(3)?,
            "ended_at": row.get::<_, Option<String>>(4)?,
            "is_open": row.get::<_, i32>(5)? == 1,
        }))
    })?
    .collect::<Result<Vec<_>, _>>()
    .map_err(Into::into)
}

pub fn list_action_ids_for_export(
    db: &KnoxDb,
    project_id: Option<&str>,
) -> KnoxResult<Vec<ActionId>> {
    let conn = db.conn();
    let mut stmt = conn.prepare(
        "SELECT id FROM actions
         WHERE (?1 IS NULL OR project_id = ?1)
         ORDER BY COALESCE(timestamp_ms, 0) ASC, timestamp ASC",
    )?;
    stmt.query_map(params![project_id], |row| {
        row.get::<_, String>(0).map(ActionId::from)
    })?
    .collect::<Result<Vec<_>, _>>()
    .map_err(Into::into)
}

pub fn import_jsonl_record_conn(
    conn: &rusqlite::Connection,
    record: &Value,
    seen_actions: &mut HashSet<String>,
) -> KnoxResult<(bool, bool, bool)> {
    let mut inserted_project = false;
    let mut inserted_session = false;
    let mut inserted_action = false;

    match record
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("action")
    {
        "project" => {
            let id = required_str(record, "id")?;
            let name = required_str(record, "name")?;
            let path = required_str(record, "path")?;
            let created_at = record
                .get("created_at")
                .and_then(Value::as_str)
                .unwrap_or("1970-01-01T00:00:00Z");
            let changes = conn.execute(
                "INSERT OR IGNORE INTO projects (id, name, path, created_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![id, name, path, created_at],
            )?;
            inserted_project = changes > 0;
        }
        "session" => {
            let id = required_str(record, "id")?;
            let actor = required_str(record, "actor")?;
            let started_at = required_str(record, "started_at")?;
            let project_id = record.get("project_id").and_then(Value::as_str);
            let ended_at = record.get("ended_at").and_then(Value::as_str);
            let is_open = record
                .get("is_open")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let changes = conn.execute(
                "INSERT OR IGNORE INTO sessions
                     (id, actor, project_id, started_at, ended_at, is_open)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    id,
                    actor,
                    project_id,
                    started_at,
                    ended_at,
                    is_open as i32
                ],
            )?;
            inserted_session = changes > 0;
        }
        _ => {
            let action_value = record.get("action").cloned().unwrap_or(record.clone());
            let action: KnoxAction =
                serde_json::from_value(action_value).map_err(KnoxError::Json)?;
            let id = action.id.to_string();
            if !seen_actions.insert(id.clone()) {
                return Ok((false, false, false));
            }
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM actions WHERE id = ?1)",
                params![id],
                |row| row.get(0),
            )?;
            if exists {
                return Ok((false, false, false));
            }
            insert_action_conn(conn, &action)?;
            inserted_action = true;
        }
    }

    Ok((inserted_project, inserted_session, inserted_action))
}

fn required_str<'a>(record: &'a Value, key: &str) -> KnoxResult<&'a str> {
    record
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| KnoxError::InvalidInput(format!("import record missing '{key}'")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::nodes::insert_project;
    use crate::core::types::Project;
    use chrono::Utc;

    #[test]
    fn export_lists_project_rows() {
        let db = KnoxDb::open_memory().unwrap();
        let project = Project {
            id: crate::core::ids::ProjectId::new(),
            name: "demo".to_string(),
            path: "/demo".to_string(),
            remote: None,
            created_at: Utc::now(),
        };
        insert_project(&db, &project).unwrap();
        let rows = list_projects_for_export(&db, Some(project.id.as_str())).unwrap();
        assert_eq!(rows.len(), 1);
    }
}