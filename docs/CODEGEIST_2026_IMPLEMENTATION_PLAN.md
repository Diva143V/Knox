# Knox for Atlassian Forge — Codegeist 2026 Implementation Plan

## Goal Description

### Onboard Vision: What We Are Building
**Knox for Atlassian Forge** brings Knox's **Decision Intelligence** directly into Atlassian Jira, Rovo, and external AI coding agents (Antigravity, Claude Desktop, Cursor) under the Codegeist 2026 theme: **"Build with context. Ship with confidence."**

Engineering teams lose critical *why* context between AI coding sessions, Jira tickets, and code reviews—leading to repeated rejected designs, forgotten open doubts, and unowned guardrails. **Knox for Atlassian Forge** solves this inside a **100% Forge-Hosted ("Runs on Atlassian")** app (`forge-app/`):

1. **Decision Memory & Guardrails in Jira**: Every Jira issue and project stores structured Knox decisions—**rationale**, **rejected alternatives**, **open doubts**, **touched files/symbols**, and **causal edges** (`depends_on`, `implements`, `verifies`, `resolves`, `contradicts`).
2. **Project Roster (Add/Manage Real Jira Users)**: Admins/leads search real Atlassian workspace users via Jira's assignable-user API, add them to the project's **Knox Roster** with ownership roles (`Guardrail Owner`, `Doubt Resolver`, `Reviewer`, `Contributor`) and file/tag ownership patterns.
3. **One-Click & Agent-Driven Ticket Creation + Assignment**: When a developer or Rovo agent detects an unresolved doubt, a guardrail violation, or a decision follow-up, Knox creates and auto-assigns a real **Jira ticket** (pre-populated with decision rationale, rejected alternatives, affected files, and the matched Roster owner's `accountId`).
4. **Dual Rovo Agent + Atlassian MCP (`rovo:mcp`) Surface**: A single set of Forge `action` modules powers both an in-product **Rovo Agent** (`rovo:agent`) and an external **Atlassian MCP Server** (`rovo:mcp`), letting external coding agents record decisions, check guardrails, ask grounded project questions, and create/assign Jira tickets from the IDE.
5. **Lightweight Confluence ADR Sync**: Imports or links Confluence Architecture Decision Records (ADRs) into the project's Knox decision graph.

### Hackathon Alignment
- **Submission Deadline**: December 22, 2026 (12:00 PM PT) / December 23, 2026 (1:30 AM IST)
- **Main Category**: **Apps for Software Teams**
- **Primary Stackable Bonus Track**: **Best app with Atlassian MCP (`rovo:mcp`)** (also leverages `rovo:agent` via shared `action` modules)
- **Branch**: `hackathon/codegeist-2026` (new `forge-app/` workspace package; existing Rust/Tauri `src/` and `ui/` remain untouched unless a CLI export helper is added later)

---

## Confirmed Design Decisions

1. **UI Rendering (`@forge/react` Forge UI Kit)**: Confirmed native Forge UI Kit for both `jira:issuePanel` and `jira:projectPage` behind typed resolver seams.
2. **Forge SQL (`@forge/sql`) + Idempotent Migrations**: Uses `migrationRunner` wired to lifecycle triggers and an idempotent `ensureMigrated()` guard; referential integrity is enforced inside `ForgeSqlStorageAdapter` (since Forge SQL omits `ON DELETE CASCADE`).
3. **Ticket Creation Safety Policy**: Guardrail violations and open doubts propose draft tickets and create/assign real Jira issues via `api.asUser()` upon explicit user click or explicit `knox-create-ticket` Rovo/MCP action invocation.

---

## Architecture & Codebase Design (`/codebase-design`)

Following `/codebase-design` principles, the Forge app is structured around **deep modules** placed at clean **seams**, so both developers and tests exercise rich behavior through small **interfaces** and swappable **adapters**.

```mermaid
flowchart TB
  subgraph Surfaces["Thin Entrypoint Adapters (manifest.yml)"]
    UI["UI Kit Resolvers<br/>(jira:issuePanel, jira:projectPage)"]
    Rovo["Rovo Agent & MCP<br/>(rovo:agent, rovo:mcp -> action)"]
    Trig["Lifecycle / Triggers<br/>(migration + issue sync)"]
  end

  subgraph Core["Deep Domain Modules (Pure TS, Testable without Forge)"]
    DE["DecisionEngine Module<br/>(record, link, resolve doubt, ask, trace)"]
    GM["GuardrailMatcher Module<br/>(file/symbol/rejected-alt violation detection)"]
    RE["RosterEngine Module<br/>(role matching, owner routing, ticket payload synthesis)"]
  end

  subgraph Seams["Port Interfaces (Seams)"]
    SP["StoragePort Interface"]
    JP["JiraPort Interface"]
    CP["ConfluencePort Interface"]
  end

  subgraph Adapters["Concrete Adapters"]
    FSQL["ForgeSqlAdapter (@forge/sql + KVS)"]
    FJA["ForgeJiraAdapter (@forge/api asUser/asApp)"]
    FCA["ForgeConfluenceAdapter (@forge/api)"]
    Fake["InMemoryFakeAdapters (Vitest unit tests)"]
  end

  UI --> DE & RE & GM
  Rovo --> DE & RE & GM
  Trig --> FSQL & DE
  DE --> SP
  GM --> SP
  RE --> SP & JP
  SP -.-> FSQL & Fake
  JP -.-> FJA & Fake
  CP -.-> FCA & Fake
```

### Deep-Module Contracts (Avoid Shallow Pass-Throughs)
1. **`DecisionEngine` (Module)**: Hides UUID generation, deduplication, supersession (`is_current`), causal edge traversal (`depends_on`, `implements`, `verifies`, `resolves`, `contradicts`), and grounded Q&A context assembly behind 6 typed methods (`recordDecision`, `resolveDoubt`, `traceLineage`, `askProjectMemory`, `listProjectDecisions`, `seedDemoProject`).
2. **`GuardrailMatcher` (Module)**: Compiles active decisions' `rejected_alternatives`, `files`, and `tags` into ranked violation checks (`checkFiles(projectKey, files, intent)`), returning structured violation evidence and suggested owner hints.
3. **`RosterEngine` (Module)**: Owns project member registration (`addRosterMember`, `removeRosterMember`, `listRosterMembers`), assignable-user lookup delegation, file-pattern/role routing (`resolveBestAssignee(projectKey, files, kind)`), and rich ADF/Markdown Jira ticket payload synthesis (`draftAndCreateTicket(...)`).
4. **`StoragePort` / `JiraPort` / `ConfluencePort` (Seams)**: Two real adapters exist for each critical seam (**Forge runtime adapter** using `@forge/sql` / `@forge/api` + **In-Memory Fake adapter** for fast Vitest unit tests), satisfying *"two adapters means a real seam"*.

---

## Directory Layout & Core Specifications

### `forge-app/` Package Layout (Clean 2-Person Ownership)

```text
forge-app/
├── manifest.yml                       # Shared (owned by Person B, reviewed by Person A)
├── package.json                       # Shared workspace manifest (pnpm + vitest + @forge/*)
├── tsconfig.json
└── src/
    ├── domain/                        # [Person A] Pure deep modules + Port interfaces
    │   ├── types.ts                   # KnoxDecision, DecisionRelation, RosterMember, TicketDraft, Ports
    │   ├── decisionEngine.ts          # Record, doubt resolution, lineage trace, grounded ask, seed
    │   ├── guardrailMatcher.ts        # Rejected-alternative & open-doubt guardrail checker
    │   └── rosterEngine.ts            # Roster roles, file-glob owner routing, ticket drafting
    ├── adapters/                      # [Person A] Forge platform adapters
    │   ├── forgeSqlStorage.ts         # @forge/sql migrations + StoragePort implementation
    │   ├── forgeJiraAdapter.ts        # @forge/api Jira v3 user search & issue create/assign
    │   └── forgeConfluenceAdapter.ts  # @forge/api Confluence v2 ADR page reader
    ├── actions/                       # [Person B] Forge rovo:mcp + rovo:agent action handlers
    │   ├── index.ts                   # Thin adapter translating Forge action inputs -> Domain modules
    │   └── schemas.ts                 # Shared response formatting for Rovo + external MCP clients
    ├── resolvers/                     # [Person B] UI Kit resolver & lifecycle trigger handlers
    │   ├── issuePanelResolver.ts      # Issue-scoped decisions, doubts, guardrails, quick ticket
    │   ├── projectPageResolver.ts     # Project graph summary, roster CRUD, demo seeder, ADR import
    │   └── triggerHandler.ts          # App install/upgrade migration + issue link sync
    ├── frontend/                      # [Person B] @forge/react UI Kit views
    │   ├── issuePanel.tsx             # Issue context, guardrail alerts, create/assign follow-up
    │   ├── projectPage.tsx            # Decisions Explorer, Roster (Add Jira User), Ticket Creator
    │   └── components/                # Shared UI Kit badges, UserPicker, TicketCreatorForm
    └── __tests__/                     # [Person A + Person B] Vitest tests via InMemory fakes
        ├── fakes.ts                   # [Person A] InMemoryStorageAdapter + FakeJiraAdapter
        ├── decisionEngine.test.ts     # [Person A]
        ├── rosterAndTicket.test.ts    # [Person A]
        └── actionsAndResolvers.test.ts# [Person B]
```

### Forge SQL Schema (`forgeSqlStorage.ts` via `migrationRunner`)

```sql
-- v001_decisions: Mirrors KnoxAction core fields (no ON DELETE CASCADE per Forge SQL limits)
CREATE TABLE IF NOT EXISTS knox_decisions (
  id VARCHAR(64) PRIMARY KEY,
  project_key VARCHAR(32) NOT NULL,
  issue_key VARCHAR(32) NULL,
  actor VARCHAR(128) NOT NULL,
  kind VARCHAR(32) NOT NULL, -- decide | doubt | guardrail | note
  summary VARCHAR(500) NOT NULL,
  rationale TEXT NULL,
  rejected_alternatives_json TEXT NOT NULL,
  files_json TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  is_current TINYINT(1) NOT NULL DEFAULT 1,
  is_resolved TINYINT(1) NOT NULL DEFAULT 1,
  resolution_note TEXT NULL,
  confluence_page_id VARCHAR(64) NULL,
  created_at VARCHAR(40) NOT NULL
);

-- v002_relations: Directional causal graph edges
CREATE TABLE IF NOT EXISTS knox_relations (
  id VARCHAR(64) PRIMARY KEY,
  project_key VARCHAR(32) NOT NULL,
  source_id VARCHAR(64) NOT NULL,
  target_id VARCHAR(64) NOT NULL,
  relation_type VARCHAR(32) NOT NULL -- depends_on | implements | verifies | resolves | contradicts | supersedes
);

-- v003_roster: Real Jira users (accountId) registered in Knox project roster
CREATE TABLE IF NOT EXISTS knox_roster (
  project_key VARCHAR(32) NOT NULL,
  account_id VARCHAR(128) NOT NULL,
  display_name VARCHAR(255) NOT NULL,
  avatar_url VARCHAR(512) NULL,
  role VARCHAR(64) NOT NULL, -- guardrail_owner | doubt_resolver | reviewer | contributor
  owned_paths_json TEXT NOT NULL,
  added_at VARCHAR(40) NOT NULL,
  PRIMARY KEY (project_key, account_id)
);
```

---

## 2-Person Work Division (Tracer-Bullet Tickets)

### Ownership Split & Conflict Avoidance
- **Person A ("Core Engine & Forge Platform")**: Owns `forge-app/src/domain/**`, `forge-app/src/adapters/**`, and `forge-app/src/__tests__/fakes.ts` + domain tests. Zero UI or `manifest.yml` action schema edits.
- **Person B ("Rovo/MCP, Jira UI Kit & Submission")**: Owns `forge-app/manifest.yml`, `forge-app/src/actions/**`, `forge-app/src/resolvers/**`, `forge-app/src/frontend/**`, and integration/action tests.

```mermaid
flowchart LR
  A1["T-A1: Scaffold forge-app & Domain Ports"] --> A2["T-A2: Forge SQL StorageAdapter"]
  A1 --> A3["T-A3: DecisionEngine & GuardrailMatcher"]
  A1 --> A4["T-A4: JiraAdapter & RosterEngine"]
  A2 & A3 & A4 --> A5["T-A5: Confluence ADR Adapter & Demo Seeder"]

  A1 --> B1["T-B1: manifest.yml + rovo:mcp & rovo:agent Actions"]
  A3 & B1 --> B2["T-B2: Rovo/MCP Action Handlers (record, check, ask, trace)"]
  A4 & B1 --> B3["T-B3: Jira Project Page (Graph, Roster Add User, Ticket Creator)"]
  A3 & A4 & B3 --> B4["T-B4: Jira Issue Panel (Guardrails, Doubts, 1-Click Ticket)"]
  A5 & B2 & B4 --> B5["T-B5: Dev Site Deploy, E2E Verification & Demo Recording"]
```

### Person A Tickets (Platform, Domain & Adapters)

#### `T-A1`: Scaffold `forge-app/` Workspace, TypeScript Config, Domain Types & Port Interfaces
- **Owner**: Person A | **Blocked by**: None (Start immediately)
- **What to build**: Initialize `forge-app/` (`package.json`, `tsconfig.json`, Vitest, `@forge/api`, `@forge/sql`, `@forge/react`, `@forge/bridge`, `@forge/resolver`) and define `src/domain/types.ts` (`KnoxDecision`, `DecisionRelation`, `RosterMember`, `TicketDraft`, `StoragePort`, `JiraPort`, `ConfluencePort`) plus in-memory fakes in `src/__tests__/fakes.ts`.
- **Acceptance criteria**:
  - [ ] `pnpm --dir forge-app test` runs Vitest cleanly.
  - [ ] `StoragePort`, `JiraPort`, and `ConfluencePort` interfaces compile with zero `@forge/*` imports inside `src/domain/`.

#### `T-A2`: Implement `ForgeSqlStorageAdapter` with Idempotent Migrations
- **Owner**: Person A | **Blocked by**: `T-A1`
- **What to build**: Implement `src/adapters/forgeSqlStorage.ts` using `@forge/sql` (`migrationRunner` for `knox_decisions`, `knox_relations`, `knox_roster`, plus an idempotent `ensureMigrated()` guard) satisfying `StoragePort`, with KVS fallback/cache for project settings.
- **Acceptance criteria**:
  - [ ] Migrations `v001_decisions`, `v002_relations`, `v003_roster` execute idempotently via `migrationRunner`.
  - [ ] Queries filter by `project_key`, `issue_key`, `is_current`, and `is_resolved` using parameterized `sql.prepare(...).bindParams(...)`.

#### `T-A3`: Implement `DecisionEngine` & `GuardrailMatcher` Deep Modules
- **Owner**: Person A | **Blocked by**: `T-A1`
- **What to build**: Implement `recordDecision`, `resolveDoubt`, `traceLineage` (BFS ancestors/descendants over `knox_relations`), `askProjectMemory` (keyword/file/tag grounded retrieval with citations), and `GuardrailMatcher.checkFiles` (matching `rejected_alternatives`, affected `files`, and open doubts) with full unit tests against `InMemoryStorageAdapter`.
- **Acceptance criteria**:
  - [ ] Superseding a decision sets `is_current = false` on the old decision and records a `supersedes` relation.
  - [ ] `checkFiles` detects overlapping `files` and `rejected_alternatives` phrases and ranks open doubts first.
  - [ ] Unit tests pass in Vitest without any Forge runtime.

#### `T-A4`: Implement `ForgeJiraAdapter` & `RosterEngine` (Add Users + Create/Assign Tickets)
- **Owner**: Person A | **Blocked by**: `T-A1`
- **What to build**: Implement `src/adapters/forgeJiraAdapter.ts` (`searchAssignableUsers`, `getProjectDetails`, `createAndAssignIssue` with ADF payload, `addIssueComment` via `api.asUser()`) and `src/domain/rosterEngine.ts` (add/remove/list Roster members, path-glob & role matching for `resolveBestAssignee`, and `draftAndCreateTicket`).
- **Acceptance criteria**:
  - [ ] `resolveBestAssignee` prefers a `guardrail_owner` or `doubt_resolver` whose `owned_paths` match the target files, falling back cleanly if none match.
  - [ ] `draftAndCreateTicket` formats ADF description with rationale, rejected alternatives, and source decision ID, then calls `JiraPort.createAndAssignIssue` with the resolved `accountId`.
  - [ ] Unit tests verify user routing and ADF ticket payload generation using `FakeJiraAdapter`.

#### `T-A5`: Implement `ForgeConfluenceAdapter` & Codegeist Demo Seeder
- **Owner**: Person A | **Blocked by**: `T-A2`, `T-A3`, `T-A4`
- **What to build**: Implement `src/adapters/forgeConfluenceAdapter.ts` to read Confluence pages via `/wiki/api/v2/pages/{id}` and map ADR sections into `KnoxDecision` records, plus `seedDemoProject` to populate realistic decisions, doubts, rejected alternatives, causal links, and roster members for judging/demo.
- **Acceptance criteria**:
  - [ ] Importing a Confluence ADR page creates a linked `KnoxDecision` storing `confluence_page_id`.
  - [ ] Seeding a project is idempotent and creates a rich 6-node decision graph ready for the 5-minute demo.

---

### Person B Tickets (Manifest, Rovo MCP/Agent, Jira UI Kit & Submission)

#### `T-B1`: Author `manifest.yml` (`rovo:mcp`, `rovo:agent`, `jira:*`, `sql`, Scopes) & Lifecycle Trigger
- **Owner**: Person B | **Blocked by**: `T-A1`
- **What to build**: Create `forge-app/manifest.yml` declaring `app.rovo` discovery metadata, `sql`, `jira:issuePanel`, `jira:projectPage`, `rovo:agent`, `rovo:mcp`, `action` schemas, `trigger` (`avi:forge:installed:app`, `avi:forge:upgraded:app`), and minimal `permissions.scopes`, plus `src/resolvers/triggerHandler.ts` running `ensureMigrated()`.
- **Acceptance criteria**:
  - [ ] `forge lint` passes with zero manifest errors or missing `app.rovo` fields.
  - [ ] Every action in `rovo:mcp` and `rovo:agent` has explicit `title`, `type`, `required`, and `description` inputs.

#### `T-B2`: Implement Rovo Agent & MCP Action Handlers (`src/actions/`)
- **Owner**: Person B | **Blocked by**: `T-A3`, `T-A4`, `T-B1`
- **What to build**: Implement thin action adapters in `src/actions/index.ts` for all 7 Forge actions (`knox-record-decision`, `knox-check-guardrails`, `knox-ask`, `knox-trace`, `knox-add-roster-user`, `knox-create-ticket`, `knox-import-confluence-adr`), formatting concise structured JSON/Markdown responses for both Rovo chat and external MCP clients.
- **Acceptance criteria**:
  - [ ] External MCP clients and Rovo Studio invoke the exact same `action` handlers and receive deterministic responses with decision IDs / Jira issue keys.
  - [ ] `knox-create-ticket` creates and assigns a real Jira issue and records an `implements` / `resolves` link back to the source Knox decision.

#### `T-B3`: Build Jira Project Page (`jira:projectPage`) — Decisions, Roster (Add User) & Ticket Creator
- **Owner**: Person B | **Blocked by**: `T-A4`, `T-B1`
- **What to build**: Implement `src/resolvers/projectPageResolver.ts` and `src/frontend/projectPage.tsx` (`@forge/react`) with three tabs: (1) **Decision Graph & Timeline** (decisions, rationale, rejected alternatives, lineage view, Confluence ADR import, "Seed Demo Data"), (2) **Knox Roster** (search assignable Jira users by name/email, pick role & owned file paths, add/remove member), and (3) **Create & Assign Ticket** (create a Jira ticket directly from any decision/doubt with auto-suggested Roster assignee).
- **Acceptance criteria**:
  - [ ] Users can search real Jira project users, add them to the Knox Roster with a role + path patterns, and remove them.
  - [ ] Users can create a Jira ticket from a decision/doubt, pick or accept the auto-routed assignee, and immediately open the created `KEY-123` ticket.

#### `T-B4`: Build Jira Issue Panel (`jira:issuePanel`) — Issue Decisions, Guardrail Alerts & Quick Follow-Up
- **Owner**: Person B | **Blocked by**: `T-A3`, `T-A4`, `T-B3`
- **What to build**: Implement `src/resolvers/issuePanelResolver.ts` and `src/frontend/issuePanel.tsx` (`@forge/react`) scoped to the active Jira issue: shows linked Knox decisions/rationale, active guardrail warnings (`checkFiles`), open doubts (with inline **Resolve Doubt** form), and a **1-Click Create & Assign Follow-up Ticket** button.
- **Acceptance criteria**:
  - [ ] Opening any Jira issue displays linked decisions/doubts and guardrail warnings for referenced files.
  - [ ] Clicking **Create Follow-up Ticket** creates a linked Jira issue assigned to the matched Roster owner and links it in Knox.

#### `T-B5`: Provision Atlassian Dev Site, End-to-End Verification & Devpost Package
- **Owner**: Person B (with Person A verifying domain/MCP tests) | **Blocked by**: `T-A5`, `T-B2`, `T-B4`
- **What to build**: Install `@forge/cli`, run `forge register` + `forge deploy` + `forge install` onto a provisioned Atlassian dev site (`forge site provision`), test external MCP client connection (`rovo:mcp`), generate the Forge distribution **installation link**, and record the **< 5 min YouTube demo video** covering: Problem → Roster Add User → Record Decision & Guardrail Check → Rovo/MCP Ticket Creation & Assignment → Issue Panel Resolution.
- **Acceptance criteria**:
  - [ ] Fresh `forge install` from the shareable installation link works cleanly with demo seeding.
  - [ ] Rovo Agent, external MCP client (`rovo:mcp`), Project Page, and Issue Panel all pass end-to-end live verification.

---

## Verification Plan

### Automated Tests (Run Locally Before Deploy)
```powershell
pnpm --dir forge-app test        # Vitest unit tests (DecisionEngine, GuardrailMatcher, RosterEngine, Action adapters)
pnpm --dir forge-app typecheck   # tsc --noEmit
pnpm --dir forge-app lint        # forge lint (once @forge/cli is installed)
```

### Manual Verification (On Provisioned Atlassian Dev Site)
1. **Install & Migrate**: `forge deploy` -> `forge install` on Jira + Confluence dev site; confirm `knox_decisions`, `knox_relations`, `knox_roster` tables exist.
2. **Add User to Roster**: Open **Knox Decisions & Roster** (`jira:projectPage`) -> search an assignable Jira user -> add as `guardrail_owner` for `src/storage/*`.
3. **Record & Guardrail Check**: Seed or record a decision with rejected alternative `"Raw SQL outside storage"` -> trigger `knox-check-guardrails` via Rovo Agent or external MCP client.
4. **Create & Assign Ticket**: Trigger **Create & Assign Ticket** from both the UI Panel and `rovo:mcp` (`knox-create-ticket`) -> verify the new Jira issue exists in Jira, is assigned to the Roster user's `accountId`, and contains the decision rationale & rejected alternatives in its description.
5. **Confluence ADR Import**: Import a Confluence ADR page ID and verify it appears as a linked decision node.
