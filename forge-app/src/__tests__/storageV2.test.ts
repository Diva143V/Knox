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
});
