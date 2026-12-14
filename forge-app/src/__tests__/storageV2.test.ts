import { describe, expect, it } from 'vitest';
import { InMemoryStorageAdapter } from './fakes';
import { DecisionEngine } from '../domain/decisionEngine';

describe('Storage V2/V3 query, sessions, and status report (T-A6)', () => {
  it('filters decisions by text, file, actor, tags, symbols, significance, and paginates with cursor', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'decide',
      summary: 'Adopt Forge SQL storage',
      files: ['src/adapters/forgeSqlStorage.ts'],
      tags: ['sql', 'storage'],
      symbols: ['ForgeSqlStorageAdapter'],
      significance: 'major',
    });

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'bob',
      kind: 'note',
      summary: 'Rename button label',
      files: ['src/frontend/RosterTab.tsx'],
      tags: ['ui'],
      symbols: ['RosterTab'],
      significance: 'minor',
    });

    const page1 = await storage.queryActions({
      projectKey: 'KNOX',
      limit: 1,
    });
    expect(page1.totalCount).toBe(2);
    expect(page1.items).toHaveLength(1);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await storage.queryActions({
      projectKey: 'KNOX',
      limit: 1,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.hasMore).toBe(false);

    const bySymbol = await storage.queryActions({
      projectKey: 'KNOX',
      symbols: ['ForgeSqlStorageAdapter'],
      significance: 'major',
    });
    expect(bySymbol.items).toHaveLength(1);
    expect(bySymbol.items[0].actor).toBe('alice');
  });

  it('tracks sessions and computes StatusReport aggregates', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);

    await storage.startSession({
      id: 'sess-1',
      projectKey: 'KNOX',
      actor: 'alice',
      task: 'Implement T-A6',
      startedAt: '2026-12-14T01:00:00.000Z',
      endedAt: null,
      isOpen: true,
    });

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'guardrail',
      summary: 'No raw SQL outside storage',
      files: ['src/adapters/forgeSqlStorage.ts'],
      sessionId: 'sess-1',
    });
    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'bob',
      kind: 'doubt',
      summary: 'Verify cursor encoding',
      files: ['src/domain/queryFilter.ts'],
    });

    const report = await storage.getStatusReport('KNOX');
    expect(report.totalDecisions).toBe(2);
    expect(report.activeGuardrails).toBe(1);
    expect(report.openDoubts).toBe(1);
    expect(report.openSessions).toBe(1);
    expect(report.byActor).toEqual({ alice: 1, bob: 1 });
    expect(report.recentActivityByDay).toHaveLength(7);

    const closed = await storage.endSession('KNOX', 'sess-1', '2026-12-14T02:00:00.000Z');
    expect(closed?.isOpen).toBe(false);
  });

  it('bounds dedupe lookup by sinceIso window and logs query telemetry', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);

    await storage.saveDecision({
      id: 'old-1',
      projectKey: 'KNOX',
      issueKey: null,
      actor: 'alice',
      kind: 'decide',
      summary: 'Use Forge SQL',
      rationale: null,
      rejectedAlternatives: [],
      files: ['src/adapters/forgeSqlStorage.ts'],
      tags: [],
      isCurrent: true,
      isResolved: true,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: '2025-01-01T00:00:00.000Z',
      dedupeKey: 'knox|decide|use forge sql|src/adapters/forgesqlstorage.ts',
      seenCount: 1,
    });

    // Outside 24h window -> should NOT match old-1
    const missed = await storage.findDedupeCandidate(
      'KNOX',
      'knox|decide|use forge sql|src/adapters/forgesqlstorage.ts',
      '2026-12-13T00:00:00.000Z',
    );
    expect(missed).toBeNull();

    const askRes = await engine.askProjectMemory('KNOX', 'nonexistentxyz');
    expect(askRes.citations).toHaveLength(0);
    const logs = await storage.listQueryLogs('KNOX');
    expect(logs).toHaveLength(1);
    expect(logs[0].emptyReason).toBe('no_keyword_or_graph_match');
  });

  it('computes knowledgeGaps, guardrailHealth, and ownershipCoverage in StatusReport (T-A11)', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);

    await storage.upsertRosterMember({
      projectKey: 'KNOX',
      accountId: 'owner-1',
      displayName: 'Alice',
      avatarUrl: null,
      role: 'guardrail_owner',
      ownedPaths: ['src/auth/**', 'src/adapters/forgeSqlStorage.ts'],
      addedAt: '2026-12-14T00:00:00.000Z',
    });

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'guardrail',
      summary: 'Active guardrail',
      files: ['src/auth/jwt.ts'],
    });
    const waivedGuardrail = await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'guardrail',
      summary: 'Waived guardrail',
      files: ['src/billing/stripe.ts'],
    });
    await storage.updateDecision({
      projectKey: 'KNOX',
      id: waivedGuardrail.id,
      waivedBy: 'admin-1',
      waiveReason: 'Approved exception',
    });

    await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'bob',
      kind: 'decide',
      summary: 'Use Forge SQL',
      files: ['src/adapters/forgeSqlStorage.ts', 'src/unowned/helper.ts'],
    });

    // Zero-hit queries (grouped by normalized lowercase query) + 1 hit query (excluded)
    await storage.recordQueryLog({
      id: 'q1',
      projectKey: 'KNOX',
      query: '  Rate Limiting  ',
      resultCount: 0,
      emptyReason: 'no_keyword_or_graph_match',
      createdAt: '2026-12-14T01:00:00.000Z',
    });
    await storage.recordQueryLog({
      id: 'q2',
      projectKey: 'KNOX',
      query: 'rate limiting',
      resultCount: 0,
      emptyReason: 'no_keyword_or_graph_match',
      createdAt: '2026-12-14T02:00:00.000Z',
    });
    await storage.recordQueryLog({
      id: 'q3',
      projectKey: 'KNOX',
      query: 'SSO SAML',
      resultCount: 0,
      emptyReason: 'no_keyword_or_graph_match',
      createdAt: '2026-12-14T03:00:00.000Z',
    });
    await storage.recordQueryLog({
      id: 'q4',
      projectKey: 'KNOX',
      query: 'Forge SQL',
      resultCount: 2,
      emptyReason: null,
      createdAt: '2026-12-14T04:00:00.000Z',
    });

    const report = await storage.getStatusReport('KNOX');
    expect(report.guardrailHealth).toEqual({
      active: 1,
      waived: 1,
      total: 2,
    });
    expect(report.ownershipCoverage).toEqual({
      ownerCount: 1,
      unownedFiles: ['src/billing/stripe.ts', 'src/unowned/helper.ts'],
    });
    expect(report.knowledgeGaps).toEqual([
      {
        query: 'rate limiting',
        count: 2,
        lastAskedAt: '2026-12-14T02:00:00.000Z',
        emptyReason: 'no_keyword_or_graph_match',
      },
      {
        query: 'sso saml',
        count: 1,
        lastAskedAt: '2026-12-14T03:00:00.000Z',
        emptyReason: 'no_keyword_or_graph_match',
      },
    ]);
  });

  it('persists and updates repositorySlug and prNumber VCS fields (T-A11)', async () => {
    const storage = new InMemoryStorageAdapter();
    const engine = new DecisionEngine(storage);

    const recorded = await engine.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'decide',
      summary: 'Enforce PR checks',
      repositorySlug: 'acme/knox',
      prNumber: 42,
    });

    expect(recorded.repositorySlug).toBe('acme/knox');
    expect(recorded.prNumber).toBe(42);

    const updated = await storage.updateDecision({
      projectKey: 'KNOX',
      id: recorded.id,
      prNumber: 43,
    });
    expect(updated?.prNumber).toBe(43);
    expect(updated?.repositorySlug).toBe('acme/knox');
  });
});
