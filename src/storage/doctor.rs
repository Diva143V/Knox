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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::ids::{ActionId, ProjectId};
    use crate::core::types::{Edge, KnoxAction, Project};
    use crate::storage::edges::{ensure_ref, insert_edge};
    use crate::storage::nodes::{insert_action, insert_project};
    use chrono::Utc;

    #[test]
    fn test_list_distinct_actors_scoped_to_project() {
        let db = KnoxDb::open_memory().unwrap();
        let project = Project {
            id: ProjectId::from("proj_a"),
            name: "proj_a".to_string(),
            path: "/tmp/proj_a".to_string(),
            remote: None,
            created_at: Utc::now(),
        };
        insert_project(&db, &project).unwrap();

        for (actor, project_id) in [
            ("alice", Some("proj_a")),
            ("bob", Some("other")),
            ("alice", None),
        ] {
            let action = KnoxAction {
                id: ActionId::new(),
                actor: actor.to_string(),
                action_type: "plan".to_string(),
                summary: format!("work by {actor}"),
                project_id: project_id.map(ProjectId::from),
                timestamp: Utc::now(),
                ..Default::default()
            };
            insert_action(&db, &action).unwrap();
        }

        let actors = list_distinct_actors(&db, Some("proj_a"), "proj_a").unwrap();
        assert_eq!(actors, vec!["alice".to_string()]);
    }

    #[test]
    fn test_relation_coverage_ratio() {
        let db = KnoxDb::open_memory().unwrap();

        assert!((relation_coverage_ratio(&db).unwrap() - 0.0).abs() < f64::EPSILON);

        let a1 = KnoxAction {
            id: ActionId::new(),
            actor: "human".to_string(),
            action_type: "plan".to_string(),
            summary: "isolated".to_string(),
            timestamp: Utc::now(),
            ..Default::default()
        };
        let a2 = KnoxAction {
            id: ActionId::new(),
            actor: "human".to_string(),
            action_type: "decision".to_string(),
            summary: "linked".to_string(),
            timestamp: Utc::now(),
            ..Default::default()
        };
        insert_action(&db, &a1).unwrap();
        insert_action(&db, &a2).unwrap();

        let ref_id = "file:src/lib.rs";
        ensure_ref(&db, ref_id, "file", "src/lib.rs", None).unwrap();
        insert_edge(
            &db,
            &Edge {
                id: format!("{}:{ref_id}:depends_on", a2.id),
                from_action_id: a2.id.clone(),
                to_id: ref_id.to_string(),
                edge_type: "depends_on".to_string(),
                created_at: Utc::now(),
                label: None,
                provenance: None,
                note: None,
            },
        )
        .unwrap();

        assert!((relation_coverage_ratio(&db).unwrap() - 0.5).abs() < f64::EPSILON);
    }
}
