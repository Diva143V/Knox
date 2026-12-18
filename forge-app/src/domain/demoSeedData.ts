import type {
  DecisionKind,
  DecisionRelation,
  DecisionSignificance,
  KnoxDecision,
  RelationType,
  RosterMember,
  RosterRole,
} from './types';

export interface DemoSeedNodeSpec {
  /** Stable logical ID used in DemoBridgeAdapter & relation wiring. */
  key: string;
  actor: string;
  kind: DecisionKind;
  summary: string;
  rationale: string;
  rejectedAlternatives: string[];
  files: string[];
  tags: string[];
  symbols?: string[];
  significance?: DecisionSignificance;
  issueKey?: string;
  commitSha?: string;
  prNumber?: number;
  repositorySlug?: string;
  contextSummary?: string;
  /** Optional resolution note when kind === 'doubt' and pre-resolved. */
  resolutionNote?: string;
  /** Optional createdAt offset in days ago (for realistic trend charts). */
  daysAgo?: number;
}

export interface DemoSeedRelationSpec {
  sourceKey: string;
  targetKey: string;
  relationType: RelationType;
}

export interface DemoRosterSeedSpec {
  accountId: string;
  displayName: string;
  role: RosterRole;
  ownedPaths: string[];
}

export const KNOX_DEMO_ROSTER: readonly DemoRosterSeedSpec[] = [
  {
    accountId: 'demo-alex',
    displayName: 'Alex Chen',
    role: 'guardrail_owner',
    ownedPaths: ['forge-app/src/adapters/*', 'forge-app/src/domain/types.ts'],
  },
  {
    accountId: 'demo-priya',
    displayName: 'Priya Shah',
    role: 'doubt_resolver',
    ownedPaths: ['forge-app/src/domain/*', 'forge-app/src/runtime/*'],
  },
  {
    accountId: 'demo-sam',
    displayName: 'Sam Ortiz',
    role: 'contributor',
    ownedPaths: ['forge-app/custom-ui/*'],
  },
  {
    accountId: 'demo-maya',
    displayName: 'Maya Lin',
    role: 'guardrail_owner',
    ownedPaths: ['forge-app/src/actions/*', 'forge-app/src/resolvers/*'],
  },
  {
    accountId: 'demo-liam',
    displayName: 'Liam Patel',
    role: 'contributor',
    ownedPaths: ['src/*', 'docs/*'],
  },
];

