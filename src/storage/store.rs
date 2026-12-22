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

    /// Closes a session and returns a compact handoff digest.
    fn close_session(&self, session_id: &SessionId, budget: usize) -> KnoxResult<HandoffDigest>;

    /// Returns storage health and size metrics.
    fn health(&self) -> KnoxResult<StorageStats>;

    fn compact(&self) -> KnoxResult<u64> {
        Ok(0)
    }
}
