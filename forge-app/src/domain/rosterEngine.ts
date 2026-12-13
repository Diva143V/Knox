import { normalizePaths } from './text.js';
import type {
  CreatedJiraIssue,
  DecisionKind,
  JiraPort,
  JiraUserSummary,
  RosterMember,
  RosterRole,
  StoragePort,
} from './types.js';

export interface AddRosterMemberInput {
  projectKey: string;
  accountId: string;
  displayName: string;
  avatarUrl?: string | null;
  role: RosterRole;
  ownedPaths?: string[];
}

export interface CreateTicketFromDecisionInput {
  projectKey: string;
  decisionId: string;
  issueType?: string;
  assigneeAccountId?: string | null;
  summaryOverride?: string;
}

/**
 * Manages real Jira users in the project's Knox Roster, routes ownership by
 * file patterns/roles, and creates/assigns Jira tickets backed by decision context.
 */
export class RosterEngine {
  constructor(
    private readonly storage: StoragePort,
    private readonly jira: JiraPort,
  ) {}

  async searchJiraUsers(projectKey: string, query: string): Promise<JiraUserSummary[]> {
    return this.jira.searchAssignableUsers(projectKey, query);
  }

  async addMember(input: AddRosterMemberInput): Promise<RosterMember> {
    await this.storage.ensureReady();
    const member: RosterMember = {
      projectKey: input.projectKey,
      accountId: input.accountId.trim(),
      displayName: input.displayName.trim(),
      avatarUrl: input.avatarUrl ?? null,
      role: input.role,
      ownedPaths: normalizePaths(input.ownedPaths),
      addedAt: new Date().toISOString(),
    };
    await this.storage.upsertRosterMember(member);
    return member;
  }

  async removeMember(projectKey: string, accountId: string): Promise<void> {
    await this.storage.ensureReady();
    await this.storage.removeRosterMember(projectKey, accountId);
  }

  async listMembers(projectKey: string): Promise<RosterMember[]> {
    await this.storage.ensureReady();
    return this.storage.listRosterMembers(projectKey);
  }

  /**
   * Selects the best Roster assignee for a set of files and decision kind,
   * weighting owned path matches first and role affinity second.
   */
  async resolveBestAssignee(
    projectKey: string,
    files: string[],
    kind: DecisionKind,
  ): Promise<RosterMember | null> {
    await this.storage.ensureReady();
    const members = await this.storage.listRosterMembers(projectKey);
    if (members.length === 0) return null;

    const preferredRole: RosterRole =
      kind === 'doubt'
        ? 'doubt_resolver'
        : kind === 'guardrail'
          ? 'guardrail_owner'
          : 'reviewer';

    let best: { member: RosterMember; score: number } | null = null;
    for (const member of members) {
      let score = member.role === preferredRole ? 5 : 1;
      for (const file of files) {
        if (member.ownedPaths.some((pattern) => matchesPathPattern(file, pattern))) {
          score += 10;
        }
      }
      if (!best || score > best.score) {
        best = { member, score };
      }
    }

    return best?.member ?? null;
  }

  /**
   * Creates and assigns a real Jira ticket from a stored Knox decision/doubt,
   * then links the created issue key back to the decision.
   */
  async draftAndCreateTicket(
    input: CreateTicketFromDecisionInput,
  ): Promise<CreatedJiraIssue> {
    await this.storage.ensureReady();
    const decision = await this.storage.getDecision(input.projectKey, input.decisionId);
    if (!decision) {
      throw new Error(`Decision ${input.decisionId} not found in ${input.projectKey}`);
    }

    let assigneeAccountId = input.assigneeAccountId ?? null;
    if (!assigneeAccountId) {
      const matched = await this.resolveBestAssignee(
        input.projectKey,
        decision.files,
        decision.kind,
      );
      assigneeAccountId = matched?.accountId ?? null;
    }

    const created = await this.jira.createAndAssignIssue({
      projectKey: input.projectKey,
      summary: input.summaryOverride?.trim() || `[Knox ${decision.kind}] ${decision.summary}`,
      issueType: input.issueType ?? 'Task',
      assigneeAccountId,
      rationale: decision.rationale,
      rejectedAlternatives: decision.rejectedAlternatives,
      files: decision.files,
      sourceDecisionId: decision.id,
      parentIssueKey: decision.issueKey,
    });

    if (!decision.issueKey) {
      await this.storage.linkIssueToDecision(input.projectKey, decision.id, created.key);
    }

    return created;
  }
}

function matchesPathPattern(filePath: string, pattern: string): boolean {
  const normalizedFile = filePath.replace(/\\/g, '/');
  const cleanPattern = pattern.replace(/\*+$/, '');
  return normalizedFile === cleanPattern || normalizedFile.startsWith(cleanPattern);
}
