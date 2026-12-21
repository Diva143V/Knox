# Agile Product Architecture — Knox vNext

## Document Control

| Field | Value |
| :--- | :--- |
| **Document ID** | `ARC-001-OAPR-v1.0` |
| **Product** | Knox — Local-First Causal Engineering Knowledge Graph & Agent Memory Platform |
| **Version** | `1.0` (vNext Target Architecture — Baseline `v2.1.0` in `Cargo.toml` / `package.json`) |
| **Status** | Draft for Architecture & Product Review |
| **Owner** | Knox Core Product Team (Diva / Lead Architect & Product Owner) |
| **Created** | `2026-12-21` |
| **Last Updated** | `2026-12-21` |
| **Review Cycle** | Per sprint cycle (2-week cadence) |
| **Classification** | Internal / Open-Source Public-Ready |
| **Framework** | The Open Group *Open Agile Architecture™ Standard, Version 2.0* (C262), Chapter 12 — Product Architecture |

> **Prerequisite Artifact Status**
> - Architecture Principles (`ARC-000-PRIN-*`): Missing — product principles are derived directly from O-AA v2.0 axioms below; run `$arckit-principles` to formalize cross-project policy.
> - O-AA ADM Lite (`ARC-001-OAAL-*`): Not yet generated — vision and wave context synthesized from the audited Knox vNext 14-point research plan.
> - Business Capability Map (`ARC-001-BPCM-*`): Missing — capability boundaries derived from codebase inspection of `src/`, `src-tauri/`, and `ui/`.
> - Requirements (`ARC-001-REQ-*`): Missing — functional/non-functional items are mapped inside the backlog epics below; run `$arckit-requirements` for formal FR/NFR numbering.
> - Stakeholder Analysis (`ARC-001-STKE-*`): Missing — stakeholder goals synthesized for Solo Developer, Team Tech Lead, Open-Source Maintainer, and AI Coding Agent personas.

---

## 1. Executive Summary: The "100x Better" Thesis

Knox today (`v2.1.0`) is a promising local-first Rust + Tauri v2 + SQLite memory tool for AI coding agents. It has clean layering (`core` → `storage` → `graph` → `commands` → `mcp` → `cli`), an 8-tool MCP surface (`src/mcp/tools.rs`), deterministic transcript ingestion (`R01–R10`), and a React Flow / D3 Cosmos UI (`ui/src/components/`).

**Why Knox is currently 1x, not 100x:**

1. It stores **decisions without code structure** (shallow `action_files`/`action_symbols`, no AST call graph).
2. It uses **4-process SQLite WAL contention** instead of a graph-native engine with explicit write ownership.
3. It claims **token savings using a vanity metric** (`src/metrics.rs` compares compact digest vs JSON of the same already-fetched actions, not end-to-end net tokens vs no-Knox).
4. It asks agents to **burn live chat tokens** to record memory instead of capturing routine changes out-of-band (git hooks, AST diffs, end-of-session handoffs).
5. It ships with **failing CI, version drift** (GitHub Release `v1.2.0` vs `Cargo.toml` `v2.1.0`), **unsigned binaries**, and **no open-source trust chain**.

**The 100x Leverage Formula:**

$$\text{Knox 100x} = (\text{Structural Truth [Graphify AST]} \bowtie \text{Causal Truth [Knox Decisions]}) \times \text{Zero-Tax Capture} \times \text{Proven Net Token Savings} \times \text{Trustworthy Multi-User Sync}$$

Making Knox **100x better** does not mean adding 100 features. It means turning Knox from *"another passive agent note-taking DB"* into **the single sub-millisecond, zero-Docker, bi-temporal Code + Decision Graph** where any AI agent or engineer can ask:

> *"Before I touch `parse_config()`, what calls it, which past decisions governed it, which alternatives were already rejected, and what guardrails will I violate — in < 800 tokens and < 50 ms?"*

---

## 2. Product Mission, Boundary & Outcomes

### 2.1 Product Mission

> **Knox gives AI coding agents and engineering teams persistent, verifiable, token-positive architectural memory by fusing deterministic codebase structure with bi-temporal causal decision history — local-first by default, cryptographically trustworthy by release, and team-ready by opt-in.**

### 2.2 Product Boundary (What Knox Is vs. What Knox Is Not)

| Inside Product Boundary (Knox IS) | Outside Product Boundary (Knox IS NOT) |
| :--- | :--- |
| Local-first Rust binary combining embedded graph storage (`RelateDB`) + AST bridge (`Graphify` JSON import) | A full IDE replacement competing with Cursor, VS Code, or Claude Code |
| Causal & bi-temporal memory for decisions, rejected alternatives, doubts, guardrails, and session handoffs | A general-purpose vector RAG dump for arbitrary PDFs, wikis, or consumer notes |
| Compact MCP gateway (≤ 8 active workflow tools) over Local STDIO (default) and Remote Streamable HTTP (opt-in) | An always-on Dockerized Python backend required for basic local usage |
| Honest token-economics meter measuring **net** tokens saved vs. no-Knox baseline | A vanity ratio dashboard inflating format compression as end-to-end savings |
| Opt-in Sync & Auth Gateway for multi-user orgs/repos respecting `projects.egress` | A multi-tenant wrapper exposing raw `RelateDB` directly to the internet |
| Graph-grounded copilot tab (`AgentView.tsx`) for audits, handovers, and doubt resolution | A replacement for autonomous multi-file code editing loops inside the user's IDE |

### 2.3 Outcome Dimensions (Traced to Personas)

