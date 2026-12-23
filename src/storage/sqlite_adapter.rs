use std::sync::{Arc, Mutex};

use crate::commands::context::{ContextParams, cmd_context};
use crate::commands::guardrails::{CheckGuardrailsParams, cmd_check_guardrails};
use crate::commands::handoff::{HandoffParams, cmd_handoff};
use crate::commands::trace::{TraceParams, cmd_trace};
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::{ActionId, SessionId};
use crate::core::types::{KnoxAction, QueryFilter, TraceResult};
use crate::storage::db::{KnoxDb, StorageStats};
use crate::storage::guards::{is_noise_action, validate_action_write};
use crate::storage::nodes::insert_action_conn;
use crate::storage::store::{
    CodeDelta, ContextResult, ContextScope, GuardrailCheck, GuardrailReport, HandoffDigest,
    ImportReceipt, KnoxStore, TraceAnchor, TraceOpts, WriteBatch, WriteReceipt,
};

pub struct SqliteAdapter {
    db: Arc<Mutex<KnoxDb>>,
    read_only_migration_mode: bool,
}

impl SqliteAdapter {
    pub fn new(db: KnoxDb) -> Self {
        Self {
            db: Arc::new(Mutex::new(db)),
            read_only_migration_mode: false,
        }
    }

    pub fn from_shared(db: Arc<Mutex<KnoxDb>>) -> Self {
        Self {
            db,
            read_only_migration_mode: false,
        }
    }

    pub fn read_only(db: KnoxDb) -> Self {
        Self {
            db: Arc::new(Mutex::new(db)),
            read_only_migration_mode: true,
        }
    }

    pub fn with_db<T, F>(&self, f: F) -> KnoxResult<T>
    where
        F: FnOnce(&KnoxDb) -> KnoxResult<T>,
    {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        f(&guard)
    }
}

impl KnoxStore for SqliteAdapter {
    fn record_batch(&self, batch: WriteBatch) -> KnoxResult<WriteReceipt> {
        if self.read_only_migration_mode {
            return Err(KnoxError::InvalidInput(
                "SqliteAdapter is in read-only migration mode".to_string(),
            ));
        }
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        let mut receipt = WriteReceipt::default();
        let batch_session = batch.session_id;
        let batch_project = batch.project_id;
        let batch_actor = batch.actor;
        let actions = batch.actions;
        guard.with_tx(|conn| {
            for action in &actions {
                let mut action = action.clone();
                if is_noise_action(&action) {
                    receipt.skipped_noise += 1;
                    continue;
                }
                if let Err(err) = validate_action_write(&action) {
                    receipt.warnings.push(err.to_string());
                    continue;
                }
                if action.session_id.is_none() {
                    action.session_id = batch_session.clone();
                }
                if action.project_id.is_none() {
                    action.project_id = batch_project.clone();
                }
                if action.actor.trim().is_empty() {
                    action.actor = batch_actor.clone();
                }
                insert_action_conn(conn, &action)?;
                receipt.committed_ids.push(action.id);
            }
            Ok(())
        })?;
        Ok(receipt)
    }

