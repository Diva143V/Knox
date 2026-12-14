import { describe, expect, it } from 'vitest';
import { DecisionEngine } from '../domain/decisionEngine';
import { exportProjectBundle, importProjectBundle } from '../domain/transfer';
import { InMemoryStorageAdapter } from './fakes';
import type { KnoxExportBundle } from '../domain/transfer';

function minimalBundle(
  overrides: Partial<KnoxExportBundle> = {},
): Partial<KnoxExportBundle> {
  return {
    version: '1.0',
    projectKey: 'SOURCE',
    exportedAt: new Date().toISOString(),
    decisions: [],
    relations: [],
    roster: [],
    ...overrides,
  };
}

describe('importProjectBundle hardening (T-02)', () => {
  it('mints new decision ids and leaves the source project row intact in shared storage', async () => {
    const storage = new InMemoryStorageAdapter();
    const foreignId = '11111111-1111-4111-8111-111111111111';
    await storage.saveDecision({
      id: foreignId,
      projectKey: 'KNOX',
      issueKey: null,
      actor: 'alice',
      kind: 'decide',
      summary: 'Original KNOX row',
      rationale: null,
      rejectedAlternatives: [],
      files: [],
      tags: [],
      isCurrent: true,
      isResolved: true,
      resolutionNote: null,
      confluencePageId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    });

    const bundle = minimalBundle({
      decisions: [
        {
          id: foreignId,
          projectKey: 'SOURCE',
          issueKey: null,
          actor: 'bob',
          kind: 'note',
          summary: 'Imported copy',
          rationale: null,
          rejectedAlternatives: [],
          files: [],
          tags: [],
          isCurrent: true,
          isResolved: true,
          resolutionNote: null,
          confluencePageId: null,
          createdAt: '2026-02-01T00:00:00.000Z',
        },
      ],
    });

    const report = await importProjectBundle(
      'TARGET',
      bundle,
      storage,
      new DecisionEngine(storage),
    );
    expect(report.importedDecisions).toBe(1);

    const knoxRow = await storage.getDecision('KNOX', foreignId);
    expect(knoxRow?.summary).toBe('Original KNOX row');

    const targetRows = await storage.listDecisions({ projectKey: 'TARGET' });
    expect(targetRows).toHaveLength(1);
    expect(targetRows[0]?.id).not.toBe(foreignId);
    expect(targetRows[0]?.summary).toBe('Imported copy');
  });

  it('skips roster when importRoster is false', async () => {
    const srcStorage = new InMemoryStorageAdapter();
    await srcStorage.upsertRosterMember({
      projectKey: 'SOURCE',
      accountId: 'acct-1',
      displayName: 'Alice',
      avatarUrl: null,
      role: 'contributor',
      ownedPaths: [],
      addedAt: '2026-01-01T00:00:00.000Z',
    });
    const bundle = await exportProjectBundle('SOURCE', srcStorage);
    expect(bundle.roster).toHaveLength(1);

    const dstStorage = new InMemoryStorageAdapter();
    const report = await importProjectBundle(
      'TARGET',
      bundle,
      dstStorage,
      new DecisionEngine(dstStorage),
      { importRoster: false },
    );
    expect(report.importedRoster).toBe(0);
    expect(await dstStorage.listRosterMembers('TARGET')).toHaveLength(0);

    const withRoster = await importProjectBundle(
      'TARGET2',
      bundle,
      dstStorage,
      new DecisionEngine(dstStorage),
      { importRoster: true },
    );
    expect(withRoster.importedRoster).toBe(1);
    expect(await dstStorage.listRosterMembers('TARGET2')).toHaveLength(1);
  });

  it('rejects bundles with invalid decision kinds', async () => {
    const storage = new InMemoryStorageAdapter();
    const bundle = minimalBundle({
      decisions: [
        {
          id: 'd1',
          projectKey: 'SOURCE',
          issueKey: null,
          actor: 'alice',
          kind: 'invalid' as 'decide',
          summary: 'Bad kind',
          rationale: null,
          rejectedAlternatives: [],
          files: [],
          tags: [],
          isCurrent: true,
          isResolved: true,
          resolutionNote: null,
          confluencePageId: null,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    await expect(
      importProjectBundle('TARGET', bundle, storage, new DecisionEngine(storage)),
    ).rejects.toThrow(/Invalid decision kind/);
  });
});