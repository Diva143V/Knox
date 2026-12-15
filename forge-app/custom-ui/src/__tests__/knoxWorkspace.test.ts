import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { READ_ONLY_CAPABILITIES } from '../lib/capabilities';
import { DemoBridgeAdapter } from '../services/demoBridge';
import {
  KnoxWorkspaceProvider,
  loadCapabilitiesSnapshot,
  loadWorkspaceSnapshot,
  useKnoxWorkspace,
} from '../context/KnoxWorkspace';
import { McpView } from '../components/views/McpView';
import { IngestView } from '../components/views/IngestView';

function WorkspaceProbe() {
  const ws = useKnoxWorkspace();
  return React.createElement(
    'div',
    null,
    `key=${ws.projectKey};role=${ws.effectiveCapabilities.role};loading=${String(ws.isLoading)}`,
  );
}

describe('KnoxWorkspace (Ticket 03)', () => {
  it('throws when useKnoxWorkspace is called outside KnoxWorkspaceProvider', () => {
    expect(() =>
      renderToStaticMarkup(React.createElement(WorkspaceProbe)),
    ).toThrow(/KnoxWorkspaceProvider/);
  });

  it('fails closed to READ_ONLY_CAPABILITIES on initial render inside KnoxWorkspaceProvider', () => {
    const port = new DemoBridgeAdapter();
    const html = renderToStaticMarkup(
      React.createElement(
        KnoxWorkspaceProvider,
        { port },
        React.createElement(WorkspaceProbe),
      ),
    );
    expect(html).toContain(`role=${READ_ONLY_CAPABILITIES.role}`);
    expect(html).toContain('loading=true');
  });

  it('loads projectKey, graph, status, webhookInfo, and capabilities through KnoxUiPort', async () => {
    const port = new DemoBridgeAdapter();
    const snapshot = await loadWorkspaceSnapshot(port, '');
    expect(snapshot.projectKey).toBe('DEMO');
    expect(snapshot.graph.decisions.length).toBeGreaterThan(0);
    expect(snapshot.status).not.toBeNull();
    expect(snapshot.webhookInfo).toEqual({ url: null, configured: false });
    expect(snapshot.capabilities?.canMutateDecisions).toBe(true);
    expect(snapshot.capabilitiesError).toBeNull();
  });

  it('surfaces capabilitiesError and null capabilities when getCurrentCapabilities fails', async () => {
    const port = new DemoBridgeAdapter();
    vi.spyOn(port, 'getCurrentCapabilities').mockRejectedValue(
      new Error('Resolver offline'),
    );

    const caps = await loadCapabilitiesSnapshot(port, 'DEMO');
    expect(caps.capabilities).toBeNull();
    expect(caps.error).toBe('Resolver offline');
  });

  it('allows views to render inside KnoxWorkspaceProvider without prop-drilled workspace props', () => {
    const port = new DemoBridgeAdapter();
    const mcpHtml = renderToStaticMarkup(
      React.createElement(
        KnoxWorkspaceProvider,
        { port },
        React.createElement(McpView),
      ),
    );
    expect(mcpHtml).toContain('knox-record-decision');

    const ingestHtml = renderToStaticMarkup(
      React.createElement(
        KnoxWorkspaceProvider,
        { port },
        React.createElement(IngestView),
      ),
    );
    expect(ingestHtml).toContain('Dry-Run Preview');
  });
});
