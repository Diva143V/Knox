import type { KnoxCapabilities } from '../../../src/domain/authPolicy';
import type {
  AskResult,
  DecisionFilter,
  DecisionRelation,
  GuardrailCheckResult,
  JiraUserSummary,
  KnoxDecision,
  QueryActionsResult,
  RecordDecisionInput,
  RosterMember,
  RosterRole,
  StatusReport,
  TraceResult,
  UpdateDecisionInput,
} from '../../../src/domain/types';
import type {
  CheckDiffInput,
  CheckDiffResult,
  IngestPreviewPayload,
  KnoxUiPort,
  WebhookInfoPayload,
} from './port';

/** Shared curated showcase graph for local preview (mirrors DecisionEngine.seedDemoProject). */
function buildCuratedDemoGraph(projectKey = 'DEMO'): {
  decisions: KnoxDecision[];
  relations: DecisionRelation[];
  roster: RosterMember[];
} {
  const now = new Date().toISOString();
  const decisions: KnoxDecision[] = [
    {
      id: 'demo-1',
      projectKey,
      issueKey: null,
      actor: 'alex.chen',
      kind: 'decide',
      summary: 'Store the Knox decision graph in Forge SQL (100% Forge-hosted)',
      rationale:
        'Keeps Decision Intelligence in-tenant under Runs on Atlassian so Connect AI Editors (rovo:mcp) and Rovo share one StoragePort.',
      rejectedAlternatives: ['Forge Remote external Postgres', 'Store the entire graph in a single 240 KiB KVS blob'],
      files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
      tags: ['architecture', 'forge-sql', 'decision'],
      symbols: ['ForgeSqlStorageAdapter', 'StoragePort'],
      significance: 'major',
      isCurrent: true,
      isResolved: true,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: now,
    },
    {
      id: 'demo-2',
      projectKey,
      issueKey: null,
      actor: 'alex.chen',
      kind: 'guardrail',
      summary: 'Contain all @forge/sql queries inside ForgeSqlStorageAdapter',
      rationale: 'Architecture Rule for knox-check-guardrails and knox-check-diff.',
      rejectedAlternatives: ['Raw SQL outside storage', 'Inline sql.prepare calls in UI resolvers'],
      files: ['forge-app/src/adapters/forgeSqlStorage.ts', 'forge-app/src/domain/types.ts'],
      tags: ['architecture-rule', 'seams', 'knox-check-guardrails'],
      symbols: ['StoragePort'],
      significance: 'major',
      isCurrent: true,
      isResolved: true,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: now,
    },
    {
      id: 'demo-3',
      projectKey,
      issueKey: null,
      actor: 'alex.chen',
      kind: 'guardrail',
      summary: 'Create Jira issues and search users with api.asUser()',
      rationale: 'Architecture Rule for knox-create-ticket and reporter attribution.',
      rejectedAlternatives: ['Use api.asApp() for user-triggered ticket creation'],
      files: ['forge-app/src/adapters/forgeJiraAdapter.ts'],
      tags: ['architecture-rule', 'jira', 'knox-create-ticket'],
      symbols: ['ForgeJiraAdapter'],
      significance: 'major',
      isCurrent: true,
      isResolved: true,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: now,
    },
    {
      id: 'demo-4',
      projectKey,
      issueKey: null,
      actor: 'cursor-agent',
      kind: 'decide',
      summary: 'Expose one action catalog to both rovo:agent and rovo:mcp',
      rationale: 'Connect AI Editors must share knox-begin, knox-ask, knox-record-decision, and knox-check-diff.',
      rejectedAlternatives: ['Maintain separate MCP and Rovo handler implementations'],
      files: ['forge-app/src/actions/index.ts', 'forge-app/manifest.yml'],
      tags: ['connect-ai-editors', 'rovo', 'mcp', 'knox-check-diff'],
      symbols: ['knox-rovo-mcp', 'knox-rovo-agent'],
      significance: 'major',
      commitSha: 'a1b2c3d4e5f6789012345678abcdef0123456789',
      prNumber: 42,
      repositorySlug: 'Diva143V/Knox',
      isCurrent: true,
      isResolved: true,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: now,
    },
    {
      id: 'demo-5',
      projectKey,
      issueKey: 'DEMO-101',
      actor: 'sam.ortiz',
      kind: 'note',
      summary: 'User ticket DEMO-101: document Streamable HTTP MCP URL for Connect AI Editors',
      rationale: 'Context Note from a user/Jira request for MCP setup docs.',
      rejectedAlternatives: ['Keep mcp-remote SSE snippets that fail with -32020'],
      files: ['forge-app/custom-ui/src/components/views/McpView.tsx', 'docs/MCP_SERVER_URL_CONFIG.md'],
      tags: ['context-note', 'user-ticket', 'mcp', 'connect-ai-editors'],
      significance: 'major',
      isCurrent: true,
      isResolved: true,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: now,
    },
    {
      id: 'demo-6',
      projectKey,
      issueKey: 'DEMO-101',
      actor: 'claude-code',
      kind: 'decide',
      summary: 'Ship MCP_SERVER_URL_CONFIG docs and native Streamable HTTP McpView snippets',
      rationale: 'Closes DEMO-101 for Connect AI Editors demos.',
      rejectedAlternatives: ['Document only in a private Confluence page'],
      files: [
        'docs/MCP_SERVER_URL_CONFIG.md',
        'forge-app/custom-ui/src/components/views/McpView.tsx',
        'forge-app/custom-ui/src/lib/mcpCatalog.ts',
      ],
      tags: ['decision', 'mcp', 'ticket-solved', 'knox-ask'],
      significance: 'major',
      commitSha: 'f0e1d2c3b4a5968778695a4b3c2d1e0f9a8b7c6d',
      prNumber: 15,
      repositorySlug: 'Diva143V/Knox',
      isCurrent: true,
      isResolved: true,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: now,
    },
    {
      id: 'demo-7',
      projectKey,
      issueKey: null,
      actor: 'antigravity',
      kind: 'doubt',
      summary: 'Open Question: confirm 429 retry backoff when knox-create-ticket storms fire',
      rationale: 'Leave open so Question Resolvers can demo knox-resolve-doubt.',
      rejectedAlternatives: ['Silently drop failed issue creation requests'],
      files: ['forge-app/src/adapters/forgeJiraAdapter.ts', 'forge-app/src/adapters/httpRetry.ts'],
      tags: ['open-question', 'jira', 'knox-create-ticket', 'resilience'],
      significance: 'major',
      isCurrent: true,
      isResolved: false,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: now,
    },
    {
      id: 'demo-8',
      projectKey,
      issueKey: null,
      actor: 'priya.shah',
      kind: 'doubt',
      summary: 'Open Question: must storage delete knox_relations when a decision is removed?',
      rationale: 'Forge SQL omits ON DELETE CASCADE; resolved via knox-resolve-doubt.',
      rejectedAlternatives: ['Leave orphan relation rows'],
      files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
      tags: ['open-question', 'forge-sql', 'knox-resolve-doubt'],
      significance: 'major',
      isCurrent: true,
      isResolved: true,
      resolutionNote:
        'Resolved with knox-resolve-doubt: ForgeSqlStorageAdapter.deleteDecision removes incident knox_relations rows before deleting the decision.',
      confluencePageId: null,
      createdAt: now,
    },
    {
      id: 'demo-9',
      projectKey,
      issueKey: null,
      actor: 'alex.chen',
      kind: 'note',
      summary: 'Recommendation: run weekly knox-index-confluence / ADR import for Import Knowledge',
      rationale: 'Keep Search & Ask grounded via knox-import-confluence-adr and knox-index-confluence.',
      rejectedAlternatives: ['Rely only on live IDE transcripts'],
      files: ['forge-app/src/adapters/forgeConfluenceAdapter.ts', 'forge-app/src/domain/decisionEngine.ts'],
      tags: ['recommendation', 'import-knowledge', 'knox-index-confluence', 'knox-ask'],
      significance: 'minor',
      isCurrent: true,
      isResolved: true,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: now,
    },
  ];
  const relations: DecisionRelation[] = [
    { id: 'rel-1', projectKey, sourceId: 'demo-2', targetId: 'demo-1', relationType: 'implements' },
    { id: 'rel-2', projectKey, sourceId: 'demo-3', targetId: 'demo-1', relationType: 'depends_on' },
    { id: 'rel-3', projectKey, sourceId: 'demo-4', targetId: 'demo-1', relationType: 'implements' },
    { id: 'rel-4', projectKey, sourceId: 'demo-6', targetId: 'demo-5', relationType: 'implements' },
    { id: 'rel-5', projectKey, sourceId: 'demo-7', targetId: 'demo-3', relationType: 'relates_to' },
    { id: 'rel-6', projectKey, sourceId: 'demo-8', targetId: 'demo-2', relationType: 'relates_to' },
    { id: 'rel-7', projectKey, sourceId: 'demo-2', targetId: 'demo-8', relationType: 'resolves' },
  ];
  const roster: RosterMember[] = [
    {
      projectKey,
      accountId: 'demo-alex',
      displayName: 'Alex Chen',
      avatarUrl: null,
      role: 'guardrail_owner',
      ownedPaths: ['forge-app/src/adapters/*'],
      addedAt: now,
    },
    {
      projectKey,
      accountId: 'demo-priya',
      displayName: 'Priya Shah',
      avatarUrl: null,
      role: 'doubt_resolver',
      ownedPaths: ['forge-app/src/domain/*'],
      addedAt: now,
    },
    {
      projectKey,
      accountId: 'demo-sam',
      displayName: 'Sam Ortiz',
      avatarUrl: null,
      role: 'contributor',
      ownedPaths: ['forge-app/custom-ui/*'],
      addedAt: now,
    },
  ];
  return { decisions, relations, roster };
}

