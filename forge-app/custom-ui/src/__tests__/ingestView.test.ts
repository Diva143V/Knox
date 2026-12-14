import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DemoBridgeAdapter } from '../services/demoBridge';
import type { KnoxUiPort } from '../services/port';
import {
  INGEST_TOOL_HINTS,
  IngestView,
  commitIngestAction,
  importBundleAction,
  importConfluenceAdrAction,
  parseBundleJson,
  previewIngestAction,
} from '../components/views/IngestView';

describe('IngestView (T-B10)', () => {
  it('renders transcript/git-log ingest, Confluence ADR import, and JSON bundle controls', () => {
    const html = renderToStaticMarkup(
      React.createElement(IngestView, {
        port: new DemoBridgeAdapter(),
        projectKey: 'DEMO',
      }),
    );

    expect(html).toContain('Ingest');
    expect(html).toContain('Dry-Run Preview');
    expect(html).toContain('Commit Ingest');
    expect(html).toContain('Confluence ADR');
    expect(html).toContain('JSON Bundle');
    expect(INGEST_TOOL_HINTS).toEqual([
      'auto',
      'antigravity',
      'claude',
      'cursor',
      'chatgpt',
      'git',
      'generic',
    ]);
    for (const hint of INGEST_TOOL_HINTS) {
      expect(html).toContain(hint);
    }
  });

  it('previews and commits transcript ingest via KnoxUiPort', async () => {
    const port: KnoxUiPort = new DemoBridgeAdapter();
    const previewSpy = vi.spyOn(port, 'previewIngest');
    const commitSpy = vi.spyOn(port, 'commitIngest');

    const preview = await previewIngestAction(
      port,
      'DEMO',
      'DECIDE: Use Forge SQL for storage\nDOUBT: Check 429 retry limits',
      'antigravity',
    );
    expect(previewSpy).toHaveBeenCalledWith(
      'DEMO',
      'DECIDE: Use Forge SQL for storage\nDOUBT: Check 429 retry limits',
      'antigravity',
    );
    expect(preview.totalParsed).toBeGreaterThan(0);

    const committed = await commitIngestAction(
      port,
      'DEMO',
      'DECIDE: Use Forge SQL for storage',
      'antigravity',
    );
    expect(commitSpy).toHaveBeenCalledWith(
      'DEMO',
      'DECIDE: Use Forge SQL for storage',
      'antigravity',
    );
    expect(committed.storedCount).toBeGreaterThan(0);
  });

  it('imports a Confluence ADR by page ID', async () => {
    const port: KnoxUiPort = new DemoBridgeAdapter();
    const spy = vi.spyOn(port, 'importConfluenceAdr');
    const decision = await importConfluenceAdrAction(port, 'DEMO', '123456');

    expect(spy).toHaveBeenCalledWith('DEMO', '123456');
    expect(decision.summary).toContain('123456');
  });

  it('parses Confluence URLs before importing an ADR', async () => {
    const port: KnoxUiPort = new DemoBridgeAdapter();
    const spy = vi.spyOn(port, 'importConfluenceAdr');
    await importConfluenceAdrAction(
      port,
      'DEMO',
      'https://acme.atlassian.net/wiki/spaces/TEAM/pages/424242/ADR-Title',
    );
    expect(spy).toHaveBeenCalledWith('DEMO', '424242');
  });

  it('validates and imports a JSON bundle', async () => {
    expect(() => parseBundleJson('not-json')).toThrow();
    expect(() => parseBundleJson('[]')).toThrow(/JSON object/i);

    const port: KnoxUiPort = new DemoBridgeAdapter();
    const importSpy = vi.spyOn(port, 'importBundle');
    const exported = await port.exportBundle('DEMO');
    const result = await importBundleAction(port, 'DEMO', JSON.stringify(exported));
    expect(importSpy).toHaveBeenCalledWith('DEMO', exported);
    expect(typeof result.importedDecisions).toBe('number');
  });
});
