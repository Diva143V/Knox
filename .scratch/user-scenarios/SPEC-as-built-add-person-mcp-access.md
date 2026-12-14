# SPEC: As-built — Add person (email search) + MCP access via Forge

**Status:** as-built (documentation only — **not** `ready-for-agent`)  
**Skill:** `/to-spec`  
**Date:** 2026-12-14  
**Seams (existing only):** Jira assignable-user search + roster upsert (project page / Roster UI); `knox-add-roster-user` (Forge `rovo:mcp`); Atlassian OAuth + `mcp-remote` client connect

## Problem Statement

A project lead needs to bring another teammate into Knox so coding agents can use project memory and so ticket routing knows who owns which paths. Today that teammate must already exist as a Jira user. The lead finds them by typing an email (or name) into Knox Roster search, adds them with a roster role, and the teammate then signs in through Atlassian/Forge OAuth from their AI client to use Knox MCP tools. There is no Knox email invite and no separate “grant MCP” switch—MCP access comes from being a site user who completes OAuth against the installed Forge Rovo MCP server.

## Solution

As built today:

1. Open the Knox **Jira project page** (Forge custom UI) → **Roster**.
2. Search assignable Jira users by **name or email** (Jira REST assignable search; Knox does not store email).
3. Select the user, choose a **roster role** and optional **owned path** globs, then **Add** (`addRosterMember`).
4. Optionally the same registration is done by an agent via MCP tool **`knox-add-roster-user`** with `accountId`, `displayName`, `role`, and `ownedPaths`.
5. The teammate configures Cursor / Claude / Antigravity with the site’s Forge Rovo MCP URL (`mcp-remote` / native URL), completes **Atlassian OAuth**, and can call the Knox tool set (`knox-begin`, `knox-ask`, `knox-record-decision`, etc.).

Roster membership today primarily drives **ticket assignee affinity** (path + role scoring). It does **not** gate which MCP tools a caller may invoke.

## User Stories

1. As a project admin, I want to open Knox on a Jira project page, so that I can manage the Knox roster next to the project I care about.
2. As a project admin, I want to search Jira users by email, so that I can find an existing teammate without memorizing their accountId.
3. As a project admin, I want to search Jira users by display name, so that I can find people when I do not know their email.
4. As a project admin, I want search results limited to users assignable on this project, so that I do not add people who cannot receive Jira work.
5. As a project admin, I want to select one search hit and see their display name, so that I confirm I have the right person before adding them.
6. As a project admin, I want to assign a roster role of `contributor`, so that the person is a normal participant for routing.
7. As a project admin, I want to assign a roster role of `reviewer`, so that ticket routing can prefer them for review-oriented decisions.
8. As a project admin, I want to assign a roster role of `guardrail_owner`, so that ticket routing can prefer them for guardrail-kind work.
9. As a project admin, I want to assign a roster role of `doubt_resolver`, so that ticket routing can prefer them for open doubts.
10. As a project admin, I want to attach owned path globs when adding someone, so that create-ticket routing can prefer the owner of touched files.
11. As a project admin, I want to add a member with empty owned paths, so that they are still on the roster for role-based affinity.
12. As a project admin, I want a success toast after add, so that I know the roster write succeeded.
13. As a project admin, I want the roster list to refresh after add, so that the new member is visible immediately.
14. As a project admin, I want to remove a roster member, so that stale ownership does not skew ticket assignment.
15. As a project member who can use Knox UI, I want to add roster people the same way as an admin, so that onboarding is not blocked on a special Knox-only admin flag (today there is no AuthPolicy choke point on add).
16. As an AI coding agent operator, I want to call `knox-add-roster-user` with projectKey, accountId, displayName, role, and ownedPaths, so that I can register people without using the UI.
17. As an AI coding agent operator, I want unknown roster roles rejected on `knox-add-roster-user`, so that typos do not invent privileges.
18. As a new teammate, I want Knox MCP setup instructions in the product MCP view and SKILL.md, so that I know how to connect my client.
19. As a new teammate, I want to paste an MCP config for Cursor, so that my editor can list Knox tools.
20. As a new teammate, I want to paste an MCP config for Claude Desktop or Claude Code, so that I am not locked to one client.
21. As a new teammate, I want to paste an MCP config for Antigravity, so that Gemini-based agents can use Knox.
22. As a new teammate, I want to complete Atlassian OAuth when first connecting MCP, so that Forge knows who I am on writes.
23. As a new teammate, I want my Forge accountId used as actor context on MCP writes, so that audit trails attribute real people.
24. As a new teammate, I want to call `knox-begin` after OAuth, so that I get a session digest of guardrails, decisions, and doubts for the project.
25. As a new teammate, I want to call `knox-ask` after OAuth, so that I can answer architectural questions from stored decisions.
26. As a new teammate, I want to call `knox-context`, `knox-trace`, `knox-check-guardrails`, and `knox-check-diff`, so that I can read project memory and constraints from my agent.
27. As a new teammate, I want to call `knox-record-decision`, `knox-update`, `knox-handoff`, and related write tools after OAuth, so that my agent can persist work (subject to site/Forge permissions, not roster ACL today).
28. As a project admin, I want create-ticket to suggest assignees from roster role and owned paths, so that adding people by email search has an operational payoff beyond a directory listing.
29. As a project admin, I want to add someone who already has a Jira account on the site, so that “invite by email” means find-and-roster, not send-mail.
30. As a project admin, I want a clear error when search fails, so that I know Jira permissions or connectivity blocked the lookup.
31. As a project admin, I want a clear error when add fails, so that I can retry or fix the payload.
32. As a new teammate who is not assignable on the project, I want search not to return me, so that admins are steered toward people who can own Jira issues.
33. As a new teammate who cancels OAuth, I want MCP tools to remain unavailable until I finish sign-in, so that unauthenticated clients do not silently act as someone else.
34. As a security-conscious admin, I want to understand that roster membership does not by itself grant or deny MCP tools today, so that I do not confuse routing roles with an access-control list.
35. As a judge or demo narrator, I want a single as-built scenario for “add by email → MCP”, so that demos match the shipped Forge UI and Rovo MCP path.
36. As a maintainer, I want this scenario marked as-built and not ready-for-agent, so that agents do not treat it as a build ticket for AuthPolicy or email invites.
37. As a site operator, I want Knox Forge installed (`forge deploy` / `forge install`) before MCP onboarding, so that the Rovo MCP server exists for OAuth clients to hit.
38. As a new teammate, I want all documented Knox MCP tools discoverable after a successful connect, so that I am not missing catalog entries relative to the manifest.
39. As a project admin adding via MCP, I want accountId required, so that identity stays Jira-native rather than free-text email storage.
40. As a project admin, I want displayName stored on the roster row, so that UI lists stay readable without a live Jira lookup every time.