export const KNOX_DEMO_NODES: readonly DemoSeedNodeSpec[] = [
  // =========================================================================
  // Cluster A — Core Storage, Forge SQL & Runs on Atlassian (Depth 0 -> 4)
  // =========================================================================
  {
    key: 'demo-1',
    actor: 'alex.chen',
    kind: 'decide',
    summary: 'Store the Knox decision graph in Forge SQL (100% Forge-hosted)',
    rationale:
      'Keeps Decision Intelligence in-tenant under Runs on Atlassian so Connect AI Editors (rovo:mcp) and Rovo share one StoragePort without operating an external app server.',
    rejectedAlternatives: [
      'Forge Remote external Postgres',
      'Store the entire graph in a single 240 KiB KVS blob',
    ],
    files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
    tags: ['architecture', 'forge-sql', 'decision'],
    symbols: ['ForgeSqlStorageAdapter', 'StoragePort'],
    significance: 'major',
    issueKey: 'KNOX-101',
    commitSha: '9551a3a000000000000000000000000000000001',
    prNumber: 1,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 24,
  },
  {
    key: 'demo-2',
    actor: 'alex.chen',
    kind: 'guardrail',
    summary: 'Contain all @forge/sql queries inside ForgeSqlStorageAdapter',
    rationale:
      'Architecture Rule for knox-check-guardrails and knox-check-diff: preserves a swappable StoragePort seam for Vitest without the Forge runtime.',
    rejectedAlternatives: [
      'Raw SQL outside storage',
      'Inline sql.prepare calls in UI resolvers',
    ],
    files: [
      'forge-app/src/adapters/forgeSqlStorage.ts',
      'forge-app/src/domain/types.ts',
    ],
    tags: ['architecture-rule', 'seams', 'knox-check-guardrails'],
    symbols: ['StoragePort', 'ForgeSqlStorageAdapter'],
    significance: 'major',
    issueKey: 'KNOX-101',
    commitSha: 'f501baf000000000000000000000000000000002',
    prNumber: 13,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 21,
  },
  {
    key: 'demo-8',
    actor: 'priya.shah',
    kind: 'doubt',
    summary: 'Open Question: must storage delete knox_relations when a decision is removed?',
    rationale:
      'Forge SQL omits ON DELETE CASCADE; Question Resolver investigated whether deleteDecision must clean child edges.',
    rejectedAlternatives: ['Leave orphan relation rows'],
    files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
    tags: ['open-question', 'forge-sql', 'knox-resolve-doubt'],
    symbols: ['deleteDecision'],
    significance: 'major',
    issueKey: 'KNOX-102',
    resolutionNote:
      'Resolved with knox-resolve-doubt: ForgeSqlStorageAdapter.deleteDecision removes incident knox_relations rows before deleting the decision.',
    daysAgo: 18,
  },
  {
    key: 'demo-10',
    actor: 'alex.chen',
    kind: 'decide',
    summary: 'T-P3: Bound Forge SQL queries with inline LIMIT and add 429/5xx HTTP retry resilience',
    rationale:
      'Prevents unbounded table scans on large Jira projects and wraps Jira/Confluence REST calls in exponential backoff with Retry-After support.',
    rejectedAlternatives: [
      'Parameterized LIMIT bindings unsupported by Forge SQL',
      'Fail immediately on transient 429 rate-limit responses',
    ],
    files: [
      'forge-app/src/adapters/forgeSqlStorage.ts',
      'forge-app/src/adapters/httpRetry.ts',
    ],
    tags: ['resilience', 'forge-sql', 'http-retry', 'T-P3'],
    symbols: ['withRetry', 'ForgeSqlStorageAdapter'],
    significance: 'major',
    issueKey: 'KNOX-102',
    commitSha: '50a7e03000000000000000000000000000000003',
    prNumber: 14,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 12,
  },
  {
    key: 'demo-11',
    actor: 'priya.shah',
    kind: 'decide',
    summary: 'Ticket 02: Narrow StoragePort and centralize filtering in decisionStore',
    rationale:
      'Moves query filtering and status-report aggregation out of scattered resolver helpers into decisionStore behind a narrower StoragePort seam.',
    rejectedAlternatives: ['Duplicate SQL and in-memory filter predicates across adapters'],
    files: [
      'forge-app/src/domain/decisionStore.ts',
      'forge-app/src/domain/types.ts',
    ],
    tags: ['architecture', 'seams', 'ticket-02'],
    symbols: ['StoragePort', 'filterAndPaginateDecisions', 'buildStatusReport'],
    significance: 'major',
    issueKey: 'KNOX-102',
    commitSha: '3863726000000000000000000000000000000004',
    prNumber: 15,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 5,
  },

  // =========================================================================
  // Cluster B — Auth, RBAC, Entrypoint Runtime & Jira Attribution
  // =========================================================================
  {
    key: 'demo-3',
    actor: 'alex.chen',
    kind: 'guardrail',
    summary: 'Create Jira issues and search users with api.asUser()',
    rationale:
      'Architecture Rule for knox-create-ticket: respects the invoking user and attributes follow-up tickets to the real developer, not the app principal.',
    rejectedAlternatives: ['Use api.asApp() for user-triggered ticket creation'],
    files: ['forge-app/src/adapters/forgeJiraAdapter.ts'],
    tags: ['architecture-rule', 'jira', 'knox-create-ticket'],
    symbols: ['ForgeJiraAdapter'],
    significance: 'major',
    issueKey: 'KNOX-103',
    commitSha: 'b6c6645000000000000000000000000000000005',
    prNumber: 13,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 20,
  },
  {
    key: 'demo-12',
    actor: 'maya.lin',
    kind: 'decide',
    summary: 'T-A11: Introduce AuthorizationPolicy RBAC with Team & Permissions roles',
    rationale:
      'Separates guardrail_owner (Policy Owner), doubt_resolver (Question Resolver), and contributor capabilities with codebase area path globs for ticket routing.',
    rejectedAlternatives: ['Allow any Jira project user to approve Architecture Rule exceptions'],
    files: [
      'forge-app/src/domain/authPolicy.ts',
      'forge-app/src/domain/rosterEngine.ts',
    ],
    tags: ['rbac', 'team-permissions', 'T-A11'],
    symbols: ['AuthorizationPolicy', 'RosterEngine'],
    significance: 'major',
    issueKey: 'KNOX-103',
    commitSha: '67c827f000000000000000000000000000000006',
    prNumber: 12,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 16,
  },
  {
    key: 'demo-13',
    actor: 'maya.lin',
    kind: 'decide',
    summary: 'T-P1: Enforce server-side RBAC across actions, issuePanelResolver, and projectPageResolver',
    rationale:
      'Every mutation and read entrypoint validates capabilities server-side rather than trusting Custom UI button visibility.',
    rejectedAlternatives: ['Client-only role checks in React views'],
    files: [
      'forge-app/src/actions/index.ts',
      'forge-app/src/resolvers/projectPageResolver.ts',
      'forge-app/src/resolvers/issuePanelResolver.ts',
    ],
    tags: ['security', 'rbac', 'T-P1'],
    symbols: ['authorize', 'authorizeAction'],
    significance: 'major',
    issueKey: 'KNOX-104',
    commitSha: 'bb619ee000000000000000000000000000000007',
    prNumber: 14,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 13,
  },
  {
    key: 'demo-14',
    actor: 'maya.lin',
    kind: 'decide',
    summary: 'Grant contributor read+mutate to Jira Browse users on unlisted or empty roster',
    rationale:
      'Avoids locking out new Jira teammates before an admin configures Team & Permissions, while still reserving Approve Exception for Policy Owners.',
    rejectedAlternatives: ['Block all reads and writes until a roster entry is manually created'],
    files: ['forge-app/src/domain/authPolicy.ts'],
    tags: ['rbac', 'onboarding', 'auth-policy'],
    symbols: ['resolveCapabilities'],
    significance: 'major',
    issueKey: 'KNOX-104',
    commitSha: '1dfddd9000000000000000000000000000000008',
    prNumber: 15,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 8,
  },
  {
    key: 'demo-15',
    actor: 'sam.ortiz',
    kind: 'decide',
    summary: 'T-P4: Fail-closed UI CapabilitySet gating across modals, RosterView, and issuePanel',
    rationale:
      'UI controls start disabled until getCapabilities resolves, preventing unauthorized actions from flickering or firing during initial load.',
    rejectedAlternatives: ['Default UI capabilities to true before bridge hydration'],
    files: [
      'forge-app/custom-ui/src/context/KnoxWorkspace.tsx',
      'forge-app/src/frontend/issuePanel.tsx',
    ],
    tags: ['rbac', 'ui-gating', 'T-P4'],
    symbols: ['CapabilitySet', 'KnoxWorkspace'],
    significance: 'major',
    issueKey: 'KNOX-105',
    commitSha: '6a46b95000000000000000000000000000000009',
    prNumber: 14,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 11,
  },
  {
    key: 'demo-16',
    actor: 'priya.shah',
    kind: 'decide',
    summary: 'Ticket 01: Unify AuthPolicy capabilities and extract EntrypointRuntime',
    rationale:
      'Eliminates duplicated capability derivation and Forge runtime wiring across actions, projectPageResolver, and issuePanelResolver.',
    rejectedAlternatives: ['Maintain three separate authorization helpers per entrypoint'],
    files: [
      'forge-app/src/domain/authPolicy.ts',
      'forge-app/src/runtime/entrypointRuntime.ts',
    ],
    tags: ['architecture', 'seams', 'ticket-01'],
    symbols: ['EntrypointRuntime', 'AuthPolicy'],
    significance: 'major',
    issueKey: 'KNOX-105',
    commitSha: 'b1ca777000000000000000000000000000000010',
    prNumber: 15,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 4,
  },
  {
    key: 'demo-7',
    actor: 'antigravity',
    kind: 'doubt',
    summary: 'Open Question: confirm 429 retry backoff when knox-create-ticket storms fire',
    rationale:
      'Concurrent Architecture Rule findings could burst Jira REST. Leave open so Question Resolvers can demo knox-resolve-doubt.',
    rejectedAlternatives: ['Silently drop failed issue creation requests'],
    files: [
      'forge-app/src/adapters/forgeJiraAdapter.ts',
      'forge-app/src/adapters/httpRetry.ts',
    ],
    tags: ['open-question', 'jira', 'knox-create-ticket', 'resilience'],
    symbols: ['withRetry', 'ForgeJiraAdapter'],
    significance: 'major',
    issueKey: 'KNOX-103',
    daysAgo: 3,
  },

  // =========================================================================
  // Cluster C — Connect AI Editors, Rovo Agent & Streamable HTTP MCP
  // =========================================================================
  {
    key: 'demo-4',
    actor: 'cursor-agent',
    kind: 'decide',
    summary: 'Expose one action catalog to both rovo:agent and rovo:mcp',
    rationale:
      'Connect AI Editors (Cursor, Claude, Antigravity) and in-Jira Rovo must share knox-begin, knox-ask, knox-record-decision, and knox-check-diff so tool catalogs cannot drift.',
    rejectedAlternatives: ['Maintain separate MCP and Rovo handler implementations'],
    files: ['forge-app/src/actions/index.ts', 'forge-app/manifest.yml'],
    tags: ['connect-ai-editors', 'rovo', 'mcp', 'knox-check-diff'],
    symbols: ['knox-rovo-mcp', 'knox-rovo-agent'],
    significance: 'major',
    issueKey: 'KNOX-106',
    commitSha: 'f03f3d2000000000000000000000000000000011',
    prNumber: 10,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 19,
  },
  {
    key: 'demo-5',
    actor: 'sam.ortiz',
    kind: 'note',
    summary: 'User ticket DEMO-101: document Streamable HTTP MCP URL for Connect AI Editors',
    rationale:
      'Context Note from a user/Jira request: judges must configure serverUrl/url (not mcp-remote) after OAuth. Linked for knox-create-ticket / Import Knowledge demos.',
    rejectedAlternatives: ['Keep mcp-remote SSE snippets that fail with -32020'],
    files: [
      'forge-app/custom-ui/src/components/views/McpView.tsx',
      'docs/MCP_SERVER_URL_CONFIG.md',
    ],
    tags: ['context-note', 'user-ticket', 'mcp', 'connect-ai-editors'],
    issueKey: 'DEMO-101',
    significance: 'major',
    daysAgo: 10,
  },
  {
    key: 'demo-6',
    actor: 'claude-code',
    kind: 'decide',
    summary: 'Ship MCP_SERVER_URL_CONFIG docs and native Streamable HTTP McpView snippets',
    rationale:
      'Closes DEMO-101: replaces legacy mcp-remote SSE config with native Streamable HTTP serverUrl/url snippets for Cursor, Claude, and Antigravity.',
    rejectedAlternatives: ['Document only in a private Confluence page'],
    files: [
      'docs/MCP_SERVER_URL_CONFIG.md',
      'forge-app/custom-ui/src/components/views/McpView.tsx',
      'forge-app/custom-ui/src/lib/mcpCatalog.ts',
    ],
    tags: ['decision', 'mcp', 'ticket-solved', 'knox-ask'],
    issueKey: 'DEMO-101',
    commitSha: '6f9c5f1000000000000000000000000000000012',
    prNumber: 15,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 9,
  },
  {
    key: 'demo-17',
    actor: 'maya.lin',
    kind: 'decide',
    summary: 'Resolve MCP actor via Forge context or Jira /myself fallback',
    rationale:
      'Ensures external Connect AI Editors sessions attribute recorded Decisions to the authenticated Atlassian account instead of anonymous.',
    rejectedAlternatives: ['Default all rovo:mcp writes to a static service actor string'],
    files: ['forge-app/src/actions/index.ts'],
    tags: ['mcp', 'auth', 'attribution'],
    symbols: ['unwrapContext'],
    significance: 'major',
    issueKey: 'KNOX-106',
    commitSha: 'dc7179e000000000000000000000000000000013',
    prNumber: 14,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 9,
  },
  {
    key: 'demo-18',
    actor: 'maya.lin',
    kind: 'decide',
    summary: 'Sync MCP tool catalog and inspector with all 18 manifest tools',
    rationale:
      'Prevents schema drift between manifest.yml rovo:mcp tools and the Custom UI Connect AI Editors inspector.',
    rejectedAlternatives: ['Hand-maintain a partial 8-tool list in McpView'],
    files: [
      'forge-app/manifest.yml',
      'forge-app/custom-ui/src/lib/mcpCatalog.ts',
    ],
    tags: ['mcp', 'catalog', 'connect-ai-editors'],
    symbols: ['MCP_TOOL_CATALOG'],
    significance: 'minor',
    issueKey: 'KNOX-107',
    commitSha: 'a8676e0000000000000000000000000000000014',
    prNumber: 14,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 9,
  },
  {
    key: 'demo-19',
    actor: 'cursor-agent',
    kind: 'decide',
    summary: 'T-P2: Add agent resolve/update/delete parity, input bounds, and trigger alert dedupe',
    rationale:
      'Gives Rovo/MCP agents full CRUD parity over Decisions and Open Questions while bounding payload lengths and deduplicating repeated issue-trigger alerts.',
    rejectedAlternatives: ['Restrict deleteDecision and resolveDoubt to Jira UI clicks only'],
    files: [
      'forge-app/src/actions/index.ts',
      'forge-app/src/actions/schemas.ts',
      'forge-app/src/resolvers/triggerHandler.ts',
    ],
    tags: ['mcp', 'crud-parity', 'T-P2'],
    symbols: ['knoxUpdateDecision', 'knoxDeleteDecision', 'knoxResolveDoubt'],
    significance: 'major',
    issueKey: 'KNOX-107',
    commitSha: '3f69277000000000000000000000000000000015',
    prNumber: 14,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 12,
  },
  {
    key: 'demo-20',
    actor: 'liam.patel',
    kind: 'doubt',
    summary: 'Open Question: should knox-check-diff post PR comments automatically or stay read-only?',
    rationale:
      'Auto-commenting helps reviewers catch Architecture Rule violations, but noisy comments on draft PRs could cause alert fatigue.',
    rejectedAlternatives: ['Always post a Jira/PR comment on every check-diff call'],
    files: ['forge-app/src/actions/index.ts', 'forge-app/src/domain/guardrailMatcher.ts'],
    tags: ['open-question', 'knox-check-diff', 'architecture-rule'],
    symbols: ['checkDiff'],
    significance: 'minor',
    issueKey: 'KNOX-107',
    daysAgo: 2,
  },

  // =========================================================================
  // Cluster D — Import Knowledge, Triggers & Jira/Confluence Indexers
  // =========================================================================
  {
    key: 'demo-21',
    actor: 'alex.chen',
    kind: 'decide',
    summary: 'Add avi:jira:updated:issue Architecture Rule trigger and webhook handler',
    rationale:
      'Automatically evaluates modified Jira issues and incoming git webhooks against active Architecture Rules without manual intervention.',
    rejectedAlternatives: ['Poll Jira issues on a cron schedule'],
    files: [
      'forge-app/src/resolvers/triggerHandler.ts',
      'forge-app/src/resolvers/webhookHandler.ts',
    ],
    tags: ['triggers', 'architecture-rule', 'T-A12'],
    symbols: ['triggerHandler', 'knoxGitWebhook'],
    significance: 'major',
    issueKey: 'KNOX-108',
    commitSha: 'a392ce7000000000000000000000000000000016',
    prNumber: 12,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 15,
  },
  {
    key: 'demo-22',
    actor: 'priya.shah',
    kind: 'decide',
    summary: 'Add multi-source Jira & Confluence indexers (knox-index-jira, knox-index-confluence)',
    rationale:
      'Powers Import Knowledge by pulling existing Jira issue histories and Confluence ADRs into the Knox project graph.',
    rejectedAlternatives: ['Require manual copy-paste for legacy ADRs'],
    files: [
      'forge-app/src/adapters/forgeJiraAdapter.ts',
      'forge-app/src/adapters/forgeConfluenceAdapter.ts',
      'forge-app/src/domain/decisionEngine.ts',
    ],
    tags: ['import-knowledge', 'jira', 'confluence'],
    symbols: ['indexJiraIssues', 'indexConfluenceSource'],
    significance: 'major',
    issueKey: 'KNOX-108',
    commitSha: 'b58687c000000000000000000000000000000017',
    prNumber: 14,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 10,
  },
  {
    key: 'demo-23',
    actor: 'sam.ortiz',
    kind: 'decide',
    summary: 'Ticket 04: Decompose RosterView and extract pure jiraAdf builder',
    rationale:
      'Moves Atlassian Document Format generation into a pure, unit-tested module shared by follow-up ticket creation.',
    rejectedAlternatives: ['Construct raw ADF JSON inline inside resolver handlers'],
    files: [
      'forge-app/src/domain/jiraAdf.ts',
      'forge-app/custom-ui/src/components/views/RosterView.tsx',
    ],
    tags: ['architecture', 'adf', 'ticket-04'],
    symbols: ['buildIssueAdfDescription', 'RosterView'],
    significance: 'minor',
    issueKey: 'KNOX-109',
    commitSha: '6dfe532000000000000000000000000000000018',
    prNumber: 15,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 4,
  },
  {
    key: 'demo-24',
    actor: 'priya.shah',
    kind: 'decide',
    summary: 'Ticket 05: Extract pure transcriptParser and unify confluenceUrl',
    rationale:
      'Separates chat/transcript extraction into a deterministic pure module and normalizes Confluence URL parsing across Import Knowledge flows.',
    rejectedAlternatives: ['Inline regex parsing inside IngestView and actions'],
    files: [
      'forge-app/src/domain/transcriptParser.ts',
      'forge-app/src/domain/confluenceUrl.ts',
    ],
    tags: ['import-knowledge', 'seams', 'ticket-05'],
    symbols: ['parseTranscript', 'parseConfluenceUrl'],
    significance: 'minor',
    issueKey: 'KNOX-109',
    commitSha: '3dcf506000000000000000000000000000000019',
    prNumber: 15,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 4,
  },
  {
    key: 'demo-9',
    actor: 'alex.chen',
    kind: 'note',
    summary: 'Recommendation: run weekly knox-index-confluence / ADR import for Import Knowledge',
    rationale:
      'Context Note recommendation: keep Search & Ask grounded by importing Confluence ADRs via knox-import-confluence-adr and knox-index-confluence on a cadence.',
    rejectedAlternatives: ['Rely only on live IDE transcripts'],
    files: [
      'forge-app/src/adapters/forgeConfluenceAdapter.ts',
      'forge-app/src/domain/decisionEngine.ts',
    ],
    tags: ['recommendation', 'import-knowledge', 'knox-index-confluence', 'knox-ask'],
    significance: 'minor',
    daysAgo: 7,
  },

  // =========================================================================
  // Cluster E — Custom UI, Graph Visualization, UX Glossary & Demo Polish
  // =========================================================================
  {
    key: 'demo-25',
    actor: 'sam.ortiz',
    kind: 'decide',
    summary: 'T-B7: Adopt 3-zone vault shell with Cmd+K command palette',
    rationale:
      'Gives engineers fast keyboard navigation across Decisions, Search & Ask, Import Knowledge, Connect AI Editors, and Team & Permissions.',
    rejectedAlternatives: ['Deeply nested multi-level top navigation bar'],
    files: [
      'forge-app/custom-ui/src/App.tsx',
      'forge-app/custom-ui/src/components/modals/CommandPalette.tsx',
    ],
    tags: ['ui', 'navigation', 'T-B7'],
    symbols: ['CommandPalette', 'App'],
    significance: 'major',
    issueKey: 'KNOX-110',
    commitSha: '59eecab000000000000000000000000000000020',
    prNumber: 7,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 17,
  },
  {
    key: 'demo-26',
    actor: 'sam.ortiz',
    kind: 'decide',
    summary: 'T-B8: Render interactive decision DAG in Cards and Cosmos modes via @xyflow/react',
    rationale:
      'Visualizes Decision Chains, Architecture Rules, and Open Questions spatially with topological depth layout and search dimming.',
    rejectedAlternatives: ['Static HTML table without edge visualization'],
    files: [
      'forge-app/custom-ui/src/lib/graphLayout.ts',
      'forge-app/custom-ui/src/components/graph/KnoxGraphCanvas.tsx',
    ],
    tags: ['ui', 'graph', 'T-B8'],
    symbols: ['buildDecisionGraphLayout', 'KnoxGraphCanvas'],
    significance: 'major',
    issueKey: 'KNOX-110',
    commitSha: 'f004204000000000000000000000000000000021',
    prNumber: 8,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 16,
  },
  {
    key: 'demo-27',
    actor: 'sam.ortiz',
    kind: 'decide',
    summary: 'T-P5: Split Vite bundle (<500 kB chunks) and add Escape + aria-live polish',
    rationale:
      'Keeps Custom UI load fast inside Jira iframes by code-splitting views, modals, and @xyflow/react vendor chunks.',
    rejectedAlternatives: ['Single monolithic 1.2 MB JS bundle'],
    files: ['forge-app/custom-ui/vite.config.ts'],
    tags: ['performance', 'accessibility', 'T-P5'],
    symbols: ['manualChunks'],
    significance: 'minor',
    issueKey: 'KNOX-111',
    commitSha: '2c8001c000000000000000000000000000000022',
    prNumber: 14,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 11,
  },
  {
    key: 'demo-28',
    actor: 'liam.patel',
    kind: 'decide',
    summary: 'Replace AI jargon with plain-English software terminology and publish GLOSSARY.md',
    rationale:
      'Standardizes UI labels on Decision, Open Question, Architecture Rule, Replace Decision, Approve Exception, and Team & Permissions.',
    rejectedAlternatives: ['Keep internal terms like Doubt, Guardrail, and Supersede in primary labels'],
    files: ['GLOSSARY.md', 'forge-app/custom-ui/src/App.tsx'],
    tags: ['ux', 'glossary', 'terminology'],
    issueKey: 'KNOX-111',
    commitSha: 'da14e6f000000000000000000000000000000023',
    prNumber: 15,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 6,
  },
  {
    key: 'demo-29',
    actor: 'sam.ortiz',
    kind: 'decide',
    summary: 'Ticket 03: Encapsulate KnoxWorkspace state and unify mcpCatalog',
    rationale:
      'Moves graph hydration, toast notifications, and sample-data loading behind KnoxWorkspace so views do not manage duplicate bridge state.',
    rejectedAlternatives: ['Pass raw bridge props through 4 levels of React components'],
    files: [
      'forge-app/custom-ui/src/context/KnoxWorkspace.tsx',
      'forge-app/custom-ui/src/lib/mcpCatalog.ts',
    ],
    tags: ['architecture', 'custom-ui', 'ticket-03'],
    symbols: ['KnoxWorkspace', 'useKnoxWorkspace'],
    significance: 'major',
    issueKey: 'KNOX-112',
    commitSha: 'b2d9f3f000000000000000000000000000000024',
    prNumber: 15,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 4,
  },
  {
    key: 'demo-30',
    actor: 'sam.ortiz',
    kind: 'decide',
    summary: 'Ship KnoxLogo, light + Signal blue default theme, and top-level Load Sample Data button',
    rationale:
      'Replaces the legacy dark-only default with crisp Jira-native light + Signal blue styling and surfaces Load Sample Data directly in the header.',
    rejectedAlternatives: ['Hide Load Sample Data inside SettingsModal only'],
    files: [
      'forge-app/custom-ui/src/App.tsx',
      'forge-app/custom-ui/src/components/modals/SettingsModal.tsx',
    ],
    tags: ['ux', 'branding', 'load-sample-data'],
    symbols: ['KnoxLogo', 'seedDemoProject'],
    significance: 'major',
    issueKey: 'KNOX-112',
    commitSha: '0b0ddf6000000000000000000000000000000025',
    prNumber: 16,
    repositorySlug: 'Diva143V/Knox',
    daysAgo: 1,
  },
  {
    key: 'demo-31',
    actor: 'antigravity',
    kind: 'guardrail',
    summary: 'Keep Custom UI demo mode aligned with DecisionEngine sample data',
    rationale:
      'Architecture Rule: DemoBridgeAdapter and DecisionEngine.seedDemoProject must read from demoSeedData.ts so local vite dev previews match Forge.',
    rejectedAlternatives: ['Maintain two diverging hardcoded sample graphs'],
    files: [
      'forge-app/src/domain/demoSeedData.ts',
      'forge-app/custom-ui/src/services/demoBridge.ts',
    ],
    tags: ['architecture-rule', 'seams', 'load-sample-data'],
    symbols: ['KNOX_DEMO_NODES', 'DemoBridgeAdapter'],
    significance: 'major',
    issueKey: 'KNOX-112',
    daysAgo: 1,
  },
  {
    key: 'demo-32',
    actor: 'priya.shah',
    kind: 'doubt',
    summary: 'Open Question: should Cosmos mode cluster nodes by Codebase Areas when graph exceeds 30 nodes?',
    rationale:
      'With 30+ nodes in the graph, grouping by files/Codebase Areas could reduce visual clutter while preserving cross-cluster Decision Chains.',
    rejectedAlternatives: ['Render flat ungrouped nodes at all scales'],
    files: ['forge-app/custom-ui/src/lib/graphLayout.ts'],
    tags: ['open-question', 'graph', 'cosmos'],
    symbols: ['buildDecisionGraphLayout'],
    significance: 'minor',
    issueKey: 'KNOX-110',
    daysAgo: 1,
  },
];

