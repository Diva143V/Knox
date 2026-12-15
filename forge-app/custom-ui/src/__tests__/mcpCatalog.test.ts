import { describe, expect, it } from 'vitest';
import {
  buildMcpClientSnippet,
  filterMcpTools,
  FORGE_MCP_URL,
  KNOX_MCP_TOOL_DEFS,
  KNOX_MCP_TOOLS,
  MCP_CLIENT_SNIPPETS,
} from '../lib/mcpCatalog';

const EXPECTED_TOOLS = [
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
  'knox-resolve-doubt',
  'knox-update-decision',
  'knox-delete-decision',
  'knox-index-jira',
  'knox-index-confluence',
] as const;

describe('mcpCatalog', () => {
  it('matches manifest rovo:mcp tool list (18 tools)', () => {
    expect(KNOX_MCP_TOOLS).toHaveLength(18);
    expect([...KNOX_MCP_TOOLS]).toEqual([...EXPECTED_TOOLS]);
    expect(KNOX_MCP_TOOL_DEFS.map((t) => t.name)).toEqual([...EXPECTED_TOOLS]);
  });

  it('uses the Forge MCP endpoint derived from manifest app.id', () => {
    expect(FORGE_MCP_URL).toBe(
      'https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461',
    );
  });

  it('client setup snippets use native Streamable HTTP serverUrl/url without mcp-remote or legacy SSE', () => {
    const antigravity = buildMcpClientSnippet('antigravity');
    expect(antigravity).toContain('"serverUrl"');

    const claude = buildMcpClientSnippet('claude');
    expect(claude).toContain('"url"');

    const cursor = buildMcpClientSnippet('cursor');
    expect(cursor).toContain('"url"');

    for (const snippet of [antigravity, claude, cursor]) {
      expect(snippet).toContain(FORGE_MCP_URL);
      expect(snippet).not.toContain('mcp-remote');
      expect(snippet).not.toContain('v1/sse');
      expect(snippet).not.toContain('KNOX_CLIENT');
      expect(snippet).not.toContain('KNOX_DEFAULT_PROJECT_KEY');
      expect(snippet).not.toContain('KNOX_ROVO_MCP_KEY');
    }
  });

  it('filters tool definitions by category and exposes client snippet metadata', () => {
    expect(filterMcpTools('all')).toHaveLength(18);
    expect(filterMcpTools('read').map((t) => t.name)).toEqual([
      'knox-ask',
      'knox-trace',
      'knox-context',
    ]);
    expect(MCP_CLIENT_SNIPPETS.map((c) => c.id)).toEqual([
      'antigravity',
      'claude',
      'cursor',
    ]);
  });
});