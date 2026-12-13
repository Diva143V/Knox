import { describe, expect, it } from 'vitest';
import { FakeConfluenceAdapter, InMemoryStorageAdapter } from './fakes.js';
import { DecisionEngine } from '../domain/decisionEngine.js';
import { importConfluenceAdr, seedDemoProject } from '../domain/demoSeeder.js';
import { buildIssueAdfDescription } from '../adapters/forgeJiraAdapter.js';

describe('Confluence ADR import, demo seeder & Jira ADF builder', () => {
  it('imports a Confluence ADR page into Knox decisions', async () => {
    const storage = new InMemoryStorageAdapter();
    const confluence = new FakeConfluenceAdapter();
    const decisions = new DecisionEngine(storage);

    confluence.pages.set('98765', {
      id: '98765',
      title: 'ADR-004: Adopt Forge SQL',
      spaceId: 'ENG',
      bodyText: 'We chose Forge SQL to store relational decision graphs.',
    });

    const imported = await importConfluenceAdr(
      'KNOX',
      '98765',
      'architect',
      confluence,
      decisions,
    );

    expect(imported.summary).toBe('ADR: ADR-004: Adopt Forge SQL');
    expect(imported.confluencePageId).toBe('98765');
    expect(imported.tags).toContain('adr');
  });

  it('seeds a 6-node demo project idempotently', async () => {
    const storage = new InMemoryStorageAdapter();
    const decisions = new DecisionEngine(storage);

    const first = await seedDemoProject('KNOX', storage, decisions);
    expect(first).toEqual({ seededCount: 6, alreadySeeded: false });

    const second = await seedDemoProject('KNOX', storage, decisions);
    expect(second).toEqual({ seededCount: 0, alreadySeeded: true });

    const all = await storage.listDecisions({ projectKey: 'KNOX' });
    expect(all.length).toBe(6);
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
