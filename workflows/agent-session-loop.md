# Workflow: Agent Session Context Loop (`agent-session-loop`)

## Trigger
- **Event:** External AI agent (Antigravity, Cursor, Claude) calls `knox-begin` at session start or `knox-handoff` at session end via `rovo:mcp`.

## Autonomous Work (Push-Right)
1. `knox-begin`: Resume open `knox_sessions` row for `(projectKey, actor)` or create a new session; expand 1-hop graph proximity from `knox_relations`; pack `decide`, `guardrail`, and unresolved `doubt` items first within `budget` tokens.
2. `knox-handoff`: Close the session (`is_open = 0`, `ended_at = now`), pack session-scoped decisions and open doubts into a handoff digest.

## Human Checkpoint & Brief
- **Autonomous (Zero Checkpoint):** Returns a compact Markdown **Brief** directly to the calling agent with no human interruption.
