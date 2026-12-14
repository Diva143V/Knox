import { createHmac, timingSafeEqual } from 'node:crypto';
import type { WebTriggerRequest, WebTriggerResponse } from '@forge/api';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage';
import { DecisionEngine } from '../domain/decisionEngine';
import { GuardrailMatcher } from '../domain/guardrailMatcher';
import type { StoragePort } from '../domain/types';

/**
 * Verifies a GitHub `X-Hub-Signature-256` HMAC-SHA256 webhook signature.
 * When `secret` is unconfigured (empty or undefined), verification is skipped and returns `true`.
 */
export function verifyGitHubSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  secret: string | undefined,
): boolean {
  const trimmedSecret = secret?.trim();
  if (!trimmedSecret) {
    return true;
  }
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const expected = `sha256=${createHmac('sha256', trimmedSecret).update(rawBody, 'utf8').digest('hex')}`;
  const actualBuf = Buffer.from(signatureHeader, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

export interface ParsedGitHubWebhookPayload {
  event: string;
  repositorySlug: string | null;
  commitSha: string | null;
  prNumber: number | null;
  title: string;
  actor: string;
  issueKey: string | null;
  files: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function extractIssueKey(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(text);
  return match?.[1] ?? null;
}

/**
 * Parses GitHub `push` and `pull_request` webhook payloads into normalized Knox VCS context.
 */
export function parseGitHubWebhookPayload(
  eventHeader: string,
  body: unknown,
): ParsedGitHubWebhookPayload {
  const event = eventHeader.trim().toLowerCase() || 'unknown';
  const root = asRecord(body) ?? {};
  const repo = asRecord(root.repository);
  const sender = asRecord(root.sender);

  if (event === 'pull_request') {
    const pr = asRecord(root.pull_request) ?? {};
    const head = asRecord(pr.head);
    const base = asRecord(pr.base);
    const baseRepo = asRecord(base?.repo);
    const prUser = asRecord(pr.user);

    const title = asString(pr.title) ?? 'Pull request update';
    const repositorySlug =
      asString(baseRepo?.full_name) ?? asString(repo?.full_name) ?? null;
    const commitSha = asString(head?.sha) ?? null;
    const prNumber =
      typeof pr.number === 'number' && Number.isFinite(pr.number) ? pr.number : null;
    const files = [
      ...new Set([
        ...asStringArray(pr.changed_files),
        ...asStringArray(root.files),
      ]),
    ];
    const actor =
      asString(prUser?.login) ?? asString(sender?.login) ?? 'github-webhook';

    return {
      event,
      repositorySlug,
      commitSha,
      prNumber,
      title,
      actor,
      issueKey: extractIssueKey(title),
      files,
    };
  }

  if (event === 'push') {
    const headCommit = asRecord(root.head_commit);
    const pusher = asRecord(root.pusher);
    const commits = Array.isArray(root.commits)
      ? root.commits.map(asRecord).filter((c): c is Record<string, unknown> => c !== null)
      : [];

    const fileSet = new Set<string>();
    for (const commit of commits) {
      for (const f of asStringArray(commit.added)) fileSet.add(f);
      for (const f of asStringArray(commit.modified)) fileSet.add(f);
      for (const f of asStringArray(commit.removed)) fileSet.add(f);
    }
    if (fileSet.size === 0 && headCommit) {
      for (const f of asStringArray(headCommit.added)) fileSet.add(f);
      for (const f of asStringArray(headCommit.modified)) fileSet.add(f);
      for (const f of asStringArray(headCommit.removed)) fileSet.add(f);
    }

    const rawMessage =
      asString(headCommit?.message) ??
      asString(commits[0]?.message) ??
      'Git push event';
    const title = rawMessage.split('\n')[0]!.trim();
    const commitSha = asString(headCommit?.id) ?? asString(root.after) ?? null;
    const actor =
      asString(pusher?.name) ?? asString(sender?.login) ?? 'github-webhook';

    return {
      event,
      repositorySlug: asString(repo?.full_name) ?? null,
      commitSha,
      prNumber: null,
      title,
      actor,
      issueKey: extractIssueKey(rawMessage),
      files: [...fileSet],
    };
  }

  return {
    event,
    repositorySlug: asString(repo?.full_name) ?? null,
    commitSha: asString(root.after) ?? null,
    prNumber: null,
    title: `GitHub ${event} event`,
    actor: asString(sender?.login) ?? 'github-webhook',
    issueKey: null,
    files: asStringArray(root.files),
  };
}

export interface GitWebhookDeps {
  storage: StoragePort;
  guardrails: GuardrailMatcher;
  decisions: DecisionEngine;
  secret?: string;
  defaultProjectKey?: string;
}

function getHeader(
  headers: Record<string, string[] | string> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return Array.isArray(v) ? v[0] : v;
    }
  }
  return undefined;
}

function getQueryParam(
  params: Record<string, string[] | string> | undefined,
  name: string,
): string | undefined {
  if (!params) return undefined;
  const value = params[name];
  return Array.isArray(value) ? value[0] : value;
}

function jsonResponse(
  statusCode: number,
  payload: Record<string, unknown>,
): WebTriggerResponse {
  return {
    statusCode,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify(payload),
  };
}

/**
 * Creates the Forge `webtrigger` handler for inbound GitHub `push` and `pull_request` webhooks.
 */
export function createGitWebhookHandler(deps: GitWebhookDeps) {
  return async (req: Partial<WebTriggerRequest>): Promise<WebTriggerResponse> => {
    const rawBody =
      typeof req.body === 'string'
        ? req.body
        : req.body !== undefined
          ? JSON.stringify(req.body)
          : '{}';

    const signature = getHeader(req.headers, 'x-hub-signature-256');
    if (!verifyGitHubSignature(rawBody, signature, deps.secret)) {
      return jsonResponse(401, {
        ok: false,
        error: 'Invalid webhook signature',
      });
    }

    let parsedBody: unknown = {};
    try {
      parsedBody = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      return jsonResponse(400, {
        ok: false,
        error: 'Invalid JSON webhook body',
      });
    }

    const eventHeader = getHeader(req.headers, 'x-github-event') ?? 'push';
    const parsed = parseGitHubWebhookPayload(eventHeader, parsedBody);

    const projectKey =
      getQueryParam(req.queryParameters, 'projectKey')?.trim() ||
      getHeader(req.headers, 'x-knox-project-key')?.trim() ||
      (parsed.issueKey ? parsed.issueKey.split('-')[0] : undefined) ||
      deps.defaultProjectKey ||
      'KNOX';

    const guardrailCheck = await deps.guardrails.checkFiles(
      projectKey,
      parsed.files,
      parsed.title,
      parsed.issueKey ?? undefined,
    );

    const blockerCount = guardrailCheck.findings.filter(
      (f) => f.severity === 'blocker',
    ).length;

    await deps.decisions.recordDecision({
      projectKey,
      actor: parsed.actor,
      kind: guardrailCheck.passed ? 'note' : 'doubt',
      summary: guardrailCheck.passed
        ? `Git ${parsed.event}: ${parsed.title}`
        : `Guardrail violation on ${parsed.event}: ${parsed.title}`,
      rationale: guardrailCheck.passed
        ? `Evaluated ${parsed.files.length} file(s) with zero blocker findings.`
        : `${blockerCount} blocker guardrail finding(s) triggered on ${parsed.files.join(', ')}.`,
      files: parsed.files,
      tags: ['git-webhook', parsed.event],
      significance: guardrailCheck.passed ? 'minor' : 'major',
      commitSha: parsed.commitSha,
      repositorySlug: parsed.repositorySlug,
      prNumber: parsed.prNumber,
      issueKey: parsed.issueKey,
    });

    return jsonResponse(200, {
      ok: true,
      event: parsed.event,
      repositorySlug: parsed.repositorySlug,
      commitSha: parsed.commitSha,
      prNumber: parsed.prNumber,
      guardrailCheck,
    });
  };
}

function defaultDeps(): GitWebhookDeps {
  const storage = new ForgeSqlStorageAdapter();
  return {
    storage,
    guardrails: new GuardrailMatcher(storage),
    decisions: new DecisionEngine(storage),
    secret: process.env.KNOX_GITHUB_WEBHOOK_SECRET,
  };
}

export const handler = createGitWebhookHandler(defaultDeps());
