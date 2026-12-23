# Plan: Externally Gated Items (Code-Ready + Secret-Gated Steps)

Tracks the four items deferred from [PLAN-remaining-audit-items.md](PLAN-remaining-audit-items.md). Each track separates **local code we can implement and test immediately** from the **external secrets/infra** a human must supply later.

---

## 1. Live HTTPS JWKS Fetch + TTL Refresh (`crates/knox-gateway`)

**Current state:** `JwksVerifier::from_jwks_json(&str, &OidcConfig)` works offline via `KNOX_OIDC_JWKS_JSON` using `ring` (`RSA_PKCS1_2048_8192_SHA256`). `crates/knox-gateway/Cargo.toml` has no HTTP client dependency; `main.rs` warns when `KNOX_OIDC_ISSUER` is set without `KNOX_OIDC_JWKS_JSON`.

### Code-ready work (no external endpoint needed)
1. Add `ureq` (already in the workspace lockfile used by `knox`) to `crates/knox-gateway/Cargo.toml`.
2. Add `JwksCache` (in `crates/knox-gateway/src/auth.rs`) wrapping `RwLock<JwksVerifier>` with:
   - `jwks_uri: String`, `ttl: Duration` (default 300s, configurable via `KNOX_OIDC_JWKS_TTL_SECS`), `last_fetched: Instant`, and `min_refresh_interval: Duration` (e.g. 15s cooldown to prevent thundering herd on bad `kid`).
   - Support injectable fetcher closure `Box<dyn Fn(&str) -> Result<String, String> + Send + Sync>` so unit tests verify TTL expiry, `kid` miss refresh, cooldown throttling, and stale-cache fallback without hitting the internet.
   - Support optional `KNOX_OIDC_JWKS_URI` (fallback: OIDC discovery `/.well-known/openid-configuration` → `jwks_uri`).
3. Wire `JwksCache` into `crates/knox-gateway/src/main.rs` when `KNOX_OIDC_ISSUER` is set without `KNOX_OIDC_JWKS_JSON` (keep `KNOX_OIDC_JWKS_JSON` as the offline override).
4. **Tests:** unit tests for initial load, TTL refresh, unknown-`kid` refresh, refresh cooldown, and failed-refresh fallback.

### External requirement
- Live HTTPS OIDC IdP issuer URL (`KNOX_OIDC_ISSUER` / `KNOX_OIDC_JWKS_URI`) for end-to-end staging validation.

**Verification:** `cargo clippy -p knox-gateway --all-targets -- -D warnings` and `cargo test -j 2 -p knox-gateway`.

---

## 2. Release Signing & Publishing (`.github/workflows/release.yml`, `release-plz.toml`, `src-tauri/tauri.conf.json`)

**Current state:** `release.yml` already builds 4 targets, computes SHA-256 checksums, and attaches GitHub build-provenance attestations (`actions/attest-build-provenance@v2`). `release-plz.toml` has `publish = false` for all 3 crates. `src-tauri/tauri.conf.json` has no `plugins.updater` or signing block.

### Code-ready work (no keys needed)
1. **Cosign keyless signing** in `.github/workflows/release.yml`: add an optional Sigstore Cosign step (`sigstore/cosign-installer@v3` + `cosign sign-blob --yes --bundle ...`) guarded by `if: ${{ vars.ENABLE_COSIGN == 'true' }}` (uses existing `id-token: write` permission — zero long-lived secrets required!).
2. **Tauri updater config template** (documented / opt-in env-gated step in `release.yml` using `TAURI_SIGNING_PRIVATE_KEY` + `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` when present, emitting `latest.json`).
3. **Windows Authenticode & Apple notarization guards** in `release.yml`: conditional steps guarded by secret presence (`WINDOWS_CERTIFICATE` / `APPLE_ID` + `APPLE_APP_SPECIFIC_PASSWORD` + `APPLE_TEAM_ID`) so unsigned builds keep succeeding on forks.
4. **Document exact setup** in `docs/RELEASE_SIGNING.md` (generating Tauri keys, setting GitHub Actions secrets/vars, verifying Cosign bundles, flipping `publish = true` in `release-plz.toml` when crates.io ownership is ready).

