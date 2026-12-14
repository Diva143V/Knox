# Ticket: Switch Knox Rovo MCP Client Config to Streamable HTTP (`serverUrl` / `url`)

## Problem

Connecting external AI clients to the Forge `rovo:mcp` endpoint via `npx -y mcp-remote` fails immediately after Atlassian OAuth completes:

```json
400 Bad Request:
{"jsonrpc":"2.0","id":0,"error":{"code":-32020,"message":"Protocol or method header mismatch"}}
```

**Root cause:** Atlassian's Forge MCP gateway (`https://mcp.atlassian.com/forge/<appId>`) uses **Streamable HTTP** and enforces `Mcp-*` protocol/method HTTP headers. `mcp-remote` (`0.18.3`) does not stream HTTP with those headers, so Atlassian rejects the POST handshake.

## Resolution

Removed `mcp-remote` from the Forge Custom UI setup snippets in [McpView.tsx](../forge-app/custom-ui/src/components/views/McpView.tsx) and switched all clients to native Streamable HTTP configuration:

### Required `mcp_config.json` (Antigravity — `~/.gemini/antigravity/mcp_config.json`)

Everyone connecting from Antigravity **must** configure `knox-forge` with `serverUrl` (not `mcp-remote`):

```json
{
  "mcpServers": {
    "knox-forge": {
      "disabled": false,
      "serverUrl": "https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461"
    }
  }
}
```

### Other Clients

- **Cursor (`.cursor/mcp.json`):**
  ```json
  {
    "mcpServers": {
      "knox-forge": {
        "url": "https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461"
      }
    }
  }
  ```
- **Claude (`~/.claude.json` / `claude_desktop_config.json`):**
  ```json
  {
    "mcpServers": {
      "knox-forge": {
        "type": "http",
        "url": "https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461"
      }
    }
  }
  ```

### Site Admin Prerequisite (One-Time per Jira Site)

In `admin.atlassian.com` -> **Apps -> Sites -> [site] -> Connected apps -> Knox Decision Intelligence -> Details -> Tools**, ensure **Expose tools to MCP-compatible apps** is **Enabled**.
