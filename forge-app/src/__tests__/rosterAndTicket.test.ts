import { describe, expect, it } from 'vitest';
import { FakeJiraAdapter, InMemoryStorageAdapter } from './fakes';
import { DecisionEngine } from '../domain/decisionEngine';
import { RosterEngine } from '../domain/rosterEngine';
import { createAndLinkTicket } from '../domain/ticketLink';

describe('RosterEngine & Jira ticket creation', () => {
  it('adds Jira users to the project roster and routes best assignee by file ownership', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira = new FakeJiraAdapter();
    jira.assignableUsers = [
      {
        accountId: 'acc-storage',
        displayName: 'Priya Sharma',
        avatarUrl: null,
        active: true,
      },
      {
        accountId: 'acc-ui',
        displayName: 'Liam Chen',
        avatarUrl: null,
        active: true,
      },
    ];

    const roster = new RosterEngine(storage, jira);
    const searchHits = await jira.searchAssignableUsers('KNOX', 'priya');
    expect(searchHits.map((u) => u.accountId)).toEqual(['acc-storage']);

    await roster.addMember({
      projectKey: 'KNOX',
      accountId: 'acc-storage',
      displayName: 'Priya Sharma',
      role: 'guardrail_owner',
      ownedPaths: ['src/adapters/forgeSql*', 'src/domain/'],
    });

    await roster.addMember({
      projectKey: 'KNOX',
      accountId: 'acc-ui',
      displayName: 'Liam Chen',
      role: 'contributor',
      ownedPaths: ['src/frontend/'],
    });

    const matched = await roster.resolveBestAssignee(
      'KNOX',
      ['src/adapters/forgeSqlStorage.ts'],
      'guardrail',
    );
    expect(matched?.accountId).toBe('acc-storage');
  });

  it('creates and assigns a Jira ticket with rationale and rejected alternatives, linking back to Knox', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira = new FakeJiraAdapter();
    const decisions = new DecisionEngine(storage);
    const roster = new RosterEngine(storage, jira);

    await roster.addMember({
      projectKey: 'KNOX',
      accountId: 'acc-sec',
      displayName: 'Alex Rivera',
      role: 'doubt_resolver',
      ownedPaths: ['src/adapters/'],
    });

    const doubt = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'cursor',
      kind: 'doubt',
      summary: 'Confirm Jira 429 retry policy in ForgeJiraAdapter',
      rationale: 'Bulk follow-ups may hit Jira Cloud rate limits',
      rejectedAlternatives: ['Silently drop failed issue requests'],
      files: ['src/adapters/forgeJiraAdapter.ts'],
    });

    const created = await roster.draftAndCreateTicket({
      projectKey: 'KNOX',
      decisionId: doubt.id,
      issueType: 'Task',
    });

    expect(created.key).toBe('KNOX-101');
    expect(created.assigneeAccountId).toBe('acc-sec');
    expect(jira.createdIssues[0].input.rejectedAlternatives).toContain(
      'Silently drop failed issue requests',
    );

    const updated = await storage.getDecision('KNOX', doubt.id);
    expect(updated?.issueKey).toBe('KNOX-101');
  });

  it('skips overloaded primary owner in favor of backup Roster owner', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira = new FakeJiraAdapter();
    jira.openIssueCounts.set('acc-busy', 7);
    jira.openIssueCounts.set('acc-free', 1);

    const roster = new RosterEngine(storage, jira);
    await roster.addMember({
      projectKey: 'KNOX',
      accountId: 'acc-busy',
      displayName: 'Busy Owner',
      role: 'guardrail_owner',
      ownedPaths: ['src/adapters/'],
    });
    await roster.addMember({
      projectKey: 'KNOX',
      accountId: 'acc-free',
      displayName: 'Backup Owner',
      role: 'reviewer',
      ownedPaths: ['src/adapters/'],
    });

    const selected = await roster.resolveBestAssignee(
      'KNOX',
      ['src/adapters/forgeSqlStorage.ts'],
      'guardrail',
    );
    expect(selected?.accountId).toBe('acc-free');
  });

  it('does not create a second Jira issue when createAndLinkTicket is called again for the same decision', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira = new FakeJiraAdapter();
    const decisions = new DecisionEngine(storage);
    const roster = new RosterEngine(storage, jira);

    const doubt = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'cursor',
      kind: 'doubt',
      summary: 'Idempotent ticket link',
      files: ['src/domain/ticketLink.ts'],
    });

    const first = await createAndLinkTicket(
      { decisions, roster },
      { projectKey: 'KNOX', decisionId: doubt.id, actor: 'cursor' },
    );
    const second = await createAndLinkTicket(
      { decisions, roster },
      { projectKey: 'KNOX', decisionId: doubt.id, actor: 'cursor' },
    );

    expect(jira.createdIssues).toHaveLength(1);
    expect(first.created.key).toBe(second.created.key);
    expect(second.created.key).toBe('KNOX-101');
  });
});
