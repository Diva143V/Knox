# Codegeist 2026 — Assignable Work Packets (2-Person Split)

**Branch:** `hackathon/codegeist-2026`  
**Master Plan:** [CODEGEIST_2026_IMPLEMENTATION_PLAN.md](./CODEGEIST_2026_IMPLEMENTATION_PLAN.md)  
**Target:** Apps for Software Teams + Best app with Atlassian MCP (`rovo:mcp`)  
**Deadline:** December 22, 2026 (12:00 PM PT) / December 23, 2026 (1:30 AM IST)

---

## Onboard Vision (Read First)

We are building **Knox for Atlassian Forge** (`forge-app/`): a **100% Forge-Hosted ("Runs on Atlassian")** app that brings Knox's Decision Intelligence into Jira, Rovo, and external MCP clients:
- **Decision Memory & Guardrails**: Store decisions, rationale, rejected alternatives, open doubts, touched files, and causal edges in **Forge SQL (`@forge/sql`)**.
- **Knox Roster (Add Users)**: Search real Atlassian Jira users (`/rest/api/3/user/assignable/search`) by `accountId` and register them with ownership roles (`guardrail_owner`, `doubt_resolver`, `reviewer`, `contributor`) + owned file patterns.
- **Ticket Creation & Assignment**: Create and assign real Jira tickets (`POST /rest/api/3/issue` via `api.asUser()`) pre-populated with decision rationale, rejected alternatives, and affected files—triggered explicitly from the Jira UI or `rovo:mcp` / `rovo:agent`.
- **Dual Rovo Agent + Atlassian MCP (`rovo:mcp`)**: One set of Forge `action` modules powers both the in-product Rovo teammate and external AI coding clients.

### Conflict-Free File Ownership
- **Person A (Platform, Domain & Adapters)** owns: `forge-app/src/domain/**`, `forge-app/src/adapters/**`, `forge-app/src/__tests__/fakes.ts`, domain tests.
- **Person B (Manifest, Rovo/MCP, UI Kit & Submission)** owns: `forge-app/manifest.yml`, `forge-app/src/actions/**`, `forge-app/src/resolvers/**`, `forge-app/src/frontend/**`, action/resolver tests.

### Execution Order
1. **Start immediately (Person A):** `T-A1` (unblocks everything else).
2. **Parallel Wave 1 (after `T-A1`):**
   - **Person A:** `T-A2`, `T-A3`, `T-A4`
   - **Person B:** `T-B1`
3. **Parallel Wave 2:**
   - **Person A:** `T-A5`
   - **Person B:** `T-B2`, `T-B3` → `T-B4`
4. **Joint Finish:** `T-B5` (Dev site deploy, `rovo:mcp` check, installation link, < 5 min YouTube demo).

---

## Person A Tickets — Platform, Domain & Adapters

### `T-A1`: Scaffold `forge-app/` Workspace, TypeScript Config, Domain Types & Port Interfaces
- **Assignee:** Person A
- **Blocked by:** None (Start immediately)
- **Owns:** `forge-app/package.json`, `forge-app/tsconfig.json`, `forge-app/vitest.config.ts`, `forge-app/src/domain/types.ts`, `forge-app/src/__tests__/fakes.ts`
- **What to build:** Initialize the `forge-app/` Node 22 + TypeScript + Vitest package with `@forge/api` (`^8.6.0`), `@forge/sql` (`^4.0.12`), `@forge/react` (`^12.6.1`), `@forge/resolver` (`^2.0.2`), and `@forge/bridge` (`^7.5.0`). Define domain types (`KnoxDecision`, `DecisionRelation`, `RosterMember`, `GuardrailCheckResult`, `CreateJiraIssueInput`, `CreatedJiraIssue`) and the three seam interfaces (`StoragePort`, `JiraPort`, `ConfluencePort`) plus in-memory fakes for tests.
- **Acceptance criteria:**
  - [ ] `pnpm --dir forge-app install` and `pnpm --dir forge-app test` run cleanly.
  - [ ] `src/domain/types.ts` has zero `@forge/*` imports.
  - [ ] `InMemoryStorageAdapter`, `FakeJiraAdapter`, and `FakeConfluenceAdapter` satisfy all three port interfaces.

