# Knox Full-Codebase Adversarial Engineering Audit Report

**Date:** 2026-12-22  
**Method:** 4 parallel read-only adversarial audit agents covering every layer of the repository (zero files modified).  
**Scope:** `src/core/`, `src/storage/`, `src/broker/`, `src/kernel.rs`, `src/commands/`, `src/cli/`, `src/mcp/`, `src/ingest/`, `src/graph/`, `src/git/`, `src/retrieval/`, `src/models/`, `crates/knox-gateway/`, `src-tauri/`, `ui/src/`, and `docs/`.

---

## 1. Executive Summary & Severity Matrix

While Knox's overall module separation (local STDIO vs. `knox-gateway`, shared `KnoxKernel`, HS256 pinning, HTTP smuggling rejection, fail-loud JSON parsing in `AdminStore`) is structurally sound, **the codebase is NOT yet ready for production multi-tenant or hostile-input use.** Multiple critical defects exist in tenant isolation, IPC security, persistence durability, contract drift, and UI-to-backend wiring — masked by narrow happy-path tests.

| Domain | Critical | High | Medium | Low | Total |
|---|:---:|:---:|:---:|:---:|:---:|
| **Gateway & Multi-User** (`crates/knox-gateway`) | 3 | 8 | 10 | 5 | 26 |
| **MCP, Commands, Ingest & Models** (`src/{commands,mcp,ingest,graph,retrieval,models}`) | 3 | 4 | 6 | 1 (+5 blind spots) | 14 |
| **Core, Storage, Kernel & Broker** (`src/{core,storage,broker,kernel.rs}`) | 0 | 6 | 10 | 2 | 18 |
| **Tauri Desktop, React UI & Docs** (`src-tauri/`, `ui/src/`, `docs/`) | 2 | 4 | 5 | 2 (+7 drift items) | 13 |
| **Total Verified Findings** | **8** | **22** | **31** | **10** | **71** |

---

## 2. Top 10 P0 Blockers (Fix Before Any Real Team Deployment)

| Rank | ID | Severity | Finding | Location |
|---:|---|---|---|---|
| 1 | **GW-C1** | CRITICAL | **Cross-tenant data leak on all MCP tools:** single shared `KnoxKernel` across all orgs; tenant B reads/writes tenant A's graph. | `crates/knox-gateway/src/lib.rs:179,794-1035` |
| 2 | **GW-C2** | CRITICAL | **Org namespace collision in `JsonlSyncAdapter::org_file`:** lossy `_` sanitization merges `org-a/b`, `org-a.b`, and `org-a_b`. | `crates/knox-gateway/src/sync.rs:170-182` |
| 3 | **GW-C3** | CRITICAL | **Deactivated member revocation bypass:** `CompositeVerifier` falls through to static/JWT verifiers when `AdminStore::verify` returns `None`. | `crates/knox-gateway/src/admin.rs:437-443`, `main.rs:160-167` |
| 4 | **UI-C1** | CRITICAL | **WebView CSP completely disabled (`"csp": null`)** with unrestricted IPC access to file reads, config injection, and DB operations. | `src-tauri/tauri.conf.json:14` |
| 5 | **MCP-C1** | CRITICAL | **Cross-project transcript auto-ingestion:** `cmd_begin`/`cmd_update` fall back to global IDE transcripts and silently swallow ingest errors. | `src/commands/begin.rs:130-177`, `update.rs:62-110` |
| 6 | **MCP-C3** | CRITICAL | **Arbitrary local file read via unvalidated `transcript_path`:** no containment check; failed `metadata()` bypasses size cap. | `src/commands/update.rs:34-61`, `begin.rs:95-128` |
| 7 | **GW-H1** | HIGH | **Actor spoofing in `knox_record`/`knox_update`:** caller-supplied `"actor"` overrides authenticated `principal.subject`. | `crates/knox-gateway/src/lib.rs:1192-1193` |
| 8 | **BRK-H1/H2** | HIGH | **Unauthenticated loopback TCP broker + non-loopback `BrokerClient` redirect + unbounded `read_line` DoS.** | `src/broker/daemon.rs:39-52,118-120`, `client.rs:88-105` |
| 9 | **STO-H4/H5/H6** | HIGH | **`KnoxStore` contract drift:** `SqliteAdapter::read_context` always returns `actions: []` (breaking `ask`) and omits `with_tx`; `RelateAdapter` ignores `scope.project` and drops corrupt rows; `schema_cypher.rs` has wrong index property (`closedAt` vs `closed_at`) and missing `target` predicate (`shortestPath` Cartesian product). | `src/storage/{sqlite_adapter,relate_adapter,schema_cypher}.rs` |
| 10 | **MCP-C2** | CRITICAL | **Indirect prompt injection & UTF-8 byte-offset fragility in `sanitize_prompt`:** untrusted action/transcript fields interpolated verbatim into LLM prompts. | `src/commands/ask.rs:240-264`, `src/models/adapters/{cloud,local}.rs` |

