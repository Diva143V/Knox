# 0004. Hybrid Code Layer: Native Rust Tree-Sitter Default + Optional Graphify Import

**Status:** Accepted
**Date:** 2026-12-22

## Context

Initially Knox only imported an already-generated `graphify-out/graph.json` file because Graphify is Python-based and bundling Python inside `knox.exe` violates the pure-Rust binary guardrail (`G-BIN-01`). However, requiring every user to install and run an external Python CLI adds friction and prevents out-of-the-box Code Layer indexing.

## Decision

1. Implement a **native Rust `tree-sitter` adapter** (`TreeSitterAdapter`) behind the existing `CodeGraphImporter` / `CodeDelta` seam supporting **Rust, TypeScript/TSX, JavaScript, and Python** initially.
2. Keep `GraphifyJsonAdapter` as an optional import path for teams that already generate `graphify-out/graph.json`.
3. Assign `:Subsystem` clusters using **deterministic folder/module grouping** by default, with optional pure-Rust **label-propagation** clustering over `:CALLS` / `:IMPORTS` edges.
4. Run indexing on explicit `knox scan --code` / `knox import` and from git `post-commit` hooks guarded by `HookDebounceGuard`, respecting `.gitignore` and skipping build directories.
5. Tighten Bridge Edge provenance: exact normalized path+symbol matches are `EXTRACTED`; heuristic `INFERRED` matches require symbol length `>= 5` characters and word-boundary matching.

## Consequences

- **Positive:** Zero external Python/Graphify requirement for core Code Layer indexing; single portable Rust binary; fewer false-positive `INFERRED` Bridge Edges; existing `KnoxStore` and UI components work unchanged.
- **Negative:** Slightly larger Rust binary and compile time due to compiled C grammars (`tree-sitter-rust`, `tree-sitter-typescript`, `tree-sitter-javascript`, `tree-sitter-python`); advanced Graphify doc/PDF LLM passes remain external via JSON import.
