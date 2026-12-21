# Knox vNext — Product & Architecture Specification

**Triage Label:** `ready-for-agent`
**Status:** Ready for Review / Issue Tracker Publication (see note below)
**References:** `GLOSSARY.md`, `ADR-0001`, `ADR-0002`, `ADR-0003`, `ARC-001-OAPR-v1.0`

---

## Problem Statement

AI coding agents and engineering teams using Knox today hit four core limitations:

1. **Decisions are detached from code structure.** Knox records engineering Actions and Decisions without knowing the repository's call graph, imports, or subsystem clusters, so neither engineers nor agents can ask which past Decisions and rejected alternatives govern the callers of a symbol.
2. **Multi-process SQLite contention and schema drift.** Up to four concurrent processes (desktop app, MCP STDIO server, CLI, and git hook) contend on a single SQLite file using retry timeouts, while storage internals leak outside the persistence layer.
3. **Unproven token savings and live write overhead.** Existing metrics compare compact formatting against JSON on the same already-fetched records rather than measuring end-to-end Net Tokens Saved (accounting for Schema Tax and Write Tax), and synchronous live writes can inflate API bills on short tasks.
4. **Release trust, observability, and team gaps.** CI is currently failing on `main`, published release tags lag declared versions, binaries ship unsigned without provenance attestations, there is no local observability span ledger or Activity Meter, no scoped graph-grounded copilot tab, and no safe opt-in remote multi-user sync or Streamable HTTP MCP transport.

---

## Solution

Transform Knox into a **local-first, cryptographically trustworthy, token-positive Code + Decision Knowledge Graph** built as a pure Rust binary with an opt-in remote gateway:

- Seal all persistence behind a single high-level `KnoxStore` seam and move primary storage to **RelateDB's Parquet Directory Store**, owned by a standalone headless **`knox broker`** daemon with lock-free live WAL readers (`OpenMode::Follow`).
- Isolate every repository inside its own **Profile** outside git, with optional human-diffable **Shared Decision Export** (`JSONL`) tracked in version control.
- Fuse the **Decision Layer** (Knox) with the **Code Layer** (**Graphify** deterministic static analysis imported via streaming JSON, with no embedded Python) through **Bridge Edges** preserving `EXTRACTED` vs `INFERRED` **Provenance** and **Bi-Temporal Invalidation**.
- Keep routine edit capture out-of-band (git hooks and scanning) and use a **Hybrid 2-Tier Ingestion** flow with `R01–R10` soft-filtering and batched end-of-session **Handoffs**.
- Measure and display **Net Tokens Saved** honestly — separating exact measured overhead from conservatively estimated avoided file tokens — backed by an end-to-end 3-arm A/B benchmark harness and local OpenTelemetry-compatible observability spans.
- Upgrade the desktop UI with a **Dual-Layer Graph Canvas** (Code / Decision / Unified Bridge, collapsed subsystem clusters, bi-temporal timeline slider, provenance badges) and a strictly **graph-grounded copilot tab** returning **`Insufficient Graph Evidence`** when unsupported.
- Sign and attest all open-source releases, automate SemVer alignment, and package **Remote Streamable HTTP MCP** plus **OAuth 2.1 / GitHub SSO** and opt-in delta sync inside a **separate gateway crate** so the local binary remains lean and offline-first.

---

## User Stories

### Storage, Concurrency & Profiles
1. As a solo developer using Knox from the CLI and an IDE agent simultaneously, I want writes to be serialized by a headless background broker that auto-starts on demand and shuts down when idle, so that I never see database lock errors or have to keep the desktop app open.
2. As a developer running the desktop app, MCP server, CLI, and git hooks at the same time, I want read operations to follow live WAL appends lock-free, so that every surface sees newly committed Actions immediately.
3. As an existing Knox user upgrading from SQLite, I want a one-way migration command that copies my existing history into a RelateDB Parquet Directory Profile while preserving my original SQLite backup, so that I can upgrade safely and roll back if needed.
4. As a developer working across multiple repositories, I want each repository isolated in its own Profile outside the git working tree, so that my graph RAM stays bounded, repos never bleed context into each other, and git history stays free of binary conflicts.
5. As a team lead working in a shared git repository without a central server, I want to export and import settled Decisions as a human-diffable JSONL file tracked in git, so that teammates can review and share architectural decisions in pull requests.
6. As an engineering organization lead, I want to mount an optional read-only organization Guardrail profile alongside a repository Profile, so that team standards apply consistently across repos.
7. As a team contributor, I want every Action and Session tagged with author identity, so that multi-user history clearly attributes who decided what.