---

## 3. Domain-by-Domain Engineering Findings

### 3.1 Remote Gateway (`crates/knox-gateway`)

**Critical**
- **GW-C1 — Cross-Tenant Isolation Failure:** Single `Option<Arc<KnoxKernel>>` shared across all authenticated orgs (`lib.rs:179`). Partition kernels per org or enforce mandatory tenant scoping inside `KnoxStore`/`KnoxKernel`.
- **GW-C2 — Lossy Org Path Collision:** `org_file` maps non-`[A-Za-z0-9-_]` to `_` (`sync.rs:170-182`). Use strict allow-list validation or SHA-256/base32 encoding.
- **GW-C3 — Revocation Bypass via `CompositeVerifier` Fallthrough:** Inactive-member checks live only inside `AdminStore::verify` (`admin.rs:437-443`). Move the check into `KnoxGateway::handle` after auth resolves `principal`.

**High**
- **GW-H1 — Actor Spoofing:** `parse_action_entry` prefers caller-supplied `"actor"` over `principal.subject` (`lib.rs:1192-1193`).
- **GW-H2 — Thread-Per-Connection DoS:** No concurrency cap, rate limiter, write timeout, or total request deadline (`lib.rs:1126-1143`).
- **GW-H3 — Silent Dual-Write Failure:** `let _ = self.sync_store.push_decisions(...)` drops sync errors after local kernel commits (`lib.rs:948-953, 995-1017`).
- **GW-H4 — In-Memory/Disk Divergence in `AdminStore`:** Mutates `self.state` and appends `audit.jsonl` *before* `save_locked` succeeds (`admin.rs:187-395`). Stage → write+fsync+rename → swap in-memory → append audit.
- **GW-H5 — Missing `fsync`/`sync_all` & Fixed Temp Filename:** `AdminStore::save_locked` and `JsonlSyncAdapter` call `flush()` only; `admin_state.json.tmp` is non-unique (`admin.rs:163-185`, `sync.rs:226-237`).
- **GW-H6 — Silent JSONL Corruption & Cursor Shift:** `if let Ok(item) = serde_json::from_str(...)` skips bad lines and shifts every subsequent integer cursor (`sync.rs:184-203`).
- **GW-H7 — `GET /sync/decisions` Bypasses `target_actors` Filtering:** Read-only org members can read targeted handoffs that `knox_begin` hides (`lib.rs:344-366` vs `841-851`).
- **GW-H8 — Container Hardening & Persistence Drift:** `Dockerfile` runs as `root`, has no `HEALTHCHECK` (nor `/healthz` route), and omits `ENV KNOX_ADMIN_DIR=/data/admin` (standalone containers lose auth state on restart).

