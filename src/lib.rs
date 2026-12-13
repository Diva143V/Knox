//! Knox — Knowledge Graph for AI-assisted development.

pub mod cli;
pub mod commands;
pub mod core;
pub mod git;
pub mod graph;
pub mod ingest;
pub mod mcp;
pub mod metrics;
pub mod models;
pub mod retrieval;
pub mod storage;

pub use git::{
    backfill_project_remotes, remote_hint_for_identifier, resolve_or_create_project,
    resolve_project_identifier,
};
