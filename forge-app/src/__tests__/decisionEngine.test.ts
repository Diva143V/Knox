import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from './fakes';
import { DecisionEngine } from '../domain/decisionEngine';
import { GuardrailMatcher } from '../domain/guardrailMatcher';

describe('DecisionEngine & GuardrailMatcher', () => {
  it('records a decision, supersedes an older one, and traces causal lineage', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);

    const v1 = await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'decide',
      summary: 'Use KVS for decisions',
      rationale: 'Quick prototype',
      files: ['src/storage/index.ts'],
      tags: ['storage'],
    });

    const v2 = await engine.recordDecision({
      projectKey: 'KNOX',
      issueKey: 'KNOX-12',
      actor: 'bob',
      kind: 'decide',
      summary: 'Use Forge SQL for decisions and relations',
      rationale: 'Supports relational queries and avoids 240 KiB KVS cap',
      rejectedAlternatives: ['Raw KVS blobs for all graph nodes'],
      files: ['src/adapters/forgeSqlStorage.ts'],
      tags: ['storage', 'sql'],
      supersedesId: v1.id,
    });

    const oldAfter = await storage.getDecision('KNOX', v1.id);
    expect(oldAfter?.isCurrent).toBe(false);
    expect(v2.isCurrent).toBe(true);

    const trace = await engine.traceLineage('KNOX', v2.id);
    expect(trace.root.id).toBe(v2.id);
    expect(trace.descendants.map((d) => d.id)).toContain(v1.id);
  });

  it('records an open doubt and resolves it with a resolution note', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);

    const doubt = await engine.recordDecision({
      projectKey: 'KNOX',
      issueKey: 'KNOX-5',
      actor: 'carol',
      kind: 'doubt',
      summary: 'Should Forge SQL delete relations manually?',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });
    expect(doubt.isResolved).toBe(false);

    const resolved = await engine.resolveDoubt(
      'KNOX',
      doubt.id,
      'Yes, Forge SQL omits ON DELETE CASCADE so storage deletes child edges.',
    );
    expect(resolved.isResolved).toBe(true);
    expect(resolved.resolutionNote).toContain('ON DELETE CASCADE');
  });

  it('flags rejected alternatives, touched files, and open doubts in GuardrailMatcher', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);
    const matcher = new GuardrailMatcher(storage);

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'guardrail',
      summary: 'Contain all SQL inside storage adapter',
      rejectedAlternatives: ['Raw SQL outside storage'],
      files: ['src/adapters/forgeSqlStorage.ts'],
      tags: ['sql', 'architecture'],
    });

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'bob',
      kind: 'doubt',
      summary: 'Verify rate-limit backoff on bulk Jira ticket creation',
      files: ['src/adapters/forgeJiraAdapter.ts'],
    });

    const check = await matcher.checkFiles(
      'KNOX',
      ['src/adapters/forgeSqlStorage.ts', 'src/adapters/forgeJiraAdapter.ts'],
      'Add raw sql outside storage for quick query',
    );

    expect(check.passed).toBe(false);
    expect(check.findings.length).toBe(2);
    expect(check.findings[0].severity).toBe('blocker');
    expect(check.findings[0].matchedRejectedAlternatives).toContain(
      'Raw SQL outside storage',
    );
  });

  it('respects path segment boundaries and allows warning-only checks to pass', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);
    const matcher = new GuardrailMatcher(storage);

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'guardrail',
      summary: 'Protect src/app directory',
      files: ['src/app'],
    });

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'bob',
      kind: 'doubt',
      summary: 'Confirm caching TTL',
      rejectedAlternatives: ['Infinite cache TTL'],
      files: ['src/cache/store.ts'],
    });

    const unrelated = await matcher.checkFiles('KNOX', ['src/apple.ts']);
    expect(unrelated.passed).toBe(true);
    expect(unrelated.findings).toHaveLength(0);
    expect(unrelated.coverage).toBe('none');
    expect(unrelated.unmatchedFiles).toEqual(['src/apple.ts']);

    const warningOnly = await matcher.checkFiles('KNOX', ['src/cache/store.ts']);
    expect(warningOnly.passed).toBe(true);
    expect(warningOnly.findings).toHaveLength(1);
    expect(warningOnly.findings[0].severity).toBe('warning');

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'guardrail',
      summary: 'TypeScript adapters glob guardrail',
      files: ['src/**/*.ts'],
    });
    const globMatch = await matcher.checkFiles('KNOX', ['src/adapters/forgeSqlStorage.ts']);
    expect(globMatch.passed).toBe(false);
    expect(globMatch.findings.some((f) => f.decision.summary.includes('glob guardrail'))).toBe(true);
  });

  it('supports filtering by isResolved true and false', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'decide',
      summary: 'Resolved decision',
    });
    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'bob',
      kind: 'doubt',
      summary: 'Open doubt',
    });

    const resolvedOnly = await engine.listDecisions({ projectKey: 'KNOX', isResolved: true });
    expect(resolvedOnly).toHaveLength(1);
    expect(resolvedOnly[0].summary).toBe('Resolved decision');

    const unresolvedOnly = await engine.listDecisions({ projectKey: 'KNOX', isResolved: false });
    expect(unresolvedOnly).toHaveLength(1);
    expect(unresolvedOnly[0].summary).toBe('Open doubt');
  });

  it('answers architectural questions with grounded citations', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'decide',
      summary: 'Use api.asUser() for Jira issue creation',
      rationale: 'Preserves invoking user permissions and creator attribution',
      files: ['src/adapters/forgeJiraAdapter.ts'],
      tags: ['jira', 'security'],
    });

    const result = await engine.askProjectMemory(
      'KNOX',
      'Why do we use asUser for Jira issue creation?',
    );

    expect(result.citations.length).toBe(1);
    expect(result.answer).toContain('api.asUser()');
  });

  it('cleans up child relations on deleteDecision and restricts resolveDoubt to doubts', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);

    const dec = await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'decide',
      summary: 'Non-doubt decision',
    });

    await expect(
      engine.resolveDoubt('KNOX', dec.id, 'Should fail'),
    ).rejects.toThrow();

    const child = await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'bob',
      kind: 'note',
      summary: 'Child note',
      relatedToId: dec.id,
      relationType: 'relates_to',
    });

    expect(await storage.listRelations('KNOX')).toHaveLength(1);
    await storage.deleteDecision('KNOX', child.id);
    expect(await storage.listRelations('KNOX')).toHaveLength(0);
  });

  it('supports guardrail waivers, framework packs, and git diff checks', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);
    const matcher = new GuardrailMatcher(storage);

    const pack = await matcher.applyFrameworkPack('KNOX', 'atlassian-forge', 'architect', engine);
    expect(pack.length).toBe(2);
    for (const rule of pack) {
      expect(rule.files.some((f) => f.includes('forge-app/'))).toBe(true);
    }

    const diff = [
      'diff --git a/forge-app/src/adapters/forgeJiraAdapter.ts b/forge-app/src/adapters/forgeJiraAdapter.ts',
      '+++ b/forge-app/src/adapters/forgeJiraAdapter.ts',
      '+  await api.asApp().requestJira(...);',
    ].join('\n');

    const blocked = await matcher.checkDiff('KNOX', diff, 'abc1234', 'KNOX-9');
    expect(blocked.passed).toBe(false);
    expect(blocked.parsedFiles).toContain('forge-app/src/adapters/forgeJiraAdapter.ts');
    expect(blocked.coverage).toBe('full');

    const guardrailId = blocked.findings[0].decision.id;
    await matcher.waiveGuardrail('KNOX', guardrailId, 'sec-lead', 'Approved migration', 'KNOX-9');

    const waived = await matcher.checkDiff('KNOX', diff, 'abc1234', 'KNOX-9');
    expect(waived.passed).toBe(true);
    expect(waived.findings[0].waived).toBe(true);
  });
});
