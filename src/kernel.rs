use std::sync::Arc;
use std::time::Instant;

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::commands::trace::TraceResult;
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::SessionId;
use crate::core::ledger::{TokenEntry, TokenLedger};
use crate::core::telemetry::{OtelSpan, SpanWriter};
use crate::core::tools_catalog::{LISTED_TOOL_NAMES, TOOL_COUNT};
use crate::storage::store::{
    ContextResult, ContextScope, GuardrailCheck, GuardrailReport, HandoffDigest, KnoxStore,
    TraceAnchor, TraceOpts, WriteBatch, WriteReceipt,
};

/// Canonical answer returned when `knox_ask` has no supporting graph evidence.
pub const INSUFFICIENT_GRAPH_EVIDENCE: &str = "Insufficient graph evidence";

/// Grounded answer payload produced by [`KnoxKernel::ask`].
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GroundedAnswer {
    pub answer: String,
    pub citations: Vec<String>,
    pub grounded: bool,
    pub egress_used: bool,
}

/// Telemetry and token-ledger event recorded for a single tool invocation.
#[derive(Clone, Debug, Default)]
pub struct ToolEvent {
    pub tool: String,
    pub session_id: Option<String>,
    pub latency_ms: f64,
    pub rows_returned: usize,
    pub write_tokens: usize,
    pub read_tokens: usize,
    pub avoided_file_tokens_est: usize,
    pub error: Option<String>,
}

/// Core orchestration kernel enforcing egress gating, token accounting, and span telemetry.
#[derive(Clone)]
pub struct KnoxKernel {
    store: Arc<dyn KnoxStore>,
    ledger: Arc<dyn TokenLedger>,
    span_writer: Option<SpanWriter>,
    profile_id: String,
    egress_enabled: bool,
    schema_tax_per_call: usize,
}

impl KnoxKernel {
    /// Creates a new kernel backed by `store` and `ledger` for the given `profile_id`.
    pub fn new(
        store: Arc<dyn KnoxStore>,
        ledger: Arc<dyn TokenLedger>,
        profile_id: impl Into<String>,
        egress_enabled: bool,
    ) -> Self {
        Self {
            store,
            ledger,
            span_writer: None,
            profile_id: profile_id.into(),
            egress_enabled,
            schema_tax_per_call: 0,
        }
    }

    /// Attaches an OpenTelemetry JSONL span writer to record per-call timings.
    pub fn with_span_writer(mut self, writer: SpanWriter) -> Self {
        self.span_writer = Some(writer);
        self
    }

    /// Configures the per-call tool schema token overhead recorded in telemetry.
    pub fn with_schema_tax(mut self, schema_tax_per_call: usize) -> Self {
        self.schema_tax_per_call = schema_tax_per_call;
        self
    }

