//! High-level domain storage seam for Knox (`ADR-0001`).
//!
//! Callers interact with persistence through [`KnoxStore`] using domain-level
//! operations rather than table CRUD or raw database connections.
//! Concrete adapters: `SqliteAdapter` (read-only migration/parity),
//! `RelateAdapter` (Parquet directory + broker), and `FakeStore` (unit tests).

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::core::error::KnoxResult;
use crate::core::ids::{ActionId, ProjectId, SessionId};
use crate::core::types::KnoxAction;
use crate::storage::db::StorageStats;

/// Provenance tag distinguishing deterministic static facts from heuristics.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Provenance {
    Extracted,
    Inferred,
}

/// A batch of domain actions/decisions queued for atomic persistence.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct WriteBatch {
    pub project_id: Option<ProjectId>,
    pub session_id: Option<SessionId>,
    pub actor: String,
    pub actions: Vec<KnoxAction>,
}

/// Outcome of committing a [`WriteBatch`].
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WriteReceipt {
    pub committed_ids: Vec<ActionId>,
    pub skipped_noise: usize,
    pub warnings: Vec<String>,
}

/// Scope selector for budgeted context retrieval.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ContextScope {
    pub project: Option<String>,
    pub files: Vec<String>,
    pub symbols: Vec<String>,
    pub query: Option<String>,
    pub cursor: Option<String>,
}

/// Budgeted context returned from [`KnoxStore::read_context`].
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ContextResult {
    pub actions: Vec<KnoxAction>,
    pub markdown: String,
    pub budget_used: usize,
    pub truncated: bool,
    pub next_cursor: Option<String>,
}

/// Anchor for causal or cross-layer code+decision traversal.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum TraceAnchor {
    Action(ActionId),
    Path { from: ActionId, to: ActionId },
    FilePath(String),
    CodeSymbol { file_path: String, symbol: String },
}

/// Options controlling bounded graph traversal.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TraceOpts {
    pub project: Option<String>,
    pub depth: usize,
    pub max_nodes: usize,
    pub budget: usize,
    pub direction: String,
}

impl Default for TraceOpts {
    fn default() -> Self {
        Self {
            project: None,
            depth: 10,
            max_nodes: 200,
            budget: crate::core::budget::DEFAULT_TRACE_BUDGET,
            direction: "both".to_string(),
        }
    }
}

/// Request to check proposed work against stored guardrails.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct GuardrailCheck {
    pub project: Option<String>,
    pub files: Vec<String>,
    pub symbols: Vec<String>,
    pub intent: Option<String>,
    pub strict: bool,
}

/// Guardrail evaluation report.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct GuardrailReport {
    pub passed: bool,
    pub violations: Vec<Value>,
    pub warnings: Vec<String>,
}

/// Incremental code-layer node/edge delta produced by a `CodeGraphImporter`.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct CodeDelta {
    pub project: String,
    pub source_cursor: Option<String>,
    pub files: Vec<CodeFileNode>,
    pub symbols: Vec<CodeSymbolNode>,
    pub edges: Vec<CodeEdge>,
    /// Normalized paths or `file::symbol` keys removed since the previous import.
    /// Adapters MUST soft-invalidate with `closedAt` rather than hard-deleting.
    pub removed_keys: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CodeFileNode {
    pub path: String,
    pub subsystem: Option<String>,
    #[serde(default)]
    pub content_hash: Option<String>,
}

#[derive(Clone, Debug)]
pub struct IndexedCodeFile {
    pub path: String,
    pub content_hash: String,
    pub revision: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CodeSymbolNode {
    pub file_path: String,
    pub name: String,
    pub kind: String,
    pub subsystem: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CodeEdge {
    pub from_key: String,
    pub to_key: String,
    pub edge_type: String,
    pub provenance: Provenance,
}

/// Categorized graph edge returned during multi-hop reasoning and UI trace rendering.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HopEdge {
    pub from_id: String,
    pub to_id: String,
    pub edge_type: String,
    /// Semantic layer/category: `"causal" | "associative" | "contradiction" | "bridge" | "code"`.
    pub category: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provenance: Option<String>,
}

/// Maps an edge type string to its semantic category for reasoning and UI tagging.
pub fn classify_edge_category(edge_type: &str) -> &'static str {
    match edge_type.to_ascii_lowercase().as_str() {
        "caused_by" | "parent" | "supersedes" | "implements" | "depends_on" | "verifies"
        | "reverts" | "resolves" => "causal",
        "contradicts" => "contradiction",
        "decided_on" | "affects_symbol" => "bridge",
        "calls" | "imports" | "in_subsystem" => "code",
        _ => "associative",
    }
}

/// Result of expanding a graph neighborhood from one or more seed action IDs.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct NeighborhoodResult {
    pub actions: Vec<KnoxAction>,
    pub edges: Vec<HopEdge>,
    pub distances: std::collections::HashMap<String, usize>,
    pub truncated: bool,
}

/// Summary returned after importing a [`CodeDelta`].
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportReceipt {
    pub nodes_upserted: usize,
    pub edges_upserted: usize,
    pub bridge_edges_extracted: usize,
    pub bridge_edges_inferred: usize,
    pub soft_invalidated: usize,
}