export const KNOX_DEMO_RELATIONS: readonly DemoSeedRelationSpec[] = [
  // Cluster A (Storage)
  { sourceKey: 'demo-2', targetKey: 'demo-1', relationType: 'implements' },
  { sourceKey: 'demo-8', targetKey: 'demo-2', relationType: 'relates_to' },
  { sourceKey: 'demo-2', targetKey: 'demo-8', relationType: 'resolves' },
  { sourceKey: 'demo-10', targetKey: 'demo-2', relationType: 'implements' },
  { sourceKey: 'demo-11', targetKey: 'demo-10', relationType: 'supersedes' },
  { sourceKey: 'demo-11', targetKey: 'demo-2', relationType: 'implements' },

  // Cluster B (Auth & RBAC)
  { sourceKey: 'demo-3', targetKey: 'demo-1', relationType: 'depends_on' },
  { sourceKey: 'demo-12', targetKey: 'demo-3', relationType: 'implements' },
  { sourceKey: 'demo-13', targetKey: 'demo-12', relationType: 'implements' },
  { sourceKey: 'demo-14', targetKey: 'demo-12', relationType: 'relates_to' },
  { sourceKey: 'demo-15', targetKey: 'demo-13', relationType: 'depends_on' },
  { sourceKey: 'demo-16', targetKey: 'demo-13', relationType: 'supersedes' },
  { sourceKey: 'demo-16', targetKey: 'demo-15', relationType: 'implements' },
  { sourceKey: 'demo-7', targetKey: 'demo-3', relationType: 'relates_to' },
  { sourceKey: 'demo-7', targetKey: 'demo-10', relationType: 'depends_on' },

  // Cluster C (MCP & Rovo)
  { sourceKey: 'demo-4', targetKey: 'demo-1', relationType: 'implements' },
  { sourceKey: 'demo-6', targetKey: 'demo-5', relationType: 'implements' },
  { sourceKey: 'demo-6', targetKey: 'demo-4', relationType: 'depends_on' },
  { sourceKey: 'demo-17', targetKey: 'demo-4', relationType: 'implements' },
  { sourceKey: 'demo-17', targetKey: 'demo-13', relationType: 'depends_on' },
  { sourceKey: 'demo-18', targetKey: 'demo-4', relationType: 'implements' },
  { sourceKey: 'demo-19', targetKey: 'demo-13', relationType: 'implements' },
  { sourceKey: 'demo-19', targetKey: 'demo-18', relationType: 'depends_on' },
  { sourceKey: 'demo-20', targetKey: 'demo-19', relationType: 'relates_to' },

  // Cluster D (Import Knowledge & Triggers)
  { sourceKey: 'demo-21', targetKey: 'demo-2', relationType: 'depends_on' },
  { sourceKey: 'demo-21', targetKey: 'demo-19', relationType: 'relates_to' },
  { sourceKey: 'demo-22', targetKey: 'demo-1', relationType: 'depends_on' },
  { sourceKey: 'demo-22', targetKey: 'demo-9', relationType: 'implements' },
  { sourceKey: 'demo-23', targetKey: 'demo-3', relationType: 'implements' },
  { sourceKey: 'demo-23', targetKey: 'demo-12', relationType: 'depends_on' },
  { sourceKey: 'demo-24', targetKey: 'demo-22', relationType: 'implements' },

  // Cluster E (Custom UI & Graph)
  { sourceKey: 'demo-25', targetKey: 'demo-4', relationType: 'depends_on' },
  { sourceKey: 'demo-26', targetKey: 'demo-25', relationType: 'implements' },
  { sourceKey: 'demo-26', targetKey: 'demo-11', relationType: 'depends_on' },
  { sourceKey: 'demo-27', targetKey: 'demo-26', relationType: 'implements' },
  { sourceKey: 'demo-28', targetKey: 'demo-25', relationType: 'relates_to' },
  { sourceKey: 'demo-29', targetKey: 'demo-25', relationType: 'implements' },
  { sourceKey: 'demo-29', targetKey: 'demo-18', relationType: 'depends_on' },
  { sourceKey: 'demo-30', targetKey: 'demo-28', relationType: 'implements' },
  { sourceKey: 'demo-30', targetKey: 'demo-29', relationType: 'depends_on' },
  { sourceKey: 'demo-31', targetKey: 'demo-30', relationType: 'implements' },
  { sourceKey: 'demo-32', targetKey: 'demo-26', relationType: 'relates_to' },
];