**Medium / Low**
- **GW-M1:** Non-constant-time token/hash equality (`auth.rs:69-73`, `admin.rs:429`) — use `ring::constant_time::verify_slices_are_equal`.
- **GW-M2:** HS256 secret accepts any non-zero length; `nbf` ignored; missing `scope` defaults to `read`; no JWT mapping for `Scope::Admin`; empty `"teams": []` blocks fallback to `"groups"` (`auth.rs:134-268`).
- **GW-M3:** Dedup ID collisions in `knox_record` (`org|subject|summary`) and `knox_handoff` (`handoff|org|subject|session_id|summary`) drop distinct records (`lib.rs:924-926, 999-1002`).
- **GW-M4:** Streamable HTTP MCP `2026-07-28` non-compliance: malformed JSON returns `200 OK` tool list instead of `-32700`; unknown methods return `200 OK` instead of `-32601`; notifications don't return `202 Accepted`; raw structs instead of `CallToolResult`; no `OPTIONS` CORS preflight or `Mcp-Session-Id` (`lib.rs:270-296, 680-792`).
- **GW-M5:** `knox_handoff` checks `Scope::Write` only for sync push, not `kernel.handoff` (`lib.rs:980-1019`).
- **GW-M6:** O(N) full-file reads/parses on every sync push/pull; unbounded `GET /sync/decisions` and `GET /admin/audit`; duplicate audit storage in `admin_state.json` and `audit.jsonl`.
- **GW-M7:** `parse_query_param` lacks percent-decoding (`repo=acme%2Fknox` fails to match `"acme/knox"`).
- **GW-M8:** Inconsistent `401` (JWT) vs `403` (static/admin) on `allowed_teams` denial.
- **GW-M9:** `SyncRecordKind::CheckRule` and `Tombstone` are declared but never enforced.
- **GW-M10:** `http.rs` accepts `HTTP/1.999`, overwrites duplicate `Authorization` headers, mutates invalid UTF-8 lossily, and closes sockets silently instead of returning `400`/`413`.
- **GW-L1–L5:** Static token unknown roles downgrade to `Read`; relative RFC 9728 URLs when `KNOX_PUBLIC_URL` unset; no SIGTERM/SIGINT graceful shutdown; `Caddyfile` missing `flush_interval -1`; unpinned `:latest` tags in `docker-compose.yml`; no cross-process file lock on JSONL/Admin stores.

---

### 3.2 Core, Storage, Kernel & Broker (`src/{core,storage,broker,kernel.rs}`)

**High**
- **BRK-H1:** Unauthenticated loopback TCP broker daemon, single-threaded accept loop, no read/write timeouts, unbounded `read_line` (`src/broker/daemon.rs:39-52, 118-120`).
- **BRK-H2:** `BrokerClient` connects to unvalidated `broker.json` address (non-loopback exfiltration risk) with unbounded response reads (`src/broker/client.rs:88-105`).
- **BRK-H3:** TOCTOU stale-lock race in `try_acquire_spawn_lock` and fixed `broker.json.tmp` without `fsync` or Windows rename retry (`client.rs:187-206`, `daemon.rs:50-52`).
- **STO-H4:** `SqliteAdapter::record_batch` lacks `with_tx()`, swallows validation errors into warnings, ignores `batch.project_id`/`batch.actor`; `read_context` always returns `actions: []` (breaks `KnoxKernel::ask`); `trace` drops `symbol` (`src/storage/sqlite_adapter.rs:55-146`).
- **STO-H5:** `action_project_idx` indexes `(a.project_id, a.closedAt)` (actual property is `closed_at`, and `project_id` is never written); `SHORTEST_PATH_CROSS_LAYER_CYPHER` misses `target` predicate causing Cartesian product (`src/storage/schema_cypher.rs:12, 32`).
- **STO-H6:** `RelateAdapter` ignores `scope.project`/`scope.cursor` in `read_context` (O(N) scan), ignores `req.project`/`symbols`/`intent` in `check_guardrails`, overrides `batch.actor`, skips `new_id` existence check in `supersede`, unconditionally increments `soft_invalidated`, silently skips corrupt `payload_json` rows, swallows DDL errors, and interpolates Cypher in `is_closed` (`src/storage/relate_adapter.rs`).

