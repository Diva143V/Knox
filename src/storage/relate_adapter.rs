//! RelateDB-backed implementation of [`KnoxStore`] (`ADR-0001`).
//!
//! Uses the embedded [`relate`] 1.7.0 OpenCypher graph engine with Parquet
//! directory snapshots, native write-ahead logging, `OpenMode::Follow` live WAL
//! tailing, single-writer lease locking, and Cypher schema constraints/indexes
//! from [`crate::storage::schema_cypher`].

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::relate_adapter_trace::{
    empty_trace_result, trace_action_lineage, trace_code_target, trace_shortest_path,
};
use super::relate_cypher::{
    dir_size_bytes, escape_cypher_lit, map_relate_err, matches_word_boundary, normalize_path,
    params, provenance_str, query_code_keys, query_count, query_string_set, s_val,
    sanitize_code_rel_type, sanitize_rel_type, val_as_str, val_as_string_vec,
};
use chrono::{DateTime, Utc};
use relate::{
    Connection, Database, OpenMode as RelateOpenMode, OpenOptions, SnapshotCodecKind,
    Value as RelateValue,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::core::budget::estimate_tokens;
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::{ActionId, SessionId};
use crate::core::types::{KnoxAction, TraceResult};
use crate::storage::db::StorageStats;
use crate::storage::guards::{
    DEFAULT_LOGICAL_GRAPH_SIZE_LIMIT_BYTES, is_noise_action, validate_action_write,
    validate_bitemporal_close, validate_edge_targets,
};
use crate::storage::schema_cypher::{CYPHER_CONSTRAINTS, CYPHER_INDEXES, action_labels};
use crate::storage::store::{
    BridgeLayerEdge, CodeDelta, CodeLayerEdge, CodeLayerFile, CodeLayerSnapshot, CodeLayerSymbol,
    ContextResult, ContextScope, GuardrailCheck, GuardrailReport, HandoffDigest, ImportReceipt,
    KnoxStore, Provenance, TraceAnchor, TraceOpts, WriteBatch, WriteReceipt,
};

/// Access mode for opening a [`RelateAdapter`] store directory.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OpenMode {
    /// Single-writer owner holding RelateDB's exclusive writer lease.
    ReadWrite,
    /// Lock-free read-only WAL follower.
    Follow,
}

/// Configuration options for opening a [`RelateAdapter`] profile directory.
#[derive(Clone, Debug)]
pub struct RelateConfig {
    pub store_dir: PathBuf,
    pub mode: OpenMode,
    pub principal: Option<String>,
    pub logical_graph_size_limit_bytes: u64,
    pub overlay_dir: Option<PathBuf>,
}

impl RelateConfig {
    /// Creates a configuration targeting `store_dir` in `mode` with default RAM limits.
    pub fn new(store_dir: impl Into<PathBuf>, mode: OpenMode) -> Self {
        Self {
            store_dir: store_dir.into(),
            mode,
            principal: None,
            logical_graph_size_limit_bytes: DEFAULT_LOGICAL_GRAPH_SIZE_LIMIT_BYTES,
            overlay_dir: None,
        }
    }

    /// Sets the author principal attached to subsequent writes and connections.
    pub fn with_principal(mut self, principal: impl Into<String>) -> Self {
        self.principal = Some(principal.into());
        self
    }

    /// Mounts a read-only organization guardrail/decision overlay directory.
    pub fn with_overlay(mut self, overlay_dir: impl Into<PathBuf>) -> Self {
        self.overlay_dir = Some(overlay_dir.into());
        self
    }
}

/// Guardrail rule record migrated from SQLite `guardrail_rules`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MigratedGuardrail {
    pub id: String,
    pub action_id: String,
    pub pattern_kind: String,
    pub pattern: String,
    pub severity: String,
    pub active: bool,
}

/// Action payload paired with `(is_closed, normalized_files, symbols)`.
type ActionWithMeta = (KnoxAction, bool, Vec<String>, Vec<String>);

/// Real RelateDB (OpenCypher + Parquet directory + WAL) implementation of [`KnoxStore`].
pub struct RelateAdapter {
    config: RelateConfig,
    /// Held inside a `Mutex<Option<Database>>` so a `Follow` handle opened on a
    /// not-yet-initialized directory lazily attaches once the writer creates it.
    db: Mutex<Option<Database>>,
    /// Optional read-only organization overlay opened alongside the local store.
    overlay_db: Mutex<Option<Database>>,
}

impl RelateAdapter {
    /// Opens a RelateDB Parquet directory store in `config.mode`.
    ///
    /// In [`OpenMode::ReadWrite`], acquires RelateDB's exclusive writer lease
    /// (mapping `Error::Locked` to [`KnoxError::DatabaseBusy`]) and applies schema
    /// constraints/indexes from [`crate::storage::schema_cypher`].
    pub fn open(config: RelateConfig) -> KnoxResult<Self> {
        fs::create_dir_all(&config.store_dir)?;
        let db = match config.mode {
            OpenMode::ReadWrite => {
                let opened = open_relate_db(&config.store_dir, RelateOpenMode::Writable, &config)?;
                apply_schema_ddl(&opened, config.principal.as_deref())?;
                Some(opened)
            }
            OpenMode::Follow => try_open_follow(&config.store_dir, &config)?,
        };
        let overlay_db = match config.overlay_dir.as_deref() {
            Some(dir) if dir.exists() => match open_relate_readonly(dir) {
                Ok(odb) => Some(odb),
                Err(err) => {
                    tracing::warn!(
                        overlay = %dir.display(),
                        error = %err,
                        "Failed to open optional RelateDB org overlay"
                    );
                    None
                }
            },
            _ => None,
        };
        Ok(Self {
            config,
            db: Mutex::new(db),
            overlay_db: Mutex::new(overlay_db),
        })
    }

    /// Updates the author principal applied to subsequent writes and connections.
    pub fn set_principal(&mut self, principal: impl Into<String>) {
        self.config.principal = Some(principal.into());
    }

    /// Returns the open mode (`ReadWrite` or `Follow`) of this adapter.
    pub fn mode(&self) -> OpenMode {
        self.config.mode
    }

    /// Returns the backing Parquet store directory path.
    pub fn store_dir(&self) -> &Path {
        &self.config.store_dir
    }

    /// Returns RelateDB's WAL directory path (`<store_dir>/wal`).
    pub fn wal_path(&self) -> PathBuf {
        self.config.store_dir.join("wal")
    }

