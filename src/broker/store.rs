//! Deep `KnoxStore` wrapper pairing lock-free `OpenMode::Follow` reads with
//! single-writer brokered mutations (`ADR-0001`).

use std::collections::HashSet;
use std::path::PathBuf;

use crate::broker::client::BrokerClient;
use crate::core::error::KnoxResult;
use crate::core::ids::{ActionId, ProjectId, SessionId};
use crate::core::profile::ProfilePaths;
use crate::core::types::{ActionDelta, KnoxAction, Project, QueryFilter, Session, TraceResult};
use crate::storage::db::StorageStats;
use crate::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};
use crate::storage::store::{
    CodeDelta, CodeLayerSnapshot, ContextResult, ContextScope, GuardrailCheck, GuardrailReport,
    HandoffDigest, ImportReceipt, KnoxStore, TraceAnchor, TraceOpts, WriteBatch, WriteReceipt,
};

/// Hybrid `KnoxStore` that reads directly via `OpenMode::Follow` and routes all
/// mutations through the single-writer [`BrokerClient`].
pub struct BrokeredRelateStore {
    paths: ProfilePaths,
    reader: RelateAdapter,
    auto_spawn: bool,
    spawn_bin: Option<PathBuf>,
    principal: Option<String>,
}

impl BrokeredRelateStore {
    /// Opens a profile using `OpenMode::Follow` for reads and auto-spawning broker writes.
    pub fn open(paths: ProfilePaths) -> KnoxResult<Self> {
        paths.ensure_dirs()?;
        let mut config = RelateConfig::new(&paths.store_dir, OpenMode::Follow);
        config.overlay_dir = paths.org_overlay_dir.clone();
        let reader = RelateAdapter::open(config)?;
        Ok(Self {
            paths,
            reader,
            auto_spawn: true,
            spawn_bin: None,
            principal: None,
        })
    }

    /// Opens a profile that connects only to an already-running broker (never auto-spawns).
    pub fn open_without_spawn(paths: ProfilePaths) -> KnoxResult<Self> {
        let mut store = Self::open(paths)?;
        store.auto_spawn = false;
        Ok(store)
    }

    /// Overrides the executable path used when auto-spawning `knox broker`.
    pub fn with_spawn_bin(mut self, bin: impl Into<PathBuf>) -> Self {
        self.spawn_bin = Some(bin.into());
        self
    }

    /// Sets the author principal attached to outgoing brokered writes.
    pub fn with_principal(mut self, principal: impl Into<String>) -> Self {
        let p = principal.into();
        self.reader.set_principal(p.clone());
        self.principal = Some(p);
        self
    }

    /// Returns the resolved [`ProfilePaths`] backing this store.
    pub fn paths(&self) -> &ProfilePaths {
        &self.paths
    }

    /// Exports a bounded snapshot of Code Layer nodes and cross-layer bridge edges lock-free.
    pub fn export_code_layer_snapshot(&self, max_nodes: usize) -> KnoxResult<CodeLayerSnapshot> {
        self.reader.export_code_layer_snapshot(max_nodes)
    }

    fn writer(&self) -> KnoxResult<BrokerClient> {
        if self.auto_spawn {
            BrokerClient::connect_or_spawn(&self.paths, self.spawn_bin.as_deref())
        } else {
            BrokerClient::connect(&self.paths)
        }
    }
}

impl KnoxStore for BrokeredRelateStore {
    fn record_batch(&self, mut batch: WriteBatch) -> KnoxResult<WriteReceipt> {
        if batch.actor.trim().is_empty()
            && let Some(ref p) = self.principal
        {
            batch.actor = p.clone();
        }
        self.writer()?.record_batch(batch)
    }

    fn read_context(&self, scope: ContextScope, budget: usize) -> KnoxResult<ContextResult> {
        self.reader.read_context(scope, budget)
    }

    fn trace(&self, anchor: TraceAnchor, opts: TraceOpts) -> KnoxResult<TraceResult> {
        self.reader.trace(anchor, opts)
    }

    fn check_guardrails(&self, req: GuardrailCheck) -> KnoxResult<GuardrailReport> {
        self.reader.check_guardrails(req)
    }

    fn import_code_graph(&self, delta: CodeDelta) -> KnoxResult<ImportReceipt> {
        self.writer()?.import_code_graph(delta)
    }

    fn active_code_keys(&self) -> KnoxResult<HashSet<String>> {
        self.reader.active_code_keys()
    }

    fn indexed_code_files(
        &self,
        project: &str,
    ) -> KnoxResult<Vec<crate::storage::store::IndexedCodeFile>> {
        self.reader.indexed_code_files(project)
    }

    fn close_session(&self, session_id: &SessionId, budget: usize) -> KnoxResult<HandoffDigest> {
        self.writer()?.close_session(session_id.clone(), budget)
    }

    fn get_action(&self, id: &ActionId) -> KnoxResult<Option<KnoxAction>> {
        self.reader.get_action(id)
    }

    fn query_actions(&self, filter: &QueryFilter) -> KnoxResult<Vec<KnoxAction>> {
        self.reader.query_actions(filter)
    }

    fn supersede(&self, old_id: &ActionId, new_id: &ActionId) -> KnoxResult<()> {
        self.writer()?.supersede(old_id.clone(), new_id.clone())
    }

    fn update_action(&self, action: &KnoxAction) -> KnoxResult<()> {
        let mut owned = action.clone();
        if owned.actor.trim().is_empty()
            && let Some(ref p) = self.principal
        {
            owned.actor = p.clone();
        }
        self.writer()?.update_action(owned)
    }

