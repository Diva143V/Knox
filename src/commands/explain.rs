//! Node explanation command for `knox explain`.
//!
//! Resolves an action ID or file path in the causal knowledge graph and reports
//! its metadata, degree, and incoming/outgoing typed connections with
//! provenance tags.

use petgraph::Direction;
use petgraph::visit::EdgeRef;
use serde::{Deserialize, Serialize};

use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::ActionId;
use crate::core::types::QueryFilter;
use crate::graph::loader::{SubgraphDirection, build_node_index, load_subgraph_bounded};
use crate::ingest::summary::normalize_query_file_path;
use crate::storage::db::KnoxDb;

/// Explains an action ID or file path through the backend-agnostic [`crate::storage::store::KnoxStore`] seam.
pub fn cmd_explain_store(
    store: &dyn crate::storage::store::KnoxStore,
    target: &str,
    max_nodes: usize,
) -> KnoxResult<crate::core::types::TraceResult> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err(KnoxError::InvalidInput(
            "Explain target must not be empty".to_string(),
        ));
    }
    let anchor = if store.get_action(&ActionId::from(trimmed))?.is_some() {
        crate::storage::store::TraceAnchor::Action(ActionId::from(trimmed))
    } else {
        crate::storage::store::TraceAnchor::FilePath(trimmed.to_string())
    };
    store.trace(
        anchor,
        crate::storage::store::TraceOpts {
            max_nodes: max_nodes.max(1),
            ..Default::default()
        },
    )
}

/// Converts a backend-agnostic [`crate::core::types::TraceResult`] into the legacy [`ExplainResult`] DTO.
pub fn explain_from_trace(target: &str, trace: &crate::core::types::TraceResult) -> ExplainResult {
    let trimmed = target.trim();
    if trace.reason.as_deref() == Some("not_found")
        || (trace.chain.is_none() && trace.markdown.is_empty())
    {
        return ExplainResult {
            id: trimmed.to_string(),
            action_type: String::new(),
            actor: String::new(),
            summary: String::new(),
            source: None,
            degree: 0,
            incoming_count: 0,
            outgoing_count: 0,
            connections: Vec::new(),
            truncated: trace.truncated,
            reason: trace.reason.clone().or_else(|| Some("not_found".to_string())),
        };
    }

    let chain_items = trace
        .chain
        .as_ref()
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let first = chain_items.first();
    let id = first
        .and_then(|v| v.get("id"))
        .and_then(|v| v.as_str())
        .or_else(|| trace.target_id.as_ref().and_then(|v| v.as_str()))
        .unwrap_or(trimmed)
        .to_string();
    let action_type = first
        .and_then(|v| v.get("action_type"))
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let actor = first
        .and_then(|v| v.get("actor"))
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let summary = first
        .and_then(|v| v.get("summary"))
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let source = first
        .and_then(|v| v.get("files"))
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .map(String::from);

    let mut connections = Vec::new();
    for item in chain_items.iter().skip(1) {
        let target_id = item
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        if target_id.is_empty() {
            continue;
        }
        connections.push(ExplainConnection {
            direction: item
                .get("direction")
                .and_then(|v| v.as_str())
                .unwrap_or("out")
                .to_string(),
            target_id,
            summary: item
                .get("summary")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string(),
            action_type: item
                .get("action_type")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string(),
            edge_type: item
                .get("edge_type")
                .and_then(|v| v.as_str())
                .unwrap_or("relates_to")
                .to_string(),
            provenance: format_edge_provenance(item.get("provenance").and_then(|v| v.as_str())),
        });
    }

    let outgoing_count = connections.iter().filter(|c| c.direction == "out").count();
    let incoming_count = connections.iter().filter(|c| c.direction == "in").count();
    let degree = outgoing_count + incoming_count;

    ExplainResult {
        id,
        action_type,
        actor,
        summary,
        source,
        degree,
        incoming_count,
        outgoing_count,
        connections,
        truncated: trace.truncated,
        reason: trace.reason.clone(),
    }
}

/// Maximum connections returned in text mode before summarizing remaining.
const DEFAULT_MAX_DISPLAY_CONNECTIONS: usize = 20;

/// Single directional connection attached to an explained node.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExplainConnection {
    /// `"out"` (`-->`) or `"in"` (`<--`).
    pub direction: String,
    /// Neighbor action ID.
    pub target_id: String,
    /// Neighbor summary (compact one-line label).
    pub summary: String,
    /// Neighbor action type (e.g. `decision`, `write`, `plan`).
    pub action_type: String,
    /// Relationship type (e.g. `implements`, `caused_by`, `depends_on`, `relates_to`).
    pub edge_type: String,
    /// Provenance tag (e.g. `EXTRACTED`, `INFERRED`, or tool/actor source).
    pub provenance: String,
}

