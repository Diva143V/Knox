import { describe, expect, it, vi } from 'vitest';
import { DecisionEngine } from '../domain/decisionEngine';
import { createIssueUpdatedHandler, createLifecycleHandler } from '../resolvers/triggerHandler';
import { FakeJiraAdapter, InMemoryStorageAdapter } from './fakes';

describe('triggerHandler lifecycle', () => {
  it('runs storage migrations on app install and upgrade events', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira = new FakeJiraAdapter();
    const ensureReady = vi.spyOn(storage, 'ensureReady');

    const onAppLifecycle = createLifecycleHandler({ storage, jira });
    await onAppLifecycle({ eventType: 'avi:forge:installed:app' });
    await onAppLifecycle({ eventType: 'avi:forge:upgraded:app' });

    expect(ensureReady).toHaveBeenCalledTimes(2);
  });

  it('syncs Knox issue-linked decisions to Jira after migrations', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira = new FakeJiraAdapter();
    const decisions = new DecisionEngine(storage);

    await decisions.recordDecision({
      projectKey: 'DEMO',
      issueKey: 'DEMO-55',
      actor: 'dev',
      kind: 'decide',
      summary: 'Use Forge SQL for persistence',
    });

    const onAppLifecycle = createLifecycleHandler({ storage, jira });
    await onAppLifecycle({ eventType: 'avi:forge:installed:app' });

    expect(jira.comments).toHaveLength(1);
    expect(jira.comments[0]?.issueKey).toBe('DEMO-55');
    expect(jira.comments[0]?.bodyText).toContain('knox:issue-link');
  });

  it('evaluates guardrails on avi:jira:updated:issue and ignores Knox feedback comments', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira = new FakeJiraAdapter();
    const decisions = new DecisionEngine(storage);

    await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'guardrail',
      summary: 'Never bypass Forge SQL parameterized queries',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });

    const onIssueUpdated = createIssueUpdatedHandler({ storage, jira });
    const res = await onIssueUpdated({
      issue: {
        key: 'KNOX-42',
        fields: {
          project: { key: 'KNOX' },
          summary: 'Update SQL adapter',
          description: 'See https://github.com/acme/knox/pull/7 and src/adapters/forgeSqlStorage.ts',
        },
      },
    });

    expect(res.passed).toBe(false);
    expect(res.alerted).toBe(true);
    expect(jira.comments).toHaveLength(1);
    expect(jira.comments[0]?.bodyText).toContain('knox:guardrail-alert');
    expect(jira.comments[0]?.bodyText).toContain('[blocker]');
    expect(jira.comments[0]?.bodyText).toContain('acme/knox #7');

    // Feedback loop guard: ignore Knox's own comment
    const loopRes = await onIssueUpdated({
      issue: {
        key: 'KNOX-42',
        fields: { project: { key: 'KNOX' }, summary: 'Update SQL adapter' },
      },
      comment: { body: jira.comments[0]?.bodyText },
    });
    expect(loopRes.alerted).toBe(false);
    expect(jira.comments).toHaveLength(1);
  });

  it('suppresses duplicate guardrail alert comments on subsequent issue edits', async () => {
    const storage = new InMemoryStorageAdapter();
    const jira = new FakeJiraAdapter();
    const decisions = new DecisionEngine(storage);

    await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'guardrail',
      summary: 'Never bypass Forge SQL parameterized queries',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });

    const onIssueUpdated = createIssueUpdatedHandler({ storage, jira });
    const first = await onIssueUpdated({
      issue: {
        key: 'KNOX-99',
        fields: {
          project: { key: 'KNOX' },
          summary: 'Touch SQL adapter',
          description: 'Editing src/adapters/forgeSqlStorage.ts',
        },
      },
    });
    expect(first.passed).toBe(false);
    expect(first.alerted).toBe(true);
    expect(jira.comments).toHaveLength(1);

    const second = await onIssueUpdated({
      issue: {
        key: 'KNOX-99',
        fields: {
          project: { key: 'KNOX' },
          summary: 'Follow-up edit on SQL adapter',
          description: 'Still touching src/adapters/forgeSqlStorage.ts',
        },
      },
    });
    expect(second.passed).toBe(false);
    expect(second.alerted).toBe(false);
    expect(jira.comments).toHaveLength(1);
  });
});