**Medium / Low**
- **CORE-M7:** `ProfileId::fnv1a_hex()` actually uses `DefaultHasher` (SipHash-1-3, NOT guaranteed stable across Rust versions) (`src/core/profile.rs:532-536`).
- **CORE-M8:** `ProfilePaths::is_outside_repo` uses raw string prefix without path separator (`/tmp/repo` matches `/tmp/repo-profiles`) (`src/core/profile.rs:479-489`).
- **CORE-M9:** `KnoxConfig::from_env` silently resets corrupt `config.json`; `save_to_file` writes plaintext `model_api_key` non-atomically; `PeopleRegistry::save_to` is non-atomic (`config.rs:69,155-163`, `profile.rs:262`).
- **CORE-M10:** `SECRET_PATTERNS` misses `ghr_`, `github_pat_`, `xox[baprs]-`, PEM blocks, `Basic `; `is_file_excluded` misses `id_rsa`, `.npmrc`, `.pypirc`, `.netrc`, `credentials.json`; truncation notice appended *after* byte cap (`src/core/guardrails.rs`).
- **CORE-M11:** `SpanWriter` rotates without cross-process lock; telemetry/ledger silently drop corrupt JSONL lines; OTLP URL scheme unvalidated (`telemetry.rs`, `ledger.rs`).
- **KRN-M12:** `KnoxKernel::handoff` reports `rows_returned: 1` on error; `ask` skips telemetry on store error; `synthesize_grounded_answer` reports `egress_used: false` after failed network send; `write_tokens` estimates from `summary` only (`src/kernel.rs:336-450`).
- **STO-M13–M16:** `relate_adapter_trace.rs` ignores `opts.direction`/`depth`/`max_nodes`; `sanitize_rel_type` preserves leading digits (invalid Cypher); `get_storage_stats` swallows errors as `0`; `registry.rs` lacks WAL mode and `expand_tilde`.
- **BRK-L17–L18:** `BrokerClient::connect` maps all IO errors to `DatabaseBusy`; 25ms busy-poll loop in `BrokerDaemon`.

---

### 3.3 CLI, Commands, MCP, Ingest, Graph & Models (`src/`)

**Critical**
- **MCP-C1:** Global transcript fallback in `cmd_begin`/`cmd_update` risks ingesting unrelated project conversations (`begin.rs:130-177`, `update.rs:62-110`).
- **MCP-C2:** Indirect prompt injection via unsanitized persisted action fields & transcripts; `sanitize_prompt` uses fragile offset slicing against transformed lowercase string (`ask.rs:240-264`, `cloud.rs`, `local.rs`).
- **MCP-C3:** Arbitrary local file read via unvalidated `transcript_path`; silent metadata check bypass (`update.rs:34-61`, `begin.rs:95-128`).

**High**
- **MCP-H4:** Schema/handler drift (`knox_ask` missing `require_remote`/`model_profile`, `knox_record` missing `idem`/`dry_run`/`entries` fields, `knox_trace` missing `budget`/`format`/`mode`/`project`); unlisted legacy `knox_get_impact` still routed (`src/mcp/tools.rs`, `dispatch.rs:68-74`).
- **MCP-H5:** Cross-project data leakage in `GraphCache::get_or_load` (ignores `project_id` when `file_path` is set), `scan.rs::is_file_tracked_by_recent_ai`, `cmd_trace` (`from`+`to`), `resources/read`, and `prompts/get` (`architectural-audit` ignores `target_path`, `session-handover` dumps all sessions when `session_id` omitted).
- **MCP-H6:** Identity inconsistency: `hook.rs` records `git %an`, `scan.rs` hardcodes `"human"` and classifies `actor != "human"` as AI, `thoughts.rs` falls back to `"human"`.
- **MCP-H7:** `commit_record_batch` holds the SQLite write transaction open across synchronous HTTP embedding & contradiction checks (15–30s timeouts cause `SQLITE_BUSY`) (`src/commands/record.rs:716-772`).

