# Knox vNext Competitor Audit

**Status:** Baseline artifact  
**Source basis:** [Knox vNext — Research, Validation & Architecture Plan](../Knox%20vNext%20%E2%80%94%20Research,%20Validation%20%26%20Architecture%20Plan.md) and [ARC-001-OAPR-v1.0.md](../ARC-001-OAPR-v1.0.md) (`[MEM-COMP]`, https://infranodus.com/docs/llm-memory-tools-comparison, retrieved 2026-12-21).

## Comparison Matrix

| Platform | Storage & Memory Model | Integration / MCP Posture | Key Takeaway for Knox vNext |
| --- | --- | --- | --- |
| **Mem0** | Vector + BM25 + entity graph (Apache 2.0 core; graph gated on cloud tier) | SDK/REST-first; local self-host Docker or Cloud | Decoupling memory from LLM vendor drives adoption, but Mem0 lacks a local-first code graph and decision-to-code bridge edges. |
| **Zep / Graphiti** | Bi-temporal KG (facts invalidated, not deleted) on Neo4j / FalkorDB | Graphiti reference MCP + Zep Cloud Context MCP seats | Bi-temporal invalidation (`SUPERSEDES` + `closedAt`) is the strongest correctness pattern to preserve on RelateDB. |
| **Cognee** | KG + vector + relational (SQLite / LanceDB / Neo4j, Apache 2.0) | MCP server + Claude Code / Cursor / Codex plugins | Multi-store abstraction is flexible but adds Docker/Python operational overhead; Knox should keep a pure-Rust zero-Docker local default. |
| **Supermemory** | Fact graph (`Updates` / `Extends` / `Derives`) + embeddings (MIT) | Remote Streamable HTTP MCP (`mcp.supermemory.ai/mcp`) + local Docker | Proves hybrid Local STDIO + Remote Streamable HTTP MCP ergonomics for solo-to-team adoption. |
| **Knox vNext (target)** | Embedded RelateDB Parquet directory store + single-writer broker + Code Layer tree-sitter/Graphify bridge edges | Local STDIO MCP default + optional `knox-gateway` Streamable HTTP MCP (shared 8-tool `KnoxKernel`) | Differentiates via offline-first local-first engineering memory, explicit code-to-decision bridge edges (`EXTRACTED`/`INFERRED`), and zero-Docker install. |

## Gaps vs. Competitive Baseline

Tracked in [spec/capability-map.md](../../../spec/capability-map.md) and [docs/VNEXT_FEATURE_CHECKLIST_AUDIT.md](../../../docs/VNEXT_FEATURE_CHECKLIST_AUDIT.md):

- Local CLI / MCP STDIO / Tauri cutover from SQLite to `KnoxKernel` + `BrokeredRelateStore`
- Live OIDC/JWKS verification in `knox-gateway` for team RBAC (matching hosted competitors' SSO ergonomics)
- Cross-IDE CI smoke matrix (Claude Code, Cursor, Gemini CLI, Antigravity)
- Published signed OSS release artifacts (`oss-release-signing`)
