//! Persistence helpers for the atomic `knox_record` write path.

use std::collections::HashSet;

use chrono::{DateTime, Duration, Utc};
use rusqlite::{OptionalExtension, params};
use serde_json::Value;

use super::db::KnoxDb;
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::{ActionId, ProjectId};
use crate::core::types::KnoxAction;
use crate::models::router::ModelRouter;

const DEDUPE_WINDOW: Duration = Duration::hours(24);
const NEAR_DUPLICATE_JACCARD: f64 = 0.85;

/// Finds an equivalent action written within the merge window.
pub fn find_dedupe_candidate_conn(
    conn: &rusqlite::Connection,
    action: &KnoxAction,
    dedupe_key: &str,
    router: Option<&ModelRouter>,
    dedupe_tokens: &impl Fn(&KnoxAction) -> HashSet<String>,
    jaccard: &impl Fn(&HashSet<String>, &HashSet<String>) -> f64,
) -> KnoxResult<Option<ActionId>> {
    let cutoff = (Utc::now() - DEDUPE_WINDOW).timestamp_millis();

    let exact: Option<String> = conn
        .query_row(
            "SELECT id FROM actions
             WHERE dedupe_key = ?1 AND COALESCE(timestamp_ms, 0) >= ?2
             ORDER BY timestamp_ms DESC LIMIT 1",
            params![dedupe_key, cutoff],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(id) = exact {
        return Ok(Some(ActionId::from(id)));
    }

    let mut stmt = conn.prepare(
        "SELECT a.id, a.summary, COALESCE(a.dedupe_key, ''),
                COALESCE(a.rejected_alternatives, '[]')
         FROM actions a
         WHERE a.actor = ?1
           AND a.action_type = ?2
           AND ((?3 IS NULL AND a.project_id IS NULL) OR a.project_id = ?3)
           AND COALESCE(a.timestamp_ms, 0) >= ?4
         ORDER BY a.timestamp_ms DESC LIMIT 50",
    )?;
    let candidates = stmt
        .query_map(
            params![
                action.actor,
                action.action_type,
                action.project_id.as_ref().map(ProjectId::as_str),
                cutoff
            ],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;

    let candidate_tokens = dedupe_tokens(action);
    let candidate_vec = router.and_then(|r| {
        if r.is_enabled() {
            r.embed(&action.summary).ok()
        } else {
            None
        }
    });

    for (id, summary, existing_key, existing_alternatives) in candidates {
        if action.action_type == "decide" {
            let alternatives: Vec<String> =
                serde_json::from_str(&existing_alternatives).unwrap_or_default();
            if alternatives != action.rejected_alternatives {
                continue;
            }
        }

        let mut other = action.clone();
        other.summary = summary;
        other.dedupe_key = if existing_key.is_empty() {
            None
        } else {
            Some(existing_key)
        };
        if jaccard(&candidate_tokens, &dedupe_tokens(&other)) >= NEAR_DUPLICATE_JACCARD {
            return Ok(Some(ActionId::from(id)));
        }

        if let Some(ref cand_vec) = candidate_vec {
            if let Some(blob) =
                super::embeddings::get_embedding_blob_conn(conn, &ActionId::from(id.clone()))?
            {
                let existing_vec = super::embeddings::blob_to_vector(&blob);
                let sim = super::embeddings::cosine_similarity(cand_vec, &existing_vec);
                if sim >= 0.88 {
                    return Ok(Some(ActionId::from(id)));
                }
            }
        }
    }
    Ok(None)
}

/// Resolves which project a relation target belongs to, using the storage handle directly.
pub fn resolve_target_project(
    db: &KnoxDb,
    target: &ActionId,
    current_project: Option<&ProjectId>,
) -> KnoxResult<Option<Option<String>>> {
    resolve_target_project_conn(db.conn(), target, current_project)
}

/// Resolves which project a relation target belongs to, registering ref rows when needed.
pub fn resolve_target_project_conn(
    conn: &rusqlite::Connection,
    target: &ActionId,
    current_project: Option<&ProjectId>,
) -> KnoxResult<Option<Option<String>>> {
    let project: Option<Option<String>> = conn
        .query_row(
            "SELECT project_id FROM actions WHERE id = ?1",
            params![target.as_str()],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(p) = project {
        return Ok(Some(p));
    }

    let ref_project: Option<Option<String>> = conn
        .query_row(
            "SELECT project_id FROM refs WHERE id = ?1",
            params![target.as_str()],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(p) = ref_project {
        return Ok(Some(p));
    }

    let target_str = target.as_str();
    if let Some((kind, val)) = target_str.split_once(':') {
        if matches!(
            kind,
            "file"
                | "symbol"
                | "commit"
                | "doc"
                | "url"
                | "ref"
                | "requirement"
                | "defect"
                | "issue"
        ) && !val.is_empty()
        {
            let now = Utc::now().to_rfc3339();
            let proj_str = current_project.map(|p| p.as_str());
            conn.execute(
                "INSERT OR IGNORE INTO refs (id, kind, value, project_id, created_at)
                 VALUES (?1, ?2, ?3, (SELECT id FROM projects WHERE id = ?4), ?5)",
                params![target_str, kind, val, proj_str, now],
            )?;
            return Ok(Some(proj_str.map(|s| s.to_string())));
        }
    }

    Ok(None)
}

/// Returns an action's `action_type` using the storage handle directly.
pub fn get_action_type(db: &KnoxDb, target: &ActionId) -> KnoxResult<Option<String>> {
    get_action_type_conn(db.conn(), target)
}

pub fn get_action_type_conn(
    conn: &rusqlite::Connection,
    target: &ActionId,
) -> KnoxResult<Option<String>> {
    conn.query_row(
        "SELECT action_type FROM actions WHERE id = ?1",
        params![target.as_str()],
        |r| r.get(0),
    )
    .optional()
    .map_err(Into::into)
}

pub fn bump_dedupe_seen_conn(
    conn: &rusqlite::Connection,
    dedupe_key: &str,
    action_id: &ActionId,
) -> KnoxResult<()> {
    conn.execute(
        "UPDATE actions
         SET seen_count = seen_count + 1,
             dedupe_key = COALESCE(dedupe_key, ?1)
         WHERE id = ?2",
        params![dedupe_key, action_id.as_str()],
    )?;
    Ok(())
}

pub fn store_idempotency_response_conn(
    conn: &rusqlite::Connection,
    key: &str,
    payload_hash: &str,
    response: &Value,
) -> KnoxResult<()> {
    conn.execute(
        "INSERT INTO idempotency_keys (key, payload_hash, response_json, created_at)
         VALUES (?1, ?2, ?3, ?4)",
        params![
            key,
            payload_hash,
            serde_json::to_string(response)?,
            Utc::now().to_rfc3339()
        ],
    )?;
    Ok(())
}

pub fn load_idempotent_response(db: &KnoxDb, key: &str) -> KnoxResult<Option<(String, Value)>> {
    let row: Option<(String, String)> = db
        .conn()
        .query_row(
            "SELECT payload_hash, response_json FROM idempotency_keys WHERE key = ?1",
            params![key],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    row.map(|(hash, response)| {
        serde_json::from_str(&response)
            .map(|value| (hash, value))
            .map_err(KnoxError::Json)
    })
    .transpose()
}

/// Lists current decision actions in the same project scope for contradiction checks.
pub fn list_current_decisions_for_contradiction_conn(
    conn: &rusqlite::Connection,
    action: &KnoxAction,
    limit: usize,
) -> KnoxResult<Vec<KnoxAction>> {
    let mut stmt = conn.prepare(
        "SELECT id, actor, action_type, summary, rationale, project_id, timestamp
         FROM actions
         WHERE is_current = 1 AND action_type = 'decide' AND id != ?1 AND (project_id = ?2 OR project_id IS NULL)
         LIMIT ?3",
    )?;

    let proj_str = action.project_id.as_ref().map(|p| p.as_str());
    let limit_i = limit as i64;
    let rows = stmt.query_map(params![action.id.as_str(), proj_str, limit_i], |row| {
        let ts_str: String = row.get(6)?;
        let ts = DateTime::parse_from_rfc3339(&ts_str)
            .map(|dt| dt.with_timezone(&Utc))
            .unwrap_or_else(|_| Utc::now());
        Ok(KnoxAction {
            id: ActionId::from(row.get::<_, String>(0)?),
            actor: row.get(1)?,
            action_type: row.get(2)?,
            summary: row.get(3)?,
            rationale: row.get(4)?,
            project_id: row.get::<_, Option<String>>(5)?.map(ProjectId::from),
            timestamp: ts,
            is_current: true,
            ..Default::default()
        })
    })?;

    rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
}

pub fn insert_contradiction_edge_conn(
    conn: &rusqlite::Connection,
    from_id: &ActionId,
    to_id: &ActionId,
    explanation: &str,
) -> KnoxResult<()> {
    let edge_id = format!("{}:{}:contradicts", from_id, to_id);
    let now_str = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT OR REPLACE INTO edges (id, from_action_id, to_id, edge_type, created_at, provenance, note)
         VALUES (?1, ?2, ?3, 'contradicts', ?4, 'model', ?5)",
        params![edge_id, from_id.as_str(), to_id.as_str(), now_str, explanation],
    )?;
    conn.execute(
        "INSERT OR IGNORE INTO action_relations (from_action_id, to_action_id, relation_type)
         VALUES (?1, ?2, 'contradicts')",
        params![from_id.as_str(), to_id.as_str()],
    )?;
    Ok(())
}

/// Evaluates model contradiction checks against current decisions and persists edges.
pub fn check_and_persist_contradictions_conn(
    conn: &rusqlite::Connection,
    router: &ModelRouter,
    action: &KnoxAction,
    warnings: &mut Vec<Value>,
) -> KnoxResult<()> {
    if !router.is_enabled() || router.contradiction().is_none() {
        return Ok(());
    }

    let decisions = list_current_decisions_for_contradiction_conn(conn, action, 20)?;

    let proposed_text = match &action.rationale {
        Some(r) => format!("{}\nRationale: {}", action.summary, r),
        None => action.summary.clone(),
    };

    for est_act in decisions {
        if let Ok(eval) = router.check_contradiction(&proposed_text, &est_act) {
            if eval.contradicts {
                insert_contradiction_edge_conn(conn, &action.id, &est_act.id, &eval.explanation)?;
                warnings.push(serde_json::json!({
                    "code": "contradiction_detected",
                    "action_id": action.id.as_str(),
                    "established_id": est_act.id.as_str(),
                    "explanation": eval.explanation,
                }));
            }
        }
    }

    Ok(())
}

pub fn count_actions(db: &KnoxDb) -> KnoxResult<i64> {
    Ok(db
        .conn()
        .query_row("SELECT COUNT(*) FROM actions", [], |r| r.get(0))?)
}

/// Test helper: sets `timestamp_ms` for dedupe window tests.
#[cfg(test)]
pub fn set_action_timestamp_ms_for_test(
    db: &KnoxDb,
    id: &ActionId,
    timestamp_ms: i64,
) -> KnoxResult<()> {
    db.conn().execute(
        "UPDATE actions SET timestamp_ms = ?1 WHERE id = ?2",
        params![timestamp_ms, id.as_str()],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::nodes::insert_action;

    #[test]
    fn find_dedupe_candidate_exact_match() {
        let db = KnoxDb::open_memory().unwrap();
        let action = KnoxAction {
            actor: "agent".to_string(),
            action_type: "write".to_string(),
            summary: "Implement parser".to_string(),
            dedupe_key: Some("abc".to_string()),
            ..Default::default()
        };
        insert_action(&db, &action).unwrap();
        let dup = find_dedupe_candidate_conn(
            db.conn(),
            &action,
            "abc",
            None,
            &|_| HashSet::new(),
            &|_, _| 0.0,
        )
        .unwrap()
        .unwrap();
        assert_eq!(dup, action.id);
    }
}
