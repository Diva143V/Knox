//! Cypher causal and cross-layer trace helpers for [super::relate_adapter::RelateAdapter].

use std::collections::HashSet;

use relate::{Connection, Value as RelateValue};
use serde_json::{Value, json};

use crate::core::budget::estimate_tokens;
use crate::core::error::KnoxResult;
use crate::core::ids::ActionId;
use crate::core::types::TraceResult;
use crate::storage::relate_cypher::{map_relate_err, params, s_val, val_as_str};
use crate::storage::store::TraceOpts;

const CAUSAL_REL_PATTERN: &str =
    ":CAUSED_BY|SUPERSEDES|IMPLEMENTS|DEPENDS_ON|VERIFIES|REVERTS|RESOLVES|caused_by|supersedes|implements|depends_on|verifies|reverts|resolves";

pub(super) fn trace_shortest_path(
    conn: &mut Connection,
    from: &ActionId,
    to: &ActionId,
    opts: &TraceOpts,
) -> KnoxResult<TraceResult> {
    let from_exists = query_action_summary(conn, &from.0)?.is_some();
    let to_exists = query_action_summary(conn, &to.0)?.is_some();
    if !from_exists || !to_exists {
        let reason = if !from_exists {
            "from_not_found"
        } else {
            "to_not_found"
        };
        return Ok(empty_path_result(from, to, opts, reason));
    }

    let max_depth = opts.depth.clamp(1, 32);
    let forward_q = format!(
        "MATCH (a:Action {{id: $from_id}}), (b:Action {{id: $to_id}}) \
         MATCH p = shortestPath((a)-[{CAUSAL_REL_PATTERN}*1..{max_depth}]->(b)) \
         RETURN [n IN nodes(p) | [n.id, n.action_type, n.summary]], \
                [r IN relationships(p) | [type(r), r.provenance]]"
    );
    let reverse_q = format!(
        "MATCH (a:Action {{id: $from_id}}), (b:Action {{id: $to_id}}) \
         MATCH p = shortestPath((b)-[{CAUSAL_REL_PATTERN}*1..{max_depth}]->(a)) \
         RETURN [n IN nodes(p) | [n.id, n.action_type, n.summary]], \
                [r IN relationships(p) | [type(r), r.provenance]]"
    );
    let p = params(&[("from_id", s_val(&from.0)), ("to_id", s_val(&to.0))]);

    let (mut nodes, mut rels) = run_shortest_path_query(conn, &forward_q, &p, "Forward");
    if nodes.is_empty() {
        let (rev_nodes, rev_rels) = run_shortest_path_query(conn, &reverse_q, &p, "Reverse");
        nodes = rev_nodes;
        rels = rev_rels;
        nodes.reverse();
        rels.reverse();
    }
    if nodes.is_empty() {
        return Ok(empty_path_result(from, to, opts, "no_path_found"));
    }

    Ok(format_shortest_path_result(from, to, opts, &nodes, &rels))
}

fn empty_path_result(
    from: &ActionId,
    to: &ActionId,
    opts: &TraceOpts,
    reason: &str,
) -> TraceResult {
    let mut res = empty_trace_result(opts, reason);
    res.target_id = Some(json!(from.0));
    res.to_id = Some(json!(to.0));
    res.direction = "path".to_string();
    res.frontier = Some(json!(0));
    res.markdown = format!(
        "No causal path found between `{}` and `{}` ({reason}).",
        from.0, to.0
    );
    res
}

fn run_shortest_path_query(
    conn: &mut Connection,
    query: &str,
    query_params: &std::collections::BTreeMap<String, RelateValue>,
    label: &str,
) -> (
    Vec<(String, String, String)>,
    Vec<(String, String)>,
) {
    match conn.query_with_params(query, query_params.clone()) {
        Ok(res) => extract_path_nodes_and_rels(Some(res)),
        Err(err) => {
            tracing::warn!(error = %err, query = %query, "{label} shortestPath query failed");
            (Vec::new(), Vec::new())
        }
    }
}