**Medium / Low**
- **MCP-M8:** Guardrail negation check inspects 3 tokens before *first* match (false negatives); silent `limit: 50`; N+1 queries (`guardrails.rs`).
- **MCP-M9:** Blank `project` allowed; `supersedes` skips existence/cross-project/cycle validation; `session_implicit` inverted; bounded `list_recent_sessions(20/10)` scan (`record.rs`, `update.rs`).
- **MCP-M10:** `cmd_context` skips `resolve_project_identifier`; `cmd_trace` skips empty-string filtering; `cmd_begin` uses raw `&input.workspace`.
- **MCP-M11:** `LocalAdapter::rerank` N+1 sequential HTTP calls; `extract_proposals` swallows parse errors; both adapters hardcode `grounded: true` / `confidence: 0.9+` and cite *all* retrieved actions rather than `[ref:ID]` matches; hardcoded embedding dimensions (`1536`/`768`).
- **MCP-M12:** `git_log.rs` passes `"-n 500"` as one argv string with leading space and uses spoofable literal `COMMIT_START`/`FILES_START` markers.
- **MCP-M13:** Unbounded `load_full_graph` (`usize::MAX / 2`); silent error swallowing in `handoff.rs` and `rank.rs`.
- **MCP-L14:** Dead MCP adapters (`handle_check_guardrails`, `handle_get_lineage`, `handle_get_context`) and 3-line re-export stub (`src/commands/migrate.rs`).

---

### 3.4 Desktop Tauri Backend, React UI & Docs (`src-tauri/`, `ui/src/`, `docs/`)

**Critical**
- **UI-C1:** `"csp": null` disables WebView Content Security Policy completely (`src-tauri/tauri.conf.json:14`).
- **UI-C2:** `isDemo = import.meta.env.VITE_DEMO === "1" || !isTauri` silently falls back to fabricated `DemoAPI` data whenever Tauri runtime is absent; `ensureRuntime()` is dead code (`ui/src/services/knox-transport/runtime.ts:5-13`).

**High**
- **UI-H3:** Majority of Settings UI controls (`mcpCommandMode`, `guardrailsMode`, `enableMarkdownDigest`, `defaultGraphMode`, `defaultLivePhysics`, `showFileNodes`, `showLegendByDefault`, `showEdgeLabels`, `deduplicationMode`, `requireIngestPreview`, `defaultAuthor`, `strictGitHook`, `diffScanDepth`, `scannerIgnorePatterns`, `closeToTray`, `showDesktopNotifications`, `uiDensity`) persist only to `localStorage` and are never read by runtime/IPC. `closeToTray` is contradicted by `handle_window_event` (`src-tauri/src/lib.rs:163-168`).
- **UI-H4:** Synchronous blocking I/O (repo scans, RelateDB opens, JSONL parsing) runs directly inside `async fn` commands in `src-tauri/src/commands/ledger.rs:36-136` without `tokio::task::spawn_blocking`.
- **UI-H5:** `state.db.blocking_lock()` on the UI/exit thread (`src-tauri/src/lib.rs:90-92, 258-262`) risks deadlock on quit if a blocking command holds the mutex.
- **UI-H6:** Unused `tauri-plugin-fs` and `tauri-plugin-shell` compiled and registered despite zero granted permissions (`src-tauri/Cargo.toml:21-23`, `lib.rs:182-184`).

**Medium / Low**
- **UI-M7:** `PeopleTab.tsx` calls `invoke()` directly (bypasses `KnoxTransport`), duplicates `isTauriRuntime()` without checking `__TAURI__`.
- **UI-M8:** `tauri-adapter.ts` sends redundant dual camelCase + snake_case args; `src-tauri/src/commands/people.rs:19-22` uses `Role::parse_lossy` instead of `Role::parse_strict`.
- **UI-M9:** `PeopleRegistry::save_to` is non-atomic (`src/core/profile.rs:257-264`).
- **UI-M10:** `get_knox_md` and `reveal_in_explorer` accept unvalidated path arguments.
- **UI-M11:** Swallowed promise rejections (`StrayDbPromptModal.tsx:29`, `ErrorBoundary.tsx:57`, `theme.ts:55`); `ErrorBoundary.tsx:39` calls `localStorage.clear()`, wiping unrelated preferences.
- **UI-L13:** Missing `htmlFor` label bindings in `McpTab.tsx`.

---

## 4. Docs-vs-Code Fact Check

