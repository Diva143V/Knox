//! SQLite persistence and storage layer for Knox.

pub mod db;
pub mod doctor;
pub mod edges;
pub mod embeddings;
pub mod fake_store;
pub mod guards;
pub mod handoff;
pub mod hook;
pub mod ingest;
pub mod migrate;
pub mod migrations;
pub mod nodes;
pub mod queries;
pub mod record;
pub mod registry;
pub mod relate_adapter;
mod relate_adapter_trace;
mod relate_cypher;
pub mod runtime;
pub mod schema_cypher;
pub mod sessions;
pub mod snapshot;
pub mod sqlite_adapter;
pub mod store;
pub mod subgraph;
pub mod telemetry;
pub mod transfer;

pub use db::KnoxDb;
pub use edges::{
    ensure_ref, get_all_edges_for_actions, get_child_action_ids, get_edge_rejections,
    get_edges_for_action, get_parent_action_id, get_ref, insert_edge, insert_ref, link_follows,
    link_parent, prune_edge_rejections, record_edge_rejection,
};
pub use embeddings::{
    blob_to_vector, cosine_similarity, count_embeddings, find_similar_actions, get_embedding,
    get_embeddings_batch, insert_embedding, insert_embedding_conn, vector_to_blob,
};
pub use migrations::run_migrations;
pub use nodes::{
    fetch_action_delta_summary, find_action_by_commit, get_action, get_deltas_by_action,
    get_deltas_by_file, get_guardrail_patterns, get_project, get_project_by_path,
    get_project_by_remote, insert_action, insert_action_with_deltas, insert_deltas, insert_project,
    list_projects, mark_superseded, parse_hunk_line_range, prune_action_deltas, resolve_doubt,
    update_action,
};
pub use queries::{
    decode_cursor, encode_cursor, get_actions_by_ids, get_status_report, query_actions,
    search_actions, search_actions_scoped,
};
pub use registry::{
    RegistryEntry, find_registered_project, list_registered_projects, register_project,
    registry_path,
};
pub use runtime::{is_legacy_sqlite_mode, open_default_store};
pub use sessions::{
    end_session, find_open_session, get_session, is_project_egress_allowed, list_recent_sessions,
    prune_sessions, resolve_or_create_project_with_remote, resolve_project_identifier,
    set_project_egress, start_session, timeout_stale_sessions,
};
pub use telemetry::{
    QueryTelemetryStats, determine_empty_reason, get_action_duplicate_stats, get_query_latencies,
    get_query_log_stats, get_successful_query_token_stats, get_top_rejected_edge_types,
    get_zombie_session_count, list_ask_query_latencies_ms, prune_idempotency_keys, prune_query_log,
    record_query_log, record_query_log_best_effort,
};
