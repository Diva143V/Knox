# Capability Map: Knox vNext Audit Remediation

Status: active (derived from [docs/VNEXT_FEATURE_CHECKLIST_AUDIT.md](../docs/VNEXT_FEATURE_CHECKLIST_AUDIT.md))

| Module id | Responsibility | Depends on |
| --- | --- | --- |
| `profile-overlay-env` | Wire `KNOX_ORG_OVERLAY_DIR` into `ProfilePaths::resolve()` so read-only org Guardrail overlays can be mounted via environment configuration. | — |
| `record-contract` | Align `knox_record` (`RecordResult`) with `{ committed_ids, skipped_noise }` while preserving backward-compatible fields (`ids`, `deduped`, `warnings`) during migration. | — |
| `docs-and-baseline` | Commit standalone competitor audit artifact under `projects/001-knox-vnext/external/` and generate `audits/token_benchmark_baseline.json` from the grounded A/B harness. | — |
| `local-kernel-cutover` | Route local CLI, MCP STDIO, and Tauri desktop Decision Layer operations through `KnoxKernel` + `BrokeredRelateStore` behind a feature/runtime cutover, retiring SQLite to read-only migration source. | `profile-overlay-env`, `record-contract` |
| `oidc-jwks-auth` | Implement asymmetric JWKS/OIDC verification in `knox-gateway` (RS256/ES256 key caching) plus remote `/admin` wiring in the desktop People tab. | `local-kernel-cutover` |
| `oss-release-signing` | Add Tauri updater public key, Cosign/Authenticode release hooks, and enable `release-plz` publishing once external signing secrets are provisioned. | — |

Build order: `profile-overlay-env`, `record-contract`, `docs-and-baseline` → `local-kernel-cutover` → `oidc-jwks-auth` (with `oss-release-signing` independent and gated on external signing credentials).