| Document Claim | Actual Code Reality |
|---|---|
| `docs/CODE_PRODUCTION_GUIDE.md:308`: *"complete, verified IPC inventory"* | **Stale** — predates `people.rs`, `ledger.rs`, and `graph::{explain_node,trace_path}`. |
| `docs/UI_UX_AUDIT_REPORT.md:303` (`FIND-SET-01` orphaned settings) | **Still unresolved** in current UI (`UI-H3`). |
| `McpView.tsx:774`: *"100% fail-proof, no Windows ..."* | **Overstated marketing copy** flagged previously in `UI_UX_AUDIT_REPORT.md:416`. |
| `docs/MULTI_USER_IMPLEMENTATION_REPORT.md`: `Role::parse_strict` enforced | **Gateway only** — `src-tauri/src/commands/people.rs` still calls `Role::parse_lossy`. |
| `docs/MULTI_USER_IMPLEMENTATION_REPORT.md`: `docker-compose --profile tailscale` works | `tailscale-serve.json` now exists, but `Dockerfile` still runs as `root`, lacks `HEALTHCHECK`, and omits `KNOX_ADMIN_DIR`. |
| `crates/knox-gateway/README.md`: SSE requires `flush_interval -1` | `crates/knox-gateway/Caddyfile` omits `flush_interval -1`. |
| `src/mcp/handlers/dispatch.rs` doc: *"Only seven advertised tools"* | Actually 8 tools (`TOOL_COUNT = 8`) plus unlisted legacy `knox_get_impact`. |
| `src/models/adapters/{cloud,local}.rs`: `grounded: true`, `confidence: 0.9+` | **Hardcoded**, not computed from actual `[ref:ID]` citations. |

---

## 5. Key Test Blind Spots

1. **Zero cross-org MCP tests** in `knox-gateway` (masks `GW-C1`).
2. **No egress-on + kernel integration test** covering `knox_record`/`knox_handoff` → `sync_store` → `knox_begin` (`GW-H3`, `GW-M3`).
3. **No static/JWT bypass test after member deactivation** (`GW-C3`).
4. **No percent-encoded query param test** (`?repo=acme%2Fknox`, `GW-M7`).
5. **No `SqliteAdapter` atomicity / `read_context` end-to-end test** (`STO-H4`).
6. **No `BrokerDaemon` security/DoS tests** (unbounded line, non-loopback `broker.json`, `BRK-H1`/`BRK-H2`).
7. **No `begin`/`update` cross-project transcript containment tests** (`MCP-C1`, `MCP-C3`).
8. **No `ProfileId` fixed-vector stability test** (`CORE-M7`) or sibling-prefix `is_outside_repo` test (`CORE-M8`).
9. **No schema-vs-`Deserialize` parity tests** for `src/mcp/tools.rs` (`MCP-H4`).
10. **No `cargo check -p knox-desktop` or `docker compose config`/`docker build` verification** yet.

---

## 6. Recommended 4-Sprint Remediation Roadmap

- **Sprint 1 — Security & Tenant Isolation (P0):**
  Fix `GW-C1` (per-org kernel partitioning), `GW-C2` (collision-free `org_file`), `GW-C3` (centralize `member.active` check in `KnoxGateway::handle`), `GW-H1` (bind `actor = principal.subject`), `UI-C1` (enable Tauri CSP), `UI-C2` (gate `isDemo` strictly), `MCP-C1`/`MCP-C3` (remove global transcript fallback & contain `transcript_path`), and `BRK-H1`/`BRK-H2` (broker token + loopback validation + timeouts/bounded reads).
- **Sprint 2 — Data Integrity & Storage Contracts (P1):**
  Fix `STO-H4` (`SqliteAdapter` tx + `actions` + `symbol`), `STO-H5` (`closed_at` / `project_id` / `shortestPath` target), `STO-H6` (`RelateAdapter` project scoping, `supersede` check, corrupt row handling), `GW-H4`/`GW-H5`/`GW-H6` (atomic fsynced writes, stage-before-mutate, corrupt JSONL handling), `MCP-H7` (move HTTP calls out of SQLite tx), and `CORE-M7` (replace `DefaultHasher` with deterministic FNV-1a/SHA-256).
