# Codegeist 2026 — Full `main` Parity Gap Analysis & 2-Person Tickets

**Branch:** `hackathon/codegeist-2026`  
**Base Foundation:** `T-A1`–`T-A5` and `T-B1`–`T-B4` (already implemented in `forge-app/`)  
**Scope:** Bring 100% of applicable `main` (`src/` + `ui/src/`) capabilities into `forge-app/` (`Forge SQL`, `Domain`, `Rovo/MCP`, `Resolvers`, and `Custom UI`).

---

## 1. Complete Disposition Table

### A. Data & Storage (`src/storage/` → `forge-app/src/adapters/forgeSqlStorage.ts`)

| `main` Module / Capability | Status | Exact Location / Reason | Ticket |
|---|---|---|---|
| Core decisions (`actions`, `action_files`, `action_tags`) + `is_current`, `is_resolved`, `resolution_note` | `ALREADY_IN_FORGE` | `forgeSqlStorage.ts` (`knox_decisions`), `DecisionEngine` | — |
| Directional edges (`action_relations`, `supersedes`, `resolves`, etc.) | `ALREADY_IN_FORGE` | `forgeSqlStorage.ts` (`knox_relations`), `DecisionEngine.traceLineage` | — |
| Project Roster (`knox_roster` with Jira `accountId`, `role`, `owned_paths_json`) | `ALREADY_IN_FORGE` | `forgeSqlStorage.ts` (`knox_roster`), `RosterEngine` | — |
| Missing `KnoxAction` V2/V3 fields: `symbols`, `context_summary`, `significance` (`major`/`minor`), `confidence`, `commit_sha`, `session_id`, `seen_count`, `dedupe_key` | `MISSING_TO_IMPLEMENT` | Needed by Graph cards, Inspector, Edit modal, Query facets, & Dedupe | **`T-A6`** |
| Write-time deduplication (`dedupe_key` + `seen_count`) & contradiction edge detection (`contradicts`) | `MISSING_TO_IMPLEMENT` | `src/storage/record.rs` (`find_dedupe_candidate_conn`, `check_and_persist_contradictions_conn`) | **`T-A6`** |
| Decision update (`update_action`) & `knox_sessions` lifecycle (`start_session`, `end_session`, `list_recent_sessions`) | `MISSING_TO_IMPLEMENT` | `src/storage/nodes.rs` (`update_action`), `src/storage/sessions.rs` | **`T-A6`** |
| Full `QueryFilter` parity: text search, `file`, `actor`, `since` timestamp, `symbols`, `tags`, `significance`, `cursor` pagination, and `StatusReport` aggregates | `MISSING_TO_IMPLEMENT` | `src/storage/queries.rs` (`query_actions`, `search_actions`, `get_status_report`) | **`T-A6`** |
| Guardrail waivers (`waived_by`, `waive_reason`, `issue_key` scope) & framework guardrail presets | `MISSING_TO_IMPLEMENT` | Cloud upgrade for `guardrail_rules` + `GuardrailMatcher` | **`T-A7`** |
| Telemetry (`query_log`, `empty_reason` diagnostics) | `MISSING_TO_IMPLEMENT` | `src/storage/telemetry.rs` (lightweight metrics for Stats/Dashboard) | **`T-A6`** |
| Local SQLite (`WAL`, `VACUUM`, `FTS5` virtual table, stray `.knox` DB consolidation, local `embeddings` BLOBs, `idempotency_keys`, `action_deltas` raw hunks) | `DESKTOP_ONLY_SKIP` | Forge SQL runs managed TiDB-MySQL (`LIKE`/token search replaces FTS5; no local `.db` files) | — |

---

### B. Domain Logic (`src/commands/`, `src/ingest/`, `src/graph/`, `src/retrieval/` → `forge-app/src/domain/`)

