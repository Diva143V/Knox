use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Utc};
use serde_json::json;

use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::{ActionId, SessionId};
use crate::core::types::{KnoxAction, TraceResult};
use crate::storage::db::StorageStats;
use crate::storage::guards::{is_noise_action, validate_action_write, validate_bitemporal_close};
use crate::storage::store::{
    CodeDelta, CodeEdge, CodeFileNode, CodeSymbolNode, ContextResult, ContextScope, GuardrailCheck,
    GuardrailReport, HandoffDigest, ImportReceipt, KnoxStore, Provenance, TraceAnchor, TraceOpts,
    WriteBatch, WriteReceipt,
};

#[derive(Clone, Debug)]
pub struct StoredBridgeEdge {
    pub action_id: ActionId,
    pub target_key: String,
    pub edge_type: String,
    pub provenance: Provenance,
}

#[derive(Default)]
struct FakeState {
    actions: HashMap<String, KnoxAction>,
    closed_at: HashMap<String, DateTime<Utc>>,
    valid_from: HashMap<String, DateTime<Utc>>,
    superseded_by: HashMap<String, String>,
    code_files: HashMap<String, CodeFileNode>,
    code_symbols: HashMap<String, CodeSymbolNode>,
    code_edges: Vec<CodeEdge>,
    bridge_edges: Vec<StoredBridgeEdge>,
    action_files: HashMap<String, Vec<String>>,
    action_symbols: HashMap<String, Vec<String>>,
    closed_sessions: HashSet<String>,
    sessions: HashMap<SessionId, crate::core::types::Session>,
    author_by_action: HashMap<String, String>,
}

#[derive(Clone, Default)]
pub struct FakeStore {
    inner: Arc<Mutex<FakeState>>,
}

impl FakeStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn link_action_file(&self, action_id: &ActionId, file_path: impl Into<String>) {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.action_files
            .entry(action_id.0.clone())
            .or_default()
            .push(normalize_path(&file_path.into()));
    }

    pub fn link_action_symbol(&self, action_id: &ActionId, symbol: impl Into<String>) {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.action_symbols
            .entry(action_id.0.clone())
            .or_default()
            .push(symbol.into());
    }

    pub fn supersede(&self, old_id: &ActionId, new_id: &ActionId) -> KnoxResult<()> {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if !g.actions.contains_key(&old_id.0) {
            return Err(KnoxError::ActionNotFound(old_id.0.clone()));
        }
        let valid_from = g
            .valid_from
            .get(&old_id.0)
            .copied()
            .unwrap_or_else(Utc::now);
        let now = Utc::now();
        validate_bitemporal_close(valid_from, now)?;
        g.closed_at.insert(old_id.0.clone(), now);
        g.superseded_by.insert(old_id.0.clone(), new_id.0.clone());
        if let Some(a) = g.actions.get_mut(&old_id.0) {
            a.is_current = false;
            a.supersedes = Some(new_id.clone());
        }
        Ok(())
    }

    pub fn is_closed(&self, key: &str) -> bool {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.closed_at.contains_key(key)
    }

    pub fn bridge_edges(&self) -> Vec<StoredBridgeEdge> {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.bridge_edges.clone()
    }

    pub fn action_count(&self) -> usize {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.actions.len()
    }

    pub fn open_doubts(&self) -> Vec<KnoxAction> {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.actions
            .values()
            .filter(|a| a.action_type.eq_ignore_ascii_case("doubt") && a.is_current)
            .cloned()
            .collect()
    }

    pub fn snapshot_actions(&self) -> Vec<KnoxAction> {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.actions.values().cloned().collect()
    }

    pub fn author_of(&self, action_id: &ActionId) -> Option<String> {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.author_by_action.get(&action_id.0).cloned()
    }
}

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches("./").to_string()
}

fn estimate_tokens(text: &str) -> usize {
    (text.len() / 4).max(1)
}

impl KnoxStore for FakeStore {
    fn record_batch(&self, batch: WriteBatch) -> KnoxResult<WriteReceipt> {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let mut receipt = WriteReceipt::default();
        for mut action in batch.actions {
            if is_noise_action(&action) {
                receipt.skipped_noise += 1;
                continue;
            }
            if let Err(err) = validate_action_write(&action) {
                receipt.warnings.push(err.to_string());
                continue;
            }
            if action.session_id.is_none() {
                action.session_id = batch.session_id.clone();
            }
            let id = action.id.clone();
            g.valid_from.insert(id.0.clone(), action.timestamp);
            g.author_by_action.insert(id.0.clone(), batch.actor.clone());
            g.actions.insert(id.0.clone(), action);
            receipt.committed_ids.push(id);
        }
        Ok(receipt)
    }