| Dimension | Target Metric (vNext) | Baseline (`v2.1.0`) | Stakeholder Served |
| :--- | :--- | :--- | :--- |
| **Value (Token Economics)** | Net token-negative (≥ 30% fewer total input+output tokens) on multi-session / cross-file benchmark tasks (`fixtures/`) | Unmeasured end-to-end (`src/metrics.rs` compares compact vs JSON only) | Solo Developer, Team Lead |
| **Value (Precision & Speed)** | 1–3 hop Code + Decision traversal `< 50 ms` p95, capped at `DEFAULT_TRACE_BUDGET = 800` tokens | 5-query hydration + recursive CTE + `petgraph` rebuild | AI Coding Agent, Developer |
| **Outcome (Engineering Quality)** | `100%` green CI on `main`, zero SemVer drift between tags/`Cargo.toml`/`package.json`/Release, signed artifacts | `0/4` failing CI on `8b3cd84`; Release `v1.2.0` vs `v2.1.0`; unsigned NSIS exe | Open-Source Maintainer, Enterprise Evaluator |
| **Experience (Cognitive Load)** | Zero-LLM deterministic code graph updates + single-write session handoffs; 60 fps dual-layer KG UI at `4,000+` nodes | Manual/rule-only ingestion; flat unclustered graph view | Solo Developer, Architect |
| **Adoption (Zero-Friction)** | Single native binary (`< 2 min` setup), zero Docker/Python runtime required in `knox.exe`, verified across 4 IDEs × 3 OSes | Local-only SQLite; untested IDE matrix; SmartScreen warnings on Windows | New Users, Team Evaluators |

### 2.4 Product Principles (Derived from O-AA v2.0 Axioms)

1. **Product over Project (O-AA Axiom 15):** Organize roadmaps, specs, and architecture around Knox as a living product with compounding outcomes — not one-off migration sprints.
2. **Autonomous Cross-Functional Ownership (O-AA Axiom 6):** One permanent team owns storage, MCP, UI, benchmarks, and release engineering end-to-end.
3. **Truth Before Intelligence:** Deterministic facts (tree-sitter AST edges, git diffs, `R01–R10` filters) always run first at zero token cost. LLM calls are strictly additive, asynchronous, and gated by `projects.egress`.
4. **Honesty Over Vanity:** Every metric exposed in `StatsView.tsx` or README must subtract overhead (schema tax, write round-trip tax, missed-cache cost).
5. **Local-First, Never Local-Only:** Local embedded execution works 100% offline with zero accounts. Remote sync and multi-user RBAC are strictly opt-in overlays via a dedicated Auth & Sync Gateway.
6. **Lean Surface Area:** Keep the active MCP tool surface at `≤ 8` high-signal workflow tools to bound system-prompt token tax across every turn of every IDE session.
7. **Evidence-Gated Refactors:** Never migrate storage or ship new traversal heuristics without passing an A/B regression gate against the `fixtures/` benchmark suite.
8. **Cryptographic Trust by Default:** Every open-source binary published to users must carry verifiable provenance (Sigstore/GitHub Attestations) and platform signing keys.

---

## 3. Brutal Criticisms & Reality Check

To make Knox 100x better, we must attack both the **current codebase** and **our own vNext assumptions** without sentimentality.

### 3.1 Criticisms of Current Knox (`v2.1.0`)

| # | Severity | Criticism | Evidence in Repo | Consequence If Unfixed |
| :--- | :--- | :--- | :--- | :--- |
| C1 | **Critical** | **CI & Release Hygiene Are Broken** | CI failing (`0/4` on `8b3cd84`); `Cargo.toml`/`package.json` say `2.1.0` while latest GitHub Release is `v1.2.0`; blank repo metadata. | Instant disqualification by serious open-source contributors and engineering teams. |
| C2 | **Critical** | **Token Savings Are Unproven** | `src/metrics.rs` measures `compact_context_tokens` vs `json_context_tokens` on the *same* actions, ignoring tool-schema tax, write tax, and whether agents still re-read files. | Knox could actually *increase* user API bills on short tasks while claiming savings. |
| C3 | **High** | **No Structural Code Graph** | Only shallow `action_files`/`action_symbols` tables; no AST call graph, import edges, or community clustering. | Agents cannot answer blast-radius questions (*"who calls this?"*) from Knox alone. |
| C4 | **High** | **4-Process SQLite Contention & Schema Drift** | Desktop app, MCP stdio, CLI, and Git hook share `knox.db` via `BUSY_TIMEOUT = 10s`; `src/storage/subgraph.rs` filters `'parent'` edges not allowed by v9's `CHECK` constraint. | Subtle silent bugs, lock timeouts, and unmaintainable 5-query hydration + FTS5 rebuild overhead. |
| C5 | **High** | **Unsigned Open-Source Releases** | `.github/workflows/release.yml` uses only `GITHUB_TOKEN` + SHA256; zero `TAURI_SIGNING_PRIVATE_KEY`, Authenticode, or attestations. | Windows SmartScreen scares away installers; auto-updater cannot verify integrity. |
| C6 | **Medium** | **Vanity / Thin Observability** | `StatsView.tsx` shows static counts (actions, sessions, projects, stale) with no persisted token ledger or latency spans. | Users cannot see if Knox is helping or hurting their daily workflow. |
| C7 | **Medium** | **Missing Inbuilt Agent Copilot Tab** | `ui/src/components/views/` has 8 views (`Dashboard`, `Ingest`, `Mcp`, `Query`, `Scan`, `Stats`, `Workspace`, `graph/`) — no dedicated `AgentView.tsx` despite `ask_knox` and `ModelRouter` work. | Users have to leave Knox to audit their own decision graph or resolve doubts. |

### 3.2 Criticisms & Risks of the Proposed vNext Ideas

