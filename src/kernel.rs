use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::commands::trace::TraceResult;
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::{ActionId, ProjectId, SessionId};
use crate::core::ledger::{TokenEntry, TokenLedger};
use crate::core::telemetry::{OtelSpan, SpanWriter};
use crate::core::tools_catalog::{LISTED_TOOL_NAMES, TOOL_COUNT};
use crate::core::types::{KnoxAction, Session, UpdateReport};
use crate::models::profile::ModelProfileKind;
use crate::models::router::ModelRouter;
use crate::models::traits::AskRequest;
use crate::storage::store::{
    ContextResult, ContextScope, GuardrailCheck, GuardrailReport, HandoffDigest, KnoxStore,
    TraceAnchor, TraceOpts, WriteBatch, WriteReceipt,
};

const MAX_FILES_MEASURED: usize = 20;
/// Maximum avoided raw file-read tokens attributed to a single tool invocation.
pub const MAX_AVOIDED_TOKENS_PER_CALL: usize = 4_000;

fn session_argument<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn session_budget(args: &Value, default: usize) -> KnoxResult<usize> {
    match args.get("budget") {
        None => Ok(default),
        Some(budget) => budget
            .as_u64()
            .filter(|value| (1..=4000).contains(value))
            .map(|value| value as usize)
            .ok_or_else(|| KnoxError::InvalidInput("budget must be between 1 and 4000".into())),
    }
}

fn resolve_safe_workspace_path(raw: &str, cwd: &Path) -> Option<PathBuf> {
    let candidate = Path::new(raw);
    if candidate
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return None;
    }
    let joined = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        cwd.join(candidate)
    };
    let canonical = std::fs::canonicalize(&joined).ok()?;
    if !canonical.starts_with(cwd) || !canonical.is_file() {
        return None;
    }
    Some(canonical)
}

/// Estimates avoided raw file-read tokens solely from real existing files inside the current workspace.
///
/// Rejects path traversal (`..`) and files outside the current working directory,
/// deduplicates `file_paths`, caps measurement at 20 files / 4,000 tokens, and
/// returns `0` when no safe referenced file exists.
pub fn estimate_avoided_file_tokens(file_paths: &[String]) -> usize {
    let Ok(cwd) = std::env::current_dir().and_then(std::fs::canonicalize) else {
        return 0;
    };
    estimate_avoided_file_tokens_in(file_paths, &cwd)
}

fn estimate_avoided_file_tokens_in(file_paths: &[String], cwd: &Path) -> usize {
    let mut seen = HashSet::new();
    let mut total_bytes: u64 = 0;
    for raw in file_paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() || !seen.insert(trimmed.replace('\\', "/")) {
            continue;
        }
        if seen.len() > MAX_FILES_MEASURED {
            break;
        }
        if let Some(safe_path) = resolve_safe_workspace_path(trimmed, cwd)
            && let Ok(meta) = std::fs::metadata(&safe_path)
        {
            total_bytes = total_bytes.saturating_add(meta.len());
        }
    }
    ((total_bytes / 4) as usize).min(MAX_AVOIDED_TOKENS_PER_CALL)
}