    fn read_context(&self, scope: ContextScope, budget: usize) -> KnoxResult<ContextResult> {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let query_lower = scope.query.as_deref().unwrap_or("").to_ascii_lowercase();
        let norm_files: Vec<String> = scope.files.iter().map(|f| normalize_path(f)).collect();

        let offset = scope
            .cursor
            .as_deref()
            .and_then(|c| c.parse::<usize>().ok())
            .unwrap_or(0);
        let mut matched: Vec<KnoxAction> = g
            .actions
            .values()
            .filter(|a| !g.closed_at.contains_key(&a.id.0))
            .filter(|a| {
                scope
                    .project
                    .as_deref()
                    .is_none_or(|p| a.project_id.as_ref().map(|id| id.0.as_str()) == Some(p))
            })
            .filter(|a| {
                let mut ok =
                    query_lower.is_empty() && norm_files.is_empty() && scope.symbols.is_empty();
                if !query_lower.is_empty() && a.summary.to_ascii_lowercase().contains(&query_lower)
                {
                    ok = true;
                }
                if !norm_files.is_empty()
                    && let Some(files) = g.action_files.get(&a.id.0)
                    && files.iter().any(|f| norm_files.contains(f))
                {
                    ok = true;
                }
                if !scope.symbols.is_empty()
                    && let Some(syms) = g.action_symbols.get(&a.id.0)
                    && syms.iter().any(|s| scope.symbols.contains(s))
                {
                    ok = true;
                }
                ok
            })
            .cloned()
            .collect();
        matched.sort_by_key(|a| std::cmp::Reverse(a.timestamp));

        let mut lines = Vec::new();
        let mut used = 0usize;
        let mut truncated = false;
        let mut kept = Vec::new();
        let total = matched.len();
        for a in matched.into_iter().skip(offset) {
            let line = format!("[{}] {}: {}", a.id.0, a.action_type, a.summary);
            let cost = estimate_tokens(&line);
            if used + cost > budget && !kept.is_empty() {
                truncated = true;
                break;
            }
            used += cost;
            lines.push(line);
            kept.push(a);
        }
        let next_cursor = (offset + kept.len() < total).then(|| (offset + kept.len()).to_string());

        Ok(ContextResult {
            actions: kept,
            markdown: lines.join("\n"),
            budget_used: used,
            truncated,
            next_cursor,
        })
    }

    fn trace(&self, anchor: TraceAnchor, opts: TraceOpts) -> KnoxResult<TraceResult> {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let mut adj: HashMap<String, Vec<String>> = HashMap::new();
        for edge in &g.code_edges {
            adj.entry(edge.from_key.clone())
                .or_default()
                .push(edge.to_key.clone());
            adj.entry(edge.to_key.clone())
                .or_default()
                .push(edge.from_key.clone());
        }
        for b in &g.bridge_edges {
            adj.entry(b.action_id.0.clone())
                .or_default()
                .push(b.target_key.clone());
            adj.entry(b.target_key.clone())
                .or_default()
                .push(b.action_id.0.clone());
        }
        for a in g.actions.values() {
            if let Some(ref p) = a.parent_action_id {
                adj.entry(a.id.0.clone()).or_default().push(p.0.clone());
                adj.entry(p.0.clone()).or_default().push(a.id.0.clone());
            }
        }

        let start_key = match &anchor {
            TraceAnchor::Action(id) => id.0.clone(),
            TraceAnchor::Path { from, .. } => from.0.clone(),
            TraceAnchor::FilePath(fp) => normalize_path(fp),
            TraceAnchor::CodeSymbol { file_path, symbol } => {
                format!("{}::{}", normalize_path(file_path), symbol)
            }
        };

        let mut visited: HashSet<String> = HashSet::new();
        let mut queue: VecDeque<(String, usize)> = VecDeque::new();
        visited.insert(start_key.clone());
        queue.push_back((start_key.clone(), 0));
        let mut out = Vec::new();
        let mut budget_used = 0usize;
        let mut truncated = false;

        while let Some((node, d)) = queue.pop_front() {
            if out.len() >= opts.max_nodes {
                truncated = true;
                break;
            }
            let desc = if let Some(a) = g.actions.get(&node) {
                format!("[{}] {}: {}", a.id.0, a.action_type, a.summary)
            } else {
                format!("[{node}] code")
            };
            let cost = estimate_tokens(&desc);
            if budget_used + cost > opts.budget && !out.is_empty() {
                truncated = true;
                break;
            }
            budget_used += cost;
            out.push(desc);
            if d < opts.depth
                && let Some(neighbors) = adj.get(&node)
            {
                for n in neighbors {
                    if visited.insert(n.clone()) {
                        queue.push_back((n.clone(), d + 1));
                    }
                }
            }
        }

        let markdown = out.join("\n");
        let node_count = out.len();
        Ok(TraceResult {
            target_id: Some(serde_json::Value::String(start_key)),
            to_id: None,
            direction: opts.direction,
            depth: Some(serde_json::Value::from(opts.depth)),
            chain: None,
            lineage: None,
            impact: None,
            markdown,
            budget: opts.budget,
            budget_used,
            truncated,
            estimate_tokens: budget_used,
            frontier: Some(serde_json::Value::from(node_count)),
            reason: if node_count == 0 {
                Some("no connected nodes".to_string())
            } else {
                None
            },
        })
    }

