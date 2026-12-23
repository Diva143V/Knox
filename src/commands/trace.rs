//! Causal trace command.
//!
//! Business logic for `knox_trace`: resolves an anchor action by ID or file
//! path, then delegates to the lineage handler for ancestor traversal with a
//! token budget (default 800).

use serde::Deserialize;
use serde_json::{Value, json};

use crate::core::budget::{DEFAULT_TRACE_BUDGET, estimate_tokens, truncate_to_budget};
use crate::core::error::{KnoxError, KnoxResult};
use crate::storage::db::KnoxDb;

/// Input parameters for `knox_trace`.
#[derive(Debug, Deserialize, Default)]
pub struct TraceParams {
    pub from: Option<String>,
    pub to: Option<String>,
    pub file_path: Option<String>,
    pub depth: Option<usize>,
    pub max_nodes: Option<usize>,
    pub direction: Option<String>,
    #[serde(alias = "mode")]
    pub mode: Option<String>,
    pub budget: Option<usize>,
    pub format: Option<String>,
    pub project: Option<String>,
}

/// Runs a bounded causal trace through the backend-agnostic [`crate::storage::store::KnoxStore`] seam.
pub fn cmd_trace_store(
    store: &dyn crate::storage::store::KnoxStore,
    params: &TraceParams,
) -> KnoxResult<TraceResult> {
    let from = params
        .from
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let to = params
        .to
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let file_path = params
        .file_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let anchor = match (from, to, file_path) {
        (Some(f), Some(t), _) => crate::storage::store::TraceAnchor::Path {
            from: crate::core::ids::ActionId::from(f),
            to: crate::core::ids::ActionId::from(t),
        },
        (Some(f), None, _) => {
            crate::storage::store::TraceAnchor::Action(crate::core::ids::ActionId::from(f))
        }
        (_, _, Some(fp)) => crate::storage::store::TraceAnchor::FilePath(fp.to_string()),
        _ => {
            return Err(KnoxError::InvalidInput(
                "Trace requires 'from' action ID or 'file_path'".to_string(),
            ));
        }
    };
    let mut opts = crate::storage::store::TraceOpts {
        project: params.project.clone(),
        ..Default::default()
    };
    if let Some(d) = params.depth {
        opts.depth = d;
    }
    if let Some(m) = params.max_nodes {
        opts.max_nodes = m;
    }
    if let Some(b) = params.budget {
        opts.budget = b;
    }
    if let Some(dir) = params.direction.as_ref().or(params.mode.as_ref()) {
        opts.direction = dir.clone();
    }
    store.trace(anchor, opts)
}

pub use crate::core::types::TraceResult;

