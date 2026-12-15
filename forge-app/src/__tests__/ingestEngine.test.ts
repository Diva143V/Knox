import { describe, expect, it } from 'vitest';
import { FakeConfluenceAdapter, FakeJiraAdapter, InMemoryStorageAdapter } from './fakes';
import { tryParseConfluencePageId } from '../domain/confluenceUrl';
import { DecisionEngine } from '../domain/decisionEngine';
import { IngestEngine } from '../domain/ingestEngine';
import { extractGitHubVcsLinks } from '../domain/transcriptParser';
import { exportProjectBundle, importProjectBundle } from '../domain/transfer';

describe('IngestEngine & Bundle Transfer (T-A9)', () => {
  it('detects and parses Antigravity, Claude, Cursor, ChatGPT, Git, and generic formats', async () => {
    const storage = new InMemoryStorageAdapter();
    const decisions = new DecisionEngine(storage);
    const ingest = new IngestEngine(storage, decisions);

    const antigravity = `{"step_index":1,"type":"AGENT_THOUGHT","text":"Decided to keep SQL in src/adapters/forgeSqlStorage.ts instead of inline queries."}`;
    const claude = `{"chat_messages":[{"sender":"human","text":"Should we add rate-limit backoff in src/adapters/forgeJiraAdapter.ts?"}]}`;
    const cursor = `{"composerData":{"id":"1"},"messages":[{"role":"assistant","text":"Never use api.asApp() for user ticket creation in src/adapters/forgeJiraAdapter.ts."}]}`;
    const chatgpt = `[{"mapping":{"n1":{"message":{"author":{"role":"assistant"},"content":{"parts":["Decided to adopt Vitest for pure domain testing."]}}}}}]`;
    const git = `commit 1234567890abcdef\nAuthor: Alice\nDate: Mon Dec 14 2026\n\n    Decided to extract src/domain/text.ts helper`;

    expect(ingest.detectFormat(antigravity)).toBe('antigravity');
    expect(ingest.detectFormat(claude)).toBe('claude');
    expect(ingest.detectFormat(cursor)).toBe('cursor');
    expect(ingest.detectFormat(chatgpt)).toBe('chatgpt');
    expect(ingest.detectFormat(git)).toBe('git');

    const preview = await ingest.previewIngest('KNOX', antigravity);
    expect(preview.totalParsed).toBe(1);
    expect(preview.countsByKind.decide).toBe(1);
    expect(preview.filesTouched).toContain('src/adapters/forgeSqlStorage.ts');

    const committed = await ingest.commitIngest('KNOX', antigravity);
    expect(committed.storedCount).toBe(1);
  });

  it('exports and imports a JSON project bundle cleanly', async () => {
    const srcStorage = new InMemoryStorageAdapter();
    const srcDecisions = new DecisionEngine(srcStorage);
    const d1 = await srcDecisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'decide',
      summary: 'Bundle decision 1',
      files: ['src/a.ts'],
    });
    await srcDecisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'alice',
      kind: 'note',
      summary: 'Bundle note 2',
      relatedToId: d1.id,
      relationType: 'relates_to',
    });

    const bundle = await exportProjectBundle('KNOX', srcStorage);
    expect(bundle.decisions).toHaveLength(2);
    expect(bundle.relations).toHaveLength(1);

    const dstStorage = new InMemoryStorageAdapter();
    const dstDecisions = new DecisionEngine(dstStorage);
    const report = await importProjectBundle('TARGET', bundle, dstStorage, dstDecisions);
    expect(report.importedDecisions).toBe(2);
    expect(report.importedRelations).toBe(1);
  });

  it('classifies R02/R03/R08/R09, groups consecutive entries, and preserves state on bundle import', async () => {
    const srcStorage = new InMemoryStorageAdapter();
    const ingest = new IngestEngine(srcStorage, new DecisionEngine(srcStorage));

    const parsed = ingest.parseTranscript(
      [
        'Temporary workaround for Forge SQL LIMIT binding in src/adapters/forgeSqlStorage.ts',
        'We must upgrade @forge/api package version for OAuth support in package.json',
        'Optimize cache latency for query ranking in src/domain/decisionEngine.ts',
        'Refactor helper in src/domain/decisionEngine.ts',
        'Split query helper in src/domain/decisionEngine.ts',
      ].join('\n\n'),
      'generic',
      'alice',
    );
    const ruleIds = parsed.entries.map((e) => e.ruleId);
    expect(ruleIds).toContain('R08');
    expect(ruleIds).toContain('R03');
    expect(ruleIds).toContain('R09');
    expect(ruleIds).toContain('R02');
    // The two consecutive R02 notes on src/domain/decisionEngine.ts by alice should be grouped into 1
    expect(parsed.entries.filter((e) => e.ruleId === 'R02')).toHaveLength(1);

    await srcStorage.saveDecision({
      id: 'waived-1',
      projectKey: 'KNOX',
      issueKey: 'KNOX-9',
      actor: 'alice',
      kind: 'guardrail',
      summary: 'No console.log',
      rationale: 'Keep logs structured',
      rejectedAlternatives: [],
      files: ['src/index.ts'],
      tags: [],
      isCurrent: false,
      isResolved: true,
      resolutionNote: 'Superseded',
      confluencePageId: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      waivedBy: 'bob',
      waiveReason: 'Approved hotfix',
      waivedIssueKey: 'KNOX-9',
    });

    const bundle = await exportProjectBundle('KNOX', srcStorage);
    const dstStorage = new InMemoryStorageAdapter();
    const dstDecisions = new DecisionEngine(dstStorage);
    await importProjectBundle('TARGET', bundle, dstStorage, dstDecisions);

    const importedRows = await dstStorage.listDecisions({ projectKey: 'TARGET' });
    const imported = importedRows.find((d) => d.summary === 'No console.log');
    expect(imported).toBeTruthy();
    expect(imported?.id).not.toBe('waived-1');
    expect(imported?.isCurrent).toBe(false);
    expect(imported?.waivedBy).toBe('bob');
    expect(imported?.waivedIssueKey).toBe('KNOX-9');
    expect(imported?.createdAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('indexes Jira issues, Confluence page URLs/spaces, and extracts GitHub PR/commit links', async () => {
    const storage = new InMemoryStorageAdapter();
    const decisions = new DecisionEngine(storage);
    const ingest = new IngestEngine(storage, decisions);
    const jira = new FakeJiraAdapter();
    const confluence = new FakeConfluenceAdapter();

    expect(tryParseConfluencePageId('https://knox-dev.atlassian.net/wiki/spaces/ENG/pages/987654/ADR')).toBe(
      '987654',
    );
    expect(extractGitHubVcsLinks('See https://github.com/acme/knox/pull/42')).toEqual({
      repositorySlug: 'acme/knox',
      prNumber: 42,
      commitSha: null,
    });

    jira.indexedIssues.push({
      key: 'KNOX-77',
      summary: 'Decided to adopt Forge SQL for storage',
      descriptionText: 'Rationale: zero external infra. PR https://github.com/acme/knox/pull/42',
      commentsText: '',
      reporterName: 'alice',
      updatedAt: '2026-12-14T10:00:00.000Z',
    });

    const jiraReport = await ingest.indexJiraIssues('KNOX', { issueKey: 'KNOX-77' }, jira, false);
    expect(jiraReport.scannedCount).toBe(1);
    expect(jiraReport.storedCount).toBe(1);
    const storedJira = await storage.getDecision('KNOX', jiraReport.createdIds[0]!);
    expect(storedJira?.repositorySlug).toBe('acme/knox');
    expect(storedJira?.prNumber).toBe(42);
    expect(storedJira?.tags).toContain('source:jira');
    expect(storedJira?.tags).toContain('source:github');

    confluence.pages.set('987654', {
      id: '987654',
      title: 'ADR-001: Zero-Egress Forge',
      spaceId: 'ENG',
      bodyText: 'Decision: Keep Forge zero-egress.\nRationale: Preserves Runs on Atlassian.',
    });
    const confReport = await ingest.indexConfluenceSource(
      'KNOX',
      { spaceKey: 'ENG' },
      confluence,
      false,
    );
    expect(confReport.scannedCount).toBe(1);
    expect(confReport.storedCount).toBe(1);
  });
});
