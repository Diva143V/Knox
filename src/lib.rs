//! Knox — Knowledge Graph for AI-assisted development.

use std::path::Path;

pub mod broker;
pub mod cli;
pub mod commands;
pub mod core;
pub mod git;
pub mod graph;
pub mod ingest;
pub mod kernel;
pub mod mcp;
pub mod metrics;
pub mod models;
pub mod retrieval;
pub mod storage;

pub use core::error::KnoxResult;
pub use git::{
    backfill_project_remotes, remote_hint_for_identifier, resolve_or_create_project,
    resolve_project_identifier,
};
pub use storage::db::KnoxDb;

/// Opens the Knox database at `path`, then backfills project Git remotes (warn-only on failure).
pub fn open_knox_db(path: &Path) -> KnoxResult<KnoxDb> {
    let db = KnoxDb::open(path)?;
    if let Err(e) = git::backfill_project_remotes(&db) {
        tracing::warn!(error = %e, "Failed to backfill project remotes from git");
    }
    Ok(db)
}
