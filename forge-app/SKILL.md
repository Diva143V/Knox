---
name: knox-decision-mcp
description: Connect Antigravity, Claude, and Cursor to Knox Decision MCP on Atlassian Forge (`rovo:mcp`) for persistent architectural memory, guardrails, diff checks, session handoffs, and Jira/Confluence workflows.
---

# Knox Decision MCP (`rovo:mcp`)

Knox exposes its full decision-intelligence graph as an Atlassian Forge **`rovo:mcp`** server (`knox-rovo-mcp`) alongside the **`rovo:agent`** (`knox-rovo-agent`). External AI coding clients connect to the Forge-hosted Atlassian Rovo MCP endpoint using Atlassian OAuth 2.1 and streamable HTTP via `mcp-remote`.

**Forge MCP URL:** `https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461`

## 1. Available MCP Tools (16 Actions)

### Core Coding Session & Memory Workflow
| Tool Key | Verb | Purpose |
| :--- | :--- | :--- |
| `knox-begin` | `CREATE` | Start or resume an agent session and receive a token-budgeted digest of active guardrails, decisions, and open doubts. |
| `knox-context` | `GET` | Retrieve token-budgeted context by view mode: `context` (overview), `file`, `symbol`, `query`, or `audit` (full project health & active constraints report). |
| `knox-check-guardrails` | `GET` | Check planned file paths and intent against active guardrails, rejected alternatives, and unresolved doubts. |
| `knox-check-diff` | `GET` | Evaluate a unified `git diff` (plus optional `commitSha` and `issueKey`) against guardrails and owner waivers. |
| `knox-waive-guardrail` | `UPDATE` | Record an audit-trailed owner waiver on a guardrail (optionally scoped to a Jira `issueKey`) without deleting it. |
| `knox-record-decision` | `CREATE` | Persist a `decide`, `doubt`, `guardrail`, or `note` with rationale, rejected alternatives, touched files, and optional Jira issue link. |
| `knox-resolve-doubt` | `UPDATE` | Mark an open `doubt` as resolved with an explanation `resolutionNote`. |
| `knox-update-decision` | `UPDATE` | Update mutable fields (`summary`, `rationale`, `files`, `tags`, `symbols`, `isCurrent`) on an existing decision node. |
| `knox-delete-decision` | `DELETE` | Permanently delete a decision node and its incident relations (project admin only). |
| `knox-trace` | `GET` | Walk causal ancestors and descendants around a decision ID (`supersedes`, `depends_on`, `implements`, `resolves`, `contradicts`). |
| `knox-ask` | `GET` | Ask a grounded architectural question answered with ranked decision citations. |
| `knox-handoff` | `UPDATE` | Close an active session and emit a compact handoff digest with captured decisions and open doubts. |
| `knox-update` | `CREATE` | Deterministically ingest an AI transcript (Antigravity, Claude, Cursor, ChatGPT), git log, or markdown text (`dryRun: true` for preview). |

### Atlassian Jira & Confluence Integration
| Tool Key | Verb | Purpose |
| :--- | :--- | :--- |
| `knox-add-roster-user` | `CREATE` | Register a Jira user on the project roster (`guardrail_owner`, `doubt_resolver`, `reviewer`, `contributor`) with owned path globs. |
| `knox-create-ticket` | `CREATE` | Create and assign a Jira issue from a Knox decision or doubt using roster-based routing. |
| `knox-import-confluence-adr` | `CREATE` | Import a Confluence ADR page as a linked Knox decision node. |

---

## 2. External MCP Client Setup

After `forge deploy && forge install` on your Atlassian site:

1. **Enable external MCP for the app:** A site admin must allow Knox under **Apps → Sites → Connected apps** (or equivalent site MCP / connected-app settings) so external clients can reach the Forge `rovo:mcp` server.
2. **Use the Forge MCP endpoint** (streamable HTTP via `mcp-remote`):

`https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461`

### Antigravity (`~/.gemini/antigravity/mcp_config.json`)
```json
{
  "mcpServers": {
    "knox-forge": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461"]
    }
  }
}
```

### Claude Code & Claude Desktop
**Claude Code CLI:**
```bash
claude mcp add --transport http knox-forge https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461
```

**Claude Desktop (`claude_desktop_config.json`):**
```json
{
  "mcpServers": {
    "knox-forge": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461"]
    }
  }
}
```

### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "knox-forge": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461"]
    }
  }
}
```

Complete the Atlassian OAuth prompt on first connection and authorize the Jira/Confluence site where Knox is installed.

### Verify the connection

List available tools from your MCP client and confirm **`knox-record-decision`** appears among the 13 Knox tools.

---

## 3. Recommended Agent Loop

1. **Start of task:** Call `knox-begin` with `projectKey`, `actor`, and `task` to open/resume a session and load active constraints.
2. **Scoped lookup:** Call `knox-context` with `view: "file"` (or `symbol`, `query`, `audit`) when inspecting specific modules or auditing project health.
3. **Before editing / before commit:** Call `knox-check-guardrails` with planned `files` or `knox-check-diff` with `git diff` output. If a guardrail blocks an approved exception, call `knox-waive-guardrail` with an audit reason and `issueKey`.
4. **Capture decisions:** Call `knox-record-decision` whenever choosing between alternatives, raising an open `doubt`, or establishing a `guardrail`.
5. **End of session:** Call `knox-handoff` with `sessionId` to close the session and produce a handoff digest for the next developer or agent.