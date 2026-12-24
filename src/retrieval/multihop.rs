//! Agentic multi-hop graph reasoning controller for `knox_ask`.
//!
//! Runs an agent-driven tool-calling loop over the full unified Knox graph
//! (decision causal, associative, contradiction, bridge, and code edges).
//! Stopping is agent-driven (`Finish`) with adaptive safety guardrails:
//! - Novelty plateau (`converged`) after 2 consecutive zero-gain hops
//! - Duplicate `(tool, args)` cycle guard
//! - Context token budget (`context_budget`)
//! - User cancellation (`cancelled`) via `AtomicBool`
//! - High safety circuit-breaker (`safety_cap` / `timeout`)

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use crate::core::budget::estimate_tokens;
use crate::core::ids::ActionId;
use crate::core::types::{KnoxAction, QueryFilter};
use crate::models::mock::MockModelBackend;
use crate::models::router::ModelRouter;
use crate::models::traits::{AnsweringModel, PlannedStep, ReasoningAction, ReasoningStepDto};
use crate::storage::store::{HopEdge, KnoxStore, TraceAnchor, TraceOpts, classify_edge_category};

pub const DEFAULT_SAFETY_MAX_HOPS: usize = 25;
pub const DEFAULT_WALL_CLOCK_TIMEOUT_SECS: u64 = 60;
pub const DEFAULT_MAX_EVIDENCE_TOKENS: usize = 6000;
pub const DEFAULT_MAX_NODES_PER_EXPAND: usize = 60;

/// Options governing multi-hop reasoning execution.
#[derive(Debug, Clone)]
pub struct MultiHopOptions {
    pub max_hops: Option<usize>,
    pub safety_max_hops: usize,
    pub timeout: Duration,
    pub max_evidence_tokens: usize,
    pub include_all_edges: bool,
    pub reasoning_mode: String,
}

impl Default for MultiHopOptions {
    fn default() -> Self {
        Self {
            max_hops: None,
            safety_max_hops: DEFAULT_SAFETY_MAX_HOPS,
            timeout: Duration::from_secs(DEFAULT_WALL_CLOCK_TIMEOUT_SECS),
            max_evidence_tokens: DEFAULT_MAX_EVIDENCE_TOKENS,
            include_all_edges: true,
            reasoning_mode: "auto".to_string(),
        }
    }
}

/// Result produced by the multi-hop reasoning controller before answer synthesis.
#[derive(Debug, Clone, Default)]
pub struct MultiHopResult {
    pub actions: Vec<KnoxAction>,
    pub edges: Vec<HopEdge>,
    pub distances: HashMap<String, usize>,
    pub trace: Vec<ReasoningStepDto>,
    pub hops_executed: usize,
    pub strategy: String,
    pub stopped_reason: String,
}

/// Callback invoked immediately after each reasoning hop completes.
pub type OnHopCallback<'a> = &'a (dyn Fn(&ReasoningStepDto) + Send + Sync);

/// Bundled immutable context for a single multi-hop reasoning run.
pub struct MultiHopRequest<'a> {
    pub store: &'a dyn KnoxStore,
    pub router: &'a ModelRouter,
    pub question: &'a str,
    pub project_id: Option<&'a str>,
    pub seeds: Vec<KnoxAction>,
    pub opts: &'a MultiHopOptions,
    pub on_hop: Option<OnHopCallback<'a>>,
    pub cancel_flag: Option<&'a AtomicBool>,
}

struct ToolOutcome {
    tool: &'static str,
    summary: String,
    nodes_added: Vec<String>,
    edges_added: Vec<HopEdge>,
    finish: bool,
}

struct ReasoningState {
    action_map: HashMap<String, KnoxAction>,
    distances: HashMap<String, usize>,
    edges: Vec<HopEdge>,
    seen_edges: HashSet<(String, String, String)>,
    trace: Vec<ReasoningStepDto>,
    seen_calls: HashSet<String>,
    evidence_tokens: usize,
}

impl ReasoningState {
    fn new(seeds: Vec<KnoxAction>) -> (Self, Vec<String>) {
        let mut state = Self {
            action_map: HashMap::new(),
            distances: HashMap::new(),
            edges: Vec::new(),
            seen_edges: HashSet::new(),
            trace: Vec::new(),
            seen_calls: HashSet::new(),
            evidence_tokens: 0,
        };
        let mut seed_ids = Vec::new();
        for action in seeds {
            let id = action.id.0.clone();
            if state.insert_action(action, 0) {
                seed_ids.push(id);
            }
        }
        (state, seed_ids)
    }