    fn ensure_writable(&self) -> KnoxResult<()> {
        if self.config.mode != OpenMode::ReadWrite {
            return Err(KnoxError::DatabaseBusy(
                "RelateAdapter is opened in OpenMode::Follow (read-only); send mutations to knox broker"
                    .to_string(),
            ));
        }
        Ok(())
    }

    fn with_conn<T, F>(&self, f: F) -> KnoxResult<T>
    where
        F: FnOnce(&mut Connection) -> KnoxResult<T>,
    {
        let mut guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        if guard.is_none() && self.config.mode == OpenMode::Follow {
            *guard = try_open_follow(&self.config.store_dir, &self.config)?;
        }
        let Some(ref db) = *guard else {
            return Err(KnoxError::Database(
                "RelateDB follow store has not been initialized by a writer yet".to_string(),
            ));
        };
        let mut conn = db.connect().map_err(map_relate_err)?;
        conn.set_principal(self.config.principal.as_deref());
        f(&mut conn)
    }

    fn with_conn_if_open<T, F>(&self, default: T, f: F) -> KnoxResult<T>
    where
        F: FnOnce(&mut Connection) -> KnoxResult<T>,
    {
        let mut guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        if guard.is_none() && self.config.mode == OpenMode::Follow {
            *guard = try_open_follow(&self.config.store_dir, &self.config)?;
        }
        let Some(ref db) = *guard else {
            return Ok(default);
        };
        let mut conn = db.connect().map_err(map_relate_err)?;
        conn.set_principal(self.config.principal.as_deref());
        f(&mut conn)
    }

    fn with_overlay_actions(&self) -> Vec<ActionWithMeta> {
        let Some(ref overlay_dir) = self.config.overlay_dir else {
            return Vec::new();
        };
        let mut guard = self.overlay_db.lock().unwrap_or_else(|p| p.into_inner());
        if guard.is_none()
            && overlay_dir.exists()
            && let Ok(odb) = open_relate_readonly(overlay_dir)
        {
            *guard = Some(odb);
        }
        let Some(ref odb) = *guard else {
            return Vec::new();
        };
        let Ok(mut conn) = odb.connect() else {
            return Vec::new();
        };
        load_actions_with_meta(&mut conn).unwrap_or_default()
    }

