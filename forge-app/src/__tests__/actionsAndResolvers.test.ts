import { describe, expect, it } from 'vitest';
import { createKnoxActionHandlers } from '../actions/index.js';
import { DecisionEngine } from '../domain/decisionEngine.js';
import { GuardrailMatcher } from '../domain/guardrailMatcher.js';
import { RosterEngine } from '../domain/rosterEngine.js';
import { FakeConfluenceAdapter, FakeJiraAdapter, InMemoryStorageAdapter } from './fakes.js';

function createTestHandlers() {
  const storage = new InMemoryStorageAdapter();
  const jira = new FakeJiraAdapter();
  const confluence = new FakeConfluenceAdapter();
  const decisions = new DecisionEngine(storage);
  const guardrails = new GuardrailMatcher(storage);
  const roster = new RosterEngine(storage, jira);

  const handlers = createKnoxActionHandlers({
    decisions,
    guardrails,
    roster,
    confluence,
  });

  return { storage, jira, confluence, decisions, handlers };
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
});