### Code Layer & Graphify Bridge
8. As a developer, I want Knox to import Graphify's deterministic static-analysis output via pure Rust without bundling Python inside the Knox binary, so that installation stays fast, small, and portable.
9. As an AI coding agent, I want to trace shortest paths spanning both Code Symbols and Decisions within a default 800-token budget in under 50 ms p95, so that I understand blast radius and rationale in a single call.
10. As an architect reviewing automated links, I want exact normalized path + symbol Bridge Edges marked `EXTRACTED` and heuristic/fuzzy links marked `INFERRED`, so that I can distinguish deterministic facts from guesses.
11. As a developer refactoring or deleting symbols, I want removed Code Files and Code Symbols soft-invalidated with `closedAt` instead of hard-deleted, so that historical Decisions never develop dangling references.
12. As a monorepo developer, I want post-commit static-analysis updates guarded by a single-instance lockfile and debounce window, so that rapid commits do not spike CPU or RAM.

### Ingestion & Token Economics
13. As a developer running short 1–3 turn edits, I want routine edit capture handled out-of-band by git hooks and end-of-session Handoffs rather than synchronous live chat writes, so that Knox does not inflate my API bill.
14. As an AI coding agent emitting mixed batches, I want batch recording to soft-filter trivial read-only noise using existing `R01–R10` rules and return committed IDs alongside skipped-noise counts, so that writes stay resilient and concise.
15. As a developer who wants richer ingestion from raw transcripts, I want an optional asynchronous distillation pass defaulting to local models (and unlocking remote providers only when the Egress Gate is enabled), so that privacy is preserved by default.
16. As an engineering evaluator, I want a 3-arm A/B benchmark harness (No Knox vs Flat Knox vs Lean Graph Traversal) over multi-file task fixtures reporting Schema Tax, Write Tax, KG read tokens, file read tokens, and output tokens separately, so that I can verify whether Knox saves tokens in practice.
17. As a developer viewing the desktop Activity Meter, I want exact measured token overhead visually separated from conservatively estimated avoided file tokens (marked `~est`), so that I can trust the Net Tokens Saved readout and spot net-negative sessions.

### Observability & UI
18. As a developer debugging slow queries or MCP failures, I want every workflow call to emit a local OpenTelemetry-compatible span recording latency, query plan time, rows returned, token counts, and errors — surfaced in `knox doctor`.
19. As an architect exploring a large repository graph (3,000–4,000+ nodes), I want a Dual-Layer toggle (Code Layer / Decision Layer / Unified Bridge), collapsed-by-default Subsystem clusters, and viewport culling, so that navigation stays smooth at 60 fps.
20. As an architect auditing decision evolution, I want a bi-temporal timeline slider filtering `validFrom` and `closedAt`, so that superseded Decisions and removed Code Symbols fade rather than vanish.
21. As a developer auditing a repository inside Knox, I want a scoped graph-grounded copilot tab supporting natural-language Q&A, architectural audits, session handover generation, and open Doubt resolution — with clickable subgraph citations beside every answer.
22. As a developer relying on the copilot tab, I want it to display **`Insufficient Graph Evidence`** visibly when neither the Code Layer nor Decision Layer supports an answer, so that it never hallucinates ungrounded architecture advice.
23. As a privacy-conscious developer, I want the copilot tab to use local model daemons by default and refuse external provider calls whenever the Egress Gate is disabled.

### Release Trust, Standards & Remote MCP
24. As an open-source contributor, I want green CI across lint, formatting, UI build, and cross-OS tests with enforced branch protection and aligned SemVer releases, so that `main` is always trustworthy.
25. As a Windows, macOS, or Linux user installing Knox, I want signed binaries with verifiable build provenance attestations and Tauri auto-updater signature verification, so that I can install and update safely without trust warnings.
26. As a team member using remote AI agents, I want an opt-in Remote Streamable HTTP MCP endpoint implementing the 2026-07-28 specification (stateless POST + SSE response stream, Origin validation) powered by the exact same 8-tool workflow core as Local STDIO.
27. As an organization administrator, I want OAuth 2.1 / OIDC GitHub SSO, team RBAC, and delta sync of team Decisions and Guardrails served from a separate gateway crate strictly gated by the Egress Gate, so that the local binary stays lean and RelateDB is never exposed directly to the network.
28. As an IDE user on Claude Code, Cursor, Gemini CLI, or Antigravity, I want automated cross-OS integration checks confirming the 8-tool MCP contract works reliably in my editor.

