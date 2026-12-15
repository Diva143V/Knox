import { randomUUID } from 'node:crypto';
import { ForgeJiraAdapter } from '../adapters/forgeJiraAdapter';
import { ForgeSqlStorageAdapter } from '../adapters/forgeSqlStorage';
import { GuardrailMatcher } from '../domain/guardrailMatcher';
import { extractFilePaths } from '../domain/transcriptParser';
import { syncKnoxIssueLinksToJira } from '../domain/issueLinkSync';
import type { JiraPort, StoragePort } from '../domain/types';

export interface LifecycleHandlerDeps {
  storage: StoragePort;
  jira: JiraPort;
}

/** Runs Forge SQL migrations and best-effort Jira issue-link sync on install/upgrade. */
export function createLifecycleHandler(deps: LifecycleHandlerDeps) {
  return async function onAppLifecycle(_event: unknown): Promise<void> {
    await deps.storage.ensureReady();
    await syncKnoxIssueLinksToJira(deps.storage, deps.jira, (message, error) => {
      console.warn(message, error);
    });
  };
}

function flattenText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return '';
  if (Array.isArray(value)) return value.map(flattenText).join(' ');
  const obj = value as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof obj.text === 'string') parts.push(obj.text);
  if (Array.isArray(obj.content)) parts.push(flattenText(obj.content));
  return parts.join(' ');
}

function extractGitHubPrOrCommit(text: string): {
  repositorySlug?: string;
  prNumber?: number;
  commitSha?: string;
} {
  const prMatch = text.match(/https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)/i);
  const commitMatch = text.match(
    /https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/commit\/([0-9a-f]{7,40})/i,
  );
  return {
    repositorySlug: prMatch?.[1] ?? commitMatch?.[1],
    prNumber: prMatch?.[2] ? Number(prMatch[2]) : undefined,
    commitSha: commitMatch?.[2],
  };
}

/**
 * Handles `avi:jira:updated:issue` events by scanning updated issue text/comments
 * for file paths and GitHub PR/commit URLs, evaluating Knox guardrails, and
 * posting an alert comment if a blocker fires.
 */
export function createIssueUpdatedHandler(deps: LifecycleHandlerDeps) {
  const guardrails = new GuardrailMatcher(deps.storage);

  return async function onIssueUpdated(event: unknown): Promise<{
    checkedFiles: string[];
    passed: boolean;
    alerted: boolean;
  }> {
    const payload = (event ?? {}) as Record<string, unknown>;
    const issue = (payload.issue ?? {}) as Record<string, unknown>;
    const fields = (issue.fields ?? {}) as Record<string, unknown>;
    const project = (fields.project ?? {}) as Record<string, unknown>;
    const comment = (payload.comment ?? {}) as Record<string, unknown>;

    const issueKey = typeof issue.key === 'string' ? issue.key.trim() : '';
    const projectKey =
      typeof project.key === 'string'
        ? project.key.trim()
        : issueKey.includes('-')
          ? issueKey.split('-')[0] ?? ''
          : '';

    if (!issueKey || !projectKey) {
      return { checkedFiles: [], passed: true, alerted: false };
    }

    const rawText = [
      flattenText(fields.summary),
      flattenText(fields.description),
      flattenText(comment.body),
    ]
      .filter(Boolean)
      .join('\n');

    // Avoid feedback loop on Knox's own comments
    if (rawText.includes('[knox:') || rawText.includes('knox:guardrail-alert')) {
      return { checkedFiles: [], passed: true, alerted: false };
    }

    const checkedFiles = extractFilePaths(rawText);
    const vcs = extractGitHubPrOrCommit(rawText);

    if (checkedFiles.length === 0) {
      return { checkedFiles: [], passed: true, alerted: false };
    }

    await deps.storage.ensureReady();
    const check = await guardrails.checkFiles(projectKey, checkedFiles, undefined, issueKey);

    if (check.passed) {
      return { checkedFiles, passed: true, alerted: false };
    }

    const blockers = check.findings.filter((f) => f.severity === 'blocker');
    const vcsLine = vcs.repositorySlug
      ? `\nPR/Commit: ${vcs.repositorySlug}${vcs.prNumber ? ` #${vcs.prNumber}` : ''}${vcs.commitSha ? ` (${vcs.commitSha.slice(0, 8)})` : ''}`
      : '';
    const body = [
      `[knox:guardrail-alert:${randomUUID().slice(0, 8)}] Knox detected ${blockers.length} guardrail blocker(s) for ${issueKey}:`,
      ...blockers.map((b) => `- [${b.severity}] ${b.reason}`),
      vcsLine,
      `Open the Knox panel on ${issueKey} to waive or create a follow-up ticket.`,
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const alreadyAlerted = await deps.jira.issueCommentExists(
        issueKey,
        '[knox:guardrail-alert',
        { asApp: true },
      );
      if (alreadyAlerted) {
        return { checkedFiles, passed: false, alerted: false };
      }
      await deps.jira.addIssueComment(issueKey, body, { asApp: true });
      return { checkedFiles, passed: false, alerted: true };
    } catch (err) {
      console.warn(`Knox issue-updated guardrail alert failed for ${issueKey}:`, err);
      return { checkedFiles, passed: false, alerted: false };
    }
  };
}

const defaultDeps: LifecycleHandlerDeps = {
  storage: new ForgeSqlStorageAdapter(),
  jira: new ForgeJiraAdapter(),
};

export const onAppLifecycle = createLifecycleHandler(defaultDeps);
export const onIssueUpdated = createIssueUpdatedHandler(defaultDeps);