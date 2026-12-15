import { describe, expect, it } from 'vitest';
import {
  classifyByRules,
  detectFormat,
  extractFilePaths,
  extractGitHubVcsLinks,
  groupRelatedEntries,
  parseChatGptJson,
  parseCursorJson,
  parseGenericText,
  parseGitLog,
  parseJsonLinesOrChat,
  parseTranscript,
} from '../domain/transcriptParser';

describe('transcriptParser (pure in-process)', () => {
  it('detects Antigravity, Claude, Cursor, ChatGPT, Git, and generic formats', () => {
    const antigravity = `{"step_index":1,"type":"AGENT_THOUGHT","text":"Decided to keep SQL in src/adapters/forgeSqlStorage.ts."}`;
    const claude = `{"chat_messages":[{"sender":"human","text":"Should we add rate-limit backoff?"}]}`;
    const cursor = `{"composerData":{"id":"1"},"messages":[{"role":"assistant","text":"Never use api.asApp() here."}]}`;
    const chatgpt = `[{"mapping":{"n1":{"message":{"author":{"role":"assistant"},"content":{"parts":["Decided to adopt Vitest."]}}}}}]`;
    const git = `commit 1234567890abcdef\nAuthor: Alice\nDate: Mon Dec 14 2026\n\n    Decided to extract helper`;

    expect(detectFormat('')).toBe('generic');
    expect(detectFormat('Just a plain architectural note.')).toBe('generic');
    expect(detectFormat(antigravity)).toBe('antigravity');
    expect(detectFormat(claude)).toBe('claude');
    expect(detectFormat(cursor)).toBe('cursor');
    expect(detectFormat(chatgpt)).toBe('chatgpt');
    expect(detectFormat(git)).toBe('git');
  });

  it('parses transcripts with toolHint auto or explicit override and actorOverride', () => {
    const gitLog = [
      'commit abcdef1234567',
      'Author: Bob <bob@example.com>',
      'Date: Tue Dec 15 2026',
      '',
      '    Decided to split src/domain/transcriptParser.ts instead of keeping it in ingestEngine',
    ].join('\n');

    const result = parseTranscript(gitLog, 'auto', 'override-alice');
    expect(result.format).toBe('git');
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      kind: 'decide',
      actor: 'override-alice',
      commitSha: 'abcdef1234567',
      ruleId: 'R05',
      files: ['src/domain/transcriptParser.ts'],
    });
  });

  it('classifies rules R01-R10, excludes short chatter (R07), and extracts rejected alternatives', () => {
    expect(classifyByRules('too short', 'alice')).toBeNull();

    const doubt = classifyByRules('Should we cache this query in src/domain/queryFilter.ts?', 'alice');
    expect(doubt?.kind).toBe('doubt');
    expect(doubt?.ruleId).toBe('R06');

    const guardrail = classifyByRules(
      'Never bypass AuthPolicy; rejected: inline role checks.',
      'alice',
    );
    expect(guardrail?.kind).toBe('guardrail');
    expect(guardrail?.ruleId).toBe('R05');
    expect(guardrail?.rejectedAlternatives).toEqual(['inline role checks']);

    const decide = classifyByRules(
      'We decided to use Vitest instead of Jest for pure domain tests.',
      'alice',
    );
    expect(decide?.kind).toBe('decide');
    expect(decide?.ruleId).toBe('R05');
    expect(decide?.rejectedAlternatives).toEqual(['Jest for pure domain tests']);

    const workaround = classifyByRules('Temporary workaround for SQL limit binding.', 'alice');
    expect(workaround?.kind).toBe('doubt');
    expect(workaround?.ruleId).toBe('R08');

    const dep = classifyByRules('Upgrade @forge/api package to latest minor.', 'alice');
    expect(dep?.kind).toBe('decide');
    expect(dep?.ruleId).toBe('R03');

    const perf = classifyByRules('Optimize cache latency for status report queries.', 'alice');
    expect(perf?.kind).toBe('decide');
    expect(perf?.ruleId).toBe('R09');

    const refactor = classifyByRules('Extract pure helper in src/domain/text.ts', 'alice');
    expect(refactor?.kind).toBe('note');
    expect(refactor?.ruleId).toBe('R02');

    const errorNote = classifyByRules('Unhandled exception in resolver handler.', 'alice');
    expect(errorNote?.kind).toBe('note');
    expect(errorNote?.ruleId).toBe('R10');

    const fileNote = classifyByRules('Updated documentation comments in src/domain/types.ts', 'alice');
    expect(fileNote?.kind).toBe('note');
    expect(fileNote?.ruleId).toBe('R01');

    const plainNote = classifyByRules('General project observation without file paths.', 'alice');
    expect(plainNote?.kind).toBe('note');
    expect(plainNote?.ruleId).toBe('R04');
  });

  it('groups consecutive entries from the same actor sharing kind and files', () => {
    const e1 = classifyByRules('Refactor helper in src/domain/a.ts', 'alice')!;
    const e2 = classifyByRules('Split module in src/domain/a.ts', 'alice')!;
    const e3 = classifyByRules('Split module in src/domain/a.ts', 'bob')!;

    const grouped = groupRelatedEntries([e1, e2, e3]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]?.rationale).toContain('Split module in src/domain/a.ts');
    expect(grouped[1]?.actor).toBe('bob');
  });

  it('extracts GitHub PR/commit links and file paths', () => {
    expect(
      extractGitHubVcsLinks('Merged https://github.com/acme/knox/pull/42 into main'),
    ).toEqual({
      repositorySlug: 'acme/knox',
      prNumber: 42,
      commitSha: null,
    });

    expect(
      extractGitHubVcsLinks('See https://github.com/acme/knox/commit/deadbeef1234'),
    ).toEqual({
      repositorySlug: 'acme/knox',
      prNumber: null,
      commitSha: 'deadbeef1234',
    });

    expect(
      extractFilePaths('Touched src/domain/a.ts, src/domain/b.ts, and src/domain/a.ts'),
    ).toEqual(['src/domain/a.ts', 'src/domain/b.ts']);
  });

  it('parses individual formats and falls back cleanly on malformed JSON', () => {
    expect(
      parseGitLog('commit 1234567\nAuthor: Alice <a@b.c>\nDate: Today\n\nFix bug'),
    ).toEqual([{ text: 'Fix bug', actor: 'Alice', commitSha: '1234567' }]);

    expect(
      parseJsonLinesOrChat('{"text":"First line","actor":"antigravity"}\nnot-json', 'antigravity'),
    ).toEqual([
      { text: 'First line', actor: 'antigravity' },
      { text: 'not-json', actor: 'antigravity' },
    ]);

    expect(parseCursorJson('{"conversation":[{"text":"Cursor message"}]}')).toEqual([
      { text: 'Cursor message', actor: 'cursor' },
    ]);
    expect(parseCursorJson('{bad json')).toEqual([{ text: '{bad json', actor: 'cursor' }]);

    expect(
      parseChatGptJson(
        JSON.stringify({
          mapping: {
            n1: { message: { author: { role: 'user' }, content: { parts: ['Hello', 'world'] } } },
          },
        }),
      ),
    ).toEqual([{ text: 'Hello world', actor: 'human' }]);
    expect(parseChatGptJson('{bad json')).toEqual([{ text: '{bad json', actor: 'chatgpt' }]);

    expect(parseGenericText('Para one\n\nPara two', 'reviewer')).toEqual([
      { text: 'Para one', actor: 'reviewer' },
      { text: 'Para two', actor: 'reviewer' },
    ]);
  });
});