    fn read_context(&self, scope: ContextScope, budget: usize) -> KnoxResult<ContextResult> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        let input = ContextParams {
            project: scope.project,
            files: scope.files,
            symbols: scope.symbols,
            query: scope.query,
            cursor: scope.cursor,
            budget: Some(budget),
            ..ContextParams::default()
        };
        let out = cmd_context(&guard, input)?;
        let actions = serde_json::from_value(out.results).map_err(|e| {
            crate::core::error::KnoxError::InvalidInput(format!(
                "Failed to decode SQLite read_context actions: {e}"
            ))
        })?;
        Ok(ContextResult {
            actions,
            markdown: out.markdown.unwrap_or_default(),
            budget_used: out.budget_used,
            truncated: out.truncated,
            next_cursor: out.next,
        })
    }

    fn trace(&self, anchor: TraceAnchor, opts: TraceOpts) -> KnoxResult<TraceResult> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        let input = match anchor {
            TraceAnchor::Action(id) => TraceParams {
                from: Some(id.0),
                to: None,
                file_path: None,
                depth: Some(opts.depth),
                max_nodes: Some(opts.max_nodes),
                direction: Some(opts.direction),
                budget: Some(opts.budget),
                project: opts.project,
                ..TraceParams::default()
            },
            TraceAnchor::Path { from, to } => TraceParams {
                from: Some(from.0),
                to: Some(to.0),
                file_path: None,
                depth: Some(opts.depth),
                max_nodes: Some(opts.max_nodes),
                direction: Some(opts.direction),
                budget: Some(opts.budget),
                project: opts.project,
                ..TraceParams::default()
            },
            TraceAnchor::FilePath(fp) => TraceParams {
                from: None,
                to: None,
                file_path: Some(fp),
                depth: Some(opts.depth),
                max_nodes: Some(opts.max_nodes),
                direction: Some(opts.direction),
                budget: Some(opts.budget),
                project: opts.project,
                ..TraceParams::default()
            },
            TraceAnchor::CodeSymbol { file_path, .. } => TraceParams {
                from: None,
                to: None,
                file_path: Some(file_path),
                depth: Some(opts.depth),
                max_nodes: Some(opts.max_nodes),
                direction: Some(opts.direction),
                budget: Some(opts.budget),
                project: opts.project,
                ..TraceParams::default()
            },
        };
        cmd_trace(&guard, input)
    }

    fn check_guardrails(&self, req: GuardrailCheck) -> KnoxResult<GuardrailReport> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        let input = CheckGuardrailsParams {
            project: req.project,
            files: req.files,
            symbols: req.symbols,
            proposed_action: req.intent,
            strict: Some(req.strict),
            format: None,
        };
        let out = cmd_check_guardrails(&guard, input)?;
        let violations = out
            .violations
            .iter()
            .map(|w| serde_json::to_value(w).unwrap_or(serde_json::Value::Null))
            .collect();
        Ok(GuardrailReport {
            passed: out.pass,
            violations,
            warnings: Vec::new(),
        })
    }

    fn import_code_graph(&self, _delta: CodeDelta) -> KnoxResult<ImportReceipt> {
        Err(KnoxError::InvalidInput(
            "Code graph import requires RelateAdapter (ADR-0001)".to_string(),
        ))
    }

    fn close_session(&self, session_id: &SessionId, budget: usize) -> KnoxResult<HandoffDigest> {
        if self.read_only_migration_mode {
            return Err(KnoxError::InvalidInput(
                "SqliteAdapter is in read-only migration mode".to_string(),
            ));
        }
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        let out = cmd_handoff(
            &guard,
            HandoffParams {
                session_id: session_id.0.clone(),
                budget: Some(budget),
            },
        )?;
        Ok(HandoffDigest {
            session_id: session_id.clone(),
            markdown: out.digest.markdown.unwrap_or_default(),
            budget_used: out.digest.budget_used,
            truncated: out.digest.truncated,
        })
    }

    fn get_action(&self, id: &ActionId) -> KnoxResult<Option<KnoxAction>> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        crate::storage::nodes::get_action(&guard, id)
    }

    fn query_actions(&self, filter: &QueryFilter) -> KnoxResult<Vec<KnoxAction>> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        Ok(crate::storage::queries::query_actions(&guard, filter)?.results)
    }

    fn list_projects(&self) -> KnoxResult<Vec<crate::core::types::Project>> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        crate::storage::nodes::list_projects(&guard)
    }

    fn get_project_egress(&self, project_id: &str) -> KnoxResult<bool> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        crate::storage::sessions::is_project_egress_allowed(&guard, project_id)
    }

    fn set_project_egress(&self, project_id: &str, allowed: bool) -> KnoxResult<()> {
        if self.read_only_migration_mode {
            return Err(crate::core::error::KnoxError::DatabaseBusy(
                "SqliteAdapter is in read-only migration mode".to_string(),
            ));
        }
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        crate::storage::sessions::set_project_egress(&guard, project_id, allowed)
    }

    fn list_sessions(&self, limit: usize) -> KnoxResult<Vec<crate::core::types::Session>> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        crate::storage::sessions::list_recent_sessions(&guard, limit)
    }

    fn integrity_check(&self) -> KnoxResult<bool> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .integrity_check()
            .map(|res| res.eq_ignore_ascii_case("ok"))
    }

    fn get_action_deltas(
        &self,
        action_id: &ActionId,
    ) -> KnoxResult<Vec<crate::core::types::ActionDelta>> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        crate::storage::nodes::get_deltas_by_action(&guard, action_id)
    }

    fn end_session(&self, session_id: &SessionId) -> KnoxResult<crate::core::types::Session> {
        if self.read_only_migration_mode {
            return Err(KnoxError::InvalidInput(
                "SqliteAdapter is in read-only migration mode".to_string(),
            ));
        }
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        crate::storage::sessions::end_session(&guard, session_id)
    }

    fn resolve_doubt(&self, doubt_id: &ActionId, note: &str) -> KnoxResult<bool> {
        if self.read_only_migration_mode {
            return Err(KnoxError::InvalidInput(
                "SqliteAdapter is in read-only migration mode".to_string(),
            ));
        }
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        if crate::storage::nodes::get_action(&guard, doubt_id)?.is_none() {
            return Ok(false);
        }
        crate::storage::nodes::resolve_doubt(&guard, doubt_id, note, None)?;
        Ok(true)
    }

    fn put_embedding(&self, action_id: &ActionId, vector: &[f32]) -> KnoxResult<()> {
        if self.read_only_migration_mode {
            return Err(KnoxError::InvalidInput(
                "SqliteAdapter is in read-only migration mode".to_string(),
            ));
        }
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        crate::storage::embeddings::insert_embedding(&guard, action_id, vector, "default")?;
        Ok(())
    }

    fn vector_search(&self, vector: &[f32], limit: usize) -> KnoxResult<Vec<(ActionId, f32)>> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        crate::storage::embeddings::find_similar_actions(&guard, None, vector, limit, 0.0)
    }

    fn health(&self) -> KnoxResult<StorageStats> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        guard.get_storage_stats(guard.path())
    }
}
