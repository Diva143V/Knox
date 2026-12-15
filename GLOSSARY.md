# Knox Domain Glossary

Canonical user-facing terminology for Knox across the Jira UI, Rovo surfaces, and documentation.

| Canonical Term | Definition | Replaces |
| :--- | :--- | :--- |
| **Decision** | A recorded architectural or technical choice, including rationale and rejected alternatives. | `Decide` (noun/badge) |
| **Open Question** | An unresolved technical question or blocker linked to a Jira issue or file area. | `Doubt`, `Open Doubt` |
| **Architecture Rule** | A persistent constraint or policy checked automatically against file changes and diffs. | `Guardrail` (primary UI label) |
| **Context Note** | Supporting technical context attached to the project graph. | `Note` |
| **Author** | The person or AI assistant that recorded an entry. | `Actor` |
| **Decision Chain** | The ancestor and descendant history connected to a decision. | `Causal Lineage` |
| **Replace Decision** | Retiring an older decision with a newer one while preserving history. | `Supersede` |
| **Approve Exception** | Recording an audited owner override on an Architecture Rule. | `Waive Guardrail` |
| **Team & Permissions** | The project's registered Jira members, their Knox roles, and their codebase ownership areas. | `Knox Roster`, `Roster` |
| **Policy Owner** | A team member who can record decisions and approve exceptions to Architecture Rules. | `Guardrail owner` |
| **Question Resolver** | A team member who can record decisions and mark Open Questions as resolved. | `Doubt resolver` |
| **Codebase Areas** | File paths or glob patterns assigned to a team member for ticket routing. | `Owned Paths` |
| **Import Knowledge** | Bringing existing decisions from transcripts, logs, Jira issues, or Confluence pages into Knox. | `Ingest`, `Ingest & ADRs` |
| **Search & Ask** | Filtering recorded knowledge and asking natural-language questions against project history. | `Query & Ask Knox` |
| **Connect AI Editors** | Connecting external AI editors (Cursor, Claude, Antigravity) to Knox via Rovo MCP. | `MCP & Rovo` (primary heading) |
| **Load Sample Data** | Populating a project with example decisions, open questions, and rules for evaluation. | `Seed Demo` |
