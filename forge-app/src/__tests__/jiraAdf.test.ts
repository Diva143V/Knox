import { describe, expect, it } from 'vitest';
import {
  buildIssueAdfDescription,
  commentTextIncludes,
  extractAdfText,
} from '../domain/jiraAdf';

describe('jiraAdf (pure in-process)', () => {
  describe('buildIssueAdfDescription', () => {
    it('builds structured ADF sections for rationale, rejected alternatives, files, and lineage', () => {
      const adf = buildIssueAdfDescription({
        projectKey: 'KNOX',
        summary: 'Enforce storage seam',
        issueType: 'Task',
        rationale: 'Keep SQL isolated behind StoragePort',
        rejectedAlternatives: ['Raw SQL in resolvers', 'KVS JSON blobs'],
        files: ['src/adapters/forgeSqlStorage.ts', 'src/domain/decisionStore.ts'],
        sourceDecisionId: 'dec-1',
        parentIssueKey: 'KNOX-10',
      });

      expect(adf).toEqual({
        version: 1,
        type: 'doc',
        content: [
          {
            type: 'heading',
            attrs: { level: 3 },
            content: [{ type: 'text', text: 'Decision Rationale' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Keep SQL isolated behind StoragePort' }],
          },
          {
            type: 'heading',
            attrs: { level: 3 },
            content: [{ type: 'text', text: 'Rejected Alternatives (Do Not Repeat)' }],
          },
          {
            type: 'paragraph',
            content: [{ type: 'text', text: '• Raw SQL in resolvers\n• KVS JSON blobs' }],
          },
          {
            type: 'heading',
            attrs: { level: 3 },
            content: [{ type: 'text', text: 'Affected Files' }],
          },
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'src/adapters/forgeSqlStorage.ts, src/domain/decisionStore.ts',
              },
            ],
          },
          {
            type: 'heading',
            attrs: { level: 3 },
            content: [{ type: 'text', text: 'Lineage' }],
          },
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'Knox Decision ID: dec-1 | Related Jira Issue: KNOX-10',
              },
            ],
          },
        ],
      });
    });

    it('falls back to a single summary paragraph when optional fields are omitted', () => {
      const adf = buildIssueAdfDescription({
        projectKey: 'KNOX',
        summary: 'Follow up on auth policy',
        issueType: 'Task',
      });

      expect(adf).toEqual({
        version: 1,
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Follow up on auth policy' }],
          },
        ],
      });
    });
  });

  describe('extractAdfText', () => {
    it('extracts and joins nested ADF text nodes while ignoring nullish/non-text nodes', () => {
      const doc = {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'heading',
            content: [{ type: 'text', text: 'Decision' }],
          },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Use Forge SQL' },
              { type: 'hardBreak' },
              { type: 'text', text: 'for relational data.' },
            ],
          },
        ],
      };

      expect(extractAdfText(doc)).toBe('Decision Use Forge SQL for relational data.');
      expect(extractAdfText('plain string')).toBe('plain string');
      expect(extractAdfText(null)).toBe('');
      expect(extractAdfText(undefined)).toBe('');
    });
  });

  describe('commentTextIncludes', () => {
    it('returns true when any inline text node contains the needle, and false otherwise', () => {
      const body = {
        content: [
          { content: [{ text: 'Automated Knox check' }] },
          { content: [{ text: 'PR #42 passed' }] },
        ],
      };

      expect(commentTextIncludes(body, 'PR #42')).toBe(true);
      expect(commentTextIncludes(body, 'PR #99')).toBe(false);
      expect(commentTextIncludes(undefined, 'PR #42')).toBe(false);
    });
  });
});