1. **RelateDB Single-Writer Trap:** Replacing SQLite with RelateDB without a **Single-Writer Broker** will *break* Knox's existing 4-process model (`Error::Locked`, exit code 5). Single-file `.rl` bundles block even read-only readers. **Fix:** Mandatory Parquet Directory Store + Broker + `OpenMode::Follow`.
2. **RelateDB RAM Ceiling:** RelateDB is an in-memory graph engine. Unbounded cross-repo storage in one global store will OOM on large monorepos. **Fix:** Strict **one RelateDB store per git repo profile** + `logical_graph_size_limit`.
3. **Sync Insertion Tax:** Telling agents *"call `knox_record` after every edit"* will blow up token bills on 1–3 turn tasks. **Fix:** Routine capture happens out-of-band in git `post-commit` hooks and `knox scan`; live MCP writes are reserved for rare high-signal decisions and end-of-session `knox_handoff`.
4. **Exposing RelateDB Online Is a Security Vulnerability:** `relate serve` has zero TLS, zero RBAC, and zero multi-tenancy (one Basic-auth credential). **Fix:** Never expose RelateDB directly. Build a separate **Sync & Auth Gateway** (OAuth 2.1 / GitHub SSO).
5. **Embedding Python Inside `knox.exe` Ruins Distribution:** Graphify is Python. Bundling Python balloons binary size, breaks Windows/macOS portability, and creates dependency hell. **Fix:** Keep Knox a pure Rust binary; consume `graphify-out/graph.json` via a fast streaming Rust importer (`knox import graphify`).
6. **Building an IDE Inside `AgentView.tsx` Is a Distraction:** Trying to out-build Cursor or Claude Code inside Tauri will burn 6 months and fail. **Fix:** Scope `AgentView.tsx` strictly to graph-grounded audits, `/session-handover`, doubt resolution, and subgraph-cited Q&A.
7. **Replacing `R01–R10` Completely Wastes Tokens:** Deterministic regex rules are free, instant, and kill chatter. Keep `R01–R10` as Tier 1; layer agent/LLM semantic ingestion strictly as Tier 2.

---

## 4. Reasoning → Procedure → Step-by-Step Execution Playbook

Every major engineering change follows a strict **Hypothesis → Constraint → Procedure → Verification Gate** loop.

### 4.1 Gate 0: Baseline Hygiene & Honest Benchmarks (Week 1)
* **Reasoning:** Refactoring storage on top of failing CI and unmeasured token usage guarantees regressions you cannot detect.
* **Procedure & Steps:**
  1. Fix all `0/4` failing CI jobs on commit `8b3cd84` (`cargo fmt`, `clippy -D warnings`, `cargo test --workspace`, `pnpm --dir ui build`).
  2. Align version tags: cut a clean `v2.1.0` GitHub Release (or automate with `release-plz` / `cargo-dist`) so `Cargo.toml`, `package.json`, `ui/package.json`, and GitHub Releases match.
  3. Populate GitHub repo metadata (description, homepage, topics) and add `docs/rfcs/` ADR/RFC template.
  4. Fix schema/code drift (`'parent'` edge filter in `src/storage/subgraph.rs` vs v9 `CHECK` constraint).
  5. Expand `fixtures/` with 10 real multi-file engineering tasks (bug root-cause, refactor blast-radius, ADR compliance).
  6. Build the 3-arm A/B token harness comparing **(A) No Knox**, **(B) Flat Knox**, and **(C) Lean Graph Traversal** using:
     $$\text{Total Tokens} = \text{Schema Tax} + \text{KG Write Tax} + \text{KG Read Tax} + \text{File Read Tax} + \text{Output Tokens}$$
* **Exit Gate:** Green CI on `main`; published `v2.1.0`; baseline A/B benchmark CSV committed.

### 4.2 Gate 1: Storage Engine & Code-to-KG Bridge (Weeks 2–4)
* **Reasoning:** SQLite cannot efficiently model bi-temporal graph traversals + vector + FTS without 5-query hydration and CTE hacks. Code structure must sit beside decisions to enable blast-radius reasoning.
* **Procedure & Steps:**
  1. Introduce a sealed `KnoxStore` trait in `src/storage/mod.rs` removing all external `KnoxDb::conn()` leaks.
  2. Bump `Cargo.toml` MSRV (`rust-version`) from `1.85` to `1.88` (required by RelateDB).
  3. Implement `RelateStore` backed by **Parquet Directory Store** (`~/.knox/profiles/<repo-id>/` or `.knox/graph/`).
  4. Move SQLite v9's 8 triggers into Rust repository write-guards.
  5. Implement **Single-Writer Broker** (hosted by Tauri desktop app when running, headless daemon fallback) + `OpenMode::Follow` for lock-free readers across MCP STDIO, CLI, and Git hook.
  6. Enforce WAL chunking (`< 64 MiB` per commit) and configurable `logical_graph_size_limit`.
  7. Ship `knox import graphify <path>` in pure Rust streaming `graphify-out/graph.json` into `:CodeFile`, `:CodeSymbol`, `:Subsystem` nodes (`EXTRACTED` / `INFERRED` metadata preserved) and linking bidirectionally to `:Action` / `:Decision` via `[:DECIDED_ON]` and `[:AFFECTS_SYMBOL]`.
  8. Add single-instance lockfile/debounce guard around `graphify update .` inside git `post-commit` hooks.
* **Exit Gate:** Zero `Error::Locked` under 4-process stress test; `knox_trace` runs native Cypher `shortestPath` spanning Code + Decision nodes `< 50 ms` p95; dual-write parity verified against SQLite fixtures.

