# Plan: Remaining Knox vNext Audit Items

Derived from [docs/VNEXT_FEATURE_CHECKLIST_AUDIT.md](../docs/VNEXT_FEATURE_CHECKLIST_AUDIT.md) and [spec/capability-map.md](capability-map.md).  
Branch: `knox-v2` (head `8151dc5`, 4 commits ahead of `origin/knox-v2`).

## Ordered Execution Slices

| # | Slice | Module / Audit Item | Acceptance Criteria | Verification |
| --- | --- | --- | --- | --- |
| 1 | **`knox people` CLI** | Item #2 (Multi-Tier Profiles) | `knox people list\|add\|use\|remove\|import-env` manages `~/.knox/people.json` via existing `PeopleRegistry` API with `--json` output. | `cargo fmt --check`, `cargo test -j 2 --lib cli::` |
| 2 | **`knox export decisions --profile`** | Item #2 (Multi-Tier Profiles) | `knox export decisions` accepts optional `--profile <id>` to read from the Relate store (same tier as `knox import decisions`), keeping SQLite as fallback when omitted. | Unit/integration test exporting & re-importing via Relate profile store. |
| 3 | **R01–R10 store-level noise filter** | Item #10 (MCP/Agent-Driven Ingestion) | Route `record_batch` soft-filter through the canonical R01–R10 rule table in `src/ingest/rules.rs` instead of ad-hoc `is_noise_action`. | `cargo test -j 2 --lib ingest::` + `kernel::` |
| 4 | **Code Layer viewport culling & cap** | Item #3 & #5 (Graph UI) | Add viewport-aware culling helper for `KnoxGraphCanvas` and document/raise Code Layer node cap with unit tests. | `pnpm --dir ui test` + `pnpm --dir ui build` |
| 5 | **Relate A/B benchmark baseline** | Item #6 (Lean Traversal Token Validation) | Add Relate lean-traversal arm to `test_bench_ab.rs` and commit `audits/token_benchmark_baseline.json`. | `cargo test -j 2 --test test_bench_ab` |
| 6 | **Default Decision Layer cutover** | Items #1, #3, #5, #10, #11 | Flip local CLI/MCP/Tauri defaults from SQLite to `BrokeredRelateStore` after green cross-OS CI matrix (`SPEC-local-kernel-cutover.md`). | Full `cargo test --workspace` matrix |
| 7 | **Multi-org gateway & remote People UI** | Item #4 (Online Integration & Auth) | Per-org kernels in `knox-gateway`, remote `/admin` tab in desktop People modal, `knox_check` reading synced teammate decisions. | `cargo test -j 2 -p knox-gateway` + UI tests |

## Externally Gated Items (require human secrets/infra)

- **Live HTTPS JWKS fetch + TTL refresh** (requires HTTP client dep + live IdP endpoint; `KNOX_OIDC_JWKS_JSON` is already complete).
- **OSS release signing** (Tauri updater keys, Cosign, Authenticode, Apple notarization, `release-plz` `publish = true`).
- **Live LLM A/B arm** (`KNOX_RUN_LIVE_BENCH=1` + API key).
- **Cross-IDE CI matrix** (Claude Code / Cursor / Gemini CLI / Antigravity runners).