    fn insert_action(&mut self, action: KnoxAction, dist: usize) -> bool {
        let id = action.id.0.clone();
        self.distances
            .entry(id.clone())
            .and_modify(|d| *d = (*d).min(dist))
            .or_insert(dist);
        if self.action_map.contains_key(&id) {
            return false;
        }
        self.evidence_tokens += estimate_tokens(&action.summary) + 12;
        self.action_map.insert(id, action);
        true
    }

    fn insert_edge(&mut self, edge: HopEdge) -> Option<HopEdge> {
        let key = (
            edge.from_id.clone(),
            edge.to_id.clone(),
            edge.edge_type.clone(),
        );
        if !self.seen_edges.insert(key) {
            return None;
        }
        self.edges.push(edge.clone());
        Some(edge)
    }

    fn emit_step(&mut self, on_hop: Option<OnHopCallback<'_>>, step: ReasoningStepDto) {
        if let Some(cb) = on_hop {
            cb(&step);
        }
        self.trace.push(step);
    }

    fn into_result(self, strategy: &str, stopped_reason: String) -> MultiHopResult {
        let hops_executed = self.trace.iter().filter(|s| s.hop > 0).count();
        MultiHopResult {
            actions: self.action_map.into_values().collect(),
            edges: self.edges,
            distances: self.distances,
            trace: self.trace,
            hops_executed,
            strategy: strategy.to_string(),
            stopped_reason,
        }
    }
}

fn resolve_strategy(mode: &str, router: &ModelRouter) -> &'static str {
    match mode.trim().to_ascii_lowercase().as_str() {
        "single_pass" | "off" => "single_pass",
        "deterministic" => "deterministic",
        "agentic" => "agentic",
        _ if router.is_enabled() => "agentic",
        _ => "deterministic",
    }
}

/// Executes agentic multi-hop reasoning over `req.store`, emitting each hop to `req.on_hop`.
pub fn run_multihop_reasoning(mut req: MultiHopRequest<'_>) -> MultiHopResult {
    let strategy = resolve_strategy(&req.opts.reasoning_mode, req.router);
    let (mut state, seed_ids) = ReasoningState::new(std::mem::take(&mut req.seeds));
    state.emit_step(req.on_hop, seed_step(seed_ids));

    if strategy == "single_pass" || req.opts.max_hops == Some(0) {
        return state.into_result("single_pass", "single_pass".to_string());
    }
    if state.action_map.is_empty() {
        return state.into_result(strategy, "no_seeds".to_string());
    }

    let start = Instant::now();
    let hop_limit = req.opts.max_hops.unwrap_or(req.opts.safety_max_hops).max(1);
    let mut zero_novelty = 0usize;
    let mut stopped_reason = "safety_cap".to_string();

    for hop in 1..=hop_limit {
        if let Some(reason) = stop_guard(&req, &state, start) {
            stopped_reason = reason.to_string();
            break;
        }
        let hop_start = Instant::now();
        let planned = plan_next_step(&req, &state, strategy, hop);
        if is_duplicate_call(&mut state, &planned.tool) {
            state.emit_step(req.on_hop, duplicate_step(hop, hop_start));
            stopped_reason = "converged".to_string();
            break;
        }
        let outcome = execute_tool_action(&req, &mut state, &planned.tool);
        let no_gain = outcome.nodes_added.is_empty() && outcome.edges_added.is_empty();
        let finish = outcome.finish;
        state.emit_step(req.on_hop, to_step_dto(hop, planned.thought, outcome, hop_start));

        if finish {
            stopped_reason = "agent_finished".to_string();
            break;
        }
        zero_novelty = if no_gain { zero_novelty + 1 } else { 0 };
        if zero_novelty >= 2 {
            stopped_reason = "converged".to_string();
            break;
        }
    }

    state.into_result(strategy, stopped_reason)
}

