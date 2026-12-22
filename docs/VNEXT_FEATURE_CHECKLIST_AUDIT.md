# Knox v2 Feature Checklist Audit

**Date:** 2026-12-22  
**Branch:** `knox-v2` @ `953a037` (same tip as `feat/knox-vnext`)  
**Scope:** Report-only check of the 11 vNext items against specs, code, automated tests, and local smoke runs. No product fixes are included.

**Specs used**

- [projects/001-knox-vnext/SPEC-knox-vnext.md](../projects/001-knox-vnext/SPEC-knox-vnext.md)
- [projects/001-knox-vnext/IMPLEMENTATION_PLAN.md](../projects/001-knox-vnext/IMPLEMENTATION_PLAN.md)
- [projects/001-knox-vnext/Knox vNext — Research, Validation & Architecture Plan.md](../projects/001-knox-vnext/Knox%20vNext%20%E2%80%94%20Research,%20Validation%20%26%20Architecture%20Plan.md)
- [GLOSSARY.md](../GLOSSARY.md)

**Verdict key:** `present` = the named capability is implemented and the exercised path worked. `partial` = code exists, but the spec intent is incomplete or a live check failed. `missing` = the named capability is not in the tree.

## Test and smoke results

| Check | Result |
| --- | --- |
| `cargo fmt --all -- --check` | **FAIL.** Unformatted gateway and `src/commands/begin.rs` hunks. |
| `cargo clippy --workspace --all-targets -- -D warnings` | **FAIL.** `clippy::too_many_arguments` on `AdminStore::upsert_member` and `AdminStore::create_token` in `crates/knox-gateway/src/admin.rs`. |
| `cargo test --workspace` | **FAIL.** Stopped at `test_grounded_three_arm_ab_benchmark`: `Fixture T08 references missing path: docs/adr/0001-relate-parquet-and-headless-broker.md`. |
| `cargo test --workspace --no-fail-fast` | Same A/B fixture failure. A later rerun also failed `test_d4_scale_latency_benchmarks_on_10k_records`; an isolated rerun passed (`Context p95 57ms`, `Trace p95 365ms` under debug limits). |
| `tests/test_vnext_contract.rs` | **5 passed.** |
| `crates/knox-gateway` unit + `live_http` + `multi_user_integration` | **15 + 3 + 9 passed.** |
| `pnpm --dir ui test` | **39 passed.** |
| `pnpm --dir ui build` | **Passed** (2344 modules). |
| `knox doctor` | **Passed.** Reports SQLite integrity, schema v11, Graphify CLI not found. |
| `knox broker start/status/stop --profile audit-smoke` | **Passed** when the daemon stayed in the foreground/background long enough for status. |
| `knox import graphify <fixture> --profile audit-smoke` | **Passed.** `nodes_upserted: 2`, `edges_upserted: 3`. |
| `knox migrate relate --profile audit-migrate` | **Passed.** 29 SQLite actions copied; backup `~/.knox/knox.db.v11.bak` created. |
| `knox export decisions --repo <temp>` | **Passed.** Wrote `.knox/shared-decisions.jsonl` with 0 decisions from the live SQLite DB. |
| `knox scan --code .` | **FAIL on this Windows machine.** Broker connect timed out (`os error 10060`) or spawn wait timed out, including when a repo broker had just answered `broker status`. |
| Local MCP `serve --stdio` | **Passed.** `initialize` + `tools/list` returned the 8 tools. |
| Gateway loopback `127.0.0.1:18787` | **Passed.** Unauthenticated `POST /mcp` returned `401` + `WWW-Authenticate`. Discovery returned RFC 9728 JSON. Static bearer `tools/list` returned the same 8 tools. |
| `pnpm run tauri dev` | Desktop window launched (`Knox — Knowledge Graph`). Browser check of the Vite UI confirmed Graph layer toggles, Agent tab, Scan Code Layer, and Activity Meter chrome. Browser preview cannot exercise Tauri IPC (`getStatus`, `scanCodeLayer`, ledger). |

GitHub: tag/release `v2.1.0` is published (2026-12-22) with platform archives, SHA256 sidecars, and the Windows NSIS installer. Recent `main` CI runs listed by `gh run list` are failures; this audit did not re-run GitHub Actions. CI workflow triggers are still `main` only.

## Scorecard

