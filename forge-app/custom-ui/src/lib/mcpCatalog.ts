/** From forge-app/manifest.yml → app.id (UUID segment). */
export const APP_ID = 'ad3c5fa9-3353-4115-94fb-33c85b36f461' as const;

export const FORGE_MCP_URL = `https://mcp.atlassian.com/forge/${APP_ID}` as const;

/** Tool keys declared under modules.rovo:mcp in manifest.yml. */
export const KNOX_MCP_TOOLS = [
  'knox-record-decision',
  'knox-check-guardrails',
  'knox-ask',
  'knox-trace',
  'knox-add-roster-user',
  'knox-create-ticket',
  'knox-import-confluence-adr',
  'knox-begin',
  'knox-context',
  'knox-handoff',
  'knox-update',
  'knox-check-diff',
  'knox-waive-guardrail',
  'knox-resolve-doubt',
  'knox-update-decision',
  'knox-delete-decision',
  'knox-index-jira',
  'knox-index-confluence',
] as const;

export type McpToolCategory = 'read' | 'write' | 'guardrail' | 'jira';
export type McpCategoryFilter = 'all' | McpToolCategory;
export type McpClientId = 'antigravity' | 'claude' | 'cursor';

export interface McpToolParam {
  name: string;
  type: 'string' | 'integer' | 'boolean';
  required: boolean;
  description: string;
}

export interface McpToolDef {
  name: string;
  title: string;
  category: McpToolCategory;
  actionVerb: 'GET' | 'CREATE' | 'UPDATE' | 'DELETE';
  description: string;
  params: McpToolParam[];
  examplePayload: Record<string, unknown>;
}