### External requirements (human secrets)
- `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (and public key in `tauri.conf.json`).
- `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`.
- `WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD` (or Azure Trusted Signing).
- `CARGO_REGISTRY_TOKEN` + flipping `publish = true` in `release-plz.toml`.

**Verification:** YAML syntax validation (Python `yaml.safe_load` / `actionlint` if installed) and dry-run review of conditional guards.

---

## 3. Live LLM A/B Benchmark Harness (`tests/test_bench_ab.rs`)

**Current state:** `test_live_llm_ab_benchmark` already exists in `tests/test_bench_ab.rs` supporting OpenAI, Grok/xAI, OpenRouter, Anthropic, and Gemini via `KNOX_RUN_LIVE_BENCH=1`, writing `audits/token_benchmark_live.json`.

### Code-ready work (no API key needed)
1. Add a reusable scoring/report module or helper and **offline mock-server smoke test** (spawning a loopback HTTP server mimicking OpenAI `/v1/chat/completions` JSON response) so `LiveProvider::call`, `score_live_arm`, and JSON report serialization are tested continuously without real credentials.
2. Add a GitHub Actions `workflow_dispatch` workflow (`.github/workflows/live-bench.yml`) allowing manual runs with repository secrets (`OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` / `OPENROUTER_API_KEY`), uploading `audits/token_benchmark_live.json` as an artifact.
3. Add explicit `pass_rate`, `avg_input_tokens`, and `avg_output_tokens` summary fields to the JSON report.

### External requirement
- A valid LLM provider API key (and `KNOX_RUN_LIVE_BENCH=1`) to run real inference and publish `audits/token_benchmark_live.json`.

**Verification:** `cargo test -j 2 --test test_bench_ab` (offline mock test + grounded 4-arm benchmark).

---

## 4. Cross-IDE Integration Smoke Matrix (`.github/workflows/ci.yml` / `scripts/`)

**Current state:** `.github/workflows/ci.yml` has a single `mcp-smoke` job testing `initialize` and `tools/list` over STDIO on Linux. It does not exercise tool calls (`knox_record` → `knox_context` → `knox_check` → `knox_trace` → `knox_handoff`) or client-specific MCP config snippets (Claude Code, Cursor, Gemini CLI, Antigravity).

### Code-ready work (no external IDE accounts needed)
1. Extract the inline Python smoke test into `scripts/mcp_smoke.py` supporting `--mode roundtrip` and `--store sqlite|relate` (testing `initialize`, `tools/list`, `knox_record`, `knox_context`, `knox_check`, `knox_trace`, `knox_handoff`, and clean EOF shutdown).
2. Add a client-config contract test validating the generated MCP JSON snippets for Claude Code, Cursor, Gemini CLI, and Antigravity against the `knox serve --stdio` CLI flags.
3. Extend `.github/workflows/ci.yml` `mcp-smoke` job into a matrix over `os: [ubuntu-latest, macos-latest, windows-latest]` and `store: [sqlite, relate]`.

### External requirement
- Proprietary IDE desktop GUI runners (if full GUI clicking/extension tests beyond MCP STDIO contract are later desired).

**Verification:** `python scripts/mcp_smoke.py --bin target/debug/knox.exe --store sqlite` and `--store relate` locally on Windows.

---

## Recommended Execution Order

1. **Track 1 (JWKS Cache + TTL Refresh)** — highest production security value; 100% testable locally with injectable fetcher.
2. **Track 4 (`scripts/mcp_smoke.py` + cross-OS/store matrix)** — directly unblocks **Slice 6** (Decision Layer cutover) confidence.
3. **Track 2 (Release signing workflow guards + `docs/RELEASE_SIGNING.md`)** — zero-risk template with keyless Cosign ready to enable via repo var.
4. **Track 3 (Live LLM mock test + `workflow_dispatch` workflow)** — verifies existing harness end-to-end without spending API tokens.
