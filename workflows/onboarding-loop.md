# Workflow: First-Run Onboarding & Demo Loop (`onboarding-loop`)

## Trigger
- **Event:** User opens `jira:projectPage` (`Knox Decision Graph`) and `localStorage['knox:onboarding:v1']` is not set (or user clicks **Tour** in Sidebar / **Replay Onboarding Tour** in `SettingsModal`).

## Autonomous Work (Push-Right)
1. Load `loadProjectGraph` + `getCurrentCapabilities` + `ClientPreferences`.
2. Detect whether the project has `0` decisions (empty state) or existing decisions.

## Human Checkpoint & Brief
- **Checkpoint:** Open `OnboardingTourModal` (4 Atlassian-tailored steps):
  1. **Decision Graph & Lineage** (`@xyflow/react` Cards/Cosmos + `ActionDetail`)
  2. **Guardrails & Issue-Scoped Waivers** (`jira:issuePanel` + `AuthorizationPolicy`)
  3. **Rovo Agent & `rovo:mcp`** (13 MCP tools for Antigravity/Claude/Cursor)
  4. **Jira Roster & 1-Click Ticket Assignment** (workload-aware routing + PR diff check)
- **CTA on Empty Project:** 1-click **Seed Demo Project** button right inside the tour/empty state.