| `main` Module / Capability | Status | Exact Location / Reason | Ticket |
|---|---|---|---|
| `cmd_record` (basic), `cmd_resolve_doubt`, `cmd_trace` (BFS), `cmd_check_guardrails`, `cmd_ask` (keyword), `cmd_init` (`seedDemoProject`), Confluence ADR import | `ALREADY_IN_FORGE` | `decisionEngine.ts`, `guardrailMatcher.ts`, `rosterEngine.ts`, `ticketLink.ts` | — |
| `cmd_update` / `update_action` + `supersedesId` UI/action flow & `deleteDecision` exposure | `MISSING_TO_IMPLEMENT` | `src/commands/update.rs`, `src/storage/nodes.rs::update_action` | **`T-A7`** |
| `cmd_begin` + `cmd_handoff` + `cmd_context` (token-budgeted `pack_actions` prioritizing `decide` & open `doubt`s) | `MISSING_TO_IMPLEMENT` | `src/commands/begin.rs`, `handoff.rs`, `context.rs`, `src/retrieval/pack.rs` | **`T-A8`** |
| `rank_actions` multi-factor scoring (exact file +1.0, prefix +0.4, symbol +0.8, query terms, open doubt +0.3, graph proximity, recency decay) | `MISSING_TO_IMPLEMENT` | `src/retrieval/rank.rs` (upgrades `DecisionEngine.askProjectMemory`) | **`T-A8`** |
| Universal Transcript & Log Parser (`Antigravity`, `Claude`, `Cursor`, `ChatGPT/OpenAI`, `Git log`, `Generic JSON/Markdown/Text` + `ActionGrouper` + `rules.rs` R01–R10) | `MISSING_TO_IMPLEMENT` | `src/ingest/` (`pipeline.rs`, `action_group.rs`, `rules.rs`, `summary.rs`) | **`T-A9`** |
| `cmd_export` / `cmd_import` (JSON bundle export/import compatible with `KnoxAction` schema) | `MISSING_TO_IMPLEMENT` | `src/commands/transfer.rs` (lets users upload local Knox graphs into Jira) | **`T-A9`** |
| Git diff / commit guardrail check (`knox_check_diff` + `commitSha` linking) & `GuardrailMatcher` waiver + framework rule packs | `MISSING_TO_IMPLEMENT` | Cloud counterpart to `src/commands/hook.rs` / `scan.rs` + `core/guardrails.rs` | **`T-A7`** |
| Workload-aware Roster routing (Jira JQL open-issue count check + backup owner fallback) | `MISSING_TO_IMPLEMENT` | Extends `RosterEngine.resolveBestAssignee` + `ForgeJiraAdapter` | **`T-A7`** |
| Local filesystem/git CLI/daemon ops (`cmd_hook_install`, `cmd_scan` staged git, `cmd_detect_mcp_configs`/`inject`, `cmd_model_test` Ollama, `cmd_doctor` `knox.md`, `cmd_migrate`, `cmd_metrics` CLI calibration) | `DESKTOP_ONLY_SKIP` | Forge runs serverless in Atlassian Cloud with no access to developer local disks, `.git/hooks`, or `localhost` daemons | — |

---

### C. Rovo & MCP Surface (`src/mcp/` → `forge-app/manifest.yml`, `src/actions/`)

| `main` MCP Tool / Resource / Prompt | Status | Exact Location / Reason | Ticket |
|---|---|---|---|
| `knox_record`, `knox_check`, `knox_trace`, `knox_ask` + `knox_add_roster_user`, `knox_create_ticket`, `knox_import_confluence_adr` | `ALREADY_IN_FORGE` | `manifest.yml` (`rovo:mcp` + `rovo:agent`) & `src/actions/index.ts` | — |
| Missing `src/mcp/tools.rs` workflow tools: **`knox_begin`**, **`knox_context`** (token-budgeted views `context\|file\|symbol\|query`), **`knox_handoff`**, **`knox_update`** (paste/incremental transcript/JSON ingest) | `MISSING_TO_IMPLEMENT` | `src/mcp/tools.rs` (`tool_begin`, `tool_context`, `tool_handoff`, `tool_update`) | **`T-B6`** |
| New Cloud/Git MCP actions: **`knox_check_diff`** (changed files / git diff + `commitSha`) & **`knox_waive_guardrail`** (owner waiver) | `MISSING_TO_IMPLEMENT` | Completes `rovo:mcp` + `rovo:agent` story for Codegeist | **`T-B6`** |
| MCP Resources (`knox://project/overview`, `knox://decisions/active`, `knox://context/{path}`) & Prompts (`architectural-audit`, `session-handover`) | `MISSING_TO_IMPLEMENT` | Expose via `knox-context` / `knox-audit` action & `SKILL.md` (since Forge `rovo:mcp` exposes `action` tools rather than custom URI resources) | **`T-B6`** |
| Repo **`SKILL.md`** for external MCP clients (Antigravity / Claude / Cursor connecting to `rovo:mcp`) | `MISSING_TO_IMPLEMENT` | Codegeist `rovo:mcp` bonus track guide | **`T-B6`** |

