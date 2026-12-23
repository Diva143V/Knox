# Knox v2 Feature Checklist Audit

**Date:** 2026-12-23  
**Branch:** `knox-v2` @ `822d88b` plus the vNext chat / Windows scan remediations  
**Scope:** Re-verify the 11 vNext items against the **app-functional** bar: the capability exists and works in CLI/MCP and, where it is a desktop feature, in the Knox app. Spec-complete cutovers that are not required for the desktop app stay documented gaps.

**Pass bar used here**

- **exists:** code, docs, or tests for the named capability are in the tree.
- **app-functional:** the live CLI/MCP/desktop path used by the product works.
- **broken:** the live path fails.
- Externally gated items (GitHub browser SSO, production signing secrets, crates.io publish) stay documented gaps unless already wired.
- SQLite remaining as the default Decision Layer is acceptable unless it blocks the desktop app.

## Test and smoke results (2026-12-23, Windows)

| Check | Result |
| --- | --- |
| `cargo fmt --all -- --check` | **Passed.** |
| `cargo clippy --workspace --all-targets -- -D warnings` | **Passed.** |
| `cargo test --workspace` (`KNOX_TEST_BIN=target/debug/knox.exe`) | **Passed.** |
| `cargo test -p knox-gateway` | **Passed** as part of the workspace run (unit, live HTTP, multi-user). |
| `python scripts/mcp_smoke.py --store sqlite --mode roundtrip` | **Passed.** |
| `python scripts/mcp_smoke.py --store relate --mode roundtrip` | **Passed after remediation.** |
| `pnpm --dir ui test` | **54 passed** after chat-panel tests. |
| `pnpm --dir ui build` / `typecheck` | **Passed.** |
| `knox doctor` | **Passed.** SQLite schema v11; Graphify CLI not found. |
| `knox people add/list` | **Passed.** |
| `knox broker start/status/stop` | **Passed.** Relate schema v12. `broker start` stays in the foreground by design. |
| `knox import graphify` fixture | **Passed.** |
| `knox scan --code` tiny repo | **Passed.** |
| `knox scan --code` this full repo | **Passed after remediation.** First live run failed with broker timeout `10060`; ingest now finishes in ~23s debug (`2711` nodes, `50999` edges). Desktop **Scan Code Layer** also completed (`2733` nodes, `51427` edges). |
| `knox migrate relate` | **Passed.** |
| `knox export decisions --profile` | **Passed.** |
| Local MCP `serve --stdio` SQLite roundtrip | **Passed.** 8 tools. |
| Local MCP Relate roundtrip | **Passed after remediation.** Previously hung on process exit because the spawned broker inherited the parent stdio pipes. |
| Gateway loopback | **Passed.** Unauthenticated `POST /mcp` returned `401` + `WWW-Authenticate`. Authenticated `tools/list` returned the same 8 tools. |
| Desktop Tauri | Graph layers, Scan Code Layer, Activity Meter, Stats, Agent Copilot, Settings Model, People `/admin`, chat toggle, Settings empty state, mock-profile send, transcript persistence, citation click, and inspector replacement completed. Unscoped Global KG ask now returns citations after the retrieval fix. |

## Scorecard

| # | Item | Exists | App-functional |
| ---: | --- | --- | --- |
| 1 | RelateDB | yes | yes for migrate, broker, Code Layer, gateway Relate path. SQLite remains the default Decision Layer. |
| 2 | Multi-Tier Profiles | yes | yes: profile dirs, `KNOX_ORG_OVERLAY_DIR`, people CLI, JSONL export/import. |
| 3 | Graphify / Code Layer | yes | yes after the Windows full-repo scan fix. |
| 4 | Online Integration & Auth | yes | yes for gateway tests and loopback auth. GitHub browser SSO remains unimplemented. |
| 5 | Knowledge Graph UI | yes | yes for Code / Decision / Unified layers, clusters, slider, Agent tab. Decision graph data still reads SQLite. |
| 6 | Lean Traversal | yes | yes: A/B harness and `audits/token_benchmark_baseline.json`. Live LLM arm stays optional. |
| 7 | Publish Key | yes | release workflow, checksums, Cosign/updater docs exist. Production secrets stay a documented gap. |
| 8 | Specs & Product Standards | yes | glossary, ADRs, RFCs, CI on `knox-v2`, fmt/clippy/tests. |
| 9 | Activity Meter | yes | title-bar meter and Stats breakdown exist; live ledger values need the Tauri runtime. |
| 10 | MCP ingestion | yes | local record/handoff roundtrip works. Default SQLite `knox_record` still reports `skipped_noise: 0`. |
| 11 | Local & Remote MCP | yes | 8 tools on STDIO and gateway; competitor audit file exists. |

## What changed since the 2026-12-22 audit (`953a037`)

Later `knox-v2` commits already closed the earlier fmt/clippy failures, missing ADRs, JWKS verifier, `knox people` CLI, graph viewport culling, and the Relate bench arm. This follow-up re-checked HEAD and then fixed the remaining app-facing failures:

1. **Full-repo `knox scan --code` on Windows.** Relate imported ~50k tree-sitter edges with one Cypher statement per node/edge, and the broker client timed out at 30s (`os error 10060`). Import now uses labeled unique-key `UNWIND` batches, and the broker client/daemon socket timeouts cover a full-repo ingest.
2. **Relate MCP shutdown hang.** Auto-spawned `knox broker` inherited the parent stdio pipes on Windows, so IDE-style smoke clients never saw EOF. Broker spawn now clears stdio inheritance and starts the daemon in a new process group.
3. **Desktop Global KG ask returned no citations.** Unscoped `execute_ask` used the first registered project, so Agent Copilot and chat missed actions stored under later projects. Unscoped ask now searches the whole ledger.

## Remaining documented gaps (not app blockers)

- Local CLI, MCP STDIO, and Tauri Decision Layer still default to SQLite. Relate is used for profiles, Code Layer, migrate, and the gateway.
- GitHub OAuth browser login is not implemented. Gateway JWKS/RS256 verification is wired for configured issuers.
- Production Cosign/Authenticode/Tauri updater secrets and crates.io/npm publish remain external.
- Default SQLite MCP `knox_record` still returns `skipped_noise: 0`; Relate/kernel record applies the store-level noise filter.
- Agent Copilot and the new chat panel still retrieve Decision Layer context from SQLite.

## Chat panel

The desktop app now has a title-bar chat toggle and a right-side transcript panel. It reuses `ask_knox` / `execute_ask`, `ModelRouter`, the Egress Gate, citation filtering, and the existing Settings `model_api_key`. Multi-turn history is persisted in `localStorage` per project. If the model profile is `off` or a cloud profile has no stored key, the panel points at Settings → Model.
