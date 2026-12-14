import { buildStatusReport, filterAndPaginateDecisions } from '../domain/queryFilter';
import type {
  ConfluencePageSummary,
  ConfluencePort,
  CreatedJiraIssue,
  CreateJiraIssueInput,
  DecisionFilter,
  DecisionRelation,
  JiraIndexedIssue,
  JiraPermissions,
  JiraPort,
  JiraProjectSummary,
  JiraUserSummary,
  KnoxDecision,
  KnoxSession,
  QueryActionsResult,
  QueryLogEntry,
  RosterMember,
  StatusReport,
  StoragePort,
  UpdateDecisionInput,
} from '../domain/types';

/**
 * In-memory StoragePort fake for fast, deterministic unit tests.
 */
export class InMemoryStorageAdapter implements StoragePort {
  private decisions = new Map<string, KnoxDecision>();
  private relations: DecisionRelation[] = [];
  private sessions = new Map<string, KnoxSession>();
  private roster = new Map<string, RosterMember>();
  private queryLogs: QueryLogEntry[] = [];

  private key(projectKey: string, id: string): string {
    return `${projectKey}::${id}`;
  }

  async ensureReady(): Promise<void> {}

  async saveDecision(decision: KnoxDecision): Promise<void> {
    this.decisions.set(this.key(decision.projectKey, decision.id), {
      ...decision,
      rejectedAlternatives: [...decision.rejectedAlternatives],
      files: [...decision.files],
      tags: [...decision.tags],
      symbols: [...(decision.symbols ?? [])],
      significance: decision.significance ?? 'major',
      seenCount: decision.seenCount ?? 1,
    });
  }

  async getDecision(projectKey: string, id: string): Promise<KnoxDecision | null> {
    const found = this.decisions.get(this.key(projectKey, id));
    return found ? { ...found } : null;
  }

  async updateDecision(input: UpdateDecisionInput): Promise<KnoxDecision | null> {
    const existing = this.decisions.get(this.key(input.projectKey, input.id));
    if (!existing) return null;
    const updated: KnoxDecision = {
      ...existing,
      summary: input.summary !== undefined ? input.summary : existing.summary,
      kind: input.kind !== undefined ? input.kind : existing.kind,
      rationale: input.rationale !== undefined ? input.rationale : existing.rationale,
      rejectedAlternatives:
        input.rejectedAlternatives !== undefined
          ? [...input.rejectedAlternatives]
          : existing.rejectedAlternatives,
      files: input.files !== undefined ? [...input.files] : existing.files,
      tags: input.tags !== undefined ? [...input.tags] : existing.tags,
      symbols: input.symbols !== undefined ? [...input.symbols] : existing.symbols,
      contextSummary:
        input.contextSummary !== undefined ? input.contextSummary : existing.contextSummary,
      significance:
        input.significance !== undefined ? input.significance : existing.significance,
      isCurrent:
        input.isCurrent !== undefined ? input.isCurrent : existing.isCurrent,
      isResolved:
        input.isResolved !== undefined ? input.isResolved : existing.isResolved,
      resolutionNote:
        input.resolutionNote !== undefined ? input.resolutionNote : existing.resolutionNote,
      waivedBy: input.waivedBy !== undefined ? input.waivedBy : existing.waivedBy,
      waiveReason:
        input.waiveReason !== undefined ? input.waiveReason : existing.waiveReason,
      waivedIssueKey:
        input.waivedIssueKey !== undefined ? input.waivedIssueKey : existing.waivedIssueKey,
      repositorySlug:
        input.repositorySlug !== undefined ? input.repositorySlug : existing.repositorySlug,
      prNumber: input.prNumber !== undefined ? input.prNumber : existing.prNumber,
    };
    this.decisions.set(this.key(input.projectKey, input.id), updated);
    return { ...updated };
  }

  async listDecisions(filter: DecisionFilter): Promise<KnoxDecision[]> {
    return filterAndPaginateDecisions(Array.from(this.decisions.values()), filter).items;
  }

  async queryActions(filter: DecisionFilter): Promise<QueryActionsResult> {
    return filterAndPaginateDecisions(Array.from(this.decisions.values()), filter);
  }

  async getStatusReport(projectKey: string): Promise<StatusReport> {
    const projectDecisions = Array.from(this.decisions.values()).filter(
      (d) => d.projectKey === projectKey,
    );
    const projectSessions = Array.from(this.sessions.values()).filter(
      (s) => s.projectKey === projectKey,
    );
    const [roster, queryLogs] = await Promise.all([
      this.listRosterMembers(projectKey),
      this.listQueryLogs(projectKey, 200),
    ]);
    return buildStatusReport(projectKey, projectDecisions, projectSessions, roster, queryLogs);
  }