---

### D. Resolvers & Custom UI (`ui/src/` → `forge-app/src/resolvers/`, `forge-app/custom-ui/`)

| `main` UI View / Feature | Status | Exact Location / Reason | Ticket |
|---|---|---|---|
| Basic UI Kit (`@forge/react`) `DecisionsLineageTab`, `RosterTab`, `TicketCreatorTab`, `issuePanel.tsx` | `ALREADY_IN_FORGE` | `forge-app/src/frontend/` (keep `issuePanel.tsx` as fast native UI Kit) | — |
| **App Shell & Theme**: Graphite Vault OKLCH dark theme (`#0d1117`), 3-zone layout (`Sidebar \| Canvas \| Right Inspector`), `⌘K` Command Palette (`CommandPalette.tsx`), ErrorBoundary + Toast | `MISSING_TO_IMPLEMENT` | `ui/src/globals.css`, `layout/AppShell.tsx`, `Sidebar.tsx`, `DetailInspector.tsx`, `CommandPalette.tsx` | **`T-B7`** |
| **Resolver Seam & `KnoxUiPort`**: Extend `projectPageResolver.ts` (`loadProjectGraph`, `queryActions`, `getStatusReport`, `updateDecision`, `supersedeDecision`, `deleteDecision`, `waiveGuardrail`, `askProjectMemory`, `checkGuardrails`, `ingestContent`, `exportBundle`, `importBundle`) + `ForgeBridgeAdapter` & `DemoBridgeAdapter` | `MISSING_TO_IMPLEMENT` | `forge-app/src/resolvers/projectPageResolver.ts` + `custom-ui/src/services/bridge.ts` | **`T-A10`** |
| **Interactive Graph (`KnoxGraphCanvas`)**: `@xyflow/react` canvas, `ActionNode`, `FileNode`, `ProjectRootNode`, `CircleNode` (Cards vs Cosmos), `CausalEdge`, `GraphToolbars` (filters + search), `GraphMiniMap`, `GraphLegend`, hierarchical layout | `MISSING_TO_IMPLEMENT` | `ui/src/components/graph/*` | **`T-B8`** |
| **Rich `ActionDetail` Inspector + `EditNodeModal` + `QuickThoughtModal`**: Rationale, Rejected Alternatives, Symbols, Causal jumps, inline Resolve Doubt, Supersede/Edit/Delete, Waive Guardrail, 1-click Create & Assign Jira Ticket | `MISSING_TO_IMPLEMENT` | `ui/src/components/graph/ActionDetail/*`, `modals/EditNodeModal.tsx`, `modals/QuickThoughtModal.tsx` | **`T-B8`** |
| **`DashboardView` + `StatsView` (`RecentTrendChart`)**: Project KPIs, Latest Memory hero card, 7-day activity chart, Needs Attention (open doubts), By-Agent & By-Kind distributions | `MISSING_TO_IMPLEMENT` | `ui/src/components/views/DashboardView.tsx`, `StatsView.tsx`, `RecentTrendChart.tsx` | **`T-B9`** |
| **`QueryView` (Actions Explorer + "Ask Knox" Brainstorm)**: Filterable table (`kind`, `actor`, `file`, `isCurrent`, `isResolved`, search, facets) + grounded Q&A console with clickable citations | `MISSING_TO_IMPLEMENT` | `ui/src/components/views/QueryView/*` | **`T-B9`** |
| **`IngestView` (Cloud-adapted) + `McpView` (Cloud-adapted) + Roster/Ticket View**: Paste/drop transcript/JSON/git-log with Dry-Run Staging Preview, Confluence ADR import, `rovo:mcp` tool inspector + connection snippets, plus dark-mode **Knox Roster** & **Create/Assign Ticket** views | `MISSING_TO_IMPLEMENT` | `ui/src/components/views/IngestView/*`, `views/mcp/*`, `RosterTab`, `TicketCreatorTab` | **`T-B10`** |
| **Wire `manifest.yml` (`custom-ui/dist`) & `issuePanel.tsx` parity**: Point `knox-project-page` to `custom-ui/dist`, add **Waive** / **Supersede** actions to `issuePanel.tsx`, verify build + live deploy | `MISSING_TO_IMPLEMENT` | `forge-app/manifest.yml`, `issuePanel.tsx`, `forge deploy` | **`T-B10`** |
| **Desktop-only UI**: `CustomTitlebar` window controls/tray, `StorageTab` (SQLite vacuum/relocate), `ModelTab` (Ollama/LM Studio local daemon), `StrayDbPromptModal`, `ScanView` (`.git/hooks`), `WorkspaceView` (local folder picker/`knox.md`), `McpClientCard` (local JSON file injection) | `DESKTOP_ONLY_SKIP` | Browser/Forge iframe cannot access OS window frames, local SQLite files, local sockets, or `~/.cursor/mcp.json` | — |