---

## Implementation Decisions

### Module Architecture & Deep Seams
- **Single workflow core (`KnoxKernel`):** Centralize all 8 MCP workflow operations (`begin`, `context`, `check`, `trace`, `record`, `handoff`, `ask`, `update`) behind one deep module that accepts its dependencies (`KnoxStore`, `TokenLedger`, `ModelRouter`) by injection. Enforce an upper bound of `<= 8` active MCP tools.
- **High-level storage seam (`KnoxStore`):** Replace caller-visible CRUD functions and leaked database connections with a small, domain-level interface (`record_batch`, `read_context`, `trace`, `check_guardrails`, `import_code_graph`, `close_session`, `health`). Seal SQLite connection access strictly inside the persistence module.
- **Storage adapters (`ADR-0001`):**
  - Primary vNext adapter: **RelateDB Parquet Directory Store** (not single-file `.rl` bundles), WAL commits chunked strictly below `64 MiB`, and configurable `logical_graph_size_limit`.
  - Write concurrency: **standalone headless `knox broker` daemon** holding the sole read-write lock per Profile, auto-started on demand with configurable idle shutdown (default 5 minutes). Every other process (desktop, MCP STDIO, CLI, git hook) opens the store in live `OpenMode::Follow` mode and forwards mutations over local IPC.
  - Migration & parity adapter: keep the SQLite adapter strictly read-only for one-way migration and parity testing; no permanent dual-write mode in production.
  - Integrity invariants: move SQLite's v9 trigger rules into shared Rust write-guards inside storage.
- **Domain & Graph Schema (`GLOSSARY.md`):**
  - Use `:Action` as the base node label in the Decision Layer with additive subtype labels (`:Action:Decision`, `:Action:Doubt`, `:Action:Guardrail`), preserving existing causal lineage and citations.
  - Represent Code Layer entities as `:CodeFile`, `:CodeSymbol`, and `:Subsystem`, connected via `:CALLS`, `:IMPORTS`, and `:IN_SUBSYSTEM`.
  - Connect Decision Layer to Code Layer via Bridge Edges (`[:DECIDED_ON]`, `[:AFFECTS_SYMBOL]`): exact normalized repo-relative path + symbol name tagged `EXTRACTED`; heuristic/fuzzy matches tagged `INFERRED`.
  - Enforce Bi-Temporal Invalidation (`closedAt` + `SUPERSEDES` edges) on both superseded Decisions and removed Code Symbols — never hard-delete history.
  - Tag Actions and Sessions with author identity (`principal` / git email).
- **Profiles & Git Hygiene (`ADR-0002`):**
  - Store live Profiles outside the repository working tree under `~/.knox/profiles/<repo-id>/` by default.
  - Support opt-in human-diffable Shared Decision Export in JSONL format inside the repository for git-tracked team collaboration, plus optional read-only organization Guardrail overlay profiles.
- **Code Graph Importer seam (`CodeGraphImporter`):**
  - Pure Rust streaming JSON importer consuming Graphify's output (zero embedded Python).
  - Trigger incremental updates from git post-commit hooks guarded by a single-instance lockfile and debounce window.
- **Hybrid Ingestion & Token Ledger:**
  - Retain deterministic `R01–R10` rules as Tier 1 baseline filter.
  - `record_batch` / `knox_record` soft-filters trivial read-only noise via `R01–R10` and returns `{ committed_ids, skipped_noise, warnings }` instead of rejecting whole batches.
  - Use batched end-of-session Handoffs for routine summaries and optional async distillation via `ModelRouter` (local models default; external providers gated by Egress Gate).
  - `TokenLedger` seam stores exact measured overhead (`schema_tax`, `write_tokens`, `read_tokens`) separately from conservatively estimated avoided file tokens (`~est`).
  - Local OpenTelemetry-compatible observability spans persist asynchronously per Profile and feed `knox doctor` and the Activity Meter.