fn format_shortest_path_result(
    from: &ActionId,
    to: &ActionId,
    opts: &TraceOpts,
    nodes: &[(String, String, String)],
    rels: &[(String, String)],
) -> TraceResult {
    let hops = nodes.len().saturating_sub(1);
    let chain_val: Vec<Value> = nodes
        .iter()
        .enumerate()
        .map(|(idx, (id, atype, summary))| {
            let mut obj = json!({"id": id, "action_type": atype, "summary": summary});
            if let Some((etype, prov)) = rels.get(idx) {
                obj["edge_type"] = json!(etype);
                obj["provenance"] = json!(prov);
            }
            obj
        })
        .collect();
    let mut lines = Vec::new();
    let mut used = 0usize;
    let mut truncated = false;
    for (idx, (id, atype, summary)) in nodes.iter().enumerate() {
        let prefix = if idx == 0 {
            String::new()
        } else if let Some((etype, prov)) = rels.get(idx - 1) {
            format!("--{etype} [{prov}]--> ")
        } else {
            "-> ".to_string()
        };
        let line = format!("{prefix}[{id}] {atype}: {summary}");
        let cost = estimate_tokens(&line);
        if used + cost > opts.budget && !lines.is_empty() {
            truncated = true;
            break;
        }
        used += cost;
        lines.push(line);
    }

    TraceResult {
        target_id: Some(json!(from.0)),
        to_id: Some(json!(to.0)),
        direction: "path".to_string(),
        depth: Some(json!(hops)),
        chain: Some(json!(chain_val)),
        lineage: None,
        impact: None,
        markdown: lines.join("\n"),
        budget: opts.budget,
        budget_used: used,
        truncated,
        estimate_tokens: used,
        frontier: Some(json!(0)),
        reason: None,
    }
}

pub(super) fn trace_action_lineage(
    conn: &mut Connection,
    anchor: &ActionId,
    opts: &TraceOpts,
) -> KnoxResult<TraceResult> {
    let max_depth = opts.depth.clamp(1, 16);
    let edge_pattern = match opts.direction.to_ascii_lowercase().as_str() {
        "in" | "incoming" | "ancestors" | "up" => {
            format!("<-[{CAUSAL_REL_PATTERN}*1..{max_depth}]-")
        }
        "out" | "outgoing" | "descendants" | "impact" | "down" => {
            format!("-[{CAUSAL_REL_PATTERN}*1..{max_depth}]->")
        }
        _ => format!("-[{CAUSAL_REL_PATTERN}*1..{max_depth}]-"),
    };
    let cypher = format!(
        "MATCH (start:Action {{id: $id}}) \
         OPTIONAL MATCH (start){edge_pattern}(n:Action) \
         RETURN DISTINCT start.id, start.action_type, start.summary, \
                         n.id, n.action_type, n.summary \
         LIMIT {}",
        opts.max_nodes.max(1)
    );
    let res = conn
        .query_with_params(&cypher, params(&[("id", s_val(&anchor.0))]))
        .map_err(map_relate_err)?;
    let mut seen = HashSet::new();
    let mut rows: Vec<(String, String, String)> = Vec::new();
    for r in res.rows {
        if let (Some(id), Some(at), Some(sum)) = (
            r.first().and_then(val_as_str),
            r.get(1).and_then(val_as_str),
            r.get(2).and_then(val_as_str),
        ) && seen.insert(id.to_string())
        {
            rows.push((id.to_string(), at.to_string(), sum.to_string()));
        }
        if let (Some(id), Some(at), Some(sum)) = (
            r.get(3).and_then(val_as_str),
            r.get(4).and_then(val_as_str),
            r.get(5).and_then(val_as_str),
        ) && seen.insert(id.to_string())
        {
            rows.push((id.to_string(), at.to_string(), sum.to_string()));
        }
    }
    build_trace_result(anchor.0.clone(), opts, rows)
}

pub(super) fn trace_code_target(
    conn: &mut Connection,
    target_key: &str,
    kind: &str,
    opts: &TraceOpts,
) -> KnoxResult<TraceResult> {
    let limit = opts.max_nodes.max(1);
    let max_depth = opts.depth.clamp(1, 16);
    let match_head = if kind == "file" {
        "MATCH (a:Action)-[r:DECIDED_ON]->(t:CodeFile {path: $key})"
    } else {
        "MATCH (a:Action)-[r:AFFECTS_SYMBOL]->(t:CodeSymbol {key: $key})"
    };
    let cypher = if max_depth > 1 {
        format!(
            "{match_head} \
             OPTIONAL MATCH (a)-[*1..{}]-(rel:Action) \
             RETURN DISTINCT a.id, a.action_type, a.summary, \
                             rel.id, rel.action_type, rel.summary \
             LIMIT {limit}",
            max_depth - 1
        )
    } else {
        format!(
            "{match_head} \
             RETURN DISTINCT a.id, a.action_type, a.summary, r.provenance \
             LIMIT {limit}"
        )
    };
    let res = conn
        .query_with_params(&cypher, params(&[("key", s_val(target_key))]))
        .map_err(map_relate_err)?;
    let mut seen = HashSet::new();
    let mut rows: Vec<(String, String, String)> = Vec::new();
    for r in res.rows {
        for base in [0usize, 3usize] {
            if base == 3 && max_depth <= 1 {
                break;
            }
            if let (Some(id), Some(at), Some(sum)) = (
                r.get(base).and_then(val_as_str),
                r.get(base + 1).and_then(val_as_str),
                r.get(base + 2).and_then(val_as_str),
            ) && seen.insert(id.to_string())
            {
                rows.push((id.to_string(), at.to_string(), sum.to_string()));
            }
        }
        if rows.len() >= limit {
            rows.truncate(limit);
            break;
        }
    }
    build_trace_result(target_key.to_string(), opts, rows)
}