---

## 2. Codebase Design & Seams

- **Backend Deep Modules (`forge-app/src/domain/`)**:
  - `DecisionEngine`: Owns `recordDecision` (dedupe + contradiction check), `updateDecision`, `deleteDecision`, `resolveDoubt`, `traceLineage`, `getStatusReport`, `exportBundle` / `importBundle`, `seedDemoProject`, `importConfluenceAdr`.
  - `ContextEngine`: Owns `beginSession`, `handoffSession`, `buildBudgetedContext` (`pack_actions`), and `rankActions` (`askProjectMemory` multi-factor ranking).
  - `IngestEngine`: Pure TypeScript parser (`parseTranscript(raw, toolHint, actorOverride)`) supporting Antigravity, Claude, Cursor, ChatGPT, Git log, and generic Markdown/JSON with `ActionGrouper` + R01–R10 rules—zero Forge/FS dependencies.
  - `GuardrailMatcher` + `RosterEngine`: Adds `waiveGuardrail`, `applyFrameworkPack`, `checkDiff`, and workload-aware `resolveBestAssignee` via `JiraPort.countUserOpenIssues`.
- **Frontend Seams (`forge-app/custom-ui/src/`)**:
  - **`KnoxUiPort` (`services/bridge.ts`)**: Two adapters—`ForgeBridgeAdapter` (`@forge/bridge` `invoke` + `view.getContext()`) and `DemoBridgeAdapter` (in-memory seeded demo for instant `vite dev` preview & tests).
  - **`GraphLayout` (`lib/graphLayout.ts`)**: Pure function `(decisions, relations, filter, mode) -> { nodes, edges }` for `@xyflow/react`, unit-tested in Vitest.

---

## 3. Assignable 2-Person Tracer-Bullet Tickets (`T-A6`–`T-A10` & `T-B6`–`T-B10`)

```mermaid
flowchart LR
  A6["T-A6: Storage V2/V3 Schema, Dedupe, Sessions & Query/Stats"] --> A7["T-A7: Update/Waive, Framework Packs, Diff Check & Workload Routing"]
  A6 --> A8["T-A8: ContextEngine (begin/handoff/pack/rank)"]
  A6 --> A9["T-A9: IngestEngine (6 Parsers + Bundle Export/Import)"]
  A7 & A8 & A9 --> A10["T-A10: Extend projectPageResolver & custom-ui/ Scaffold + Bridge"]

  A8 & A7 & A9 --> B6["T-B6: Full MCP/Rovo Actions (begin/context/handoff/update/diff/waive) + SKILL.md"]
  A10 --> B7["T-B7: Graphite Vault Shell, Sidebar, Command Palette & DemoBridge"]
  B7 --> B8["T-B8: KnoxGraphCanvas, ActionDetail Inspector & Edit/Thought Modals"]
  B7 --> B9["T-B9: Dashboard, Stats Charts & Query/Ask Views"]
  A10 & B8 & B9 --> B10["T-B10: Ingest, MCP, Roster/Ticket Views + manifest.yml Custom UI Deploy"]
```