/// Extracts unique referenced file paths from a tool result or request JSON payload.
pub fn extract_referenced_files(value: &Value) -> Vec<String> {
    fn walk(val: &Value, out: &mut Vec<String>) {
        match val {
            Value::Object(map) => {
                for (k, v) in map {
                    if matches!(k.as_str(), "file" | "file_path" | "path")
                        && let Some(s) = v.as_str()
                    {
                        out.push(s.to_string());
                    } else if k == "files"
                        && let Some(arr) = v.as_array()
                    {
                        for item in arr {
                            if let Some(s) = item.as_str() {
                                out.push(s.to_string());
                            }
                        }
                    } else {
                        walk(v, out);
                    }
                }
            }
            Value::Array(arr) => {
                for item in arr {
                    walk(item, out);
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    walk(value, &mut out);
    out
}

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
    model_router: Option<Arc<ModelRouter>>,
    profile_id: String,
    egress_enabled: bool,
    schema_tax_per_call: usize,
    session_operations: Arc<Mutex<()>>,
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
            model_router: None,
            profile_id: profile_id.into(),
            egress_enabled,
            schema_tax_per_call: 0,
            session_operations: Arc::new(Mutex::new(())),
        }
    }

    /// Attaches an optional [`ModelRouter`] used by [`Self::ask`] to synthesize grounded answers.
    pub fn with_model_router(mut self, router: Arc<ModelRouter>) -> Self {
        self.model_router = Some(router);
        self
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

    /// Retrieves the project context used to start a task.
    pub fn begin(&self, scope: ContextScope, budget: usize) -> KnoxResult<ContextResult> {
        self.retrieve_context_and_emit("knox_begin", scope, budget)
    }

    /// Starts or resumes a session for a project and actor, with the preceding handoff when available.
    pub fn begin_session(
        &self,
        args: &Value,
        actor: &str,
        default_project: &str,
    ) -> KnoxResult<Value> {
        let _guard = self
            .session_operations
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let project = session_argument(args, "project")
            .or_else(|| session_argument(args, "workspace"))
            .unwrap_or(default_project);
        if actor.trim().is_empty() || project.trim().is_empty() {
            return Err(KnoxError::NoScope(
                "A project and actor are required".into(),
            ));
        }
        let project_id = ProjectId::from(project);
        let budget = session_budget(args, crate::core::budget::DEFAULT_CONTEXT_BUDGET)?;
        let sessions = self.store.list_sessions(0)?;
        let mut matching = sessions.iter().filter(|session| {
            session.actor == actor && session.project_id.as_ref() == Some(&project_id)
        });
        let requested = session_argument(args, "session_id").map(SessionId::from);
        let existing = if let Some(id) = requested.as_ref() {
            let session = self.session_for(id, actor, Some(&project_id))?;
            if !session.is_open {
                return Err(KnoxError::SessionClosed(id.0.clone()));
            }
            Some(session)
        } else {
            matching.clone().find(|s| s.is_open).cloned()
        };
        let parent = matching.find(|s| {
            !s.is_open
                && existing
                    .as_ref()
                    .is_none_or(|current| s.started_at <= current.started_at)
        });
        let context = self.begin(
            ContextScope {
                project: Some(project.to_string()),
                query: session_argument(args, "task")
                    .or_else(|| session_argument(args, "query"))
                    .map(str::to_owned),
                ..ContextScope::default()
            },
            if parent.is_some() {
                budget.div_ceil(2)
            } else {
                budget
            },
        )?;
        let previous_handoff = parent
            .filter(|_| budget > 1)
            .map(|s| self.store.session_digest(&s.id, budget / 2))
            .transpose()?;
        let resumed = existing.is_some();
        let session_id = if let Some(session) = existing {
            session.id
        } else {
            let id = SessionId::from(format!("ses_{}", uuid::Uuid::new_v4().simple()));
            self.store.start_session(&id, actor, Some(&project_id))?;
            id
        };
        Ok(serde_json::json!({
            "scope": {"session_id": session_id, "project": project, "actor": actor,
                      "resumed": resumed, "parent_session_id": parent.map(|s| &s.id)},
            "context": context,
            "previous_handoff": previous_handoff,
        }))
    }

    pub fn session_for(
        &self,
        id: &SessionId,
        actor: &str,
        project: Option<&ProjectId>,
    ) -> KnoxResult<Session> {
        self.store
            .get_session(id)?
            .filter(|s| {
                s.actor == actor && project.is_none_or(|p| s.project_id.as_ref() == Some(p))
            })
            .ok_or_else(|| KnoxError::SessionNotFound(id.0.clone()))
    }

    /// Records MCP actions using the Session's existing scope and owner.
    pub fn record_scoped(&self, mut batch: WriteBatch) -> KnoxResult<WriteReceipt> {
        let _guard = self
            .session_operations
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if let Some(id) = &batch.session_id {
            let session = self.session_for(id, &batch.actor, batch.project_id.as_ref())?;
            if !session.is_open {
                return Err(KnoxError::SessionClosed(id.0.clone()));
            }
            batch.project_id = session.project_id;
            for action in &batch.actions {
                if action.session_id.as_ref().is_some_and(|value| value != id)
                    || action
                        .project_id
                        .as_ref()
                        .is_some_and(|value| Some(value) != batch.project_id.as_ref())
                {
                    return Err(KnoxError::CrossProject(
                        "An entry differs from the Session scope".into(),
                    ));
                }
            }
        } else if batch
            .actions
            .iter()
            .any(|action| action.session_id.is_some())
        {
            return Err(KnoxError::InvalidInput(
                "Specify session_id on the batch".into(),
            ));
        }
        self.record(batch)
    }

    pub fn handoff_scoped(
        &self,
        args: &Value,
        actor: &str,
    ) -> KnoxResult<(Session, HandoffDigest)> {
        let _guard = self
            .session_operations
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let id = session_argument(args, "session_id")
            .map(SessionId::from)
            .ok_or_else(|| KnoxError::InvalidInput("session_id is required".into()))?;
        let project = session_argument(args, "project").map(ProjectId::from);
        let session = self.session_for(&id, actor, project.as_ref())?;
        let budget = session_budget(args, crate::core::budget::DEFAULT_HANDOFF_BUDGET)?;
        let digest = self.handoff(&id, budget)?;
        Ok((session, digest))
    }

    /// Retrieves budgeted context matching `scope`.
    pub fn context(&self, scope: ContextScope, budget: usize) -> KnoxResult<ContextResult> {
        self.retrieve_context_and_emit("knox_context", scope, budget)
    }

    fn retrieve_context_and_emit(
        &self,
        tool: &str,
        scope: ContextScope,
        budget: usize,
    ) -> KnoxResult<ContextResult> {
        let start = Instant::now();
        let res = self.store.read_context(scope, budget);
        let (rows, read_tokens, avoided) = match &res {
            Ok(c) => {
                let files: Vec<String> = c
                    .actions
                    .iter()
                    .flat_map(|a| a.files.iter().cloned())
                    .collect();
                (
                    c.actions.len(),
                    c.budget_used,
                    estimate_avoided_file_tokens(&files),
                )
            }
            Err(_) => (0, 0, 0),
        };
        self.emit(ToolEvent {
            tool: tool.to_string(),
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
        let files = req.files.clone();
        let res = self.store.check_guardrails(req);
        let rows = res.as_ref().map(|r| r.violations.len()).unwrap_or(0);
        let avoided = if rows > 0 {
            estimate_avoided_file_tokens(&files)
        } else {
            0
        };
        self.emit(ToolEvent {
            tool: "knox_check".to_string(),
            session_id: None,
            latency_ms: start.elapsed().as_secs_f64() * 1000.0,
            rows_returned: rows,
            write_tokens: 0,
            read_tokens: 0,
            avoided_file_tokens_est: avoided,
            error: res.as_ref().err().map(ToString::to_string),
        });
        res
    }

    /// Traces causal ancestry or impact from `anchor` with bounded traversal options.
    pub fn trace(&self, anchor: TraceAnchor, opts: TraceOpts) -> KnoxResult<TraceResult> {
        let start = Instant::now();
        let anchor_files: Vec<String> = match &anchor {
            TraceAnchor::FilePath(p) => vec![p.clone()],
            TraceAnchor::CodeSymbol { file_path, .. } => vec![file_path.clone()],
            _ => Vec::new(),
        };
        let res = self.store.trace(anchor, opts);
        let (rows, read_tokens, avoided) = match &res {
            Ok(t) => {
                let nodes = t
                    .chain
                    .as_ref()
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                let avoided = if nodes > 0 {
                    estimate_avoided_file_tokens(&anchor_files)
                } else {
                    0
                };
                (nodes, t.budget_used, avoided)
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
            avoided_file_tokens_est: 0,
            error: res.as_ref().err().map(ToString::to_string),
        });
        res
    }

    /// Answers a question strictly grounded in graph evidence while enforcing the egress gate.
    ///
    /// When a [`ModelRouter`] is attached and permitted by the egress gate, synthesizes a
    /// concise answer from the retrieved nodes; otherwise returns the grounded graph excerpt.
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
        let files: Vec<String> = ctx
            .actions
            .iter()
            .flat_map(|a| a.files.iter().cloned())
            .collect();
        let avoided = estimate_avoided_file_tokens(&files);
        let answer = self.synthesize_grounded_answer(question, &ctx);
        self.emit(ToolEvent {
            tool: "knox_ask".to_string(),
            session_id: None,
            latency_ms: start.elapsed().as_secs_f64() * 1000.0,
            rows_returned: ctx.actions.len(),
            write_tokens: 0,
            read_tokens: ctx.budget_used,
            avoided_file_tokens_est: avoided,
            error: None,
        });
        Ok(answer)
    }

    fn synthesize_grounded_answer(&self, question: &str, ctx: &ContextResult) -> GroundedAnswer {
        if ctx.actions.is_empty() {
            return GroundedAnswer {
                answer: INSUFFICIENT_GRAPH_EVIDENCE.to_string(),
                citations: Vec::new(),
                grounded: false,
                egress_used: false,
            };
        }
        let default_citations: Vec<String> = ctx.actions.iter().map(|a| a.id.0.clone()).collect();
        let excerpt = || GroundedAnswer {
            answer: format!(
                "Grounded in {} graph node(s):\n{}",
                ctx.actions.len(),
                ctx.markdown
            ),
            citations: default_citations.clone(),
            grounded: true,
            egress_used: false,
        };
        let Some(ref router) = self.model_router else {
            return excerpt();
        };
        if router.answering().is_none() {
            return excerpt();
        }
        let is_cloud = router.profile.kind == ModelProfileKind::Cloud;
        if is_cloud && !self.egress_enabled {
            tracing::debug!("Skipping cloud ModelRouter because egress gate is disabled");
            return excerpt();
        }
        let req = AskRequest {
            question: question.to_string(),
            file_path: None,
            project: None,
            strict_citations: true,
            history: Vec::new(),
            edges: Vec::new(),
            enable_thinking: None,
            attachments: Vec::new(),
        };
        match router.answer(&req, &ctx.actions) {
            Ok(resp) => {
                let citations: Vec<String> = if resp.citations.is_empty() {
                    default_citations
                } else {
                    resp.citations.into_iter().map(|c| c.action_id.0).collect()
                };
                GroundedAnswer {
                    answer: resp.answer,
                    citations,
                    grounded: resp.grounded,
                    egress_used: is_cloud && self.egress_enabled,
                }
            }
            Err(err) => {
                tracing::warn!(error = %err, "ModelRouter synthesis failed; returning grounded graph excerpt");
                excerpt()
            }
        }
    }

    /// Incrementally ingests transcript lines into project memory and records write telemetry.
    pub fn update(
        &self,
        transcript_path: Option<&Path>,
        project: Option<&str>,
        discover: bool,
        actor_override: Option<&str>,
    ) -> KnoxResult<UpdateReport> {
        let start = Instant::now();
        let res = crate::commands::update::cmd_update_store(
            self.store.as_ref(),
            transcript_path,
            project,
            discover,
            actor_override,
        );
        let (rows, write_tokens) = match &res {
            Ok(report) => (
                report.actions_imported,
                (report.markdown.len() / 4).max(report.actions_imported),
            ),
            Err(_) => (0, 0),
        };
        self.emit(ToolEvent {
            tool: "knox_update".to_string(),
            session_id: None,
            latency_ms: start.elapsed().as_secs_f64() * 1000.0,
            rows_returned: rows,
            write_tokens,
            read_tokens: 0,
            avoided_file_tokens_est: 0,
            error: res.as_ref().err().map(ToString::to_string),
        });
        res
    }

    /// Dispatches one of the 8 canonical MCP tools through this kernel.
    pub fn dispatch_tool(&self, name: &str, args: &Value, actor: &str) -> KnoxResult<Value> {
        if !args.is_null() && !args.is_object() {
            return Err(KnoxError::InvalidInput(
                "Tool arguments must be an object".into(),
            ));
        }
        let opt_str = |key: &str| {
            args.get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
        };
        let str_vec = |key: &str| -> Vec<String> {
            args.get(key)
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string)
                        .collect()
                })
                .unwrap_or_default()
        };

        match name {
            "knox_begin" => {
                let mut scoped_args = args.clone();
                if session_argument(args, "project").is_none() {
                    let workspace = session_argument(args, "workspace").unwrap_or(".");
                    if Path::new(workspace).is_dir()
                        && let Ok(checkout) =
                            crate::git::review::ReviewCheckout::discover(Path::new(workspace))
                    {
                        let project = crate::commands::review::local_project(
                            self.store.as_ref(),
                            &checkout,
                            None,
                        )?;
                        scoped_args["project"] = Value::String(project);
                    }
                }
                self.begin_session(
                    &scoped_args,
                    session_argument(args, "actor").unwrap_or(actor),
                    ".",
                )
            }
            "knox_context" => {
                let budget = args
                    .get("budget")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize)
                    .unwrap_or(1200);
                let mut files = str_vec("files");
                if let Some(path) = opt_str("file_path") {
                    files.push(path);
                }
                let scope = ContextScope {
                    project: opt_str("project"),
                    files,
                    symbols: str_vec("symbols"),
                    query: opt_str("query"),
                    cursor: opt_str("cursor"),
                };
                let res = self.context(scope, budget)?;
                Ok(serde_json::to_value(res)?)
            }
            "knox_check" => {
                let check = GuardrailCheck {
                    project: opt_str("project"),
                    files: str_vec("files"),
                    symbols: str_vec("symbols"),
                    intent: opt_str("intent"),
                    strict: args.get("strict").and_then(Value::as_bool).unwrap_or(false),
                };
                use crate::git::review::ReviewMode;
                let mode = match session_argument(args, "mode") {
                    None | Some("files") => return Ok(serde_json::to_value(self.check(check)?)?),
                    Some("staged") => ReviewMode::Staged,
                    Some("worktree") => ReviewMode::Worktree,
                    Some(mode) => {
                        return Err(KnoxError::InvalidInput(format!(
                            "Unknown review mode: {mode}"
                        )));
                    }
                };
                if !check.files.is_empty() || !check.symbols.is_empty() {
                    return Err(KnoxError::InvalidInput(
                        "Use Git review mode or explicit files and symbols".into(),
                    ));
                }
                Ok(serde_json::to_value(
                    crate::commands::review::review_changes(
                        self.store.as_ref(),
                        &std::env::current_dir()?,
                        mode,
                        check,
                    )?,
                )?)
            }
            "knox_trace" => {
                let anchor = match (
                    opt_str("from"),
                    opt_str("to"),
                    opt_str("file_path"),
                    opt_str("symbol"),
                ) {
                    (Some(f), Some(t), _, _) => TraceAnchor::Path {
                        from: ActionId::from(f),
                        to: ActionId::from(t),
                    },
                    (_, _, Some(fp), Some(sym)) => TraceAnchor::CodeSymbol {
                        file_path: fp,
                        symbol: sym,
                    },
                    (Some(f), None, _, _) => TraceAnchor::Action(ActionId::from(f)),
                    (_, _, Some(fp), _) => TraceAnchor::FilePath(fp),
                    _ => TraceAnchor::FilePath(String::new()),
                };
                let mut opts = TraceOpts {
                    project: opt_str("project"),
                    ..TraceOpts::default()
                };
                if let Some(d) = args.get("depth").and_then(Value::as_u64) {
                    opts.depth = d as usize;
                }
                if let Some(m) = args.get("max_nodes").and_then(Value::as_u64) {
                    opts.max_nodes = m as usize;
                }
                if let Some(b) = args.get("budget").and_then(Value::as_u64) {
                    opts.budget = b as usize;
                }
                if let Some(dir) = opt_str("direction") {
                    opts.direction = dir;
                }
                Ok(serde_json::to_value(self.trace(anchor, opts)?)?)
            }
            "knox_ask" => {
                let question = opt_str("question").unwrap_or_default();
                let require_remote = args
                    .get("require_remote")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                Ok(serde_json::to_value(self.ask(&question, require_remote)?)?)
            }
            "knox_record" => {
                let session_id = opt_str("session_id").map(SessionId::from);
                let project_id = opt_str("project").map(ProjectId::from);
                let raw_entries: Vec<Value> = args
                    .get("entries")
                    .or_else(|| args.get("actions"))
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_else(|| vec![args.clone()]);
                let actions = raw_entries
                    .iter()
                    .map(|entry| {
                        let summary = entry
                            .get("summary")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string();
                        let action_type = entry
                            .get("action_type")
                            .or_else(|| entry.get("kind"))
                            .and_then(Value::as_str)
                            .unwrap_or("decision")
                            .to_string();
                        let rationale = entry
                            .get("rationale")
                            .or_else(|| entry.get("why"))
                            .and_then(Value::as_str)
                            .map(ToString::to_string);
                        let list = |k: &str| -> Vec<String> {
                            entry
                                .get(k)
                                .and_then(Value::as_array)
                                .map(|a| {
                                    a.iter()
                                        .filter_map(Value::as_str)
                                        .map(ToString::to_string)
                                        .collect()
                                })
                                .unwrap_or_default()
                        };
                        KnoxAction {
                            project_id: project_id.clone(),
                            session_id: session_id.clone(),
                            actor: entry
                                .get("actor")
                                .and_then(Value::as_str)
                                .unwrap_or(actor)
                                .to_string(),
                            action_type,
                            summary,
                            rationale,
                            files: list("files"),
                            symbols: list("symbols"),
                            tags: list("tags"),
                            ..Default::default()
                        }
                    })
                    .collect();
                let batch = WriteBatch {
                    project_id,
                    session_id,
                    actor: session_argument(args, "actor").unwrap_or(actor).to_string(),
                    actions,
                };
                Ok(serde_json::to_value(self.record_scoped(batch)?)?)
            }
            "knox_update" => {
                let transcript_path = opt_str("transcript_path");
                let path = transcript_path.as_deref().map(Path::new);
                let project = opt_str("project");
                let discover = args
                    .get("discover")
                    .and_then(Value::as_bool)
                    .unwrap_or(true);
                Ok(serde_json::to_value(self.update(
                    path,
                    project.as_deref(),
                    discover,
                    None,
                )?)?)
            }
            "knox_handoff" => {
                let owner = session_argument(args, "session_id")
                    .map(|id| self.store.get_session(&SessionId::from(id)))
                    .transpose()?
                    .flatten()
                    .map(|session| session.actor);
                let actor = session_argument(args, "actor")
                    .or(owner.as_deref())
                    .unwrap_or(actor);
                let (_, digest) = self.handoff_scoped(args, actor)?;
                Ok(serde_json::to_value(digest)?)
            }
            _ => Err(KnoxError::InvalidInput(format!(
                "Unknown Knox tool: {name}"
            ))),
        }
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

    #[test]
    fn test_estimate_avoided_file_tokens_rejects_traversal_and_outside_paths() {
        let workspace = tempfile::tempdir().expect("workspace");
        let outside = tempfile::tempdir().expect("outside");
        let inside_file = workspace.path().join("lib.rs");
        let outside_file = outside.path().join("secret.txt");
        std::fs::write(&inside_file, "a".repeat(400)).expect("write inside");
        std::fs::write(&outside_file, "b".repeat(800)).expect("write outside");

        let cwd = std::fs::canonicalize(workspace.path()).expect("canonical cwd");
        let refs = vec![
            "lib.rs".to_string(),
            "../outside/secret.txt".to_string(),
            outside_file.to_string_lossy().to_string(),
        ];
        assert_eq!(estimate_avoided_file_tokens_in(&refs, &cwd), 100);
    }

    #[test]
    fn test_kernel_ask_skips_cloud_router_when_egress_disabled() {
        use crate::models::profile::ModelProfile;

        let store = Arc::new(FakeStore::new());
        let ledger = Arc::new(InMemoryLedger::new());
        let mut cloud_profile = ModelProfile::off();
        cloud_profile.kind = ModelProfileKind::Cloud;
        cloud_profile.allow_cloud_egress = true;
        cloud_profile.endpoint = "https://127.0.0.1:1".to_string();
        let router = Arc::new(ModelRouter::from_profile(cloud_profile));
        assert!(router.answering().is_some());

        let kernel = KnoxKernel::new(store, ledger, "repo-cloud", false).with_model_router(router);
        kernel
            .record(WriteBatch {
                actor: "agent".to_string(),
                actions: vec![KnoxAction {
                    actor: "agent".to_string(),
                    action_type: "decision".to_string(),
                    summary: "Use TLS 1.3 for gateway".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();

        let answer = kernel.ask("TLS", false).unwrap();
        assert!(answer.grounded);
        assert!(!answer.egress_used);
        assert!(answer.answer.starts_with("Grounded in 1 graph node(s):"));
    }

    #[test]
    fn test_kernel_dispatch_tool_record_and_context_roundtrip() {
        let store = Arc::new(FakeStore::new());
        let ledger = Arc::new(InMemoryLedger::new());
        let kernel = KnoxKernel::new(store, ledger, "repo-a", false);

        let rec = kernel
            .dispatch_tool(
                "knox_record",
                &serde_json::json!({
                    "project": "demo",
                    "entries": [{
                        "kind": "decision",
                        "summary": "Adopt RelateDB via broker",
                        "files": ["src/broker/daemon.rs"]
                    }]
                }),
                "tester",
            )
            .unwrap();
        assert_eq!(rec["committed_ids"].as_array().unwrap().len(), 1);
        assert_eq!(rec["skipped_noise"], 0);

        let ctx = kernel
            .dispatch_tool(
                "knox_context",
                &serde_json::json!({ "project": "demo", "budget": 500 }),
                "tester",
            )
            .unwrap();
        assert!(ctx["markdown"].as_str().unwrap_or("").contains("RelateDB"));

        assert!(
            kernel
                .dispatch_tool("knox_nonexistent", &serde_json::json!({}), "tester")
                .is_err()
        );
    }
}