  async findDedupeCandidate(
    projectKey: string,
    dedupeKey: string,
    sinceIso?: string,
  ): Promise<KnoxDecision | null> {
    const found = Array.from(this.decisions.values())
      .filter(
        (d) =>
          d.projectKey === projectKey &&
          d.isCurrent &&
          d.dedupeKey === dedupeKey &&
          (!sinceIso || d.createdAt >= sinceIso),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return found ? { ...found } : null;
  }

  async bumpSeenCount(projectKey: string, id: string): Promise<void> {
    const existing = this.decisions.get(this.key(projectKey, id));
    if (existing) {
      this.decisions.set(this.key(projectKey, id), {
        ...existing,
        seenCount: (existing.seenCount ?? 1) + 1,
      });
    }
  }

  async recordQueryLog(entry: QueryLogEntry): Promise<void> {
    this.queryLogs.push({ ...entry });
  }

  async listQueryLogs(projectKey: string, limit = 25): Promise<QueryLogEntry[]> {
    return this.queryLogs
      .filter((l) => l.projectKey === projectKey)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async listIssueLinkedDecisions(): Promise<KnoxDecision[]> {
    return Array.from(this.decisions.values())
      .filter((d) => Boolean(d.issueKey && d.issueKey.trim()) && d.isCurrent)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((d) => ({ ...d }));
  }

  async markSuperseded(projectKey: string, id: string): Promise<void> {
    const existing = this.decisions.get(this.key(projectKey, id));
    if (existing) {
      this.decisions.set(this.key(projectKey, id), { ...existing, isCurrent: false });
    }
  }

  async deleteDecision(projectKey: string, id: string): Promise<void> {
    this.decisions.delete(this.key(projectKey, id));
    this.relations = this.relations.filter(
      (r) => r.projectKey !== projectKey || (r.sourceId !== id && r.targetId !== id),
    );
  }

  async resolveDecisionDoubt(
    projectKey: string,
    id: string,
    resolutionNote: string,
  ): Promise<KnoxDecision | null> {
    const existing = this.decisions.get(this.key(projectKey, id));
    if (!existing || existing.kind !== 'doubt') return null;
    const updated: KnoxDecision = {
      ...existing,
      isResolved: true,
      resolutionNote,
    };
    this.decisions.set(this.key(projectKey, id), updated);
    return { ...updated };
  }

  async linkIssueToDecision(
    projectKey: string,
    id: string,
    issueKey: string,
  ): Promise<void> {
    const existing = this.decisions.get(this.key(projectKey, id));
    if (existing) {
      this.decisions.set(this.key(projectKey, id), { ...existing, issueKey });
    }
  }

  async saveRelation(relation: DecisionRelation): Promise<void> {
    this.relations.push({ ...relation });
  }

  async listRelations(projectKey: string): Promise<DecisionRelation[]> {
    return this.relations
      .filter((r) => r.projectKey === projectKey)
      .map((r) => ({ ...r }));
  }

  async startSession(session: KnoxSession): Promise<void> {
    this.sessions.set(this.key(session.projectKey, session.id), { ...session });
  }

  async findOpenSession(projectKey: string, actor: string): Promise<KnoxSession | null> {
    const found = Array.from(this.sessions.values()).find(
      (s) => s.projectKey === projectKey && s.actor === actor && s.isOpen,
    );
    return found ? { ...found } : null;
  }

  async endSession(
    projectKey: string,
    sessionId: string,
    endedAt: string,
  ): Promise<KnoxSession | null> {
    const existing = this.sessions.get(this.key(projectKey, sessionId));
    if (!existing) return null;
    const closed: KnoxSession = { ...existing, endedAt, isOpen: false };
    this.sessions.set(this.key(projectKey, sessionId), closed);
    return { ...closed };
  }

  async listRecentSessions(projectKey: string, limit = 20): Promise<KnoxSession[]> {
    return Array.from(this.sessions.values())
      .filter((s) => s.projectKey === projectKey)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit)
      .map((s) => ({ ...s }));
  }

  async upsertRosterMember(member: RosterMember): Promise<void> {
    this.roster.set(this.key(member.projectKey, member.accountId), {
      ...member,
      ownedPaths: [...member.ownedPaths],
    });
  }

  async removeRosterMember(projectKey: string, accountId: string): Promise<void> {
    this.roster.delete(this.key(projectKey, accountId));
  }

  async listRosterMembers(projectKey: string): Promise<RosterMember[]> {
    return Array.from(this.roster.values())
      .filter((m) => m.projectKey === projectKey)
      .map((m) => ({ ...m, ownedPaths: [...m.ownedPaths] }));
  }
}

/**
 * In-memory JiraPort fake that records created issues and comments for assertions.
 */
export class FakeJiraAdapter implements JiraPort {
  public assignableUsers: JiraUserSummary[] = [];
  public openIssueCounts = new Map<string, number>();
  public browseByProject = new Map<string, boolean>();
  public adminByProject = new Map<string, boolean>();
  public createdIssues: Array<{ input: CreateJiraIssueInput; result: CreatedJiraIssue }> = [];
  public reassignedIssues: Array<{ issueKey: string; assigneeAccountId: string }> = [];
  public comments: Array<{ issueKey: string; bodyText: string; asApp?: boolean }> = [];
  public indexedIssues: JiraIndexedIssue[] = [];
  public permissions: JiraPermissions = {
    administerProjects: true,
    createIssues: true,
    assignIssues: true,
  };
  private nextIssueNum = 101;

