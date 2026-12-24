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

    fn indexed_code_files(&self, project: &str) -> KnoxResult<Vec<crate::storage::store::IndexedCodeFile>> {
        use crate::core::profile::{ProfileId, ProfilePaths};
        use crate::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};

        let profile = self.with_db(|db| Ok(db.path().map(ProfileId::from_db_path)))?;
        let Some(profile) = profile else { return Ok(Vec::new()); };
        let paths = ProfilePaths::resolve(profile);
        if !paths.store_dir.is_dir() { return Ok(Vec::new()); }
        // The Code Layer lives in RelateDB even when the Decision Layer uses SQLite.
        RelateAdapter::open(RelateConfig::new(paths.store_dir, OpenMode::Follow))?
            .indexed_code_files(project)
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
                actor: None,
                project: None,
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

    /// Expands a neighborhood across SQLite `edges` rows.
    ///
    /// Note: per ADR-0001, SQLite stores `Action` records only (Code Layer node payloads live in
    /// Relate). When `include_all_edges` is `true`, all edge rows including bridge/code edge types
    /// are still returned with their `category` and `provenance` tags.
    fn expand_neighborhood(
        &self,
        seeds: &[ActionId],
        max_hops: usize,
        max_nodes: usize,
        direction: &str,
        include_all_edges: bool,
    ) -> KnoxResult<crate::storage::store::NeighborhoodResult> {
        use crate::storage::store::{HopEdge, NeighborhoodResult, classify_edge_category};
        use std::collections::{HashMap, HashSet, VecDeque};

        if seeds.is_empty() || max_nodes == 0 {
            return Ok(NeighborhoodResult::default());
        }

        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        let conn = guard.conn();
        let dir_lc = direction.to_ascii_lowercase();
        let allow_in = matches!(dir_lc.as_str(), "in" | "incoming" | "ancestors" | "up" | "both");
        let allow_out = matches!(
            dir_lc.as_str(),
            "out" | "outgoing" | "descendants" | "impact" | "down" | "both"
        );
        let allow_in = if !allow_in && !allow_out { true } else { allow_in };
        let allow_out = if !allow_in && !allow_out { true } else { allow_out };

        let mut visited: HashSet<String> = HashSet::new();
        let mut distances: HashMap<String, usize> = HashMap::new();
        let mut seen_edges: HashSet<(String, String, String)> = HashSet::new();
        let mut edges: Vec<HopEdge> = Vec::new();
        let mut queue: VecDeque<(String, usize)> = VecDeque::new();
        let mut truncated = false;

        for seed in seeds {
            if visited.insert(seed.0.clone()) {
                distances.insert(seed.0.clone(), 0);
                queue.push_back((seed.0.clone(), 0));
            }
        }

        let sql_all = "SELECT from_action_id, to_id, edge_type, provenance FROM edges WHERE from_action_id = ?1 OR to_id = ?1";
        let sql_causal = "SELECT from_action_id, to_id, edge_type, provenance FROM edges WHERE (from_action_id = ?1 OR to_id = ?1) AND edge_type IN ('caused_by', 'supersedes', 'implements', 'depends_on', 'verifies', 'reverts', 'resolves')";
        let mut stmt = conn.prepare(if include_all_edges {
            sql_all
        } else {
            sql_causal
        })?;

        while let Some((curr_id, depth)) = queue.pop_front() {
            if depth >= max_hops {
                continue;
            }
            let rows: Vec<(String, String, String, Option<String>)> = stmt
                .query_map([curr_id.as_str()], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })?
                .filter_map(Result::ok)
                .collect();

            for (from_id, to_id, edge_type, provenance) in rows {
                let is_out = from_id == curr_id;
                if (is_out && !allow_out) || (!is_out && !allow_in) {
                    continue;
                }
                let next_id = if is_out { to_id.clone() } else { from_id.clone() };
                let ekey = (from_id.clone(), to_id.clone(), edge_type.clone());
                if seen_edges.insert(ekey) {
                    edges.push(HopEdge {
                        from_id,
                        to_id,
                        category: classify_edge_category(&edge_type).to_string(),
                        edge_type,
                        provenance,
                    });
                }
                if visited.insert(next_id.clone()) {
                    if visited.len() > max_nodes {
                        truncated = true;
                        break;
                    }
                    distances.insert(next_id.clone(), depth + 1);
                    queue.push_back((next_id, depth + 1));
                }
            }
            if truncated {
                break;
            }
        }

        let ids: Vec<ActionId> = visited.into_iter().map(ActionId::from).collect();
        let actions = crate::storage::queries::get_actions_by_ids(&guard, &ids)?;

        Ok(NeighborhoodResult {
            actions,
            edges,
            distances,
            truncated,
        })
    }

    fn health(&self) -> KnoxResult<StorageStats> {
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        guard.get_storage_stats(guard.path())
    }
}