    /// Marks `old_id` as superseded by `new_id` with a validated bi-temporal close timestamp.
    pub fn supersede(&self, old_id: &ActionId, new_id: &ActionId) -> KnoxResult<()> {
        self.ensure_writable()?;
        self.with_conn(|conn| {
            let res = conn
                .query_with_params(
                    "MATCH (a:Action {id: $id}) RETURN a.valid_from AS vf",
                    params(&[("id", s_val(&old_id.0))]),
                )
                .map_err(map_relate_err)?;
            let Some(row) = res.rows.first() else {
                return Err(KnoxError::ActionNotFound(old_id.0.clone()));
            };
            let vf = row
                .first()
                .and_then(val_as_str)
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|d| d.with_timezone(&Utc))
                .unwrap_or_else(Utc::now);
            let now = Utc::now();
            validate_bitemporal_close(vf, now)?;
            conn.begin().map_err(map_relate_err)?;
            let op = (|| -> KnoxResult<()> {
                conn.query_with_params(
                    "MATCH (old:Action {id: $old_id}) \
                     SET old.closed_at = $closed_at, old.is_current = false, old.superseded_by = $new_id",
                    params(&[
                        ("old_id", s_val(&old_id.0)),
                        ("closed_at", s_val(&now.to_rfc3339())),
                        ("new_id", s_val(&new_id.0)),
                    ]),
                )
                .map_err(map_relate_err)?;
                conn.query_with_params(
                    "MATCH (new:Action {id: $new_id}), (old:Action {id: $old_id}) \
                     MERGE (new)-[:SUPERSEDES]->(old)",
                    params(&[("new_id", s_val(&new_id.0)), ("old_id", s_val(&old_id.0))]),
                )
                .map_err(map_relate_err)?;
                Ok(())
            })();
            finish_txn(conn, op)
        })
    }

    /// Persists a batch of actions along with explicit file and symbol link maps.
    pub fn record_with_links(
        &self,
        batch: WriteBatch,
        files_by_action: &HashMap<String, Vec<String>>,
        symbols_by_action: &HashMap<String, Vec<String>>,
    ) -> KnoxResult<WriteReceipt> {
        self.ensure_writable()?;
        let default_author = self
            .config
            .principal
            .clone()
            .unwrap_or_else(|| batch.actor.clone());
        let session_default = batch.session_id.clone();

        let mut receipt = WriteReceipt::default();
        let mut to_write: Vec<(KnoxAction, String, Vec<String>, Vec<String>)> = Vec::new();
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
                action.session_id = session_default.clone();
            }
            let id = action.id.clone();
            let files: Vec<String> = files_by_action
                .get(&id.0)
                .cloned()
                .unwrap_or_else(|| action.files.clone())
                .into_iter()
                .map(|f| normalize_path(&f))
                .collect();
            let syms: Vec<String> = symbols_by_action
                .get(&id.0)
                .cloned()
                .unwrap_or_else(|| action.symbols.clone());
            to_write.push((action, default_author.clone(), files, syms));
            receipt.committed_ids.push(id);
        }

        if to_write.is_empty() {
            return Ok(receipt);
        }

        self.with_conn(|conn| {
            conn.begin().map_err(map_relate_err)?;
            let op = (|| -> KnoxResult<()> {
                for (action, author, files, syms) in &to_write {
                    upsert_action_cypher(conn, action, author, files, syms)?;
                }
                Ok(())
            })();
            finish_txn(conn, op)
        })?;
        Ok(receipt)
    }

    /// Returns all known actions sorted chronologically.
    pub fn export_snapshot_actions(&self) -> KnoxResult<Vec<KnoxAction>> {
        self.with_conn_if_open(Vec::new(), |conn| {
            let mut rows = load_actions_with_meta(conn)?;
            rows.sort_by_key(|(a, _, _, _)| a.timestamp);
            Ok(rows.into_iter().map(|(a, _, _, _)| a).collect())
        })
    }

    /// Records migrated causal edges, closed sessions, and guardrail rules from a SQLite snapshot.
    pub fn record_migration_extras(
        &self,
        edges: Vec<(String, String, String)>,
        closed_sessions: Vec<(String, DateTime<Utc>)>,
        guardrails: Vec<MigratedGuardrail>,
    ) -> KnoxResult<(usize, usize, usize)> {
        self.ensure_writable()?;
        self.with_conn(|conn| {
            let known_actions = query_string_set(conn, "MATCH (a:Action) RETURN a.id")?;
            let known_code = query_code_keys(conn, false)?;
            let has_known_nodes = !known_actions.is_empty() || !known_code.is_empty();

            conn.begin().map_err(map_relate_err)?;
            let op = (|| -> KnoxResult<(usize, usize, usize)> {
                let mut edge_count = 0usize;
                for (from_id, to_id, edge_type) in edges {
                    if has_known_nodes
                        && let Err(err) =
                            validate_edge_targets(&from_id, &to_id, &known_actions, &known_code)
                    {
                        tracing::warn!(
                            from_id = %from_id,
                            to_id = %to_id,
                            edge_type = %edge_type,
                            error = %err,
                            "Skipping migrated causal edge with invalid target"
                        );
                        continue;
                    }
                    let rel_type = sanitize_rel_type(&edge_type);
                    let cypher = format!(
                        "MATCH (a:Action {{id: $from_id}}), (b {{id: $to_id}}) \
                         MERGE (a)-[r:{rel_type}]->(b) SET r.edge_type = $edge_type"
                    );
                    conn.query_with_params(
                        &cypher,
                        params(&[
                            ("from_id", s_val(&from_id)),
                            ("to_id", s_val(&to_id)),
                            ("edge_type", s_val(&edge_type)),
                        ]),
                    )
                    .map_err(map_relate_err)?;
                    edge_count += 1;
                }

                let session_count = closed_sessions.len();
                for (sid, closed_at) in closed_sessions {
                    conn.query_with_params(
                        "MERGE (s:Session {id: $id}) SET s.closed_at = $closed_at",
                        params(&[
                            ("id", s_val(&sid)),
                            ("closed_at", s_val(&closed_at.to_rfc3339())),
                        ]),
                    )
                    .map_err(map_relate_err)?;
                }

                let guardrail_count = guardrails.len();
                for gr in guardrails {
                    conn.query_with_params(
                        "MERGE (g:GuardrailRule {id: $id}) \
                         SET g.action_id = $action_id, g.pattern_kind = $pattern_kind, \
                             g.pattern = $pattern, g.severity = $severity, g.active = $active",
                        params(&[
                            ("id", s_val(&gr.id)),
                            ("action_id", s_val(&gr.action_id)),
                            ("pattern_kind", s_val(&gr.pattern_kind)),
                            ("pattern", s_val(&gr.pattern)),
                            ("severity", s_val(&gr.severity)),
                            ("active", RelateValue::Bool(gr.active)),
                        ]),
                    )
                    .map_err(map_relate_err)?;
                }

                Ok((edge_count, session_count, guardrail_count))
            })();
            match op {
                Ok(counts) => {
                    conn.commit().map_err(map_relate_err)?;
                    Ok(counts)
                }
                Err(err) => {
                    if let Err(rb_err) = conn.rollback() {
                        tracing::warn!(error = %rb_err, "Rollback failed after migration extras error");
                    }
                    Err(err)
                }
            }
        })
    }

    /// Exports a bounded snapshot of Code Layer nodes, code edges, and bridge edges.
    pub fn export_code_layer_snapshot(&self, max_nodes: usize) -> KnoxResult<CodeLayerSnapshot> {
        let cap = max_nodes.clamp(1, 5000);
        self.with_conn_if_open(CodeLayerSnapshot::default(), |conn| {
            let file_res = conn
                .query(&format!(
                    "MATCH (f:CodeFile) RETURN f.path, f.subsystem, f.closed_at LIMIT {cap}"
                ))
                .map_err(map_relate_err)?;
            let mut files = Vec::with_capacity(file_res.rows.len());
            for row in file_res.rows {
                if let Some(path) = row.first().and_then(val_as_str) {
                    let sub = row
                        .get(1)
                        .and_then(val_as_str)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string);
                    let closed_at = row.get(2).and_then(val_as_str).map(ToString::to_string);
                    files.push(CodeLayerFile {
                        path: path.to_string(),
                        subsystem: sub,
                        closed_at,
                    });
                }
            }

            let sym_res = conn
                .query(&format!(
                    "MATCH (s:CodeSymbol) RETURN s.key, s.file_path, s.name, s.kind, s.subsystem, s.closed_at LIMIT {cap}"
                ))
                .map_err(map_relate_err)?;
            let mut symbols = Vec::with_capacity(sym_res.rows.len());
            for row in sym_res.rows {
                if let (Some(key), Some(fp), Some(name)) = (
                    row.first().and_then(val_as_str),
                    row.get(1).and_then(val_as_str),
                    row.get(2).and_then(val_as_str),
                ) {
                    let kind = row
                        .get(3)
                        .and_then(val_as_str)
                        .unwrap_or("symbol")
                        .to_string();
                    let sub = row
                        .get(4)
                        .and_then(val_as_str)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string);
                    let closed_at = row.get(5).and_then(val_as_str).map(ToString::to_string);
                    symbols.push(CodeLayerSymbol {
                        key: key.to_string(),
                        file_path: fp.to_string(),
                        name: name.to_string(),
                        kind,
                        subsystem: sub,
                        closed_at,
                    });
                }
            }

            let edge_res = conn
                .query(&format!(
                    "MATCH (a)-[r:CALLS|IMPORTS|IN_SUBSYSTEM]->(b) \
                     RETURN coalesce(a.key, a.path), coalesce(b.key, b.path), type(r), r.provenance \
                     LIMIT {}",
                    cap * 2
                ))
                .map_err(map_relate_err)?;
            let mut code_edges = Vec::with_capacity(edge_res.rows.len());
            for row in edge_res.rows {
                if let (Some(from_key), Some(to_key), Some(edge_type)) = (
                    row.first().and_then(val_as_str),
                    row.get(1).and_then(val_as_str),
                    row.get(2).and_then(val_as_str),
                ) {
                    let provenance = match row.get(3).and_then(val_as_str) {
                        Some("INFERRED") => Provenance::Inferred,
                        _ => Provenance::Extracted,
                    };
                    code_edges.push(CodeLayerEdge {
                        from_key: from_key.to_string(),
                        to_key: to_key.to_string(),
                        edge_type: edge_type.to_string(),
                        provenance,
                    });
                }
            }

            let bridge_res = conn
                .query(&format!(
                    "MATCH (a:Action)-[r:DECIDED_ON|AFFECTS_SYMBOL]->(t) \
                     RETURN a.id, coalesce(t.key, t.path), type(r), r.provenance \
                     LIMIT {}",
                    cap * 2
                ))
                .map_err(map_relate_err)?;
            let mut bridge_edges = Vec::with_capacity(bridge_res.rows.len());
            for row in bridge_res.rows {
                if let (Some(aid), Some(target_key), Some(edge_type)) = (
                    row.first().and_then(val_as_str),
                    row.get(1).and_then(val_as_str),
                    row.get(2).and_then(val_as_str),
                ) {
                    let provenance = match row.get(3).and_then(val_as_str) {
                        Some("INFERRED") => Provenance::Inferred,
                        _ => Provenance::Extracted,
                    };
                    bridge_edges.push(BridgeLayerEdge {
                        action_id: aid.to_string(),
                        target_key: target_key.to_string(),
                        edge_type: edge_type.to_string(),
                        provenance,
                    });
                }
            }

            Ok(CodeLayerSnapshot {
                files,
                symbols,
                code_edges,
                bridge_edges,
            })
        })
    }

    /// Returns `(actions, code_files, code_symbols, bridge_edges)` counts from RelateDB.
    pub fn counts(&self) -> KnoxResult<(usize, usize, usize, usize)> {
        self.with_conn_if_open((0, 0, 0, 0), |conn| {
            let actions = query_count(conn, "MATCH (a:Action) RETURN count(a)")?;
            let files = query_count(conn, "MATCH (f:CodeFile) RETURN count(f)")?;
            let syms = query_count(conn, "MATCH (s:CodeSymbol) RETURN count(s)")?;
            let bridges = query_count(
                conn,
                "MATCH ()-[r:DECIDED_ON|AFFECTS_SYMBOL]->() RETURN count(r)",
            )?;
            Ok((actions, files, syms, bridges))
        })
    }

    /// Returns `true` if `key` (action ID or normalized code key) has been bi-temporally closed.
    pub fn is_closed(&self, key: &str) -> KnoxResult<bool> {
        let norm = normalize_path(key);
        self.with_conn_if_open(false, |conn| {
            let c1 = query_count(
                conn,
                &format!(
                    "MATCH (a:Action {{id: '{}'}}) WHERE a.closed_at IS NOT NULL RETURN count(a)",
                    escape_cypher_lit(key)
                ),
            )?;
            if c1 > 0 {
                return Ok(true);
            }
            let c2 = query_count(
                conn,
                &format!(
                    "MATCH (f:CodeFile {{path: '{}'}}) WHERE f.closed_at IS NOT NULL RETURN count(f)",
                    escape_cypher_lit(&norm)
                ),
            )?;
            if c2 > 0 {
                return Ok(true);
            }
            let c3 = query_count(
                conn,
                &format!(
                    "MATCH (s:CodeSymbol {{key: '{}'}}) WHERE s.closed_at IS NOT NULL RETURN count(s)",
                    escape_cypher_lit(&norm)
                ),
            )?;
            Ok(c3 > 0)
        })
    }
}

