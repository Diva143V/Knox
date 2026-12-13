import api, { route } from '@forge/api';
import type {
  CreatedJiraIssue,
  CreateJiraIssueInput,
  JiraPort,
  JiraProjectSummary,
  JiraUserSummary,
} from '../domain/types.js';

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
  async searchAssignableUsers(
    projectKey: string,
    query: string,
  ): Promise<JiraUserSummary[]> {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/user/assignable/search?project=${projectKey}&query=${query}&maxResults=20`,
      { headers: { Accept: 'application/json' } },
    );

    if (!response.ok) {
      throw new Error(
        `Jira assignable user search failed (${response.status} ${response.statusText})`,
      );
    }

    const users = (await response.json()) as JiraAssignableUserApiItem[];
    return users.map((u) => ({
      accountId: u.accountId,
      displayName: u.displayName,
      avatarUrl: u.avatarUrls?.['48x48'] ?? u.avatarUrls?.['24x24'] ?? null,
      active: u.active ?? true,
    }));
  }

  async getProjectDetails(projectKey: string): Promise<JiraProjectSummary> {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/project/${projectKey}`,
      { headers: { Accept: 'application/json' } },
    );

    if (!response.ok) {
      throw new Error(
        `Jira project lookup failed (${response.status} ${response.statusText})`,
      );
    }

    const data = (await response.json()) as JiraProjectApiResponse;
    return {
      key: data.key,
      name: data.name,
      issueTypes: (data.issueTypes ?? [])
        .filter((t) => !t.subtask)
        .map((t) => t.name),
    };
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

    const response = await api.asUser().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `Jira issue creation failed (${response.status}): ${errorText}`,
      );
    }

    const created = (await response.json()) as JiraCreateIssueApiResponse;
    return {
      id: created.id,
      key: created.key,
      url: `/browse/${created.key}`,
      assigneeAccountId: input.assigneeAccountId ?? null,
    };
  }

  async addIssueComment(issueKey: string, bodyText: string): Promise<void> {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/issue/${issueKey}/comment`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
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
        }),
      },
    );

    if (!response.ok) {
      throw new Error(
        `Jira comment failed (${response.status} ${response.statusText})`,
      );
    }
  }

  async issueCommentExists(issueKey: string, needle: string): Promise<boolean> {
    const response = await api.asUser().requestJira(
      route`/rest/api/3/issue/${issueKey}/comment`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
      },
    );

    if (!response.ok) {
      throw new Error(
        `Jira comment lookup failed (${response.status} ${response.statusText})`,
      );
    }

    const payload = (await response.json()) as {
      comments?: Array<{
        body?: { content?: Array<{ content?: Array<{ text?: string }> }> };
      }>;
    };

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
