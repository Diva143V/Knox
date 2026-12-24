export interface McpTool {
  name: string;
  category: "Read" | "Write" | "Query" | "Graph" | "Safety" | "Scanner" | "Lifecycle";
  description: string;
  parameters: {
    name: string;
    type: string;
    required: boolean;
    description: string;
  }[];
  schemaExample: Record<string, unknown>;
}

export interface McpResourceItem {
  uri: string;
  name: string;
  mimeType: string;
  description: string;
  example: string;
}

export interface McpPromptItem {
  name: string;
  description: string;
  arguments: {
    name: string;
    type: string;
    required: boolean;
    description: string;
  }[];
  templatePreview: string;
}

export type ConfigTarget = "cursor" | "claude" | "antigravity" | "cli";
export type CategoryFilter = "All" | McpTool["category"];

export const CATEGORY_BADGE: Record<
  McpTool["category"],
  "default" | "secondary" | "outline" | "warning" | "plan"
> = {
  Read: "outline",
  Write: "default",
  Query: "secondary",
  Graph: "plan",
  Safety: "warning",
  Scanner: "outline",
  Lifecycle: "secondary",
};

function parameter(name: string, type: string, description: string, required = false) {
  return { name, type, description, required };
}

export const MCP_TOOLS: McpTool[] = [
  {
    name: "knox_begin",
    category: "Lifecycle",
    description: "Starts or resumes a Session and returns scoped context and the previous handoff when available.",
    parameters: [
      parameter("actor", "string", "Coding agent or local author", true),
      parameter("workspace", "string", "Project identifier"),
      parameter("task", "string", "Task used to retrieve relevant context"),
      parameter("session_id", "string", "Explicit open Session to resume"),
    ],
    schemaExample: { actor: "codex", workspace: "demo", task: "Review parser changes" },
  },
  {
    name: "knox_context",
    category: "Read",
    description: "Returns a compact brief for the project, files, symbols, or a query.",
    parameters: [
      parameter("view", "string", "context, file, symbol, or query", true),
      parameter("project", "string", "Project identifier"),
      parameter("files", "string[]", "Files to retrieve context for"),
    ],
    schemaExample: { view: "file", project: "demo", file_path: "src/parser.rs" },
  },
  {
    name: "knox_check",
    category: "Safety",
    description: "Checks Guardrails for explicit files, or reviews staged or working-tree changes in local MCP.",
    parameters: [
      parameter("mode", "string", "files, staged, or worktree. Git review modes use local MCP."),
      parameter("files", "string[]", "Target files for explicit-file checks"),
      parameter("intent", "string", "Proposed change"),
      parameter("strict", "boolean", "Fail change review on confirmed violations or incomplete evidence"),
    ],
    schemaExample: { mode: "staged", project: "demo", strict: true },
  },
  {
    name: "knox_trace",
    category: "Graph",
    description: "Follows lineage or downstream impact from an Action or file.",
    parameters: [
      parameter("from", "string", "Action ID to trace from"),
      parameter("file_path", "string", "File path to trace from"),
      parameter("direction", "string", "ancestors, descendants, impact, or both"),
    ],
    schemaExample: { file_path: "src/parser.rs", direction: "impact" },
  },
  {
    name: "knox_record",
    category: "Write",
    description: "Records a batch of engineering Actions and returns the committed IDs.",
    parameters: [
      parameter("actor", "string", "Coding agent or local author", true),
      parameter("project", "string", "Project identifier", true),
      parameter("session_id", "string", "Open Session that owns these Actions"),
      parameter("entries", "object[]", "Structured engineering Actions", true),
    ],
    schemaExample: { actor: "codex", project: "demo", session_id: "<session id>", entries: [{ kind: "decision", summary: "Keep parser errors structured", files: ["src/parser.rs"] }] },
  },
  {
    name: "knox_handoff",
    category: "Lifecycle",
    description: "Closes a Session and returns its handoff digest.",
    parameters: [
      parameter("session_id", "string", "Session ID returned by knox_begin", true),
      parameter("budget", "number", "Maximum digest token budget"),
    ],
    schemaExample: { session_id: "<session id>", budget: 800 },
  },
  {
    name: "knox_ask",
    category: "Query",
    description: "Answers an architecture question using available project evidence.",
    parameters: [
      parameter("question", "string", "Question about the codebase", true),
      parameter("project", "string", "Project identifier", true),
    ],
    schemaExample: { project: "demo", question: "Why are parser errors structured?" },
  },
  {
    name: "knox_update",
    category: "Scanner",
    description: "Incrementally ingests new lines from supported transcripts.",
    parameters: [
      parameter("project", "string", "Project identifier"),
      parameter("transcript_path", "string", "Path visible to the Knox server"),
      parameter("discover", "boolean", "Discover supported transcripts"),
    ],
    schemaExample: { project: "demo", discover: true },
  },
];

export const MCP_RESOURCES: McpResourceItem[] = [
  {
    uri: "knox://project/overview",
    name: "Project Overview Digest",
    mimeType: "text/markdown",
    description: "Real-time architectural snapshot: active session, total decisions, un-superseded actions, and stale files count.",
    example: `# Knox Project Overview
- **Active Session:** sess_01H... (antigravity)
- **Active Decisions:** 14 ADRs
- **Total Actions Recorded:** 132
- **Stale Files:** 0`,
  },
  {
    uri: "knox://decisions/active",
    name: "Active Architectural Decisions",
    mimeType: "text/markdown",
    description: "All active Architectural Decision Records (ADRs) with rationale and rejected alternatives.",
    example: `## Active Architectural Decisions
- **[dec-001]** Use D3 force simulation for Cosmos knowledge graph
  - **Rationale:** Natural element circle clustering and real-time motion physics
  - **Rejected Alternatives:** Static canvas, Full canvas rerendering`,
  },
  {
    uri: "knox://context/{file}",
    name: "File Architectural Context",
    mimeType: "text/markdown",
    description: "Contextual digest for any specific source file: active decisions, last touched actions, and dependency relations.",
    example: `## Knox File Context: src/parser.rs
- **Active Decisions:** 2 impacting parser
- **Last Action:** Refactored AST token stream (antigravity)
- **Lineage:** depends_on src/lexer.rs`,
  },
];

export const MCP_PROMPTS: McpPromptItem[] = [
  {
    name: "architectural-audit",
    description: "Instructs agent to evaluate code or staged changes against active ADR constraints and guardrails.",
    arguments: [
      { name: "files", type: "string", description: "Comma-separated list of files to audit", required: false },
      { name: "focus", type: "string", description: "Specific architectural concern (e.g. security, performance, persistence)", required: false },
    ],
    templatePreview: "Perform an architectural consistency audit on the target files using Knox guardrails and active decisions. Check for any regression against recorded ADRs...",
  },
  {
    name: "session-handover",
    description: "Compiles a clean session handover digest summarizing touched files, recorded actions, and pending tasks for the next agent or teammate.",
    arguments: [
      { name: "session_id", type: "string", description: "Session ID to summarize (defaults to current active session)", required: false },
    ],
    templatePreview: "Generate a comprehensive session handover summary including all recorded actions, architectural decisions, modified files, and open context items...",
  },
];