### `T-A2`: Implement `ForgeSqlStorageAdapter` with Idempotent Migrations
- **Assignee:** Person A
- **Blocked by:** `T-A1`
- **Owns:** `forge-app/src/adapters/forgeSqlStorage.ts`
- **What to build:** Implement `StoragePort` on top of `@forge/sql` (`migrationRunner` for `v001_decisions`, `v002_relations`, `v003_roster`, plus an idempotent `ensureReady()` guard). Enforce referential integrity in code since Forge SQL omits `ON DELETE CASCADE`.
- **Acceptance criteria:**
  - [ ] `knox_decisions`, `knox_relations`, and `knox_roster` tables are created idempotently via `migrationRunner`.
  - [ ] All queries use parameterized `sql.prepare(...).bindParams(...)`.
  - [ ] Supports filtering by `projectKey`, `issueKey`, `isCurrent`, and `isResolved`.

### `T-A3`: Implement `DecisionEngine` & `GuardrailMatcher` Deep Modules
- **Assignee:** Person A
- **Blocked by:** `T-A1`
- **Owns:** `forge-app/src/domain/decisionEngine.ts`, `forge-app/src/domain/guardrailMatcher.ts`, `forge-app/src/__tests__/decisionEngine.test.ts`
- **What to build:** Implement `recordDecision` (including supersession and relation creation), `resolveDoubt`, `traceLineage` (BFS ancestors/descendants), `askProjectMemory` (grounded Q&A with citations), and `GuardrailMatcher.checkFiles` (matching `files` and `rejectedAlternatives` + surfacing open doubts).
- **Acceptance criteria:**
  - [ ] Superseding an earlier decision flips `isCurrent = false` and records a `supersedes` edge.
  - [ ] `checkFiles` detects overlapping file paths and rejected-alternative keywords, ranking blockers before warnings.
  - [ ] Full Vitest coverage passes using `InMemoryStorageAdapter`.

### `T-A4`: Implement `ForgeJiraAdapter` & `RosterEngine` (Add Users + Create/Assign Tickets)
- **Assignee:** Person A
- **Blocked by:** `T-A1`
- **Owns:** `forge-app/src/adapters/forgeJiraAdapter.ts`, `forge-app/src/domain/rosterEngine.ts`, `forge-app/src/__tests__/rosterAndTicket.test.ts`
- **What to build:** Implement `ForgeJiraAdapter` using `@forge/api` (`api.asUser()`): `searchAssignableUsers` (`/rest/api/3/user/assignable/search`), `getProjectDetails`, `createAndAssignIssue` (`POST /rest/api/3/issue` with Atlassian Document Format body containing Rationale, Rejected Alternatives, and Affected Files + `assignee: { id }`), and `addIssueComment`. Build `RosterEngine` for adding/removing Roster users, matching best assignee by role & `ownedPaths`, and drafting/creating Jira tickets.
- **Acceptance criteria:**
  - [ ] `resolveBestAssignee` matches `guardrail_owner` / `doubt_resolver` by `ownedPaths` with clean fallback.
  - [ ] `draftAndCreateTicket` formats ADF description and passes `assigneeAccountId` to `JiraPort.createAndAssignIssue`.
  - [ ] Unit tests verify user routing and ADF payload creation via `FakeJiraAdapter`.

### `T-A5`: Implement `ForgeConfluenceAdapter` & Codegeist Demo Seeder
- **Assignee:** Person A
- **Blocked by:** `T-A2`, `T-A3`, `T-A4`
- **Owns:** `forge-app/src/adapters/forgeConfluenceAdapter.ts`, seed helper in `forge-app/src/domain/decisionEngine.ts`
- **What to build:** Implement `ForgeConfluenceAdapter` (`/wiki/api/v2/pages/{id}`) to import Confluence ADR pages as `KnoxDecision` nodes, plus an idempotent `seedDemoProject(projectKey)` helper that creates a realistic 6-node decision graph + open doubts + causal links for judging demos.
- **Acceptance criteria:**
  - [ ] Importing a Confluence ADR page stores `confluencePageId` and extracts title/rationale into `knox_decisions`.
  - [ ] `seedDemoProject` is idempotent and populates rich demo data in one click.

---

## Person B Tickets — Manifest, Rovo/MCP, Jira UI Kit & Submission

### `T-B1`: Author `manifest.yml` (`rovo:mcp`, `rovo:agent`, `jira:*`, `sql`, Scopes) & Lifecycle Trigger
- **Assignee:** Person B
- **Blocked by:** `T-A1`
- **Owns:** `forge-app/manifest.yml`, `forge-app/src/resolvers/triggerHandler.ts`
- **What to build:** Create `manifest.yml` (`nodejs22.x`, `app.rovo` discovery metadata, `sql`, `jira:issuePanel`, `jira:projectPage`, `rovo:agent`, `rovo:mcp`, all 7 `action` definitions with typed `inputs`, `trigger` for `avi:forge:installed:app` / `avi:forge:upgraded:app`, and scoped permissions) plus `triggerHandler.ts` calling `storage.ensureReady()`.
- **Acceptance criteria:**
  - [ ] `forge lint` passes with zero manifest or `app.rovo` metadata errors.
  - [ ] Every action shared between `rovo:mcp` and `rovo:agent` defines `title`, `type`, `required`, and `description` on all inputs.

