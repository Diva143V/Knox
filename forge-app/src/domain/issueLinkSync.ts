import type { JiraPort, KnoxDecision, StoragePort } from './types';

export const KNOX_JIRA_ISSUE_LINK_MARKER = 'knox:issue-link';

export function knoxIssueLinkCommentBody(decision: KnoxDecision): string {
  return `[${KNOX_JIRA_ISSUE_LINK_MARKER}:${decision.id}] Knox tracks this Jira issue for ${decision.kind}: ${decision.summary}`;
}

/**
 * Best-effort sync of Knox decisions that have issue keys onto their Jira issues.
 * Failures are logged and swallowed so app install/upgrade never fails.
 */
export async function syncKnoxIssueLinksToJira(
  storage: StoragePort,
  jira: JiraPort,
  log: (message: string, error?: unknown) => void = () => {},
): Promise<void> {
  const linked = await storage.listIssueLinkedDecisions();

  for (const decision of linked) {
    if (!decision.issueKey) continue;
    const marker = `${KNOX_JIRA_ISSUE_LINK_MARKER}:${decision.id}`;
    const body = knoxIssueLinkCommentBody(decision);

    try {
      const exists = await jira.issueCommentExists(decision.issueKey, marker, {
        asApp: true,
      });
      if (exists) continue;
      await jira.addIssueComment(decision.issueKey, body, { asApp: true });
    } catch (error) {
      log(
        `Knox issue-link sync failed for ${decision.issueKey} (decision ${decision.id})`,
        error,
      );
    }
  }
}