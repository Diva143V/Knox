import { describe, expect, it } from 'vitest';
import { createKnoxActionHandlers } from '../actions/index';
import {
  MAX_ARRAY_ITEMS,
  MAX_BULK_TEXT_LEN,
  MAX_ITEM_LEN,
  MAX_RATIONALE_LEN,
  MAX_SUMMARY_LEN,
  parseCsvOrJsonArray,
} from '../actions/schemas';
import { ContextEngine } from '../domain/contextEngine';
import { DecisionEngine } from '../domain/decisionEngine';
import { GuardrailMatcher } from '../domain/guardrailMatcher';
import { IngestEngine } from '../domain/ingestEngine';
import { RosterEngine } from '../domain/rosterEngine';
import { FakeConfluenceAdapter, FakeJiraAdapter, InMemoryStorageAdapter } from './fakes';

function createTestHandlers() {
  const storage = new InMemoryStorageAdapter();
  const jira = new FakeJiraAdapter();
  const confluence = new FakeConfluenceAdapter();
  const decisions = new DecisionEngine(storage);
  const guardrails = new GuardrailMatcher(storage);
  const roster = new RosterEngine(storage, jira);
  const context = new ContextEngine(storage);
  const ingest = new IngestEngine(storage, decisions);

  const handlers = createKnoxActionHandlers({
    storage,
    jira,
    decisions,
    guardrails,
    roster,
    confluence,
    context,
    ingest,
  });

  return { storage, jira, confluence, decisions, roster, context, ingest, handlers };
}