    /// Returns the canonical list of advertised MCP tool names.
    pub fn tool_names(&self) -> &'static [&'static str] {
        debug_assert_eq!(LISTED_TOOL_NAMES.len(), TOOL_COUNT);
        &LISTED_TOOL_NAMES
    }

    /// Returns whether outbound remote model calls are permitted.
    pub fn egress_enabled(&self) -> bool {
        self.egress_enabled
    }

    /// Persists a batch of engineering actions and records write telemetry.
    pub fn record(&self, batch: WriteBatch) -> KnoxResult<WriteReceipt> {
        let start = Instant::now();
        let write_tokens = batch
            .actions
            .iter()
            .map(|a| (a.summary.len() / 4).max(1))
            .sum::<usize>();
        let session_id = batch.session_id.as_ref().map(|s| s.0.clone());
        let res = self.store.record_batch(batch);
        let rows = res.as_ref().map(|r| r.committed_ids.len()).unwrap_or(0);
        self.emit(ToolEvent {
            tool: "knox_record".to_string(),
            session_id,
            latency_ms: start.elapsed().as_secs_f64() * 1000.0,
            rows_returned: rows,
            write_tokens,
            read_tokens: 0,
            avoided_file_tokens_est: 0,
            error: res.as_ref().err().map(ToString::to_string),
        });
        res
    }

    /// Starts or resumes a scoped session and returns budgeted context.
    pub fn begin(&self, scope: ContextScope, budget: usize) -> KnoxResult<ContextResult> {
        let start = Instant::now();
        let res = self.store.read_context(scope, budget);
        let (rows, read_tokens, avoided) = match &res {
            Ok(c) => (
                c.actions.len(),
                c.budget_used,
                c.actions.len().saturating_mul(600),
            ),
            Err(_) => (0, 0, 0),
        };
        self.emit(ToolEvent {
            tool: "knox_begin".to_string(),
            session_id: None,
            latency_ms: start.elapsed().as_secs_f64() * 1000.0,
            rows_returned: rows,
            write_tokens: 0,
            read_tokens,
            avoided_file_tokens_est: avoided,
            error: res.as_ref().err().map(ToString::to_string),
        });
        res
    }

    /// Retrieves budgeted context matching `scope`.
    pub fn context(&self, scope: ContextScope, budget: usize) -> KnoxResult<ContextResult> {
        let start = Instant::now();
        let res = self.store.read_context(scope, budget);
        let (rows, read_tokens, avoided) = match &res {
            Ok(c) => (
                c.actions.len(),
                c.budget_used,
                c.actions.len().saturating_mul(600),
            ),
            Err(_) => (0, 0, 0),
        };
        self.emit(ToolEvent {
            tool: "knox_context".to_string(),
            session_id: None,
            latency_ms: start.elapsed().as_secs_f64() * 1000.0,
            rows_returned: rows,
            write_tokens: 0,
            read_tokens,
            avoided_file_tokens_est: avoided,
            error: res.as_ref().err().map(ToString::to_string),
        });
        res
    }

    /// Evaluates proposed work against stored guardrails.
    pub fn check(&self, req: GuardrailCheck) -> KnoxResult<GuardrailReport> {
        let start = Instant::now();
        let res = self.store.check_guardrails(req);
        let rows = res.as_ref().map(|r| r.violations.len()).unwrap_or(0);
        self.emit(ToolEvent {
            tool: "knox_check".to_string(),
            session_id: None,
            latency_ms: start.elapsed().as_secs_f64() * 1000.0,
            rows_returned: rows,
            write_tokens: 0,
            read_tokens: 0,
            avoided_file_tokens_est: rows.saturating_mul(200),
            error: res.as_ref().err().map(ToString::to_string),
        });
        res
    }

    /// Traces causal ancestry or impact from `anchor` with bounded traversal options.
    pub fn trace(&self, anchor: TraceAnchor, opts: TraceOpts) -> KnoxResult<TraceResult> {
        let start = Instant::now();
        let res = self.store.trace(anchor, opts);
        let (rows, read_tokens, avoided) = match &res {
            Ok(t) => {
                let nodes = t
                    .frontier
                    .as_ref()
                    .and_then(|v| v.as_u64())
                    .map(|n| n as usize)
                    .unwrap_or(1);
                (nodes, t.budget_used, nodes.saturating_mul(450))
            }
            Err(_) => (0, 0, 0),
        };
        self.emit(ToolEvent {
            tool: "knox_trace".to_string(),
            session_id: None,
            latency_ms: start.elapsed().as_secs_f64() * 1000.0,
            rows_returned: rows,
            write_tokens: 0,
            read_tokens,
            avoided_file_tokens_est: avoided,
            error: res.as_ref().err().map(ToString::to_string),
        });
        res
    }

    /// Closes a session and produces a budgeted handoff digest.
    pub fn handoff(&self, session_id: &SessionId, budget: usize) -> KnoxResult<HandoffDigest> {
        let start = Instant::now();
        let res = self.store.close_session(session_id, budget);
        let read_tokens = res.as_ref().map(|d| d.budget_used).unwrap_or(0);
        self.emit(ToolEvent {
            tool: "knox_handoff".to_string(),
            session_id: Some(session_id.0.clone()),
            latency_ms: start.elapsed().as_secs_f64() * 1000.0,
            rows_returned: 1,
            write_tokens: 0,
            read_tokens,
            avoided_file_tokens_est: read_tokens.saturating_mul(2),
            error: res.as_ref().err().map(ToString::to_string),
        });
        res
    }

    /// Answers a question strictly grounded in graph evidence while enforcing the egress gate.
    pub fn ask(&self, question: &str, require_remote: bool) -> KnoxResult<GroundedAnswer> {
        let start = Instant::now();
        if require_remote && !self.egress_enabled {
            let err = KnoxError::InvalidInput(
                "Egress Gate is disabled (projects.egress = 0); remote model calls are blocked"
                    .to_string(),
            );
            self.emit(ToolEvent {
                tool: "knox_ask".to_string(),
                session_id: None,
                latency_ms: start.elapsed().as_secs_f64() * 1000.0,
                rows_returned: 0,
                write_tokens: 0,
                read_tokens: 0,
                avoided_file_tokens_est: 0,
                error: Some(err.to_string()),
            });
            return Err(err);
        }

        let ctx = self.store.read_context(
            ContextScope {
                query: Some(question.to_string()),
                ..ContextScope::default()
            },
            1200,
        )?;
        let answer = if ctx.actions.is_empty() {
            GroundedAnswer {
                answer: INSUFFICIENT_GRAPH_EVIDENCE.to_string(),
                citations: Vec::new(),
                grounded: false,
                egress_used: false,
            }
        } else {
            let citations: Vec<String> = ctx.actions.iter().map(|a| a.id.0.clone()).collect();
            GroundedAnswer {
                answer: format!(
                    "Grounded in {} graph node(s):\n{}",
                    ctx.actions.len(),
                    ctx.markdown
                ),
                citations,
                grounded: true,
                egress_used: false,
            }
        };
        self.emit(ToolEvent {
            tool: "knox_ask".to_string(),
            session_id: None,
            latency_ms: start.elapsed().as_secs_f64() * 1000.0,
            rows_returned: ctx.actions.len(),
            write_tokens: 0,
            read_tokens: ctx.budget_used,
            avoided_file_tokens_est: ctx.actions.len().saturating_mul(500),
            error: None,
        });
        Ok(answer)
    }

    /// Updates existing actions via a write batch and records write telemetry.
    pub fn update(&self, batch: WriteBatch) -> KnoxResult<WriteReceipt> {
        let start = Instant::now();
        let write_tokens = batch
            .actions
            .iter()
            .map(|a| (a.summary.len() / 4).max(1))
            .sum::<usize>();
        let session_id = batch.session_id.as_ref().map(|s| s.0.clone());
        let res = self.store.record_batch(batch);
        let rows = res.as_ref().map(|r| r.committed_ids.len()).unwrap_or(0);
        self.emit(ToolEvent {
            tool: "knox_update".to_string(),
            session_id,
            latency_ms: start.elapsed().as_secs_f64() * 1000.0,
            rows_returned: rows,
            write_tokens,
            read_tokens: 0,
            avoided_file_tokens_est: 0,
            error: res.as_ref().err().map(ToString::to_string),
        });
        res
    }

    /// Records an external tool event into both the token ledger and optional span writer.
    pub fn record_tool_event(&self, event: ToolEvent) {
        self.emit(event);
    }

    fn emit(&self, event: ToolEvent) {
        let ToolEvent {
            tool,
            session_id,
            latency_ms,
            rows_returned,
            write_tokens,
            read_tokens,
            avoided_file_tokens_est,
            error,
        } = event;
        if let Err(e) = self.ledger.record(TokenEntry {
            timestamp: Utc::now(),
            session_id,
            tool: tool.clone(),
            schema_tax: self.schema_tax_per_call,
            write_tokens,
            read_tokens,
            avoided_file_tokens_est,
        }) {
            tracing::warn!(tool = %tool, error = %e, "failed to record token ledger entry");
        }
        if let Some(ref writer) = self.span_writer {
            let mut span = OtelSpan::new(&tool, &self.profile_id);
            span.latency_ms = latency_ms;
            span.rows_returned = rows_returned;
            span.schema_tax = self.schema_tax_per_call;
            span.write_tokens = write_tokens;
            span.read_tokens = read_tokens;
            span.error = error;
            if let Err(e) = writer.record(&span) {
                tracing::warn!(tool = %tool, error = %e, "failed to record telemetry span");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::ledger::InMemoryLedger;
    use crate::core::types::KnoxAction;
    use crate::storage::fake_store::FakeStore;

    #[test]
    fn test_kernel_enforces_egress_grounding_and_soft_filter() {
        let store = Arc::new(FakeStore::new());
        let ledger = Arc::new(InMemoryLedger::new());
        let kernel = KnoxKernel::new(store.clone(), ledger.clone(), "repo-a", false);

        assert_eq!(kernel.tool_names().len(), 8);

        let err = kernel.ask("How is auth built?", true).unwrap_err();
        assert!(err.to_string().contains("Egress Gate"));

        let ungrounded = kernel.ask("nonexistent topic xyz", false).unwrap();
        assert!(!ungrounded.grounded);
        assert_eq!(ungrounded.answer, INSUFFICIENT_GRAPH_EVIDENCE);

        let receipt = kernel
            .record(WriteBatch {
                actor: "agent".to_string(),
                actions: vec![
                    KnoxAction {
                        actor: "agent".to_string(),
                        action_type: "decision".to_string(),
                        summary: "Use OAuth 2.1 in knox-gateway".to_string(),
                        ..Default::default()
                    },
                    KnoxAction {
                        actor: "agent".to_string(),
                        action_type: "observation".to_string(),
                        summary: "read_file src/main.rs".to_string(),
                        ..Default::default()
                    },
                ],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(receipt.committed_ids.len(), 1);
        assert_eq!(receipt.skipped_noise, 1);

        let grounded = kernel.ask("OAuth", false).unwrap();
        assert!(grounded.grounded);
        assert_eq!(grounded.citations.len(), 1);
    }
}
