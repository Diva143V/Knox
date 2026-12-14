import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from './fakes';
import { DecisionEngine } from '../domain/decisionEngine';
import { findRejectedMatches, GuardrailMatcher } from '../domain/guardrailMatcher';

describe('GuardrailMatcher adversarial checks', () => {
  it('reports coverage none and unmatched files when no rule applies', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);
    const matcher = new GuardrailMatcher(storage);

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'guardrail',
      summary: 'Protect SQL adapter only',
      files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
    });

    const result = await matcher.checkFiles('KNOX', ['docs/unrelated/readme.md']);
    expect(result.passed).toBe(true);
    expect(result.findings).toHaveLength(0);
    expect(result.coverage).toBe('none');
    expect(result.unmatchedFiles).toEqual(['docs/unrelated/readme.md']);
  });

  it('does not block on a single short-token substring of a rejected alternative', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);
    const matcher = new GuardrailMatcher(storage);

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'decide',
      summary: 'Avoid hardcoded credentials',
      rejectedAlternatives: ['Hardcoded API token'],
      files: ['forge-app/src/config.ts'],
    });

    const weakIntent = await matcher.checkFiles(
      'KNOX',
      ['forge-app/src/config.ts'],
      'switching to api auth flow',
    );
    expect(weakIntent.passed).toBe(true);
    expect(weakIntent.findings).toHaveLength(0);
    expect(findRejectedMatches(['Hardcoded API token'], 'switching to api auth flow')).toEqual([]);
  });

  it('blocks guardrail file overlap but warns on rejected-only matches for non-guardrails', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);
    const matcher = new GuardrailMatcher(storage);

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'doubt',
      summary: 'Can we inline SQL in resolvers for a hotfix?',
      rejectedAlternatives: ['Inline sql.prepare calls in UI resolvers'],
      files: [],
    });

    const rejectedOnly = await matcher.checkFiles(
      'KNOX',
      ['forge-app/src/misc.ts'],
      'Inline sql.prepare calls in UI resolvers for speed',
    );
    expect(rejectedOnly.passed).toBe(true);
    expect(rejectedOnly.findings).toHaveLength(1);
    expect(rejectedOnly.findings[0].severity).toBe('warning');

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'bob',
      kind: 'guardrail',
      summary: 'SQL stays in storage adapter',
      files: ['forge-app/src/adapters/forgeSqlStorage.ts'],
    });

    const partial = await matcher.checkFiles('KNOX', [
      'forge-app/src/adapters/forgeSqlStorage.ts',
      'forge-app/src/other.ts',
    ]);
    expect(partial.coverage).toBe('partial');
    expect(partial.unmatchedFiles).toEqual(['forge-app/src/other.ts']);
    expect(partial.findings.some((f) => f.severity === 'blocker')).toBe(true);
  });
});