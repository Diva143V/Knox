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
         MATCH p = shortestPath((a)-[*1..{max_depth}]->(b)) \
         RETURN [n IN nodes(p) | [n.id, n.action_type, n.summary]]"
    );
    let reverse_q = format!(
        "MATCH (a:Action {{id: $from_id}}), (b:Action {{id: $to_id}}) \
         MATCH p = shortestPath((b)-[*1..{max_depth}]->(a)) \
         RETURN [n IN nodes(p) | [n.id, n.action_type, n.summary]]"
    );
    let p = params(&[("from_id", s_val(&from.0)), ("to_id", s_val(&to.0))]);

    let mut nodes = run_shortest_path_query(conn, &forward_q, &p, "Forward");
    if nodes.is_empty() {
        nodes = run_shortest_path_query(conn, &reverse_q, &p, "Reverse");
        nodes.reverse();
    }
    if nodes.is_empty() {
        return Ok(empty_path_result(from, to, opts, "no_path_found"));
    }

    Ok(format_shortest_path_result(from, to, opts, &nodes))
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
) -> Vec<(String, String, String)> {
    match conn.query_with_params(query, query_params.clone()) {
        Ok(res) => extract_path_nodes(Some(res)),
        Err(err) => {
            tracing::warn!(error = %err, query = %query, "{label} shortestPath query failed");
            Vec::new()
        }
    }
}

fn format_shortest_path_result(
    from: &ActionId,
    to: &ActionId,
    opts: &TraceOpts,
    nodes: &[(String, String, String)],
) -> TraceResult {
    let hops = nodes.len().saturating_sub(1);
    let chain_val: Vec<Value> = nodes
        .iter()
        .map(|(id, atype, summary)| json!({"id": id, "action_type": atype, "summary": summary}))
        .collect();
    let mut lines = Vec::new();
    let mut used = 0usize;
    let mut truncated = false;
    for (idx, (id, atype, summary)) in nodes.iter().enumerate() {
        let prefix = if idx == 0 { "" } else { "-> " };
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
        "in" | "incoming" | "ancestors" | "up" => format!("<-[*1..{max_depth}]-"),
        "out" | "outgoing" | "descendants" | "impact" | "down" => format!("-[*1..{max_depth}]->"),
        _ => format!("-[*1..{max_depth}]-"),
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

fn extract_path_nodes(res: Option<relate::QueryResult>) -> Vec<(String, String, String)> {
    let Some(res) = res else {
        return Vec::new();
    };
    let Some(row) = res.rows.first() else {
        return Vec::new();
    };
    let Some(RelateValue::List(items)) = row.first() else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(items.len());
    for item in items.iter() {
        if let RelateValue::List(triple) = item
            && let (Some(id), Some(atype), Some(summary)) = (
                triple.first().and_then(val_as_str),
                triple.get(1).and_then(val_as_str),
                triple.get(2).and_then(val_as_str),
            )
        {
            out.push((id.to_string(), atype.to_string(), summary.to_string()));
        }
    }
    out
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
