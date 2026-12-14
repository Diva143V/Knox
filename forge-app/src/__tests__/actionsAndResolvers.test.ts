import { describe, expect, it } from 'vitest';
import { createKnoxActionHandlers } from '../actions/index';
import { AuthPolicy, createProjectAccessFromMaps } from '../domain/authPolicy';
import { ContextEngine } from '../domain/contextEngine';
import { DecisionEngine } from '../domain/decisionEngine';
import { GuardrailMatcher } from '../domain/guardrailMatcher';
import { IngestEngine } from '../domain/ingestEngine';
import { RosterEngine } from '../domain/rosterEngine';
import { FakeConfluenceAdapter, FakeJiraAdapter, InMemoryStorageAdapter } from './fakes';

const TEST_CONTEXT = { accountId: 'test-admin' };

function withAuth<T extends Record<string, unknown>>(payload: T) {
  return { payload, context: TEST_CONTEXT };
}

function createTestHandlers() {
  const storage = new InMemoryStorageAdapter();
  const jira = new FakeJiraAdapter();
  const confluence = new FakeConfluenceAdapter();
  const decisions = new DecisionEngine(storage);
  const guardrails = new GuardrailMatcher(storage);
  const roster = new RosterEngine(storage, jira);
  const context = new ContextEngine(storage);
  const ingest = new IngestEngine(storage, decisions);
  const access = createProjectAccessFromMaps({
    administer: new Set(['test-admin', 'KNOX::test-admin']),
  });
  const auth = new AuthPolicy(storage, access);

  const handlers = createKnoxActionHandlers({
    storage,
    decisions,
    guardrails,
    roster,
    confluence,
    context,
    ingest,
    auth,
    jira,
  });

  return { storage, jira, confluence, decisions, context, ingest, handlers };
}

