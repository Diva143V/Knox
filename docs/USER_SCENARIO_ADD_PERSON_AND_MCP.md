# User Scenario: Add Teammate by Email/Name & Connect via Forge Rovo MCP

**Status:** As-built (reflects `hackathon/codegeist-2026` deployed at `3.10.0` dev / `2.7.0` prod)  
**Date:** 2026-12-14  
**Related:** [MCP_SERVER_URL_CONFIG.md](./MCP_SERVER_URL_CONFIG.md)

## Problem Statement

A Jira project admin wants to onboard a teammate into Knox so their AI coding client (Antigravity, Cursor, or Claude) can read project memory, record architectural decisions, and receive guardrail checks and roster-routed Jira tickets.

Today that teammate must already be a Jira user on the site. The admin finds them by typing an **email or display name** into Knox Roster search, assigns a role and owned file paths, and can adjust their rights inline at any time. To connect an external AI client, the site admin enables external MCP tool exposure once in Atlassian Administration, and the teammate configures their client with the Forge Rovo MCP Streamable HTTP URL and completes Atlassian OAuth.

## End-to-End Flow (As Built)

### 1. Site Admin Prerequisite (One-Time per Jira Site)

1. Open `admin.atlassian.com` → **Apps → Sites → `[site]` → Connected apps → Knox Decision Intelligence → Details → Tools**.
2. Set **Expose tools to MCP-compatible apps** to **Enable** (Atlassian disables external `rovo:mcp` exposure by default).

### 2. Add Teammate & Grant Rights in Knox (`RosterView`)

1. Open **Knox Decisions & Roster** (`jira:projectPage`) → **Roster** tab.
2. Search Jira users by **name or email** (`searchAssignableUsers` via `api.asUser()`; Knox stores `accountId` and `displayName`, not email).
3. Select the user, choose a role (`guardrail_owner`, `doubt_resolver`, `contributor`, or `reviewer`) and optional comma-separated `ownedPaths` globs, then click **Add**.
4. **Update rights inline:** Project admins can change any existing member's role directly from the inline `Role for <DisplayName>` selector on their roster card (or remove them).
5. **Agent/MCP equivalent:** `knox-add-roster-user` accepts `projectKey`, `accountId`, `displayName`, `role`, and `ownedPaths` (rejecting invalid roles via `validateRosterRole`).

### 3. Connect External AI Client (`rovo:mcp`)

1. Copy the site's Forge Rovo MCP endpoint from the **MCP & Rovo** tab (`https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461`).
2. Configure the client using **native Streamable HTTP** (do **not** use `mcp-remote`, which fails with `-32020: Protocol or method header mismatch`):
   - **Antigravity (`mcp_config.json`):** `"disabled": false, "serverUrl": "https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461"`
   - **Cursor (`.cursor/mcp.json`):** `"url": "https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461"`
   - **Claude (`~/.claude.json` / `claude_desktop_config.json`):** `"type": "http", "url": "https://mcp.atlassian.com/forge/ad3c5fa9-3353-4115-94fb-33c85b36f461"`
3. Complete Atlassian OAuth and select the Jira site.
4. Confirm all **18** `rovo:mcp` tools are available (`knox-record-decision`, `knox-check-guardrails`, `knox-ask`, `knox-trace`, `knox-add-roster-user`, `knox-create-ticket`, `knox-import-confluence-adr`, `knox-begin`, `knox-context`, `knox-handoff`, `knox-update`, `knox-check-diff`, `knox-waive-guardrail`, `knox-resolve-doubt`, `knox-update-decision`, `knox-delete-decision`, `knox-index-jira`, `knox-index-confluence`).
5. When Forge omits `context.accountId` on `rovo:mcp` calls, `actions/index.ts` resolves the caller's identity via `GET /rest/api/3/myself` (`api.asUser()`) and runs `AuthPolicy`.

## Authorization & Role Rights Matrix (`AuthPolicy`)

| Principal / Role | Read (`ask`, `trace`, `context`, `check`) | Mutate (`record`, `begin`, `handoff`, `update`, `create-ticket`) | Resolve Doubts | Waive Guardrails | Delete / Bootstrap / Manage Roster / Import |
| --- | --- | --- | --- | --- | --- |
| **No Jira Browse access** | Denied | Denied | Denied | Denied | Denied |
| **Unlisted Jira Browse user** (`browse-implies-contributor`) | Allowed | Allowed | Denied | Denied | Denied |
| **`reviewer`** (explicit roster role) | Allowed | Denied | Denied | Denied | Denied |
| **`contributor`** | Allowed | Allowed | Denied | Denied | Denied |
| **`doubt_resolver`** | Allowed | Allowed | Allowed | Denied | Denied |
| **`guardrail_owner`** | Allowed | Allowed | Denied | Allowed | Denied |
| **Jira Project Admin** (`ADMINISTER_PROJECTS`) | Allowed | Allowed | Allowed | Allowed | Allowed |

## Honesty Box (Expectations vs. Reality)

| Expectation | Shipped Behavior |
| --- | --- |
| "Add people via email" | Searches existing assignable Jira users by email/name; Knox does not store emails or send email invites |
| "Give them MCP access" | Site admin enables external MCP once in `admin.atlassian.com`; any user with Jira Browse access can read and record/mutate via MCP after OAuth |
| "Admin gives rights in app" | Project admins assign and change `guardrail_owner`, `doubt_resolver`, `contributor`, or `reviewer` inline in the **Roster** tab (and via `knox-add-roster-user`) |
| "Roster role" | Controls both **Knox capability rights** (`AuthPolicy`) and **path-based Jira ticket assignee scoring** |

## Demo Spine

**Enable external MCP in `admin.atlassian.com` → Load Sample Data / Seed Demo Project (Team & Permissions + MCP ticket/diff showcase graph) → Open Knox Roster → Search teammate by email/name & set role → Connect Cursor/Antigravity via `serverUrl`/`url` + OAuth → Call `knox-record-decision` → Refresh Knox Graph in Jira.**
