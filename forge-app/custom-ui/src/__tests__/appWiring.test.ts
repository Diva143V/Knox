import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(),
  view: { getContext: vi.fn() },
}));

import { App } from '../App';
import { CapabilitiesErrorBanner } from '../components/layout/CapabilitiesErrorBanner';
import { DemoBridgeAdapter } from '../services/demoBridge';
import type { ViewId } from '../components/layout/shellState';

describe('App wiring (T-B10)', () => {
  it('renders all 7 views without placeholder slots', () => {
    const port = new DemoBridgeAdapter();
    const views: ViewId[] = [
      'graph',
      'dashboard',
      'query',
      'stats',
      'ingest',
      'mcp',
      'roster',
    ];

    for (const view of views) {
      const html = renderToStaticMarkup(
        React.createElement(App, { port, initialView: view }),
      );
      expect(html).not.toContain('View Slot');
    }
  });

  it('surfaces capability load failures with retry instead of failing silently', () => {
    const html = renderToStaticMarkup(
      React.createElement(CapabilitiesErrorBanner, {
        message: 'Resolver unavailable',
        onRetry: () => undefined,
      }),
    );
    expect(html).toContain('Permissions could not be loaded');
    expect(html).toContain('Resolver unavailable');
    expect(html).toContain('Retry');
  });

  it('wires IngestView, McpView, and RosterView content when selected', () => {
    const port = new DemoBridgeAdapter();

    const ingestHtml = renderToStaticMarkup(
      React.createElement(App, { port, initialView: 'ingest' }),
    );
    expect(ingestHtml).toContain('Dry-Run Preview');

    const mcpHtml = renderToStaticMarkup(
      React.createElement(App, { port, initialView: 'mcp' }),
    );
    expect(mcpHtml).toContain('knox-record-decision');

    const rosterHtml = renderToStaticMarkup(
      React.createElement(App, { port, initialView: 'roster' }),
    );
    expect(rosterHtml).toContain('Create &amp; Assign');
  });
});