impl KnoxStore for RelateAdapter {
    fn record_batch(&self, batch: WriteBatch) -> KnoxResult<WriteReceipt> {
        self.record_with_links(batch, &HashMap::new(), &HashMap::new())
    }

    fn read_context(&self, scope: ContextScope, budget: usize) -> KnoxResult<ContextResult> {
        let mut combined: HashMap<String, ActionWithMeta> = HashMap::new();
        for item in self.with_overlay_actions() {
            combined.insert(item.0.id.0.clone(), item);
        }
        let local = self.with_conn_if_open(Vec::new(), load_actions_with_meta)?;
        for item in local {
            combined.insert(item.0.id.0.clone(), item);
        }

        let query_lower = scope.query.as_deref().unwrap_or("").to_ascii_lowercase();
        let norm_files: Vec<String> = scope.files.iter().map(|f| normalize_path(f)).collect();

        let mut matched: Vec<KnoxAction> = combined
            .into_values()
            .filter(|(_, closed, _, _)| !*closed)
            .filter(|(a, _, files, syms)| {
                let mut ok =
                    query_lower.is_empty() && norm_files.is_empty() && scope.symbols.is_empty();
                if !query_lower.is_empty() && a.summary.to_ascii_lowercase().contains(&query_lower)
                {
                    ok = true;
                }
                if !norm_files.is_empty() && files.iter().any(|f| norm_files.contains(f)) {
                    ok = true;
                }
                if !scope.symbols.is_empty() && syms.iter().any(|s| scope.symbols.contains(s)) {
                    ok = true;
                }
                ok
            })
            .map(|(a, _, _, _)| a)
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
        self.with_conn_if_open(empty_trace_result(&opts, "store_uninitialized"), |conn| {
            match &anchor {
                TraceAnchor::Path { from, to } => trace_shortest_path(conn, from, to, &opts),
                TraceAnchor::Action(id) => trace_action_lineage(conn, id, &opts),
                TraceAnchor::FilePath(path) => {
                    trace_code_target(conn, &normalize_path(path), "file", &opts)
                }
                TraceAnchor::CodeSymbol { file_path, symbol } => {
                    let key = format!("{}::{symbol}", normalize_path(file_path));
                    trace_code_target(conn, &key, "symbol", &opts)
                }
            }
        })
    }

