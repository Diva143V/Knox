# Workflow: AI Knowledge-Gap Loop (`knowledge-gap-loop`)

## Trigger
- **Event:** `DecisionEngine.askProjectMemory` or `ContextEngine.buildBudgetedContext` returns `0` grounded hits (`emptyReason !== null`).

## Autonomous Work (Push-Right)
1. Silently persist a `QueryLogEntry` to `knox_query_log` (`id`, `projectKey`, `query`, `resultCount: 0`, `emptyReason`, `createdAt`).
2. `StatusReport` aggregates `knox_query_log` entries, grouping repeated queries by normalized text (`count`, `lastAskedAt`, `emptyReason`).

## Human Checkpoint & Brief
- **Surface:** `StatsView` -> **AI Knowledge Gaps** panel (plus summary count on `DashboardView`).
- **Brief:** Top unanswered queries, hit count, and last-asked timestamp.
- **1-Click Action:** `Promote to Open Doubt` or `Promote to Decision` (requires `canMutateDecisions`), pre-filling `QuickThoughtModal` with the query text.
