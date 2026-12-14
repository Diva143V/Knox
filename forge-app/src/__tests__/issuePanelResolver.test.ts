import { describe, expect, it } from 'vitest';
import { DecisionEngine } from '../domain/decisionEngine';
import { GuardrailMatcher } from '../domain/guardrailMatcher';
import { createIssuePanelHandlers } from '../resolvers/issuePanelResolver';
import { FakeJiraAdapter, InMemoryStorageAdapter } from './fakes';
import { RosterEngine } from '../domain/rosterEngine';

function createTestHandlers() {
  const storage = new InMemoryStorageAdapter();
  const jira = new FakeJiraAdapter();
  const decisions = new DecisionEngine(storage);
  const guardrails = new GuardrailMatcher(storage);
  const roster = new RosterEngine(storage, jira);
  return {
    storage,
    jira,
    decisions,
    roster,
    handlers: createIssuePanelHandlers({ storage, jira, decisions, guardrails, roster }),
  };
}

describe('issuePanelResolver handlers', () => {
  it('loads linked decisions, open doubts, and guardrail findings for the active issue', async () => {
    const { decisions, handlers } = createTestHandlers();

    await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-10',
      actor: 'dev',
      kind: 'decide',
      summary: 'Keep Forge SQL migrations',
      rationale: 'Idempotent schema via migrationRunner.',
      rejectedAlternatives: ['Raw SQL outside storage adapter'],
      files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
    });

    const doubt = await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-10',
      actor: 'dev',
      kind: 'doubt',
      summary: 'Should install hook call ensureReady?',
      files: ['forge-app/src/resolvers/triggerHandler.ts'],
    });

    await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-99',
      actor: 'dev',
      kind: 'decide',
      summary: 'Unrelated issue decision',
    });

    const ctx = await handlers.loadIssueContext({
      projectKey: 'DEMO',
      issueKey: 'DEMO-10',
    });

    expect(ctx.decisions).toHaveLength(2);
    expect(ctx.openDoubts).toHaveLength(1);
    expect(ctx.openDoubts[0]?.id).toBe(doubt.id);
    expect(ctx.guardrails.findings.some((f) => f.decision.kind === 'doubt')).toBe(true);
  });

  it('resolves an open doubt with a resolution note', async () => {
    const { decisions, handlers } = createTestHandlers();

    const doubt = await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-7',
      actor: 'dev',
      kind: 'doubt',
      summary: 'Need roster fallback assignee?',
    });

    const resolved = await handlers.resolveDoubt({
      projectKey: 'DEMO',
      decisionId: doubt.id,
      resolutionNote: 'Fallback to reviewer role when no path match.',
    });

    expect(resolved.isResolved).toBe(true);
    expect(resolved.resolutionNote).toContain('reviewer role');

    const ctx = await handlers.loadIssueContext({
      projectKey: 'DEMO',
      issueKey: 'DEMO-7',
    });
    expect(ctx.openDoubts).toHaveLength(0);
  });

  it('creates and assigns a follow-up ticket from an issue-linked doubt', async () => {
    const { decisions, jira, roster, handlers, storage } = createTestHandlers();

    await roster.addMember({
      projectKey: 'DEMO',
      accountId: 'acc-roster',
      displayName: 'Dana Resolver',
      role: 'doubt_resolver',
      ownedPaths: ['forge-app/src/resolvers'],
    });

    const doubt = await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-42',
      actor: 'dev',
      kind: 'doubt',
      summary: 'Wire issue panel resolver separately?',
      rationale: 'Avoid shared UI resolver exports.',
      files: ['forge-app/src/resolvers/issuePanelResolver.ts'],
    });

    const created = await handlers.createFollowUpTicket({
      projectKey: 'DEMO',
      decisionId: doubt.id,
      issueType: 'Task',
    });

    expect(created.key).toMatch(/^DEMO-\d+$/);
    expect(jira.createdIssues).toHaveLength(1);
    expect(jira.createdIssues[0]?.input.assigneeAccountId).toBe('acc-roster');
    expect(jira.createdIssues[0]?.input.parentIssueKey).toBe('DEMO-42');
    expect(jira.createdIssues[0]?.input.sourceDecisionId).toBe(doubt.id);

    const relations = await storage.listRelations('DEMO');
    expect(
      relations.some((rel) => rel.relationType === 'resolves' && rel.targetId === doubt.id),
    ).toBe(true);
  });

  it('waives a guardrail finding and supersedes an existing linked decision', async () => {
    const { decisions, handlers } = createTestHandlers();

    const guardrail = await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-55',
      actor: 'security-lead',
      kind: 'guardrail',
      summary: 'Require api.asUser() for Jira writes',
      files: ['src/adapters/forgeJiraAdapter.ts'],
    });

    const waived = await handlers.waiveGuardrail({
      projectKey: 'DEMO',
      decisionId: guardrail.id,
      waiveReason: 'Approved temporary exception for migration script',
      issueKey: 'DEMO-55',
    });
    expect(waived.kind).toBe('guardrail');
    expect(waived.waivedBy).toBe('forge-issue-panel');
    expect(waived.waiveReason).toContain('temporary exception');

    const superseded = await handlers.supersedeDecision({
      projectKey: 'DEMO',
      supersedesId: guardrail.id,
      issueKey: 'DEMO-55',
      summary: 'Enforce api.asUser() with retry wrapper',
      rationale: 'Handles 429 rate limits cleanly.',
    });
    expect(superseded.summary).toBe('Enforce api.asUser() with retry wrapper');

    const all = await decisions.listDecisions({ projectKey: 'DEMO' });
    const old = all.find((d) => d.id === guardrail.id);
    expect(old?.isCurrent).toBe(false);
  });

  it('respects issue-scoped guardrail waivers when loadIssueContext refreshes', async () => {
    const { decisions, handlers } = createTestHandlers();

    const guardrail = await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-60',
      actor: 'security-lead',
      kind: 'guardrail',
      summary: 'Require api.asUser() for Jira writes',
      files: ['src/adapters/forgeJiraAdapter.ts'],
    });

    await handlers.waiveGuardrail({
      projectKey: 'DEMO',
      decisionId: guardrail.id,
      waiveReason: 'Approved temporary exception for DEMO-60',
      issueKey: 'DEMO-60',
    });

    const waivedCtx = await handlers.loadIssueContext({
      projectKey: 'DEMO',
      issueKey: 'DEMO-60',
    });
    expect(waivedCtx.guardrails.passed).toBe(true);
    expect(waivedCtx.guardrails.findings).toHaveLength(1);
    expect(waivedCtx.guardrails.findings[0]?.waived).toBe(true);
    expect(waivedCtx.guardrails.findings[0]?.severity).toBe('warning');

    await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-61',
      actor: 'dev',
      kind: 'decide',
      summary: 'Touch Jira adapter in DEMO-61',
      files: ['src/adapters/forgeJiraAdapter.ts'],
    });

    const otherCtx = await handlers.loadIssueContext({
      projectKey: 'DEMO',
      issueKey: 'DEMO-61',
    });
    expect(otherCtx.guardrails.passed).toBe(false);
    expect(
      otherCtx.guardrails.findings.some(
        (f) => f.decision.id === guardrail.id && !f.waived && f.severity === 'blocker',
      ),
    ).toBe(true);
  });

  it('reassigns the active issue via jira.reassignIssue', async () => {
    const { jira, handlers } = createTestHandlers();
    const res = await handlers.reassignIssue({
      issueKey: 'DEMO-42',
      assigneeAccountId: 'acc-new-owner',
    });
    expect(res).toEqual({ ok: true });
    expect(jira.reassignedIssues).toEqual([
      { issueKey: 'DEMO-42', assigneeAccountId: 'acc-new-owner' },
    ]);
  });

  it('returns capabilities in loadIssueContext, enforces RBAC, and derives actor/waivedBy from context.accountId', async () => {
    const { decisions, jira, roster, handlers } = createTestHandlers();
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
    await roster.addMember({
      projectKey: 'DEMO',
      accountId: 'acc-resolver',
      displayName: 'Doubt Resolver',
      role: 'doubt_resolver',
      ownedPaths: ['src/*'],
    });

    const doubt = await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-15',
      actor: 'dev',
      kind: 'doubt',
      summary: 'Need RBAC check?',
    });
    const guardrail = await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-15',
      actor: 'dev',
      kind: 'guardrail',
      summary: 'Protect resolver',
      files: ['src/resolver.ts'],
    });

    // loadIssueContext returns viewer capabilities for unlisted user & owner capabilities for owner
    const viewerCtx = await handlers.loadIssueContext(
      { projectKey: 'DEMO', issueKey: 'DEMO-15' },
      { accountId: 'acc-viewer' },
    );
    expect(viewerCtx.capabilities.role).toBe('viewer');
    expect(viewerCtx.capabilities.canMutateDecisions).toBe(false);

    const ownerCtx = await handlers.loadIssueContext(
      { projectKey: 'DEMO', issueKey: 'DEMO-15' },
      { accountId: 'acc-owner' },
    );
    expect(ownerCtx.capabilities.role).toBe('guardrail_owner');
    expect(ownerCtx.capabilities.canWaiveGuardrail).toBe(true);

    // Viewer & missing context fail closed on all mutating handlers
    await expect(
      handlers.resolveDoubt(
        { projectKey: 'DEMO', decisionId: doubt.id, resolutionNote: 'Nope' },
        { accountId: 'acc-viewer' },
      ),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.resolveDoubt({
        projectKey: 'DEMO',
        decisionId: doubt.id,
        resolutionNote: 'Nope anon',
      }),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.supersedeDecision(
        { projectKey: 'DEMO', supersedesId: guardrail.id, summary: 'Denied' },
        { accountId: 'acc-viewer' },
      ),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.createFollowUpTicket(
        { projectKey: 'DEMO', decisionId: doubt.id },
        { accountId: 'acc-viewer' },
      ),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.reassignIssue(
        { projectKey: 'DEMO', issueKey: 'DEMO-15', assigneeAccountId: 'acc-owner' },
        { accountId: 'acc-viewer' },
      ),
    ).rejects.toThrow(/Forbidden/);

    // Doubt resolver cannot waive guardrails
    await expect(
      handlers.waiveGuardrail(
        {
          projectKey: 'DEMO',
          decisionId: guardrail.id,
          waiveReason: 'Unauthorized waive',
          waivedBy: 'spoofed-owner',
        },
        { accountId: 'acc-resolver' },
      ),
    ).rejects.toThrow(/Forbidden/);

    // Guardrail owner can waive and waivedBy is derived from context.accountId
    const waived = await handlers.waiveGuardrail(
      {
        projectKey: 'DEMO',
        decisionId: guardrail.id,
        waiveReason: 'Approved',
        waivedBy: 'spoofed-owner',
      },
      { accountId: 'acc-owner' },
    );
    expect(waived.waivedBy).toBe('acc-owner');

    // supersedeDecision derives actor from context.accountId
    const superseded = await handlers.supersedeDecision(
      {
        projectKey: 'DEMO',
        supersedesId: guardrail.id,
        summary: 'Superseded by resolver',
        actor: 'spoofed-actor',
      },
      { accountId: 'acc-resolver' },
    );
    expect(superseded.actor).toBe('acc-resolver');
  });
});