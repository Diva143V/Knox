import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { KNOX_MCP_TOOLS } from '../lib/mcpCatalog';
import {
  MCP_CLIENT_SNIPPETS,
  McpView,
  buildMcpClientSnippet,
  filterMcpTools,
} from '../components/views/McpView';

describe('McpView (T-B10)', () => {
  it('exposes all 18 Rovo MCP tools declared in manifest.yml', () => {
    expect(KNOX_MCP_TOOLS).toHaveLength(18);

    expect(filterMcpTools('all')).toHaveLength(18);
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

  it('builds valid Streamable HTTP JSON setup snippets for Antigravity, Claude, and Cursor', () => {
    for (const client of MCP_CLIENT_SNIPPETS) {
      const snippet = buildMcpClientSnippet(client.id);
      const parsed = JSON.parse(snippet) as { mcpServers: Record<string, unknown> };
      expect(parsed.mcpServers).toBeDefined();
      expect(snippet).toContain('knox-forge');
      expect(snippet).toContain('/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461');
      expect(snippet).not.toContain('mcp-remote');
      expect(snippet).not.toContain('v1/sse');
      expect(snippet).not.toContain('KNOX_CLIENT');
    }
  });

  it('renders rovo:mcp connection instructions, tool inspector, and client tabs', () => {
    const html = renderToStaticMarkup(
      React.createElement(McpView, {
        projectKey: 'KNOX',
      }),
    );

    expect(html).toContain('rovo:mcp');
    expect(html).toContain('18 Tools');
    expect(html).toContain('knox-record-decision');
    expect(html).toContain('knox-check-guardrails');
    expect(html).toContain('knox-begin');
    expect(html).toContain('knox-waive-guardrail');
    expect(html).toContain('Antigravity');
    expect(html).toContain('Claude');
    expect(html).toContain('Cursor');
  });
});