    fn check_guardrails(&self, req: GuardrailCheck) -> KnoxResult<GuardrailReport> {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let mut violations = Vec::new();
        let warnings = Vec::new();
        let norm_files: Vec<String> = req.files.iter().map(|f| normalize_path(f)).collect();
        let intent_lower = req.intent.as_deref().unwrap_or("").to_ascii_lowercase();
        for a in g.actions.values() {
            if !a.is_current || !a.action_type.eq_ignore_ascii_case("guardrail") {
                continue;
            }
            if req
                .project
                .as_deref()
                .is_some_and(|p| a.project_id.as_ref().map(|id| id.0.as_str()) != Some(p))
            {
                continue;
            }
            let file_hit = g
                .action_files
                .get(&a.id.0)
                .map(|fs| fs.iter().any(|f| norm_files.contains(f)))
                .unwrap_or(false);
            let sym_hit = !req.symbols.is_empty()
                && g.action_symbols
                    .get(&a.id.0)
                    .map(|ss| ss.iter().any(|s| req.symbols.contains(s)))
                    .unwrap_or(false);
            let intent_hit =
                !intent_lower.is_empty() && a.summary.to_ascii_lowercase().contains(&intent_lower);
            if file_hit || sym_hit || intent_hit {
                violations.push(json!({
                    "id": a.id.0,
                    "summary": a.summary,
                    "strict": req.strict,
                }));
            }
        }
        Ok(GuardrailReport {
            passed: violations.is_empty(),
            violations,
            warnings,
        })
    }

