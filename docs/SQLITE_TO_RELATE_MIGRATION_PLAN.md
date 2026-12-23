# SQLite → RelateDB Full Migration Plan

**Status:** In Progress (Phase 0/1 core slices & MCP default flag implemented; full CLI/Tauri/Cypher-FT/domain-expansion remaining)  
**Date:** 2026-12-23  
**Aligns with:** [ADR-0001: RelateDB Parquet Directory Store with Headless Single-Writer Broker](adr/0001-relate-parquet-and-headless-broker.md)  
**Target Modules:** `src/storage/`, `src/broker/`, `src/kernel.rs`, `src/commands/`, `src/mcp/server.rs`, `src/cli/`, `src-tauri/`

---

## 1. Goal & Current State

Move **100% of Knox's runtime persistence** from SQLite (`KnoxDb`, `rusqlite`) to RelateDB (`RelateAdapter` + `BrokeredRelateStore`), keeping `SqliteAdapter` strictly as a **read-only migration & parity-test adapter** (`knox migrate relate`).

| Layer | Today | Target |
|---|---|---|
| `crates/knox-gateway` | RelateDB / `BrokeredRelateStore` | RelateDB (per-org partitioned) |
| `src/mcp/server.rs` | SQLite default (`KNOX_STORE=relate` opt-in) | RelateDB default |
| `src/cli/` | Mostly SQLite (`open_knox_db`); Code Layer on broker | All commands via `BrokeredRelateStore` |
| `src-tauri/` (Desktop) | SQLite (`AppState.db`); Code Layer on broker | `BrokeredRelateStore` (`OpenMode::Follow` + broker IPC) |
| `src/commands/` | 142 direct `KnoxDb` references | Routed through `KnoxStore` / `KnoxKernel` |
| `knox migrate relate` | Exists (`profile_sync::migrate_sqlite_to_relate`) | Verified lossless, resumable, with auto-backup |

---

## 2. Migration Principles (Zero Big-Bang Rewrite)

1. **Contract tests before cutover:** Every operation migrated must pass identical assertions on `SqliteAdapter`, `RelateAdapter`, and `BrokeredRelateStore`.
2. **One writer at a time:** All mutations go through `knox broker` (`BrokerDaemon`); readers use `OpenMode::Follow` (lock-free live reads).
3. **No permanent dual-write:** Dual-mode exists only temporarily via `KNOX_STORE=sqlite|relate` during transition (matches ADR-0001).
4. **Reversible migration:** `knox migrate relate` leaves `knox.db` untouched (read-only source + backup) so users can roll back with `KNOX_STORE=sqlite` until Phase 5 completes.

---

## 3. Phased Execution Plan

### Phase 0 — Parity Test Harness (1 PR)
**Goal:** Lock down expected behavior before touching storage internals.
- Add a shared `KnoxStore` contract test suite run against:
  - `FakeStore`
  - `SqliteAdapter`
  - `RelateAdapter`
  - `BrokeredRelateStore`
- Cover: atomic `record_batch`, `read_context` (project filter, query, cursor, token budget), `trace` (action lineage, direction, depth, code symbol), `check_guardrails` (project, symbols, intent), `supersede` (bi-temporal close + missing target error), `import_code_graph` (bridge edges + soft invalidation), `close_session`, `health`, `compact`.

**Exit Criteria:** One command runs the same behavioral matrix across all 4 adapters; existing gaps fail explicitly (tracked as `#[ignore]` with issue tags).

---

### Phase 1 — Close `RelateAdapter` & `Broker` Hardening Gaps (2–3 PRs)
**Goal:** Make existing `KnoxStore` implementations 100% honest and production-safe before adding more callers.