### 4.3 Gate 2: Hybrid Ingestion, Observability, Meter & Dual-Layer UI (Weeks 5–6)
* **Reasoning:** Knox becomes 100x better when routine capture is invisible, token savings are provable per session, and humans can visually explore Code + Decisions together.
* **Procedure & Steps:**
  1. Retain `R01–R10` (`src/ingest/rules.rs`) as Tier 1 zero-cost filter; add Tier 2 structured pushes (`knox_record` / `knox_handoff` at task boundaries) + optional local LLM distillation via `ModelRouter` (Ollama/llama.cpp default; remote BYOK only if `projects.egress = 1`).
  2. Add lightweight OpenTelemetry-compatible local span tracing (`trace_id`, `tool`, `latency_ms`, `rows`, `tokens_in`, `tokens_out`, `cache_hit`, `error`) exported to local JSONL (and optional OTLP).
  3. Build the **Net Tokens Saved Activity Meter** pill in `AppShell.tsx` and daily trend breakdown in `StatsView.tsx` (net positive vs. net negative sessions).
  4. Upgrade `ui/src/components/graph/` to **Dual-Layer Toggle** (Code / Decision / Unified Bridge), Leiden subsystem clustering (collapsed by default), viewport culling (`4,000+` nodes @ 60 fps), and bi-temporal `validFrom`/`closedAt` slider.
  5. Build `AgentView.tsx` (scoped graph-grounded copilot: `/architectural-audit`, `/session-handover`, doubt resolution, visual subgraph citations).
* **Exit Gate:** Arm C beats Arm A on net tokens in multi-session benchmark tasks; UI maintains 60 fps on a 3,000-node Graphify import; every MCP call emits a structured local span.

### 4.4 Gate 3: Trust Chain, Remote MCP & Multi-User Sync (Weeks 7–8+)
* **Reasoning:** Enterprise and team adoption require signed binaries, modern remote MCP transport, and safe multi-tenant authentication without compromising offline local-first speed.
* **Procedure & Steps:**
  1. Configure `TAURI_SIGNING_PRIVATE_KEY` in GitHub Secrets + public key in `src-tauri/tauri.conf.json`.
  2. Enable GitHub Artifact Attestations (`actions/attest-build-provenance`) + Sigstore Cosign keyless signing in `.github/workflows/release.yml`.
  3. Apply for SignPath.io free OSS Windows Authenticode signing; plan Apple Developer ID notarization.
  4. Switch crate/CLI package publishing to OIDC Trusted Publishing (zero long-lived API keys).
  5. Extract pure handler layer (`src/mcp/handlers/`) to power both **Local STDIO** (default) and **Remote Streamable HTTP** (2026-07-28 MCP spec: stateless `/mcp` POST + SSE response stream, Origin validation).
  6. Build dedicated **Knox Sync & Auth Gateway** (OAuth 2.1 / OIDC GitHub SSO, Org/Team RBAC, delta sync of decisions/guardrails, strictly opt-in when `projects.egress = 1`).
* **Exit Gate:** Signed, attested release passes verification; cross-OS × 4-IDE test matrix green (Claude Code, Cursor, Gemini CLI, Antigravity); zero unauthenticated remote access.

---

## 5. Technology Stack Matrix (Current vs. Target vNext)

| Layer | Current Knox (`v2.1.0`) | Target Knox vNext | Rationale / Why It's 100x Better |
| :--- | :--- | :--- | :--- |
| **Core Language & MSRV** | Rust (`edition = "2024"`, `rust-version = "1.85"`) | Rust (`edition = "2024"`, `rust-version = "1.88"`) | Required by RelateDB; keeps native single-binary speed with zero GC/Python bloat |
| **Storage Engine** | SQLite (`rusqlite 0.31`, schema v11, WAL, FTS5, BLOB embeddings) | **RelateDB** (`relate` 1.7.0, Apache 2.0) — Parquet Directory Store + `KnoxStore` trait | Native Cypher 25, pre-filtered vector + fulltext index, incremental Parquet checkpoints (2.28 MB / 100k nodes) |
| **Concurrency Model** | 4 processes hitting SQLite with `BUSY_TIMEOUT = 10s` | **Single-Writer Broker** + `OpenMode::Follow` live WAL readers | Eliminates `Error::Locked` and multi-process contention permanently |
| **Code Structure KG** | Shallow `action_files` / `action_symbols` tables | **Graphify** (`graphify-out/graph.json`, Apache 2.0) streamed via Rust importer | Zero-LLM tree-sitter AST call graph + Leiden communities + `EXTRACTED`/`INFERRED` edges |
| **Graph Traversal** | `petgraph 0.6` + SQLite recursive CTE (`subgraph.rs`) | Native RelateDB Cypher `shortestPath` spanning Code + Decision nodes | Single-hop query across structural *what* and causal *why* |
| **Ingestion Pipeline** | `R01–R10` regex rules across 6 mappers (50 MB cap) | **Hybrid 2-Tier:** `R01–R10` baseline + MCP agent handoffs + optional local LLM (`ModelRouter`) | Free deterministic noise filtering + high-signal semantic decision capture |
| **MCP Transport** | STDIO-only JSON-RPC (`src/mcp/server.rs`, 8 tools) | **Dual Transport:** Local STDIO + Remote Streamable HTTP (2026-07-28 spec) sharing `src/mcp/handlers/` | Works solo offline and scales to remote team agents |
| **Observability** | `tracing 0.1` info logs only | `tracing` + **OpenTelemetry-compatible local JSONL spans** (optional OTLP) | Powers `knox doctor`, query profiling, and honest Net Tokens Saved meter |
| **Desktop & UI** | Tauri v2 + React 19 + Tailwind v4 + React Flow (`@xyflow/react`) + `d3-force` + `zustand` + `elkjs` | Same core + **Dual-Layer Graph Canvas**, Leiden cluster collapse, bi-temporal slider, **`AgentView.tsx`** | Keeps snappy web stack while fixing scale (`4,000+` nodes) and adding copilot audits |
| **Auth & Online Sync** | None (`projects.egress` gate exists in v11) | Separate **Sync & Auth Gateway** (OAuth 2.1 / OIDC GitHub SSO, Team RBAC, delta sync) | Never exposes RelateDB directly; strictly opt-in |
| **Release & Signing** | `GITHUB_TOKEN` + SHA256 only | `TAURI_SIGNING_PRIVATE_KEY` + Sigstore Cosign / GitHub Attestations + SignPath.io + OIDC | Removes SmartScreen friction & establishes verifiable OSS supply chain |

