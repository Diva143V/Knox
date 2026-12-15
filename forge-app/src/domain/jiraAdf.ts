import type { CreateJiraIssueInput } from './types';

/**
 * Extract plain text recursively from an Atlassian Document Format (ADF) node.
 */
export function extractAdfText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node)) return node.map(extractAdfText).filter(Boolean).join(' ');
  const obj = node as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof obj.text === 'string') parts.push(obj.text);
  if (Array.isArray(obj.content)) {
    const child = extractAdfText(obj.content);
    if (child) parts.push(child);
  }
  return parts.join(' ');
}

/**
 * Check whether an ADF comment body contains a given substring in any inline text node.
 */
export function commentTextIncludes(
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

/**
 * Build an Atlassian Document Format (ADF) description payload for a created Jira issue.
 */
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
