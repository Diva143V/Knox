import type {
  ConfluencePageSummary,
  ConfluencePort,
  CreatedJiraIssue,
  CreateJiraIssueInput,
  DecisionFilter,
  DecisionRelation,
  JiraPort,
  JiraProjectSummary,
  JiraUserSummary,
  KnoxDecision,
  RosterMember,
  StoragePort,
} from '../domain/types';

/**
 * In-memory StoragePort fake for fast, deterministic unit tests.
 */
export class InMemoryStorageAdapter implements StoragePort {
  private decisions = new Map<string, KnoxDecision>();
  private relations: DecisionRelation[] = [];
  private roster = new Map<string, RosterMember>();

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
    });
  }

  async getDecision(projectKey: string, id: string): Promise<KnoxDecision | null> {
    const found = this.decisions.get(this.key(projectKey, id));
    return found ? { ...found } : null;
  }

  async listIssueLinkedDecisions(): Promise<KnoxDecision[]> {
    return Array.from(this.decisions.values())
      .filter((d) => d.isCurrent && d.issueKey)
      .map((d) => ({
        ...d,
        rejectedAlternatives: [...d.rejectedAlternatives],
        files: [...d.files],
        tags: [...d.tags],
      }));
  }

  async listDecisions(filter: DecisionFilter): Promise<KnoxDecision[]> {
    const matches = Array.from(this.decisions.values()).filter((d) => {
      if (d.projectKey !== filter.projectKey) return false;
      if (filter.issueKey && d.issueKey !== filter.issueKey) return false;
      if (filter.kind && d.kind !== filter.kind) return false;
      if (filter.currentOnly && !d.isCurrent) return false;
      if (filter.unresolvedOnly && d.isResolved) return false;
      if (filter.isResolved !== undefined && d.isResolved !== filter.isResolved) {
        return false;
      }
      return true;
    });
    matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return filter.limit ? matches.slice(0, filter.limit) : matches;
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
  public createdIssues: Array<{ input: CreateJiraIssueInput; result: CreatedJiraIssue }> = [];
  public comments: Array<{ issueKey: string; bodyText: string }> = [];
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

  async addIssueComment(issueKey: string, bodyText: string): Promise<void> {
    this.comments.push({ issueKey, bodyText });
  }

  async issueCommentExists(issueKey: string, needle: string): Promise<boolean> {
    return this.comments.some(
      (c) => c.issueKey === issueKey && c.bodyText.includes(needle),
    );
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
}
