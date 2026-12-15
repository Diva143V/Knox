import { describe, expect, it } from 'vitest';
import { createKnoxActionHandlers } from '../actions/index';
import { AuthPolicy, AuthorizationError } from '../domain/authPolicy';
import { ContextEngine } from '../domain/contextEngine';
import { DecisionEngine } from '../domain/decisionEngine';
import { GuardrailMatcher } from '../domain/guardrailMatcher';
import { IngestEngine } from '../domain/ingestEngine';
import { RosterEngine } from '../domain/rosterEngine';
import { createIssuePanelHandlers } from '../resolvers/issuePanelResolver';
import { createProjectPageHandlers } from '../resolvers/projectPageResolver';
import {
  authorizeMutate,
  authorizeRead,
  requireMutatingAccountId,
  resolveActorAccountId,
} from '../runtime/entrypointRuntime';
import {
  FakeConfluenceAdapter,
  FakeJiraAdapter,
  InMemoryStorageAdapter,
} from './fakes';

function createRuntimeHarness(opts?: { admin?: boolean }) {
  const storage = new InMemoryStorageAdapter();
  const jira = new FakeJiraAdapter();
  jira.adminByProject.set('DEMO', opts?.admin ?? false);
  jira.permissions = {
    administerProjects: opts?.admin ?? false,
    createIssues: true,
    assignIssues: true,
  };
  const confluence = new FakeConfluenceAdapter();
  const decisions = new DecisionEngine(storage);
  const guardrails = new GuardrailMatcher(storage);
  const roster = new RosterEngine(storage, jira);
  const context = new ContextEngine(storage);
  const ingest = new IngestEngine(storage, decisions);
  const auth = new AuthPolicy(storage, jira);

  return {
    storage,
    jira,
    confluence,
    decisions,
    guardrails,
    roster,
    context,
    ingest,
    auth,
    actions: createKnoxActionHandlers({
      storage,
      jira,
      decisions,
      guardrails,
      roster,
      confluence,
      context,
      ingest,
      auth,
    }),
    projectPage: createProjectPageHandlers({
      storage,
      jira,
      confluence,
      decisions,
      roster,
      auth,
      guardrails,
      ingest,
    }),
    issuePanel: createIssuePanelHandlers({
      storage,
      jira,
      decisions,
      guardrails,
      roster,
      auth,
    }),
  };
}

describe('EntrypointRuntime', () => {
  it('resolves actor from explicit context or /myself fallback, and fails closed on requireMutatingAccountId', async () => {
    const { auth, jira } = createRuntimeHarness();
    jira.currentUser = {
      accountId: 'myself-user',
      displayName: 'Myself',
      avatarUrl: null,
      active: true,
    };

    await expect(
      resolveActorAccountId(auth, { accountId: 'explicit-user' }, jira),
    ).resolves.toBe('explicit-user');

    await expect(resolveActorAccountId(auth, {}, jira)).resolves.toBe('myself-user');

    await expect(resolveActorAccountId(auth, {})).rejects.toThrow(AuthorizationError);
    expect(() => requireMutatingAccountId(auth, {})).toThrow(AuthorizationError);
    expect(requireMutatingAccountId(auth, { accountId: '  user-2  ' })).toBe('user-2');
  });

  it('authorizes read and mutate uniformly via AuthPolicy', async () => {
    const { auth, jira } = createRuntimeHarness({ admin: false });

    await expect(
      authorizeRead(auth, { projectKey: 'DEMO' }, { accountId: 'u-1' }),
    ).resolves.toEqual({ projectKey: 'DEMO', accountId: 'u-1' });

    await expect(
      authorizeMutate(auth, { projectKey: 'DEMO' }, { accountId: 'u-1' }, 'mutateDecisions'),
    ).resolves.toEqual({ projectKey: 'DEMO', accountId: 'u-1' });

    await expect(
      authorizeMutate(auth, { projectKey: 'DEMO' }, { accountId: 'u-1' }, 'deleteDecisions'),
    ).rejects.toThrow(AuthorizationError);

    // /myself fallback works when jiraFallback is passed
    await expect(
      authorizeMutate(auth, { projectKey: 'DEMO' }, {}, 'mutateDecisions', jira),
    ).resolves.toEqual({ projectKey: 'DEMO', accountId: 'test-admin' });
  });

  it('enforces identical contributor fallback for unlisted/empty roster across actions, Project Page, and Issue Panel', async () => {
    const { decisions, actions, projectPage, issuePanel } = createRuntimeHarness({
      admin: false,
    });

    const guardrail = await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-1',
      actor: 'seed',
      kind: 'guardrail',
      summary: 'Use AuthPolicy',
      files: ['src/domain/authPolicy.ts'],
    });
    const doubt = await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-1',
      actor: 'seed',
      kind: 'doubt',
      summary: 'Need parity test?',
    });

    const ctx = { accountId: 'unlisted-user' };

    const [pageCaps, issueCtx] = await Promise.all([
      projectPage.getCurrentCapabilities({ projectKey: 'DEMO' }, ctx),
      issuePanel.loadIssueContext({ projectKey: 'DEMO', issueKey: 'DEMO-1' }, ctx),
    ]);

    expect(pageCaps).toEqual(issueCtx.capabilities);
    expect(pageCaps.role).toBe('contributor');
    expect(pageCaps.canRead).toBe(true);
    expect(pageCaps.canMutateDecisions).toBe(true);
    expect(pageCaps.canCreateTicket).toBe(true);
    expect(pageCaps.canWaiveGuardrails).toBe(false);
    expect(pageCaps.canDeleteDecisions).toBe(false);
    expect(pageCaps.canResolveDoubts).toBe(false);
    expect(pageCaps.canManageRoster).toBe(false);

    // Unlisted contributor can mutate decisions across all 3 entrypoints
    await expect(
      actions.knoxRecordDecision(
        { projectKey: 'DEMO', kind: 'decide', summary: 'Action decision' },
        ctx,
      ),
    ).resolves.toMatchObject({ body: expect.stringContaining('Knox decision recorded') });

    await expect(
      projectPage.recordDecision(
        {
          projectKey: 'DEMO',
          kind: 'decide',
          supersedesId: guardrail.id,
          summary: 'Page supersede',
        },
        ctx,
      ),
    ).resolves.toMatchObject({ summary: 'Page supersede' });

    await expect(
      issuePanel.supersedeDecision(
        {
          projectKey: 'DEMO',
          supersedesId: guardrail.id,
          summary: 'Panel supersede',
        },
        ctx,
      ),
    ).resolves.toMatchObject({ summary: 'Panel supersede' });

    // Unlisted contributor cannot waive guardrails or resolve doubts in any entrypoint
    await expect(
      actions.knoxWaiveGuardrail(
        { projectKey: 'DEMO', decisionId: guardrail.id, waiveReason: 'No' },
        ctx,
      ),
    ).rejects.toThrow(AuthorizationError);

    await expect(
      projectPage.waiveGuardrail(
        { projectKey: 'DEMO', decisionId: guardrail.id, waiveReason: 'No' },
        ctx,
      ),
    ).rejects.toThrow(AuthorizationError);

    await expect(
      issuePanel.waiveGuardrail(
        { projectKey: 'DEMO', decisionId: guardrail.id, waiveReason: 'No' },
        ctx,
      ),
    ).rejects.toThrow(AuthorizationError);

    await expect(
      issuePanel.resolveDoubt(
        { projectKey: 'DEMO', decisionId: doubt.id, resolutionNote: 'No' },
        ctx,
      ),
    ).rejects.toThrow(AuthorizationError);
  });
});
