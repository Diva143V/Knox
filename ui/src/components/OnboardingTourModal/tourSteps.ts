import type { TourStepDef } from "@/types/tour";

export const TOUR_STEPS: TourStepDef[] = [
  {
    id: "welcome",
    tabId: "dashboard",
    stepNumber: 1,
    badge: "Architecture Memory",
    badgeVariant: "default",
    title: "Persistent Knowledge Graph for AI Coding Agents",
    subtitle: "Eliminate context drift and prevent token-wasting re-indexing across coding sessions.",
    description:
      "Knox acts as a local, deterministic brain for your AI agents (Antigravity, Cursor, Claude, Copilot). It automatically records architectural choices, touched code symbols, and causal file relationships so agents never forget past context or undo each other's work.",
    highlights: [
      {
        iconName: "Zap",
        label: "Zero Token Waste",
        detail: "Agents query high-density Markdown digests instead of burning thousands of context tokens re-reading files.",
      },
      {
        iconName: "GitBranch",
        label: "Causal Provenance",
        detail: "Every code change is linked to its rationale, rejected alternatives, and parent agent session.",
      },
      {
        iconName: "ShieldCheck",
        label: "Architectural Guardrails",
        detail: "Flag conflicting edits and breaking design regressions before commits touch your repository.",
      },
    ],
    visual: { type: "welcome-concept" },
  },
  {
    id: "dashboard",
    tabId: "dashboard",
    stepNumber: 2,
    badge: "Telemetry & KPIs",
    badgeVariant: "secondary",
    title: "Live Project Health & Activity Pulse",
    subtitle: "High-level index metrics, recent agent activity timeline, and quick-launch actions.",
    description:
      "The Dashboard gives you an immediate pulse on your repository's architectural health. Monitor indexed action counts, active agent sessions, file clusters, and recent human vs AI editing velocity in real time.",
    highlights: [
      {
        iconName: "LayoutDashboard",
        label: "Quick KPI Telemetry",
        detail: "Track total indexed actions, causal edges, active sessions, and stale file counters at a glance.",
      },
      {
        iconName: "Activity",
        label: "Activity Pulse Timeline",
        detail: "Chronological audit trail of edits performed across Antigravity, Cursor, Claude, and manual commits.",
      },
      {
        iconName: "FolderGit2",
        label: "Scoped Intelligence",
        detail: "Switch focus instantly between your global multi-project knowledge base and specific repository folders.",
      },
    ],
    visual: { type: "dashboard-kpi" },
  },
  {
    id: "graph",
    tabId: "graph",
    stepNumber: 3,
    badge: "Cosmos & Cards Canvas",
    badgeVariant: "plan",
    title: "Interactive Visual Knowledge Graph",
    subtitle: "Explore causal dependency trees with live dynamic D3 physics motion.",
    description:
      "Powered by @xyflow/react and continuous live D3 force simulation, the Graph Canvas renders project architecture in two views: radiant Cosmos Orbs and structured Cards.",
    highlights: [
      {
        iconName: "Orbit",
        label: "Cosmos Orb Mode",
        detail: "Radiant element circles with role-based glowing auras (Decide in gold, Plan in cyan, Write in emerald, Debug in rose).",
      },
      {
        iconName: "Atom",
        label: "Live Dynamic Physics",
        detail: "Continuous D3 physics simulation allows you to grab, drag, and shake nodes in satisfying real-time motion.",
      },
      {
        iconName: "Network",
        label: "Semantic Causal Edges",
        detail: "Visually trace depends_on, implements, verifies, and supersedes relations with cardinal routing.",
      },
    ],
    visual: { type: "graph-cosmos" },
  },
  {
    id: "query",
    tabId: "query",
    stepNumber: 4,
    badge: "FTS5 Search Engine",
    badgeVariant: "secondary",
    title: "Semantic Search Across Project Memory",
    subtitle: "Instant answers to 'Why was this changed?' and 'Who decided this trade-off?'.",
    description:
      "SQLite FTS5-powered search engine allows developers and AI agents to query past decisions, touched symbols, file histories, and architectural trade-offs in sub-millisecond time.",
    highlights: [
      {
        iconName: "Search",
        label: "Full-Text Search",
        detail: "Deeply queries action summaries, ADR rationales, rejected alternatives, and code symbols.",
      },
      {
        iconName: "Filter",
        label: "Multi-Filter Facets",
        detail: "Slice and filter by actor (gemini, cursor, claude), action intent (write, debug, decide), or file path.",
      },
      {
        iconName: "Layers",
        label: "Causal Deep-Inspection",
        detail: "Click any result to jump to the node, view parent decisions, and trace affected blast radius.",
      },
    ],
    visual: { type: "query-search" },
  },
  {
    id: "ingest",
    tabId: "ingest",
    stepNumber: 5,
    badge: "Retroactive Ingestion",
    badgeVariant: "default",
    title: "Bootstrap Project History in Seconds",
    subtitle: "Convert existing AI conversation logs into a persistent knowledge graph.",
    description:
      "Drag and drop or browse conversation transcripts from Antigravity (transcript.jsonl), Claude, or Cursor to automatically extract actions, code diffs, and architectural decisions retroactively.",
    highlights: [
      {
        iconName: "FileInput",
        label: "Drag & Drop Ingestion",
        detail: "Easily ingest single session transcripts or entire agent log directories with real-time parsing progress.",
      },
      {
        iconName: "Cpu",
        label: "Heuristic Action Grouping",
        detail: "Intelligently aggregates repetitive tool calls into structured human-readable intentions.",
      },
      {
        iconName: "CheckCircle2",
        label: "Atomic Persistence",
        detail: "Extracted graph nodes, file edges, and causal links are committed safely into your local Knox database.",
      },
    ],
    visual: { type: "ingest-dropzone" },
  },
  {
    id: "scanner",
    tabId: "scanner",
    stepNumber: 6,
    badge: "Pre-Commit Guardrails",
    badgeVariant: "warning",
    title: "Verify Git Changes Against Architectural Rules",
    subtitle: "Prevent accidental architectural regressions before you commit or merge.",
    description:
      "Inspects your currently git-staged changes (git diff --cached) against Knox's recorded ADRs and decisions, alerting you whenever code modifications violate established architectural constraints.",
    highlights: [
      {
        iconName: "ShieldAlert",
        label: "Architectural Conflict Checks",
        detail: "Flags when uncommitted edits contradict active architectural decisions or ADR rationale.",
      },
      {
        iconName: "Clock",
        label: "Stale Node Detection",
        detail: "Highlights files that have evolved in code without recorded context updates from recent agent sessions.",
      },
      {
        iconName: "GitBranch",
        label: "Pre-Commit Git Hook",
        detail: "Install with 'knox hook install' for automatic zero-friction pre-commit verification.",
      },
    ],
    visual: { type: "scanner-diff" },
  },
  {
    id: "mcp",
    tabId: "mcp",
    stepNumber: 7,
    badge: "14 Tools & Resources",
    badgeVariant: "outline",
    title: "Direct Bridge for AI Coding Assistants",
    subtitle: "Connect Antigravity, Cursor, Claude Desktop, and Gemini CLI in 1 click.",
    description:
      "Knox exposes a native Model Context Protocol (MCP) server over standard I/O (knox serve --stdio) equipped with 14 specialized tools, native resources (knox://...), and prompt templates.",
    highlights: [
      {
        iconName: "PlugZap",
        label: "1-Click Auto-Configuration",
        detail: "Automatic discovery and direct JSON config injection into Cursor, Claude, Antigravity, and Zed.",
      },
      {
        iconName: "Sparkles",
        label: "Smart Implicit Auto-Sessions",
        detail: "Agents record actions directly without needing explicit session creation boilerplate.",
      },
      {
        iconName: "BookOpen",
        label: "Token-Compact Markdown",
        detail: "Context tools return compact bullet digests instead of raw JSON, saving over 60% of agent context window tokens.",
      },
    ],
    visual: { type: "mcp-bridge" },
  },
  {
    id: "workspace",
    tabId: "workspace",
    stepNumber: 8,
    badge: "Power-User Workflows",
    badgeVariant: "secondary",
    title: "Multi-Project Management & Fast Navigation",
    subtitle: "Fly across your codebase and knowledge graph with rapid hotkeys.",
    description:
      "Manage multiple project repositories from a single unified global vault, and navigate any action, file, or view instantly using the universal Command Palette (Ctrl+K).",
    highlights: [
      {
        iconName: "FolderGit2",
        label: "Multi-Workspace Vault",
        detail: "Switch scopes directly between different repositories or keep an umbrella multi-repo overview.",
      },
      {
        iconName: "Terminal",
        label: "Universal Command Palette",
        detail: "Press Ctrl+K anywhere to search indexed actions, jump to files, or toggle views instantly.",
      },
      {
        iconName: "Keyboard",
        label: "Keyboard-First Ergonomics",
        detail: "Jump to views instantly: G D (Dashboard), G G (Graph), G Q (Query), G M (MCP), G W (Workspace).",
      },
    ],
    visual: { type: "workspace-shortcuts" },
  },
  {
    id: "ready",
    stepNumber: 9,
    badge: "Ready to Explore",
    badgeVariant: "success",
    title: "Knox is Ready to Manage Your AI Workflows",
    subtitle: "Choose how you want to begin exploring your knowledge graph.",
    description:
      "Your local Knox engine is armed and ready. Start an agent session in your IDE, inspect your repository dependencies, or ingest existing transcripts to bootstrap your project history.",
    highlights: [
      {
        iconName: "Orbit",
        label: "Explore Knowledge Graph",
        detail: "View your project nodes, causal branches, and live physics simulation on canvas.",
      },
      {
        iconName: "FileInput",
        label: "Bootstrap Project History",
        detail: "Drag and drop your past Antigravity or Cursor conversation logs.",
      },
      {
        iconName: "PlugZap",
        label: "Connect AI IDE Agents",
        detail: "Copy the standard MCP snippet or auto-configure your IDE in the MCP view.",
      },
    ],
    visual: { type: "ready-completion" },
  },
];

export const MCP_SAMPLE_SNIPPET = `{
  "mcpServers": {
    "knox": {
      "command": "knox",
      "args": ["serve", "--stdio"]
    }
  }
}`;
