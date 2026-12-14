# Codegeist 2026 — `3.2.0` Parity, Integrations, Workflows & Tickets

**Branch:** `hackathon/codegeist-2026`  
**Current Deployed Version:** `3.1.0` (Forge `development`, "Runs on Atlassian" eligible)  
**Target Version:** `3.2.0` (100% Zero-Egress, "Runs on Atlassian" preserved)

---

## 1. Finalized Feature & Integration Scope

### A. RBAC & Capability-Based Authorization (`AuthorizationPolicy`)
- **Domain Model:** `Principal` (Jira `accountId` + `/rest/api/3/mypermissions` for `ADMINISTER_PROJECTS`, `CREATE_ISSUES`, `ASSIGN_ISSUES`) + `RosterRole` (`admin` | `guardrail_owner` | `doubt_resolver` | `code_reviewer` | `viewer`) -> `CapabilitySet`:
  - `canManageRoster` (`admin` or Jira Project Admin, or any user when `knox_roster` is empty — bootstrap invariant)
  - `canWaiveGuardrail` (`admin`, Jira Project Admin, or `guardrail_owner`)
  - `canDeleteDecision` (`admin` or Jira Project Admin)
  - `canMutateDecisions` (`admin`, `guardrail_owner`, `doubt_resolver`, `code_reviewer`)
  - `canCreateTicket` (any non-viewer Roster member OR Jira user with `CREATE_ISSUES` + `ASSIGN_ISSUES`)
- **Seam:** `forge-app/src/domain/authPolicy.ts` enforced at `projectPageResolver`, `issuePanelResolver`, and `actions/index.ts`, plus `KnoxUiPort.getCurrentCapabilities()` for UI gating and a `Read-only` badge in `AppShell`.

### B. Jira Ticket Assignment & Reassignment (`ForgeJiraAdapter` + `RosterEngine`)
- **Assign New Tickets:** Any assignable Jira user (`GET /rest/api/3/user/assignable/search`), with Knox Roster owners + open-issue workload surfaced first in the picker.
- **Reassign Existing Linked Issues:** Add `reassignIssue(issueKey, accountId)` (`PUT /rest/api/3/issue/{issueKey}/assignee` via `api.asUser()`) exposed in `ActionDetail`, `issuePanel.tsx`, and `RosterView`.

### C. Real-Time Git Monitoring (`knox-git-webhook` `webtrigger` + Zero-Egress CI)
- **Inbound GitHub Webhook (`webtrigger` in `manifest.yml`):**
  - New Forge `webtrigger` module `knox-git-webhook` -> handler `src/resolvers/gitWebhook.ts`.
  - Accepts GitHub `push` and `pull_request` events (with optional HMAC-SHA256 `X-Hub-Signature-256` verification via Forge KVS/secret).
  - Extracts changed file paths, `commitSha`, `repositorySlug` (`owner/repo`), `prNumber`, and commit/PR summary -> runs `GuardrailMatcher.checkFiles` -> persists commit/PR context (`v007_vcs_fields` on `knox_decisions`: `repository_slug`, `pr_number`) and optionally records a `doubt` / flags blocker findings.
  - Zero outbound `permissions.external.fetch` egress — keeps **100% "Runs on Atlassian"** eligibility.
- **Interactive PR/Diff Evaluator & CI Template:**
  - `RosterView` PR/Diff Checker (`repositorySlug`, `prNumber`, `commitSha`, pasted unified `git diff`).
  - Copyable `.github/workflows/knox-guardrail.yml` + Webhook setup URL in `McpView` / `SettingsModal`.
  - Clickable GitHub commit (`.../commit/<sha>`) & PR (`.../pull/<prNumber>`) deep-links in `ActionDetail`.

### D. Decision Observability & Knowledge-Gap Telemetry (`StatusReport` + `knox_query_log`)
- **`KnowledgeGap` Aggregation:** Group zero-hit queries from `knox_query_log` (`emptyReason !== null`) by normalized lowercase text and return the **top 10** (`query`, `count`, `lastAskedAt`, `emptyReason`) in `StatusReport`.
- **`GuardrailHealth` & `OwnershipCoverage`:** Active vs. waived guardrails, waiver audit count, unowned high-churn file paths (files in decisions with no matching `RosterMember` glob), and per-owner open Jira issue workload.
- **UI:** `StatsView` & `DashboardView` surface Knowledge Gaps with 1-click **"Promote to Doubt / Decision"** (`QuickThoughtModal` pre-filled).

### E. Cloud `SettingsModal`, `GraphPhysicsControls` & `OnboardingTourModal`
- **`SettingsModal` (`custom-ui/src/components/modals/SettingsModal.tsx`):** Searchable 6-tab modal (`Appearance`, `Graph`, `Privileges`, `Ingestion & MCP`, `Shortcuts`, `About & Demo` with **Seed Demo Project** & **Replay Tour**).
- **`GraphPhysicsControls` (`custom-ui/src/components/graph/GraphPhysicsControls.tsx`):** Popover in `KnoxGraphCanvas` for layout direction (`LR` / `TB`), node spacing, and `FileNode` visibility.
- **`OnboardingTourModal` (`custom-ui/src/components/modals/OnboardingTourModal.tsx`):** 4-step Atlassian-tailored walkthrough (auto-opens once on first visit via `localStorage['knox:onboarding:v1']`; replayable anytime).