| # | Item | Verdict |
| ---: | --- | --- |
| 1 | RelateDB (replace SQL) | partial |
| 2 | Multi-Tier Profiles | partial |
| 3 | Graphify Code-to-KG Import | partial |
| 4 | Online Integration & Auth | partial |
| 5 | Knowledge Graph UI | partial |
| 6 | Lean Traversal Token Validation | partial |
| 7 | Publish Key (Open Source) | partial |
| 8 | Specs & Product Standards | partial |
| 9 | Activity Meter (Saved Tokens) | present |
| 10 | MCP/Agent-Driven Ingestion | partial |
| 11 | Local & Remote MCP + Competitor Audit | partial |

**Rollup:** none of the 11 items is entirely missing, and none of items 1–8 or 10–11 fully matches the spec. Item 9 is present as a desktop Activity Meter. The list is **not** fully available.

---

## 1. RelateDB (replace SQL) — partial

**Spec intent:** Primary store becomes RelateDB Parquet Directory Store behind `KnoxStore`. SQLite remains only as a read-only migration source. A headless `knox broker` owns the single writer.

**What is there**

- `KnoxStore` seam: `src/storage/store.rs`
- Relate adapter: `src/storage/relate_adapter.rs`, `relate_cypher.rs`, `relate_adapter_trace.rs`, `schema_cypher.rs` (`relate = "1.7.0"`)
- Broker: `src/broker/`, CLI `knox broker start|status|stop`
- One-way migrate: `knox migrate relate` in `src/commands/profile_sync.rs`
- Tests: `test_knox_store_contract_fake_and_relate`, Relate unit tests, migrate parity test, broker four-writer contract test

**Live evidence:** `knox migrate relate --profile audit-migrate` copied 29 actions and created the v11 backup. Broker status against a live `audit-smoke` daemon returned Relate stats (`schema_version: 12`).

**Gaps**

- Local CLI, MCP STDIO, and Tauri desktop still open SQLite (`src/cli/dispatch.rs` `open_db`, `src/mcp/server.rs` `dispatch_request`, `src-tauri/src/lib.rs` `AppState.db: KnoxDb`).
- `knox doctor` still reports SQLite as the operational database.
- `SqliteAdapter` is writable unless constructed with `read_only`.
- `rusqlite` remains a production dependency.
- README architecture still describes SQLite WAL as Layer 1.

## 2. Multi-Tier Profiles — partial

**Spec intent:** Isolated repo Profile under `~/.knox/profiles/<repo-id>/`, optional read-only org Guardrail overlay, Shared Decision Export JSONL, author identity on Actions/Sessions.

**What is there**

- `ProfilePaths::resolve` writes outside the repo (`src/core/profile.rs`).
- Shared Decision Export/import CLI (`knox export decisions` / `knox import decisions`).
- People registry + desktop People tab.
- Overlay field and in-process overlay snapshot test (`test_compacted_org_overlay_snapshot_loads_first`).

**Live evidence:** migrate/import created profile directories under a temp `KNOX_PROFILES_DIR`. Export wrote `.knox/shared-decisions.jsonl`.

**Gaps**

- `ProfilePaths::resolve()` always passes `org_overlay_dir = None`. There is no CLI/env mount for the org overlay.
- Export reads SQLite `query_actions`; import writes Relate through the broker. The two tiers are not the same store.
- No `knox people` CLI.
- ADR-0002 file referenced by the implementation plan is absent.

## 3. Graphify Code-to-KG Import — partial

**Spec intent:** Pure-Rust streaming import of `graphify-out/graph.json`, Bridge Edges tagged `EXTRACTED` vs `INFERRED`, `closedAt` invalidation, post-commit debounce. Native tree-sitter scan is the no-Python fallback.

**What is there**

- `src/ingest/graphify.rs`, `knox import graphify`, optional `--run`
- Native `knox scan --code` / Tauri `scan_code_layer`
- Hook refresh in `src/commands/hook.rs`
- Tests: Graphify provenance/soft-invalidation, `test_graphify_bridge_edges_and_soft_invalidation`

**Live evidence:** importing a tiny fixture succeeded. `knox doctor` correctly reported Graphify CLI not found and pointed at `knox scan --code`.

**Gaps**

- `knox scan --code .` failed on this Windows audit with broker TCP timeout / spawn timeout.
- Local MCP/CLI `knox trace` still uses the SQLite `cmd_trace` path, not a Code+Decision Cypher `shortestPath`.
- No 10k-node / 50 ms p95 Code Layer latency test.
- Graph canvas requests at most 300 Code Layer nodes (`KnoxGraphCanvas.tsx`); Tauri default cap is 400.