describe('Knox Forge action handlers', () => {
  it('knox-record-decision persists a decision and returns its id in markdown', async () => {
    const { handlers } = createTestHandlers();

    const response = await handlers.knoxRecordDecision(
      withAuth({
        projectKey: 'KNOX',
        actor: 'architect',
        kind: 'decide',
        summary: 'Store decisions in Forge SQL',
        rationale: 'Runs on Atlassian requirement',
        rejectedAlternatives: 'Raw DynamoDB,S3 blobs',
        files: 'src/adapters/forgeSqlStorage.ts',
      }),
    );

    expect(response.body).toContain('Knox decision recorded');
    expect(response.body).toMatch(/Decision ID:\*\* `[0-9a-f-]{36}`/);
    expect(response.body).toContain('Store decisions in Forge SQL');
  });

  it('knox-record-decision resolves identity via Jira myself when MCP omits context', async () => {
    const { handlers, jira } = createTestHandlers();
    jira.adminByProject.set('KNOX', true);
    jira.currentUser = {
      accountId: 'test-admin',
      displayName: 'MCP User',
      avatarUrl: null,
      active: true,
    };

    // Forge MCP often invokes with inputs only (no context.accountId).
    const response = await handlers.knoxRecordDecision({
      projectKey: 'KNOX',
      kind: 'decide',
      summary: 'TEST ROVO MCP CONNECT via myself fallback',
      actor: 'ignored-when-authorized',
    });

    expect(response.body).toContain('Knox decision recorded');
    expect(response.body).toContain('TEST ROVO MCP CONNECT via myself fallback');
  });

  it('knox-record-decision accepts Forge two-arg (payload, context) signature', async () => {
    const { handlers } = createTestHandlers();

    const response = await handlers.knoxRecordDecision(
      {
        projectKey: 'KNOX',
        kind: 'note',
        summary: 'Two-arg Forge context',
      },
      { accountId: 'test-admin' },
    );

    expect(response.body).toContain('Two-arg Forge context');
  });

  it('knox-check-guardrails surfaces blockers for overlapping guardrail files', async () => {
    const { handlers, decisions } = createTestHandlers();

    await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'team',
      kind: 'guardrail',
      summary: 'Keep storage behind Forge SQL adapter',
      files: ['src/adapters/forgeSqlStorage.ts'],
      rejectedAlternatives: ['Direct SQL in UI'],
    });

    const response = await handlers.knoxCheckGuardrails(
      withAuth({
        projectKey: 'KNOX',
        files: 'src/adapters/forgeSqlStorage.ts',
        intent: 'bypass adapter',
      }),
    );

    expect(response.body).toContain('Guardrail findings');
    expect(response.body).toContain('blocker');
    expect(response.body).toContain('Keep storage behind Forge SQL adapter');
  });

  it('knox-ask answers from grounded project memory with citations', async () => {
    const { handlers, decisions } = createTestHandlers();

    await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'team',
      kind: 'decide',
      summary: 'Use roster routing for Jira assignment',
      rationale: 'Guardrail owners own adapter paths',
      tags: ['roster'],
    });

    const response = await handlers.knoxAsk(
      withAuth({
        projectKey: 'KNOX',
        question: 'How should Jira assignment work for adapters?',
      }),
    );

    expect(response.body).toContain('Grounded answer');
    expect(response.body).toContain('roster routing');
    expect(response.body).toContain('Citations');
  });

  it('knox-trace walks ancestors and descendants from a root decision', async () => {
    const { handlers, decisions } = createTestHandlers();

    const root = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'team',
      kind: 'decide',
      summary: 'Root architectural choice',
    });
    const child = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'team',
      kind: 'note',
      summary: 'Implementation follow-up',
      relatedToId: root.id,
      relationType: 'implements',
    });

    const response = await handlers.knoxTrace(
      withAuth({
        projectKey: 'KNOX',
        decisionId: root.id,
        maxDepth: 2,
      }),
    );

    expect(response.body).toContain('Decision lineage');
    expect(response.body).toContain(root.summary);
    expect(response.body).toContain(child.summary);
    expect(response.body).toContain('implements');
  });

  it('knox-add-roster-user registers a roster member with owned paths', async () => {
    const { handlers, storage } = createTestHandlers();

    const response = await handlers.knoxAddRosterUser(
      withAuth({
        projectKey: 'KNOX',
        accountId: 'acc-storage',
        displayName: 'Priya Sharma',
        role: 'guardrail_owner',
        ownedPaths: 'src/adapters/*',
      }),
    );

    expect(response.body).toContain('Roster user added');
    expect(response.body).toContain('acc-storage');

    const members = await storage.listRosterMembers('KNOX');
    expect(members).toHaveLength(1);
    expect(members[0].ownedPaths).toContain('src/adapters/*');
  });

  it('knox-create-ticket creates Jira issue, links issue key, and records resolves relation for doubts', async () => {
    const { handlers, decisions, jira, storage } = createTestHandlers();

    await handlers.knoxAddRosterUser(
      withAuth({
        projectKey: 'KNOX',
        accountId: 'acc-doubt',
        displayName: 'Alex Rivera',
        role: 'doubt_resolver',
        ownedPaths: 'src/adapters/forgeJiraAdapter.ts',
      }),
    );

    const doubt = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'cursor',
      kind: 'doubt',
      summary: 'Confirm Jira backoff handling',
      files: ['src/adapters/forgeJiraAdapter.ts'],
    });

    const response = await handlers.knoxCreateTicket({
      payload: {
        projectKey: 'KNOX',
        decisionId: doubt.id,
        issueType: 'Task',
      },
      context: { accountId: 'acc-doubt' },
    });

    expect(response.body).toContain('KNOX-101');
    expect(jira.createdIssues).toHaveLength(1);
    expect(jira.createdIssues[0].result.assigneeAccountId).toBe('acc-doubt');

    const updatedSource = await storage.getDecision('KNOX', doubt.id);
    expect(updatedSource?.issueKey).toBe('KNOX-101');

    const relations = await storage.listRelations('KNOX');
    expect(relations.some((rel) => rel.relationType === 'resolves' && rel.targetId === doubt.id)).toBe(
      true,
    );
  });

  it('knox-import-confluence-adr rejects unrecognized Confluence references', async () => {
    const { handlers } = createTestHandlers();

    await expect(
      handlers.knoxImportConfluenceAdr(
        withAuth({
          projectKey: 'KNOX',
          pageId: 'https://example.com/not-confluence',
          actor: 'importer',
        }),
      ),
    ).rejects.toThrow(/Unrecognized Confluence/i);
  });

  it('knox-import-confluence-adr stores a Confluence page as a Knox decision', async () => {
    const { handlers, confluence } = createTestHandlers();

    confluence.pages.set('4242', {
      id: '4242',
      title: 'ADR-7 Use Forge SQL',
      spaceId: 'TEAM',
      bodyText: 'We will persist the decision graph in Forge SQL.',
    });

    const response = await handlers.knoxImportConfluenceAdr(
      withAuth({
        projectKey: 'KNOX',
        pageId: '4242',
        actor: 'importer',
      }),
    );

    expect(response.body).toContain('Confluence ADR imported');
    expect(response.body).toContain('4242');
    expect(response.body).toContain('ADR-7 Use Forge SQL');
  });

  it('knox-import-confluence-adr accepts Confluence page URLs', async () => {
    const { handlers, confluence } = createTestHandlers();

    confluence.pages.set('7777', {
      id: '7777',
      title: 'ADR from URL',
      spaceId: 'TEAM',
      bodyText: 'Decision text',
    });

    const response = await handlers.knoxImportConfluenceAdr(
      withAuth({
        projectKey: 'KNOX',
        pageId: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/7777/ADR-from-URL',
        actor: 'importer',
      }),
    );

    expect(response.body).toContain('7777');
    expect(response.body).toContain('ADR from URL');
  });

  it('routes Rovo Agent and MCP through the same handler factory', async () => {
    const first = createTestHandlers();
    const second = createTestHandlers();

    const agentResult = await first.handlers.knoxRecordDecision(
      withAuth({
        projectKey: 'KNOX',
        actor: 'rovo-agent',
        kind: 'note',
        summary: 'Shared handler path',
      }),
    );

    const mcpResult = await second.handlers.knoxRecordDecision(
      withAuth({
        projectKey: 'KNOX',
        actor: 'rovo-mcp',
        kind: 'note',
        summary: 'Shared handler path',
      }),
    );

    expect(agentResult.body).toContain('Shared handler path');
    expect(mcpResult.body).toContain('Shared handler path');
  });

  it('knox-begin starts or resumes a session and returns a budgeted context digest', async () => {
    const { handlers, decisions } = createTestHandlers();

    await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'architect',
      kind: 'guardrail',
      summary: 'All storage must go through ForgeSqlStorageAdapter',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });

    const first = await handlers.knoxBegin(
      withAuth({
        projectKey: 'KNOX',
        actor: 'cursor-agent',
        task: 'storage refactor',
        budget: 800,
      }),
    );

    expect(first.body).toContain('Session started');
    expect(first.body).toMatch(/Session ID:\*\* `[0-9a-f-]{36}`/);
    expect(first.body).toContain('All storage must go through ForgeSqlStorageAdapter');

    const resumed = await handlers.knoxBegin(
      withAuth({
        projectKey: 'KNOX',
        actor: 'cursor-agent',
        task: 'storage refactor',
      }),
    );

    expect(resumed.body).toContain('Session resumed');
  });

  it('knox-context returns token-budgeted context for file/query views and audit status for audit view', async () => {
    const { handlers, decisions } = createTestHandlers();

    await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'architect',
      kind: 'decide',
      summary: 'Use InnoDB utf8mb4 for Forge SQL tables',
      files: ['src/adapters/forgeSqlStorage.ts'],
      symbols: ['ForgeSqlStorageAdapter'],
    });
    await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'reviewer',
      kind: 'doubt',
      summary: 'Should we batch SQL writes?',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });

    const fileView = await handlers.knoxContext(
      withAuth({
        projectKey: 'KNOX',
        view: 'file',
        filePath: 'src/adapters/forgeSqlStorage.ts',
        budget: 600,
      }),
    );

    expect(fileView.body).toContain('Knox context (file)');
    expect(fileView.body).toContain('Use InnoDB utf8mb4 for Forge SQL tables');

    const auditView = await handlers.knoxContext(
      withAuth({
        projectKey: 'KNOX',
        view: 'audit',
      }),
    );

    expect(auditView.body).toContain('Knox architectural audit');
    expect(auditView.body).toContain('Current decisions:** 2');
    expect(auditView.body).toContain('Open doubts:** 1');
  });

  it('knox-handoff closes an active session and returns a compact handoff digest', async () => {
    const { handlers, context, decisions } = createTestHandlers();

    const started = await context.beginSession({
      projectKey: 'KNOX',
      actor: 'claude-code',
      task: 'Implement handoff',
    });

    await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'claude-code',
      kind: 'doubt',
      summary: 'Verify session cleanup on timeout',
      sessionId: started.session.id,
    });

    const response = await handlers.knoxHandoff(
      withAuth({
        projectKey: 'KNOX',
        sessionId: started.session.id,
        budget: 600,
      }),
    );

    expect(response.body).toContain('Session handed off');
    expect(response.body).toContain(started.session.id);
    expect(response.body).toContain('Decisions captured:** 1');
    expect(response.body).toContain('Open doubts:** 1');
    expect(response.body).toContain('Verify session cleanup on timeout');
  });

  it('knox-update previews with dryRun and commits parsed transcript decisions when dryRun is false', async () => {
    const { handlers, storage } = createTestHandlers();

    const rawTranscript = [
      'We decided to use Forge SQL instead of external Postgres for storage.',
      'Guardrail: Never bypass StoragePort in src/resolvers/projectPageResolver.ts.',
    ].join('\n\n');

    const preview = await handlers.knoxUpdate(
      withAuth({
        projectKey: 'KNOX',
        raw: rawTranscript,
        toolHint: 'generic',
        actor: 'cursor',
        dryRun: true,
      }),
    );

    expect(preview.body).toContain('Ingest preview');
    expect(preview.body).toContain('Total parsed:** 2');
    expect(await storage.listDecisions({ projectKey: 'KNOX' })).toHaveLength(0);

    const committed = await handlers.knoxUpdate(
      withAuth({
        projectKey: 'KNOX',
        raw: rawTranscript,
        toolHint: 'generic',
        actor: 'cursor',
        dryRun: false,
      }),
    );

    expect(committed.body).toContain('Ingest committed');
    expect(committed.body).toContain('Stored decisions:** 2');
    expect(await storage.listDecisions({ projectKey: 'KNOX' })).toHaveLength(2);
  });

  it('knox-check-diff evaluates a unified git diff against guardrails with commitSha', async () => {
    const { handlers, decisions } = createTestHandlers();

    await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'architect',
      kind: 'guardrail',
      summary: 'Keep @forge/sql queries inside StoragePort adapter',
      files: ['src/resolvers/projectPageResolver.ts'],
      rejectedAlternatives: ['Inline sql.prepare calls in UI resolvers'],
    });

    const diff = [
      'diff --git a/src/resolvers/projectPageResolver.ts b/src/resolvers/projectPageResolver.ts',
      '+++ b/src/resolvers/projectPageResolver.ts',
      '@@ -1,2 +1,3 @@',
      '+const rows = await sql.prepare("SELECT * FROM knox_decisions").execute();',
    ].join('\n');

    const response = await handlers.knoxCheckDiff(
      withAuth({
        projectKey: 'KNOX',
        diff,
        commitSha: 'abc1234',
        issueKey: 'KNOX-77',
      }),
    );

    expect(response.body).toContain('Diff guardrail check');
    expect(response.body).toContain('abc1234');
    expect(response.body).toContain('src/resolvers/projectPageResolver.ts');
    expect(response.body).toContain('blocker');
  });

  it('knox-waive-guardrail records an owner waiver and downgrades subsequent diff blockers to warnings', async () => {
    const { handlers, decisions } = createTestHandlers();

    const guardrail = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'architect',
      kind: 'guardrail',
      summary: 'Do not mutate Forge SQL schema outside migrations',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });

    const waiveResponse = await handlers.knoxWaiveGuardrail(
      withAuth({
        projectKey: 'KNOX',
        decisionId: guardrail.id,
        reason: 'Approved hotfix migration for KNOX-88',
        issueKey: 'KNOX-88',
      }),
    );

    expect(waiveResponse.body).toContain('Guardrail waived');
    expect(waiveResponse.body).toContain(guardrail.id);
    expect(waiveResponse.body).toContain('test-admin');
    expect(waiveResponse.body).toContain('KNOX-88');

    const diffCheck = await handlers.knoxCheckDiff(
      withAuth({
        projectKey: 'KNOX',
        diff: 'diff --git a/src/adapters/forgeSqlStorage.ts b/src/adapters/forgeSqlStorage.ts\n+ALTER TABLE',
        issueKey: 'KNOX-88',
      }),
    );

    expect(diffCheck.body).toContain('Status:** passed');
    expect(diffCheck.body).toContain('[warning]');
    expect(diffCheck.body).toContain('Waived by test-admin');
  });

  it('knox-waive-guardrail falls back to Jira myself when context accountId is blank', async () => {
    const { handlers, decisions, jira } = createTestHandlers();
    jira.adminByProject.set('KNOX', true);

    const guardrail = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'architect',
      kind: 'guardrail',
      summary: 'Require waivedBy',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });

    const response = await handlers.knoxWaiveGuardrail({
      payload: {
        projectKey: 'KNOX',
        decisionId: guardrail.id,
        reason: 'Testing blank accountId',
      },
      context: {
        accountId: '   ',
      },
    });

    expect(response.body).toContain('Guardrail waived');
    expect(response.body).toContain('test-admin');
  });
});