/// Runs the causal trace for `knox_trace`.
///
/// Accepts either `from` (an action ID) or `file_path` as the anchor,
/// normalizes parameters for the lineage handler, renders the causal chain
/// as Markdown, and truncates it to the caller's token budget (default 800).
pub fn cmd_trace(db: &KnoxDb, input: TraceParams) -> KnoxResult<TraceResult> {
    let start_instant = std::time::Instant::now();
    let budget = input.budget.unwrap_or(DEFAULT_TRACE_BUDGET);
    let project = input.project.clone();

    // If both 'from' and 'to' are provided, trace the directed causal path between them.
    if let (Some(from_str), Some(to_str)) = (
        input.from.as_deref().map(str::trim),
        input.to.as_deref().map(str::trim),
    ) {
        let from_id = crate::core::ids::ActionId::from(from_str.trim());
        let to_id = crate::core::ids::ActionId::from(to_str.trim());

        let from_act = crate::storage::nodes::get_action(db, &from_id)?;
        let to_act = crate::storage::nodes::get_action(db, &to_id)?;

        if from_act.is_none() || to_act.is_none() {
            let reason = if from_act.is_none() {
                "from_not_found"
            } else {
                "to_not_found"
            };
            let result = json!({
                "target_id": from_str,
                "to_id": to_str,
                "direction": "path",
                "depth": 0,
                "chain": [],
                "markdown": format!("No causal path found between `{from_str}` and `{to_str}` ({reason})."),
                "reason": reason,
                "truncated": false,
            });
            return render_trace_budget(db, result, budget, project, start_instant);
        }

        let max_nodes = input
            .max_nodes
            .unwrap_or(crate::graph::loader::DEFAULT_MAX_NODES);
        let max_depth = input.depth.unwrap_or(10);

        let bounded = crate::graph::loader::load_subgraph_bounded(
            db,
            &[from_id.clone(), to_id.clone()],
            max_depth,
            max_nodes,
            crate::graph::loader::SubgraphDirection::Both,
        )?;

        let (path_opt, forward) = if let Some(p) =
            crate::graph::traversal::path_between(&bounded.graph, &from_id, &to_id)
        {
            (Some(p), true)
        } else if let Some(p) =
            crate::graph::traversal::path_between(&bounded.graph, &to_id, &from_id)
        {
            (Some(p), false)
        } else {
            (None, true)
        };

        if let Some(path_nodes) = path_opt {
            use petgraph::visit::EdgeRef;

            let node_index = crate::graph::loader::build_node_index(&bounded.graph);
            let mut hop_labels: Vec<String> = Vec::new();
            let mut chain_json: Vec<Value> = Vec::new();

            for (idx, a) in path_nodes.iter().enumerate() {
                let mut entry = json!({
                    "id": a.id.as_str(),
                    "action_type": a.action_type,
                    "summary": a.summary,
                    "actor": a.actor,
                    "files": a.files,
                    "timestamp": a.timestamp.to_rfc3339(),
                });
                if let Some(next) = path_nodes.get(idx + 1)
                    && let (Some(&u), Some(&v)) = (node_index.get(&a.id), node_index.get(&next.id))
                    && let Some(edge) = bounded
                        .graph
                        .edges_directed(u, petgraph::Direction::Outgoing)
                        .find(|e| e.target() == v)
                {
                    let edge_type = edge.weight().edge_type.as_str();
                    let prov = crate::commands::explain::format_edge_provenance(
                        edge.weight().tool_source.as_deref(),
                    );
                    entry["edge_type"] = json!(edge_type);
                    entry["provenance"] = json!(prov);
                    hop_labels.push(format!("--{edge_type} [{prov}]-->"));
                }
                chain_json.push(entry);
            }

            let hops = path_nodes.len().saturating_sub(1);
            let (start_label, end_label) = if forward {
                (from_str, to_str)
            } else {
                (to_str, from_str)
            };

            let mut md_lines = vec![format!(
                "Shortest path from `{start_label}` to `{end_label}` ({hops} {}):",
                if hops == 1 { "hop" } else { "hops" }
            )];

            let mut chain_parts = Vec::new();
            for (idx, node) in path_nodes.iter().enumerate() {
                chain_parts.push(node.id.as_str().to_string());
                if let Some(arrow) = hop_labels.get(idx) {
                    chain_parts.push(arrow.clone());
                }
            }
            md_lines.push(format!("  {}", chain_parts.join(" ")));
            md_lines.push(String::new());

            for (idx, node) in path_nodes.iter().enumerate() {
                let file_ref = if let Some(first_file) = node.files.first() {
                    format!(" | `{first_file}`")
                } else {
                    String::new()
                };
                md_lines.push(format!(
                    "{}. `[{}]` **{}** - {}{}",
                    idx + 1,
                    node.id.as_str(),
                    node.action_type,
                    node.summary,
                    file_ref
                ));
            }
            let markdown = md_lines.join("\n");

            let result = json!({
                "target_id": from_str,
                "to_id": to_str,
                "direction": "path",
                "depth": path_nodes.len().saturating_sub(1),
                "chain": chain_json,
                "markdown": markdown,
                "truncated": bounded.truncated,
                "frontier": bounded.frontier_ids.into_iter().map(|id| id.0).collect::<Vec<String>>(),
            });
            return render_trace_budget(db, result, budget, project, start_instant);
        } else {
            let result = json!({
                "target_id": from_str,
                "to_id": to_str,
                "direction": "path",
                "depth": 0,
                "chain": [],
                "markdown": format!("No causal path found between `{from_str}` and `{to_str}`."),
                "reason": "no_causal_path",
                "truncated": bounded.truncated,
                "frontier": bounded.frontier_ids.into_iter().map(|id| id.0).collect::<Vec<String>>(),
            });
            return render_trace_budget(db, result, budget, project, start_instant);
        }
    }

    if let Some(from) = input.from.as_deref().map(str::trim) {
        let direction = input
            .direction
            .clone()
            .or_else(|| input.mode.clone())
            .or_else(|| Some("ancestors".to_string()));
        let lineage_input = crate::commands::lineage::GetLineageParams {
            action_id: Some(from.to_string()),
            file_path: None,
            max_depth: input.depth.or(Some(10)),
            max_nodes: input.max_nodes,
            format: input
                .format
                .clone()
                .or_else(|| Some("markdown".to_string())),
            direction,
        };
        let result = serde_json::to_value(crate::commands::lineage::cmd_get_lineage(
            db,
            lineage_input,
        )?)
        .map_err(KnoxError::Json)?;
        return render_trace_budget(db, result, budget, project, start_instant);
    }
    if let Some(file_path) = input.file_path.as_deref().map(str::trim) {
        let direction = input
            .direction
            .clone()
            .or_else(|| input.mode.clone())
            .unwrap_or_else(|| "ancestors".to_string());
        let lineage_input = crate::commands::lineage::GetLineageParams {
            action_id: None,
            file_path: Some(file_path.to_string()),
            max_depth: input.depth.or(Some(10)),
            max_nodes: input.max_nodes,
            format: input
                .format
                .clone()
                .or_else(|| Some("markdown".to_string())),
            direction: Some(direction),
        };
        let result = serde_json::to_value(crate::commands::lineage::cmd_get_lineage(
            db,
            lineage_input,
        )?)
        .map_err(KnoxError::Json)?;
        return render_trace_budget(db, result, budget, project, start_instant);
    }
    Err(KnoxError::InvalidInput(
        "trace requires 'from' or 'file_path'".to_string(),
    ))
}

