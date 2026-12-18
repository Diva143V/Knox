import { describe, expect, it } from 'vitest';
import {
  AuthPolicy,
  AuthorizationError,
} from '../domain/authPolicy';
import { DecisionEngine } from '../domain/decisionEngine';
import { createProjectPageHandlers } from '../resolvers/projectPageResolver';
import {
  FakeConfluenceAdapter,
  FakeJiraAdapter,
  InMemoryStorageAdapter,
} from './fakes';
import { RosterEngine } from '../domain/rosterEngine';

const TEST_CTX = { accountId: 'test-admin' };

function createTestHandlers() {
  const storage = new InMemoryStorageAdapter();
  const jira = new FakeJiraAdapter();
  jira.adminByProject.set('KNOX', true);
  jira.adminByProject.set('DEMO', true);
  jira.adminByProject.set('OTHER', true);
  const confluence = new FakeConfluenceAdapter();
  const decisions = new DecisionEngine(storage);
  const roster = new RosterEngine(storage, jira);
  const auth = new AuthPolicy(storage, jira);
  return {
    storage,
    jira,
    confluence,
    decisions,
    roster,
    auth,
    handlers: createProjectPageHandlers({
      storage,
      jira,
      confluence,
      decisions,
      roster,
      auth,
    }),
  };
}