/// Budgeted session handoff digest.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct HandoffDigest {
    pub session_id: SessionId,
    pub markdown: String,
    pub budget_used: usize,
    pub truncated: bool,
}

pub(crate) fn format_session_digest(
    id: &SessionId,
    budget: usize,
    actions: Vec<KnoxAction>,
) -> HandoffDigest {
    let mut lines = Vec::new();
    let mut budget_used = 0;
    let mut truncated = false;
    for action in actions
        .into_iter()
        .filter(|action| action.session_id.as_ref() == Some(id))
    {
        let line = format!("[{}] {}: {}", action.id, action.action_type, action.summary);
        let cost = crate::core::budget::estimate_tokens(&line).max(1);
        if budget_used + cost > budget {
            truncated = true;
            break;
        }
        budget_used += cost;
        lines.push(line);
    }
    HandoffDigest {
        session_id: id.clone(),
        markdown: lines.join("\n"),
        budget_used,
        truncated,
    }
}

/// Serialized Code Layer file node for desktop graph visualization.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CodeLayerFile {
    pub path: String,
    pub subsystem: Option<String>,
    pub closed_at: Option<String>,
}

/// Serialized Code Layer symbol node for desktop graph visualization.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CodeLayerSymbol {
    pub key: String,
    pub file_path: String,
    pub name: String,
    pub kind: String,
    pub subsystem: Option<String>,
    pub closed_at: Option<String>,
}

/// Serialized Code Layer edge (`CALLS`, `IMPORTS`, `IN_SUBSYSTEM`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CodeLayerEdge {
    pub from_key: String,
    pub to_key: String,
    pub edge_type: String,
    pub provenance: Provenance,
}

/// Serialized cross-layer Bridge Edge (`DECIDED_ON`, `AFFECTS_SYMBOL`).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BridgeLayerEdge {
    pub action_id: String,
    pub target_key: String,
    pub edge_type: String,
    pub provenance: Provenance,
}

/// Snapshot of the persisted Code Layer and cross-layer bridge edges.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct CodeLayerSnapshot {
    pub files: Vec<CodeLayerFile>,
    pub symbols: Vec<CodeLayerSymbol>,
    pub code_edges: Vec<CodeLayerEdge>,
    pub bridge_edges: Vec<BridgeLayerEdge>,
}

/// Primary deep-module storage seam for Knox.
pub trait KnoxStore: Send + Sync {
    /// Atomically persists a batch of actions, enforcing write guards and soft noise filtering.
    fn record_batch(&self, batch: WriteBatch) -> KnoxResult<WriteReceipt>;

    /// Retrieves token-budgeted context for files, symbols, or a query scope.
    fn read_context(&self, scope: ContextScope, budget: usize) -> KnoxResult<ContextResult>;

    /// Traces causal ancestry, impact, or shortest path across Decision and Code layers.
    fn trace(
        &self,
        anchor: TraceAnchor,
        opts: TraceOpts,
    ) -> KnoxResult<crate::core::types::TraceResult>;

    /// Checks proposed changes against active guardrails.
    fn check_guardrails(&self, req: GuardrailCheck) -> KnoxResult<GuardrailReport>;

    /// Applies an incremental Code Layer delta, linking Bridge Edges and soft-invalidating removals.
    fn import_code_graph(&self, delta: CodeDelta) -> KnoxResult<ImportReceipt>;

    fn active_code_keys(&self) -> KnoxResult<std::collections::HashSet<String>> {
        Ok(std::collections::HashSet::new())
    }

    fn indexed_code_files(&self, _project: &str) -> KnoxResult<Vec<IndexedCodeFile>> {
        Ok(Vec::new())
    }

    /// Closes a session and returns a compact handoff digest.
    fn close_session(&self, session_id: &SessionId, budget: usize) -> KnoxResult<HandoffDigest>;

