use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::commands::trace::TraceResult;
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::{ActionId, SessionId};
use crate::core::types::KnoxAction;
use crate::storage::db::StorageStats;
use crate::storage::guards::{
    DEFAULT_LOGICAL_GRAPH_SIZE_LIMIT_BYTES, MAX_WAL_CHUNK_BYTES, is_noise_action,
    validate_action_write, validate_bitemporal_close,
};
use crate::storage::store::{
    CodeDelta, CodeEdge, CodeFileNode, CodeSymbolNode, ContextResult, ContextScope, GuardrailCheck,
    GuardrailReport, HandoffDigest, ImportReceipt, KnoxStore, Provenance, TraceAnchor, TraceOpts,
    WriteBatch, WriteReceipt,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum OpenMode {
    ReadWrite,
    Follow,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RelateConfig {
    pub store_dir: PathBuf,
    pub mode: OpenMode,
    pub logical_graph_size_limit_bytes: u64,
    pub max_wal_chunk_bytes: usize,
    pub principal: Option<String>,
    pub overlay_dir: Option<PathBuf>,
}

impl RelateConfig {
    pub fn new(store_dir: impl Into<PathBuf>, mode: OpenMode) -> Self {
        Self {
            store_dir: store_dir.into(),
            mode,
            logical_graph_size_limit_bytes: DEFAULT_LOGICAL_GRAPH_SIZE_LIMIT_BYTES,
            max_wal_chunk_bytes: MAX_WAL_CHUNK_BYTES,
            principal: None,
            overlay_dir: None,
        }
    }

    pub fn with_principal(mut self, principal: impl Into<String>) -> Self {
        self.principal = Some(principal.into());
        self
    }

    pub fn with_overlay(mut self, overlay_dir: impl Into<PathBuf>) -> Self {
        self.overlay_dir = Some(overlay_dir.into());
        self
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
enum WalRecord {
    UpsertAction {
        action: Box<KnoxAction>,
        author: String,
        valid_from: DateTime<Utc>,
        files: Vec<String>,
        symbols: Vec<String>,
    },
    Supersede {
        old_id: String,
        new_id: String,
        closed_at: DateTime<Utc>,
    },
    UpsertCodeFile {
        node: CodeFileNode,
        valid_from: DateTime<Utc>,
    },
    UpsertCodeSymbol {
        key: String,
        node: CodeSymbolNode,
        valid_from: DateTime<Utc>,
    },
    AddCodeEdge {
        edge: CodeEdge,
    },
    AddBridgeEdge {
        action_id: String,
        target_key: String,
        edge_type: String,
        provenance: Provenance,
    },
    SoftInvalidate {
        key: String,
        closed_at: DateTime<Utc>,
    },
    CloseSession {
        session_id: String,
        closed_at: DateTime<Utc>,
    },
    AddCausalEdge {
        from_id: String,
        to_id: String,
        edge_type: String,
    },
    UpsertGuardrail {
        id: String,
        action_id: String,
        pattern_kind: String,
        pattern: String,
        severity: String,
        active: bool,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MigratedGuardrail {
    pub id: String,
    pub action_id: String,
    pub pattern_kind: String,
    pub pattern: String,
    pub severity: String,
    pub active: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct GraphState {
    actions: HashMap<String, KnoxAction>,
    authors: HashMap<String, String>,
    valid_from: HashMap<String, DateTime<Utc>>,
    closed_at: HashMap<String, DateTime<Utc>>,
    superseded_by: HashMap<String, String>,
    action_files: HashMap<String, Vec<String>>,
    action_symbols: HashMap<String, Vec<String>>,
    code_files: HashMap<String, CodeFileNode>,
    code_symbols: HashMap<String, CodeSymbolNode>,
    code_edges: Vec<CodeEdge>,
    bridge_edges: Vec<(String, String, String, Provenance)>,
    causal_edges: Vec<(String, String, String)>,
    guardrail_rules: HashMap<String, MigratedGuardrail>,
    closed_sessions: HashSet<String>,
    wal_offset: u64,
    #[serde(skip)]
    snapshot_mtime: Option<std::time::SystemTime>,
}

impl GraphState {
    fn apply(&mut self, record: WalRecord) {
        match record {
            WalRecord::UpsertAction {
                action,
                author,
                valid_from,
                files,
                symbols,
            } => {
                let id = action.id.0.clone();
                self.valid_from.entry(id.clone()).or_insert(valid_from);
                self.authors.insert(id.clone(), author);
                if !files.is_empty() {
                    self.action_files.insert(id.clone(), files);
                }
                if !symbols.is_empty() {
                    self.action_symbols.insert(id.clone(), symbols);
                }
                self.actions.insert(id, *action);
            }
            WalRecord::Supersede {
                old_id,
                new_id,
                closed_at,
            } => {
                self.closed_at.insert(old_id.clone(), closed_at);
                self.superseded_by.insert(old_id.clone(), new_id.clone());
                if let Some(a) = self.actions.get_mut(&old_id) {
                    a.is_current = false;
                    a.supersedes = Some(ActionId::from(new_id.as_str()));
                }
            }
            WalRecord::UpsertCodeFile { node, valid_from } => {
                let path = normalize_path(&node.path);
                self.valid_from.entry(path.clone()).or_insert(valid_from);
                self.closed_at.remove(&path);
                self.code_files.insert(path, node);
            }
            WalRecord::UpsertCodeSymbol {
                key,
                node,
                valid_from,
            } => {
                self.valid_from.entry(key.clone()).or_insert(valid_from);
                self.closed_at.remove(&key);
                self.code_symbols.insert(key, node);
            }
            WalRecord::AddCodeEdge { edge } => {
                self.code_edges.push(edge);
            }
            WalRecord::AddBridgeEdge {
                action_id,
                target_key,
                edge_type,
                provenance,
            } => {
                self.bridge_edges
                    .push((action_id, target_key, edge_type, provenance));
            }
            WalRecord::SoftInvalidate { key, closed_at } => {
                self.closed_at.insert(key, closed_at);
            }
            WalRecord::CloseSession { session_id, .. } => {
                self.closed_sessions.insert(session_id);
            }
            WalRecord::AddCausalEdge {
                from_id,
                to_id,
                edge_type,
            } => {
                self.causal_edges.push((from_id, to_id, edge_type));
            }
            WalRecord::UpsertGuardrail {
                id,
                action_id,
                pattern_kind,
                pattern,
                severity,
                active,
            } => {
                self.guardrail_rules.insert(
                    id.clone(),
                    MigratedGuardrail {
                        id,
                        action_id,
                        pattern_kind,
                        pattern,
                        severity,
                        active,
                    },
                );
            }
        }
    }
}

struct LockGuard {
    path: PathBuf,
}

impl Drop for LockGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

pub struct RelateAdapter {
    config: RelateConfig,
    state: Arc<Mutex<GraphState>>,
    _writer_lock: Option<LockGuard>,
}

impl RelateAdapter {
    pub fn open(config: RelateConfig) -> KnoxResult<Self> {
        fs::create_dir_all(&config.store_dir)?;
        let wal_path = Self::wal_path_for(&config.store_dir);
        let writer_lock = match config.mode {
            OpenMode::ReadWrite => {
                let lock_path = config.store_dir.join("writer.lock");
                match OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&lock_path)
                {
                    Ok(mut file) => {
                        let _ = writeln!(file, "{}", std::process::id());
                        Some(LockGuard { path: lock_path })
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                        return Err(KnoxError::DatabaseBusy(format!(
                            "RelateDB profile at '{}' already has an active writer",
                            config.store_dir.display()
                        )));
                    }
                    Err(e) => return Err(KnoxError::Io(e)),
                }
            }
            OpenMode::Follow => None,
        };

        let mut state = Self::load_snapshot(&config.store_dir)?;
        if let Some(ref overlay) = config.overlay_dir {
            let overlay_wal = Self::wal_path_for(overlay);
            if overlay_wal.exists() {
                let _ = replay_wal(&overlay_wal, 0, &mut state)?;
                state.wal_offset = 0;
            }
        }
        if wal_path.exists() {
            state.wal_offset = replay_wal(&wal_path, 0, &mut state)?;
        }

        Ok(Self {
            config,
            state: Arc::new(Mutex::new(state)),
            _writer_lock: writer_lock,
        })
    }

    pub fn set_principal(&mut self, principal: impl Into<String>) {
        self.config.principal = Some(principal.into());
    }

    pub fn mode(&self) -> OpenMode {
        self.config.mode
    }

    pub fn store_dir(&self) -> &Path {
        &self.config.store_dir
    }

    pub fn wal_path(&self) -> PathBuf {
        Self::wal_path_for(&self.config.store_dir)
    }

    fn wal_path_for(dir: &Path) -> PathBuf {
        dir.join("wal.jsonl")
    }

    fn snapshot_path_for(dir: &Path) -> PathBuf {
        dir.join("snapshot.json")
    }

    fn load_snapshot(dir: &Path) -> KnoxResult<GraphState> {
        let path = Self::snapshot_path_for(dir);
        if !path.is_file() {
            return Ok(GraphState::default());
        }
        let mtime = fs::metadata(&path).and_then(|m| m.modified()).ok();
        let file = File::open(&path)?;
        let reader = BufReader::new(file);
        let mut state: GraphState = serde_json::from_reader(reader)?;
        state.wal_offset = 0;
        state.snapshot_mtime = mtime;
        Ok(state)
    }

    fn ensure_writable(&self) -> KnoxResult<()> {
        if self.config.mode != OpenMode::ReadWrite {
            return Err(KnoxError::DatabaseBusy(
                "RelateAdapter is opened in OpenMode::Follow (read-only); send mutations to knox broker".to_string(),
            ));
        }
        Ok(())
    }

    fn follow_latest(&self, state: &mut GraphState) -> KnoxResult<()> {
        let wal_path = self.wal_path();
        let snap_path = Self::snapshot_path_for(&self.config.store_dir);
        let wal_len = fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
        let snap_mtime = fs::metadata(&snap_path).and_then(|m| m.modified()).ok();
        if wal_len < state.wal_offset || snap_mtime != state.snapshot_mtime {
            *state = Self::load_snapshot(&self.config.store_dir)?;
            if wal_path.exists() {
                state.wal_offset = replay_wal(&wal_path, 0, state)?;
            }
            return Ok(());
        }
        if wal_path.exists() {
            state.wal_offset = replay_wal(&wal_path, state.wal_offset, state)?;
        }
        Ok(())
    }

    fn append_wal(&self, records: &[WalRecord], state: &mut GraphState) -> KnoxResult<()> {
        if records.is_empty() {
            return Ok(());
        }
        let wal_path = self.wal_path();
        let current_size = fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
        if current_size >= self.config.logical_graph_size_limit_bytes {
            return Err(KnoxError::OversizeInput(format!(
                "Profile exceeds logical_graph_size_limit ({} bytes)",
                self.config.logical_graph_size_limit_bytes
            )));
        }

        let mut chunk = Vec::new();
        let mut chunk_bytes = 0usize;
        for record in records {
            let mut encoded = serde_json::to_vec(record)?;
            encoded.push(b'\n');
            if encoded.len() >= self.config.max_wal_chunk_bytes {
                return Err(KnoxError::OversizeInput(
                    "Single WAL record exceeds 64 MiB limit".to_string(),
                ));
            }
            if !chunk.is_empty() && chunk_bytes + encoded.len() >= self.config.max_wal_chunk_bytes {
                write_wal_chunk(&wal_path, &chunk)?;
                chunk.clear();
                chunk_bytes = 0;
            }
            chunk_bytes += encoded.len();
            chunk.push(encoded);
        }
        if !chunk.is_empty() {
            write_wal_chunk(&wal_path, &chunk)?;
        }
        for r in records {
            state.apply(r.clone());
        }
        state.wal_offset = fs::metadata(&wal_path)
            .map(|m| m.len())
            .unwrap_or(state.wal_offset);
        Ok(())
    }

    pub fn supersede(&self, old_id: &ActionId, new_id: &ActionId) -> KnoxResult<()> {
        self.ensure_writable()?;
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let valid_from = g
            .valid_from
            .get(&old_id.0)
            .copied()
            .ok_or_else(|| KnoxError::ActionNotFound(old_id.0.clone()))?;
        let now = Utc::now();
        validate_bitemporal_close(valid_from, now)?;
        self.append_wal(
            &[WalRecord::Supersede {
                old_id: old_id.0.clone(),
                new_id: new_id.0.clone(),
                closed_at: now,
            }],
            &mut g,
        )
    }

    pub fn record_with_links(
        &self,
        batch: WriteBatch,
        files_by_action: &HashMap<String, Vec<String>>,
        symbols_by_action: &HashMap<String, Vec<String>>,
    ) -> KnoxResult<WriteReceipt> {
        self.ensure_writable()?;
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let mut receipt = WriteReceipt::default();
        let mut records = Vec::new();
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
            let author = self
                .config
                .principal
                .clone()
                .unwrap_or_else(|| batch.actor.clone());
            let files = files_by_action
                .get(&id.0)
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .map(|f| normalize_path(&f))
                .collect();
            let symbols = symbols_by_action.get(&id.0).cloned().unwrap_or_default();
            let valid_from = action.timestamp;
            records.push(WalRecord::UpsertAction {
                action: Box::new(action),
                author,
                valid_from,
                files,
                symbols,
            });
            receipt.committed_ids.push(id);
        }
        self.append_wal(&records, &mut g)?;
        Ok(receipt)
    }

    pub fn export_snapshot_actions(&self) -> KnoxResult<Vec<KnoxAction>> {
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        self.follow_latest(&mut g)?;
        let mut actions: Vec<KnoxAction> = g.actions.values().cloned().collect();
        actions.sort_by_key(|a| a.timestamp);
        Ok(actions)
    }

    pub fn record_migration_extras(
        &self,
        edges: Vec<(String, String, String)>,
        closed_sessions: Vec<(String, DateTime<Utc>)>,
        guardrails: Vec<MigratedGuardrail>,
    ) -> KnoxResult<(usize, usize, usize)> {
        self.ensure_writable()?;
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let mut records =
            Vec::with_capacity(edges.len() + closed_sessions.len() + guardrails.len());
        let edge_count = edges.len();
        let session_count = closed_sessions.len();
        let guardrail_count = guardrails.len();
        for (from_id, to_id, edge_type) in edges {
            records.push(WalRecord::AddCausalEdge {
                from_id,
                to_id,
                edge_type,
            });
        }
        for (session_id, closed_at) in closed_sessions {
            records.push(WalRecord::CloseSession {
                session_id,
                closed_at,
            });
        }
        for gr in guardrails {
            records.push(WalRecord::UpsertGuardrail {
                id: gr.id,
                action_id: gr.action_id,
                pattern_kind: gr.pattern_kind,
                pattern: gr.pattern,
                severity: gr.severity,
                active: gr.active,
            });
        }
        self.append_wal(&records, &mut g)?;
        Ok((edge_count, session_count, guardrail_count))
    }

    pub fn counts(&self) -> KnoxResult<(usize, usize, usize, usize)> {
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        self.follow_latest(&mut g)?;
        Ok((
            g.actions.len(),
            g.code_files.len(),
            g.code_symbols.len(),
            g.bridge_edges.len(),
        ))
    }

    pub fn is_closed(&self, key: &str) -> KnoxResult<bool> {
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        self.follow_latest(&mut g)?;
        Ok(g.closed_at.contains_key(&normalize_path(key)))
    }
}

fn write_wal_chunk(path: &Path, lines: &[Vec<u8>]) -> KnoxResult<()> {
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    for line in lines {
        file.write_all(line)?;
    }
    file.flush()?;
    Ok(())
}

fn replay_wal(path: &Path, from_offset: u64, state: &mut GraphState) -> KnoxResult<u64> {
    use std::io::{Seek, SeekFrom};
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    if from_offset >= len {
        return Ok(from_offset);
    }
    file.seek(SeekFrom::Start(from_offset))?;
    let mut reader = BufReader::new(file);
    let mut consumed = from_offset;
    let mut line = String::new();
    loop {
        line.clear();
        let bytes = reader.read_line(&mut line)?;
        if bytes == 0 {
            break;
        }
        if !line.ends_with('\n') {
            break;
        }
        consumed += bytes as u64;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(record) = serde_json::from_str::<WalRecord>(trimmed) {
            state.apply(record);
        }
    }
    Ok(consumed)
}

fn normalize_path(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches("./").to_string()
}

fn matches_word_boundary(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() || needle.len() < 5 {
        return false;
    }
    let bytes = haystack.as_bytes();
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let end = abs + needle.len();
        let left_ok = abs == 0 || !bytes[abs - 1].is_ascii_alphanumeric();
        let right_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if left_ok && right_ok {
            return true;
        }
        start = abs + 1;
    }
    false
}

fn estimate_tokens(text: &str) -> usize {
    (text.len() / 4).max(1)
}

impl KnoxStore for RelateAdapter {
    fn record_batch(&self, batch: WriteBatch) -> KnoxResult<WriteReceipt> {
        self.record_with_links(batch, &HashMap::new(), &HashMap::new())
    }

    fn read_context(&self, scope: ContextScope, budget: usize) -> KnoxResult<ContextResult> {
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        self.follow_latest(&mut g)?;
        let query_lower = scope.query.as_deref().unwrap_or("").to_ascii_lowercase();
        let norm_files: Vec<String> = scope.files.iter().map(|f| normalize_path(f)).collect();

        let mut matched: Vec<KnoxAction> = g
            .actions
            .values()
            .filter(|a| !g.closed_at.contains_key(&a.id.0))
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
        let mut kept = Vec::new();
        let mut used = 0usize;
        let mut truncated = false;
        for a in matched {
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
        Ok(ContextResult {
            actions: kept,
            markdown: lines.join("\n"),
            budget_used: used,
            truncated,
            next_cursor: None,
        })
    }

    fn trace(&self, anchor: TraceAnchor, opts: TraceOpts) -> KnoxResult<TraceResult> {
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        self.follow_latest(&mut g)?;

        let mut adj: HashMap<String, Vec<String>> = HashMap::new();
        for edge in &g.code_edges {
            adj.entry(edge.from_key.clone())
                .or_default()
                .push(edge.to_key.clone());
            adj.entry(edge.to_key.clone())
                .or_default()
                .push(edge.from_key.clone());
        }
        for (aid, target, _, _) in &g.bridge_edges {
            adj.entry(aid.clone()).or_default().push(target.clone());
            adj.entry(target.clone()).or_default().push(aid.clone());
        }
        for (from_id, to_id, _) in &g.causal_edges {
            adj.entry(from_id.clone()).or_default().push(to_id.clone());
            adj.entry(to_id.clone()).or_default().push(from_id.clone());
        }
        for a in g.actions.values() {
            if let Some(ref p) = a.parent_action_id {
                adj.entry(a.id.0.clone()).or_default().push(p.0.clone());
                adj.entry(p.0.clone()).or_default().push(a.id.0.clone());
            }
        }

        let start = match &anchor {
            TraceAnchor::Action(id) => id.0.clone(),
            TraceAnchor::Path { from, .. } => from.0.clone(),
            TraceAnchor::FilePath(fp) => normalize_path(fp),
            TraceAnchor::CodeSymbol { file_path, symbol } => {
                format!("{}::{}", normalize_path(file_path), symbol)
            }
        };

        let mut visited: HashSet<String> = HashSet::new();
        let mut queue: VecDeque<(String, usize)> = VecDeque::new();
        visited.insert(start.clone());
        queue.push_back((start.clone(), 0));
        let mut lines = Vec::new();
        let mut budget_used = 0usize;
        let mut truncated = false;

        while let Some((node, d)) = queue.pop_front() {
            if lines.len() >= opts.max_nodes {
                truncated = true;
                break;
            }
            let closed_tag = if g.closed_at.contains_key(&node) {
                " (closed)"
            } else {
                ""
            };
            let desc = if let Some(a) = g.actions.get(&node) {
                format!("[{}]{closed_tag} {}: {}", a.id.0, a.action_type, a.summary)
            } else {
                format!("[{node}]{closed_tag}")
            };
            let cost = estimate_tokens(&desc);
            if budget_used + cost > opts.budget && !lines.is_empty() {
                truncated = true;
                break;
            }
            budget_used += cost;
            lines.push(desc);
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

        let node_count = lines.len();
        Ok(TraceResult {
            target_id: Some(serde_json::Value::String(start)),
            to_id: None,
            direction: opts.direction,
            depth: Some(serde_json::Value::from(opts.depth)),
            chain: None,
            lineage: None,
            impact: None,
            markdown: lines.join("\n"),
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
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        self.follow_latest(&mut g)?;
        let norm_files: Vec<String> = req.files.iter().map(|f| normalize_path(f)).collect();
        let mut violations = Vec::new();
        for a in g.actions.values() {
            if g.closed_at.contains_key(&a.id.0) || !a.action_type.eq_ignore_ascii_case("guardrail")
            {
                continue;
            }
            let hit = g
                .action_files
                .get(&a.id.0)
                .map(|fs| fs.iter().any(|f| norm_files.contains(f)))
                .unwrap_or(false);
            if hit {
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
            warnings: Vec::new(),
        })
    }

    fn import_code_graph(&self, delta: CodeDelta) -> KnoxResult<ImportReceipt> {
        self.ensure_writable()?;
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let now = Utc::now();
        let mut records = Vec::new();
        let mut receipt = ImportReceipt::default();

        let mut file_keys = HashSet::new();
        let mut symbol_index: Vec<(String, String)> = Vec::new();

        for mut file in delta.files {
            file.path = normalize_path(&file.path);
            file_keys.insert(file.path.clone());
            records.push(WalRecord::UpsertCodeFile {
                node: file,
                valid_from: now,
            });
            receipt.nodes_upserted += 1;
        }
        for mut sym in delta.symbols {
            sym.file_path = normalize_path(&sym.file_path);
            let key = format!("{}::{}", sym.file_path, sym.name);
            symbol_index.push((key.clone(), sym.name.clone()));
            records.push(WalRecord::UpsertCodeSymbol {
                key,
                node: sym,
                valid_from: now,
            });
            receipt.nodes_upserted += 1;
        }
        for edge in delta.edges {
            records.push(WalRecord::AddCodeEdge { edge });
            receipt.edges_upserted += 1;
        }

        for (action_id, files) in &g.action_files {
            for fp in files {
                let norm = normalize_path(fp);
                if file_keys.contains(&norm) || g.code_files.contains_key(&norm) {
                    records.push(WalRecord::AddBridgeEdge {
                        action_id: action_id.clone(),
                        target_key: norm,
                        edge_type: "DECIDED_ON".to_string(),
                        provenance: Provenance::Extracted,
                    });
                    receipt.bridge_edges_extracted += 1;
                }
            }
        }
        for (action_id, syms) in &g.action_symbols {
            for s in syms {
                let mut exact = false;
                for (key, name) in &symbol_index {
                    if name == s {
                        records.push(WalRecord::AddBridgeEdge {
                            action_id: action_id.clone(),
                            target_key: key.clone(),
                            edge_type: "AFFECTS_SYMBOL".to_string(),
                            provenance: Provenance::Extracted,
                        });
                        receipt.bridge_edges_extracted += 1;
                        exact = true;
                    }
                }
                if !exact && s.len() >= 5 {
                    let needle = s.to_ascii_lowercase();
                    for (key, name) in &symbol_index {
                        if matches_word_boundary(&name.to_ascii_lowercase(), &needle) {
                            records.push(WalRecord::AddBridgeEdge {
                                action_id: action_id.clone(),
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

        for removed in delta.removed_keys {
            let key = normalize_path(&removed);
            records.push(WalRecord::SoftInvalidate {
                key,
                closed_at: now,
            });
            receipt.soft_invalidated += 1;
        }

        self.append_wal(&records, &mut g)?;
        Ok(receipt)
    }

    fn active_code_keys(&self) -> KnoxResult<HashSet<String>> {
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        self.follow_latest(&mut g)?;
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

    fn close_session(&self, session_id: &SessionId, budget: usize) -> KnoxResult<HandoffDigest> {
        self.ensure_writable()?;
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let now = Utc::now();
        self.append_wal(
            &[WalRecord::CloseSession {
                session_id: session_id.0.clone(),
                closed_at: now,
            }],
            &mut g,
        )?;
        let mut lines = Vec::new();
        let mut used = 0usize;
        let mut truncated = false;
        for a in g.actions.values() {
            if a.session_id.as_ref() == Some(session_id) {
                let line = format!("[{}] {}: {}", a.id.0, a.action_type, a.summary);
                let cost = estimate_tokens(&line);
                if used + cost > budget && !lines.is_empty() {
                    truncated = true;
                    break;
                }
                used += cost;
                lines.push(line);
            }
        }
        Ok(HandoffDigest {
            session_id: session_id.clone(),
            markdown: lines.join("\n"),
            budget_used: used,
            truncated,
        })
    }

    fn health(&self) -> KnoxResult<StorageStats> {
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        self.follow_latest(&mut g)?;
        let wal_size = fs::metadata(self.wal_path()).map(|m| m.len()).unwrap_or(0);
        Ok(StorageStats {
            db_size_bytes: wal_size,
            wal_size_bytes: wal_size,
            page_count: g.actions.len() as i64,
            page_size: 4096,
            total_actions: g.actions.len(),
            total_sessions: g.closed_sessions.len(),
            total_relations: g.bridge_edges.len(),
            total_edges: g.code_edges.len() + g.bridge_edges.len(),
            schema_version: 12,
        })
    }

    fn compact(&self) -> KnoxResult<u64> {
        self.ensure_writable()?;
        let mut g = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let wal_path = self.wal_path();
        let reclaimed = fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);
        let snap_path = Self::snapshot_path_for(&self.config.store_dir);
        let tmp_path = self.config.store_dir.join("snapshot.json.tmp");
        let file = File::create(&tmp_path)?;
        serde_json::to_writer(file, &*g)?;
        fs::rename(&tmp_path, &snap_path)?;
        if wal_path.exists() {
            OpenOptions::new()
                .write(true)
                .truncate(true)
                .open(&wal_path)?;
        }
        g.wal_offset = 0;
        g.snapshot_mtime = fs::metadata(&snap_path).and_then(|m| m.modified()).ok();
        Ok(reclaimed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compact_reclaims_wal_and_preserves_state_across_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let writer =
            RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::ReadWrite)).unwrap();
        let reader = RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::Follow)).unwrap();
        let receipt = writer
            .record_batch(WriteBatch {
                actor: "agent".to_string(),
                actions: vec![KnoxAction {
                    actor: "agent".to_string(),
                    action_type: "decision".to_string(),
                    summary: "Compact WAL into snapshot".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(receipt.committed_ids.len(), 1);
        let reclaimed = writer.compact().unwrap();
        assert!(reclaimed > 0);
        assert_eq!(fs::metadata(writer.wal_path()).unwrap().len(), 0);
        let ctx_reader = reader.read_context(ContextScope::default(), 800).unwrap();
        assert_eq!(ctx_reader.actions.len(), 1);
        drop(writer);
        drop(reader);

        let reopened =
            RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::ReadWrite)).unwrap();
        let ctx = reopened.read_context(ContextScope::default(), 800).unwrap();
        assert_eq!(ctx.actions.len(), 1);
        assert_eq!(ctx.actions[0].summary, "Compact WAL into snapshot");
    }

    #[test]
    fn test_active_code_keys_drives_soft_invalidation_on_removal() {
        let store_dir = tempfile::tempdir().unwrap();
        let repo_dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(repo_dir.path().join("src")).unwrap();
        fs::write(
            repo_dir.path().join("src").join("a.rs"),
            "pub fn keep_me() {}\npub fn drop_me() {}\n",
        )
        .unwrap();

        let adapter =
            RelateAdapter::open(RelateConfig::new(store_dir.path(), OpenMode::ReadWrite)).unwrap();
        let prev1 = adapter.active_code_keys().unwrap();
        assert!(prev1.is_empty());
        let r1 = crate::commands::import::scan_code_repo(
            &adapter,
            repo_dir.path(),
            "demo",
            &prev1,
            false,
        )
        .unwrap();
        assert!(r1.nodes_upserted >= 3);
        assert_eq!(r1.soft_invalidated, 0);

        fs::write(
            repo_dir.path().join("src").join("a.rs"),
            "pub fn keep_me() {}\n",
        )
        .unwrap();
        let prev2 = adapter.active_code_keys().unwrap();
        assert!(prev2.contains("src/a.rs::drop_me"));
        let r2 = crate::commands::import::scan_code_repo(
            &adapter,
            repo_dir.path(),
            "demo",
            &prev2,
            false,
        )
        .unwrap();
        assert_eq!(r2.soft_invalidated, 1);
        assert!(adapter.is_closed("src/a.rs::drop_me").unwrap());
        assert!(!adapter.is_closed("src/a.rs::keep_me").unwrap());
    }

    #[test]
    fn test_word_boundary_prevents_short_symbol_false_positives() {
        assert!(!matches_word_boundary("parse_id_token", "id"));
        assert!(!matches_word_boundary("run_loop", "run"));
        assert!(!matches_word_boundary("configure_app", "config"));
        assert!(matches_word_boundary("parse_config_file", "config"));
        assert!(matches_word_boundary("config_loader", "config"));
        assert!(matches_word_boundary("load_config", "config"));
    }

    #[test]
    fn test_single_writer_and_follow_reader_live_visibility() {
        let dir = tempfile::tempdir().unwrap();
        let writer =
            RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::ReadWrite)).unwrap();
        let second_writer = RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::ReadWrite));
        assert!(matches!(second_writer, Err(KnoxError::DatabaseBusy(_))));

        let reader = RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::Follow)).unwrap();
        let receipt = writer
            .record_batch(WriteBatch {
                actor: "agent".to_string(),
                actions: vec![KnoxAction {
                    actor: "agent".to_string(),
                    action_type: "decision".to_string(),
                    summary: "Use RelateDB Parquet directory".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(receipt.committed_ids.len(), 1);
        let ctx = reader.read_context(ContextScope::default(), 800).unwrap();
        assert_eq!(ctx.actions.len(), 1);
        assert!(ctx.markdown.contains("Use RelateDB Parquet directory"));
    }

    #[test]
    fn test_follow_reader_rejects_mutations() {
        let dir = tempfile::tempdir().unwrap();
        let reader = RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::Follow)).unwrap();
        let err = reader.record_batch(WriteBatch::default()).unwrap_err();
        assert!(matches!(err, KnoxError::DatabaseBusy(_)));
    }
}