describe('projectPageResolver handlers', () => {
  it('lists project decisions for the project page decisions tab', async () => {
    const { decisions, handlers } = createTestHandlers();
    await decisions.recordDecision({
      projectKey: 'DEMO',
      actor: 'dev',
      kind: 'decide',
      summary: 'Use Forge SQL',
    });

    const listed = await handlers.listDecisions({ projectKey: 'DEMO' }, TEST_CTX);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.summary).toBe('Use Forge SQL');
  });

  it('seeds demo data once and reports already seeded on repeat', async () => {
    const { handlers } = createTestHandlers();

    const first = await handlers.seedDemoData({ projectKey: 'KNOX' }, TEST_CTX);
    expect(first.alreadySeeded).toBe(false);
    expect(first.seededCount).toBe(32);

    const decisions = await handlers.listDecisions({ projectKey: 'KNOX' }, TEST_CTX);
    expect(decisions).toHaveLength(32);
    expect(decisions.some((d) => d.issueKey === 'DEMO-101')).toBe(true);
    expect(decisions.some((d) => d.issueKey === 'KNOX-101')).toBe(true);
    expect(decisions.some((d) => typeof d.prNumber === 'number' && d.commitSha)).toBe(true);
    expect(
      decisions.some((d) => d.kind === 'doubt' && d.isResolved && d.resolutionNote),
    ).toBe(true);
    expect(
      decisions.some((d) => d.kind === 'doubt' && !d.isResolved),
    ).toBe(true);
    expect(
      decisions.some((d) => d.kind === 'note' && d.tags.includes('recommendation')),
    ).toBe(true);

    const roster = await handlers.listRosterMembers({ projectKey: 'KNOX' }, TEST_CTX);
    expect(roster).toHaveLength(5);
    expect(roster.map((m) => m.accountId).sort()).toEqual([
      'demo-alex',
      'demo-liam',
      'demo-maya',
      'demo-priya',
      'demo-sam',
    ]);

    const second = await handlers.seedDemoData({ projectKey: 'KNOX' }, TEST_CTX);
    expect(second.alreadySeeded).toBe(true);
    expect(second.seededCount).toBe(0);

    await handlers.addRosterMember(
      {
        projectKey: 'KNOX',
        accountId: 'real-teammate',
        displayName: 'Real Teammate',
        role: 'contributor',
      },
      TEST_CTX,
    );

    const cleared = await handlers.clearDemoData({ projectKey: 'KNOX' }, TEST_CTX);
    expect(cleared).toEqual({ deletedCount: 32, removedRosterCount: 5 });

    const remainingDecisions = await handlers.listDecisions({ projectKey: 'KNOX' }, TEST_CTX);
    expect(remainingDecisions).toHaveLength(0);

    const remainingRoster = await handlers.listRosterMembers({ projectKey: 'KNOX' }, TEST_CTX);
    expect(remainingRoster.map((m) => m.accountId)).toEqual(['real-teammate']);

    const reseeded = await handlers.seedDemoData({ projectKey: 'KNOX' }, TEST_CTX);
    expect(reseeded.alreadySeeded).toBe(false);
    expect(reseeded.seededCount).toBe(32);
  });

  it('imports a Confluence ADR and traces lineage from the decisions tab', async () => {
    const { confluence, handlers } = createTestHandlers();
    confluence.pages.set('42', {
      id: '42',
      title: 'ADR-001 Storage',
      spaceId: '1',
      bodyText: 'We chose Forge SQL for decision graph storage.',
    });

    const imported = await handlers.importConfluenceAdr(
      {
        projectKey: 'DEMO',
        pageId: '42',
        actor: 'architect',
      },
      TEST_CTX,
    );
    expect(imported.confluencePageId).toBe('42');
    expect(imported.summary).toContain('ADR-001 Storage');

    const trace = await handlers.traceLineage(
      {
        projectKey: 'DEMO',
        decisionId: imported.id,
      },
      TEST_CTX,
    );
    expect(trace.root.id).toBe(imported.id);
  });

  it('searches Jira users, adds roster members, and removes them', async () => {
    const { jira, handlers } = createTestHandlers();
    jira.assignableUsers = [
      {
        accountId: 'acc-1',
        displayName: 'Alice Owner',
        avatarUrl: null,
        active: true,
      },
    ];

    const found = await handlers.searchAssignableUsers(
      {
        projectKey: 'DEMO',
        query: 'Alice',
      },
      TEST_CTX,
    );
    expect(found).toHaveLength(1);

    await handlers.addRosterMember(
      {
        projectKey: 'DEMO',
        accountId: 'acc-1',
        displayName: 'Alice Owner',
        role: 'guardrail_owner',
        ownedPaths: 'src/storage/*',
      },
      TEST_CTX,
    );

    const roster = await handlers.listRosterMembers({ projectKey: 'DEMO' }, TEST_CTX);
    expect(roster).toHaveLength(1);
    expect(roster[0]?.role).toBe('guardrail_owner');
    expect(roster[0]?.ownedPaths).toContain('src/storage/*');

    await handlers.removeRosterMember(
      {
        projectKey: 'DEMO',
        accountId: 'acc-1',
      },
      TEST_CTX,
    );
    expect(await handlers.listRosterMembers({ projectKey: 'DEMO' }, TEST_CTX)).toHaveLength(0);
  });

  it('suggests roster assignee and creates a Jira ticket from a decision', async () => {
    const { decisions, jira, handlers, storage } = createTestHandlers();

    await handlers.addRosterMember(
      {
        projectKey: 'DEMO',
        accountId: 'acc-9',
        displayName: 'Bob Resolver',
        role: 'doubt_resolver',
        ownedPaths: 'forge-app/src/adapters/*',
      },
      TEST_CTX,
    );

    const doubt = await decisions.recordDecision({
      projectKey: 'DEMO',
      actor: 'dev',
      kind: 'doubt',
      summary: 'Should migrations run on install?',
      rationale: 'Need idempotent SQL bootstrap.',
      files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
    });

    const suggested = await handlers.suggestAssignee(
      {
        projectKey: 'DEMO',
        decisionId: doubt.id,
      },
      TEST_CTX,
    );
    expect(suggested?.accountId).toBe('acc-9');

    const created = await handlers.createTicketFromDecision(
      {
        projectKey: 'DEMO',
        decisionId: doubt.id,
        issueType: 'Task',
      },
      TEST_CTX,
    );

    expect(created.key).toMatch(/^DEMO-\d+$/);
    expect(jira.createdIssues).toHaveLength(1);
    expect(jira.createdIssues[0]?.input.assigneeAccountId).toBe('acc-9');
    expect(jira.createdIssues[0]?.input.sourceDecisionId).toBe(doubt.id);

    const relations = await storage.listRelations('DEMO');
    expect(
      relations.some((rel) => rel.relationType === 'resolves' && rel.targetId === doubt.id),
    ).toBe(true);
  });

  it('denies exportBundle for another project when caller is only a contributor on KNOX (IDOR)', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira = new FakeJiraAdapter();
    const decisions = new DecisionEngine(storage);
    const roster = new RosterEngine(storage, jira);
    const contributorId = 'contrib-knox';

    const auth = new AuthPolicy(storage, jira);
    const handlers = createProjectPageHandlers({
      storage,
      jira,
      confluence: new FakeConfluenceAdapter(),
      decisions,
      roster,
      auth,
    });

    await roster.addMember({
      projectKey: 'KNOX',
      accountId: contributorId,
      displayName: 'Contributor',
      avatarUrl: null,
      role: 'contributor',
      ownedPaths: [],
    });

    await decisions.recordDecision({
      projectKey: 'OTHER',
      actor: 'admin',
      kind: 'decide',
      summary: 'Secret other-project decision',
    });

    await expect(
      handlers.exportBundle({ projectKey: 'OTHER' }, { accountId: contributorId }),
    ).rejects.toBeInstanceOf(AuthorizationError);

    await expect(
      handlers.exportBundle({ projectKey: 'OTHER' }, { accountId: contributorId }),
    ).rejects.toThrow(/importExport/i);
  });
});