export const KNOX_MCP_TOOL_DEFS: readonly McpToolDef[] = [
  {
    name: 'knox-record-decision',
    title: 'Record Knox decision',
    category: 'write',
    actionVerb: 'CREATE',
    description:
      'Persist a Knox decision or doubt with summary, rationale, rejected alternatives, touched files, and optional Jira issue linkage.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key (e.g. DEV).' },
      { name: 'actor', type: 'string', required: true, description: 'Display name or agent identifier.' },
      { name: 'kind', type: 'string', required: true, description: 'decide | doubt | guardrail | note.' },
      { name: 'summary', type: 'string', required: true, description: 'Short title describing the decision.' },
      { name: 'rationale', type: 'string', required: false, description: 'Why this decision was chosen.' },
      { name: 'issueKey', type: 'string', required: false, description: 'Optional Jira issue key (e.g. DEV-42).' },
      { name: 'rejectedAlternatives', type: 'string', required: false, description: 'Comma-separated or JSON array.' },
      { name: 'files', type: 'string', required: false, description: 'Comma-separated file paths or globs.' },
      { name: 'tags', type: 'string', required: false, description: 'Comma-separated tags.' },
      { name: 'supersedesId', type: 'string', required: false, description: 'Decision UUID this record supersedes.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      actor: 'antigravity',
      kind: 'decide',
      summary: 'Use Forge SQL for decision storage',
      rationale: 'Runs 100% on Atlassian infrastructure.',
      rejectedAlternatives: 'External Postgres',
      files: 'src/adapters/forgeSqlStorage.ts',
    },
  },
  {
    name: 'knox-check-guardrails',
    title: 'Check Knox guardrails',
    category: 'guardrail',
    actionVerb: 'GET',
    description:
      'Evaluate proposed file paths and intent against active Knox guardrails, rejected alternatives, and unresolved doubts.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key.' },
      { name: 'files', type: 'string', required: true, description: 'Comma-separated file paths or globs.' },
      { name: 'intent', type: 'string', required: false, description: 'Short summary of planned change.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      files: 'src/adapters/forgeJiraAdapter.ts',
      intent: 'Create Jira follow-up ticket as acting user',
    },
  },
  {
    name: 'knox-ask',
    title: 'Ask Knox project memory',
    category: 'read',
    actionVerb: 'GET',
    description:
      'Answer a grounded question using stored Knox decisions, rationale, and causal lineage citations.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key.' },
      { name: 'question', type: 'string', required: true, description: 'Architectural or product question.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      question: 'Why did we choose Forge SQL over an external server?',
    },
  },
  {
    name: 'knox-trace',
    title: 'Trace Knox decision lineage',
    category: 'read',
    actionVerb: 'GET',
    description:
      'Walk causal ancestors and descendants around a root Knox decision within a configurable depth limit.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key.' },
      { name: 'decisionId', type: 'string', required: true, description: 'Knox decision UUID.' },
      { name: 'maxDepth', type: 'integer', required: false, description: 'Max BFS depth (default 4).' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      decisionId: 'demo-1',
      maxDepth: 4,
    },
  },
  {
    name: 'knox-add-roster-user',
    title: 'Add Knox roster user',
    category: 'jira',
    actionVerb: 'CREATE',
    description:
      'Register a real Jira user on the Knox project roster with a role and owned file path patterns.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key.' },
      { name: 'accountId', type: 'string', required: true, description: 'Atlassian accountId.' },
      { name: 'displayName', type: 'string', required: true, description: 'Human-readable name.' },
      { name: 'role', type: 'string', required: true, description: 'guardrail_owner | doubt_resolver | reviewer | contributor.' },
      { name: 'ownedPaths', type: 'string', required: false, description: 'Comma-separated file globs.' },
      { name: 'avatarUrl', type: 'string', required: false, description: 'Optional avatar URL.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      accountId: '5b10ac8d82e05b22cc7d4ef5',
      displayName: 'Dana Resolver',
      role: 'guardrail_owner',
      ownedPaths: 'src/adapters/*',
    },
  },
  {
    name: 'knox-create-ticket',
    title: 'Create Knox Jira ticket',
    category: 'jira',
    actionVerb: 'CREATE',
    description:
      'Create and assign a Jira issue from a Knox decision or doubt with pre-filled rationale and roster routing.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key.' },
      { name: 'decisionId', type: 'string', required: true, description: 'Source Knox decision UUID.' },
      { name: 'issueType', type: 'string', required: false, description: 'Jira issue type (e.g. Task).' },
      { name: 'assigneeAccountId', type: 'string', required: false, description: 'Optional explicit accountId.' },
      { name: 'summaryOverride', type: 'string', required: false, description: 'Optional Jira summary override.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      decisionId: 'demo-3',
      issueType: 'Task',
    },
  },
  {
    name: 'knox-import-confluence-adr',
    title: 'Import Confluence ADR',
    category: 'write',
    actionVerb: 'CREATE',
    description:
      'Fetch a Confluence Architecture Decision Record page and store it as a linked Knox decision node.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key.' },
      { name: 'pageId', type: 'string', required: true, description: 'Confluence page ID.' },
      { name: 'actor', type: 'string', required: true, description: 'Actor performing the import.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      pageId: '123456789',
      actor: 'architect',
    },
  },
  {
    name: 'knox-begin',
    title: 'Begin Knox session',
    category: 'write',
    actionVerb: 'CREATE',
    description:
      'Start or resume an AI coding session for a project and return a token-budgeted digest of active guardrails, decisions, and open doubts.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key for the Knox session.' },
      { name: 'actor', type: 'string', required: false, description: 'Optional agent or user identifier.' },
      { name: 'task', type: 'string', required: false, description: 'Optional task description used to rank relevant context.' },
      { name: 'budget', type: 'integer', required: false, description: 'Max approximate token budget (default 1200).' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      actor: 'antigravity',
      task: 'Implement Forge SQL migration',
      budget: 1200,
    },
  },
  {
    name: 'knox-context',
    title: 'Get Knox budgeted context',
    category: 'read',
    actionVerb: 'GET',
    description:
      'Retrieve token-budgeted Knox context scoped to project overview, file, symbol, search query, or full architectural audit summary.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key whose decision graph should be queried.' },
      { name: 'view', type: 'string', required: false, description: 'Context view mode — context, file, symbol, query, or audit.' },
      { name: 'filePath', type: 'string', required: false, description: 'Primary file path for file-scoped context ranking.' },
      { name: 'files', type: 'string', required: false, description: 'Comma-separated file paths for multi-file context ranking.' },
      { name: 'symbols', type: 'string', required: false, description: 'Comma-separated symbol names for symbol-scoped context ranking.' },
      { name: 'query', type: 'string', required: false, description: 'Natural-language query for relevance ranking.' },
      { name: 'budget', type: 'integer', required: false, description: 'Max approximate token budget (default 1200).' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      view: 'file',
      filePath: 'src/adapters/forgeSqlStorage.ts',
      budget: 1200,
    },
  },
  {
    name: 'knox-handoff',
    title: 'Handoff Knox session',
    category: 'write',
    actionVerb: 'UPDATE',
    description:
      'Close an active Knox coding session and generate a compact handoff digest summarizing captured decisions and remaining open doubts.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key owning the session.' },
      { name: 'sessionId', type: 'string', required: true, description: 'Knox session UUID returned by knox-begin.' },
      { name: 'budget', type: 'integer', required: false, description: 'Max approximate token budget for the handoff digest (default 800).' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      sessionId: 'session-uuid-1234',
      budget: 800,
    },
  },
  {
    name: 'knox-update',
    title: 'Ingest transcript or log into Knox',
    category: 'write',
    actionVerb: 'CREATE',
    description:
      'Deterministically extract decisions, doubts, and guardrails from an AI transcript, JSON export, git log, or markdown text, with optional dry-run preview.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key where extracted decisions will be stored.' },
      { name: 'raw', type: 'string', required: true, description: 'Raw transcript, JSONL, git log, or markdown/text to parse.' },
      { name: 'toolHint', type: 'string', required: false, description: 'Source format — auto, antigravity, claude, cursor, chatgpt, git, or generic.' },
      { name: 'actor', type: 'string', required: false, description: 'Optional actor name to attribute extracted entries to.' },
      { name: 'dryRun', type: 'boolean', required: false, description: 'When true, preview extracted entries without writing to Knox storage.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      raw: '[antigravity] DECIDE: Use Forge SQL for decision storage',
      toolHint: 'antigravity',
      dryRun: true,
    },
  },
  {
    name: 'knox-check-diff',
    title: 'Check git diff against Knox guardrails',
    category: 'guardrail',
    actionVerb: 'GET',
    description:
      'Evaluate a unified git diff (and optional commit SHA or Jira issue key) against active Knox guardrails, rejected alternatives, and waivers.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key whose guardrails should be evaluated.' },
      { name: 'diff', type: 'string', required: true, description: 'Unified git diff text whose changed files and added lines will be checked.' },
      { name: 'commitSha', type: 'string', required: false, description: 'Optional git commit SHA associated with this diff.' },
      { name: 'issueKey', type: 'string', required: false, description: 'Optional Jira issue key used to match issue-scoped guardrail waivers.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      diff: 'diff --git a/src/adapters/forgeSqlStorage.ts b/src/adapters/forgeSqlStorage.ts\n+ALTER TABLE',
      issueKey: 'DEMO-42',
    },
  },
  {
    name: 'knox-waive-guardrail',
    title: 'Waive Knox guardrail',
    category: 'guardrail',
    actionVerb: 'UPDATE',
    description:
      'Record an audit-trailed owner waiver on a Knox guardrail without deleting it, optionally scoped to a specific Jira issue key.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key owning the guardrail.' },
      { name: 'decisionId', type: 'string', required: true, description: 'Knox guardrail UUID to waive.' },
      { name: 'waivedBy', type: 'string', required: false, description: 'Owner name or accountId approving the waiver (defaults to current account).' },
      { name: 'reason', type: 'string', required: true, description: 'Audit-trail justification for waiving this guardrail.' },
      { name: 'issueKey', type: 'string', required: false, description: 'Optional Jira issue key to scope this waiver to (for example DEV-42).' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      decisionId: 'demo-guardrail-1',
      reason: 'Approved temporary migration exception',
      issueKey: 'DEMO-42',
    },
  },
  {
    name: 'knox-resolve-doubt',
    title: 'Resolve Knox doubt',
    category: 'write',
    actionVerb: 'UPDATE',
    description:
      'Mark an open Knox doubt as resolved with an explanation note documenting the final architectural resolution.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key owning the doubt.' },
      { name: 'decisionId', type: 'string', required: true, description: 'Knox doubt UUID to mark as resolved.' },
      { name: 'resolutionNote', type: 'string', required: true, description: 'Explanation of how the doubt was resolved.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      decisionId: 'demo-doubt-1',
      resolutionNote: 'Confirmed Forge SQL handles all required query paths.',
    },
  },
  {
    name: 'knox-update-decision',
    title: 'Update Knox decision',
    category: 'write',
    actionVerb: 'UPDATE',
    description:
      'Update mutable fields on an existing Knox decision node such as summary, rationale, affected files, tags, symbols, or current status.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key owning the decision.' },
      { name: 'decisionId', type: 'string', required: true, description: 'Knox decision UUID to update.' },
      { name: 'summary', type: 'string', required: false, description: 'Updated short title for the decision.' },
      { name: 'rationale', type: 'string', required: false, description: 'Updated rationale explaining the decision.' },
      { name: 'files', type: 'string', required: false, description: 'Comma-separated or JSON-array file paths touched by this decision.' },
      { name: 'tags', type: 'string', required: false, description: 'Comma-separated or JSON-array tags for discovery.' },
      { name: 'symbols', type: 'string', required: false, description: 'Comma-separated or JSON-array code symbols associated with this decision.' },
      { name: 'isCurrent', type: 'boolean', required: false, description: 'Whether this decision remains active and current in the graph.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      decisionId: 'demo-1',
      rationale: 'Updated after production load verification.',
    },
  },
  {
    name: 'knox-delete-decision',
    title: 'Delete Knox decision',
    category: 'write',
    actionVerb: 'DELETE',
    description:
      'Permanently delete a Knox decision node and its incident causal relations from the project graph (admin only).',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key owning the decision.' },
      { name: 'decisionId', type: 'string', required: true, description: 'Knox decision UUID to delete.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      decisionId: 'demo-obsolete-1',
    },
  },
  {
    name: 'knox-index-jira',
    title: 'Index Jira issues into Knox',
    category: 'jira',
    actionVerb: 'CREATE',
    description:
      'Index Jira issues and comments (by issue key, JQL, or project) into Knox decisions and doubts with Jira and GitHub link provenance.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key to store indexed decisions under.' },
      { name: 'issueKey', type: 'string', required: false, description: 'Optional single Jira issue key to index (for example KNOX-12).' },
      { name: 'jql', type: 'string', required: false, description: 'Optional JQL filter to select Jira issues for indexing.' },
      { name: 'limit', type: 'integer', required: false, description: 'Maximum number of Jira issues to scan (1 to 50).' },
      { name: 'dryRun', type: 'boolean', required: false, description: 'When true, preview matched issues without writing to Knox storage.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      limit: 20,
      dryRun: true,
    },
  },
  {
    name: 'knox-index-confluence',
    title: 'Index Confluence ADRs into Knox',
    category: 'write',
    actionVerb: 'CREATE',
    description:
      'Index a Confluence page (by page ID or URL) or an entire Confluence space (by space key) into Knox decisions with Confluence provenance.',
    params: [
      { name: 'projectKey', type: 'string', required: true, description: 'Jira project key to store indexed Confluence ADRs under.' },
      { name: 'pageIdOrUrl', type: 'string', required: false, description: 'Confluence page numeric ID or full Confluence page URL.' },
      { name: 'spaceKey', type: 'string', required: false, description: 'Confluence space key to batch-index pages from (for example ENG).' },
      { name: 'limit', type: 'integer', required: false, description: 'Maximum number of Confluence pages to scan (1 to 50).' },
      { name: 'dryRun', type: 'boolean', required: false, description: 'When true, preview matched pages without writing to Knox storage.' },
    ],
    examplePayload: {
      projectKey: 'DEMO',
      spaceKey: 'ENG',
      limit: 20,
      dryRun: true,
    },
  },
];