---

## 6. Architecture Diagrams (C4 Component & Concurrency)

### 6.1 C4 Component Diagram — Knox vNext Target Architecture

```mermaid
flowchart TB
    subgraph External["External Actors & Systems"]
        IDE["IDE Agents (Claude Code, Cursor, Gemini CLI, Antigravity)"]
        Git["Git Repo & post-commit Hook"]
        Graphify["Graphify CLI (tree-sitter AST)"]
        LLM["Local LLM (Ollama/llama.cpp) or BYOK API (egress=1)"]
        SSO["GitHub SSO / OAuth 2.1 IdP"]
    end

    subgraph KnoxLocal["Knox Local Runtime (Single Rust Binary + Tauri v2)"]
        UI["Desktop UI (React 19, Dual-Layer KG, Activity Meter, AgentView)"]
        McpStdio["MCP STDIO Server (<= 8 tools)"]
        Handlers["Shared MCP Handlers (src/mcp/handlers/)"]
        Ingest["Hybrid Ingestion (R01-R10 + graph.json Importer)"]
        Router["ModelRouter (egress-gated)"]
        Trace["Observability & Token Ledger (OTel-compatible JSONL)"]
        Broker["Single-Writer Broker (IPC / Headless Fallback)"]
        Store["KnoxStore Trait -> RelateDB Parquet Directory + WAL"]
    end

    subgraph KnoxCloud["Opt-In Remote Plane (egress=1 only)"]
        McpHttp["Remote Streamable HTTP MCP (/mcp POST + SSE)"]
        Gateway["Knox Sync & Auth Gateway (TLS, RBAC, Delta Sync)"]
    end

    IDE -->|"STDIO JSON-RPC"| McpStdio
    IDE -->|"Streamable HTTP + OAuth 2.1"| McpHttp
    McpStdio --> Handlers
    McpHttp --> Gateway
    Gateway --> Handlers
    Git -->|"post-commit"| Ingest
    Graphify -->|"graphify-out/graph.json"| Ingest
    Ingest --> Broker
    Handlers -->|"Writes"| Broker
    Handlers -->|"Lock-free Follow Reads"| Store
    UI -->|"Reads + Bi-temporal Filter"| Store
    UI -->|"Queries / Audits"| Router
    Router --> LLM
    Broker -->|"Atomic Commit < 64 MiB"| Store
    Handlers --> Trace
    Broker --> Trace
    UI -->|"Reads Meter"| Trace
    Gateway --> SSO
```

### 6.2 Concurrency Topology — 4-Process Single-Writer Broker

```mermaid
sequenceDiagram
    participant Desktop as Tauri Desktop App (Broker Host)
    participant MCP as MCP STDIO Server
    participant CLI as knox CLI / import graphify
    participant Hook as Git post-commit Hook
    participant Relate as RelateDB Parquet Dir + WAL

    Note over Desktop,Relate: Only ONE process holds the RelateDB write lock
    Desktop->>Relate: OpenMode::ReadWrite (Owner)
    MCP->>Relate: OpenMode::Follow (Lock-free Reader)
    CLI->>Relate: OpenMode::Follow (Lock-free Reader)

    MCP->>Desktop: knox_handoff (IPC Write Request)
    Desktop->>Relate: Atomic Commit (< 64 MiB WAL record)
    Relate-->>MCP: WAL Append Visible (Live Follow)

    Hook->>Desktop: graphify update . (Lockfile/Debounce) + Import Delta
    Desktop->>Relate: Batch Node/Edge Upsert (:CodeSymbol, :DECIDED_ON)
```

---

## 7. Cross-Functional Team Composition & Operating Cadence

Per O-AA Axiom 6 (*Autonomous Cross-Functional Teams*), Knox is owned by a permanent product team — even when staffed by a lean indie/OSS core (multiple hats allowed, single accountability per role):

| Role | Primary Ownership | Key Deliverables |
| :--- | :--- | :--- |
| **Product Owner / Founder** | Product mission, backlog prioritization, token-honesty policy | Outcome metrics, RFC approval, OSS community engagement |
| **Lead Architect** | `KnoxStore` trait, RelateDB Broker, Graphify bridge, Remote Gateway boundary | ADRs/RFCs in `docs/rfcs/`, guardrails, concurrency invariants |
| **Core Rust Engineer** | `src/storage/`, `src/mcp/handlers/`, `src/ingest/`, OTel spans, `knox doctor` | Parquet broker, `graph.json` streamer, hybrid ingestion |
| **Frontend / Graph UI Engineer** | `ui/src/components/graph/`, `StatsView.tsx`, `AppShell.tsx`, `AgentView.tsx` | 60 fps dual-layer canvas, Leiden clustering, Activity Meter |
| **Eval & AI Safety Engineer** | `fixtures/` A/B harness, `egress` enforcement, grounding/citation audits | 10-task benchmark, zero-hallucination citation tests |
| **Release & DevOps Engineer** | `.github/workflows/`, signing keys, cross-OS/IDE test matrix | Green CI, Sigstore/SignPath/TAURI keys, automated SemVer |

