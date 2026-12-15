const NUMERIC_PAGE_ID = /^\d+$/;

/**
 * Resolves a Confluence page ID from a bare numeric ID or common Confluence URL shapes,
 * returning `null` when the input is empty or unrecognized.
 */
export function tryParseConfluencePageId(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  if (NUMERIC_PAGE_ID.test(trimmed)) {
    return trimmed;
  }

  const queryPageId = trimmed.match(/[?&]pageId=(\d+)/i)?.[1];
  if (queryPageId) {
    return queryPageId;
  }

  const pathPageId = trimmed.match(/\/pages\/(\d+)(?:\/|$|\?)/i)?.[1];
  if (pathPageId) {
    return pathPageId;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const fromQuery = url.searchParams.get('pageId');
      if (fromQuery && NUMERIC_PAGE_ID.test(fromQuery)) {
        return fromQuery;
      }
      const fromPath = url.pathname.match(/\/pages\/(\d+)(?:\/|$)/i)?.[1];
      if (fromPath) {
        return fromPath;
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Resolves a Confluence page ID from a bare numeric ID or common Confluence URL shapes.
 */
export function parseConfluencePageId(input: string): string {
  if (!input.trim()) {
    throw new Error('Confluence page ID or URL is required.');
  }

  const pageId = tryParseConfluencePageId(input);
  if (!pageId) {
    throw new Error(
      'Unrecognized Confluence page reference. Use a numeric page ID or a URL containing /pages/{id} or pageId=.',
    );
  }

  return pageId;
}