export interface McpClientSnippetDef {
  id: McpClientId;
  label: string;
  configPath: string;
  notes: string;
}

export const MCP_CLIENT_SNIPPETS: readonly McpClientSnippetDef[] = [
  {
    id: 'antigravity',
    label: 'Antigravity',
    configPath: '~/.gemini/antigravity/mcp_config.json',
    notes: 'Connects Antigravity directly via native Streamable HTTP serverUrl (do not use mcp-remote).',
  },
  {
    id: 'claude',
    label: 'Claude',
    configPath: '~/.claude.json / claude_desktop_config.json',
    notes: 'Works in Claude Code and Claude Desktop with native Streamable HTTP OAuth.',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    configPath: '.cursor/mcp.json',
    notes: 'Connects Cursor Agent directly via Streamable HTTP url (do not use mcp-remote).',
  },
];

export function filterMcpTools(category: McpCategoryFilter): McpToolDef[] {
  if (category === 'all') return [...KNOX_MCP_TOOL_DEFS];
  return KNOX_MCP_TOOL_DEFS.filter((t) => t.category === category);
}

export function buildMcpClientSnippet(client: McpClientId): string {
  const serverConfig =
    client === 'antigravity'
      ? { disabled: false, serverUrl: FORGE_MCP_URL }
      : client === 'claude'
        ? { type: 'http', url: FORGE_MCP_URL }
        : { url: FORGE_MCP_URL };

  const entry = {
    mcpServers: {
      'knox-forge': serverConfig,
    },
  };
  return JSON.stringify(entry, null, 2);
}
