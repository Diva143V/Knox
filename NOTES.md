# Knox World & Canonical Terminology (`NOTES.md`)

## Channels & Tools
- **Issue & Project Hub:** Atlassian Jira (`one-atlas-zxeu.atlassian.net`, `jira:projectPage` Graphite Vault Custom UI, `jira:issuePanel` UI Kit) + Confluence (ADR pages imported via `knox-import-confluence-adr`).
- **Code & PR Channel:** GitHub (`push` & `pull_request` events via inbound Forge `webtrigger` `knox-git-webhook`, `knox-check-diff` CI, `commitSha`, `repositorySlug` `owner/repo`, `prNumber`). Zero outbound Forge egress (`"Runs on Atlassian"` preserved).
- **AI Agent Channel:** Antigravity, Cursor, and Claude Code via `rovo:mcp` (13 tools) + Atlassian Rovo Chat (`rovo:agent` Knox Decision Agent).

## Canonical Domain Terms
- **Principal:** Authenticated Jira user (`accountId`) + Jira project permissions (`/rest/api/3/mypermissions`: `ADMINISTER_PROJECTS`, `CREATE_ISSUES`, `ASSIGN_ISSUES`).
- **RosterRole:** `admin | guardrail_owner | doubt_resolver | code_reviewer | viewer`.
- **CapabilitySet:** Resolved permissions (`canManageRoster`, `canWaiveGuardrail`, `canDeleteDecision`, `canMutateDecisions`, `canCreateTicket`).
- **Guardrail:** Active rule (`kind: 'guardrail'`) tied to file globs with rationale and rejected alternatives.
- **Waiver:** Issue-scoped exemption (`waivedBy`, `waiveReason`, `waivedIssueKey`) that downgrades a blocker guardrail to a warning for that Jira issue without deleting the rule.
- **KnowledgeGap:** Clustered zero-hit query logged to `knox_query_log` (`emptyReason !== null`), top 10 aggregated for human review.
- **Brief:** Tight, decision-ready summary presented at a human checkpoint (never raw logs).
