import { describe, expect, it } from 'vitest';
import { parseConfluencePageId } from '../domain/confluenceUrl';

describe('parseConfluencePageId', () => {
  it('accepts bare numeric page IDs', () => {
    expect(parseConfluencePageId(' 4242 ')).toBe('4242');
  });

  it('parses /wiki/spaces/.../pages/{id}/title URLs', () => {
    expect(
      parseConfluencePageId(
        'https://acme.atlassian.net/wiki/spaces/ENG/pages/123456789/ADR-7+Use+Forge+SQL',
      ),
    ).toBe('123456789');
  });

  it('parses viewpage.action?pageId= URLs', () => {
    expect(
      parseConfluencePageId(
        'https://acme.atlassian.net/wiki/pages/viewpage.action?pageId=98765',
      ),
    ).toBe('98765');
  });

  it('rejects unrecognized references', () => {
    expect(() => parseConfluencePageId('not-a-page')).toThrow(/Unrecognized Confluence/i);
    expect(() => parseConfluencePageId('')).toThrow(/required/i);
  });
});