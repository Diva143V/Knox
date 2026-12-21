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

pub const INSUFFICIENT_GRAPH_EVIDENCE: &str = "Insufficient graph evidence";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GroundedAnswer {
    pub answer: String,
    pub citations: Vec<String>,
    pub grounded: bool,
    pub egress_used: bool,
}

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

    pub fn with_span_writer(mut self, writer: SpanWriter) -> Self {
        self.span_writer = Some(writer);
        self
    }

    pub fn with_schema_tax(mut self, schema_tax: usize) -> Self {
        self.schema_tax_per_call = schema_tax;
        self
    }

    pub fn tool_names(&self) -> &'static [&'static str] {
        debug_assert_eq!(LISTED_TOOL_NAMES.len(), TOOL_COUNT);
        &LISTED_TOOL_NAMES
    }

    pub fn egress_enabled(&self) -> bool {
        self.egress_enabled
    }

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
        self.emit(
            "knox_record",
            session_id,
            start.elapsed().as_secs_f64() * 1000.0,
            rows,
            write_tokens,
            0,
            0,
            res.as_ref().err().map(ToString::to_string),
        );
        res
    }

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
        self.emit(
            "knox_begin",
            None,
            start.elapsed().as_secs_f64() * 1000.0,
            rows,
            0,
            read_tokens,
            avoided,
            res.as_ref().err().map(ToString::to_string),
        );
        res
    }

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
        self.emit(
            "knox_context",
            None,
            start.elapsed().as_secs_f64() * 1000.0,
            rows,
            0,
            read_tokens,
            avoided,
            res.as_ref().err().map(ToString::to_string),
        );
        res
    }

    pub fn check(&self, req: GuardrailCheck) -> KnoxResult<GuardrailReport> {
        let start = Instant::now();
        let res = self.store.check_guardrails(req);
        let rows = res.as_ref().map(|r| r.violations.len()).unwrap_or(0);
        self.emit(
            "knox_check",
            None,
            start.elapsed().as_secs_f64() * 1000.0,
            rows,
            0,
            0,
            rows.saturating_mul(200),
            res.as_ref().err().map(ToString::to_string),
        );
        res
    }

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
        self.emit(
            "knox_trace",
            None,
            start.elapsed().as_secs_f64() * 1000.0,
            rows,
            0,
            read_tokens,
            avoided,
            res.as_ref().err().map(ToString::to_string),
        );
        res
    }

    pub fn handoff(&self, session_id: &SessionId, budget: usize) -> KnoxResult<HandoffDigest> {
        let start = Instant::now();
        let res = self.store.close_session(session_id, budget);
        let read_tokens = res.as_ref().map(|d| d.budget_used).unwrap_or(0);
        self.emit(
            "knox_handoff",
            Some(session_id.0.clone()),
            start.elapsed().as_secs_f64() * 1000.0,
            1,
            0,
            read_tokens,
            read_tokens.saturating_mul(2),
            res.as_ref().err().map(ToString::to_string),
        );
        res
    }

    pub fn ask(&self, question: &str, require_remote: bool) -> KnoxResult<GroundedAnswer> {
        let start = Instant::now();
        if require_remote && !self.egress_enabled {
            let err = KnoxError::InvalidInput(
                "Egress Gate is disabled (projects.egress = 0); remote model calls are blocked"
                    .to_string(),
            );
            self.emit(
                "knox_ask",
                None,
                start.elapsed().as_secs_f64() * 1000.0,
                0,
                0,
                0,
                0,
                Some(err.to_string()),
            );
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
        self.emit(
            "knox_ask",
            None,
            start.elapsed().as_secs_f64() * 1000.0,
            ctx.actions.len(),
            0,
            ctx.budget_used,
            ctx.actions.len().saturating_mul(500),
            None,
        );
        Ok(answer)
    }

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
        self.emit(
            "knox_update",
            session_id,
            start.elapsed().as_secs_f64() * 1000.0,
            rows,
            write_tokens,
            0,
            0,
            res.as_ref().err().map(ToString::to_string),
        );
        res
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_tool_event(
        &self,
        tool: &str,
        session_id: Option<String>,
        latency_ms: f64,
        rows_returned: usize,
        write_tokens: usize,
        read_tokens: usize,
        avoided_file_tokens_est: usize,
        error: Option<String>,
    ) {
        self.emit(
            tool,
            session_id,
            latency_ms,
            rows_returned,
            write_tokens,
            read_tokens,
            avoided_file_tokens_est,
            error,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn emit(
        &self,
        tool: &str,
        session_id: Option<String>,
        latency_ms: f64,
        rows_returned: usize,
        write_tokens: usize,
        read_tokens: usize,
        avoided_file_tokens_est: usize,
        error: Option<String>,
    ) {
        let _ = self.ledger.record(TokenEntry {
            timestamp: Utc::now(),
            session_id,
            tool: tool.to_string(),
            schema_tax: self.schema_tax_per_call,
            write_tokens,
            read_tokens,
            avoided_file_tokens_est,
        });
        if let Some(ref writer) = self.span_writer {
            let mut span = OtelSpan::new(tool, &self.profile_id);
            span.latency_ms = latency_ms;
            span.rows_returned = rows_returned;
            span.schema_tax = self.schema_tax_per_call;
            span.write_tokens = write_tokens;
            span.read_tokens = read_tokens;
            span.error = error;
            let _ = writer.record(&span);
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