/// Structured output returned by `cmd_explain`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExplainResult {
    pub id: String,
    pub action_type: String,
    pub actor: String,
    pub summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    pub degree: usize,
    pub incoming_count: usize,
    pub outgoing_count: usize,
    pub connections: Vec<ExplainConnection>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Formats an edge provenance string consistently for terminal output.
pub fn format_edge_provenance(tool_source: Option<&str>) -> String {
    match tool_source.map(str::trim) {
        Some(src) if !src.is_empty() => src.to_string(),
        _ => "EXTRACTED".to_string(),
    }
}

/// Explains an action node (or the latest current action for a file path).
pub fn cmd_explain(db: &KnoxDb, target: &str, max_nodes: usize) -> KnoxResult<ExplainResult> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err(KnoxError::InvalidInput(
            "explain requires an action ID or file path".to_string(),
        ));
    }

    let action_id = ActionId::from(trimmed);
    let action = if let Some(found) = crate::storage::nodes::get_action(db, &action_id)? {
        found
    } else {
        // Fallback: resolve as a file path and pick the most recent current action.
        let norm = normalize_query_file_path(trimmed);
        let filter = QueryFilter {
            file_path: Some(norm),
            current_only: true,
            limit: 1,
            ..Default::default()
        };
        let res = crate::storage::queries::query_actions(db, &filter)?;
        match res.results.into_iter().next() {
            Some(found) => found,
            None => {
                return Ok(ExplainResult {
                    id: trimmed.to_string(),
                    action_type: String::new(),
                    actor: String::new(),
                    summary: String::new(),
                    source: None,
                    degree: 0,
                    incoming_count: 0,
                    outgoing_count: 0,
                    connections: Vec::new(),
                    truncated: false,
                    reason: Some("not_found".to_string()),
                });
            }
        }
    };

    let bounded = load_subgraph_bounded(
        db,
        std::slice::from_ref(&action.id),
        1,
        max_nodes.max(2),
        SubgraphDirection::Both,
    )?;

    let node_index = build_node_index(&bounded.graph);
    let mut connections = Vec::new();
    let mut outgoing_count = 0usize;
    let mut incoming_count = 0usize;

    if let Some(&idx) = node_index.get(&action.id) {
        for edge in bounded.graph.edges_directed(idx, Direction::Outgoing) {
            let target_node = &bounded.graph[edge.target()];
            let weight = edge.weight();
            outgoing_count += 1;
            connections.push(ExplainConnection {
                direction: "out".to_string(),
                target_id: target_node.id.as_str().to_string(),
                summary: target_node.summary.clone(),
                action_type: target_node.action_type.clone(),
                edge_type: weight.edge_type.clone(),
                provenance: format_edge_provenance(weight.tool_source.as_deref()),
            });
        }

        for edge in bounded.graph.edges_directed(idx, Direction::Incoming) {
            let source_node = &bounded.graph[edge.source()];
            let weight = edge.weight();
            incoming_count += 1;
            connections.push(ExplainConnection {
                direction: "in".to_string(),
                target_id: source_node.id.as_str().to_string(),
                summary: source_node.summary.clone(),
                action_type: source_node.action_type.clone(),
                edge_type: weight.edge_type.clone(),
                provenance: format_edge_provenance(weight.tool_source.as_deref()),
            });
        }
    }

    // Deterministic order: outgoing first, then incoming, sorted by edge_type then target_id.
    connections.sort_by(|a, b| {
        b.direction
            .cmp(&a.direction)
            .then_with(|| a.edge_type.cmp(&b.edge_type))
            .then_with(|| a.target_id.cmp(&b.target_id))
    });

    let degree = outgoing_count + incoming_count;

    Ok(ExplainResult {
        id: action.id.as_str().to_string(),
        action_type: action.action_type,
        actor: action.actor,
        summary: action.summary,
        source: action.files.first().cloned(),
        degree,
        incoming_count,
        outgoing_count,
        connections,
        truncated: bounded.truncated,
        reason: None,
    })
}