---

## 2. Automated Workflow Loops (`workflows/*.md`)

| Workflow Spec | Trigger | Push-Right Automation | Human Checkpoint & Brief |
|---|---|---|---|
| [pr-guardrail-loop.md](file:///d:/Knox/workflows/pr-guardrail-loop.md) | `knox-git-webhook` (`push`/`pull_request`), `knox-check-diff` (`rovo:mcp`), or `RosterView` diff paste | Extract files, check guardrails, apply issue-scoped waivers, resolve lowest-workload owner | **Only if blocker fires:** Brief with violated rule, rejected alternatives, GitHub commit/PR link, and 1-click **Create Jira Ticket** or **Waive** |
| [knowledge-gap-loop.md](file:///d:/Knox/workflows/knowledge-gap-loop.md) | Zero-hit `knox-ask` / `knox-context` logged to `knox_query_log` | Aggregate top 10 unanswered queries in `StatusReport` | **`StatsView` Brief:** Top gaps with 1-click **Promote to Doubt / Decision** |
| [agent-session-loop.md](file:///d:/Knox/workflows/agent-session-loop.md) | `knox-begin` / `knox-handoff` MCP call | Resume/close session, 1-hop graph proximity, token-budgeted constraint pack | **Autonomous (Zero Checkpoint):** Compact Markdown digest |
| [onboarding-loop.md](file:///d:/Knox/workflows/onboarding-loop.md) | First visit to `jira:projectPage` or Tour button | Load graph + capabilities + detect empty project | **Checkpoint:** 4-step `OnboardingTourModal` + 1-click **Seed Demo Project** |

---

## 3. Assignable 2-Person Tickets (`T-A11`–`T-A12` & `T-B11`–`T-B13`)

```mermaid
flowchart LR
  A11["T-A11: AuthorizationPolicy RBAC, reassignIssue & v007_vcs_fields + KnowledgeGap StatusReport"] --> A12["T-A12: knox-git-webhook webtrigger + projectPageResolver & KnoxUiPort extensions"]
  A12 --> B11["T-B11: Cloud SettingsModal, GraphPhysicsControls & OnboardingTourModal"]
  A12 --> B12["T-B12: StatsView Knowledge Gaps, RosterView PR/Diff + Reassign & RBAC UI gating"]
  B11 & B12 --> B13["T-B13: McpView GitHub Webhook/CI guide, ActionDetail PR links, manifest.yml & Deploy 3.2.0"]
```

- **`T-A11` (Person A):** `authPolicy.ts`, `types.ts` (`CapabilitySet`, `KnowledgeGap`, `repositorySlug`, `prNumber`), `forgeJiraAdapter.ts` (`getMyPermissions`, `reassignIssue`), `forgeSqlStorage.ts` (`v007_vcs_fields`, `KnowledgeGap` aggregation in `queryFilter.ts`), `fakes.ts`, unit tests. **Blocked by:** None.
- **`T-A12` (Person A):** `src/resolvers/gitWebhook.ts` (GitHub `push`/`pull_request` parser + HMAC verification + guardrail evaluation), `projectPageResolver.ts` (`getCurrentCapabilities`, `reassignIssue`, `getWebhookInfo`), `issuePanelResolver.ts`, `custom-ui/src/services/{port,demoBridge,forgeBridge}.ts`, unit tests. **Blocked by:** `T-A11`.
- **`T-B11` (Person B):** `SettingsModal.tsx` (6 cloud tabs), `GraphPhysicsControls.tsx`, `OnboardingTourModal.tsx` (4 Atlassian steps + first-visit trigger), `Sidebar.tsx` + `CommandPalette.tsx` wiring. **Blocked by:** `T-A12`.
- **`T-B12` (Person B):** `StatsView.tsx` & `DashboardView.tsx` (`KnowledgeGap` + `GuardrailHealth` + `OwnershipCoverage` panels with 1-click Promote), `RosterView.tsx` (PR/Diff Evaluator, Reassign dropdown, Roster-first assignee picker), RBAC `CapabilitySet` gating across `App.tsx` / `ActionDetail.tsx` / `EditNodeModal.tsx`. **Blocked by:** `T-A12`.
- **`T-B13` (Person B):** `McpView.tsx` (GitHub Webhook URL copy + `.github/workflows/knox-guardrail.yml` snippet), `ActionDetail.tsx` (GitHub `commitSha` / `prNumber` links + Reassign action), `manifest.yml` (`knox-git-webhook` `webtrigger`), `issuePanel.tsx` (Reassign action), `vite build` + `forge lint` + `npx forge deploy` (`3.2.0`). **Blocked by:** `T-B11`, `T-B12`.