**Operating Cadence:**
- **Sprint Length:** 2 weeks (backlog-driven, architecture items live inside product epics — never separate siloed workstreams).
- **Architecture Review:** Every sprint planning + asynchronous RFC review in `docs/rfcs/` before breaking changes.
- **Benchmark & Security Check:** Every PR touching `src/storage/`, `src/retrieval/`, `src/mcp/`, or `projects.egress`.
- **Release Demo:** End of every sprint (verified artifact + updated net-token scorecard).

---

## 8. Product Backlog Architecture (Epics → Features → Stories)

Every backlog item links directly to a validation item (`#1–#14`), priority (`P0–P2`), and ADR trigger.

### Epic E0 — Trustworthy Baseline & Honest Benchmarks (`P0`, Gate 0)
- **ADR-001:** SemVer & automated release pipeline standard.
- **ADR-002:** End-to-end net token accounting formula.
- **F0.1 Green CI & Release Alignment** (`#8`):
  - `S0.1.1`: Fix `0/4` failing CI checks on `8b3cd84` (`fmt`, `clippy -D warnings`, `test`, `ui build`).
  - `S0.1.2`: Align GitHub Release tag with `Cargo.toml` / `package.json` (`v2.1.0`) and add `release-plz` / `cargo-dist` automation.
  - `S0.1.3`: Populate GitHub repo description, topics, homepage, and fix `'parent'` edge drift in `src/storage/subgraph.rs`.
- **F0.2 Real End-to-End Token A/B Harness** (`#6`, `#12`):
  - `S0.2.1`: Add 10 realistic multi-file engineering tasks to `fixtures/` (root-cause bug, blast-radius refactor, ADR check).
  - `S0.2.2`: Implement runner comparing Arm A (No Knox), Arm B (Flat Knox), Arm C (Lean Traversal, 800-token cap).
  - `S0.2.3`: Log all 5 cost terms (`schema + write + read + file_read + output`) and publish break-even report.

### Epic E1 — Graph-Native Storage & Multi-Tier Isolation (`P0`, Gate 1)
- **ADR-003:** Replace SQLite with RelateDB Parquet Directory Store + Single-Writer Broker.
- **ADR-004:** Per-repo profile isolation & author principal tagging.
- **F1.1 `KnoxStore` Abstraction & MSRV Bump** (`#1`):
  - `S1.1.1`: Define `KnoxStore` trait sealing `KnoxDb::conn()`; bump MSRV `1.85` → `1.88`.
  - `S1.1.2`: Port SQLite v9's 8 triggers to Rust write-guards with unit tests.
- **F1.2 RelateDB Broker & Follow Readers** (`#1`):
  - `S1.2.1`: Implement Parquet Directory Store backend with `< 64 MiB` WAL chunking and `logical_graph_size_limit`.
  - `S1.2.2`: Implement Single-Writer Broker (Tauri host + headless fallback) + `OpenMode::Follow` readers.
  - `S1.2.3`: Pass 4-process concurrency stress test (`tests/stress_stdio.py` + desktop + CLI + hook).
- **F1.3 Multi-Tier Profiles** (`#2`):
  - `S1.3.1`: Isolate one Parquet store per git repo (`~/.knox/profiles/<repo-id>/`).
  - `S1.3.2`: Tag `:Action`/`:Session`/`:Decision` with `author_id` / `git_email` (`Connection::set_principal`).
  - `S1.3.3`: Add opt-in read-only org guardrail overlay + `.knox/shared-decisions.jsonl` git export.

### Epic E2 — Graphify Code-to-Decision Bridge (`P0`, Gate 1)
- **ADR-005:** External Rust JSON importer for Graphify (no embedded Python).
- **F2.1 Streaming `graph.json` Importer** (`#3`):
  - `S2.1.1`: Implement `knox import graphify <path>` mapping `:CodeFile`, `:CodeSymbol`, `:Subsystem`, `:CALLS`, `:IMPORTS`, `:IN_SUBSYSTEM` with `EXTRACTED`/`INFERRED` flags.
  - `S2.1.2`: Link Knox `:Action`/`:Decision` nodes to `:CodeSymbol`/`:CodeFile` via `[:DECIDED_ON]` and `[:AFFECTS_SYMBOL]`.
  - `S2.1.3`: Upgrade `knox_trace` (`src/commands/trace.rs`) to Cypher `shortestPath` spanning both layers within 800 tokens.
- **F2.2 Safe Hook Integration** (`#3`, `#12`):
  - `S2.2.1`: Trigger `graphify update .` from git `post-commit` hook with single-instance lockfile and debounce guard.

### Epic E3 — Hybrid Ingestion, Observability & Net Activity Meter (`P1`, Gate 2)
- **F3.1 Tier 1 + Tier 2 Hybrid Ingestion** (`#10`):
  - `S3.1.1`: Keep `R01–R10` deterministic filter as Tier 1 baseline.
  - `S3.1.2`: Optimize `knox_record` / `knox_handoff` for single batched task-boundary writes.
  - `S3.1.3`: Add optional background distillation pass via `ModelRouter` (local Ollama/llama.cpp default; `egress`-gated).
- **F3.2 Dual-Track Tracing & OTel Spans** (`#13`):
  - `S3.2.1`: Emit local JSONL spans (optional OTLP) for every MCP call (latency, query plan time, rows, tokens, error).
  - `S3.2.2`: Surface span diagnostics in `knox doctor`.
- **F3.3 Net Tokens Saved Activity Meter** (`#9`):
  - `S3.3.1`: Persist per-call token ledger (avoided file tokens − schema tax − read/write payload).
  - `S3.3.2`: Add Activity Meter pill in `AppShell.tsx` and net-positive/negative trend chart in `StatsView.tsx`.