/// Formats an `ExplainResult` as concise terminal output matching `knox path`.
pub fn format_explain_result(result: &ExplainResult) -> String {
    if let Some(reason) = &result.reason {
        return format!("Node `{}` not found ({reason}).\n", result.id);
    }

    let mut out = String::new();
    out.push_str(&format!("Node: {} ({})\n", result.id, result.action_type));
    if !result.summary.is_empty() {
        out.push_str(&format!("  Summary:   {}\n", result.summary));
    }
    if let Some(source) = &result.source {
        out.push_str(&format!("  Source:    {source}\n"));
    }
    out.push_str(&format!("  Actor:     {}\n", result.actor));
    out.push_str(&format!(
        "  Degree:    {} ({} out, {} in)\n",
        result.degree, result.outgoing_count, result.incoming_count
    ));

    if result.connections.is_empty() {
        out.push_str("\nConnections (0): none\n");
        return out;
    }

    out.push_str(&format!("\nConnections ({}):\n", result.connections.len()));
    for conn in result
        .connections
        .iter()
        .take(DEFAULT_MAX_DISPLAY_CONNECTIONS)
    {
        let arrow = if conn.direction == "out" {
            "-->"
        } else {
            "<--"
        };
        let label = if conn.summary.is_empty() {
            conn.target_id.clone()
        } else {
            format!("{} ({})", conn.target_id, conn.summary)
        };
        out.push_str(&format!(
            "  {arrow} {label} [{}] [{}]\n",
            conn.edge_type, conn.provenance
        ));
    }

    if result.connections.len() > DEFAULT_MAX_DISPLAY_CONNECTIONS {
        out.push_str(&format!(
            "  ... (+{} more connections)\n",
            result.connections.len() - DEFAULT_MAX_DISPLAY_CONNECTIONS
        ));
    }

    if result.truncated {
        out.push_str("\n(Note: neighborhood truncated at max_nodes limit.)\n");
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::types::{Edge, KnoxAction};
    use crate::storage::edges::insert_edge;
    use crate::storage::nodes::insert_action;
    use chrono::Utc;

    fn mock_action(id: &str, action_type: &str, summary: &str, file: &str) -> KnoxAction {
        KnoxAction {
            id: ActionId::from(id),
            actor: "claude-code".to_string(),
            action_type: action_type.to_string(),
            summary: summary.to_string(),
            files: vec![file.to_string()],
            timestamp: Utc::now(),
            is_current: true,
            ..Default::default()
        }
    }

    #[test]
    fn explains_node_with_incoming_and_outgoing_edges() {
        let db = KnoxDb::open_memory().unwrap();
        let a = mock_action(
            "act_plan",
            "plan",
            "Introduce WAL mode",
            "src/storage/db.rs",
        );
        let b = mock_action(
            "act_impl",
            "decision",
            "Enable SQLite WAL",
            "src/storage/db.rs",
        );
        let c = mock_action(
            "act_test",
            "write",
            "Add WAL concurrency test",
            "tests/db.rs",
        );

        insert_action(&db, &a).unwrap();
        insert_action(&db, &b).unwrap();
        insert_action(&db, &c).unwrap();

        insert_edge(
            &db,
            &Edge {
                id: "edge_1".to_string(),
                from_action_id: b.id.clone(),
                to_id: a.id.as_str().to_string(),
                edge_type: "implements".to_string(),
                created_at: Utc::now(),
                label: None,
                provenance: Some("EXTRACTED".to_string()),
                note: None,
            },
        )
        .unwrap();
        insert_edge(
            &db,
            &Edge {
                id: "edge_2".to_string(),
                from_action_id: c.id.clone(),
                to_id: b.id.as_str().to_string(),
                edge_type: "verifies".to_string(),
                created_at: Utc::now(),
                label: None,
                provenance: Some("INFERRED".to_string()),
                note: None,
            },
        )
        .unwrap();

        let res = cmd_explain(&db, "act_impl", 50).unwrap();
        assert_eq!(res.id, "act_impl");
        assert_eq!(res.source.as_deref(), Some("src/storage/db.rs"));
        assert_eq!(res.degree, 2);
        assert_eq!(res.outgoing_count, 1);
        assert_eq!(res.incoming_count, 1);

        let formatted = format_explain_result(&res);
        assert!(formatted.contains("Node: act_impl (decision)"));
        assert!(formatted.contains("[implements] [EXTRACTED]"));
        assert!(formatted.contains("[verifies] [INFERRED]"));
    }

    #[test]
    fn explain_returns_not_found_for_missing_node() {
        let db = KnoxDb::open_memory().unwrap();
        let res = cmd_explain(&db, "act_missing", 50).unwrap();
        assert_eq!(res.reason.as_deref(), Some("not_found"));
        assert!(format_explain_result(&res).contains("not found"));
    }
}