    fn import_code_graph(&self, delta: CodeDelta) -> KnoxResult<ImportReceipt> {
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let now = Utc::now();
        let mut receipt = ImportReceipt::default();

        for mut file in delta.files {
            file.path = normalize_path(&file.path);
            g.valid_from.entry(file.path.clone()).or_insert(now);
            g.closed_at.remove(&file.path);
            g.code_files.insert(file.path.clone(), file);
            receipt.nodes_upserted += 1;
        }

        for mut sym in delta.symbols {
            sym.file_path = normalize_path(&sym.file_path);
            let key = format!("{}::{}", sym.file_path, sym.name);
            g.valid_from.entry(key.clone()).or_insert(now);
            g.closed_at.remove(&key);
            g.code_symbols.insert(key, sym);
            receipt.nodes_upserted += 1;
        }

        for edge in delta.edges {
            g.code_edges.push(edge);
            receipt.edges_upserted += 1;
        }

        let action_ids: Vec<String> = g.actions.keys().cloned().collect();
        let mut new_bridges: Vec<StoredBridgeEdge> = Vec::new();
        for action_id in action_ids {
            let files = g.action_files.get(&action_id).cloned().unwrap_or_default();
            for fp in files {
                let norm = normalize_path(&fp);
                if g.code_files.contains_key(&norm) {
                    new_bridges.push(StoredBridgeEdge {
                        action_id: ActionId::from(action_id.as_str()),
                        target_key: norm.clone(),
                        edge_type: "DECIDED_ON".to_string(),
                        provenance: Provenance::Extracted,
                    });
                    receipt.bridge_edges_extracted += 1;
                }
            }
            let syms = g
                .action_symbols
                .get(&action_id)
                .cloned()
                .unwrap_or_default();
            for sym_name in syms {
                let mut matched_exact = false;
                for (key, node) in &g.code_symbols {
                    if node.name == sym_name {
                        new_bridges.push(StoredBridgeEdge {
                            action_id: ActionId::from(action_id.as_str()),
                            target_key: key.clone(),
                            edge_type: "AFFECTS_SYMBOL".to_string(),
                            provenance: Provenance::Extracted,
                        });
                        receipt.bridge_edges_extracted += 1;
                        matched_exact = true;
                    }
                }
                if !matched_exact {
                    let sym_lower = sym_name.to_ascii_lowercase();
                    for (key, node) in &g.code_symbols {
                        if node.name.to_ascii_lowercase().contains(&sym_lower) {
                            new_bridges.push(StoredBridgeEdge {
                                action_id: ActionId::from(action_id.as_str()),
                                target_key: key.clone(),
                                edge_type: "AFFECTS_SYMBOL".to_string(),
                                provenance: Provenance::Inferred,
                            });
                            receipt.bridge_edges_inferred += 1;
                        }
                    }
                }
            }
        }
        g.bridge_edges.extend(new_bridges);

        for removed in delta.removed_keys {
            let key = normalize_path(&removed);
            if g.code_files.contains_key(&key) || g.code_symbols.contains_key(&key) {
                g.closed_at.insert(key, now);
                receipt.soft_invalidated += 1;
            }
        }

        Ok(receipt)
    }

    fn active_code_keys(&self) -> KnoxResult<HashSet<String>> {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let mut keys = HashSet::new();
        for k in g.code_files.keys() {
            if !g.closed_at.contains_key(k) {
                keys.insert(k.clone());
            }
        }
        for k in g.code_symbols.keys() {
            if !g.closed_at.contains_key(k) {
                keys.insert(k.clone());
            }
        }
        Ok(keys)
    }

    fn start_session(
        &self,
        id: &SessionId,
        actor: &str,
        project: Option<&crate::core::ids::ProjectId>,
    ) -> KnoxResult<()> {
        let mut state = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        state.sessions.insert(
            id.clone(),
            crate::core::types::Session {
                id: id.clone(),
                actor: actor.into(),
                project_id: project.cloned(),
                project: project.map(ToString::to_string),
                started_at: Utc::now(),
                ended_at: None,
                is_open: true,
            },
        );
        Ok(())
    }

    fn list_sessions(&self, limit: usize) -> KnoxResult<Vec<crate::core::types::Session>> {
        let state = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let mut sessions: Vec<_> = state.sessions.values().cloned().collect();
        sessions.sort_by_key(|s| std::cmp::Reverse(s.started_at));
        if limit > 0 {
            sessions.truncate(limit);
        }
        Ok(sessions)
    }

    fn session_digest(&self, id: &SessionId, budget: usize) -> KnoxResult<HandoffDigest> {
        let state = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let mut actions: Vec<_> = state
            .actions
            .values()
            .filter(|a| a.session_id.as_ref() == Some(id))
            .cloned()
            .collect();
        actions.sort_by_key(|a| std::cmp::Reverse(a.timestamp));
        Ok(crate::storage::store::format_session_digest(
            id, budget, actions,
        ))
    }

    fn close_session(&self, session_id: &SessionId, budget: usize) -> KnoxResult<HandoffDigest> {
        let digest = self.session_digest(session_id, budget)?;
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(session) = g.sessions.get_mut(session_id) {
            session.is_open = false;
            session.ended_at.get_or_insert_with(Utc::now);
        }
        g.closed_sessions.insert(session_id.0.clone());
        Ok(digest)
    }

