//! Transcript ingestion and mapping pipelines for Knox.
//!
//! Provides the `TranscriptMapper` trait and tool-specific mappers (Antigravity, Claude,
//! Cursor, OpenAI/ChatGPT, Git logs, and Generic Markdown/JSON) to ingest conversational
//! transcripts into persistent knowledge graph actions.

pub mod action_group;
pub mod antigravity;
pub mod claude;
pub mod cursor;
pub mod generic;
pub mod git_log;
pub mod graphify;
pub mod mapper;
pub mod openai;
pub mod pipeline;
pub mod rules;
pub mod summary;
pub mod treesitter;

pub use action_group::*;
pub use antigravity::*;
pub use claude::*;
pub use cursor::*;
pub use generic::*;
pub use git_log::*;
pub use mapper::*;
pub use openai::*;
pub use pipeline::{
    MAX_INGEST_FILE_BYTES, all_mappers, detect_local_transcripts, ingest_bytes_with_tool,
    ingest_file, ingest_file_with_tool,
};
pub use summary::*;
