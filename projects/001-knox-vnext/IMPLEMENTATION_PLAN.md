# Knox vNext — Overall Implementation Plan

**Source Basis:**
- [Knox vNext — Research, Validation & Architecture Plan.md](file:///d:/Knox/projects/001-knox-vnext/Knox%20vNext%20—%20Research,%20Validation%20&%20Architecture%20Plan.md) (Items 1–14)
- [ARC-001-OAPR-v1.0.md](file:///d:/Knox/projects/001-knox-vnext/ARC-001-OAPR-v1.0.md) (O-AA v2.0 Product Architecture)
- [GLOSSARY.md](file:///d:/Knox/GLOSSARY.md) (Canonical Domain Terminology)
- Accepted ADRs:
  - [ADR-0001: RelateDB Parquet Directory Store + Headless Broker](file:///d:/Knox/docs/adr/0001-relate-parquet-and-headless-broker.md)
  - [ADR-0002: Live Profiles Outside Git + Opt-In JSONL Export](file:///d:/Knox/docs/adr/0002-profile-outside-git-and-jsonl-export.md)
  - [ADR-0003: Separate `knox-gateway` Crate](file:///d:/Knox/docs/adr/0003-separate-knox-gateway-crate.md)

**Baseline Audited:** `d:\Knox` (`Cargo.toml` v2.1.0, `package.json` v2.1.0, `ui/package.json` v2.1.0, `rust-version = "1.85"`, `rusqlite 0.31`, schema v11, 8 MCP tools in [tools.rs](file:///d:/Knox/src/mcp/tools.rs), latest GitHub Release `v1.2.0`).

---

## 0. Master Coverage Matrix (Items 1–14 → Phases → Files)

| # | Research Plan Item | Phase / Gate | ADR / Seam | Primary Code Locations |
| :-: | :--- | :---: | :--- | :--- |
| 1 | RelateDB (replace SQLite) | Phase 1 (G1) | `ADR-0001`, `KnoxStore` | `src/storage/`, `src/commands/broker.rs`, `src/commands/migrate.rs`, `Cargo.toml` |
| 2 | Multi-Tier Profiles | Phase 1 (G1) | `ADR-0002` | `src/core/profile.rs`, `src/storage/registry.rs`, `src/commands/transfer.rs` |
| 3 | Graphify Code-to-KG Import | Phase 2 (G1) | `CodeGraphImporter` | `src/ingest/graphify.rs`, `src/commands/hook.rs`, `src/commands/trace.rs` |
| 4 | Online Integration & Auth | Phase 6 (G3) | `ADR-0003` | `crates/knox-gateway/` (new workspace crate), `projects.egress` gate |
| 5 | Knowledge Graph UI | Phase 4 (G2) | Dual-Layer Canvas | `ui/src/components/graph/`, `KnoxGraphCanvas.tsx`, `GraphToolbars.tsx` |
| 6 | Lean Traversal Token Validation | Phase 0 (G0) | Token Harness | `fixtures/`, `tests/test_bench.rs`, `src/metrics.rs` |
| 7 | Publish Key (Open Source) | Phase 5 (G3) `[DEFERRED — LATER]` | Release Trust | `.github/workflows/release.yml`, `src-tauri/tauri.conf.json` |
| 8 | Specs & Product Standards | Phase 0 (G0) | CI / SemVer | `.github/workflows/ci.yml`, `src/storage/subgraph.rs`, `docs/rfcs/` |
| 9 | Activity Meter (Saved Tokens) | Phase 3 (G2) | `TokenLedger` | `src/storage/telemetry.rs`, `ui/src/components/layout/`, `StatsView.tsx` |
| 10 | MCP / Agent-Driven Ingestion | Phase 3 (G2) | Tier 1 + Tier 2 | `src/ingest/rules.rs`, `src/mcp/handlers/record.rs`, `src/mcp/handlers/handoff.rs`, `src/models/router.rs` |
| 11 | Local & Remote MCP + Benchmark | Phase 6 (G3) | `ADR-0003`, `KnoxKernel` | `src/mcp/server.rs`, `src/mcp/handlers/`, `crates/knox-gateway/` |
| 12 | KG Insertion Token Overhead Check | Phase 0 & 3 | Token Harness | `fixtures/`, `tests/test_bench.rs`, `src/commands/hook.rs` |
| 13 | Tracing (Causal + OTel Spans) | Phase 2 & 3 | Dual-Track | `src/commands/trace.rs`, `src/core/telemetry.rs`, `src/commands/doctor.rs` |
| 14 | Inbuilt Agent AI Tab | Phase 4 (G2) | Grounded Copilot | `ui/src/components/views/AgentView.tsx`, `src/commands/ask.rs` |

---

## 1. Execution Dependency Graph

```mermaid
flowchart LR
    P0["Phase 0 (G0): CI Green, SemVer & A/B Token Harness"]
    P1A["Phase 1A (G1): Seal KnoxDb::conn() & KnoxStore Seam"]
    P1B["Phase 1B (G1): RelateAdapter + Headless Broker + Profiles"]
    P2["Phase 2 (G1): Graphify JSON Importer & Cypher Trace"]
    P3["Phase 3 (G2): Hybrid Ingestion, OTel Spans & TokenLedger"]
    P4["Phase 4 (G2): Dual-Layer KG UI & Grounded AgentView"]
    P5["Phase 5 (G3) [DEFERRED — LATER]: External Signing Keys & Trust"]
    P6["Phase 6 (G3): crates/knox-gateway (Streamable HTTP + OAuth 2.1)"]

    P0 --> P1A
    P1A --> P1B
    P1B --> P2
    P2 --> P3
    P2 --> P4
    P3 --> P4
    P0 --> P5
    P3 --> P6
```

**Parallelism Rule:**
- **Phase 0** (`P0`) and **Phase 1A** (`KnoxStore` sealing) can start immediately in parallel — only the *default lean-traversal heuristic* waits on Phase 0's A/B benchmark CSV.
- **Phase 5** (signing keys & release provenance) has zero dependency on `RelateDB` and can ship independently once Phase 0 CI is green.

---

## 2. Phase-by-Phase Implementation Plan

### Phase 0 (Gate 0 — Week 1): Baseline Hygiene, Standards & Honest A/B Token Harness
**Items Covered:** `#6`, `#8`, `#12`

#### 0.1 Fix CI & Schema/Code Drift
- **Files:**
  - [.github/workflows/ci.yml](file:///d:/Knox/.github/workflows/ci.yml)
  - [src/storage/subgraph.rs](file:///d:/Knox/src/storage/subgraph.rs#L10-L11)
  - `src/storage/migrations.rs` (verify v9 edge `CHECK` constraint)
- **Tasks:**
  1. Reproduce and fix all failing `lint` (`cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `pnpm --dir ui build`) and `test-and-build` jobs.
  2. Resolve the `'parent'` edge drift in `CAUSAL_EDGE_SQL_FILTER` ([subgraph.rs](file:///d:/Knox/src/storage/subgraph.rs#L10-L11)) so SQLite queries match v9's `CHECK` constraint exactly (add regression test).
  3. Enable branch protection on `main` requiring green `lint` and `test-and-build` (Ubuntu, macOS, Windows).

#### 0.2 Release & Metadata Alignment
- **Files:** `Cargo.toml`, `package.json`, `ui/package.json`, `src-tauri/tauri.conf.json`, `docs/rfcs/TEMPLATE.md`
- **Tasks:**
  1. Verify all four version fields declare `2.1.0`; cut a clean `v2.1.0` GitHub Release (closing the gap from `v1.2.0`).
  2. Populate GitHub repository description, homepage, and topics (`knowledge-graph`, `mcp`, `ai-agents`, `rust`, `tauri`).
  3. Create `docs/rfcs/TEMPLATE.md` for future RFCs and link [GLOSSARY.md](file:///d:/Knox/GLOSSARY.md) and `docs/adr/`.

#### 0.3 End-to-End 3-Arm A/B Token Benchmark Harness
- **Files:**
  - `fixtures/` (keep `F1–F5`, add 10 multi-file engineering task fixtures `T01`–`T10`)
  - [src/metrics.rs](file:///d:/Knox/src/metrics.rs)
  - `tests/test_bench.rs`
- **Tasks:**
  1. Author 10 realistic task fixtures spanning: bug root-cause (`3`), refactor blast-radius (`4`), ADR/guardrail compliance (`2`), and short 1–3 turn single-file edit (`1` control arm).
  2. Implement a deterministic benchmark runner comparing three arms on identical prompts:
     - **Arm A (No Knox):** simulated IDE grep + full file reads.
     - **Arm B (Flat Knox):** `knox_context` top-K without graph traversal.
     - **Arm C (Lean Graph Traversal):** 1–3 hop traversal capped at `DEFAULT_TRACE_BUDGET = 800` tokens.
  3. Record all five cost terms separately — never blended:
     $$\text{Total Tokens} = \text{Schema Tax} + \text{Write Tax} + \text{KG Read Tokens} + \text{File Read Tokens} + \text{Output Tokens}$$
  4. Write machine-readable JSON/CSV results under `audits/token_benchmark_baseline.json` documenting break-even task classes.

- **Gate 0 Verification Commands:**
  ```powershell
  cargo fmt --all -- --check
  cargo clippy --workspace --all-targets -- -D warnings
  pnpm --dir ui build
  cargo test --workspace
  cargo test --test test_bench -- --nocapture
  ```
- **Exit Criteria:** `4/4` CI checks green; `v2.1.0` release published; baseline A/B token report committed.

---

### Phase 1 (Gate 1 — Weeks 2–3): Deep `KnoxStore` Seam, `RelateAdapter`, Headless Broker & Multi-Tier Profiles
**Items Covered:** `#1`, `#2` | **ADRs:** `ADR-0001`, `ADR-0002`

#### 1A. Seal `KnoxDb::conn()` & Introduce Deep Module Seams
- **Files:**
  - [src/storage/mod.rs](file:///d:/Knox/src/storage/mod.rs)
  - [src/storage/db.rs](file:///d:/Knox/src/storage/db.rs)
  - `src/storage/store.rs` (new — `KnoxStore` trait + DTOs)
  - `src/storage/sqlite_adapter.rs` (new — wraps `KnoxDb`)
  - `src/storage/fake_store.rs` (new — in-memory fake for fast tests)
  - `src/kernel.rs` (new — `KnoxKernel` owning the 8 workflow operations + invariants)
- **Tasks:**
  1. Define the **small, high-level `KnoxStore` trait** (no CRUD table methods):
     - `record_batch(tx: WriteBatch) -> KnoxResult<WriteReceipt>` (returns `{ committed_ids, skipped_noise }`)
     - `read_context(scope: ContextScope, budget: usize) -> KnoxResult<ContextResult>`
     - `trace(anchor: TraceAnchor, opts: TraceOpts) -> KnoxResult<TraceResult>`
     - `check_guardrails(req: GuardrailCheck) -> KnoxResult<GuardrailReport>`
     - `import_code_graph(delta: CodeDelta) -> KnoxResult<ImportReceipt>`
     - `close_session(session_id: SessionId, budget: usize) -> KnoxResult<HandoffDigest>`
     - `health() -> KnoxResult<StorageStats>`
  2. Change `KnoxDb::conn()` visibility from `pub` to `pub(crate)` inside `storage/` (and ultimately private to `sqlite_adapter.rs`). Remove all `.conn()` calls outside `src/storage/` (such as `src/commands/ingest.rs:207` and `src/commands/record.rs:594,643`).
  3. Port SQLite v9's 8 triggers into Rust write-guards inside `src/storage/guards.rs` so every adapter enforces identical invariants (valid edge types, non-null causal references, bi-temporal `closedAt` monotonicity).
  4. Introduce `KnoxKernel::new(store, ledger, router)` accepting dependencies via trait objects (`Arc<dyn KnoxStore>`, `Arc<dyn TokenLedger>`, `Arc<ModelRouter>`), hiding budgeting, `R01–R10` soft-filtering, provenance tags, egress checks, and OTel span emission behind the 8 workflow methods.

#### 1B. `RelateAdapter` (Parquet Directory) & Headless `knox broker`
- **Files:**
  - [Cargo.toml](file:///d:/Knox/Cargo.toml) (bump `rust-version` from `"1.85"` → `"1.88"`, add `relate = "1.7"`)
  - `src/storage/relate_adapter.rs` (new — Parquet Directory Store + `OpenMode::Follow`)
  - `src/storage/schema_cypher.rs` (new — node labels `:Action`, `:Action:Decision`, `:Action:Doubt`, `:Action:Guardrail`, `:Session`, `:Project`, `:CodeFile`, `:CodeSymbol`, `:Subsystem`, vector & fulltext indexes)
  - `src/broker/mod.rs`, `src/broker/daemon.rs`, `src/broker/client.rs` (new — IPC protocol over named pipe on Windows / Unix domain socket on Linux & macOS)
  - `src/commands/broker.rs` (new — `knox broker start|status|stop`)
  - [src/commands/migrate.rs](file:///d:/Knox/src/commands/migrate.rs) (add `knox migrate relate`)
- **Tasks:**
  1. Bump MSRV to `1.88` in `Cargo.toml` and CI workflows.
  2. Configure `RelateAdapter` with:
     - **Parquet Directory Store** (not `.rl` bundle)
     - Atomic commit chunking strictly `< 64 MiB` per WAL record
     - Configurable `logical_graph_size_limit` per profile (RAM guardrail)
     - Bi-temporal schema: `:Action` as base label with additive subtype labels (`:Action:Decision`, `:Action:Doubt`, `:Action:Guardrail`), soft-invalidation via `closedAt` + `SUPERSEDES` edges (never hard delete).
  3. Implement headless `knox broker`:
     - Single process owning `OpenMode::ReadWrite` per Profile.
     - Auto-started on demand by the first mutating CLI/MCP/Hook/Tauri call.
     - Clean idle shutdown after configurable timeout (default: `5 minutes`).
     - All readers (Tauri desktop, MCP STDIO, CLI, Git hook) open `OpenMode::Follow` for lock-free live WAL reads and send writes over IPC.
  4. Implement one-way `knox migrate relate --from <knox.db> --profile <repo-id>` using `SqliteAdapter` as read-only source. Verify action count, edge count, session count, and guardrail parity.
  5. Keep `SqliteAdapter` strictly for migration + parity tests (no dual-write production mode).

#### 1C. Multi-Tier Profiles (`ADR-0002`)
- **Files:**
  - `src/core/profile.rs` (new — `ProfileId`, path resolution `~/.knox/profiles/<repo-id>/`)
  - `src/storage/registry.rs`
  - [src/commands/transfer.rs](file:///d:/Knox/src/commands/transfer.rs)
- **Tasks:**
  1. Resolve isolated Parquet store per git repo at `~/.knox/profiles/<repo-id>/` (derived from canonical git remote or root path hash). Never commit Parquet/WAL segments into git.
  2. Tag every `:Action` and `:Session` with `author_id` / `git_email` via RelateDB `Connection::set_principal`.
  3. Implement opt-in `knox export decisions` / `knox import decisions` reading/writing human-diffable `.knox/shared-decisions.jsonl`.
  4. Support mounting an optional read-only organization guardrail overlay profile alongside the local repo profile.

- **Gate 1 Verification Commands:**
  ```powershell
  cargo test --workspace
  python tests/stress_stdio.py   # extend to 4 concurrent clients (desktop sim, MCP, CLI, hook)
  cargo test --test test_migrate
  ```
- **Exit Criteria:** Zero `.conn()` calls outside `src/storage/`; zero `Error::Locked` under 4-process write stress; 100% migration parity from a real v11 `knox.db` snapshot.

---

### Phase 2 (Gate 1 — Week 4): Graphify Code-to-KG Bridge & Native Cypher Tracing
**Items Covered:** `#3`, `#13` (Track A)

- **Files:**
  - `src/ingest/graphify.rs` (new — pure Rust streaming `graphify-out/graph.json` importer; zero embedded Python)
  - `src/commands/import.rs` (new — `knox import graphify <path>`)
  - [src/commands/hook.rs](file:///d:/Knox/src/commands/hook.rs)
  - [src/commands/trace.rs](file:///d:/Knox/src/commands/trace.rs)
- **Tasks:**
  1. Define the `CodeGraphImporter` seam (`load_delta(path, prev_cursor) -> KnoxResult<CodeDelta>`), with `GraphifyJsonAdapter` as production adapter and fixture fake for tests.
  2. Stream `graphify-out/graph.json` into RelateDB chunks (`< 64 MiB` WAL records) creating/updating:
     - Nodes: `:CodeFile`, `:CodeSymbol`, `:Subsystem`
     - Edges: `:CALLS`, `:IMPORTS`, `:IN_SUBSYSTEM`
     - Provenance metadata: preserve `EXTRACTED` vs `INFERRED` on every edge.
  3. **Bridge Edge matching rule (`Q7`):**
     - Exact normalized repo-relative path + symbol name → Bridge Edges `[:DECIDED_ON]` / `[:AFFECTS_SYMBOL]` tagged `EXTRACTED`.
     - Heuristic/fuzzy matches → tagged `INFERRED` and never silently merged with exact matches.
  4. **Soft-invalidation rule (`Q8`):** When a `:CodeFile` or `:CodeSymbol` disappears from a newer `graph.json`, set `closedAt` instead of deleting so historical Decisions never have dangling edges.
  5. **Hook guardrail:** Trigger `graphify update .` + incremental `knox import graphify` from git `post-commit` hook using a single-instance lockfile and debounce window (avoid concurrent monorepo CPU spikes).
  6. **Track A Causal + Code Tracing:** Replace `petgraph` + SQLite CTE calls in [trace.rs](file:///d:/Knox/src/commands/trace.rs) with native RelateDB Cypher `shortestPath` spanning both `:Action` and `:CodeSymbol` nodes, strictly budgeted to `DEFAULT_TRACE_BUDGET = 800` tokens.
  7. Keep `src/graph/` (`petgraph`) internal to `SqliteAdapter` only for migration/parity tests.

- **Gate 2 (Track A) Verification Commands:**
  ```powershell
  cargo test --test test_graph
  knox import graphify graphify-out/graph.json
  knox trace --file-path src/storage/db.rs --depth 3
  ```
- **Exit Criteria:** `knox_trace` spans Code + Decision layers in `< 50 ms` p95 on a 10k-node graph; zero dangling Bridge Edges after symbol rename/delete fixture test; zero Python bundled in `knox.exe`.

---

### Phase 3 (Gate 2 — Week 5): Hybrid Ingestion, OTel Span Tracing & Net TokenLedger
**Items Covered:** `#9`, `#10`, `#12`, `#13` (Track B)

#### 3.1 Hybrid 2-Tier Ingestion (`#10`, `#12`)
- **Files:**
  - [src/ingest/rules.rs](file:///d:/Knox/src/ingest/rules.rs) (keep `R01–R10` as Tier 1)
  - `src/mcp/handlers/record.rs`
  - `src/mcp/handlers/handoff.rs`
  - [src/models/router.rs](file:///d:/Knox/src/models/router.rs)
- **Tasks:**
  1. Keep `R01–R10` untouched as the zero-cost Tier 1 baseline filter (and git `post-commit` hook + `knox scan` for routine edit capture out-of-band).
  2. Update `knox_record` (`Q9`) to run `R01–R10` soft-filtering on incoming batches: accept high-signal entries (`decision`, `doubt`, `guardrail`, `fix`) and return `{ committed_ids, skipped_noise, warnings }` instead of failing the batch on trivial chatter.
  3. Optimize `knox_handoff` as a single batched end-of-session write (minimizing live Write Tax).
  4. Add optional async transcript distillation pass using existing `ModelRouter` — defaults to local Ollama/llama.cpp; remote BYOK providers unlock only when `projects.egress = 1`.

#### 3.2 Track B Observability Spans (`#13`)
- **Files:**
  - `src/core/telemetry.rs` (new — OpenTelemetry-compatible local span struct + JSONL writer + optional OTLP exporter)
  - [src/commands/doctor.rs](file:///d:/Knox/src/commands/doctor.rs)
- **Tasks:**
  1. Emit one structured span per `KnoxKernel` call capturing: `trace_id`, `span_id`, `tool`, `profile_id`, `latency_ms`, `query_plan_ms`, `rows_returned`, `schema_tax`, `write_tokens`, `read_tokens`, `cache_hit`, `error`.
  2. Write spans asynchronously to `~/.knox/profiles/<repo-id>/telemetry/spans.jsonl` (rotated by size).
  3. Surface p50/p95 latency, slow Cypher plans, broker restarts, and `egress` state in `knox doctor`.

#### 3.3 Honest `TokenLedger` & Net Activity Meter (`#9`)
- **Files:**
  - `src/core/ledger.rs` (new — `TokenLedger` seam + `JsonlLedgerAdapter` + `InMemoryLedger`)
  - `ui/src/components/layout/AppShell.tsx` (or top bar component)
  - [ui/src/components/views/StatsView.tsx](file:///d:/Knox/ui/src/components/views/StatsView.tsx)
  - `src-tauri/src/commands/` (expose `get_token_ledger_summary` IPC command)
- **Tasks:**
  1. Compute and store exact **measured** overhead (`schema_tax`, `write_tokens`, `read_tokens`) separately from conservative **estimated** avoided raw file tokens (`~est`) (`Q10`).
  2. Add compact **Activity Meter** pill in desktop shell header showing: active MCP status + session net tokens saved (clearly flagging `~est` basis) — colored amber/red if a short session is net negative.
  3. Upgrade `StatsView.tsx` with daily trend chart, per-tool breakdown, and net-positive vs. net-negative session counts (no vanity format-compression headline ratios).

- **Exit Criteria:** Every MCP call emits a JSONL span; `knox_record` returns `{ committed_ids, skipped_noise }`; `StatsView.tsx` clearly separates measured vs `~est` tokens; Phase 0 benchmark re-run confirms net savings on multi-session fixtures.

---

### Phase 4 (Gate 2 — Week 6): Dual-Layer Knowledge Graph UI & Scoped `AgentView.tsx`
**Items Covered:** `#5`, `#14`

#### 4.1 Dual-Layer KG Canvas (`#5`)
- **Files:**
  - [ui/src/components/graph/KnoxGraphCanvas.tsx](file:///d:/Knox/ui/src/components/graph/KnoxGraphCanvas.tsx)
  - [ui/src/components/graph/GraphToolbars.tsx](file:///d:/Knox/ui/src/components/graph/GraphToolbars.tsx)
  - `ui/src/components/graph/CodeNode.tsx` (new)
  - `ui/src/components/graph/SubsystemClusterNode.tsx` (new)
  - `ui/src/components/graph/TemporalSlider.tsx` (new)
  - `ui/src/components/graph/GraphLegend.tsx`
- **Tasks:**
  1. Add **Layer Toggle** in `GraphToolbars.tsx`: `Code Layer (Graphify)` | `Decision Layer (Knox)` | `Unified Bridge` (highlighting `:DECIDED_ON` / `:AFFECTS_SYMBOL` cross-links).
  2. Add **Leiden Subsystem Clustering**: render `:Subsystem` clusters collapsed by default, expand-on-click, keeping React Flow + `d3-force` Cosmos Orb Mode at `60 fps` on `3,000–4,000+` nodes.
  3. Add **viewport / neighborhood culling** for nodes outside view bounds or beyond selected hop radius.
  4. Add **Bi-Temporal Timeline Slider** filtering `validFrom` / `closedAt` so superseded `:Action:Decision` and deleted `:CodeSymbol` nodes fade visually rather than disappearing.
  5. Add **Provenance Badges** distinguishing `EXTRACTED` AST facts from `INFERRED` heuristic/model edges.

#### 4.2 Scoped Graph-Grounded Copilot (`AgentView.tsx`) (`#14`)
- **Files:**
  - `ui/src/components/views/AgentView.tsx` (new)
  - `ui/src/App.tsx` (add navigation tab)
  - [src/commands/ask.rs](file:///d:/Knox/src/commands/ask.rs)
- **Tasks:**
  1. Build `AgentView.tsx` strictly as a **graph-grounded workspace copilot** (never a file-editing IDE clone) supporting:
     - Natural-language Q&A over unified Code + Decision layers
     - `/architectural-audit` workflow
     - `/session-handover` generator
     - Open `:Action:Doubt` resolution queue
  2. **Strict Grounding Contract (`Q12`):** Require every architectural claim to cite at least one `:Action` or `:CodeSymbol` node ID, rendered as clickable chips that open the side-by-side subgraph citation preview. Return `"Insufficient graph evidence"` visibly when unsupported.
  3. Route exclusively through `ModelRouter` respecting `projects.egress` (local Ollama/llama.cpp default; BYOK locked when `egress = 0`).

- **Exit Criteria:** `pnpm --dir ui build` and `pnpm --dir ui test` pass; smooth 60 fps pan/zoom on a 3,000-node Graphify fixture; `AgentView.tsx` returns `"Insufficient graph evidence"` on ungrounded test prompts and blocks outbound API calls when `egress = 0`.

---

### Phase 5 (Gate 3 — Week 7) `[DEFERRED — LATER]`: Open-Source Release Trust Chain
**Items Covered:** `#7`, `#8` (Item 7 external signing/trust accounts deferred; automated SemVer PR workflow tracked separately under Item 8)

> [!NOTE]
> **`[DEFERRED — LATER]` per user request:** External signing, notarization, and registry-trust onboarding are deferred until needed for public distribution.
>
> **Already wired today:**
> - `actions/attest-build-provenance@v2` is already configured in [release.yml](file:///d:/Knox/.github/workflows/release.yml#L129-L138) for both the release archives (`.tar.gz` / `.zip`) and the Windows NSIS installer (`Knox_*_x64-setup.exe`).
> - Automated Conventional Commit → SemVer release PRs are wired via `.github/workflows/release-plz.yml` and [release-plz.toml](file:///d:/Knox/release-plz.toml) (`command: release-pr`, `publish = false`).
>
> **Deferred external accounts / secrets:**
> 1. `TAURI_SIGNING_PRIVATE_KEY` (+ password) and Tauri updater public key embedding in `src-tauri/tauri.conf.json`
> 2. **Sigstore Cosign** keyless/keyed artifact signing across all 4 release targets
> 3. **SignPath.io** Windows Authenticode signing (to remove SmartScreen warnings on `Knox_*_x64-setup.exe`)
> 4. **Apple Developer ID** certificate & notarization for macOS builds
> 5. **OIDC Trusted Publishing** for future `crates.io` / `npm` / Homebrew wrapper packages

- **Files (when resumed):**
  - [.github/workflows/release.yml](file:///d:/Knox/.github/workflows/release.yml)
  - [src-tauri/tauri.conf.json](file:///d:/Knox/src-tauri/tauri.conf.json)
  - [release-plz.toml](file:///d:/Knox/release-plz.toml)
- **Deferred Tasks:**
  1. Generate dedicated Tauri updater keypair; store `TAURI_SIGNING_PRIVATE_KEY` (+ password) in GitHub Actions Secrets and embed only the public key in `src-tauri/tauri.conf.json`.
  2. Add Sigstore Cosign signing alongside the already-wired `actions/attest-build-provenance@v2` steps across all 4 release targets (Linux x64, macOS x64/arm64, Windows x64 NSIS).
  3. Submit application to [SignPath.io](https://signpath.io/) for free OSS Windows Authenticode signing to eliminate SmartScreen warnings on `Knox_*_x64-setup.exe`. Document macOS Developer ID notarization trigger criteria.
  4. Configure OIDC Trusted Publishing for any future `crates.io` / `npm` / Homebrew wrapper packages (zero long-lived API tokens).

- **Exit Criteria (when resumed):** `gh attestation verify` passes on all 4 release artifacts; Sigstore Cosign and Tauri updater signatures verify cleanly; Windows/macOS installers are signed; zero long-lived registry keys stored in GitHub Secrets.

---

### Phase 6 (Gate 3 — Week 8+): `crates/knox-gateway`, Remote Streamable HTTP MCP & Multi-User Auth
**Items Covered:** `#4`, `#11` | **ADR:** `ADR-0003`

- **Files:**
  - `Cargo.toml` (add `"crates/knox-gateway"` to `[workspace].members`)
  - `crates/knox-gateway/` (new crate: Axum/Tokio HTTP server, OAuth 2.1 / OIDC GitHub SSO verifier, Org/Team RBAC, delta sync API, stateless `/mcp` POST + SSE Streamable HTTP transport per 2026-07-28 MCP spec)
  - [src/mcp/server.rs](file:///d:/Knox/src/mcp/server.rs) (thin `StdioTransport` calling `KnoxKernel`)
  - `src/mcp/handlers/` (shared pure handler layer used by both transports)
  - `.github/workflows/ci.yml` (add cross-IDE integration matrix)
- **Tasks:**
  1. Refactor `src/mcp/server.rs` so `StdioTransport` is a thin JSON-RPC adapter over `KnoxKernel` (preserving `TOOL_COUNT == 8` invariant in [tools.rs](file:///d:/Knox/src/mcp/tools.rs)).
  2. Create `crates/knox-gateway` (keeping `knox.exe` zero-bloat with zero HTTP/OAuth server dependencies):
     - Stateless **Streamable HTTP** endpoint (`/mcp` POST returning JSON or SSE stream per 2026-07-28 MCP spec; strict `Origin` header validation; legacy HTTP+SSE not implemented).
     - **OAuth 2.1 / OIDC** with GitHub SSO + Org/Team RBAC mapping GitHub permissions to read/write repo scopes.
     - **Opt-in delta sync** of `:Action:Decision` and `:Action:Guardrail` overlays strictly behind `projects.egress = 1`.
     - **Hard rule:** never expose raw `relate serve` to the network.
  3. Add CI integration smoke matrix validating MCP tool discovery & round-trip against **Claude Code**, **Cursor**, **Gemini CLI**, and **Antigravity** across Windows, macOS, and Linux.

- **Exit Criteria:** Unauthenticated `/mcp` requests return `401`; `egress = 0` projects reject outbound sync with explicit error; `knox.exe` binary size/dependency tree contains zero `knox-gateway` server crates; `TOOL_COUNT == 8` holds across both STDIO and Streamable HTTP.

---

## 3. Non-Negotiable Safety & Regression Guardrails

1. **Pure Rust Local Binary:** Zero embedded Python, Docker, Node, or HTTP/OAuth server crates inside `knox.exe`.
2. **Egress Default = `0`:** Automated socket-blocking test verifies zero outbound LLM or sync calls when `projects.egress = 0`.
3. **Single Writer Only:** No process outside `knox broker` may open a RelateDB Profile `ReadWrite`.
4. **No Hard Deletes:** Decisions and removed Code Symbols are soft-invalidated via `closedAt` (+ `SUPERSEDES` where applicable).
5. **Active MCP Tool Cap `<= 8`:** Enforced by `test_all_tools_count_and_names` in [src/mcp/tools.rs](file:///d:/Knox/src/mcp/tools.rs).
6. **Honest Token Reporting:** Measured overhead and `~est` avoided tokens are never blended into an unlabelled ratio.
7. **Rollback Plan:** Because `knox migrate relate` is one-way *from a copy* of `knox.db`, keep the original `knox.db` untouched as `knox.db.v11.bak` during the Gate 1 transition so any user can roll back cleanly to `v2.1.0`.

---

## 4. Recommended Immediate First Sprint (Next 5 Working Days)

1. Fix CI (`lint` + `test-and-build`) and `'parent'` edge drift in [subgraph.rs](file:///d:/Knox/src/storage/subgraph.rs).
2. Publish aligned `v2.1.0` GitHub Release + repo metadata + `docs/rfcs/TEMPLATE.md`.
3. Seal `KnoxDb::conn()` behind `pub(crate)` inside `src/storage/` and draft `src/storage/store.rs` (`KnoxStore` trait).
4. Add `T01`–`T10` fixtures and run the baseline 3-arm A/B token harness in `tests/test_bench.rs`.