    fn check_guardrails(&self, req: GuardrailCheck) -> KnoxResult<GuardrailReport> {
        let norm_files: Vec<String> = req.files.iter().map(|f| normalize_path(f)).collect();
        let mut combined: HashMap<String, ActionWithMeta> = HashMap::new();
        for item in self.with_overlay_actions() {
            combined.insert(item.0.id.0.clone(), item);
        }
        for item in self.with_conn_if_open(Vec::new(), load_actions_with_meta)? {
            combined.insert(item.0.id.0.clone(), item);
        }

        let mut violations = Vec::new();
        for (a, closed, files, _) in combined.into_values() {
            if closed || !a.action_type.eq_ignore_ascii_case("guardrail") {
                continue;
            }
            if files.iter().any(|f| norm_files.contains(f)) {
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
        let now = Utc::now().to_rfc3339();
        let mut receipt = ImportReceipt::default();

        self.with_conn(|conn| {
            let existing_files = query_string_set(conn, "MATCH (f:CodeFile) RETURN f.path")?;
            let existing_symbols = query_string_set(conn, "MATCH (s:CodeSymbol) RETURN s.key")?;
            let actions = load_actions_with_meta(conn)?;

            let mut file_keys = existing_files;
            let mut symbol_keys = existing_symbols;
            let mut symbol_index: Vec<(String, String)> = Vec::new();
            let mut subsystems = HashSet::new();

            conn.begin().map_err(map_relate_err)?;
            let op = (|| -> KnoxResult<()> {
                let mut file_rows = Vec::new();
                for mut file in delta.files {
                    file.path = normalize_path(&file.path);
                    file_keys.insert(file.path.clone());
                    let sub = file.subsystem.clone().unwrap_or_default();
                    if !sub.is_empty() && subsystems.insert(sub.clone()) {
                        upsert_subsystem(conn, &sub)?;
                    }
                    file_rows.push(relate_map(vec![
                        ("path", s_val(&file.path)),
                        ("sub", s_val(&sub)),
                        ("vf", s_val(&now)),
                    ]));
                    receipt.nodes_upserted += 1;
                }
                unwind_rows(
                    conn,
                    "UNWIND $rows AS r \
                     MERGE (f:CodeFile {path: r.path}) \
                     SET f.subsystem = r.sub, f.valid_from = r.vf, f.closed_at = null",
                    file_rows,
                )?;

                let mut symbol_rows = Vec::new();
                for mut sym in delta.symbols {
                    sym.file_path = normalize_path(&sym.file_path);
                    let key = format!("{}::{}", sym.file_path, sym.name);
                    let sub = sym.subsystem.clone().unwrap_or_default();
                    symbol_keys.insert(key.clone());
                    symbol_index.push((key.clone(), sym.name.clone()));
                    if !sub.is_empty() && subsystems.insert(sub.clone()) {
                        upsert_subsystem(conn, &sub)?;
                    }
                    symbol_rows.push(relate_map(vec![
                        ("key", s_val(&key)),
                        ("fp", s_val(&sym.file_path)),
                        ("name", s_val(&sym.name)),
                        ("kind", s_val(&sym.kind)),
                        ("sub", s_val(&sub)),
                        ("vf", s_val(&now)),
                    ]));
                    receipt.nodes_upserted += 1;
                }
                unwind_rows(
                    conn,
                    "UNWIND $rows AS r \
                     MERGE (s:CodeSymbol {key: r.key}) \
                     SET s.file_path = r.fp, s.name = r.name, s.kind = r.kind, \
                         s.subsystem = r.sub, s.valid_from = r.vf, s.closed_at = null",
                    symbol_rows,
                )?;

                let mut subsystem_file_rows = Vec::new();
                let mut subsystem_symbol_rows = Vec::new();
                let mut edge_groups: HashMap<(String, bool, bool), Vec<RelateValue>> =
                    HashMap::new();
                for edge in delta.edges {
                    let rel_type = sanitize_code_rel_type(&edge.edge_type);
                    let prov = provenance_str(edge.provenance);
                    if rel_type == "IN_SUBSYSTEM" {
                        let sub_name = edge
                            .to_key
                            .strip_prefix("subsystem::")
                            .unwrap_or(&edge.to_key)
                            .to_string();
                        if subsystems.insert(sub_name.clone()) {
                            upsert_subsystem(conn, &sub_name)?;
                        }
                        let from_key = normalize_path(&edge.from_key);
                        let row = relate_map(vec![
                            ("from_key", s_val(&from_key)),
                            ("to_key", s_val(&edge.to_key)),
                            ("prov", s_val(prov)),
                        ]);
                        if symbol_keys.contains(&from_key) {
                            subsystem_symbol_rows.push(row);
                        } else if file_keys.contains(&from_key) {
                            subsystem_file_rows.push(row);
                        }
                    } else {
                        let from_key = normalize_path(&edge.from_key);
                        let to_key = normalize_path(&edge.to_key);
                        let from_file = file_keys.contains(&from_key);
                        let to_file = file_keys.contains(&to_key);
                        let from_ok = from_file || symbol_keys.contains(&from_key);
                        let to_ok = to_file || symbol_keys.contains(&to_key);
                        if from_ok && to_ok {
                            edge_groups
                                .entry((rel_type.to_string(), from_file, to_file))
                                .or_default()
                                .push(relate_map(vec![
                                    ("from_key", s_val(&from_key)),
                                    ("to_key", s_val(&to_key)),
                                    ("prov", s_val(prov)),
                                ]));
                        }
                    }
                    receipt.edges_upserted += 1;
                }
                unwind_rows(
                    conn,
                    "UNWIND $rows AS r \
                     MATCH (n:CodeFile {path: r.from_key}) \
                     MATCH (sub:Subsystem {key: r.to_key}) \
                     MERGE (n)-[e:IN_SUBSYSTEM]->(sub) SET e.provenance = r.prov",
                    subsystem_file_rows,
                )?;
                unwind_rows(
                    conn,
                    "UNWIND $rows AS r \
                     MATCH (n:CodeSymbol {key: r.from_key}) \
                     MATCH (sub:Subsystem {key: r.to_key}) \
                     MERGE (n)-[e:IN_SUBSYSTEM]->(sub) SET e.provenance = r.prov",
                    subsystem_symbol_rows,
                )?;
                for ((rel_type, from_file, to_file), rows) in edge_groups {
                    let from_match = if from_file {
                        "MATCH (a:CodeFile {path: r.from_key})"
                    } else {
                        "MATCH (a:CodeSymbol {key: r.from_key})"
                    };
                    let to_match = if to_file {
                        "MATCH (b:CodeFile {path: r.to_key})"
                    } else {
                        "MATCH (b:CodeSymbol {key: r.to_key})"
                    };
                    let cypher = format!(
                        "UNWIND $rows AS r {from_match} {to_match} \
                         MERGE (a)-[e:{rel_type}]->(b) SET e.provenance = r.prov"
                    );
                    unwind_rows(conn, &cypher, rows)?;
                }

                for (action, _, files, syms) in &actions {
                    let aid = &action.id.0;
                    for fp in files {
                        let norm = normalize_path(fp);
                        if file_keys.contains(&norm) {
                            conn.query_with_params(
                                "MATCH (a:Action {id: $aid}), (f:CodeFile {path: $path}) \
                                 MERGE (a)-[r:DECIDED_ON]->(f) SET r.provenance = 'EXTRACTED'",
                                params(&[("aid", s_val(aid)), ("path", s_val(&norm))]),
                            )
                            .map_err(map_relate_err)?;
                            receipt.bridge_edges_extracted += 1;
                        }
                    }
                    for s in syms {
                        let mut exact = false;
                        for (key, name) in &symbol_index {
                            if name == s {
                                link_symbol_bridge(conn, aid, key, Provenance::Extracted)?;
                                receipt.bridge_edges_extracted += 1;
                                exact = true;
                            }
                        }
                        if !exact && s.len() >= 5 {
                            let needle = s.to_ascii_lowercase();
                            for (key, name) in &symbol_index {
                                if matches_word_boundary(&name.to_ascii_lowercase(), &needle) {
                                    link_symbol_bridge(conn, aid, key, Provenance::Inferred)?;
                                    receipt.bridge_edges_inferred += 1;
                                }
                            }
                        }
                    }
                }

                for removed in delta.removed_keys {
                    let key = normalize_path(&removed);
                    conn.query_with_params(
                        "MATCH (f:CodeFile {path: $key}) SET f.closed_at = $closed_at",
                        params(&[("key", s_val(&key)), ("closed_at", s_val(&now))]),
                    )
                    .map_err(map_relate_err)?;
                    conn.query_with_params(
                        "MATCH (s:CodeSymbol {key: $key}) SET s.closed_at = $closed_at",
                        params(&[("key", s_val(&key)), ("closed_at", s_val(&now))]),
                    )
                    .map_err(map_relate_err)?;
                    receipt.soft_invalidated += 1;
                }
                Ok(())
            })();
            finish_txn(conn, op)
        })?;
        Ok(receipt)
    }

    fn active_code_keys(&self) -> KnoxResult<HashSet<String>> {
        self.with_conn_if_open(HashSet::new(), |conn| query_code_keys(conn, true))
    }

    fn close_session(&self, session_id: &SessionId, budget: usize) -> KnoxResult<HandoffDigest> {
        self.ensure_writable()?;
        let now = Utc::now().to_rfc3339();
        let actions = self.with_conn(|conn| {
            conn.query_with_params(
                "MERGE (s:Session {id: $id}) SET s.closed_at = $closed_at",
                params(&[("id", s_val(&session_id.0)), ("closed_at", s_val(&now))]),
            )
            .map_err(map_relate_err)?;
            load_actions_with_meta(conn)
        })?;
        let mut lines = Vec::new();
        let mut used = 0usize;
        let mut truncated = false;
        for (a, _, _, _) in actions {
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
        let mut guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        if guard.is_none() && self.config.mode == OpenMode::Follow {
            *guard = try_open_follow(&self.config.store_dir, &self.config)?;
        }
        let wal_size = dir_size_bytes(&self.wal_path());
        let Some(ref db) = *guard else {
            return Ok(StorageStats {
                db_size_bytes: 0,
                wal_size_bytes: wal_size,
                page_count: 0,
                page_size: 4096,
                total_actions: 0,
                total_sessions: 0,
                total_relations: 0,
                total_edges: 0,
                schema_version: 12,
            });
        };
        let snap_bytes = db.snapshot_data_bytes().unwrap_or(0);
        let (mem_used, _) = db.memory_usage().unwrap_or((0, None));
        let mut conn = db.connect().map_err(map_relate_err)?;
        let total_actions = query_count(&mut conn, "MATCH (a:Action) RETURN count(a)")?;
        let total_sessions = query_count(&mut conn, "MATCH (s:Session) RETURN count(s)")?;
        let bridge_edges = query_count(
            &mut conn,
            "MATCH ()-[r:DECIDED_ON|AFFECTS_SYMBOL]->() RETURN count(r)",
        )?;
        let code_edges = query_count(
            &mut conn,
            "MATCH ()-[r:CALLS|IMPORTS|IN_SUBSYSTEM]->() RETURN count(r)",
        )?;
        Ok(StorageStats {
            db_size_bytes: snap_bytes.max(mem_used),
            wal_size_bytes: wal_size,
            page_count: total_actions as i64,
            page_size: 4096,
            total_actions,
            total_sessions,
            total_relations: bridge_edges,
            total_edges: code_edges + bridge_edges,
            schema_version: 12,
        })
    }

    fn compact(&self) -> KnoxResult<u64> {
        self.ensure_writable()?;
        let before_wal = dir_size_bytes(&self.wal_path());
        let guard = self.db.lock().unwrap_or_else(|p| p.into_inner());
        let Some(ref db) = *guard else {
            return Ok(0);
        };
        db.checkpoint().map_err(map_relate_err)?;
        let after_wal = dir_size_bytes(&self.wal_path());
        Ok(before_wal.saturating_sub(after_wal))
    }
}

fn open_relate_db(dir: &Path, mode: RelateOpenMode, config: &RelateConfig) -> KnoxResult<Database> {
    let uri = dir.to_string_lossy().to_string();
    let opts = OpenOptions {
        mode,
        snapshot_codec: Some(SnapshotCodecKind::Parquet),
        logical_graph_size_limit: (config.logical_graph_size_limit_bytes > 0)
            .then_some(config.logical_graph_size_limit_bytes),
        ..Default::default()
    };
    Database::open_with(&uri, opts).map_err(map_relate_err)
}

fn open_relate_readonly(dir: &Path) -> KnoxResult<Database> {
    let uri = dir.to_string_lossy().to_string();
    let opts = OpenOptions::with_mode(RelateOpenMode::ReadOnly);
    Database::open_with(&uri, opts).map_err(map_relate_err)
}

fn try_open_follow(dir: &Path, config: &RelateConfig) -> KnoxResult<Option<Database>> {
    let has_store = dir.join("manifest.json").is_file()
        || dir.join("wal").is_dir()
        || dir.join("snapshot").is_dir();
    if !has_store {
        return Ok(None);
    }
    match open_relate_db(dir, RelateOpenMode::Follow, config) {
        Ok(db) => Ok(Some(db)),
        Err(KnoxError::Database(msg)) if msg.contains("not found") || msg.contains("missing") => {
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

fn apply_schema_ddl(db: &Database, principal: Option<&str>) -> KnoxResult<()> {
    let mut conn = db.connect().map_err(map_relate_err)?;
    conn.set_principal(principal);
    for stmt in CYPHER_CONSTRAINTS.iter().chain(CYPHER_INDEXES.iter()) {
        if let Err(err) = conn.query(stmt) {
            tracing::debug!(cypher = %stmt, error = %err, "Skipping optional RelateDB DDL statement");
        }
    }
    Ok(())
}

fn finish_txn(conn: &mut Connection, op: KnoxResult<()>) -> KnoxResult<()> {
    match op {
        Ok(()) => {
            conn.commit().map_err(map_relate_err)?;
            Ok(())
        }
        Err(err) => {
            if let Err(rb_err) = conn.rollback() {
                tracing::warn!(error = %rb_err, "Failed to roll back RelateDB transaction");
            }
            Err(err)
        }
    }
}

fn upsert_action_cypher(
    conn: &mut Connection,
    action: &KnoxAction,
    author: &str,
    files: &[String],
    symbols: &[String],
) -> KnoxResult<()> {
    let labels = action_labels(&action.action_type);
    let payload_json = serde_json::to_string(action)?;
    let valid_from = action.timestamp.to_rfc3339();
    let files_val = RelateValue::List(
        files
            .iter()
            .map(|f| RelateValue::String(f.clone().into()))
            .collect::<Vec<_>>()
            .into(),
    );
    let syms_val = RelateValue::List(
        symbols
            .iter()
            .map(|s| RelateValue::String(s.clone().into()))
            .collect::<Vec<_>>()
            .into(),
    );
    let session_val = action
        .session_id
        .as_ref()
        .map(|s| s_val(&s.0))
        .unwrap_or(RelateValue::Null);
    let cypher = format!(
        "MERGE (a:Action {{id: $id}}) \
         SET a{labels}, a.action_type = $action_type, a.actor = $actor, a.author = $author, \
             a.summary = $summary, a.timestamp = $ts, a.session_id = $sid, \
             a.is_current = $is_current, a.valid_from = $vf, a.files = $files, \
             a.symbols = $symbols, a.payload_json = $payload_json"
    );
    conn.query_with_params(
        &cypher,
        params(&[
            ("id", s_val(&action.id.0)),
            ("action_type", s_val(&action.action_type)),
            ("actor", s_val(&action.actor)),
            ("author", s_val(author)),
            ("summary", s_val(&action.summary)),
            ("ts", s_val(&valid_from)),
            ("sid", session_val),
            ("is_current", RelateValue::Bool(action.is_current)),
            ("vf", s_val(&valid_from)),
            ("files", files_val),
            ("symbols", syms_val),
            ("payload_json", s_val(&payload_json)),
        ]),
    )
    .map_err(map_relate_err)?;
    Ok(())
}

fn relate_map(pairs: Vec<(&str, RelateValue)>) -> RelateValue {
    let mut map = std::collections::BTreeMap::new();
    for (key, value) in pairs {
        map.insert(key.to_string(), value);
    }
    RelateValue::Map(std::sync::Arc::new(map.into()))
}

fn unwind_rows(conn: &mut Connection, cypher: &str, rows: Vec<RelateValue>) -> KnoxResult<()> {
    const BATCH: usize = 1000;
    if rows.is_empty() {
        return Ok(());
    }
    for chunk in rows.chunks(BATCH) {
        conn.query_with_params(
            cypher,
            params(&[("rows", RelateValue::List(chunk.to_vec().into()))]),
        )
        .map_err(map_relate_err)?;
    }
    Ok(())
}

fn upsert_subsystem(conn: &mut Connection, name: &str) -> KnoxResult<()> {
    let key = format!("subsystem::{name}");
    conn.query_with_params(
        "MERGE (sub:Subsystem {key: $key}) SET sub.name = $name",
        params(&[("key", s_val(&key)), ("name", s_val(name))]),
    )
    .map_err(map_relate_err)?;
    Ok(())
}

fn link_symbol_bridge(
    conn: &mut Connection,
    action_id: &str,
    sym_key: &str,
    provenance: Provenance,
) -> KnoxResult<()> {
    conn.query_with_params(
        "MATCH (a:Action {id: $aid}), (s:CodeSymbol {key: $key}) \
         MERGE (a)-[r:AFFECTS_SYMBOL]->(s) SET r.provenance = $prov",
        params(&[
            ("aid", s_val(action_id)),
            ("key", s_val(sym_key)),
            ("prov", s_val(provenance_str(provenance))),
        ]),
    )
    .map_err(map_relate_err)?;
    Ok(())
}

fn load_actions_with_meta(conn: &mut Connection) -> KnoxResult<Vec<ActionWithMeta>> {
    let res = conn
        .query(
            "MATCH (a:Action) \
             RETURN a.payload_json, a.closed_at IS NOT NULL, a.files, a.symbols",
        )
        .map_err(map_relate_err)?;
    let mut out = Vec::with_capacity(res.rows.len());
    for row in res.rows {
        let Some(payload) = row.first().and_then(val_as_str) else {
            continue;
        };
        let Ok(action) = serde_json::from_str::<KnoxAction>(payload) else {
            continue;
        };
        let closed = matches!(row.get(1), Some(RelateValue::Bool(true)));
        let files = row.get(2).map(val_as_string_vec).unwrap_or_default();
        let syms = row.get(3).map(val_as_string_vec).unwrap_or_default();
        out.push((action, closed, files, syms));
    }
    Ok(out)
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
                    summary: "Compact WAL into Parquet snapshot".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(receipt.committed_ids.len(), 1);
        let _reclaimed = writer.compact().unwrap();
        let health = writer.health().unwrap();
        assert!(health.db_size_bytes > 0);
        let mut ctx_reader = reader.read_context(ContextScope::default(), 800).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while ctx_reader.actions.is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(25));
            ctx_reader = reader.read_context(ContextScope::default(), 800).unwrap();
        }
        assert_eq!(ctx_reader.actions.len(), 1);
        drop(writer);
        drop(reader);

        let reopened =
            RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::ReadWrite)).unwrap();
        let ctx = reopened.read_context(ContextScope::default(), 800).unwrap();
        assert_eq!(ctx.actions.len(), 1);
        assert_eq!(ctx.actions[0].summary, "Compact WAL into Parquet snapshot");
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
        let mut ctx = reader.read_context(ContextScope::default(), 800).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while ctx.actions.is_empty() && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(25));
            ctx = reader.read_context(ContextScope::default(), 800).unwrap();
        }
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

