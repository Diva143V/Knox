import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DecisionEngine } from '../domain/decisionEngine';
import { GuardrailMatcher } from '../domain/guardrailMatcher';
import {
  createGitWebhookHandler,
  parseGitHubWebhookPayload,
  verifyGitHubSignature,
} from '../resolvers/gitWebhook';
import { InMemoryStorageAdapter } from './fakes';

function sign(body: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

describe('gitWebhook', () => {
  it('verifies GitHub HMAC-SHA256 signatures with timingSafeEqual when secret is configured', () => {
    const rawBody = JSON.stringify({ repository: { full_name: 'acme/knox' } });
    const secret = 'whsec_test_secret_123';
    const validSig = sign(rawBody, secret);

    expect(verifyGitHubSignature(rawBody, validSig, secret)).toBe(true);
    expect(verifyGitHubSignature(rawBody, 'sha256=deadbeef', secret)).toBe(false);
    expect(verifyGitHubSignature(rawBody, undefined, secret)).toBe(false);
    expect(verifyGitHubSignature(rawBody, 'invalid-format', secret)).toBe(false);

    // When secret is not configured, verification is skipped
    expect(verifyGitHubSignature(rawBody, undefined, undefined)).toBe(true);
    expect(verifyGitHubSignature(rawBody, undefined, '')).toBe(true);
  });

  it('parses GitHub push payloads with deduplicated files, head_commit, repositorySlug, and issueKey', () => {
    const parsed = parseGitHubWebhookPayload('push', {
      repository: { full_name: 'acme/knox' },
      pusher: { name: 'diwakar' },
      head_commit: {
        id: 'abc1234567890',
        message: 'KNOX-12: refactor Forge SQL adapter',
      },
      commits: [
        {
          id: 'abc111',
          message: 'wip',
          added: ['src/adapters/new.ts'],
          modified: ['src/adapters/forgeSqlStorage.ts'],
          removed: [],
        },
        {
          id: 'abc1234567890',
          message: 'KNOX-12: refactor Forge SQL adapter',
          added: [],
          modified: ['src/adapters/forgeSqlStorage.ts'],
          removed: ['src/legacy.ts'],
        },
      ],
    });

    expect(parsed.event).toBe('push');
    expect(parsed.repositorySlug).toBe('acme/knox');
    expect(parsed.commitSha).toBe('abc1234567890');
    expect(parsed.prNumber).toBeNull();
    expect(parsed.issueKey).toBe('KNOX-12');
    expect(parsed.actor).toBe('diwakar');
    expect(parsed.files).toEqual([
      'src/adapters/new.ts',
      'src/adapters/forgeSqlStorage.ts',
      'src/legacy.ts',
    ]);
  });

  it('parses GitHub pull_request payloads with prNumber, head.sha, title, base.repo.full_name, and changed_files', () => {
    const parsed = parseGitHubWebhookPayload('pull_request', {
      action: 'synchronize',
      pull_request: {
        number: 42,
        title: 'feat(KNOX-88): enforce api.asUser() in Jira adapter',
        head: { sha: 'prhead999' },
        base: { repo: { full_name: 'acme/knox' } },
        user: { login: 'octocat' },
        changed_files: ['src/adapters/forgeJiraAdapter.ts', 'src/domain/types.ts'],
      },
    });

    expect(parsed.event).toBe('pull_request');
    expect(parsed.repositorySlug).toBe('acme/knox');
    expect(parsed.commitSha).toBe('prhead999');
    expect(parsed.prNumber).toBe(42);
    expect(parsed.issueKey).toBe('KNOX-88');
    expect(parsed.title).toBe('feat(KNOX-88): enforce api.asUser() in Jira adapter');
    expect(parsed.actor).toBe('octocat');
    expect(parsed.files).toEqual([
      'src/adapters/forgeJiraAdapter.ts',
      'src/domain/types.ts',
    ]);
  });

  it('rejects requests with invalid HMAC signature when secret is configured', async () => {
    const storage = new InMemoryStorageAdapter();
    const webhook = createGitWebhookHandler({
      storage,
      guardrails: new GuardrailMatcher(storage),
      decisions: new DecisionEngine(storage),
      secret: 'top-secret',
    });

    const res = await webhook({
      method: 'POST',
      path: '/webhook',
      body: JSON.stringify({ repository: { full_name: 'acme/knox' } }),
      headers: {
        'x-github-event': ['push'],
        'x-hub-signature-256': ['sha256=bad'],
      },
      queryParameters: { projectKey: ['KNOX'] },
    });

    expect(res.statusCode).toBe(401);
    const body = JSON.parse(res.body ?? '{}') as { ok: boolean; error?: string };
    expect(body.ok).toBe(false);
    expect(body.error).toContain('signature');
  });

  it('evaluates guardrails on push/pull_request and records a doubt on violation or note on pass', async () => {
    const storage = new InMemoryStorageAdapter();
    const decisions = new DecisionEngine(storage);
    const guardrails = new GuardrailMatcher(storage);

    await decisions.recordDecision({
      projectKey: 'KNOX',
      actor: 'architect',
      kind: 'guardrail',
      summary: 'Only ForgeSqlStorageAdapter may run SQL queries',
      files: ['src/adapters/forgeSqlStorage.ts'],
    });

    const webhook = createGitWebhookHandler({
      storage,
      guardrails,
      decisions,
      secret: 'hook-secret',
    });

    // 1. Failing pull_request touching guarded file
    const prPayload = JSON.stringify({
      pull_request: {
        number: 77,
        title: 'KNOX-12 update storage',
        head: { sha: 'sha-pr-77' },
        base: { repo: { full_name: 'acme/knox' } },
        changed_files: ['src/adapters/forgeSqlStorage.ts'],
      },
    });
    const prRes = await webhook({
      method: 'POST',
      path: '/webhook',
      body: prPayload,
      headers: {
        'x-github-event': ['pull_request'],
        'x-hub-signature-256': [sign(prPayload, 'hook-secret')],
      },
      queryParameters: { projectKey: ['KNOX'] },
    });

    expect(prRes.statusCode).toBe(200);
    const prBody = JSON.parse(prRes.body ?? '{}') as {
      ok: boolean;
      event: string;
      repositorySlug: string;
      commitSha: string;
      prNumber: number | null;
      guardrailCheck: { passed: boolean; findings: unknown[] };
    };
    expect(prBody.ok).toBe(true);
    expect(prBody.event).toBe('pull_request');
    expect(prBody.repositorySlug).toBe('acme/knox');
    expect(prBody.commitSha).toBe('sha-pr-77');
    expect(prBody.prNumber).toBe(77);
    expect(prBody.guardrailCheck.passed).toBe(false);
    expect(prBody.guardrailCheck.findings).toHaveLength(1);

    const storedAfterPr = await decisions.listDecisions({ projectKey: 'KNOX' });
    const doubt = storedAfterPr.find((d) => d.kind === 'doubt');
    expect(doubt).toBeDefined();
    expect(doubt?.commitSha).toBe('sha-pr-77');
    expect(doubt?.repositorySlug).toBe('acme/knox');
    expect(doubt?.prNumber).toBe(77);
    expect(doubt?.issueKey).toBe('KNOX-12');

    // 2. Passing push touching unguarded file
    const pushPayload = JSON.stringify({
      repository: { full_name: 'acme/knox' },
      head_commit: { id: 'sha-push-1', message: 'KNOX-15 docs update' },
      commits: [{ added: ['README.md'], modified: [], removed: [] }],
    });
    const pushRes = await webhook({
      method: 'POST',
      path: '/webhook',
      body: pushPayload,
      headers: {
        'x-github-event': ['push'],
        'x-hub-signature-256': [sign(pushPayload, 'hook-secret')],
      },
      queryParameters: { projectKey: ['KNOX'] },
    });

    expect(pushRes.statusCode).toBe(200);
    const pushBody = JSON.parse(pushRes.body ?? '{}') as {
      ok: boolean;
      guardrailCheck: { passed: boolean };
    };
    expect(pushBody.ok).toBe(true);
    expect(pushBody.guardrailCheck.passed).toBe(true);

    const storedAfterPush = await decisions.listDecisions({ projectKey: 'KNOX' });
    const note = storedAfterPush.find((d) => d.kind === 'note');
    expect(note).toBeDefined();
    expect(note?.commitSha).toBe('sha-push-1');
    expect(note?.repositorySlug).toBe('acme/knox');
    expect(note?.issueKey).toBe('KNOX-15');
  });
});
