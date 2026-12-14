# Workflow: PR Guardrail Loop (`pr-guardrail-loop`)

## Trigger
- **Event A (Real-Time GitHub Webhook):** GitHub `push` or `pull_request` event hits Forge `webtrigger` `knox-git-webhook` (optional HMAC-SHA256 verification).
- **Event B (CI / MCP):** External GitHub Action or IDE agent calls `knox-check-diff` (`rovo:mcp`) with `projectKey`, `diff` (or `files`), `commitSha`, `repositorySlug`, and optional `prNumber` / `issueKey`.
- **Event C (UI):** Developer pastes a unified `git diff` + `commitSha` + `repositorySlug` + `prNumber` in `RosterView` -> PR/Diff Evaluator.

## Autonomous Work (Push-Right)
1. Extract changed file paths from webhook payload, `diff` (`extractFilesFromDiff`), or `files`.
2. Match against active `guardrail` and unresolved `doubt` records (`GuardrailMatcher.checkDiff`).
3. Apply issue-scoped waivers (`waivedIssueKey === issueKey`) to downgrade waived blockers to `warning`.
4. If blockers remain, resolve the lowest-workload owner via `RosterEngine.resolveBestAssignee` (`JiraPort.countUserOpenIssues`).

## Human Checkpoint & Brief
- **When `passed === true`:** Zero human checkpoint; return compact pass summary.
- **When `passed === false` (blocker fired):** Present a **Brief**:
  - Violated guardrail summary + rejected alternatives
  - Matched file paths + clickable GitHub link (`https://github.com/<owner>/<repo>/commit/<sha>` or `/pull/<prNumber>`)
  - Suggested assignee (from `RosterEngine`)
  - **1-Click Actions:** `Create & Assign Jira Ticket` (`canCreateTicket`), `Reassign Linked Issue` (`reassignIssue`), or `Record Issue-Scoped Waiver` (`canWaiveGuardrail`).