  async searchAssignableUsers(
    _projectKey: string,
    query: string,
  ): Promise<JiraUserSummary[]> {
    const q = query.trim().toLowerCase();
    if (!q) return this.assignableUsers;
    return this.assignableUsers.filter((u) =>
      u.displayName.toLowerCase().includes(q),
    );
  }

  async getProjectDetails(projectKey: string): Promise<JiraProjectSummary> {
    return {
      key: projectKey,
      name: `${projectKey} Project`,
      issueTypes: ['Task', 'Bug', 'Story'],
    };
  }

  public currentUser: JiraUserSummary = {
    accountId: 'test-admin',
    displayName: 'Test Admin',
    avatarUrl: null,
    active: true,
  };

  async getMyself(): Promise<JiraUserSummary> {
    return { ...this.currentUser };
  }

  async getMyPermissions(projectKey: string): Promise<JiraPermissions> {
    return {
      ...this.permissions,
      administerProjects:
        this.adminByProject.get(projectKey) ?? this.permissions.administerProjects,
    };
  }

  async getProjectPermissions(
    projectKey: string,
  ): Promise<{ browse: boolean; administer: boolean }> {
    return {
      browse: this.browseByProject.get(projectKey) ?? true,
      administer: this.adminByProject.get(projectKey) ?? false,
    };
  }

  async countUserOpenIssues(_projectKey: string, accountId: string): Promise<number> {
    return this.openIssueCounts.get(accountId) ?? 0;
  }

  async createAndAssignIssue(
    input: CreateJiraIssueInput,
  ): Promise<CreatedJiraIssue> {
    const num = this.nextIssueNum++;
    const key = `${input.projectKey}-${num}`;
    const result: CreatedJiraIssue = {
      id: String(10000 + num),
      key,
      url: `https://example.atlassian.net/browse/${key}`,
      assigneeAccountId: input.assigneeAccountId ?? null,
    };
    this.createdIssues.push({ input, result });
    return result;
  }

  async reassignIssue(issueKey: string, assigneeAccountId: string): Promise<void> {
    this.reassignedIssues.push({ issueKey, assigneeAccountId });
  }

  async addIssueComment(
    issueKey: string,
    bodyText: string,
    options?: { asApp?: boolean },
  ): Promise<void> {
    this.comments.push({ issueKey, bodyText, asApp: options?.asApp });
  }

  async issueCommentExists(
    issueKey: string,
    needle: string,
    _options?: { asApp?: boolean },
  ): Promise<boolean> {
    return this.comments.some(
      (c) => c.issueKey === issueKey && c.bodyText.includes(needle),
    );
  }

  async searchIssues(jql: string, limit = 25): Promise<JiraIndexedIssue[]> {
    const matchKey = jql.match(/key\s*=\s*["']?([A-Z0-9]+-\d+)["']?/i)?.[1];
    const items = matchKey
      ? this.indexedIssues.filter((i) => i.key.toUpperCase() === matchKey.toUpperCase())
      : this.indexedIssues;
    return items.slice(0, limit);
  }
}

/**
 * In-memory ConfluencePort fake for ADR import tests.
 */
export class FakeConfluenceAdapter implements ConfluencePort {
  public pages = new Map<string, ConfluencePageSummary>();

  async getPage(pageId: string): Promise<ConfluencePageSummary> {
    const page = this.pages.get(pageId);
    if (!page) {
      throw new Error(`Confluence page ${pageId} not found`);
    }
    return page;
  }

  async listSpacePages(spaceKeyOrId: string, limit = 25): Promise<ConfluencePageSummary[]> {
    return Array.from(this.pages.values())
      .filter((p) => !spaceKeyOrId || p.spaceId === spaceKeyOrId)
      .slice(0, limit);
  }
}