    fn expand_neighborhood(
        &self,
        seeds: &[ActionId],
        max_hops: usize,
        max_nodes: usize,
        direction: &str,
        include_all_edges: bool,
    ) -> KnoxResult<crate::storage::store::NeighborhoodResult> {
        use crate::storage::store::{HopEdge, NeighborhoodResult, classify_edge_category};

        if seeds.is_empty() || max_nodes == 0 {
            return Ok(NeighborhoodResult::default());
        }

        let dir_lc = direction.to_ascii_lowercase();
        let allow_out = matches!(
            dir_lc.as_str(),
            "out" | "outgoing" | "descendants" | "impact" | "down" | "both"
        );
        let allow_in = matches!(
            dir_lc.as_str(),
            "in" | "incoming" | "ancestors" | "up" | "both"
        );
        let allow_out = if !allow_out && !allow_in {
            true
        } else {
            allow_out
        };
        let allow_in = if !allow_out && !allow_in {
            true
        } else {
            allow_in
        };

        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let mut adj: HashMap<String, Vec<(String, String, String, String, Option<String>)>> =
            HashMap::new();

        for a in g.actions.values() {
            if let Some(ref p) = a.parent_action_id {
                if allow_out {
                    adj.entry(a.id.0.clone()).or_default().push((
                        p.0.clone(),
                        a.id.0.clone(),
                        p.0.clone(),
                        "caused_by".to_string(),
                        None,
                    ));
                }
                if allow_in {
                    adj.entry(p.0.clone()).or_default().push((
                        a.id.0.clone(),
                        a.id.0.clone(),
                        p.0.clone(),
                        "caused_by".to_string(),
                        None,
                    ));
                }
            }
            for rel in &a.relations {
                let etype = format!("{:?}", rel.relation_type).to_ascii_lowercase();
                let cat = classify_edge_category(&etype);
                if !include_all_edges && cat != "causal" {
                    continue;
                }
                if allow_out {
                    adj.entry(a.id.0.clone()).or_default().push((
                        rel.target_id.0.clone(),
                        a.id.0.clone(),
                        rel.target_id.0.clone(),
                        etype.clone(),
                        None,
                    ));
                }
                if allow_in {
                    adj.entry(rel.target_id.0.clone()).or_default().push((
                        a.id.0.clone(),
                        a.id.0.clone(),
                        rel.target_id.0.clone(),
                        etype,
                        None,
                    ));
                }
            }
        }

        let mut visited: HashSet<String> = HashSet::new();
        let mut distances: HashMap<String, usize> = HashMap::new();
        let mut seen_edges: HashSet<(String, String, String)> = HashSet::new();
        let mut edges = Vec::new();
        let mut actions = Vec::new();
        let mut queue: VecDeque<(String, usize)> = VecDeque::new();
        let mut truncated = false;

        for seed in seeds {
            if visited.insert(seed.0.clone()) {
                distances.insert(seed.0.clone(), 0);
                if let Some(a) = g.actions.get(&seed.0) {
                    actions.push(a.clone());
                }
                queue.push_back((seed.0.clone(), 0));
            }
        }

        while let Some((curr, depth)) = queue.pop_front() {
            if depth >= max_hops {
                continue;
            }
            if let Some(neighbors) = adj.get(&curr) {
                for (next_id, from_id, to_id, etype, prov) in neighbors {
                    let ekey = (from_id.clone(), to_id.clone(), etype.clone());
                    if seen_edges.insert(ekey) {
                        edges.push(HopEdge {
                            from_id: from_id.clone(),
                            to_id: to_id.clone(),
                            category: classify_edge_category(etype).to_string(),
                            edge_type: etype.clone(),
                            provenance: prov.clone(),
                        });
                    }
                    if visited.insert(next_id.clone()) {
                        if actions.len() >= max_nodes {
                            truncated = true;
                            break;
                        }
                        distances.insert(next_id.clone(), depth + 1);
                        if let Some(a) = g.actions.get(next_id) {
                            actions.push(a.clone());
                        }
                        queue.push_back((next_id.clone(), depth + 1));
                    }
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

    fn health(&self) -> KnoxResult<StorageStats> {
        let g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        Ok(StorageStats {
            db_size_bytes: 0,
            wal_size_bytes: 0,
            page_count: g.actions.len() as i64,
            page_size: 4096,
            total_actions: g.actions.len(),
            total_sessions: g.closed_sessions.len(),
            total_relations: g.bridge_edges.len(),
            total_edges: g.code_edges.len() + g.bridge_edges.len(),
            schema_version: 12,
        })
    }

    fn supersede(&self, old_id: &ActionId, new_id: &ActionId) -> KnoxResult<()> {
        FakeStore::supersede(self, old_id, new_id)
    }
}