### Person A Tickets — Storage, Deep Domain Modules, Resolvers & Bridge Seam

#### `T-A6`: Upgrade `StoragePort` & `ForgeSqlStorageAdapter` (V2/V3 Fields, Sessions, Dedupe, Query & Stats)
- **Owns:** `forge-app/src/domain/types.ts`, `forge-app/src/adapters/forgeSqlStorage.ts`, `forge-app/src/__tests__/fakes.ts`
- **Blocked by:** None (Start immediately)
- **Acceptance criteria:**
  - [ ] `migrationRunner` cleanly migrates `v004_v2_fields` and `v005_sessions` idempotently.
  - [ ] `listDecisions` / `queryActions` filters by text, file, actor, `since`, `symbols`, `tags`, `significance`, `isCurrent`, `isResolved`, with cursor pagination.
  - [ ] Recording an equivalent decision within the dedupe window increments `seenCount` instead of duplicating; contradicting decisions emit a `contradicts` edge.
  - [ ] `InMemoryStorageAdapter` and Vitest tests cover all new storage operations and `getStatusReport`.

#### `T-A7`: Extend `DecisionEngine`, `GuardrailMatcher` & `RosterEngine` (Update, Waive, Packs, Diff Check, Workload Routing)
- **Owns:** `forge-app/src/domain/decisionEngine.ts`, `guardrailMatcher.ts`, `rosterEngine.ts`, `forgeJiraAdapter.ts`
- **Blocked by:** `T-A6`
- **Acceptance criteria:**
  - [ ] `waiveGuardrail` records an audit-trailed waiver so `checkFiles` downgrades/exempts the waived issue without deleting the guardrail.
  - [ ] `applyFrameworkPack` seeds starter guardrails (Atlassian Forge, React/TS, Rust/Tauri, Security/Auth); `checkDiff` evaluates git diffs + `commitSha`.
  - [ ] `resolveBestAssignee` skips overloaded primary owners when a backup Roster owner has lower open-issue count (`JiraPort.countUserOpenIssues`).

#### `T-A8`: Implement `ContextEngine` (`begin`, `handoff`, `pack`, Multi-Factor `rank`)
- **Owns:** `forge-app/src/domain/contextEngine.ts`, `forge-app/src/__tests__/contextEngine.test.ts`
- **Blocked by:** `T-A6`
- **Acceptance criteria:**
  - [ ] `buildBudgetedContext` fits within `budget` tokens while preserving `decide` and open `doubt` items before lower-priority notes.
  - [ ] `beginSession` resumes or creates a scoped session and returns compact context; `handoffSession` closes it and returns a digest.
  - [ ] `rankActions` upgrades `DecisionEngine.askProjectMemory` with file/symbol/doubt/proximity/recency scoring.

#### `T-A9`: Implement `IngestEngine` (6 Transcript/Log Parsers + Rules R01–R10) & JSON Bundle Export/Import
- **Owns:** `forge-app/src/domain/ingestEngine.ts`, `forge-app/src/domain/transfer.ts`, `forge-app/src/__tests__/ingestEngine.test.ts`
- **Blocked by:** `T-A6`
- **Acceptance criteria:**
  - [ ] All 6 formats (Antigravity, Claude, Cursor, ChatGPT, Git log, Generic JSON/Markdown/Text) parse deterministically with zero `@forge/*` or Node `fs` dependencies.
  - [ ] Dry-run `previewIngest` returns counts by kind + duplicate count without mutating storage; `commitIngest` persists and dedupes.
  - [ ] `exportBundle` → `importBundle` round-trips decisions, relations, and roster cleanly.