1. **Fix `RelateAdapter` (`src/storage/relate_adapter.rs` & `relate_adapter_trace.rs`):**
   - Persist `project_id` on every `:Action` node (matches `schema_cypher.rs` index `action_project_idx` on `(a.project_id, a.closed_at)`).
   - `read_context`: honor `scope.project`, `scope.cursor`, and use the `action_summary_ft` full-text index instead of full O(N) summary scan.
   - `check_guardrails`: honor `req.project`, `req.symbols`, and `req.intent`.
   - `trace`: honor `opts.direction` on action lineage and `opts.depth` / `opts.max_nodes` on code targets.
   - `record_with_links`: preserve `batch.actor` instead of overriding with `self.config.principal`; fail atomically on validation errors instead of swallowing into `warnings`.
   - `supersede`: verify `new_id` exists; reject missing/invalid `valid_from` instead of falling back to `Utc::now()`.
   - `import_code_graph`: increment `soft_invalidated` only for rows actually updated; preserve `closed_at` monotonicity on re-import.
   - `load_actions_with_meta`: fail loudly or emit explicit error counters on corrupt `payload_json` (never silently drop rows).
   - `is_closed`: replace string-interpolated Cypher with parameterized `query_with_params`.
   - `upsert_action_cypher`: preserve `closed_at` consistency on upsert (don't leave `is_current = true` with non-null `closed_at`).
2. **Harden `BrokerDaemon` & `BrokerClient` (`src/broker/`):**
   - Add CSPRNG bearer token in `broker.json` (`0600` on Unix / owner-only ACL on Windows).
   - Replace stale-lock unlink race in `try_acquire_spawn_lock` with OS advisory file lock (`try_lock`).
   - Use unique temp filename + `sync_all()` + atomic rename with brief retry on Windows.

**Exit Criteria:** All Phase 0 `#[ignore]` parity tests pass on `RelateAdapter` and `BrokeredRelateStore`.

---

### Phase 2 — Expand `KnoxStore` & Broker Protocol for SQLite-Only Domains (3–4 PRs)
**Goal:** Replace the 142 direct `KnoxDb` dependencies with domain-level `KnoxStore` methods.

| SQLite Module (Today) | New `KnoxStore` Domain Surface | Notes |
|---|---|---|
| `nodes.rs` (44 KB) | `get_action`, `update_action`, `list_projects`, `upsert_project`, `get_stats` | Drop raw SQL table helpers from public API |
| `queries.rs` (30 KB) | `query_actions(QueryFilter)` + `log_query` | Server-side cursor pagination in Cypher |
| `sessions.rs` (23 KB) | `start_session`, `resume_session`, `list_sessions`, `link_session` | Explicit open-session lookup by `(actor, project)` |
| `edges.rs` (14 KB) | `link_actions`, `get_deltas` + cycle guard | Enforce edge-type & no-self-loop guards in single write path |
| `record.rs` (13 KB) | `check_idempotency`, `find_dedupe_candidate`, `bump_dedupe_seen` | Keep HTTP embedding calls *outside* write locks |
| `embeddings.rs` (8.6 KB) | `get_embedding`, `put_embedding`, `vector_search` | Use RelateDB native `action_embedding_vec` index |
| `db.rs` (12 KB) | `integrity_check` (extends `health` + `compact`) | SQLite-only `vacuum` / `relocate` become legacy migration ops |
| `registry.rs` (5.4 KB) | Keep lightweight global profile index (JSON or Relate meta) | Add `expand_tilde` on `KNOX_REGISTRY_PATH` |

Each mutating method gets a corresponding `BrokerRequest` / `BrokerResponse` variant in `src/broker/protocol.rs` and handler arm in `src/broker/daemon.rs`.

**Exit Criteria:** Every capability needed by CLI, MCP, and Tauri exists on `KnoxStore` with zero callers needing `KnoxDb::conn()`.

---

### Phase 3 — Migrate Callers Layer by Layer (3 PRs)
Migrate in order of lowest risk → highest UI surface:

1. **MCP STDIO Server (`src/mcp/server.rs`):**
   - Route all 8 MCP tools (`knox_begin`, `knox_context`, `knox_check`, `knox_trace`, `knox_record`, `knox_update`, `knox_handoff`, `knox_ask`) unconditionally through `KnoxKernel` + `KnoxStore`.
   - Keep `KNOX_STORE=sqlite` temporarily as an opt-out fallback for one release cycle.
2. **CLI Commands (`src/cli/` & `src/commands/`):**
   - Refactor `src/commands/{ask,begin,context,guardrails,handoff,hook,ingest,query,record,scan,thoughts,trace,update}.rs` to take `&dyn KnoxStore` instead of `&KnoxDb`.
   - Keep `src/commands/profile_sync.rs` and `src/commands/migrate.rs` using `KnoxDb` strictly for reading legacy `knox.db` during migration.
3. **Desktop Tauri App (`src-tauri/`):**
   - Replace `AppState.db: Arc<Mutex<KnoxDb>>` with `AppState.store: Arc<BrokeredRelateStore>` (plus `ProfilePaths`).
   - Replace the SQLite WAL file watcher with live RelateDB `OpenMode::Follow` / telemetry span event notifications (`knox://db-changed`).
   - Update `Settings → Storage` UI to show RelateDB Parquet directory stats, broker status (`Running` / `Idle`), and a one-click **"Migrate legacy SQLite DB"** button.

**Exit Criteria:** Zero runtime `open_knox_db` calls outside `src/storage/sqlite_adapter.rs`, `src/storage/migrate.rs`, and `knox migrate relate`.

---

### Phase 4 — Harden `knox migrate relate` & Verification Tooling (1 PR)
- Snapshot/backup `knox.db` before running migration (reusing `snapshot_database` in `src/storage/migrate.rs`).
- Export and verify parity counts:
  - `projects`, `sessions`, `actions` (active + closed/superseded), `edges`/`relations`, `guardrails`, `embeddings`.
  - Check sample `read_context`, `trace`, and `check_guardrails` outputs match between SQLite source and RelateDB target.
- Make migration **idempotent** (safe to re-run without creating duplicate nodes or edges).
- Print a structured `RelateMigrationReport` (including warnings, skipped rows, duration, target path, backup path).

**Exit Criteria:** Running `knox migrate relate` on a real v2.1.0 `knox.db` passes 100% count + sample-query parity, and re-running it produces 0 duplicates.

---

### Phase 5 — Cutover & SQLite Retirement (1 PR)
1. Flip default `KNOX_STORE` from `sqlite` → **`relate`** in CLI, MCP STDIO, and Tauri desktop.
2. On first launch with an existing `knox.db` and no RelateDB profile, prompt user to run `knox migrate relate` (never auto-delete `knox.db`).
3. Mark `SqliteAdapter` as **read-only migration/parity only** (matching ADR-0001).
4. Remove dead SQLite-only code paths once `knox-v2` completes one stable release without rollback.

---

## 4. Key Risks & Mitigations

| Risk | Mitigation |
|---|---|
| **Data loss during migration** | `knox.db` opened read-only + timestamped backup; automated count & sample parity checks before marking complete. |
| **Multi-process lock contention on Windows** | All writes go through `BrokerDaemon` with OS advisory lock + atomic temp-file rename retry. |
| **Performance regressions vs. SQLite FTS5** | Wire RelateDB `action_summary_ft` + `action_project_idx` + `action_embedding_vec` in Phase 1/2 and benchmark with existing `test_bench_ab.rs` before flipping defaults. |
| **Users pinned to old `knox.db`** | Keep `KNOX_STORE=sqlite` fallback through Phase 4; ship clear one-command rollback in release notes. |
| **Schema drift between `SqliteAdapter` & `RelateAdapter`** | Shared Phase 0 contract test suite runs in CI on every PR. |

---

## 5. Immediate Next Step (Sprint 1 of Migration)
Start **Phase 0 + Phase 1** in one focused pass:
1. Create `tests/test_store_parity.rs` defining the shared `KnoxStore` contract suite.
2. Fix the 6 `RelateAdapter` parity gaps (`project_id` on `:Action`, `read_context`, `check_guardrails`, `trace`, `supersede`, `record_with_links`).
3. Add broker bearer-token auth + advisory spawn lock in `src/broker/`.