- **Sprint 3 — Protocol, MCP & UI Wiring (P1/P2):**
  Fix `GW-M4` (Streamable HTTP JSON-RPC errors + CORS preflight + `CallToolResult`), `MCP-H4` (schema parity + remove `knox_get_impact`), `MCP-H5` (project scoping in `GraphCache`/`scan`/`trace`/`resources`/`prompts`), `MCP-H6` (explicit `actor_kind` instead of `actor != "human"`), `UI-H3` (wire or disable orphaned settings), `UI-H4`/`UI-H5` (`spawn_blocking` in `ledger.rs` + safe shutdown lock), and `UI-M7`/`UI-M8` (move `PeopleTab` into `KnoxTransport` + `Role::parse_strict`).
- **Sprint 4 — Hardening, Ops & Real E2E Tests (P2):**
  Fix `GW-H2` (bounded thread pool + rate limits), `GW-H8` (non-root `Dockerfile`, `KNOX_ADMIN_DIR`, `/healthz`, `HEALTHCHECK`), `Caddyfile` (`flush_interval -1`), pin Docker tags, fix `MCP-C2` (structured delimiters for untrusted LLM context), remove hardcoded `grounded`/`confidence`, and add tests for all 10 blind spots above.

---

## 7. Sprint 1 Remediation Status (Completed 2026-12-22)

### Fixed & Verified
- **GW-C1:** Added `with_org_kernel(org, kernel)` and `with_kernel_org(org)` tenant routing (`cross_org_denied` on mismatch) in `crates/knox-gateway/src/lib.rs`.
- **GW-C2:** Replaced lossy `_` sanitization in `JsonlSyncAdapter::org_file` with collision-free SHA-256 prefix directories (`org-<hex16>`).
- **GW-C3:** Moved `is_member_active` enforcement into `KnoxGateway::handle` so deactivation blocks static, `AdminStore`, and JWT callers uniformly.
- **GW-H1:** Bound `action.actor` unconditionally to the authenticated principal in `parse_action_entry` (prevents spoofing).
- **GW-H3:** Logged `sync_store.push_decisions` errors explicitly instead of discarding them.
- **GW-H4 / GW-H5:** Staged mutations in `AdminStore::commit_locked` with unique temp file + `sync_all()` + atomic rename *before* swapping live state and appending `audit.jsonl`; added `sync_all()` to `JsonlSyncAdapter`.
- **GW-H6:** `JsonlSyncAdapter::read_all` now fails loudly (`Err(InvalidData)`) on corrupt JSONL lines instead of silently dropping lines and shifting cursors.
- **GW-H7:** Applied targeted handoff visibility filtering on `GET /sync/decisions` matching `knox_begin`.
- **GW-H8:** Hardened `Dockerfile` (non-root `USER knox`, `KNOX_ADMIN_DIR=/data/admin`, `HEALTHCHECK`), added unauthenticated `GET /healthz` / `/health`.
- **GW-M7:** Added percent-decoding to `parse_query_param` (`acme%2Fknox` → `acme/knox`).
- **GW-L4:** Added `flush_interval -1` to `Caddyfile`.
- **BRK-H1 / BRK-H2:** Enforced loopback-only `SocketAddr` validation, read/write timeouts, and 16 MiB bounded frame reads in `BrokerClient` and `BrokerDaemon`.
- **CORE-M7 / CORE-M8 / UI-M9:** Replaced `DefaultHasher` with deterministic 32-bit FNV-1a in `fnv1a_hex`, fixed sibling-prefix check in `ProfilePaths::is_outside_repo`, and made `PeopleRegistry::save_to` atomic.
- **UI-C1 / UI-C2 / UI-M8:** Enabled strict WebView CSP in `src-tauri/tauri.conf.json`, gated `isDemo` strictly on `VITE_DEMO === "1"`, and switched `add_person` in `src-tauri/src/commands/people.rs` to `Role::parse_strict`.

