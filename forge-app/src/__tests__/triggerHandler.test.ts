import { describe, expect, it, vi } from 'vitest';
import { DecisionEngine } from '../domain/decisionEngine.js';
import { createLifecycleHandler } from '../resolvers/triggerHandler.js';
import { FakeJiraAdapter, InMemoryStorageAdapter } from './fakes.js';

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
});