fn stop_guard(req: &MultiHopRequest<'_>, state: &ReasoningState, start: Instant) -> Option<&'static str> {
    if req.cancel_flag.is_some_and(|f| f.load(Ordering::Relaxed)) {
        Some("cancelled")
    } else if start.elapsed() >= req.opts.timeout {
        Some("timeout")
    } else if state.evidence_tokens >= req.opts.max_evidence_tokens {
        Some("context_budget")
    } else {
        None
    }
}

fn plan_next_step(req: &MultiHopRequest<'_>, state: &ReasoningState, strategy: &str, hop: usize) -> PlannedStep {
    let evidence: Vec<KnoxAction> = state.action_map.values().cloned().collect();
    let res = if strategy == "deterministic" {
        MockModelBackend::new().plan_hop(req.question, &evidence, &state.edges, &state.trace, hop)
    } else {
        req.router.plan_hop(req.question, &evidence, &state.edges, &state.trace, hop)
    };
    res.unwrap_or_else(|err| PlannedStep {
        thought: format!("Planner error ({err}); synthesizing."),
        tool: ReasoningAction::Finish {
            rationale: "Fallback finish on planner error.".to_string(),
        },
    })
}

fn is_duplicate_call(state: &mut ReasoningState, tool: &ReasoningAction) -> bool {
    if matches!(tool, ReasoningAction::Finish { .. }) {
        return false;
    }
    let key = serde_json::to_string(tool).unwrap_or_default();
    !state.seen_calls.insert(key)
}

fn seed_step(seed_ids: Vec<String>) -> ReasoningStepDto {
    let summary = if seed_ids.is_empty() {
        "No initial seed actions matched.".to_string()
    } else {
        format!("Seeded {} node(s) from lexical/vector search.", seed_ids.len())
    };
    ReasoningStepDto {
        hop: 0,
        thought: format!("Retrieved {} initial seed action(s) matching the query.", seed_ids.len()),
        tool: "seed_retrieval".to_string(),
        summary,
        nodes_added: seed_ids,
        edges_added: Vec::new(),
        latency_ms: 0,
    }
}

fn duplicate_step(hop: usize, started: Instant) -> ReasoningStepDto {
    ReasoningStepDto {
        hop,
        thought: "Duplicate reasoning action detected; stopping to avoid loop.".to_string(),
        tool: "finish".to_string(),
        summary: "Converged (duplicate tool call avoided).".to_string(),
        nodes_added: Vec::new(),
        edges_added: Vec::new(),
        latency_ms: started.elapsed().as_millis() as u64,
    }
}

fn to_step_dto(hop: usize, thought: String, out: ToolOutcome, started: Instant) -> ReasoningStepDto {
    ReasoningStepDto {
        hop,
        thought,
        tool: out.tool.to_string(),
        summary: out.summary,
        nodes_added: out.nodes_added,
        edges_added: out.edges_added,
        latency_ms: started.elapsed().as_millis() as u64,
    }
}

fn execute_tool_action(req: &MultiHopRequest<'_>, state: &mut ReasoningState, tool: &ReasoningAction) -> ToolOutcome {
    match tool {
        ReasoningAction::Finish { rationale } => ToolOutcome {
            tool: "finish",
            summary: if rationale.trim().is_empty() {
                "Finished gathering evidence.".to_string()
            } else {
                rationale.clone()
            },
            nodes_added: Vec::new(),
            edges_added: Vec::new(),
            finish: true,
        },
        ReasoningAction::ExpandNeighbors { action_ids, direction, depth } => {
            exec_expand_neighbors(req, state, action_ids, direction, *depth)
        }
        ReasoningAction::TracePath { from_id, to_id } => exec_trace_path(req, state, from_id, to_id),
        ReasoningAction::SearchActions { query, file_path } => {
            exec_search_actions(req, state, query, file_path.as_deref())
        }
        ReasoningAction::GetAction { action_id } => exec_get_action(req, state, action_id),
        ReasoningAction::CodeImpact { target_key, kind } => {
            exec_code_impact(req, state, target_key, kind)
        }
    }
}

fn exec_expand_neighbors(
    req: &MultiHopRequest<'_>,
    state: &mut ReasoningState,
    action_ids: &[String],
    direction: &str,
    depth: usize,
) -> ToolOutcome {
    let seeds: Vec<ActionId> = action_ids.iter().map(|s| ActionId::from(s.as_str())).collect();
    let depth = depth.clamp(1, 8);
    let mut nodes_added = Vec::new();
    let mut edges_added = Vec::new();
    match req.store.expand_neighborhood(&seeds, depth, DEFAULT_MAX_NODES_PER_EXPAND, direction, req.opts.include_all_edges) {
        Ok(nb) => {
            let base = seeds.iter().filter_map(|s| state.distances.get(&s.0).copied()).min().unwrap_or(0);
            for action in nb.actions {
                let id = action.id.0.clone();
                let dist = base + nb.distances.get(&id).copied().unwrap_or(1);
                if state.insert_action(action, dist) {
                    nodes_added.push(id);
                }
            }
            for edge in nb.edges {
                if let Some(added) = state.insert_edge(edge) {
                    edges_added.push(added);
                }
            }
            ToolOutcome {
                tool: "expand_neighbors",
                summary: format!("Expanded {} seed(s) (depth {depth}, {direction}): +{} node(s), +{} edge(s).", seeds.len(), nodes_added.len(), edges_added.len()),
                nodes_added,
                edges_added,
                finish: false,
            }
        }
        Err(err) => ToolOutcome { tool: "expand_neighbors", summary: format!("Expansion failed: {err}"), nodes_added, edges_added, finish: false },
    }
}

fn exec_trace_path(req: &MultiHopRequest<'_>, state: &mut ReasoningState, from_id: &str, to_id: &str) -> ToolOutcome {
    let anchor = TraceAnchor::Path { from: ActionId::from(from_id), to: ActionId::from(to_id) };
    let opts = TraceOpts { project: req.project_id.map(ToString::to_string), depth: 12, max_nodes: DEFAULT_MAX_NODES_PER_EXPAND, ..Default::default() };
    let mut nodes_added = Vec::new();
    let mut edges_added = Vec::new();
    match req.store.trace(anchor, opts) {
        Ok(tr) => {
            let items = tr.chain.and_then(|v| v.as_array().cloned()).unwrap_or_default();
            for (idx, item) in items.iter().enumerate() {
                let Some(id) = item.get("id").and_then(|v| v.as_str()) else { continue };
                if !state.action_map.contains_key(id) && let Ok(Some(act)) = req.store.get_action(&ActionId::from(id)) && state.insert_action(act, idx + 1) {
                    nodes_added.push(id.to_string());
                }
                if let Some(next_id) = items.get(idx + 1).and_then(|n| n.get("id")).and_then(|v| v.as_str()) {
                    let etype = item.get("edge_type").and_then(|v| v.as_str()).unwrap_or("caused_by");
                    let prov = item.get("provenance").and_then(|v| v.as_str()).map(ToString::to_string);
                    let edge = HopEdge { from_id: id.to_string(), to_id: next_id.to_string(), category: classify_edge_category(etype).to_string(), edge_type: etype.to_string(), provenance: prov };
                    if let Some(added) = state.insert_edge(edge) {
                        edges_added.push(added);
                    }
                }
            }
            let summary = if items.is_empty() {
                format!("No causal path found between {from_id} and {to_id}.")
            } else {
                format!("Found path ({} hop(s)) between {from_id} and {to_id}.", items.len().saturating_sub(1))
            };
            ToolOutcome { tool: "trace_path", summary, nodes_added, edges_added, finish: false }
        }
        Err(err) => ToolOutcome { tool: "trace_path", summary: format!("Path trace failed: {err}"), nodes_added, edges_added, finish: false },
    }
}

fn exec_search_actions(req: &MultiHopRequest<'_>, state: &mut ReasoningState, query: &str, file_path: Option<&str>) -> ToolOutcome {
    let filter = QueryFilter { project: req.project_id.map(ToString::to_string), query: Some(query.to_string()), file_path: file_path.map(ToString::to_string), limit: 15, ..Default::default() };
    let mut nodes_added = Vec::new();
    match req.store.query_actions(&filter) {
        Ok(found) => {
            for act in found {
                let id = act.id.0.clone();
                if state.insert_action(act, 1) {
                    nodes_added.push(id);
                }
            }
            ToolOutcome { tool: "search_actions", summary: format!("Searched '{query}': +{} new node(s).", nodes_added.len()), nodes_added, edges_added: Vec::new(), finish: false }
        }
        Err(err) => ToolOutcome { tool: "search_actions", summary: format!("Search failed: {err}"), nodes_added, edges_added: Vec::new(), finish: false },
    }
}

fn exec_get_action(req: &MultiHopRequest<'_>, state: &mut ReasoningState, action_id: &str) -> ToolOutcome {
    let mut nodes_added = Vec::new();
    let summary = match req.store.get_action(&ActionId::from(action_id)) {
        Ok(Some(act)) => {
            let id = act.id.0.clone();
            if state.insert_action(act, 1) {
                nodes_added.push(id);
            }
            format!("Loaded action {action_id}.")
        }
        _ => format!("Action {action_id} not found."),
    };
    ToolOutcome { tool: "get_action", summary, nodes_added, edges_added: Vec::new(), finish: false }
}

fn exec_code_impact(req: &MultiHopRequest<'_>, state: &mut ReasoningState, target_key: &str, kind: &str) -> ToolOutcome {
    let anchor = if kind.eq_ignore_ascii_case("symbol") && let Some((fp, sym)) = target_key.split_once("::") {
        TraceAnchor::CodeSymbol { file_path: fp.to_string(), symbol: sym.to_string() }
    } else {
        TraceAnchor::FilePath(target_key.to_string())
    };
    let opts = TraceOpts { project: req.project_id.map(ToString::to_string), depth: 4, max_nodes: 30, ..Default::default() };
    let mut nodes_added = Vec::new();
    match req.store.trace(anchor, opts) {
        Ok(tr) => {
            for item in tr.chain.and_then(|v| v.as_array().cloned()).unwrap_or_default() {
                let id_opt = item.get("id").and_then(|v| v.as_str()).or_else(|| item.as_str().and_then(|s| s.strip_prefix('[').and_then(|r| r.split(']').next())));
                if let Some(id) = id_opt && !state.action_map.contains_key(id) && let Ok(Some(act)) = req.store.get_action(&ActionId::from(id)) && state.insert_action(act, 1) {
                    nodes_added.push(id.to_string());
                }
            }
            ToolOutcome { tool: "code_impact", summary: format!("Inspected code impact for {target_key}: +{} node(s).", nodes_added.len()), nodes_added, edges_added: Vec::new(), finish: false }
        }
        Err(err) => ToolOutcome { tool: "code_impact", summary: format!("Code impact failed: {err}"), nodes_added, edges_added: Vec::new(), finish: false },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::config::KnoxConfig;
    use crate::core::types::{ActionRelation, RelationType};
    use crate::storage::fake_store::FakeStore;
    use crate::storage::store::WriteBatch;

    fn make_action(id: &str, kind: &str, summary: &str, parent: Option<&str>) -> KnoxAction {
        KnoxAction {
            id: ActionId::from(id),
            actor: "agent".to_string(),
            action_type: kind.to_string(),
            summary: summary.to_string(),
            parent_action_id: parent.map(ActionId::from),
            is_current: true,
            ..Default::default()
        }
    }

    #[test]
    fn multihop_expands_whole_graph_and_emits_hops() {
        let store = FakeStore::new();
        let a = make_action("act_plan", "plan", "Plan WAL architecture", None);
        let b = make_action("act_dec", "decide", "Enable SQLite WAL mode", Some("act_plan"));
        let mut c = make_action("act_note", "note", "Related concurrency note", None);
        c.relations.push(ActionRelation {
            target_id: ActionId::from("act_dec"),
            relation_type: RelationType::RelatesTo,
        });
        let d = make_action("act_test", "write", "Add WAL integration test", Some("act_dec"));

        store.record_batch(WriteBatch { actor: "agent".to_string(), actions: vec![a, b, c, d.clone()], ..Default::default() }).unwrap();
        let mut cfg = KnoxConfig::from_env();
        cfg.model_profile = "mock".to_string();
        let router = ModelRouter::from_config(&cfg);
        let seen_hops = std::sync::Mutex::new(Vec::new());
        let cb = |step: &ReasoningStepDto| { seen_hops.lock().unwrap().push(step.hop); };
        let opts = MultiHopOptions::default();

        let res = run_multihop_reasoning(MultiHopRequest {
            store: &store,
            router: &router,
            question: "What plan led to the WAL test?",
            project_id: None,
            seeds: vec![d],
            opts: &opts,
            on_hop: Some(&cb),
            cancel_flag: None,
        });

        assert!(res.actions.len() >= 3);
        assert!(res.hops_executed >= 1);
        assert!(res.edges.iter().any(|e| e.category == "causal"));
        assert!(!seen_hops.lock().unwrap().is_empty());
        assert_eq!(res.stopped_reason, "agent_finished");
    }

    #[test]
    fn multihop_respects_cancel_flag() {
        let store = FakeStore::new();
        let a = make_action("act_1", "plan", "Plan A", None);
        store.record_batch(WriteBatch { actor: "agent".to_string(), actions: vec![a.clone()], ..Default::default() }).unwrap();
        let mut cfg = KnoxConfig::from_env();
        cfg.model_profile = "mock".to_string();
        let router = ModelRouter::from_config(&cfg);
        let cancel = AtomicBool::new(true);
        let opts = MultiHopOptions::default();

        let res = run_multihop_reasoning(MultiHopRequest {
            store: &store,
            router: &router,
            question: "Test cancel",
            project_id: None,
            seeds: vec![a],
            opts: &opts,
            on_hop: None,
            cancel_flag: Some(&cancel),
        });
        assert_eq!(res.stopped_reason, "cancelled");
        assert_eq!(res.hops_executed, 0);
    }
}