### Epic E4 — Dual-Layer KG UI & Scoped Agent AI Tab (`P1–P2`, Gate 2)
- **F4.1 Upgraded Knowledge Graph Canvas** (`#5`):
  - `S4.1.1`: Add layer toggle (Code / Decision / Unified Bridge).
  - `S4.1.2`: Add Leiden subsystem clustering (collapsed by default) + viewport culling (`4,000+` nodes @ 60 fps).
  - `S4.1.3`: Add bi-temporal `validFrom`/`closedAt` slider + `EXTRACTED`/`INFERRED` visual badges.
- **F4.2 Graph-Grounded Copilot (`AgentView.tsx`)** (`#14`):
  - `S4.2.1`: Build `AgentView.tsx` over `ModelRouter` respecting `projects.egress`.
  - `S4.2.2`: Add `/architectural-audit`, `/session-handover`, doubt resolution, and side-by-side subgraph citations.

### Epic E5 — Open-Source Signing, Remote MCP & Sync Gateway (`P1–P2`, Gate 3)
- **ADR-006:** Separate Sync & Auth Gateway (never expose RelateDB directly).
- **F5.1 Release Signing & Provenance** (`#7`):
  - `S5.1.1`: Add `TAURI_SIGNING_PRIVATE_KEY` + public key in `src-tauri/tauri.conf.json`.
  - `S5.1.2`: Add GitHub Artifact Attestations + Sigstore Cosign in `.github/workflows/release.yml`.
  - `S5.1.3`: Submit Windows NSIS exe to SignPath.io; switch registry publishes to OIDC Trusted Publishing.
- **F5.2 Remote Streamable HTTP MCP** (`#11`):
  - `S5.2.1`: Share `src/mcp/handlers/` across Local STDIO and Stateless Streamable HTTP (`/mcp` POST + SSE, 2026-07-28 spec).
  - `S5.2.2`: Validate Origin header, enforce `≤ 8` active tools, run cross-IDE matrix CI.
- **F5.3 Opt-In Sync & Auth Gateway** (`#4`):
  - `S5.3.1`: Implement OAuth 2.1 / OIDC GitHub SSO + Org/Team RBAC mapping.
  - `S5.3.2`: Delta-sync team decisions and org guardrails strictly when `projects.egress = 1`.

---

## 9. Architecture Guardrails (Non-Negotiable)

| Guardrail ID | Rule | Verification Method |
| :--- | :--- | :--- |
| **G-PRIV-01** | **Egress Gate:** Zero outbound LLM or sync traffic unless `projects.egress = 1` explicitly set per repo. | Automated integration test blocking network socket when `egress = 0` |
| **G-CONC-01** | **Single Writer Only:** No CLI/MCP/Hook process may open RelateDB `ReadWrite` while the Broker holds ownership. | 4-process stress test asserting zero `Error::Locked` |
| **G-PERF-01** | **Token & Latency Budgets:** `knox_trace` defaults to `800` tokens; traversal p95 `< 50 ms` on 10k-node graphs; UI `60 fps` on 3k-node imports. | `tests/test_scale.rs` + benchmark CI |
| **G-MCP-01** | **Tool Surface Cap:** Active MCP tool count MUST remain `≤ 8` tools unless an ADR proves net-token benefit. | Unit test `test_all_tools_count_and_names` in `src/mcp/tools.rs` |
| **G-BIN-01** | **Pure Rust Core:** Never embed Python, Docker, or Node runtimes inside `knox.exe`. | Release binary dependency check |
| **G-SEC-01** | **No Raw Remote RelateDB:** `relate serve` MUST NOT be exposed to untrusted networks; remote access requires the Sync & Auth Gateway with TLS + OAuth 2.1. | RFC & deployment review |
| **G-REL-01** | **Verified Supply Chain:** Zero unsigned public releases; every tag matches `Cargo.toml` / `package.json` / `ui/package.json`. | CI release gate |

**Forbidden Anti-Patterns:**
- Storing multiple unrelated repositories inside a single unbounded in-memory RelateDB graph.
- Instructing agents to call `knox_record` after every trivial file edit inside live chat.
- Shipping vanity compression ratios (`compact` vs `JSON`) labeled as "Tokens Saved".
- Calling SQLite `conn()` directly outside `src/storage/`.
- Re-implementing full file-editing agent loops inside `AgentView.tsx`.

---

## 10. Canonical Terminology & Ubiquitous Language

All RFCs, code identifiers, UI labels, docs, and prompts MUST follow these exact terms:

