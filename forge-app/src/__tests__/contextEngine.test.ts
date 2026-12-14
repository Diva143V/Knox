import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from './fakes';
import { ContextEngine, packDecisions } from '../domain/contextEngine';
import { DecisionEngine } from '../domain/decisionEngine';

describe('ContextEngine (T-A8)', () => {
  it('resumes open sessions, creates new ones when absent, and hands off with digest', async () => {
    const storage = new InMemoryStorageAdapter();
    const decisions = new DecisionEngine(storage);
    const context = new ContextEngine(storage);

    await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'decide',
      summary: 'Use Forge SQL for graph storage',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });

    const first = await context.beginSession({
      projectKey: 'KNOX',
      actor: 'alice',
      task: 'Update forgeSqlStorage',
    });
    expect(first.resumed).toBe(false);
    expect(first.items).toHaveLength(1);

    const second = await context.beginSession({
      projectKey: 'KNOX',
      actor: 'alice',
    });
    expect(second.resumed).toBe(true);
    expect(second.session.id).toBe(first.session.id);

    const handoff = await context.handoffSession('KNOX', first.session.id);
    expect(handoff.session.isOpen).toBe(false);
    expect(handoff.digest).toContain('Use Forge SQL for graph storage');
  });

  it('packs decisions within budget while prioritizing constraints over notes', async () => {
    const storage = new InMemoryStorageAdapter();
    const decisions = new DecisionEngine(storage);

    const note = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'bob',
      kind: 'note',
      summary: 'Minor formatting tweak on a very long descriptive line that intentionally consumes more than fifty tokens in the context budget so the two-pass packer must drop this ordinary note while preserving the higher-priority open doubt.',
    });
    const doubt = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'doubt',
      summary: 'Confirm rate-limit backoff',
    });

    const packed = packDecisions([note, doubt], 50);
    expect(packed.truncated).toBe(true);
    expect(packed.items.map((i) => i.id)).toContain(doubt.id);
  });

  it('expands 1-hop graph neighbors in askProjectMemory', async () => {
    const storage = new InMemoryStorageAdapter();
    const decisions = new DecisionEngine(storage);

    const root = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'decide',
      summary: 'Adopt Forge SQL for persistence',
    });
    const neighbor = await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'guardrail',
      summary: 'Always bind parameters in queries',
      relatedToId: root.id,
      relationType: 'depends_on',
    });

    const res = await decisions.askProjectMemory('KNOX', 'Forge SQL');
    expect(res.citations.map((c) => c.id)).toContain(root.id);
    expect(res.citations.map((c) => c.id)).toContain(neighbor.id);
  });
});
