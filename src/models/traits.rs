//! Domain traits for Knox model layer integration (Workstream H).
//!
//! Defines the five core model slots:
//! 1. `EmbeddingModel`: vector embedding generation for semantic search.
//! 2. `RerankModel`: semantic candidate reranking.
//! 3. `AnsweringModel`: grounded synthesis with verified citations for `knox_ask`.
//! 4. `ExtractionModel`: automated proposal extraction from raw transcripts.
//! 5. `ContradictionModel`: architectural contradiction and drift detection.

use serde::{Deserialize, Serialize};

use crate::core::error::KnoxResult;
use crate::core::ids::ActionId;
use crate::core::types::KnoxAction;
use crate::storage::store::HopEdge;

/// Output of a candidate reranker.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScoredAction {
    pub action: KnoxAction,
    pub score: f64,
    pub reason: Option<String>,
}

/// One prior conversation turn supplied to multi-turn grounded answering.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AskTurn {
    pub role: String,
    pub content: String,
}

/// Structured tool action chosen by the agentic multi-hop planner for one reasoning step.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum ReasoningAction {
    SearchActions {
        query: String,
        #[serde(default)]
        file_path: Option<String>,
    },
    ExpandNeighbors {
        action_ids: Vec<String>,
        #[serde(default = "default_direction_both")]
        direction: String,
        #[serde(default = "default_expand_depth")]
        depth: usize,
    },
    TracePath {
        from_id: String,
        to_id: String,
    },
    GetAction {
        action_id: String,
    },
    CodeImpact {
        target_key: String,
        #[serde(default = "default_code_kind")]
        kind: String,
    },
    Finish {
        #[serde(default)]
        rationale: String,
    },
}

fn default_direction_both() -> String {
    "both".to_string()
}

fn default_expand_depth() -> usize {
    2
}

fn default_code_kind() -> String {
    "file".to_string()
}

/// Output of one agentic planning call before tool execution.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlannedStep {
    #[serde(default)]
    pub thought: String,
    pub tool: ReasoningAction,
}

/// Serializable record of one completed reasoning hop returned to CLI, MCP, and UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReasoningStepDto {
    pub hop: usize,
    pub thought: String,
    pub tool: String,
    pub summary: String,
    #[serde(default)]
    pub nodes_added: Vec<String>,
    #[serde(default)]
    pub edges_added: Vec<HopEdge>,
    #[serde(default)]
    pub latency_ms: u64,
}

/// Media or document attachment passed with a chat question.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChatAttachment {
    pub name: String,
    pub mime_type: String,
    /// `"image"` (raw base64 payload without data-URI prefix) or `"text"` (UTF-8 snippet).
    pub kind: String,
    pub content: String,
}

/// Request parameters for grounded answering (`knox_ask`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AskRequest {
    pub question: String,
    pub file_path: Option<String>,
    pub project: Option<String>,
    pub strict_citations: bool,
    /// Recent conversation turns, oldest first. Empty for single-turn callers.
    #[serde(default)]
    pub history: Vec<AskTurn>,
    /// Optional categorized graph edges discovered during multi-hop reasoning.
    #[serde(default)]
    pub edges: Vec<HopEdge>,
    /// Optional explicit thinking mode toggle (`Some(true)` = think, `Some(false)` = no think).
    #[serde(default)]
    pub enable_thinking: Option<bool>,
    /// Optional user-attached images or documents.
    #[serde(default)]
    pub attachments: Vec<ChatAttachment>,
}

/// A verified citation within an answer.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Citation {
    pub action_id: ActionId,
    pub summary: String,
    pub file: Option<String>,
}

/// Response returned by grounded answering.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AskResponse {
    pub answer: String,
    pub citations: Vec<Citation>,
    pub confidence: f64,
    pub grounded: bool,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking: Option<String>,
}

/// Proposal extracted from unstructured transcript text.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtractedActionProposal {
    pub action_type: String,
    pub summary: String,
    pub rationale: Option<String>,
    pub files: Vec<String>,
    pub symbols: Vec<String>,
    pub confidence: f64,
}

/// Architectural contradiction evaluation against established decisions.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContradictionEvaluation {
    pub contradicts: bool,
    pub established_id: ActionId,
    pub explanation: String,
    pub confidence: f64,
}

/// Trait 1: Vector embedding generation.
pub trait EmbeddingModel: Send + Sync {
    /// Generates a dense float vector for the provided text.
    fn embed(&self, text: &str) -> KnoxResult<Vec<f32>>;

    /// Generates dense float vectors for a batch of texts.
    fn embed_batch(&self, texts: &[String]) -> KnoxResult<Vec<Vec<f32>>> {
        texts.iter().map(|t| self.embed(t)).collect()
    }

    /// Dimensionality of the produced vectors (e.g. 64, 384, 1536).
    fn dimension(&self) -> usize;

    /// Identifier of the active embedding model.
    fn model_name(&self) -> &str;
}

/// Trait 2: Semantic candidate reranking.
pub trait RerankModel: Send + Sync {
    /// Re-orders candidate actions by semantic relevance to the query.
    fn rerank(&self, query: &str, candidates: &[KnoxAction]) -> KnoxResult<Vec<ScoredAction>>;

    /// Identifier of the active rerank model.
    fn model_name(&self) -> &str;
}

/// Trait 3: Grounded question answering with verified citations for `knox_ask`.
pub trait AnsweringModel: Send + Sync {
    /// Generates a grounded response to a query using retrieved KnoxActions as evidence.
    fn answer(&self, request: &AskRequest, context: &[KnoxAction]) -> KnoxResult<AskResponse>;

    /// Plans the next reasoning hop for agentic multi-hop retrieval.
    ///
    /// Returns `Finish` by default so adapters that don't implement tool planning
    /// gracefully synthesize from the collected evidence.
    fn plan_hop(
        &self,
        _question: &str,
        _evidence: &[KnoxAction],
        _edges: &[HopEdge],
        _history: &[ReasoningStepDto],
        _hop: usize,
    ) -> KnoxResult<PlannedStep> {
        Ok(PlannedStep {
            thought: "Synthesizing from gathered evidence.".to_string(),
            tool: ReasoningAction::Finish {
                rationale: "Planner not implemented for this adapter.".to_string(),
            },
        })
    }

    /// Identifier of the active answering model.
    fn model_name(&self) -> &str;
}

/// Trait 4: Transcript action proposal extraction.
pub trait ExtractionModel: Send + Sync {
    /// Extracts structured decision/write action proposals from raw conversation text.
    fn extract_proposals(&self, raw_transcript: &str) -> KnoxResult<Vec<ExtractedActionProposal>>;

    /// Identifier of the active extraction model.
    fn model_name(&self) -> &str;
}

/// Trait 5: Decision contradiction and drift evaluation.
pub trait ContradictionModel: Send + Sync {
    /// Checks whether a proposed action or code change contradicts an established architectural decision.
    fn check_contradiction(
        &self,
        proposed_change: &str,
        established_action: &KnoxAction,
    ) -> KnoxResult<ContradictionEvaluation>;

    /// Identifier of the active contradiction model.
    fn model_name(&self) -> &str;
}