/// Renders a lineage handler result as budgeted Markdown and records telemetry.
/// JSON adapter used by CLI and MCP transport boundaries.
pub fn cmd_trace_from_value(db: &KnoxDb, params: Value) -> KnoxResult<TraceResult> {
    let input: TraceParams = serde_json::from_value(params)
        .map_err(|e| KnoxError::InvalidInput(format!("trace params must be an object: {e}")))?;
    cmd_trace(db, input)
}

fn render_trace_budget(
    db: &KnoxDb,
    result: Value,
    budget: usize,
    project: Option<String>,
    start_instant: std::time::Instant,
) -> KnoxResult<TraceResult> {
    let markdown = result.get("markdown").and_then(Value::as_str).unwrap_or("");
    let (md, budget_used, truncated) = truncate_to_budget(markdown, budget);
    let reason = result.get("reason").and_then(Value::as_str);

    let latency_ms = start_instant.elapsed().as_millis() as u64;
    crate::storage::record_query_log_best_effort(
        db,
        &crate::core::types::QueryLogEntry {
            id: format!("ql_{}", uuid::Uuid::new_v4().simple()),
            ts_ms: chrono::Utc::now().timestamp_millis(),
            tool: "knox_trace".to_string(),
            project_id: project,
            rows: result.get("depth").and_then(Value::as_u64).unwrap_or(0) as usize,
            tokens: budget_used,
            latency_ms,
            reason: reason.map(String::from),
        },
    );

    let budget_truncated = truncated;
    let component_truncated = result
        .get("truncated")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let is_truncated = budget_truncated || component_truncated;

    Ok(TraceResult {
        target_id: result.get("target_id").cloned(),
        to_id: result.get("to_id").cloned(),
        direction: result
            .get("direction")
            .and_then(Value::as_str)
            .unwrap_or("ancestors")
            .to_string(),
        depth: result.get("depth").cloned(),
        chain: result.get("chain").cloned(),
        lineage: result.get("lineage").cloned(),
        impact: result.get("impact").cloned(),
        markdown: md,
        budget,
        budget_used,
        truncated: is_truncated,
        estimate_tokens: estimate_tokens(markdown),
        frontier: result.get("frontier").cloned(),
        reason: reason.map(String::from),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_trace_without_anchor() {
        let db = KnoxDb::open_memory().unwrap();
        assert!(cmd_trace_from_value(&db, json!({})).is_err());
    }

    #[test]
    fn truncates_to_budget() {
        let db = KnoxDb::open_memory().unwrap();
        // Create an action to trace.
        let act = crate::core::types::KnoxAction {
            id: crate::core::ids::ActionId::new(),
            actor: "gemini".to_string(),
            action_type: "write".to_string(),
            summary: "Trace target action".to_string(),
            files: vec!["src/target.rs".to_string()],
            timestamp: chrono::Utc::now(),
            ..Default::default()
        };
        crate::storage::nodes::insert_action(&db, &act).unwrap();

        // A tiny budget should truncate the markdown.
        let result =
            cmd_trace_from_value(&db, json!({"from": act.id.as_str(), "budget": 10})).unwrap();
        assert!(result.budget_used <= 10);
    }

    #[test]
    fn traces_shortest_path_with_edge_labels_and_provenance() {
        let db = KnoxDb::open_memory().unwrap();
        let make =
            |id: &str, kind: &str, summary: &str, file: &str| crate::core::types::KnoxAction {
                id: crate::core::ids::ActionId::from(id),
                actor: "claude-code".to_string(),
                action_type: kind.to_string(),
                summary: summary.to_string(),
                files: vec![file.to_string()],
                timestamp: chrono::Utc::now(),
                is_current: true,
                ..Default::default()
            };
        let a = make("act_plan", "plan", "Use WAL mode", "src/storage/db.rs");
        let b = make(
            "act_impl",
            "decision",
            "Enable SQLite WAL",
            "src/storage/db.rs",
        );
        let c = make("act_verify", "write", "Add WAL test", "tests/db.rs");

        crate::storage::nodes::insert_action(&db, &a).unwrap();
        crate::storage::nodes::insert_action(&db, &b).unwrap();
        crate::storage::nodes::insert_action(&db, &c).unwrap();

        crate::storage::edges::insert_edge(
            &db,
            &crate::core::types::Edge {
                id: "e1".to_string(),
                from_action_id: b.id.clone(),
                to_id: a.id.as_str().to_string(),
                edge_type: "implements".to_string(),
                created_at: chrono::Utc::now(),
                label: None,
                provenance: Some("EXTRACTED".to_string()),
                note: None,
            },
        )
        .unwrap();
        crate::storage::edges::insert_edge(
            &db,
            &crate::core::types::Edge {
                id: "e2".to_string(),
                from_action_id: c.id.clone(),
                to_id: b.id.as_str().to_string(),
                edge_type: "verifies".to_string(),
                created_at: chrono::Utc::now(),
                label: None,
                provenance: Some("INFERRED".to_string()),
                note: None,
            },
        )
        .unwrap();

        let result = cmd_trace_from_value(
            &db,
            json!({"from": "act_plan", "to": "act_verify", "budget": 800}),
        )
        .unwrap();
        assert_eq!(result.direction, "path");
        assert!(
            result
                .markdown
                .contains("Shortest path from `act_plan` to `act_verify` (2 hops):")
        );
        assert!(result.markdown.contains(
            "act_plan --implements [EXTRACTED]--> act_impl --verifies [INFERRED]--> act_verify"
        ));
    }
}
