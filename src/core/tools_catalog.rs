//! Canonical MCP workflow tool names and counts shared outside JSON-RPC transport.

/// Tools advertised by MCP `tools/list`.
pub const LISTED_TOOL_NAMES: [&str; 8] = [
    "knox_begin",
    "knox_context",
    "knox_check",
    "knox_trace",
    "knox_record",
    "knox_handoff",
    "knox_ask",
    "knox_update",
];

/// Number of advertised Knox workflow tools.
pub const TOOL_COUNT: usize = LISTED_TOOL_NAMES.len();
