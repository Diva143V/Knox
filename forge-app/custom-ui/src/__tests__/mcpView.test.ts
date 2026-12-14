import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  KNOX_MCP_TOOLS,
  MCP_CLIENT_SNIPPETS,
  McpView,
  buildMcpClientSnippet,
  filterMcpTools,
} from '../components/views/McpView';

describe('McpView (T-B10)', () => {
  it('exposes all 13 Rovo MCP tools declared in manifest.yml', () => {
    const names = KNOX_MCP_TOOLS.map((t) => t.name);
    expect(names).toEqual([
      'knox-record-decision',
      'knox-check-guardrails',
      'knox-ask',
      'knox-trace',
      'knox-add-roster-user',
      'knox-create-ticket',
      'knox-import-confluence-adr',
      'knox-begin',
      'knox-context',
      'knox-handoff',
      'knox-update',
      'knox-check-diff',
      'knox-waive-guardrail',
    ]);

    expect(filterMcpTools('all')).toHaveLength(13);
    expect(filterMcpTools('read').map((t) => t.name)).toEqual([
      'knox-ask',
      'knox-trace',
      'knox-context',
    ]);
    expect(filterMcpTools('guardrail').map((t) => t.name)).toEqual([
      'knox-check-guardrails',
      'knox-check-diff',
      'knox-waive-guardrail',
    ]);
  });

  it('builds valid JSON setup snippets for Antigravity, Claude, and Cursor', () => {
    for (const client of MCP_CLIENT_SNIPPETS) {
      const snippet = buildMcpClientSnippet(client.id, 'KNOX');
      const parsed = JSON.parse(snippet) as { mcpServers: Record<string, unknown> };
      expect(parsed.mcpServers).toBeDefined();
      expect(snippet).toContain('knox-rovo-mcp');
    }
  });

  it('renders rovo:mcp connection instructions, tool inspector, and client tabs', () => {
    const html = renderToStaticMarkup(
      React.createElement(McpView, {
        projectKey: 'KNOX',
      }),
    );

    expect(html).toContain('rovo:mcp');
    expect(html).toContain('13 Tools');
    expect(html).toContain('knox-record-decision');
    expect(html).toContain('knox-check-guardrails');
    expect(html).toContain('knox-begin');
    expect(html).toContain('knox-waive-guardrail');
    expect(html).toContain('Antigravity');
    expect(html).toContain('Claude');
    expect(html).toContain('Cursor');
  });
});