/** In-memory Demo adapter for local `vite dev` preview and Vitest unit tests. */
export class DemoBridgeAdapter implements KnoxUiPort {
  private decisions: KnoxDecision[];
  private relations: DecisionRelation[];
  private roster: RosterMember[];

  constructor() {
    const graph = buildCuratedDemoGraph('DEMO');
    this.decisions = graph.decisions;
    this.relations = graph.relations;
    this.roster = graph.roster;
  }

  async getProjectKey() {
    return 'DEMO';
  }

  async loadProjectGraph() {
    return { decisions: [...this.decisions], relations: [...this.relations], roster: [...this.roster] };
  }
  async queryActions(filter: DecisionFilter): Promise<QueryActionsResult> {
    const items = this.decisions.filter((d) => !filter.kind || d.kind === filter.kind);
    return { items, totalCount: items.length, hasMore: false, nextCursor: null };
  }
  async getStatusReport(projectKey: string): Promise<StatusReport> {
    const byActor: Record<string, number> = {};
    const byKind: Record<string, number> = {};
    for (const d of this.decisions) {
      byActor[d.actor] = (byActor[d.actor] ?? 0) + 1;
      byKind[d.kind] = (byKind[d.kind] ?? 0) + 1;
    }
    return {
      projectKey,
      totalDecisions: this.decisions.length,
      currentDecisions: this.decisions.filter((d) => d.isCurrent).length,
      openDoubts: this.decisions.filter((d) => d.kind === 'doubt' && !d.isResolved).length,
      resolvedDoubts: this.decisions.filter((d) => d.kind === 'doubt' && d.isResolved).length,
      activeGuardrails: this.decisions.filter((d) => d.kind === 'guardrail').length,
      supersededCount: 0,
      openSessions: 1,
      totalSessions: 1,
      rosterCount: this.roster.length,
      byActor,
      byKind,
      recentActivityByDay: [],
      topFiles: [{ file: 'forge-app/src/adapters/forgeSqlStorage.ts', count: 3 }],
      knowledgeGaps: [],
      guardrailHealth: {
        active: this.decisions.filter((d) => d.kind === 'guardrail' && !d.waivedBy).length,
        waived: this.decisions.filter((d) => d.kind === 'guardrail' && Boolean(d.waivedBy)).length,
        total: this.decisions.filter((d) => d.kind === 'guardrail').length,
      },
      ownershipCoverage: {
        unownedFiles: [],
        ownerCount: this.roster.length,
      },
    };
  }
  async seedDemoData(projectKey: string) {
    if (this.decisions.length > 0) {
      return { seededCount: 0, alreadySeeded: true };
    }
    const graph = buildCuratedDemoGraph(projectKey || 'DEMO');
    this.decisions = graph.decisions;
    this.relations = graph.relations;
    this.roster = graph.roster;
    return { seededCount: graph.decisions.length, alreadySeeded: false };
  }
  async recordDecision(input: RecordDecisionInput): Promise<KnoxDecision> {
    const d: KnoxDecision = {
      id: `demo-${this.decisions.length + 1}`,
      projectKey: input.projectKey,
      issueKey: input.issueKey ?? null,
      actor: input.actor,
      kind: input.kind,
      summary: input.summary,
      rationale: input.rationale ?? null,
      rejectedAlternatives: input.rejectedAlternatives ?? [],
      files: input.files ?? [],
      tags: input.tags ?? [],
      commitSha: input.commitSha ?? null,
      repositorySlug: input.repositorySlug ?? null,
      prNumber: input.prNumber ?? null,
      isCurrent: true,
      isResolved: input.kind !== 'doubt',
      resolutionNote: null,
      confluencePageId: null,
      createdAt: new Date().toISOString(),
    };
    this.decisions.unshift(d);
    return d;
  }
  async updateDecision(input: UpdateDecisionInput): Promise<KnoxDecision> {
    const idx = this.decisions.findIndex((d) => d.id === input.id);
    if (idx === -1) throw new Error('Decision not found');
    this.decisions[idx] = { ...this.decisions[idx]!, ...input };
    return this.decisions[idx]!;
  }
  async resolveDoubt(_p: string, decisionId: string, resolutionNote: string) {
    return this.updateDecision({ projectKey: 'DEMO', id: decisionId, isResolved: true, resolutionNote });
  }
  async deleteDecision(_p: string, id: string) {
    this.decisions = this.decisions.filter((d) => d.id !== id);
    return { ok: true as const };
  }
  async traceLineage(_p: string, decisionId: string): Promise<TraceResult> {
    const root = this.decisions.find((d) => d.id === decisionId) ?? this.decisions[0]!;
    return { root, ancestors: [], descendants: [], relations: this.relations };
  }
  async waiveGuardrail(input: { projectKey: string; decisionId: string; waivedBy?: string; waiveReason: string }) {
    return this.updateDecision({
      projectKey: input.projectKey,
      id: input.decisionId,
      waivedBy: input.waivedBy ?? 'demo-user',
      waiveReason: input.waiveReason,
    });
  }
  async applyFrameworkPack() {
    return [];
  }
  async askProjectMemory(_p: string, question: string): Promise<AskResult> {
    return {
      answer: `Demo answer for "${question}": Use Forge SQL and api.asUser().`,
      citations: this.decisions.slice(0, 2),
    };
  }
  async checkGuardrails(): Promise<GuardrailCheckResult> {
    return { passed: true, findings: [] };
  }
  async searchAssignableUsers(): Promise<JiraUserSummary[]> {
    return this.roster.map((m) => ({
      accountId: m.accountId,
      displayName: m.displayName,
      avatarUrl: m.avatarUrl,
      active: true,
    }));
  }
  async addRosterMember(input: { projectKey: string; accountId: string; displayName: string; role: RosterRole; ownedPaths: string[] }) {
    const member: RosterMember = { ...input, avatarUrl: null, addedAt: new Date().toISOString() };
    this.roster.push(member);
    return member;
  }
  async removeRosterMember(_p: string, accountId: string) {
    this.roster = this.roster.filter((m) => m.accountId !== accountId);
    return { ok: true as const };
  }
  async getProjectIssueTypes() {
    return { issueTypes: ['Task', 'Bug', 'Story'] };
  }
  async suggestAssignee() {
    return this.roster[0] ?? null;
  }
  async createTicketFromDecision(input: { projectKey: string; decisionId: string; assigneeAccountId?: string | null }) {
    return { id: '101', key: `${input.projectKey}-101`, url: '#demo', assigneeAccountId: input.assigneeAccountId ?? null };
  }
  async importConfluenceAdr(projectKey: string, pageId: string) {
    return this.recordDecision({ projectKey, actor: 'confluence', kind: 'decide', summary: `ADR ${pageId}` });
  }
  async previewIngest(_p: string, raw: string): Promise<IngestPreviewPayload> {
    return {
      detectedFormat: 'generic',
      totalParsed: raw.trim() ? 1 : 0,
      countsByKind: { decide: 1, doubt: 0, guardrail: 0, note: 0 },
      duplicateCount: 0,
      filesTouched: [],
      entries: [],
    };
  }
  async commitIngest(projectKey: string, raw: string) {
    const p = await this.previewIngest(projectKey, raw);
    return { ...p, storedCount: p.totalParsed };
  }
  async exportBundle(projectKey: string) {
    return { version: '1.0', projectKey, decisions: this.decisions, relations: this.relations, roster: this.roster };
  }
  async importBundle() {
    return { importedDecisions: 0 };
  }
  async getCurrentCapabilities(projectKey: string): Promise<KnoxCapabilities> {
    return {
      role: 'project_admin',
      accountId: 'demo-admin',
      projectKey,
      canRead: true,
      canManageRoster: true,
      canWaiveGuardrails: true,
      canDeleteDecisions: true,
      canMutateDecisions: true,
      canResolveDoubts: true,
      canImportExport: true,
      canBootstrapRoster: true,
      canCreateTicket: true,
    };
  }
  async reassignIssue(_projectKey: string, _issueKey: string, _assigneeAccountId: string) {
    return { ok: true as const };
  }
  async checkDiff(input: CheckDiffInput): Promise<CheckDiffResult> {
    const parsedFromDiff = (input.diff ?? '')
      .split('\n')
      .filter((line) => line.startsWith('+++ b/'))
      .map((line) => line.slice('+++ b/'.length).trim())
      .filter(Boolean);
    const parsedFiles = [...new Set([...parsedFromDiff, ...(input.files ?? [])])];

    const findings = this.decisions
      .filter((d) => d.kind === 'guardrail' && d.isCurrent)
      .filter((d) =>
        d.files.some((pattern) =>
          parsedFiles.some((f) => f === pattern || f.startsWith(pattern.replace(/\*$/, ''))),
        ),
      )
      .map((decision) => ({
        decision,
        reason: `Demo guardrail match: ${decision.summary}`,
        matchedFiles: parsedFiles,
        matchedRejectedAlternatives: [],
        severity: 'blocker' as const,
        waived: false,
      }));

    return {
      passed: findings.length === 0,
      findings,
      parsedFiles,
      commitSha: input.commitSha ?? null,
      repositorySlug: input.repositorySlug ?? null,
      prNumber: input.prNumber ?? null,
    };
  }
  async getWebhookInfo(): Promise<WebhookInfoPayload> {
    return { url: null, configured: false };
  }
  async indexJiraIssues(input: {
    projectKey: string;
    issueKey?: string;
    jql?: string;
    limit?: number;
    dryRun?: boolean;
  }) {
    const label = input.issueKey || input.jql || `project = ${input.projectKey}`;
    const summary = `${input.issueKey || `${input.projectKey}-101`}: Demo indexed Jira context (${label})`;
    if (!input.dryRun) {
      await this.recordDecision({
        projectKey: input.projectKey,
        issueKey: input.issueKey || `${input.projectKey}-101`,
        actor: 'jira',
        kind: 'note',
        summary,
        tags: ['ingested', 'source:jira'],
      });
    }
    return {
      source: 'jira' as const,
      scannedCount: 1,
      storedCount: input.dryRun ? 0 : 1,
      dryRun: Boolean(input.dryRun),
      createdIds: input.dryRun ? [] : ['demo-jira-idx'],
      summaries: [summary],
    };
  }
  async indexConfluenceSource(input: {
    projectKey: string;
    pageIdOrUrl?: string;
    spaceKey?: string;
    limit?: number;
    dryRun?: boolean;
  }) {
    const label = input.pageIdOrUrl || input.spaceKey || 'ENG';
    const summary = `Confluence ADR (${label})`;
    if (!input.dryRun) {
      await this.recordDecision({
        projectKey: input.projectKey,
        actor: 'confluence',
        kind: 'decide',
        summary,
        confluencePageId: input.pageIdOrUrl || '12345',
        tags: ['ingested', 'source:confluence'],
      });
    }
    return {
      source: 'confluence' as const,
      scannedCount: 1,
      storedCount: input.dryRun ? 0 : 1,
      dryRun: Boolean(input.dryRun),
      createdIds: input.dryRun ? [] : ['demo-conf-idx'],
      summaries: [summary],
    };
  }
}