### `T-B2`: Implement Rovo Agent & MCP Action Handlers (`src/actions/`)
- **Assignee:** Person B
- **Blocked by:** `T-A3`, `T-A4`, `T-B1`
- **Owns:** `forge-app/src/actions/index.ts`, `forge-app/src/actions/schemas.ts`, `forge-app/src/__tests__/actionsAndResolvers.test.ts`
- **What to build:** Implement thin action adapters for all 7 Forge actions (`knox-record-decision`, `knox-check-guardrails`, `knox-ask`, `knox-trace`, `knox-add-roster-user`, `knox-create-ticket`, `knox-import-confluence-adr`) delegating to `DecisionEngine`, `GuardrailMatcher`, `RosterEngine`, and `ConfluencePort`.
- **Acceptance criteria:**
  - [ ] Both Rovo Agent and external `rovo:mcp` clients invoke the same handlers and get structured Markdown + IDs/keys back.
  - [ ] `knox-create-ticket` creates & assigns a real Jira issue and links it back to the source Knox decision.
  - [ ] Unit tests verify all 7 action handlers using in-memory fakes.

### `T-B3`: Build Jira Project Page (`jira:projectPage`) — Decisions, Roster (Add User) & Ticket Creator
- **Assignee:** Person B
- **Blocked by:** `T-A4`, `T-B1`
- **Owns:** `forge-app/src/resolvers/projectPageResolver.ts`, `forge-app/src/frontend/projectPage.tsx`, `forge-app/src/frontend/components/**`
- **What to build:** Build the `@forge/react` UI Kit Project Page with three tabs:
  1. **Decisions & Lineage**: Browse decisions/rationale/rejected alternatives, trace ancestors/descendants, import Confluence ADR by page ID, and click **Seed Demo Data**.
  2. **Knox Roster (Add Users)**: Search assignable Jira users by name/email, choose role (`guardrail_owner`, `doubt_resolver`, `reviewer`, `contributor`) and owned file patterns, add/remove Roster members.
  3. **Create & Assign Ticket**: Draft a Jira ticket from any decision/doubt with auto-suggested Roster assignee (editable) and create it live in Jira.
- **Acceptance criteria:**
  - [ ] Searching and adding a Jira user persists them in `knox_roster` and displays them in the Roster table.
  - [ ] Creating a ticket creates & assigns a real `KEY-123` Jira issue and shows a clickable link to it.

### `T-B4`: Build Jira Issue Panel (`jira:issuePanel`) — Issue Decisions, Guardrail Alerts & Quick Follow-Up
- **Assignee:** Person B
- **Blocked by:** `T-A3`, `T-A4`, `T-B3`
- **Owns:** `forge-app/src/resolvers/issuePanelResolver.ts`, `forge-app/src/frontend/issuePanel.tsx`
- **What to build:** Build the `@forge/react` UI Kit Issue Panel scoped to the current Jira issue: displays linked decisions, rationale, rejected alternatives, active guardrail findings (`checkFiles`), open doubts with inline **Resolve Doubt**, and a **Create & Assign Follow-up Ticket** action.
- **Acceptance criteria:**
  - [ ] Opening any Jira issue displays linked decisions, open doubts, and guardrail warnings.
  - [ ] Resolving a doubt updates `isResolved = true` with the resolution note; creating a follow-up ticket assigns the matched Roster owner and links the new issue.

### `T-B5`: Provision Atlassian Dev Site, End-to-End Verification & Devpost Package
- **Assignee:** Person B (with Person A verifying domain/MCP tests)
- **Blocked by:** `T-A5`, `T-B2`, `T-B4`
- **Owns:** Forge deployment, shareable installation link, Devpost demo video & submission
- **What to build:** Install `@forge/cli`, run `forge login`, `forge site provision`, `forge register`, `forge deploy`, and `forge install`. Verify live `jira:projectPage`, `jira:issuePanel`, `rovo:agent`, and external MCP client connection (`rovo:mcp`), generate the Forge distribution installation link, and record the **< 5 min YouTube demo video**.
- **Acceptance criteria:**
  - [ ] `forge lint` passes cleanly; fresh install via the shareable Forge installation link works end-to-end.
  - [ ] Demo video (< 5 min) proves user addition, decision recording, guardrail check, Rovo/MCP interaction, and live Jira ticket creation & assignment.
