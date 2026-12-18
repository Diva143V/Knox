import { describe, expect, it } from 'vitest';
import { FakeConfluenceAdapter, InMemoryStorageAdapter } from './fakes';
import { DecisionEngine } from '../domain/decisionEngine';
import { KNOX_DEMO_SEED_COUNT } from '../domain/demoSeedData';
import { buildIssueAdfDescription } from '../domain/jiraAdf';

describe('Confluence ADR import, demo seeder & Jira ADF builder', () => {
  it('imports a Confluence ADR page and extracts rationale and rejected alternatives', async () => {
    const storage = new InMemoryStorageAdapter();
    const confluence = new FakeConfluenceAdapter();
    const decisions = new DecisionEngine(storage);

    confluence.pages.set('98765', {
      id: '98765',
      title: 'ADR-004: Adopt Forge SQL',
      spaceId: 'ENG',
      bodyText: [
        'Decision',
        'We chose Forge SQL to store relational decision graphs.',
        'Rejected Alternatives',
        '- Store entire graph in KVS blobs',
        '- Use Forge Remote external DB',
      ].join('\n'),
    });

    const imported = await decisions.importConfluenceAdr(
      'KNOX',
      '98765',
      'architect',
      confluence,
    );

    expect(imported.summary).toBe('ADR: ADR-004: Adopt Forge SQL');
    expect(imported.confluencePageId).toBe('98765');
    expect(imported.rationale).toBe(
      'We chose Forge SQL to store relational decision graphs.',
    );
    expect(imported.rejectedAlternatives).toEqual([
      'Store entire graph in KVS blobs',
      'Use Forge Remote external DB',
    ]);
    expect(imported.tags).toContain('adr');
  });

  it('seeds the Knox git-log demo project idempotently', async () => {
    const storage = new InMemoryStorageAdapter();
    const decisions = new DecisionEngine(storage);

    const first = await decisions.seedDemoProject('KNOX');
    expect(first).toEqual({
      seededCount: KNOX_DEMO_SEED_COUNT,
      alreadySeeded: false,
    });
    expect(first.seededCount).toBe(32);

    const second = await decisions.seedDemoProject('KNOX');
    expect(second).toEqual({ seededCount: 0, alreadySeeded: true });

    const all = await storage.listDecisions({ projectKey: 'KNOX' });
    expect(all.length).toBe(32);
    expect(all.some((d) => d.issueKey === 'KNOX-101')).toBe(true);
    expect(all.some((d) => d.issueKey === 'KNOX-112')).toBe(true);

    const relations = await storage.listRelations('KNOX');
    expect(relations.length).toBeGreaterThanOrEqual(40);
    expect(relations.some((r) => r.relationType === 'supersedes')).toBe(true);
  });

  it('clears only seeded demo entries while preserving user-created decisions', async () => {
    const storage = new InMemoryStorageAdapter();
    const decisions = new DecisionEngine(storage);

    const userDecision = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'real-user',
      kind: 'decide',
      summary: 'Keep user-authored decision intact',
    });

    const seeded = await decisions.seedDemoProject('KNOX');
    expect(seeded).toEqual({ seededCount: 32, alreadySeeded: false });

    const cleared = await decisions.clearDemoProject('KNOX');
    expect(cleared).toEqual({ deletedCount: 32 });

    const remaining = await storage.listDecisions({ projectKey: 'KNOX' });
    expect(remaining.map((d) => d.id)).toEqual([userDecision.id]);

    const reseeded = await decisions.seedDemoProject('KNOX');
    expect(reseeded).toEqual({ seededCount: 32, alreadySeeded: false });
  });

  it('builds a valid Atlassian Document Format payload for created Jira issues', () => {
    const adf = buildIssueAdfDescription({
      projectKey: 'KNOX',
      summary: 'Enforce storage seam',
      issueType: 'Task',
      rationale: 'Keep SQL isolated',
      rejectedAlternatives: ['Raw SQL in resolvers'],
      files: ['src/adapters/forgeSqlStorage.ts'],
      sourceDecisionId: 'dec-1',
    });

    expect(adf.version).toBe(1);
    expect(adf.type).toBe('doc');
    expect(Array.isArray(adf.content)).toBe(true);
    expect((adf.content as unknown[]).length).toBeGreaterThanOrEqual(6);
  });
});
