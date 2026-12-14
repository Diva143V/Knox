import api, { route, type Route } from '@forge/api';
import { browseUrlForIssue } from '../domain/jiraBrowseUrl';
import type {
  CreatedJiraIssue,
  CreateJiraIssueInput,
  JiraPort,
  JiraProjectSummary,
  JiraUserSummary,
} from '../domain/types';

export { browseUrlForIssue } from '../domain/jiraBrowseUrl';

interface JiraAssignableUserApiItem {
  accountId: string;
  displayName: string;
  active?: boolean;
  avatarUrls?: Record<string, string>;
}

interface JiraProjectApiResponse {
  key: string;
  name: string;
  issueTypes?: Array<{ name: string; subtask?: boolean }>;
}

interface JiraCreateIssueApiResponse {
  id: string;
  key: string;
  self: string;
}

/**
 * Atlassian Forge implementation of JiraPort using api.asUser() so all
 * user lookups and ticket creations respect the invoking user's Jira permissions.
 */
export class ForgeJiraAdapter implements JiraPort {
  private siteBaseUrl: string;

  constructor(siteBaseUrl?: string) {
    const fromEnv =
      typeof process !== 'undefined' && process.env?.JIRA_SITE_URL
        ? process.env.JIRA_SITE_URL
        : '';
    this.siteBaseUrl = (siteBaseUrl ?? fromEnv).replace(/\/$/, '');
  }

  setSiteUrl(url: string): void {
    this.siteBaseUrl = url.replace(/\/$/, '');
  }

