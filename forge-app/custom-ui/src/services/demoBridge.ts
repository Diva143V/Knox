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

/** In-memory Demo adapter for local `vite dev` preview and Vitest unit tests. */
export class DemoBridgeAdapter implements KnoxUiPort {
  private decisions: KnoxDecision[] = [
    {
      id: 'demo-1',
      projectKey: 'DEMO',
      issueKey: null,
      actor: 'architect',
      kind: 'decide',
      summary: 'Run 100% Forge-Hosted with Forge SQL',
      rationale: 'Keeps data inside Atlassian ("Runs on Atlassian").',
      rejectedAlternatives: ['Forge Remote external server'],
      files: ['src/adapters/forgeSqlStorage.ts'],
      tags: ['architecture'],
      symbols: ['ForgeSqlStorageAdapter'],
      significance: 'major',
      isCurrent: true,
      isResolved: true,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: new Date().toISOString(),
    },
    {
      id: 'demo-2',
      projectKey: 'DEMO',
      issueKey: 'DEMO-7',
      actor: 'security-lead',
      kind: 'guardrail',
      summary: 'Use api.asUser() for Jira ticket creation',
      rationale: 'Preserves user permissions and reporter attribution.',
      rejectedAlternatives: ['api.asApp() for user tickets'],
      files: ['src/adapters/forgeJiraAdapter.ts'],
      tags: ['security'],
      symbols: ['ForgeJiraAdapter'],
      significance: 'major',
      isCurrent: true,
      isResolved: true,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: new Date().toISOString(),
    },
    {
      id: 'demo-3',
      projectKey: 'DEMO',
      issueKey: null,
      actor: 'rovo-mcp',
      kind: 'doubt',
      summary: 'Verify Jira 429 retry backoff on bulk follow-ups',
      rationale: 'Concurrent ticket creation could trigger rate limits.',
      rejectedAlternatives: [],
      files: ['src/adapters/forgeJiraAdapter.ts'],
      tags: ['resilience'],
      significance: 'major',
      isCurrent: true,
      isResolved: false,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: new Date().toISOString(),
    },
  ];
  private relations: DecisionRelation[] = [
    { id: 'rel-1', projectKey: 'DEMO', sourceId: 'demo-2', targetId: 'demo-1', relationType: 'depends_on' },
    { id: 'rel-2', projectKey: 'DEMO', sourceId: 'demo-3', targetId: 'demo-2', relationType: 'relates_to' },
  ];
  private roster: RosterMember[] = [
    {
      projectKey: 'DEMO',
      accountId: 'demo-user-1',
      displayName: 'Diwakar Venkat',
      avatarUrl: null,
      role: 'guardrail_owner',
      ownedPaths: ['src/adapters/'],
      addedAt: new Date().toISOString(),
    },
  ];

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
    return {
      projectKey,
      totalDecisions: this.decisions.length,
      currentDecisions: this.decisions.filter((d) => d.isCurrent).length,
      openDoubts: this.decisions.filter((d) => d.kind === 'doubt' && !d.isResolved).length,
      resolvedDoubts: 0,
      activeGuardrails: this.decisions.filter((d) => d.kind === 'guardrail').length,
      supersededCount: 0,
      openSessions: 1,
      totalSessions: 1,
      rosterCount: this.roster.length,
      byActor: { architect: 1, 'security-lead': 1, 'rovo-mcp': 1 },
      byKind: { decide: 1, guardrail: 1, doubt: 1 },
      recentActivityByDay: [],
      topFiles: [{ file: 'src/adapters/forgeJiraAdapter.ts', count: 2 }],
      knowledgeGaps: [],
      guardrailHealth: {
        active: this.decisions.filter((d) => d.kind === 'guardrail' && !d.waivedBy).length,
        waived: this.decisions.filter((d) => d.kind === 'guardrail' && Boolean(d.waivedBy)).length,
        total: this.decisions.filter((d) => d.kind === 'guardrail').length,
      },
      ownershipCoverage: {
        unownedFiles: ['src/adapters/forgeSqlStorage.ts'],
        ownerCount: this.roster.length,
      },
    };
  }
  async seedDemoData() {
    return { seededCount: 0, alreadySeeded: true };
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
    return [{ accountId: 'demo-user-1', displayName: 'Diwakar Venkat', avatarUrl: null, active: true }];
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
