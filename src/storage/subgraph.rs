//! Bounded subgraph traversal queries (recursive CTE).

use rusqlite::params_from_iter;

use super::db::KnoxDb;
use crate::core::error::KnoxResult;
use crate::core::ids::ActionId;

/// SQL filter restricting recursive subgraph expansion strictly to causal edges
/// permitted by the v9 `edges.edge_type` CHECK constraint.
pub const CAUSAL_EDGE_SQL_FILTER: &str = "e.edge_type IN ('caused_by', 'supersedes', 'implements', 'depends_on', 'verifies', 'reverts', 'resolves')";

/// Direction in which a subgraph should be expanded from its anchors.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubgraphDirection {
    Ancestors,
    Descendants,
    Both,
}

fn build_subgraph_cte_sql(anchor_count: usize, direction: SubgraphDirection) -> String {
    let placeholders = vec!["?"; anchor_count].join(", ");

    let recursive_select = match direction {
        SubgraphDirection::Ancestors => format!(
            "SELECT a.id, c.depth + 1, c.path || a.id || ','
            FROM connected c
            JOIN edges e ON e.from_action_id = c.action_id
            JOIN actions a ON a.id = e.to_id
            WHERE c.depth < CAST(? AS INTEGER)
              AND instr(c.path, ',' || a.id || ',') = 0
              AND {CAUSAL_EDGE_SQL_FILTER}"
        ),
        SubgraphDirection::Descendants => format!(
            "SELECT a.id, c.depth + 1, c.path || a.id || ','
            FROM connected c
            JOIN edges e ON e.to_id = c.action_id
            JOIN actions a ON a.id = e.from_action_id
            WHERE c.depth < CAST(? AS INTEGER)
              AND instr(c.path, ',' || a.id || ',') = 0
              AND {CAUSAL_EDGE_SQL_FILTER}"
        ),
        SubgraphDirection::Both => format!(
            "SELECT a.id, c.depth + 1, c.path || a.id || ','
            FROM connected c
            JOIN edges e ON (e.from_action_id = c.action_id OR e.to_id = c.action_id)
            JOIN actions a ON a.id = (CASE WHEN e.from_action_id = c.action_id THEN e.to_id ELSE e.from_action_id END)
            WHERE c.depth < CAST(? AS INTEGER)
              AND instr(c.path, ',' || a.id || ',') = 0
              AND {CAUSAL_EDGE_SQL_FILTER}"
        ),
    };

    format!(
        "WITH RECURSIVE connected(action_id, depth, path) AS (
            SELECT id, 0, ',' || id || ',' FROM actions WHERE id IN ({placeholders})
            UNION
            {recursive_select}
        )
        SELECT action_id, MIN(depth) as min_depth FROM connected
        GROUP BY action_id
        ORDER BY min_depth ASC
        LIMIT ?;"
    )
}

/// Returns action IDs in the bounded connected component for the given anchors.
pub fn connected_action_ids(
    db: &KnoxDb,
    anchors: &[ActionId],
    max_depth: usize,
    max_nodes: usize,
    direction: SubgraphDirection,
) -> KnoxResult<Vec<ActionId>> {
    if anchors.is_empty() {
        return Ok(Vec::new());
    }

    let conn = db.conn();
    let cte_sql = build_subgraph_cte_sql(anchors.len(), direction);
    let max_depth_i64 = max_depth as i64;
    let limit_i64 = (max_nodes + 1) as i64;
    let mut params_vec: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(anchors.len() + 2);
    for anchor in anchors {
        params_vec.push(&anchor.0);
    }
    params_vec.push(&max_depth_i64);
    params_vec.push(&limit_i64);

    let mut stmt = conn.prepare(&cte_sql)?;
    stmt.query_map(params_from_iter(params_vec.iter()), |r| {
        r.get::<_, String>(0).map(ActionId::from)
    })?
    .collect::<Result<Vec<_>, _>>()
    .map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::nodes::insert_action;
    use chrono::Utc;

    fn sample_action(summary: &str, parent: Option<ActionId>) -> crate::core::types::KnoxAction {
        crate::core::types::KnoxAction {
            actor: "human".to_string(),
            action_type: "plan".to_string(),
            summary: summary.to_string(),
            parent_action_id: parent,
            timestamp: Utc::now(),
            ..Default::default()
        }
    }

    #[test]
    fn connected_ids_include_chain() {
        let db = KnoxDb::open_memory().unwrap();
        let plan = sample_action("Plan", None);
        let write = sample_action("Write", Some(plan.id.clone()));
        insert_action(&db, &plan).unwrap();
        insert_action(&db, &write).unwrap();
        let ids = connected_action_ids(
            &db,
            std::slice::from_ref(&write.id),
            2,
            10,
            SubgraphDirection::Both,
        )
        .unwrap();
        assert_eq!(ids.len(), 2);
    }
}
