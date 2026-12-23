# 0001. RelateDB Parquet Directory Store with Headless Single-Writer Broker

**Status:** Accepted
**Date:** 2026-12-21

## Context

Knox v2.1.0 uses SQLite (`rusqlite 0.31`, schema v11) accessed concurrently by up to four processes: the Tauri desktop app, the MCP STDIO server, the CLI, and git hooks, relying on `BUSY_TIMEOUT = 10s`. Moving to RelateDB unlocks native Cypher 25, pre-filtered vector search, full-text indexing, and incremental Parquet checkpoints — eliminating 5-query hydration and recursive CTE traversal hacks.

However, RelateDB permits only **one** process to hold a write lock (`Error::Locked`, exit code 5), and single-file `.rl` bundles block even read-only readers. Requiring the Tauri desktop app to remain open would break headless CLI and IDE-only users.

## Decision

1. Seal all storage access behind a high-level `KnoxStore` trait (`record_batch`, `read_context`, `trace`, `check_guardrails`, `import_code_graph`, `close_session`), making `KnoxDb::conn()` private to `src/storage/`.
2. Use RelateDB's **Parquet Directory Store** (not `.rl` bundles) as the primary vNext storage adapter (`RelateAdapter`), enforcing WAL commits `< 64 MiB` and a configurable `logical_graph_size_limit`.
3. Run a **standalone headless `knox broker` daemon** as the sole process holding the RelateDB write lock. It auto-starts on demand when the first write arrives and exits after an idle timeout (default: 5 minutes). Every other process — including the Tauri desktop app, MCP STDIO server, CLI, and git hooks — opens the store with `OpenMode::Follow` for lock-free live reads and sends mutations to the broker over IPC.
4. Keep `SqliteAdapter` strictly as a **read-only migration and parity-test adapter** (`knox migrate relate`), with no permanent dual-write mode in production.

## Consequences

- **Positive:** Eliminates multi-process lock contention, works identically in headless CLI/IDE and desktop workflows, keeps a single write path for integrity guards (replacing SQLite v9's 8 triggers), and prevents double-maintenance of two production databases.
- **Negative:** Requires Rust MSRV bump from `1.85` to `1.88`, introduces a small local IPC protocol for broker writes, and requires explicit one-way migration tooling for existing `knox.db` users.
