# Spec Delta: `local-kernel-cutover` — Decision Layer Cutover

Status: proposed

## Objective
Route local CLI, MCP STDIO, and Tauri desktop Decision Layer operations through `KnoxKernel` + `BrokeredRelateStore`, retiring SQLite (`KnoxDb`) to a read-only migration source (`ADR-0001`).

## Current Behavior
- Local CLI (`src/cli/dispatch.rs`), MCP STDIO (`src/mcp/server.rs`), and Tauri desktop (`src-tauri/src/lib.rs`) still open `KnoxDb` (SQLite) directly.
- `src/mcp/server.rs` instantiates `KnoxKernel` over `SqliteAdapter` for telemetry/egress checks, while tool dispatch still hits SQLite handlers.
- `RecordResult` now includes `committed_ids` and `skipped_noise` (`record-contract` module).

## New Behavior
- Introduce an opt-in runtime toggle (`KNOX_STORE=relate`) to exercise `BrokeredRelateStore` across local MCP STDIO and CLI commands before flipping the default.
- Verify parity across `knox_context`, `knox_trace`, `knox_check`, `knox_record`, and `knox_handoff` on `BrokeredRelateStore` before removing `rusqlite` write paths.
- Update `knox doctor` and `README.md` to report RelateDB Parquet store status once cutover becomes default.

## Success Criteria
- All existing SQLite tests continue passing while `KNOX_STORE=relate` passes contract parity tests.
- `knox scan --code` and `knox export decisions` operate against the same profile store.
- Full workspace `cargo test --workspace` passes across Linux/macOS/Windows CI.

## Boundaries
- Always: keep `knox migrate relate` non-destructive (`.v11.bak` backup).
- Ask first: removing `rusqlite` from `Cargo.toml` or flipping default local store before CI matrix is green.
- Never: drop user data in `~/.knox/knox.db` automatically.