    #[test]
    fn test_trace_path_shortest_and_disconnected() {
        let dir = tempfile::tempdir().unwrap();
        let adapter =
            RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::ReadWrite)).unwrap();
        let mk = |id: &str, summary: &str| KnoxAction {
            id: ActionId::from(id),
            actor: "agent".to_string(),
            action_type: "decision".to_string(),
            summary: summary.to_string(),
            ..Default::default()
        };
        adapter
            .record_batch(WriteBatch {
                actor: "agent".to_string(),
                actions: vec![
                    mk("a", "Start"),
                    mk("b", "Short hop"),
                    mk("c", "Long hop 1"),
                    mk("e", "Long hop 2"),
                    mk("d", "Goal"),
                    mk("z", "Isolated"),
                ],
                ..Default::default()
            })
            .unwrap();
        adapter
            .record_migration_extras(
                vec![
                    ("a".into(), "b".into(), "depends_on".into()),
                    ("b".into(), "d".into(), "depends_on".into()),
                    ("a".into(), "c".into(), "depends_on".into()),
                    ("c".into(), "e".into(), "depends_on".into()),
                    ("e".into(), "d".into(), "depends_on".into()),
                ],
                Vec::new(),
                Vec::new(),
            )
            .unwrap();

        let res = adapter
            .trace(
                TraceAnchor::Path {
                    from: ActionId::from("a"),
                    to: ActionId::from("d"),
                },
                TraceOpts::default(),
            )
            .unwrap();
        assert_eq!(res.direction, "path");
        assert_eq!(res.depth, Some(json!(2)));
        assert_eq!(res.reason, None);
        let ids: Vec<&str> = res
            .chain
            .as_ref()
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["a", "b", "d"]);

        let rev = adapter
            .trace(
                TraceAnchor::Path {
                    from: ActionId::from("d"),
                    to: ActionId::from("a"),
                },
                TraceOpts::default(),
            )
            .unwrap();
        assert_eq!(rev.depth, Some(json!(2)));
        let rev_ids: Vec<&str> = rev
            .chain
            .as_ref()
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["id"].as_str().unwrap())
            .collect();
        assert_eq!(rev_ids, vec!["d", "b", "a"]);

        let disconnected = adapter
            .trace(
                TraceAnchor::Path {
                    from: ActionId::from("a"),
                    to: ActionId::from("z"),
                },
                TraceOpts::default(),
            )
            .unwrap();
        assert_eq!(disconnected.reason.as_deref(), Some("no_path_found"));
        assert_eq!(disconnected.chain, Some(json!([])));

        let missing_from = adapter
            .trace(
                TraceAnchor::Path {
                    from: ActionId::from("missing"),
                    to: ActionId::from("a"),
                },
                TraceOpts::default(),
            )
            .unwrap();
        assert_eq!(missing_from.reason.as_deref(), Some("from_not_found"));

        let missing_to = adapter
            .trace(
                TraceAnchor::Path {
                    from: ActionId::from("a"),
                    to: ActionId::from("missing"),
                },
                TraceOpts::default(),
            )
            .unwrap();
        assert_eq!(missing_to.reason.as_deref(), Some("to_not_found"));
    }

    #[test]
    fn test_compacted_org_overlay_snapshot_loads_first() {
        let overlay_dir = tempfile::tempdir().unwrap();
        let local_dir = tempfile::tempdir().unwrap();

        let overlay_writer =
            RelateAdapter::open(RelateConfig::new(overlay_dir.path(), OpenMode::ReadWrite))
                .unwrap();
        overlay_writer
            .record_batch(WriteBatch {
                actor: "org".to_string(),
                actions: vec![KnoxAction {
                    id: ActionId::from("org-snap-1"),
                    actor: "org".to_string(),
                    action_type: "decision".to_string(),
                    summary: "Compacted org decision".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();
        overlay_writer.compact().unwrap();
        overlay_writer
            .record_batch(WriteBatch {
                actor: "org".to_string(),
                actions: vec![KnoxAction {
                    id: ActionId::from("org-wal-2"),
                    actor: "org".to_string(),
                    action_type: "decision".to_string(),
                    summary: "Overlay WAL decision".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();
        drop(overlay_writer);

        let local = RelateAdapter::open(
            RelateConfig::new(local_dir.path(), OpenMode::ReadWrite)
                .with_overlay(overlay_dir.path()),
        )
        .unwrap();
        let ctx = local.read_context(ContextScope::default(), 800).unwrap();
        let ids: HashSet<&str> = ctx.actions.iter().map(|a| a.id.0.as_str()).collect();
        assert!(ids.contains("org-snap-1"));
        assert!(ids.contains("org-wal-2"));
    }

    #[test]
    fn test_logical_graph_size_limit_is_enforced_by_relate() {
        let dir = tempfile::tempdir().unwrap();
        let mut config = RelateConfig::new(dir.path(), OpenMode::ReadWrite);
        config.logical_graph_size_limit_bytes = 256;
        let writer = RelateAdapter::open(config).unwrap();
        let err = writer
            .record_batch(WriteBatch {
                actor: "agent".to_string(),
                actions: vec![KnoxAction {
                    actor: "agent".to_string(),
                    action_type: "decision".to_string(),
                    summary: "x".repeat(2048),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap_err();
        assert!(matches!(err, KnoxError::OversizeInput(_)));
    }

    #[test]
    fn test_code_graph_import_medium_delta_finishes_quickly() {
        let dir = tempfile::tempdir().unwrap();
        let adapter =
            RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::ReadWrite)).unwrap();

        let mut files = Vec::new();
        let mut symbols = Vec::new();
        let mut edges = Vec::new();
        for i in 0..80 {
            let path = format!("src/mod_{i}.rs");
            files.push(crate::storage::store::CodeFileNode {
                path: path.clone(),
                subsystem: Some("core".to_string()),
            });
            for j in 0..4 {
                let name = format!("fn_{i}_{j}");
                symbols.push(crate::storage::store::CodeSymbolNode {
                    file_path: path.clone(),
                    name: name.clone(),
                    kind: "function".to_string(),
                    subsystem: Some("core".to_string()),
                });
                if j > 0 {
                    edges.push(crate::storage::store::CodeEdge {
                        from_key: format!("{path}::fn_{i}_{}", j - 1),
                        to_key: format!("{path}::{name}"),
                        edge_type: "CALLS".to_string(),
                        provenance: Provenance::Extracted,
                    });
                }
            }
        }

        let started = std::time::Instant::now();
        let receipt = adapter
            .import_code_graph(CodeDelta {
                project: "scale".to_string(),
                source_cursor: None,
                files,
                symbols,
                edges,
                removed_keys: Vec::new(),
            })
            .unwrap();
        let elapsed = started.elapsed();
        assert_eq!(receipt.nodes_upserted, 80 + 320);
        assert_eq!(receipt.edges_upserted, 240);
        assert!(
            elapsed < std::time::Duration::from_secs(8),
            "medium Code Layer import took {elapsed:?}; unlabeled MATCH scans are too slow for full-repo scans"
        );
    }
}
