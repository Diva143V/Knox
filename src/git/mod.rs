//! Git integration module for diff capture, blame inspection, and drift verification.

pub mod diff;
pub mod project;
pub mod remote;
pub mod review;

pub use diff::{
    capture_untracked_file, capture_working_tree_diff, get_git_blame_commit, parse_unified_diff,
    verify_repository_drift,
};
pub use project::{
    backfill_project_remotes, remote_hint_for_identifier, resolve_or_create_project,
    resolve_project_identifier,
};
pub use remote::{detect_remote, normalize_remote_url, read_git_remote_config};
