import { browseUrlForIssue } from './jiraBrowseUrl';
import { matchesPathPrefix, normalizePaths } from './text';
import type {
  CreatedJiraIssue,
  DecisionKind,
  JiraPort,
  RosterMember,
  RosterRole,
  StoragePort,
} from './types';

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
   * weighting owned path matches first, role affinity second, and skipping
   * overloaded primary owners (>= 5 open Jira issues) when a backup exists.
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

    const ranked = members
      .map((member) => {
        let score = member.role === preferredRole ? 5 : 1;
        for (const file of files) {
          if (member.ownedPaths.some((pattern) => matchesPathPrefix(file, pattern))) {
            score += 10;
          }
        }
        return { member, score };
      })
      .sort((a, b) => b.score - a.score);

    const topCandidates = ranked.slice(0, 3);
    const loads = await Promise.all(
      topCandidates.map(async ({ member, score }) => ({
        member,
        score,
        openIssues: await this.jira.countUserOpenIssues(projectKey, member.accountId),
      })),
    );

    const primary = loads[0];
    if (!primary) return null;
    if (primary.openIssues >= 5) {
      const backup = loads
        .slice(1)
        .find((candidate) => candidate.openIssues < primary.openIssues);
      if (backup) return backup.member;
    }

    return primary.member;
  }

  async suggestAssigneeForDecision(
    projectKey: string,
    decisionId: string,
  ): Promise<RosterMember | null> {
    await this.storage.ensureReady();
    const decision = await this.storage.getDecision(projectKey, decisionId);
    if (!decision) {
      throw new Error(`Decision ${decisionId} not found in ${projectKey}`);
    }
    return this.resolveBestAssignee(projectKey, decision.files, decision.kind);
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