### Verification After Sprint 1
- `cargo test -p knox-gateway` → **26 passed, 0 failed** (15 unit + 3 `live_http` + 8 `multi_user_integration`)
- `cargo test --lib core::profile::tests` → **6 passed, 0 failed**
- `npm run build` in `D:\Knox\ui` (`tsc && vite build`) → **Passed (0 errors)**
- *Note:* `crates/knox-gateway/src/admin.rs` emits 2 deprecation warnings for `ring::constant_time` (`ring 0.17`); replace with a small constant-time byte compare helper in Sprint 2.

### Remaining Open (Sprints 3–4)
- **Sprint 2 — Fixed & Verified (2026-12-22):**
  - `GW-M1`: Replaced deprecated `ring::constant_time` in `crates/knox-gateway/src/admin.rs` with branchless `ct_eq_bytes` (**0 warnings**).
  - `STO-H5`: Fixed `closedAt` → `closed_at` in `action_project_idx` and added missing `target` predicate in `SHORTEST_PATH_CROSS_LAYER_CYPHER` (`src/storage/schema_cypher.rs`).
  - `STO-H4`: Wrapped `SqliteAdapter::record_batch` in `guard.with_tx`, applied `batch.project_id`/`batch.actor` defaults, populated `ContextResult.actions` from `out.results`, and forwarded `scope.query`/`scope.cursor`/`next_cursor` (`src/storage/sqlite_adapter.rs`).
  - `MCP-C1 / MCP-C3`: Removed unscoped global IDE transcript fallback in `src/commands/begin.rs` and `src/commands/update.rs`, logged auto-ingest errors instead of discarding them, and made `std::fs::metadata(path)?` fail closed.
  - `UI-H4`: Wrapped blocking I/O inside `tokio::task::spawn_blocking` across all 4 async commands in `src-tauri/src/commands/ledger.rs`.
  - **Verification:** `cargo test -p knox-gateway` (**26/26, 0 warnings**), `cargo check -p knox-desktop` (**0 errors, 0 warnings**), `cargo test --lib commands::begin` (**3/3**), `cargo test --lib core::profile` (**6/6**).
- **Sprint 3 — Fixed & Verified (2026-12-22):**
  - `GW-M4`: Strict JSON-RPC parsing (`-32700` Parse error), `-32601` Method not found, `202 Accepted` on `notifications/*` without `id`, `-32000` (`kernel_not_attached`) when `tools/call` has no kernel, and `OPTIONS` preflight `204` (`crates/knox-gateway/src/lib.rs`).
  - `MCP-H5` (partial): Passed `key.project_id` through `GraphCache::get_or_load` when `file_path` is set (`src/graph/cache.rs`).
  - `UI-H5`: Switched shutdown `blocking_lock()` calls to `try_lock()` in `src-tauri/src/lib.rs`.
  - **Verification:** `cargo test -p knox-gateway` (**27/27, 0 warnings**), `cargo check -p knox-desktop` (**0 errors, 0 warnings**).
- **Sprint 4 — Completed Subset & Verified (2026-12-22):**
  - `GW-H2`: Bounded concurrent TCP connections (cap `128`, `503 server_busy` when saturated, RAII `ConnGuard` decrement) and `5s` `write_timeout` in `spawn_http_gateway` (`crates/knox-gateway/src/lib.rs`).
  - `MCP-C2` (partial): Added `is_char_boundary` guards in `sanitize_prompt` (`src/commands/ask.rs`).
  - **Verification:** `cargo test -p knox-gateway` (**27/27, 0 warnings**), `cargo test --lib commands::ask` (compiled cleanly, 0 unit tests in module). Docker CLI is not installed on this machine, so `docker compose config` / `docker build` remain unverified.
- **Remaining Longer-Term Backlog:**
  - `STO-H6` (`RelateAdapter` project scoping & `supersede` target check), `MCP-H7` (pre-compute embeddings outside `db.with_tx` in `src/commands/record.rs`), structured XML/JSON prompt delimiters for untrusted action fields (`MCP-C2`), `MCP-H4` (JSON schema parity), `MCP-H6` (`actor_kind`), remaining `MCP-H5` sites (`scan.rs`, `cmd_trace`, `resources/read`, `prompts/get`), `UI-H3` (wire/hide orphaned settings), live JWKS/OIDC verifier, and Docker CI validation.
