//! MCP tool handlers (thin JSON adapters over `crate::commands`).

pub mod ask;
pub mod begin;
pub mod check;
pub mod check_guardrails;
pub mod dispatch;
pub mod get_context;
pub mod get_lineage;
pub mod handoff;
pub mod record;
pub mod trace;
pub mod prompts;
pub mod resources;
pub mod update;

pub use ask::handle_ask;
pub use begin::handle_begin;
pub use check::handle_check;
pub use crate::commands::guardrails::match_rejected_alternative_threshold;
pub use dispatch::{dispatch, dispatch_request, dispatch_with_id, execute_tool};
pub use get_context::{handle_context, handle_get_context};
pub use handoff::handle_handoff;
pub use record::handle_record;
pub use trace::handle_trace;
pub use prompts::{handle_prompts_get, handle_prompts_list};
pub use resources::{handle_resources_list, handle_resources_read};
pub use update::handle_update;