fn build_trace_result(
    target: String,
    opts: &TraceOpts,
    rows: Vec<(String, String, String)>,
) -> KnoxResult<TraceResult> {
    let mut lines = Vec::new();
    let mut used = 0usize;
    let mut truncated = false;
    for (id, atype, summary) in &rows {
        let line = format!("[{id}] {atype}: {summary}");
        let cost = estimate_tokens(&line);
        if used + cost > opts.budget && !lines.is_empty() {
            truncated = true;
            break;
        }
        used += cost;
        lines.push(line);
    }
    let reason = if rows.is_empty() {
        Some("no_matching_nodes".to_string())
    } else {
        None
    };
    Ok(TraceResult {
        target_id: Some(json!(target)),
        to_id: None,
        direction: opts.direction.clone(),
        depth: Some(json!(opts.depth)),
        chain: Some(json!(lines)),
        lineage: None,
        impact: None,
        markdown: lines.join("\n"),
        budget: opts.budget,
        budget_used: used,
        truncated,
        estimate_tokens: used,
        frontier: None,
        reason,
    })
}

pub(super) fn empty_trace_result(opts: &TraceOpts, reason: &str) -> TraceResult {
    TraceResult {
        target_id: None,
        to_id: None,
        direction: opts.direction.clone(),
        depth: Some(json!(0)),
        chain: Some(json!([])),
        lineage: None,
        impact: None,
        markdown: String::new(),
        budget: opts.budget,
        budget_used: 0,
        truncated: false,
        estimate_tokens: 0,
        frontier: None,
        reason: Some(reason.to_string()),
    }
}

fn extract_path_nodes_and_rels(
    res: Option<relate::QueryResult>,
) -> (Vec<(String, String, String)>, Vec<(String, String)>) {
    let Some(res) = res else {
        return (Vec::new(), Vec::new());
    };
    let Some(row) = res.rows.first() else {
        return (Vec::new(), Vec::new());
    };
    let mut out_nodes = Vec::new();
    if let Some(RelateValue::List(items)) = row.first() {
        out_nodes.reserve(items.len());
        for item in items.iter() {
            if let RelateValue::List(triple) = item
                && let (Some(id), Some(atype), Some(summary)) = (
                    triple.first().and_then(val_as_str),
                    triple.get(1).and_then(val_as_str),
                    triple.get(2).and_then(val_as_str),
                )
            {
                out_nodes.push((id.to_string(), atype.to_string(), summary.to_string()));
            }
        }
    }
    let mut out_rels = Vec::new();
    if let Some(RelateValue::List(items)) = row.get(1) {
        out_rels.reserve(items.len());
        for item in items.iter() {
            if let RelateValue::List(pair) = item
                && let Some(etype) = pair.first().and_then(val_as_str)
            {
                let prov = pair
                    .get(1)
                    .and_then(val_as_str)
                    .unwrap_or("untagged")
                    .to_string();
                out_rels.push((etype.to_string(), prov));
            }
        }
    }
    (out_nodes, out_rels)
}

/// Request parameters for [`expand_neighborhood_cypher`].
pub(super) struct CypherExpandRequest<'a> {
    pub seeds: &'a [ActionId],
    pub max_hops: usize,
    pub max_nodes: usize,
    pub direction: &'a str,
    pub include_all_edges: bool,
}

/// Finds a shortest cross-layer path spanning Action, CodeFile, and CodeSymbol nodes.
#[allow(dead_code)]
pub(super) fn trace_cross_layer_path(
    conn: &mut Connection,
    from_key: &str,
    to_key: &str,
    depth: usize,
    limit: usize,
) -> KnoxResult<relate::QueryResult> {
    let query = crate::storage::schema_cypher::SHORTEST_PATH_CROSS_LAYER_CYPHER
        .replace("$depth", &depth.clamp(1, 16).to_string())
        .replace("$limit", &limit.clamp(1, 20).to_string());
    conn.query_with_params(
        &query,
        params(&[("from", s_val(from_key)), ("to", s_val(to_key))]),
    )
    .map_err(map_relate_err)
}

