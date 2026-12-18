import { Writable } from 'node:stream';
import React from 'react';
import { renderToPipeableStream, renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

async function renderResolvedHtml(element: React.ReactElement): Promise<string> {
  return new Promise((resolve, reject) => {
    let html = '';
    const stream = new Writable({
      write(chunk, _enc, cb) {
        html += chunk.toString();
        cb();
      },
    });
    const { pipe } = renderToPipeableStream(element, {
      onAllReady() {
        pipe(stream);
        stream.on('finish', () => resolve(html));
      },
      onError(err) {
        reject(err);
      },
    });
  });
}

vi.mock('@forge/bridge', () => ({
  invoke: vi.fn(),
  view: { getContext: vi.fn() },
}));

import { invoke } from '@forge/bridge';
import { App } from '../App';
import { AppShell } from '../components/layout/AppShell';
import { CapabilitiesErrorBanner } from '../components/layout/CapabilitiesErrorBanner';
import { DemoBridgeAdapter } from '../services/demoBridge';
import { ForgeBridgeAdapter } from '../services/forgeBridge';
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

  it('wires IngestView, McpView, and RosterView content when selected', async () => {
    const port = new DemoBridgeAdapter();

    const ingestHtml = await renderResolvedHtml(
      React.createElement(App, { port, initialView: 'ingest' }),
    );
    expect(ingestHtml).toContain('Dry-Run Preview');

    const mcpHtml = await renderResolvedHtml(
      React.createElement(App, { port, initialView: 'mcp' }),
    );
    expect(mcpHtml).toContain('knox-record-decision');

    const rosterHtml = await renderResolvedHtml(
      React.createElement(App, { port, initialView: 'roster' }),
    );
    expect(rosterHtml).toContain('Create &amp; Assign');
  });

  it('exposes getCurrentCapabilities, reassignIssue, checkDiff, and getWebhookInfo on DemoBridgeAdapter and ForgeBridgeAdapter', async () => {
    const demo = new DemoBridgeAdapter();
    const caps = await demo.getCurrentCapabilities('DEMO');
    expect(caps.canMutateDecisions).toBe(true);

    const reassigned = await demo.reassignIssue('DEMO', 'DEMO-7', 'demo-alex');
    expect(reassigned).toEqual({ ok: true });

    const diffCheck = await demo.checkDiff({
      projectKey: 'DEMO',
      diff: '+++ b/forge-app/src/adapters/forgeJiraAdapter.ts\n+// change',
      commitSha: 'abc123',
      repositorySlug: 'acme/knox',
      prNumber: 9,
    });
    expect(diffCheck.parsedFiles).toContain('forge-app/src/adapters/forgeJiraAdapter.ts');
    expect(diffCheck.passed).toBe(false);

    const webhook = await demo.getWebhookInfo();
    expect(webhook).toEqual({ url: null, configured: false });

    const recorded = await demo.recordDecision({
      projectKey: 'DEMO',
      actor: 'dev',
      kind: 'note',
      summary: 'PR link test',
      repositorySlug: 'acme/knox',
      prNumber: 9,
    });
    expect(recorded.repositorySlug).toBe('acme/knox');
    expect(recorded.prNumber).toBe(9);

    const invokeMock = vi.mocked(invoke);
    invokeMock.mockResolvedValueOnce({
      role: 'none',
      accountId: 'u-1',
      projectKey: 'KNOX',
      canRead: false,
      canManageRoster: false,
      canWaiveGuardrails: false,
      canDeleteDecisions: false,
      canMutateDecisions: false,
      canResolveDoubts: false,
      canImportExport: false,
      canBootstrapRoster: false,
      canCreateTicket: false,
    });
    invokeMock.mockResolvedValueOnce({ ok: true });
    invokeMock.mockResolvedValueOnce({ passed: true, findings: [], parsedFiles: [], commitSha: null, repositorySlug: null, prNumber: null });
    invokeMock.mockResolvedValueOnce({ url: 'https://example.atlassian.net/x1/abc', configured: true });

    const forge = new ForgeBridgeAdapter();
    await forge.getCurrentCapabilities('KNOX');
    expect(invokeMock).toHaveBeenCalledWith('getCurrentCapabilities', { projectKey: 'KNOX' });

    await forge.reassignIssue('KNOX', 'KNOX-1', 'acc-1');
    expect(invokeMock).toHaveBeenCalledWith('reassignIssue', {
      projectKey: 'KNOX',
      issueKey: 'KNOX-1',
      assigneeAccountId: 'acc-1',
    });

    await forge.checkDiff({ projectKey: 'KNOX', diff: '+++ b/a.ts' });
    expect(invokeMock).toHaveBeenCalledWith('checkDiff', {
      projectKey: 'KNOX',
      diff: '+++ b/a.ts',
    });

    const forgeWebhook = await forge.getWebhookInfo();
    expect(invokeMock).toHaveBeenCalledWith('getWebhookInfo', {});
    expect(forgeWebhook.configured).toBe(true);
  });

  it('fails closed to read-only while capabilities are loading (null)', () => {
    const port = new DemoBridgeAdapter();
    const graphHtml = renderToStaticMarkup(
      React.createElement(App, { port, initialView: 'graph' }),
    );
    expect(graphHtml).toContain('Read-only');

    const ingestHtml = renderToStaticMarkup(
      React.createElement(App, { port, initialView: 'ingest' }),
    );
    expect(ingestHtml).toContain('Read-only');
  });

  it('renders a top-level Load Sample Data button in the AppShell header and gates it on permissions', async () => {
    const port = new DemoBridgeAdapter();
    const initialHtml = renderToStaticMarkup(
      React.createElement(App, { port, initialView: 'graph' }),
    );
    expect(initialHtml).toContain('Load Sample Data');
    expect(initialHtml).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Load Sample Data/s);

    const resolvedHtml = await renderResolvedHtml(
      React.createElement(App, { port, initialView: 'graph' }),
    );
    expect(resolvedHtml).toContain('Load Sample Data');

    const shellWithSample = renderToStaticMarkup(
      React.createElement(AppShell, {
        projectKey: 'DEMO',
        activeView: 'graph',
        currentOnly: false,
        isLoading: false,
        decisions: [],
        selectedDecision: null,
        paletteOpen: false,
        toast: null,
        onSelectView: () => {},
        onToggleCurrentOnly: () => {},
        onRefresh: () => {},
        onSelectDecision: () => {},
        onSetPaletteOpen: () => {},
        onDismissToast: () => {},
        hasSampleData: true,
        onDeleteSampleData: () => {},
        canDeleteSampleData: false,
        children: React.createElement('div'),
      }),
    );
    expect(shellWithSample).toContain('Delete Sample Data');
    expect(shellWithSample).toMatch(/<button[^>]*disabled=""[^>]*>(?:(?!<\/button>).)*Delete Sample Data/s);

    const cleared = await port.clearDemoData('DEMO');
    expect(cleared).toEqual({ deletedCount: 32, removedRosterCount: 5 });
    const afterClear = await port.loadProjectGraph();
    expect(afterClear.decisions).toHaveLength(0);

    const reseeded = await port.seedDemoData('DEMO');
    expect(reseeded).toEqual({ seededCount: 32, alreadySeeded: false });
  });
});