export const KNOX_DEMO_SEED_COUNT = KNOX_DEMO_NODES.length;

export const KNOX_DEMO_SUMMARY_SET: ReadonlySet<string> = new Set(
  KNOX_DEMO_NODES.map((node) => node.summary),
);

export const KNOX_DEMO_ROSTER_IDS: ReadonlySet<string> = new Set(
  KNOX_DEMO_ROSTER.map((member) => member.accountId),
);

export function isDemoDecision(
  decision: Pick<KnoxDecision, 'id' | 'summary'>,
): boolean {
  return KNOX_DEMO_SUMMARY_SET.has(decision.summary);
}

export function hasDemoData(
  decisions: ReadonlyArray<Pick<KnoxDecision, 'id' | 'summary'>>,
): boolean {
  return decisions.some((decision) => isDemoDecision(decision));
}

/**
 * Materializes the full Knox git-log sample graph in-memory for browser
 * preview (`DemoBridgeAdapter`) and Vitest suites.
 */
export function buildDemoGraphSnapshot(
  projectKey = 'DEMO',
  nowMs = Date.now(),
): {
  decisions: KnoxDecision[];
  relations: DecisionRelation[];
  roster: RosterMember[];
} {
  const nowIso = new Date(nowMs).toISOString();
  const decisions: KnoxDecision[] = KNOX_DEMO_NODES.map((spec) => {
    const createdAt = new Date(
      nowMs - (spec.daysAgo ?? 0) * 86_400_000,
    ).toISOString();
    const isResolved = spec.kind === 'doubt' ? Boolean(spec.resolutionNote) : true;
    return {
      id: spec.key,
      projectKey,
      issueKey: spec.issueKey ?? null,
      actor: spec.actor,
      kind: spec.kind,
      summary: spec.summary,
      rationale: spec.rationale,
      rejectedAlternatives: [...spec.rejectedAlternatives],
      files: [...spec.files],
      tags: [...spec.tags],
      symbols: spec.symbols ? [...spec.symbols] : [],
      significance: spec.significance ?? 'major',
      commitSha: spec.commitSha,
      prNumber: spec.prNumber,
      repositorySlug: spec.repositorySlug,
      contextSummary: spec.contextSummary,
      isCurrent: true,
      isResolved,
      resolutionNote: spec.resolutionNote ?? null,
      confluencePageId: null,
      createdAt,
    };
  });

  const relations: DecisionRelation[] = KNOX_DEMO_RELATIONS.map((rel, idx) => ({
    id: `rel-${idx + 1}`,
    projectKey,
    sourceId: rel.sourceKey,
    targetId: rel.targetKey,
    relationType: rel.relationType,
  }));

  const roster: RosterMember[] = KNOX_DEMO_ROSTER.map((member) => ({
    projectKey,
    accountId: member.accountId,
    displayName: member.displayName,
    avatarUrl: null,
    role: member.role,
    ownedPaths: [...member.ownedPaths],
    addedAt: nowIso,
  }));

  return { decisions, relations, roster };
}