    fn list_projects(&self) -> KnoxResult<Vec<Project>> {
        self.reader.list_projects()
    }

    fn upsert_project(&self, project: &Project) -> KnoxResult<()> {
        self.writer()?.upsert_project(project.clone())
    }

    fn get_project_egress(&self, project_id: &str) -> KnoxResult<bool> {
        self.reader.get_project_egress(project_id)
    }

    fn set_project_egress(&self, project_id: &str, allowed: bool) -> KnoxResult<()> {
        self.writer()?
            .set_project_egress(project_id.to_string(), allowed)
    }

    fn start_session(
        &self,
        session_id: &SessionId,
        actor: &str,
        project_id: Option<&ProjectId>,
    ) -> KnoxResult<()> {
        let resolved_actor = if actor.trim().is_empty() {
            self.principal.as_deref().unwrap_or(actor)
        } else {
            actor
        };
        self.writer()?.start_session(
            session_id.clone(),
            resolved_actor.to_string(),
            project_id.cloned(),
        )
    }

    fn list_sessions(&self, limit: usize) -> KnoxResult<Vec<Session>> {
        self.reader.list_sessions(limit)
    }

    fn link_actions(&self, from: &ActionId, to: &ActionId, edge_type: &str) -> KnoxResult<()> {
        self.writer()?
            .link_actions(from.clone(), to.clone(), edge_type.to_string())
    }

    fn integrity_check(&self) -> KnoxResult<bool> {
        self.reader.integrity_check()
    }

    fn get_action_deltas(&self, action_id: &ActionId) -> KnoxResult<Vec<ActionDelta>> {
        self.reader.get_action_deltas(action_id)
    }

    fn end_session(&self, session_id: &SessionId) -> KnoxResult<Session> {
        self.writer()?.end_session(session_id.clone())
    }

    fn resolve_doubt(&self, doubt_id: &ActionId, note: &str) -> KnoxResult<bool> {
        self.writer()?
            .resolve_doubt(doubt_id.clone(), note.to_string())
    }

    fn check_idempotency(&self, key: &str) -> KnoxResult<Option<String>> {
        self.reader.check_idempotency(key)
    }

    fn record_idempotency(
        &self,
        key: &str,
        payload_hash: &str,
        response_json: &str,
    ) -> KnoxResult<()> {
        self.writer()?.record_idempotency(
            key.to_string(),
            payload_hash.to_string(),
            response_json.to_string(),
        )
    }

    fn put_embedding(&self, action_id: &ActionId, vector: &[f32]) -> KnoxResult<()> {
        self.writer()?
            .put_embedding(action_id.clone(), vector.to_vec())
    }

    fn vector_search(&self, vector: &[f32], limit: usize) -> KnoxResult<Vec<(ActionId, f32)>> {
        self.reader.vector_search(vector, limit)
    }

    fn health(&self) -> KnoxResult<StorageStats> {
        self.reader.health()
    }

    fn compact(&self) -> KnoxResult<u64> {
        self.writer()?.compact()
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::time::{Duration, Instant};

    use super::*;
    use crate::broker::daemon::BrokerDaemon;
    use crate::broker::{BrokerResponse, BrokerState};
    use crate::core::profile::ProfileId;
    use crate::core::types::KnoxAction;

    #[test]
    fn test_brokered_store_reads_live_broker_writes() {
        let dir = tempfile::tempdir().unwrap();
        let paths = ProfilePaths::resolve_under(
            dir.path().to_path_buf(),
            ProfileId::sanitize("brokered-store-test"),
            None,
        );
        let daemon = BrokerDaemon::open(paths.clone(), Some(Duration::from_secs(10))).unwrap();
        let handle = std::thread::spawn(move || daemon.serve().unwrap());

        for _ in 0..50 {
            if paths.broker_state_path.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        let store = BrokeredRelateStore::open_without_spawn(paths.clone()).unwrap();
        let receipt = store
            .record_batch(WriteBatch {
                actor: "agent".to_string(),
                actions: vec![KnoxAction {
                    actor: "agent".to_string(),
                    action_type: "decision".to_string(),
                    summary: "Brokered live visibility check".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(receipt.committed_ids.len(), 1);

        let mut ctx = store.read_context(ContextScope::default(), 800).unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        while ctx.actions.is_empty() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
            ctx = store.read_context(ContextScope::default(), 800).unwrap();
        }
        assert_eq!(ctx.actions.len(), 1);
        assert!(ctx.markdown.contains("Brokered live visibility check"));

        assert!(matches!(
            BrokerClient::connect(&paths).unwrap().shutdown().unwrap(),
            BrokerResponse::ShuttingDown
        ));
        handle.join().unwrap();
    }

    #[test]
    fn test_stale_broker_state_returns_error_when_spawn_disabled() {
        let dir = tempfile::tempdir().unwrap();
        let paths = ProfilePaths::resolve_under(
            dir.path().to_path_buf(),
            ProfileId::sanitize("stale-broker-test"),
            None,
        );
        paths.ensure_dirs().unwrap();
        let stale = BrokerState {
            profile_id: paths.id.as_str().to_string(),
            pid: 999_999,
            addr: "127.0.0.1:1".to_string(),
            started_at: "2026-01-01T00:00:00Z".to_string(),
            auth_token: None,
        };
        fs::write(
            &paths.broker_state_path,
            serde_json::to_string(&stale).unwrap(),
        )
        .unwrap();

        let store = BrokeredRelateStore::open_without_spawn(paths).unwrap();
        assert!(store.record_batch(WriteBatch::default()).is_err());
    }
}