#### `T-A10`: Extend `projectPageResolver.ts` & Scaffold `forge-app/custom-ui/` (`KnoxUiPort` + `GraphLayout`)
- **Owns:** `forge-app/src/resolvers/projectPageResolver.ts`, `forge-app/custom-ui/package.json`, `vite.config.ts`, `custom-ui/src/services/bridge.ts`, `custom-ui/src/lib/graphLayout.ts`
- **Blocked by:** `T-A7`, `T-A8`, `T-A9`
- **Acceptance criteria:**
  - [ ] `projectPageResolver.ts` exposes `loadProjectGraph`, `queryActions`, `getStatusReport`, `updateDecision`, `deleteDecision`, `waiveGuardrail`, `applyFrameworkPack`, `askProjectMemory`, `checkGuardrails`, `previewIngest`, `commitIngest`, `exportBundle`, `importBundle`.
  - [ ] `vite dev` runs locally with `DemoBridgeAdapter` and `vite build` outputs `custom-ui/dist` (`base: './'`).
  - [ ] `graphLayout` converts `{ decisions, relations }` into positioned nodes/edges in both Cards and Cosmos modes, verified by Vitest.

---

### Person B Tickets — Full MCP/Rovo Tools, Custom UI Graph & Views, Live Deploy

#### `T-B6`: Add Missing Rovo/MCP Actions (`begin`, `context`, `handoff`, `update`, `check_diff`, `waive`) + `SKILL.md`
- **Owns:** `forge-app/manifest.yml` (`action` / `rovo:mcp` / `rovo:agent`), `forge-app/src/actions/index.ts`, `schemas.ts`, `forge-app/SKILL.md`
- **Blocked by:** `T-A7`, `T-A8`, `T-A9`
- **Acceptance criteria:**
  - [ ] All 8 `main` MCP workflows (`begin`, `context`, `check`, `trace`, `record`, `handoff`, `ask`, `update`) plus Jira/Confluence/Diff/Waive/Audit actions pass `forge lint` and action unit tests.
  - [ ] `forge-app/SKILL.md` documents external MCP setup for Antigravity, Claude, and Cursor.

#### `T-B7`: Build Graphite Vault Dark Shell, 3-Zone Layout, Sidebar & `⌘K` Command Palette
- **Owns:** `forge-app/custom-ui/src/styles/theme.css`, `App.tsx`, `components/layout/*`, `components/CommandPalette.tsx`
- **Blocked by:** `T-A10`
- **Acceptance criteria:**
  - [ ] Local CSS/fonts load cleanly under Forge CSP with zero external CDN dependencies.
  - [ ] `⌘K` Command Palette switches views, toggles `Current Only`, and jumps to any decision.

#### `T-B8`: Port `KnoxGraphCanvas`, `ActionDetail` Inspector, `EditNodeModal` & `QuickThoughtModal`
- **Owns:** `forge-app/custom-ui/src/components/graph/*`, `forge-app/custom-ui/src/components/modals/*`
- **Blocked by:** `T-B7`
- **Acceptance criteria:**
  - [ ] Clicking any node opens `ActionDetail` with full metadata and working Resolve/Edit/Supersede/Waive/Create-Ticket actions.
  - [ ] Cards/Cosmos toggle, kind filters, and search highlight work smoothly.

#### `T-B9`: Port `DashboardView`, `StatsView` (`RecentTrendChart`) & `QueryView` (Explorer + "Ask Knox")
- **Owns:** `forge-app/custom-ui/src/components/views/DashboardView.tsx`, `StatsView.tsx`, `RecentTrendChart.tsx`, `QueryView.tsx`
- **Blocked by:** `T-B7`
- **Acceptance criteria:**
  - [ ] All KPIs, charts, and distributions compute from live `loadProjectGraph` / `getStatusReport` data.
  - [ ] Clicking any citation or row opens it in the Graph / Inspector.

#### `T-B10`: Port `IngestView`, `McpView`, `RosterTab` & `TicketCreatorTab` + Wire `manifest.yml` Custom UI & Deploy
- **Owns:** `forge-app/custom-ui/src/components/views/IngestView.tsx`, `McpView.tsx`, `RosterView.tsx`, `forge-app/manifest.yml` (`jira:projectPage` resource), `forge-app/src/frontend/issuePanel.tsx`
- **Blocked by:** `T-A10`, `T-B8`, `T-B9`
- **Acceptance criteria:**
  - [ ] `npm run build` + `tsc --noEmit` + `vitest run` + `forge lint` pass with 0 errors.
  - [ ] Live Jira Project Page renders the dark-mode `@xyflow/react` Decision Graph and all views on `https://one-atlas-zxeu.atlassian.net`.