- **Desktop UI & Grounded Copilot:**
  - Dual-layer graph canvas with Code / Decision / Unified Bridge toggle, Leiden Subsystem clustering (collapsed by default), viewport culling (`60 fps` at `3,000–4,000+` nodes), bi-temporal slider, and `EXTRACTED`/`INFERRED` provenance badges.
  - Compact Activity Meter pill in the desktop shell header + detailed daily breakdown in Stats showing net-positive vs net-negative sessions with explicit `~est` separation.
  - Dedicated scoped copilot tab (`AgentView`) restricted to graph-grounded Q&A, architectural audits, session handover generation, and open Doubt resolution. Every architectural claim must cite at least one Action or Code Symbol ID; otherwise it returns `Insufficient Graph Evidence`. Outbound calls strictly obey the Egress Gate.
- **Release Trust & Remote Gateway (`ADR-0003`):**
  - Dedicated Tauri auto-updater signing keypair, GitHub Artifact Attestations + Sigstore Cosign, SignPath.io Windows Authenticode signing, OIDC Trusted Publishing for registries, and automated SemVer releases aligned across all manifests and tags.
  - Package Remote Streamable HTTP MCP (2026-07-28 spec: stateless POST + SSE response stream, Origin validation) and OAuth 2.1 / GitHub SSO + RBAC + opt-in delta sync inside a **separate workspace crate** (`knox-gateway`) sharing `KnoxKernel` with Local STDIO. Never expose raw RelateDB serving to untrusted networks.

---

## Testing Decisions

A good test exercises **external behavior across the highest practical seam** without asserting on SQL strings, Cypher internals, or private struct layouts.

### Testing Seams (Highest-Level First)
1. **`KnoxKernel` Seam (Primary Test Surface):**
   - Test all 8 workflow operations, token budgeting (`800`-token default trace cap), `R01–R10` soft-filtering (`{ committed_ids, skipped_noise }`), Egress Gate enforcement (blocking outbound sockets when disabled), bi-temporal supersession, and `Insufficient Graph Evidence` grounding through `KnoxKernel` with injected fakes.
2. **`KnoxStore` Seam (Adapter Parity & Concurrency):**
   - Run one shared contract test suite against `FakeStore`, `SqliteAdapter` (read-only migration parity), and `RelateAdapter` (Parquet Directory + broker).
   - Run a 4-process concurrency stress test (simulated desktop, MCP STDIO, CLI, and git hook issuing concurrent reads/writes) asserting zero lock failures and live WAL visibility.
   - Verify one-way migration parity (action, edge, session, and guardrail counts) from real v11 SQLite snapshots.
3. **`CodeGraphImporter` Seam:**
   - Test streaming JSON import, exact `EXTRACTED` vs fuzzy `INFERRED` Bridge Edge tagging, symbol deletion/rename soft-invalidation (`closedAt`), and hook lockfile/debounce safety.
4. **End-to-End Token Benchmark Seam:**
   - 3-arm A/B harness (No Knox vs Flat Knox vs Lean Graph Traversal) over 10 multi-file task fixtures logging all 5 token cost terms separately.
5. **Transport & Gateway Seam:**
   - Verify Local STDIO and Remote Streamable HTTP expose the identical `<= 8` tool contract, enforce OAuth 2.1 authentication (`401` when unauthenticated), validate `Origin`, and run smoke tests across Claude Code, Cursor, Gemini CLI, and Antigravity.

### Prior Art in Codebase
- Existing integration tests covering MCP, storage, graph, ingestion, migration, scale, trust, and truth behaviors (`tests/`).
- Existing multi-process STDIO stress harness (`tests/stress_stdio.py`).
- Existing UI unit tests (`ui/src/__tests__/`).

---

## Out of Scope

- Embedding Python, Node, or Docker runtimes inside the local Knox binary.
- Building a full IDE or autonomous multi-file code editing loop inside the inbuilt copilot tab.
- Maintaining permanent dual-write production parity across both SQLite and RelateDB.
- Exposing raw RelateDB network serving directly to the public internet.
- Committing binary Parquet or WAL files into git repositories.
- Dropping deterministic `R01–R10` ingestion rules in favor of LLM-only parsing.
- General-purpose non-code document/PDF RAG storage unrelated to repository architecture.

---

## Further Notes

- **Issue Tracker Notice:** No remote issue tracker or automated label configuration is connected in this session. Once you configure one (or run `/setup-matt-pocock-skills`), this spec can be published directly with the `ready-for-agent` label.
- **Execution Order:** Follow the phased gate plan in `IMPLEMENTATION_PLAN.md` (`Gate 0` → `Gate 3`). Only the default lean-traversal heuristic waits on Gate 0's A/B benchmark data; CI repair, `KnoxStore` sealing, and release signing can proceed in parallel.
