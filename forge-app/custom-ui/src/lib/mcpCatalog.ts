/** From forge-app/manifest.yml → app.id (UUID segment). */
export const APP_ID = 'ad3c5fa9-3353-4115-94fb-33c85b36f461' as const;

export const FORGE_MCP_URL = `https://mcp.atlassian.com/forge/${APP_ID}` as const;

/** Tool keys declared under modules.rovo:mcp in manifest.yml. */
export const KNOX_MCP_TOOLS = [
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