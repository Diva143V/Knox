/**
 * Builds an absolute Jira issue browse URL when `self` or `siteBaseUrl` is known.
 */
export function browseUrlForIssue(
  issueKey: string,
  options?: { self?: string; siteBaseUrl?: string },
): string {
  if (options?.self) {
    try {
      return `${new URL(options.self).origin}/browse/${issueKey}`;
    } catch {
      // fall through
    }
  }
  const base = options?.siteBaseUrl?.replace(/\/$/, '') ?? '';
  if (base) {
    return `${base}/browse/${issueKey}`;
  }
  return `/browse/${issueKey}`;
}