| Term | Exact Definition in Knox | Avoid Calling It |
| :--- | :--- | :--- |
| **Action (`:Action`)** | An atomic, recorded engineering event (edit, decision, doubt, guardrail check, commit) in Knox's causal graph. | "Log line", "Memory chunk" |
| **Decision (`:Decision`)** | A high-signal `:Action` committing to a design choice, including `rationale`, `alternatives_rejected`, and bi-temporal validity (`validFrom`, `closedAt`). | "Chat note", "Summary" |
| **Bi-Temporal Invalidation** | Marking a superseded decision with `closedAt` and linking a `SUPERSEDES` edge instead of deleting history. | "Updating / overwriting" |
| **Code Layer** | Deterministic structural graph imported from Graphify (`:CodeFile`, `:CodeSymbol`, `:Subsystem`, `:CALLS`, `:IMPORTS`). | "AST cache" |
| **Decision Layer** | Knox's causal engineering history (`:Session`, `:Action`, `:Decision`, `:Doubt`, `:Guardrail`). | "Chat history" |
| **Bridge Edge** | Cross-layer edge connecting Decision Layer to Code Layer (`[:DECIDED_ON]`, `[:AFFECTS_SYMBOL]`). | "Tag", "Link" |
| **Single-Writer Broker** | The sole process owning RelateDB write locks, accepting atomic IPC write requests from concurrent clients (`< 64 MiB` WAL record). | "Master DB", "Sync server" |
| **Follow Reader** | A lock-free read-only process opening RelateDB with `OpenMode::Follow` to observe live WAL appends. | "Replica" |
| **Profile** | An isolated per-repository RelateDB Parquet Directory Store (`~/.knox/profiles/<repo-id>/` or `.knox/graph/`). | "Tenant", "Database" |
| **Net Tokens Saved** | `(Avoided raw file/history tokens) − (Schema tax + KG write tax + KG read payload)`. Can be negative on short tasks. | "Compression savings" |
| **Schema Tax** | Prompt tokens spent injecting MCP tool definitions on every turn of an agent session. | "Prompt overhead" |
| **Write Tax** | Output + input tokens spent issuing synchronous live `knox_record`/`knox_update` calls inside chat. | "Ingest cost" |
| **Egress Gate** | Per-project privacy flag (`projects.egress`, default `0`) gating all external LLM and remote sync network calls. | "Cloud toggle" |
| **Dual Transport** | Serving the exact same `src/mcp/handlers/` logic over Local STDIO (default) and Remote Streamable HTTP (opt-in). | "REST API" |
| **`EXTRACTED` / `INFERRED`** | Provenance tag preserving whether an edge came directly from deterministic AST parsing or heuristic/LLM inference. | "Confidence" |

---

## 11. O-AA Sprint Artifact Summary (`product-architecture.yaml`)

```yaml
document_id: ARC-001-OAPR-v1.0
product:
  name: Knox vNext
  baseline_version: "2.1.0"
  mission: >-
    Give AI coding agents and engineering teams persistent, verifiable,
    token-positive architectural memory by fusing deterministic codebase
    structure with bi-temporal causal decision history.
  boundary:
    local_first: true
    pure_rust_binary: true
    max_active_mcp_tools: 8
    egress_default: 0
outcomes:
  - dimension: Value (Token Economics)
    target: ">= 30% net token reduction on multi-session/cross-file fixtures"
  - dimension: Value (Latency)
    target: "< 50 ms p95 causal+code traversal capped at 800 tokens"
  - dimension: Outcome (Trust & Hygiene)
    target: "100% green CI, zero SemVer drift, signed & attested releases"
  - dimension: Experience
    target: "60 fps dual-layer KG UI at 4,000+ nodes with zero-LLM code graph updates"
  - dimension: Adoption
    target: "Zero Docker/Python required; green matrix across 4 IDEs x 3 OSes"
gates:
  - id: G0
    name: Baseline Hygiene & Honest Benchmarks
    epics: [E0]
    timeline: Week 1
  - id: G1
    name: Storage Engine & Code-to-KG Bridge
    epics: [E1, E2]
    timeline: Weeks 2-4
  - id: G2
    name: Hybrid Ingestion, Observability, Meter & Dual-Layer UI
    epics: [E3, E4]
    timeline: Weeks 5-6
  - id: G3
    name: Trust Chain, Remote MCP & Multi-User Sync
    epics: [E5]
    timeline: Weeks 7-8+
```

---

## 12. External References

| Ref ID | Title / Source | Primary URL | Verified |
| :--- | :--- | :--- | :--- |
| `[OAA-V2]` | The Open Group *Open Agile Architecture™ Standard, Version 2.0* (C262), Chapter 12 — Product Architecture | https://publications.opengroup.org/c262 | 2026-12-21 |
| `[KNOX-REPO]` | Audited Repository Baseline — `Diva143V/Knox` (`Cargo.toml` v2.1.0, schema v11, 8 MCP tools) | https://github.com/Diva143V/Knox | 2026-12-21 |
| `[RELATE-DB]` | RelateDB (Neo4j, Apache 2.0) — Embedded Property Graph, Limitations & Parquet Storage Formats | https://github.com/relatedb/relate | 2026-12-21 |
| `[RELATE-LIM]` | RelateDB Documentation — Limitations (`Error::Locked`, single-writer constraint) | https://relatedb.ai/docs/reference/limitations/ | 2026-12-21 |
| `[RELATE-FMT]` | RelateDB Documentation — Storage Formats (Parquet Directory vs `.rl`) | https://relatedb.ai/docs/reference/storage/formats/ | 2026-12-21 |
| `[RELATE-RS]` | RelateDB Documentation — Rust API (MSRV 1.88) | https://relatedb.ai/docs/reference/api/rust/ | 2026-12-21 |
| `[GRAPHIFY]` | Graphify (`Graphify-Labs/graphify`, Apache 2.0) — Tree-sitter AST Code Knowledge Graph & Leiden Clustering | https://github.com/Graphify-Labs/graphify | 2026-12-21 |
| `[MCP-2026]` | MCP Streamable HTTP vs STDIO (2026-07-28 Specification) | https://www.getmaxim.ai/articles/mcp-streamable-http-vs-stdio/ | 2026-12-21 |
| `[SCALEKIT]` | Scalekit 2026 Remote vs Local MCP Server Architecture Guide | https://www.scalekit.com/blog/remote-vs-stdio-mcp-servers | 2026-12-21 |
| `[SIGNPATH]` | SignPath.io — Open Source Code Signing Foundation | https://signpath.io/ | 2026-12-21 |
| `[MEM-COMP]` | LLM Memory Tools Comparison (Mem0, Zep/Graphiti, Cognee, Supermemory) | https://infranodus.com/docs/llm-memory-tools-comparison | 2026-12-21 |