## Implementation Decisions

These decisions describe **current** behavior (already shipped), not work to build:

- Roster identity is Jira `accountId` plus `displayName` (and optional avatar). Email is only a **search query** into Jira assignable-user search; Knox does not persist email or send invites.
- Canonical roster roles are `guardrail_owner`, `doubt_resolver`, `reviewer`, and `contributor`. Role parsing rejects unknown values on the MCP action path.
- Owned paths are normalized path/glob strings used by assignee scoring when creating tickets from decisions/doubts.
- UI path: project page Roster → search → select → role + paths → `addRosterMember` resolver → roster engine upsert into Forge SQL roster storage.
- MCP path: `knox-add-roster-user` action → same roster engine upsert; response includes member summary markdown for the agent.
- MCP “access” for a person: Atlassian site user + OAuth to Forge `rovo:mcp` (`knox-rovo-mcp`) via client config (`mcp-remote` or native Forge MCP URL). Tool catalog is the installed action set (begin/context/guardrails/diff/waive/record/trace/ask/handoff/update/add-roster/create-ticket/import-ADR).
- Actor resolution on writes prefers Forge request context `accountId`, with payload `actor` as a fallback where required by the action schema.
- There is **no** AuthPolicy / CapabilityService choke point yet: roster roles are not an MCP ACL. Planned default-deny browse/roster matrix lives in authorization remediation specs, not this as-built scenario.

## Testing Decisions

- Good tests assert external behavior at public seams: resolvers and MCP actions return expected roster members and reject bad roles; they do not assert Forge SDK internals.
- Modules covered by prior art: roster engine + project page resolver handlers; `knox-add-roster-user` in actions tests; assignable search fakes in Jira adapter fakes.
- Prefer fixtures that supply `accountId` / `displayName` / `role` / `ownedPaths` rather than inventing email fields on `RosterMember`.
- This as-built document does not require new tests; it points agents and humans at existing roster and action tests as the source of truth for behavior.

## Out of Scope

- Implementing AuthPolicy, browse-gated reads, or roster-gated MCP tool access (see authorization remediation SPEC).
- Sending email invites or storing email on roster rows.
- Empty-roster bootstrap rules (`ADMINISTER_PROJECTS`) as a product change—document only that they are not this scenario’s shipped ACL.
- Live Forge deploy, site provisioning, or Cursor/Claude smoke against a tenant.
- UI copy or UX redesign beyond documenting today’s flow.
- `/to-tickets` and `/implement` follow-on for this document.

## Further Notes

**Honesty box**

| Expectation | Today |
| --- | --- |
| “Add people via email” | Search existing Jira users by email/name; no Knox invite email |
| “Give them MCP access” | Teammate OAuths to Forge Rovo MCP as a site user; not a roster ACL flip |
| “Login through Forge” | Atlassian OAuth on MCP connect; writes attribute Forge `accountId` when present |
| Roster role | Ticket routing / ownership affinity, not MCP authorization |

Demo spine for narrators: **Install Knox → Roster search by email → Add with role → Teammate MCP OAuth → `knox-ask` / `knox-create-ticket`.**
