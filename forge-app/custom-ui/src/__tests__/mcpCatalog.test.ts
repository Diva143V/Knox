import { describe, expect, it } from 'vitest';
import { FORGE_MCP_URL, KNOX_MCP_TOOLS } from '../lib/mcpCatalog';
import { buildMcpClientSnippet, KNOX_MCP_TOOL_DEFS } from '../components/views/McpView';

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

  it('client setup snippets use Forge URL without legacy SSE or KNOX_* env', () => {
    for (const client of ['antigravity', 'claude', 'cursor'] as const) {
      const snippet = buildMcpClientSnippet(client);
      expect(snippet).toContain(FORGE_MCP_URL);
      expect(snippet).not.toContain('v1/sse');
      expect(snippet).not.toContain('KNOX_CLIENT');
      expect(snippet).not.toContain('KNOX_DEFAULT_PROJECT_KEY');
      expect(snippet).not.toContain('KNOX_ROVO_MCP_KEY');
    }
  });
});