## 4. Online Integration & Auth — partial

**Spec intent:** Separate `knox-gateway` crate, OAuth 2.1 / GitHub SSO, team RBAC, delta sync behind the Egress Gate. Local binary stays offline-first.

**What is there**

- `crates/knox-gateway/` with HS256 JWT, static tokens, AdminStore hashed tokens, `KNOX_ALLOWED_TEAMS`, RFC 9728 discovery, `/admin/*`, `/sync/decisions`
- Docker/Caddy/Tailscale templates and `crates/knox-gateway/README.md`
- Gateway tests for 401, JWT, RBAC, member deactivation, sync filters

**Live evidence:** loopback gateway returned `401` without a token and `200` + 8 tools with a static bearer. Egress defaulted off.

**Gaps**

- Live JWKS / GitHub OIDC is a scaffold. `main.rs` warns that `KNOX_OIDC_ISSUER` verification is not implemented.
- Gateway `main` attaches one kernel/profile, not per-org kernels.
- People tab has no remote `/admin` UI.
- `docs/MULTI_USER_IMPLEMENTATION_REPORT.md` still lists JWKS, remote People UI, and `knox_check` against synced teammate decisions as open.

## 5. Knowledge Graph UI — partial

**Spec intent:** Dual-layer canvas (Code / Decision / Unified), collapsed subsystem clusters, bi-temporal slider, provenance badges, viewport culling, graph-grounded Agent tab.

**What is there**

- Layer toggle and slider: `ui/src/components/graph/TemporalSlider.tsx`
- Code nodes, clusters, EXTRACTED/INFERRED styling
- Agent tab: `ui/src/components/views/AgentView.tsx`
- Scan Code Layer button and observability spans table

**Live evidence:** Vite UI showed Code Layer / Decision Layer / Unified Bridge, Agent Copilot, Scan Code Layer, and the Activity Meter pill. Native `tauri dev` opened the desktop window. Browser preview could not load IPC data.

**Gaps**

- No viewport/culling implementation found under `ui/src/components/graph`.
- No UI tests for layer mode, clusters, AgentView, or Activity Meter. CI does not run `pnpm --dir ui test`.
- AgentView `onAsk` calls `KnoxAPI.askKnox` → SQLite `cmd_ask`, not Relate Code Layer / `KnoxKernel::ask`.
- Decision graph data still comes from SQLite actions.

## 6. Lean Traversal Token Validation — partial

**Spec intent:** 3-arm A/B harness (No Knox / Flat Knox / Lean Traversal) over T01–T10, five cost terms kept separate, committed baseline JSON.

**What is there**

- `fixtures/tasks/T01.json`–`T10.json`
- `tests/test_bench_ab.rs` `test_grounded_three_arm_ab_benchmark`
- Optional live LLM arm gated by `KNOX_RUN_LIVE_BENCH=1`
- Older `tests/test_bench.rs` still passes

**Gaps**

- The grounded A/B test currently **fails** because T08 cites missing `docs/adr/0001-relate-parquet-and-headless-broker.md`.
- Arms execute SQLite `cmd_context` / `cmd_trace`, not Relate lean traversal.
- `audits/token_benchmark_baseline.json` is absent.
- Live LLM `output_tokens` / `pass_rate` were not run.

## 7. Publish Key (Open Source) — partial

**Spec intent:** Signed/attested OSS artifacts, Tauri updater keys, Cosign, Windows Authenticode, crates.io trusted publishing. The implementation plan marks external signing as deferred.

**What is there**

- `v2.1.0` GitHub Release with archives, SHA256 files, and `Knox_2.1.0_x64-setup.exe`
- `.github/workflows/release.yml` uses `actions/attest-build-provenance@v2`
- `release-plz.yml` + `release-plz.toml` (`publish = false`)

**Gaps**

- No Tauri updater public key / `TAURI_SIGNING_PRIVATE_KEY` in `src-tauri/tauri.conf.json`
- No Cosign, SignPath, or Apple notarization steps
- crates.io / npm / Homebrew publishing is disabled
- This audit did not run `gh attestation verify` against the published assets

## 8. Specs & Product Standards — partial

**Spec intent:** Green CI, aligned SemVer, GLOSSARY, ADRs, RFC template.

**What is there**

