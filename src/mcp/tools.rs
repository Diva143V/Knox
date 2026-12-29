//! MCP tool declarations and JSON Schema definitions for Knox.
//!
//! Only the eight high-level workflow tools are defined. Legacy tool names are
//! no longer accepted by `tools/list` or `execute_tool`.

use serde_json::json;

use super::protocol::ToolDescription;

pub use crate::core::tools_catalog::{LISTED_TOOL_NAMES, TOOL_COUNT};

/// Returns the tool definitions advertised over `tools/list`.
pub fn all_tools() -> Vec<ToolDescription> {
    vec![
        tool_begin(),
        tool_context(),
        tool_check(),
        tool_trace(),
        tool_record(),
        tool_handoff(),
        tool_ask(),
        tool_update(),
    ]
}

/// Finds a tool definition by name among the eight advertised tools.
pub fn find_tool(name: &str) -> Option<ToolDescription> {
    all_tools().into_iter().find(|t| t.name == name)
}

fn tool_record() -> ToolDescription {
    ToolDescription::new(
        "knox_record",
        "Atomically records structured engineering entries and returns committed IDs.",
        json!({
            "type": "object",
            "properties": {
                "actor": {"type": "string"},
                "project": {"type": "string"},
                "session_id": {"type": "string"},
                "entries": {"type": "array", "items": {"type": "object"}}
            },
            "required": ["actor", "project", "entries"]
        }),
    )
}

fn tool_begin() -> ToolDescription {
    ToolDescription::new(
        "knox_begin",
        "Resumes or creates a scoped session and returns compact task context.",
        json!({
            "type": "object",
            "properties": {
                "workspace": { "type": "string" },
                "project": { "type": "string" },
                "actor": { "type": "string" },
                "session_id": { "type": "string" },
                "task": { "type": "string" },
                "budget": { "type": "integer", "minimum": 1, "maximum": 4000, "default": 1200 },
                "transcript_path": { "type": "string" }
            },
            "required": ["actor"]
        }),
    )
}

fn tool_context() -> ToolDescription {
    ToolDescription::new(
        "knox_context",
        "Returns token-budgeted context for files, symbols, or project.",
        json!({
            "type": "object",
            "properties": {
                "project": { "type": "string" },
                "view": { "type": "string", "enum": ["context", "file", "symbol", "query"] },
                "file_path": { "type": "string" },
                "files": { "type": "array", "items": { "type": "string" } },
                "symbols": { "type": "array", "items": { "type": "string" } },
                "query": { "type": "string" },
                "cursor": { "type": "string" },
                "budget": { "type": "integer", "minimum": 1, "maximum": 4000, "default": 1200 }
            },
            "required": ["view"]
        }),
    )
}

fn tool_check() -> ToolDescription {
    ToolDescription::new(
        "knox_check",
        "Checks Guardrails for files or local Git changes.",
        json!({
            "type": "object",
            "properties": {
                "files": {"type": "array", "items": {"type": "string"}},
                "mode": {"type": "string", "enum": ["files", "staged", "worktree"]},
                "symbols": {"type": "array", "items": {"type": "string"}},
                "intent": {"type": "string"},
                "project": {"type": "string"},
                "strict": {"type": "boolean"}
            },
            "anyOf": [
                {"required": ["files"]},
                {"required": ["mode"], "properties": {"mode": {"enum": ["staged", "worktree"]}}}
            ]
        }),
    )
}

fn tool_trace() -> ToolDescription {
    ToolDescription::new(
        "knox_trace",
        "Traces causal ancestry or downstream impact using causal graph edges.",
        json!({
            "type": "object",
            "properties": {
                "from": {"type": "string"},
                "to": {"type": "string"},
                "file_path": {"type": "string"},
                "depth": {"type": "integer", "minimum": 1, "default": 10},
                "max_nodes": {"type": "integer", "minimum": 1, "default": 200},
                "direction": {
                    "type": "string",
                    "enum": ["ancestors", "descendants", "impact", "both"]
                }
            },
            "anyOf": [
                {"required": ["from"]},
                {"required": ["file_path"]}
            ]
        }),
    )
}

fn tool_handoff() -> ToolDescription {
    ToolDescription::new(
        "knox_handoff",
        "Closes a session and returns a compact digest for the next session.",
        json!({
            "type": "object",
            "properties": {
                "session_id": { "type": "string" },
                "project": { "type": "string" },
                "actor": { "type": "string" },
                "budget": { "type": "integer", "minimum": 1, "maximum": 4000, "default": 800 }
            },
            "required": ["session_id"]
        }),
    )
}

fn tool_ask() -> ToolDescription {
    ToolDescription::new(
        "knox_ask",
        "Answers architectural questions using grounded project memory.",
        json!({
            "type": "object",
            "properties": {
                "question": { "type": "string" },
                "project": { "type": "string" },
                "file_path": { "type": "string" },
                "strict_citations": { "type": "boolean" },
                "require_remote": { "type": "boolean" },
                "max_hops": { "type": "integer", "minimum": 0 },
                "reasoning_mode": { "type": "string", "enum": ["auto", "agentic", "deterministic", "single_pass"] }
            },
            "required": ["question", "project"]
        }),
    )
}

fn tool_update() -> ToolDescription {
    ToolDescription::new(
        "knox_update",
        "Incrementally ingests agent transcript lines into project memory.",
        json!({
            "type": "object",
            "properties": {
                "transcript_path": { "type": "string" },
                "project": { "type": "string" },
                "discover": { "type": "boolean" }
            }
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_all_tools_count_and_names() {
        let tools = all_tools();
        assert_eq!(tools.len(), TOOL_COUNT);
        assert_eq!(LISTED_TOOL_NAMES.len(), TOOL_COUNT);
        for expected_name in LISTED_TOOL_NAMES {
            assert!(
                tools.iter().any(|t| t.name == expected_name),
                "Missing tool: {}",
                expected_name
            );
        }
    }

    #[test]
    fn test_find_tool_existing_and_missing() {
        assert!(find_tool("knox_begin").is_some());
        assert!(find_tool("knox_record").is_some());
        assert!(find_tool("knox_context").is_some());
        assert!(find_tool("knox_unknown_tool").is_none());
        // Legacy tools are no longer resolvable.
        assert!(find_tool("knox_start_session").is_none());
        assert!(find_tool("knox_record_action").is_none());
        assert!(find_tool("knox_get_context").is_none());
    }

    #[test]
    fn test_tool_schemas_have_properties() {
        for tool in all_tools() {
            assert!(!tool.description.is_empty());
            assert!(tool.input_schema.is_object());
        }
    }
}