describe('Knox Forge action handlers', () => {
  it('knox-record-decision persists a decision and returns its id in markdown', async () => {
    const { handlers } = createTestHandlers();

    const response = await handlers.knoxRecordDecision({
      payload: {
        projectKey: 'KNOX',
        actor: 'architect',
        kind: 'decide',
        summary: 'Store decisions in Forge SQL',
        rationale: 'Runs on Atlassian requirement',
        rejectedAlternatives: 'Raw DynamoDB,S3 blobs',
        files: 'src/adapters/forgeSqlStorage.ts',
      },
    });

    expect(response.body).toContain('Knox decision recorded');
    expect(response.body).toMatch(/Decision ID:\*\* `[0-9a-f-]{36}`/);
    expect(response.body).toContain('Store decisions in Forge SQL');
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

    const response = await handlers.knoxCheckGuardrails({
      payload: {
        projectKey: 'KNOX',
        files: 'src/adapters/forgeSqlStorage.ts',
        intent: 'bypass adapter',
      },
    });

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

    const response = await handlers.knoxAsk({
      payload: {
        projectKey: 'KNOX',
        question: 'How should Jira assignment work for adapters?',
      },
    });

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

    const response = await handlers.knoxTrace({
      payload: {
        projectKey: 'KNOX',
        decisionId: root.id,
        maxDepth: 2,
      },
    });

    expect(response.body).toContain('Decision lineage');
    expect(response.body).toContain(root.summary);
    expect(response.body).toContain(child.summary);
    expect(response.body).toContain('implements');
  });

  it('knox-add-roster-user registers a roster member with owned paths', async () => {
    const { handlers, storage } = createTestHandlers();

    const response = await handlers.knoxAddRosterUser({
      payload: {
        projectKey: 'KNOX',
        accountId: 'acc-storage',
        displayName: 'Priya Sharma',
        role: 'guardrail_owner',
        ownedPaths: 'src/adapters/*',
      },
    });

    expect(response.body).toContain('Roster user added');
    expect(response.body).toContain('acc-storage');

    const members = await storage.listRosterMembers('KNOX');
    expect(members).toHaveLength(1);
    expect(members[0].ownedPaths).toContain('src/adapters/*');
  });

  it('knox-create-ticket creates Jira issue, links issue key, and records resolves relation for doubts', async () => {
    const { handlers, decisions, jira, storage } = createTestHandlers();

    await handlers.knoxAddRosterUser({
      payload: {
        projectKey: 'KNOX',
        accountId: 'acc-doubt',
        displayName: 'Alex Rivera',
        role: 'doubt_resolver',
        ownedPaths: 'src/adapters/forgeJiraAdapter.ts',
      },
    });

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

  it('knox-import-confluence-adr stores a Confluence page as a Knox decision', async () => {
    const { handlers, confluence } = createTestHandlers();

    confluence.pages.set('4242', {
      id: '4242',
      title: 'ADR-7 Use Forge SQL',
      spaceId: 'TEAM',
      bodyText: 'We will persist the decision graph in Forge SQL.',
    });

    const response = await handlers.knoxImportConfluenceAdr({
      payload: {
        projectKey: 'KNOX',
        pageId: '4242',
        actor: 'importer',
      },
    });

    expect(response.body).toContain('Confluence ADR imported');
    expect(response.body).toContain('4242');
    expect(response.body).toContain('ADR-7 Use Forge SQL');
  });

  it('routes Rovo Agent and MCP through the same handler factory', async () => {
    const first = createTestHandlers();
    const second = createTestHandlers();

    const agentResult = await first.handlers.knoxRecordDecision({
      payload: {
        projectKey: 'KNOX',
        actor: 'rovo-agent',
        kind: 'note',
        summary: 'Shared handler path',
      },
    });

    const mcpResult = await second.handlers.knoxRecordDecision({
      payload: {
        projectKey: 'KNOX',
        actor: 'rovo-mcp',
        kind: 'note',
        summary: 'Shared handler path',
      },
    });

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

    const first = await handlers.knoxBegin({
      payload: {
        projectKey: 'KNOX',
        actor: 'cursor-agent',
        task: 'storage refactor',
        budget: 800,
      },
    });

    expect(first.body).toContain('Session started');
    expect(first.body).toMatch(/Session ID:\*\* `[0-9a-f-]{36}`/);
    expect(first.body).toContain('All storage must go through ForgeSqlStorageAdapter');

    const resumed = await handlers.knoxBegin({
      payload: {
        projectKey: 'KNOX',
        actor: 'cursor-agent',
        task: 'storage refactor',
      },
    });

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

    const fileView = await handlers.knoxContext({
      payload: {
        projectKey: 'KNOX',
        view: 'file',
        filePath: 'src/adapters/forgeSqlStorage.ts',
        budget: 600,
      },
    });

    expect(fileView.body).toContain('Knox context (file)');
    expect(fileView.body).toContain('Use InnoDB utf8mb4 for Forge SQL tables');

    const auditView = await handlers.knoxContext({
      payload: {
        projectKey: 'KNOX',
        view: 'audit',
      },
    });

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

    const response = await handlers.knoxHandoff({
      payload: {
        projectKey: 'KNOX',
        sessionId: started.session.id,
        budget: 600,
      },
    });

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

    const preview = await handlers.knoxUpdate({
      payload: {
        projectKey: 'KNOX',
        raw: rawTranscript,
        toolHint: 'generic',
        actor: 'cursor',
        dryRun: true,
      },
    });

    expect(preview.body).toContain('Ingest preview');
    expect(preview.body).toContain('Total parsed:** 2');
    expect(await storage.listDecisions({ projectKey: 'KNOX' })).toHaveLength(0);

    const committed = await handlers.knoxUpdate({
      payload: {
        projectKey: 'KNOX',
        raw: rawTranscript,
        toolHint: 'generic',
        actor: 'cursor',
        dryRun: false,
      },
    });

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

    const response = await handlers.knoxCheckDiff({
      payload: {
        projectKey: 'KNOX',
        diff,
        commitSha: 'abc1234',
        issueKey: 'KNOX-77',
      },
    });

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

    const waiveResponse = await handlers.knoxWaiveGuardrail({
      payload: {
        projectKey: 'KNOX',
        decisionId: guardrail.id,
        waivedBy: 'priya-owner',
        reason: 'Approved hotfix migration for KNOX-88',
        issueKey: 'KNOX-88',
      },
    });

    expect(waiveResponse.body).toContain('Guardrail waived');
    expect(waiveResponse.body).toContain(guardrail.id);
    expect(waiveResponse.body).toContain('priya-owner');
    expect(waiveResponse.body).toContain('KNOX-88');

    const diffCheck = await handlers.knoxCheckDiff({
      payload: {
        projectKey: 'KNOX',
        diff: 'diff --git a/src/adapters/forgeSqlStorage.ts b/src/adapters/forgeSqlStorage.ts\n+ALTER TABLE',
        issueKey: 'KNOX-88',
      },
    });

    expect(diffCheck.body).toContain('Status:** passed');
    expect(diffCheck.body).toContain('[warning]');
    expect(diffCheck.body).toContain('Waived by priya-owner');
  });

  it('knox-waive-guardrail rejects whitespace-only accountId when waivedBy is omitted', async () => {
    const { handlers, decisions } = createTestHandlers();

    const guardrail = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'architect',
      kind: 'guardrail',
      summary: 'Require waivedBy',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });

    await expect(
      handlers.knoxWaiveGuardrail({
        payload: {
          projectKey: 'KNOX',
          decisionId: guardrail.id,
          reason: 'Testing blank accountId',
        },
        context: {
          accountId: '   ',
        },
      }),
    ).rejects.toThrow(/waivedBy/i);
  });

  it('enforces RBAC capabilities and derives attribution from context.accountId across action handlers', async () => {
    const { handlers, jira, roster, decisions, context, confluence } = createTestHandlers();
    jira.permissions = {
      administerProjects: false,
      createIssues: false,
      assignIssues: false,
    };

    await roster.addMember({
      projectKey: 'KNOX',
      accountId: 'acc-owner',
      displayName: 'Guardrail Owner',
      role: 'guardrail_owner',
      ownedPaths: ['src/*'],
    });
    await roster.addMember({
      projectKey: 'KNOX',
      accountId: 'acc-resolver',
      displayName: 'Doubt Resolver',
      role: 'doubt_resolver',
      ownedPaths: ['src/*'],
    });

    const guardrail = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'architect',
      kind: 'guardrail',
      summary: 'Protect storage adapter',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });
    const session = await context.beginSession({
      projectKey: 'KNOX',
      actor: 'acc-resolver',
      task: 'RBAC check',
    });
    confluence.pages.set('99', {
      id: '99',
      title: 'ADR-99',
      spaceId: '1',
      bodyText: 'Use RBAC.',
    });

    // Viewer and missing accountId fail closed on mutating actions
    await expect(
      handlers.knoxRecordDecision({
        payload: { projectKey: 'KNOX', kind: 'decide', summary: 'Denied' },
        context: { accountId: 'acc-viewer' },
      }),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.knoxRecordDecision({
        payload: { projectKey: 'KNOX', kind: 'decide', summary: 'Denied anon' },
      }),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.knoxImportConfluenceAdr({
        payload: { projectKey: 'KNOX', pageId: '99' },
        context: { accountId: 'acc-viewer' },
      }),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.knoxUpdate({
        payload: { projectKey: 'KNOX', raw: 'We decided to use X.' },
        context: { accountId: 'acc-viewer' },
      }),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.knoxHandoff({
        payload: { projectKey: 'KNOX', sessionId: session.session.id },
        context: { accountId: 'acc-viewer' },
      }),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.knoxCreateTicket({
        payload: { projectKey: 'KNOX', decisionId: guardrail.id },
        context: { accountId: 'acc-viewer' },
      }),
    ).rejects.toThrow(/Forbidden/);

    // Non-admin rostered member cannot manage roster
    await expect(
      handlers.knoxAddRosterUser({
        payload: {
          projectKey: 'KNOX',
          accountId: 'acc-new',
          displayName: 'New User',
          role: 'reviewer',
        },
        context: { accountId: 'acc-owner' },
      }),
    ).rejects.toThrow(/Forbidden/);

    // Doubt resolver cannot waive guardrails
    await expect(
      handlers.knoxWaiveGuardrail({
        payload: {
          projectKey: 'KNOX',
          decisionId: guardrail.id,
          reason: 'Should fail',
          waivedBy: 'spoofed-owner',
        },
        context: { accountId: 'acc-resolver' },
      }),
    ).rejects.toThrow(/Forbidden/);

    // Guardrail owner can waive, and context.accountId overrides spoofed payload.waivedBy
    const waived = await handlers.knoxWaiveGuardrail({
      payload: {
        projectKey: 'KNOX',
        decisionId: guardrail.id,
        reason: 'Approved migration',
        waivedBy: 'spoofed-user',
      },
      context: { accountId: 'acc-owner' },
    });
    expect(waived.body).toContain('Waived by:** acc-owner');
    expect(waived.body).not.toContain('spoofed-user');

    // knoxRecordDecision derives actor from context.accountId over payload.actor
    const recorded = await handlers.knoxRecordDecision({
      payload: {
        projectKey: 'KNOX',
        kind: 'decide',
        summary: 'Derived actor check',
        actor: 'spoofed-actor',
      },
      context: { accountId: 'acc-resolver' },
    });
    expect(recorded.body).toContain('Knox decision recorded');
    const allDecisions = await decisions.listDecisions({ projectKey: 'KNOX' });
    const match = allDecisions.find((d) => d.summary === 'Derived actor check');
    expect(match?.actor).toBe('acc-resolver');

    // Fallback to 'rovo' when neither accountId nor payload.actor is provided (admin)
    jira.permissions.administerProjects = true;
    const rovoRecorded = await handlers.knoxRecordDecision({
      payload: {
        projectKey: 'KNOX',
        kind: 'note',
        summary: 'Rovo fallback actor',
      },
    });
    expect(rovoRecorded.body).toContain('Knox decision recorded');
    const afterRovo = await decisions.listDecisions({ projectKey: 'KNOX' });
    expect(afterRovo.find((d) => d.summary === 'Rovo fallback actor')?.actor).toBe('rovo');
  });

  it('enforces explicit input bounds on summary, rationale, bulk raw/diff, and array inputs', async () => {
    const { handlers } = createTestHandlers();

    await expect(
      handlers.knoxRecordDecision({
        payload: {
          projectKey: 'KNOX',
          kind: 'decide',
          summary: 'x'.repeat(MAX_SUMMARY_LEN + 1),
        },
      }),
    ).rejects.toThrow(/500/);

    await expect(
      handlers.knoxRecordDecision({
        payload: {
          projectKey: 'KNOX',
          kind: 'decide',
          summary: 'Valid summary',
          rationale: 'r'.repeat(MAX_RATIONALE_LEN + 1),
        },
      }),
    ).rejects.toThrow(/10000/);

    // Bulk raw/diff allow > 500 chars but reject > 200,000 chars
    const largeRawRes = await handlers.knoxUpdate({
      payload: {
        projectKey: 'KNOX',
        raw: `We decided to use Forge SQL. ${'note '.repeat(300)}`,
        dryRun: true,
      },
    });
    expect(largeRawRes.body).toContain('Ingest preview');

    await expect(
      handlers.knoxUpdate({
        payload: {
          projectKey: 'KNOX',
          raw: 'a'.repeat(MAX_BULK_TEXT_LEN + 1),
        },
      }),
    ).rejects.toThrow(/200000/);

    await expect(
      handlers.knoxCheckDiff({
        payload: {
          projectKey: 'KNOX',
          diff: 'd'.repeat(MAX_BULK_TEXT_LEN + 1),
        },
      }),
    ).rejects.toThrow(/200000/);

    const manyItems = Array.from({ length: 120 }, (_, i) => `item-${i}-${'z'.repeat(600)}`);
    const capped = parseCsvOrJsonArray(manyItems);
    expect(capped).toHaveLength(MAX_ARRAY_ITEMS);
    expect(capped?.[0]).toHaveLength(MAX_ITEM_LEN);
  });

  it('knox-resolve-doubt, knox-update-decision, and knox-delete-decision enforce RBAC and mutate decisions', async () => {
    const { handlers, jira, roster, decisions } = createTestHandlers();
    jira.permissions = {
      administerProjects: false,
      createIssues: false,
      assignIssues: false,
    };

    await roster.addMember({
      projectKey: 'KNOX',
      accountId: 'acc-resolver',
      displayName: 'Doubt Resolver',
      role: 'doubt_resolver',
      ownedPaths: ['src/*'],
    });

    const doubt = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'architect',
      kind: 'doubt',
      summary: 'Should we cache SQL reads in memory?',
    });

    // Viewer cannot resolve, update, or delete
    await expect(
      handlers.knoxResolveDoubt({
        payload: { projectKey: 'KNOX', decisionId: doubt.id, resolutionNote: 'No' },
        context: { accountId: 'acc-viewer' },
      }),
    ).rejects.toThrow(/Forbidden/);

    await expect(
      handlers.knoxUpdateDecision({
        payload: { projectKey: 'KNOX', decisionId: doubt.id, summary: 'Updated' },
        context: { accountId: 'acc-viewer' },
      }),
    ).rejects.toThrow(/Forbidden/);

    // Resolver can resolve and update, but cannot delete (canDeleteDecision requires admin)
    const resolved = await handlers.knoxResolveDoubt({
      payload: {
        projectKey: 'KNOX',
        decisionId: doubt.id,
        resolutionNote: 'Use Forge SQL directly without in-memory cache.',
      },
      context: { accountId: 'acc-resolver' },
    });
    expect(resolved.body).toContain('Doubt resolved');
    expect(resolved.body).toContain('Use Forge SQL directly');

    const updated = await handlers.knoxUpdateDecision({
      payload: {
        projectKey: 'KNOX',
        decisionId: doubt.id,
        summary: 'Cache SQL reads? (Decided: No)',
        rationale: 'Stateless Forge invocations',
        files: 'src/adapters/forgeSqlStorage.ts',
        tags: 'sql,perf',
        symbols: 'ForgeSqlStorageAdapter',
        isCurrent: false,
      },
      context: { accountId: 'acc-resolver' },
    });
    expect(updated.body).toContain('Decision updated');
    expect(updated.body).toContain('Cache SQL reads? (Decided: No)');
    const storedAfterUpdate = await decisions.getDecision('KNOX', doubt.id);
    expect(storedAfterUpdate?.isResolved).toBe(true);
    expect(storedAfterUpdate?.isCurrent).toBe(false);
    expect(storedAfterUpdate?.symbols).toEqual(['ForgeSqlStorageAdapter']);

    await expect(
      handlers.knoxDeleteDecision({
        payload: { projectKey: 'KNOX', decisionId: doubt.id },
        context: { accountId: 'acc-resolver' },
      }),
    ).rejects.toThrow(/Forbidden/);

    // Admin can delete
    jira.permissions.administerProjects = true;
    const deleted = await handlers.knoxDeleteDecision({
      payload: { projectKey: 'KNOX', decisionId: doubt.id },
      context: { accountId: 'acc-admin' },
    });
    expect(deleted.body).toContain('Decision deleted');
    expect(await decisions.getDecision('KNOX', doubt.id)).toBeNull();
  });

  it('supports knoxIndexJira and knoxIndexConfluence actions with RBAC enforcement', async () => {
    const { handlers, jira, confluence } = createTestHandlers();
    jira.indexedIssues.push({
      key: 'KNOX-88',
      summary: 'Decided to index Jira issues into Knox',
      descriptionText: 'See https://github.com/acme/knox/pull/99',
      commentsText: '',
      reporterName: 'alice',
      updatedAt: '2026-12-14T10:00:00.000Z',
    });
    confluence.pages.set('445566', {
      id: '445566',
      title: 'ADR-002: Rovo Indexing',
      spaceId: 'ENG',
      bodyText: 'Decision: Use Rovo actions for indexing.',
    });

    const jiraOut = await handlers.knoxIndexJira({
      payload: { projectKey: 'KNOX', issueKey: 'KNOX-88' },
      context: { accountId: 'acc-admin' },
    });
    expect(jiraOut.body).toContain('Jira knowledge index');
    expect(jiraOut.body).toContain('KNOX-88');

    const confOut = await handlers.knoxIndexConfluence({
      payload: {
        projectKey: 'KNOX',
        pageIdOrUrl: 'https://knox-dev.atlassian.net/wiki/spaces/ENG/pages/445566/ADR-002',
      },
      context: { accountId: 'acc-admin' },
    });
    expect(confOut.body).toContain('Confluence knowledge index');
    expect(confOut.body).toContain('ADR-002');
  });
});