- CI workflow with fmt, clippy `-D warnings`, UI build, cross-OS `cargo test --workspace`, MCP STDIO smoke
- Manifests declare `2.1.0`
- `GLOSSARY.md` and the vNext spec/plan/architecture docs
- `v2.1.0` release exists

**Gaps**

- `docs/adr/` is empty; plan-cited ADR-0001/0002/0003 files are missing
- `docs/rfcs/` is missing, including the RFC cited by the multi-user report
- Local `cargo fmt --check` and `clippy -D warnings` fail on this branch
- Local `cargo test --workspace` fails on the A/B fixture
- CI triggers only `main`, not `knox-v2`
- README still documents the SQLite-only architecture
- No Claude Code / Cursor / Gemini CLI / Antigravity CI matrix

## 9. Activity Meter (Saved Tokens) — present

**Spec intent:** Header pill plus Stats breakdown; measured overhead separate from `~est` avoided file tokens.

**What is there**

- `ui/src/components/layout/ActivityMeter.tsx` in the title bar
- `StatsView.tsx` Token Economics section with measured vs `~est`
- `src/core/ledger.rs`, Tauri `get_token_ledger_summary`
- `test_kernel_telemetry_and_ledger_end_to_end`

**Live evidence:** title bar rendered the meter (`Ledger Error` in the non-Tauri browser preview). Stats showed measured schema/write/read fields and `~est` avoided/net labels.

**Remaining nits (not enough to downgrade the item):** no dedicated UI unit test; avoided tokens are estimated (`bytes/4`, capped), not live-LLM measured; CLI `knox metrics` still reports format-vs-JSON savings.

## 10. MCP/Agent-Driven Ingestion — partial

**Spec intent:** Keep R01–R10 as Tier 1. `knox_record` soft-filters batches and returns `{ committed_ids, skipped_noise }`. Handoff is a batched end-of-session write. Optional local distillation.

**What is there**

- R01–R10 in `src/ingest/rules.rs` for transcript ingest
- Local MCP record/handoff tests in `tests/test_mcp.rs`
- Kernel/Relate `record_batch` skip-noise path used by gateway
- Git hook + `knox scan` for out-of-band edits

**Live evidence:** local STDIO MCP listed `knox_record` and `knox_handoff`. Gateway `tools/list` did the same.

**Gaps**

- Local STDIO `knox_record` still calls SQLite `cmd_record` and returns `ids` / `deduped` / `warnings`, not `{ committed_ids, skipped_noise }`.
- Store-level noise filter is `is_noise_action`, not the R01–R10 table.
- No dedicated async transcript-distillation job as specified.
- In-band MCP writes remain on the local hot path.

## 11. Local & Remote MCP + Competitor Audit — partial

**Spec intent:** Local STDIO stays default. Remote Streamable HTTP MCP (2026-07-28) shares the 8-tool kernel. Competitor audit filed as its own artifact. Cross-IDE smoke matrix.

**What is there**

- 8-tool catalog and `test_all_tools_count_and_names`
- Local STDIO server
- Gateway `POST /mcp` JSON transport, Origin checks, shared tool list
- Competitor comparison table in the vNext research plan (Mem0, Zep/Graphiti, Cognee, Supermemory)

**Live evidence:** local STDIO and gateway HTTP both returned the same 8 tool names.

**Gaps**

- Local STDIO still dispatches through SQLite handlers, not a thin transport over `KnoxKernel`.
- `projects/001-knox-vnext/external/` contains only a README; no standalone competitor-audit file.
- No IDE matrix in CI.
- Remote auth is HS256/static tokens, not GitHub OIDC.

## Missing / incomplete names from the 11-item list

All 11 names have some implementation. The incomplete ones are:

1. RelateDB (replace SQL)
2. Multi-Tier Profiles
3. Graphify Code-to-KG Import
4. Online Integration & Auth
5. Knowledge Graph UI
6. Lean Traversal Token Validation
7. Publish Key (Open Source)
8. Specs & Product Standards
10. MCP/Agent-Driven Ingestion
11. Local & Remote MCP + Competitor Audit

**Activity Meter (Saved Tokens)** is the only item scored present.

Highest-signal blockers found by running the branch: fmt/clippy fail, workspace tests fail on missing ADR files, `knox scan --code` failed on this Windows machine, SQLite is still the default local Decision Layer, and GitHub SSO plus OSS signing keys are not finished.
