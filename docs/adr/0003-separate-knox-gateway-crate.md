# 0003. Package Remote Streamable HTTP & Auth Gateway in a Separate Crate

**Status:** Accepted
**Date:** 2026-12-21

## Context

Knox vNext needs both Local STDIO MCP (default for single-user offline coding) and Remote Streamable HTTP MCP (2026-07-28 spec) with OAuth 2.1 / GitHub SSO, TLS, and multi-user RBAC. RelateDB's `relate serve` has no TLS, no RBAC, and no multi-tenancy, so remote features require a dedicated gateway layer.

Bundling an HTTP server, OAuth 2.1 provider/verifier, and multi-tenant sync engine directly inside the local `knox` binary would bloat binary size, expand the attack surface for offline users, and blur the local-first privacy boundary.

## Decision

1. Package the Remote Streamable HTTP MCP transport and **Knox Sync & Auth Gateway** in a separate workspace crate (`crates/knox-gateway`), not inside the local `knox` binary crate.
2. Both the local `knox` binary (`StdioTransport`) and `knox-gateway` (`StreamableHttpTransport`) share the exact same `KnoxKernel` module and `src/mcp/handlers/` workflow layer.
3. All remote traffic remains strictly opt-in behind the per-project `projects.egress = 1` gate.

## Consequences

- **Positive:** `knox.exe` stays small, fast, and free of HTTP/OAuth server dependencies; remote multi-user concerns scale and patch independently; identical MCP behavior across local and remote transports.
- **Negative:** Requires keeping `KnoxKernel` and `src/mcp/handlers/` cleanly decoupled from local-only STDIO and Tauri assumptions.