  private async requestJiraJson<T>(
    label: string,
    targetRoute: Route,
    init?: { method?: string; body?: unknown; asApp?: boolean },
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (init?.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const client = init?.asApp ? api.asApp() : api.asUser();
    const response = await client.requestJira(targetRoute, {
      method: init?.method ?? 'GET',
      headers,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => response.statusText);
      throw new Error(`${label} (${response.status}): ${detail}`);
    }

    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }

  async searchAssignableUsers(
    projectKey: string,
    query: string,
  ): Promise<JiraUserSummary[]> {
    const users = await this.requestJiraJson<JiraAssignableUserApiItem[]>(
      'Jira assignable user search failed',
      route`/rest/api/3/user/assignable/search?project=${projectKey}&query=${query}&maxResults=20`,
    );

    return users.map((u) => ({
      accountId: u.accountId,
      displayName: u.displayName,
      avatarUrl: u.avatarUrls?.['48x48'] ?? u.avatarUrls?.['24x24'] ?? null,
      active: u.active ?? true,
    }));
  }

  async getProjectDetails(projectKey: string): Promise<JiraProjectSummary> {
    const data = await this.requestJiraJson<JiraProjectApiResponse>(
      'Jira project lookup failed',
      route`/rest/api/3/project/${projectKey}`,
    );

    return {
      key: data.key,
      name: data.name,
      issueTypes: (data.issueTypes ?? [])
        .filter((t) => !t.subtask)
        .map((t) => t.name),
    };
  }

  async getMyself(): Promise<JiraUserSummary> {
    const data = await this.requestJiraJson<JiraAssignableUserApiItem>(
      'Jira myself lookup failed',
      route`/rest/api/3/myself`,
    );
    return {
      accountId: data.accountId,
      displayName: data.displayName,
      avatarUrl: data.avatarUrls?.['48x48'] ?? data.avatarUrls?.['24x24'] ?? null,
      active: data.active ?? true,
    };
  }

  async getProjectPermissions(
    projectKey: string,
  ): Promise<{ browse: boolean; administer: boolean }> {
    const data = await this.requestJiraJson<{
      permissions?: Record<string, { havePermission?: boolean }>;
    }>(
      'Jira project permissions lookup failed',
      route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=BROWSE_PROJECTS,ADMINISTER_PROJECTS`,
    );

    return {
      browse: data.permissions?.BROWSE_PROJECTS?.havePermission === true,
      administer: data.permissions?.ADMINISTER_PROJECTS?.havePermission === true,
    };
  }

  async countUserOpenIssues(projectKey: string, accountId: string): Promise<number> {
    try {
      const safeProject = projectKey.replace(/"/g, '');
      const safeAccount = accountId.replace(/"/g, '');
      const jql = `project = "${safeProject}" AND assignee = "${safeAccount}" AND resolution = Unresolved`;
      const result = await this.requestJiraJson<{ count?: number }>(
        'Jira workload count failed',
        route`/rest/api/3/search/approximate-count`,
        { method: 'POST', body: { jql } },
      );
      return typeof result.count === 'number' ? result.count : 0;
    } catch {
      return 0;
    }
  }

  async createAndAssignIssue(
    input: CreateJiraIssueInput,
  ): Promise<CreatedJiraIssue> {
    const fields: Record<string, unknown> = {
      project: { key: input.projectKey },
      summary: input.summary,
      issuetype: { name: input.issueType || 'Task' },
      description: buildIssueAdfDescription(input),
    };

    if (input.assigneeAccountId) {
      fields.assignee = { id: input.assigneeAccountId };
    }

    const created = await this.requestJiraJson<JiraCreateIssueApiResponse>(
      'Jira issue creation failed',
      route`/rest/api/3/issue`,
      { method: 'POST', body: { fields } },
    );

    return {
      id: created.id,
      key: created.key,
      url: browseUrlForIssue(created.key, {
        self: created.self,
        siteBaseUrl: this.siteBaseUrl,
      }),
      assigneeAccountId: input.assigneeAccountId ?? null,
    };
  }

  async addIssueComment(
    issueKey: string,
    bodyText: string,
    options?: { asApp?: boolean },
  ): Promise<void> {
    await this.requestJiraJson<unknown>(
      'Jira comment failed',
      route`/rest/api/3/issue/${issueKey}/comment`,
      {
        method: 'POST',
        asApp: options?.asApp,
        body: {
          body: {
            version: 1,
            type: 'doc',
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: bodyText }],
              },
            ],
          },
        },
      },
    );
  }

  async issueCommentExists(
    issueKey: string,
    needle: string,
    options?: { asApp?: boolean },
  ): Promise<boolean> {
    const payload = await this.requestJiraJson<{
      comments?: Array<{
        body?: { content?: Array<{ content?: Array<{ text?: string }> }> };
      }>;
    }>(
      'Jira comment lookup failed',
      route`/rest/api/3/issue/${issueKey}/comment`,
      { asApp: options?.asApp },
    );

    return (payload.comments ?? []).some((comment) =>
      commentTextIncludes(comment.body, needle),
    );
  }
}

function commentTextIncludes(
  body: { content?: Array<{ content?: Array<{ text?: string }> }> } | undefined,
  needle: string,
): boolean {
  if (!body?.content) return false;
  for (const block of body.content) {
    for (const inline of block.content ?? []) {
      if (inline.text?.includes(needle)) return true;
    }
  }
  return false;
}

export function buildIssueAdfDescription(input: CreateJiraIssueInput): Record<string, unknown> {
  const blocks: Array<Record<string, unknown>> = [];

  const addSection = (heading: string, text: string) => {
    blocks.push({
      type: 'heading',
      attrs: { level: 3 },
      content: [{ type: 'text', text: heading }],
    });
    blocks.push({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    });
  };

  if (input.rationale) {
    addSection('Decision Rationale', input.rationale);
  }
  if (input.rejectedAlternatives && input.rejectedAlternatives.length > 0) {
    addSection(
      'Rejected Alternatives (Do Not Repeat)',
      input.rejectedAlternatives.map((item) => `• ${item}`).join('\n'),
    );
  }
  if (input.files && input.files.length > 0) {
    addSection('Affected Files', input.files.join(', '));
  }
  if (input.sourceDecisionId || input.parentIssueKey) {
    const meta = [
      input.sourceDecisionId ? `Knox Decision ID: ${input.sourceDecisionId}` : null,
      input.parentIssueKey ? `Related Jira Issue: ${input.parentIssueKey}` : null,
    ]
      .filter(Boolean)
      .join(' | ');
    addSection('Lineage', meta);
  }

  if (blocks.length === 0) {
    blocks.push({
      type: 'paragraph',
      content: [{ type: 'text', text: input.summary }],
    });
  }

  return {
    version: 1,
    type: 'doc',
    content: blocks,
  };
}