/// Expands a bounded neighborhood from `req.seeds` via Cypher, optionally across all edge types
/// (decision causal + associative + contradiction + bridge + code edges).
pub(super) fn expand_neighborhood_cypher(
    conn: &mut Connection,
    req: CypherExpandRequest<'_>,
) -> KnoxResult<crate::storage::store::NeighborhoodResult> {
    use crate::storage::store::{HopEdge, NeighborhoodResult, classify_edge_category};
    use std::collections::{HashMap, VecDeque};

    if req.seeds.is_empty() || req.max_nodes == 0 {
        return Ok(NeighborhoodResult::default());
    }

    let limit = req.max_nodes.clamp(1, 500);
    let depth_limit = req.max_hops.clamp(1, 16);
    let rel_filter = if req.include_all_edges {
        String::new()
    } else {
        CAUSAL_REL_PATTERN.to_string()
    };
    let pattern = match req.direction.to_ascii_lowercase().as_str() {
        "in" | "incoming" | "ancestors" | "up" => format!("<-[r{rel_filter}]-"),
        "out" | "outgoing" | "descendants" | "impact" | "down" => format!("-[r{rel_filter}]->"),
        _ => format!("-[r{rel_filter}]-"),
    };

    let mut distances: HashMap<String, usize> = HashMap::new();
    let mut visited_ids: HashSet<String> = HashSet::new();
    let mut seen_edges: HashSet<(String, String, String)> = HashSet::new();
    let mut actions = Vec::new();
    let mut edges = Vec::new();
    let mut queue: VecDeque<(String, usize)> = VecDeque::new();
    let mut truncated = false;

    for seed in req.seeds {
        if visited_ids.insert(seed.0.clone()) {
            distances.insert(seed.0.clone(), 0);
            queue.push_back((seed.0.clone(), 0));
        }
    }

    let step_cypher = format!(
        "MATCH (a:Action {{id: $id}}){pattern}(b) \
         RETURN startNode(r).id, endNode(r).id, type(r), r.provenance, \
                b.id, b.action_type, b.summary, b.actor, b.path, b.key \
         LIMIT {limit}"
    );

    while let Some((curr_id, depth)) = queue.pop_front() {
        if depth >= depth_limit {
            continue;
        }
        let res = match conn.query_with_params(&step_cypher, params(&[("id", s_val(&curr_id))])) {
            Ok(r) => r,
            Err(err) => {
                tracing::warn!(error = %err, "expand_neighborhood_cypher step failed");
                continue;
            }
        };
        for row in res.rows {
            let from_id = row
                .first()
                .and_then(val_as_str)
                .unwrap_or(&curr_id)
                .to_string();
            let target_key = row
                .get(4)
                .and_then(val_as_str)
                .or_else(|| row.get(8).and_then(val_as_str))
                .or_else(|| row.get(9).and_then(val_as_str))
                .unwrap_or("")
                .to_string();
            if target_key.is_empty() {
                continue;
            }
            let to_id = row
                .get(1)
                .and_then(val_as_str)
                .unwrap_or(&target_key)
                .to_string();
            let etype = row
                .get(2)
                .and_then(val_as_str)
                .unwrap_or("relates_to")
                .to_string();
            let prov = row.get(3).and_then(val_as_str).map(ToString::to_string);

            let edge_key = (from_id.clone(), to_id.clone(), etype.clone());
            if seen_edges.insert(edge_key) {
                edges.push(HopEdge {
                    from_id: from_id.clone(),
                    to_id: to_id.clone(),
                    category: classify_edge_category(&etype).to_string(),
                    edge_type: etype,
                    provenance: prov,
                });
            }

            if visited_ids.insert(target_key.clone()) {
                if visited_ids.len() > limit {
                    truncated = true;
                    break;
                }
                distances.insert(target_key.clone(), depth + 1);
                if let (Some(at), Some(sum)) =
                    (row.get(5).and_then(val_as_str), row.get(6).and_then(val_as_str))
                {
                    actions.push(crate::core::types::KnoxAction {
                        id: ActionId::from(target_key.as_str()),
                        action_type: at.to_string(),
                        summary: sum.to_string(),
                        actor: row
                            .get(7)
                            .and_then(val_as_str)
                            .unwrap_or("unknown")
                            .to_string(),
                        ..Default::default()
                    });
                }
                queue.push_back((target_key, depth + 1));
            }
        }
        if truncated {
            break;
        }
    }

    Ok(NeighborhoodResult {
        actions,
        edges,
        distances,
        truncated,
    })
}

fn query_action_summary(conn: &mut Connection, id: &str) -> KnoxResult<Option<String>> {
    let res = conn
        .query_with_params(
            "MATCH (a:Action {id: $id}) RETURN a.summary",
            params(&[("id", s_val(id))]),
        )
        .map_err(map_relate_err)?;
    Ok(res
        .rows
        .first()
        .and_then(|r| r.first())
        .and_then(val_as_str)
        .map(ToString::to_string))
}
