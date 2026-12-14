import { describe, expect, it } from 'vitest';
import { DecisionEngine } from '../domain/decisionEngine';
import { createProjectPageHandlers } from '../resolvers/projectPageResolver';
import {
  FakeConfluenceAdapter,
  FakeJiraAdapter,
  InMemoryStorageAdapter,
} from './fakes';
import { RosterEngine } from '../domain/rosterEngine';

function createTestHandlers() {
  const storage = new InMemoryStorageAdapter();
  const jira = new FakeJiraAdapter();
  const confluence = new FakeConfluenceAdapter();
  const decisions = new DecisionEngine(storage);
  const roster = new RosterEngine(storage, jira);
  return { storage, jira, confluence, decisions, roster, handlers: createProjectPageHandlers({
    storage,
    jira,
    confluence,
    decisions,
    roster,
  }) };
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

    const listed = await handlers.listDecisions({ projectKey: 'DEMO' });
    expect(listed).toHaveLength(1);
    expect(listed[0]?.summary).toBe('Use Forge SQL');
  });

  it('seeds demo data once and reports already seeded on repeat', async () => {
    const { handlers } = createTestHandlers();

    const first = await handlers.seedDemoData({ projectKey: 'KNOX' });
    expect(first.alreadySeeded).toBe(false);
    expect(first.seededCount).toBeGreaterThan(0);

    const decisions = await handlers.listDecisions({ projectKey: 'KNOX' });
    expect(decisions.length).toBeGreaterThanOrEqual(6);

    const second = await handlers.seedDemoData({ projectKey: 'KNOX' });
    expect(second.alreadySeeded).toBe(true);
    expect(second.seededCount).toBe(0);
  });

  it('imports a Confluence ADR and traces lineage from the decisions tab', async () => {
    const { confluence, handlers } = createTestHandlers();
    confluence.pages.set('42', {
      id: '42',
      title: 'ADR-001 Storage',
      spaceId: '1',
      bodyText: 'We chose Forge SQL for decision graph storage.',
    });

    const imported = await handlers.importConfluenceAdr({
      projectKey: 'DEMO',
      pageId: '42',
      actor: 'architect',
    });
    expect(imported.confluencePageId).toBe('42');
    expect(imported.summary).toContain('ADR-001 Storage');

    const trace = await handlers.traceLineage({
      projectKey: 'DEMO',
      decisionId: imported.id,
    });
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

    const found = await handlers.searchAssignableUsers({
      projectKey: 'DEMO',
      query: 'Alice',
    });
    expect(found).toHaveLength(1);

    await handlers.addRosterMember({
      projectKey: 'DEMO',
      accountId: 'acc-1',
      displayName: 'Alice Owner',
      role: 'guardrail_owner',
      ownedPaths: 'src/storage/*',
    });

    const roster = await handlers.listRosterMembers({ projectKey: 'DEMO' });
    expect(roster).toHaveLength(1);
    expect(roster[0]?.role).toBe('guardrail_owner');
    expect(roster[0]?.ownedPaths).toContain('src/storage/*');

    await handlers.removeRosterMember({
      projectKey: 'DEMO',
      accountId: 'acc-1',
    });
    expect(await handlers.listRosterMembers({ projectKey: 'DEMO' })).toHaveLength(0);
  });

  it('suggests roster assignee and creates a Jira ticket from a decision', async () => {
    const { decisions, jira, handlers, storage } = createTestHandlers();

    await handlers.addRosterMember({
      projectKey: 'DEMO',
      accountId: 'acc-9',
      displayName: 'Bob Resolver',
      role: 'doubt_resolver',
      ownedPaths: 'forge-app/src/adapters/*',
    });

    const doubt = await decisions.recordDecision({
      projectKey: 'DEMO',
      actor: 'dev',
      kind: 'doubt',
      summary: 'Should migrations run on install?',
      rationale: 'Need idempotent SQL bootstrap.',
      files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
    });

    const suggested = await handlers.suggestAssignee({
      projectKey: 'DEMO',
      decisionId: doubt.id,
    });
    expect(suggested?.accountId).toBe('acc-9');

    const created = await handlers.createTicketFromDecision({
      projectKey: 'DEMO',
      decisionId: doubt.id,
      issueType: 'Task',
    });

    expect(created.key).toMatch(/^DEMO-\d+$/);
    expect(jira.createdIssues).toHaveLength(1);
    expect(jira.createdIssues[0]?.input.assigneeAccountId).toBe('acc-9');
    expect(jira.createdIssues[0]?.input.sourceDecisionId).toBe(doubt.id);

    const relations = await storage.listRelations('DEMO');
    expect(
      relations.some((rel) => rel.relationType === 'resolves' && rel.targetId === doubt.id),
    ).toBe(true);
  });

  it('resolves getCurrentCapabilities and enforces RBAC on mutations when context.accountId is provided', async () => {
    const { jira, roster, handlers } = createTestHandlers();
    jira.permissions = {
      administerProjects: false,
      createIssues: false,
      assignIssues: false,
    };

    await roster.addMember({
      projectKey: 'DEMO',
      accountId: 'acc-owner',
      displayName: 'Guardrail Owner',
      role: 'guardrail_owner',
      ownedPaths: ['src/*'],
    });

    // Viewer (not in roster, no Jira admin)
    const viewerCaps = await handlers.getCurrentCapabilities(
      { projectKey: 'DEMO' },
      { accountId: 'acc-viewer' },
    );
    expect(viewerCaps.role).toBe('viewer');
    expect(viewerCaps.canMutateDecisions).toBe(false);

    await expect(
      handlers.recordDecision(
        {
          projectKey: 'DEMO',
          kind: 'decide',
          summary: 'Should fail for viewer',
        },
        { accountId: 'acc-viewer' },
      ),
    ).rejects.toThrow(/Forbidden/);

    // Guardrail owner can mutate decisions and waive guardrails, but cannot manage roster or delete
    const ownerCaps = await handlers.getCurrentCapabilities(
      { projectKey: 'DEMO' },
      { accountId: 'acc-owner' },
    );
    expect(ownerCaps.role).toBe('guardrail_owner');
    expect(ownerCaps.canWaiveGuardrail).toBe(true);
    expect(ownerCaps.canManageRoster).toBe(false);

    const created = await handlers.recordDecision(
      {
        projectKey: 'DEMO',
        kind: 'guardrail',
        summary: 'Allowed for guardrail_owner',
        files: ['src/index.ts'],
      },
      { accountId: 'acc-owner' },
    );
    expect(created.summary).toBe('Allowed for guardrail_owner');

    await expect(
      handlers.addRosterMember(
        {
          projectKey: 'DEMO',
          accountId: 'acc-2',
          displayName: 'Bob',
          role: 'reviewer',
          ownedPaths: [],
        },
        { accountId: 'acc-owner' },
      ),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.deleteDecision(
        { projectKey: 'DEMO', id: created.id },
        { accountId: 'acc-owner' },
      ),
    ).rejects.toThrow(/Forbidden/);
  });

  it('reassigns an issue, evaluates diffs via checkDiff, and returns safe getWebhookInfo fallback', async () => {
    const { decisions, jira, handlers } = createTestHandlers();

    await decisions.recordDecision({
      projectKey: 'DEMO',
      actor: 'architect',
      kind: 'guardrail',
      summary: 'Protect Forge SQL adapter',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });

    const reassigned = await handlers.reassignIssue({
      projectKey: 'DEMO',
      issueKey: 'DEMO-42',
      assigneeAccountId: 'acc-9',
    });
    expect(reassigned).toEqual({ ok: true });
    expect(jira.reassignedIssues).toEqual([
      { issueKey: 'DEMO-42', assigneeAccountId: 'acc-9' },
    ]);

    const diff = [
      'diff --git a/src/adapters/forgeSqlStorage.ts b/src/adapters/forgeSqlStorage.ts',
      '--- a/src/adapters/forgeSqlStorage.ts',
      '+++ b/src/adapters/forgeSqlStorage.ts',
      '@@ -1 +1 @@',
      '+// touched',
    ].join('\n');

    const diffResult = await handlers.checkDiff({
      projectKey: 'DEMO',
      diff,
      commitSha: 'deadbeef',
      repositorySlug: 'acme/knox',
      prNumber: 12,
    });
    expect(diffResult.passed).toBe(false);
    expect(diffResult.parsedFiles).toContain('src/adapters/forgeSqlStorage.ts');
    expect(diffResult.commitSha).toBe('deadbeef');
    expect(diffResult.repositorySlug).toBe('acme/knox');
    expect(diffResult.prNumber).toBe(12);

    const webhookInfo = await handlers.getWebhookInfo({});
    expect(webhookInfo).toEqual({ url: null, configured: false });
  });

  it('fails closed when context.accountId is absent and enforces canMutateDecisions on seedDemoData, importConfluenceAdr, and applyFrameworkPack', async () => {
    const { jira, roster, confluence, handlers } = createTestHandlers();
    jira.permissions = {
      administerProjects: false,
      createIssues: false,
      assignIssues: false,
    };

    await roster.addMember({
      projectKey: 'DEMO',
      accountId: 'acc-owner',
      displayName: 'Guardrail Owner',
      role: 'guardrail_owner',
      ownedPaths: ['src/*'],
    });

    confluence.pages.set('77', {
      id: '77',
      title: 'ADR-077',
      spaceId: '1',
      bodyText: 'Fail closed RBAC.',
    });

    // Missing context.accountId fails closed when roster is non-empty
    await expect(
      handlers.recordDecision({
        projectKey: 'DEMO',
        kind: 'decide',
        summary: 'Anonymous mutation',
      }),
    ).rejects.toThrow(/Forbidden/);

    // seedDemoData, importConfluenceAdr, applyFrameworkPack reject viewer and missing accountId
    await expect(
      handlers.seedDemoData({ projectKey: 'DEMO' }, { accountId: 'acc-viewer' }),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.seedDemoData({ projectKey: 'DEMO' }),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.importConfluenceAdr(
        { projectKey: 'DEMO', pageId: '77' },
        { accountId: 'acc-viewer' },
      ),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.applyFrameworkPack(
        { projectKey: 'DEMO', pack: 'atlassian-forge' },
        { accountId: 'acc-viewer' },
      ),
    ).rejects.toThrow(/Forbidden/);

    // Guardrail owner is allowed to run all three
    const packResult = await handlers.applyFrameworkPack(
      { projectKey: 'DEMO', pack: 'atlassian-forge' },
      { accountId: 'acc-owner' },
    );
    expect(packResult.length).toBeGreaterThan(0);

    const imported = await handlers.importConfluenceAdr(
      { projectKey: 'DEMO', pageId: '77', actor: 'spoofed' },
      { accountId: 'acc-owner' },
    );
    expect(imported.actor).toBe('acc-owner');
  });
});