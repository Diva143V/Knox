import api, { route } from '@forge/api';
import type { ConfluencePageSummary, ConfluencePort } from '../domain/types';
import { fetchWithRetry } from './httpRetry';

interface ConfluencePageApiResponse {
  id: string;
  title: string;
  spaceId?: string;
  body?: {
    storage?: {
      value?: string;
    };
  };
}

/**
 * Atlassian Forge implementation of ConfluencePort using Confluence v2 REST API.
 */
export class ForgeConfluenceAdapter implements ConfluencePort {
  async getPage(pageId: string): Promise<ConfluencePageSummary> {
    const response = await fetchWithRetry(
      (signal) =>
        api.asUser().requestConfluence(
          route`/wiki/api/v2/pages/${pageId}?body-format=storage`,
          {
            headers: { Accept: 'application/json' },
            ...(signal ? { signal } : {}),
          },
        ),
      { method: 'GET' },
    );

    if (!response.ok) {
      throw new Error(
        `Confluence page fetch failed (${response.status} ${response.statusText})`,
      );
    }

    const page = (await response.json()) as ConfluencePageApiResponse;
    const rawHtml = page.body?.storage?.value ?? '';

    return {
      id: page.id,
      title: page.title,
      spaceId: page.spaceId ?? null,
      bodyText: stripHtml(rawHtml),
    };
  }

  async listSpacePages(spaceKeyOrId: string, limit = 25): Promise<ConfluencePageSummary[]> {
    const trimmed = spaceKeyOrId.trim();
    const safeLimit = Math.floor(Math.max(1, Math.min(50, limit)));
    let spaceId = /^\d+$/.test(trimmed) ? trimmed : '';

    if (!spaceId) {
      const spaceRes = await fetchWithRetry(
        (signal) =>
          api.asUser().requestConfluence(route`/wiki/api/v2/spaces?keys=${trimmed}`, {
            headers: { Accept: 'application/json' },
            ...(signal ? { signal } : {}),
          }),
        { method: 'GET' },
      );
      if (!spaceRes.ok) {
        throw new Error(`Confluence space lookup failed (${spaceRes.status} ${spaceRes.statusText})`);
      }
      const spaceData = (await spaceRes.json()) as { results?: Array<{ id: string }> };
      spaceId = spaceData.results?.[0]?.id ?? '';
      if (!spaceId) {
        throw new Error(`Confluence space "${trimmed}" not found`);
      }
    }

    const pagesRes = await fetchWithRetry(
      (signal) =>
        api.asUser().requestConfluence(
          route`/wiki/api/v2/spaces/${spaceId}/pages?body-format=storage&limit=${safeLimit}`,
          {
            headers: { Accept: 'application/json' },
            ...(signal ? { signal } : {}),
          },
        ),
      { method: 'GET' },
    );
    if (!pagesRes.ok) {
      throw new Error(`Confluence space pages fetch failed (${pagesRes.status} ${pagesRes.statusText})`);
    }
    const data = (await pagesRes.json()) as { results?: ConfluencePageApiResponse[] };
    return (data.results ?? []).map((page) => ({
      id: page.id,
      title: page.title,
      spaceId: page.spaceId ?? spaceId,
      bodyText: stripHtml(page.body?.storage?.value ?? ''),
    }));
  }
}

function stripHtml(html: string): string {
  return html
    .replace(/<\/(p|li|h[1-6]|div|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