    /// Looks up a single action by ID. Returns an error if the store does not implement this operation.
    fn get_action(&self, _id: &ActionId) -> KnoxResult<Option<KnoxAction>> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "get_action not implemented for this store".to_string(),
        ))
    }

    /// Queries actions matching `filter`. Returns an error if the store does not implement this operation.
    fn query_actions(
        &self,
        _filter: &crate::core::types::QueryFilter,
    ) -> KnoxResult<Vec<KnoxAction>> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "query_actions not implemented for this store".to_string(),
        ))
    }

    /// Marks `old_id` as superseded by `new_id`. Returns an error if unsupported or invalid.
    fn supersede(&self, _old_id: &ActionId, _new_id: &ActionId) -> KnoxResult<()> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "supersede not implemented for this store".to_string(),
        ))
    }

    /// Updates an existing action record. Returns an error if unsupported or invalid.
    fn update_action(&self, _action: &KnoxAction) -> KnoxResult<()> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "update_action not implemented for this store".to_string(),
        ))
    }

    /// Lists known projects stored in this backend.
    fn list_projects(&self) -> KnoxResult<Vec<crate::core::types::Project>> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "list_projects not implemented for this store".to_string(),
        ))
    }

    /// Inserts or updates a project record.
    fn upsert_project(&self, _project: &crate::core::types::Project) -> KnoxResult<()> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "upsert_project not implemented for this store".to_string(),
        ))
    }

    /// Returns whether outbound cloud model egress is allowed for `project_id`.
    fn get_project_egress(&self, _project_id: &str) -> KnoxResult<bool> {
        Ok(false)
    }

    /// Persists outbound cloud model egress permission for `project_id`.
    fn set_project_egress(&self, _project_id: &str, _allowed: bool) -> KnoxResult<()> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "set_project_egress not implemented for this store".to_string(),
        ))
    }

    /// Starts or records a new session for `actor` and optional `project_id`.
    fn start_session(
        &self,
        _session_id: &SessionId,
        _actor: &str,
        _project_id: Option<&ProjectId>,
    ) -> KnoxResult<()> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "start_session not implemented for this store".to_string(),
        ))
    }

    /// Lists up to `limit` sessions in reverse chronological order.
    fn list_sessions(&self, _limit: usize) -> KnoxResult<Vec<crate::core::types::Session>> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "list_sessions not implemented for this store".to_string(),
        ))
    }

    /// Retrieves a session by ID. Zero means all sessions where the backend supports listing.
    fn get_session(&self, id: &SessionId) -> KnoxResult<Option<crate::core::types::Session>> {
        Ok(self
            .list_sessions(0)?
            .into_iter()
            .find(|session| &session.id == id))
    }

    /// Builds a handoff digest without changing Session state.
    fn session_digest(&self, id: &SessionId, budget: usize) -> KnoxResult<HandoffDigest> {
        let actions = self.query_actions(&crate::core::types::QueryFilter {
            session_id: Some(id.clone()),
            limit: budget.saturating_add(1),
            ..Default::default()
        })?;
        Ok(format_session_digest(id, budget, actions))
    }

    /// Creates a directed causal link between two existing actions.
    fn link_actions(&self, _from: &ActionId, _to: &ActionId, _edge_type: &str) -> KnoxResult<()> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "link_actions not implemented for this store".to_string(),
        ))
    }

    /// Runs a lightweight structural integrity check on the store.
    fn integrity_check(&self) -> KnoxResult<bool> {
        Ok(self.health().is_ok())
    }

    /// Retrieves code deltas associated with `action_id`.
    fn get_action_deltas(
        &self,
        _action_id: &ActionId,
    ) -> KnoxResult<Vec<crate::core::types::ActionDelta>> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "get_action_deltas not implemented for this store".to_string(),
        ))
    }

    /// Ends an active session and returns the closed session record.
    fn end_session(&self, _session_id: &SessionId) -> KnoxResult<crate::core::types::Session> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "end_session not implemented for this store".to_string(),
        ))
    }

    /// Marks an open doubt action as resolved with an optional resolution note.
    fn resolve_doubt(&self, _doubt_id: &ActionId, _note: &str) -> KnoxResult<bool> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "resolve_doubt not implemented for this store".to_string(),
        ))
    }

    /// Returns a previously recorded idempotency response JSON for `key`, if any.
    fn check_idempotency(&self, _key: &str) -> KnoxResult<Option<String>> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "check_idempotency not implemented for this store".to_string(),
        ))
    }

    /// Persists an idempotency record mapping `key` and `payload_hash` to `response_json`.
    fn record_idempotency(
        &self,
        _key: &str,
        _payload_hash: &str,
        _response_json: &str,
    ) -> KnoxResult<()> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "record_idempotency not implemented for this store".to_string(),
        ))
    }

    /// Stores a vector embedding for `action_id`.
    fn put_embedding(&self, _action_id: &ActionId, _vector: &[f32]) -> KnoxResult<()> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "put_embedding not implemented for this store".to_string(),
        ))
    }

    /// Returns up to `limit` `(ActionId, cosine_similarity)` matches ordered descending.
    fn vector_search(&self, _vector: &[f32], _limit: usize) -> KnoxResult<Vec<(ActionId, f32)>> {
        Err(crate::core::error::KnoxError::InvalidInput(
            "vector_search not implemented for this store".to_string(),
        ))
    }

    /// Expands a graph neighborhood from `seeds` across up to `max_hops` hops.
    ///
    /// When `include_all_edges` is `true`, traverses decision (causal + associative +
    /// contradiction), bridge (`DECIDED_ON`, `AFFECTS_SYMBOL`), and code (`CALLS`, `IMPORTS`,
    /// `IN_SUBSYSTEM`) edges, tagging each returned edge with its semantic `category` and
    /// `provenance`.
    fn expand_neighborhood(
        &self,
        _seeds: &[ActionId],
        _max_hops: usize,
        _max_nodes: usize,
        _direction: &str,
        _include_all_edges: bool,
    ) -> KnoxResult<NeighborhoodResult> {
        Ok(NeighborhoodResult::default())
    }

    /// Returns storage health and size metrics.
    fn health(&self) -> KnoxResult<StorageStats>;

    /// Compacts the underlying store and returns reclaimed bytes.
    fn compact(&self) -> KnoxResult<u64> {
        Ok(0)
    }
}
