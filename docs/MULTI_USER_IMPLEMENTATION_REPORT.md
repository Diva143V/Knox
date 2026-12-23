# Knox Unified Multi-User Implementation Report

**Date:** 2026-12-23  
**Architecture Spec:** [RFC-0001: Unified Local-First & Remote Multi-User Architecture](rfcs/0001-unified-multi-user-architecture.md)  
**Status:** Post-audit remediations complete for **C1–C6** and **S1–S5**. JWKS verification, People `/admin` UI, and gateway `knox_check` against synced teammate decisions are now in the tree. Remaining items are tracked below.

---

## 1. Summary of Completed Work (Including Adversarial Audit Fixes)

### Phase 0 — Hygiene & Self-Hosted Easy-Free Templates
- Fixed `KNOX_STATIC_TOKENS` format comment and aligned `KNOX_GATEWAY_PROFILE` / `KNOX_ADMIN_DIR` in `crates/knox-gateway/.env.example` (**C6**).
- Added portable self-hosting templates:
  - `crates/knox-gateway/Dockerfile` (multi-stage build using `rust:bookworm` for edition 2024 toolchain compatibility)
  - `crates/knox-gateway/docker-compose.yml` (`tailscale`, `cloudflared`, and `caddy` profiles)
  - `crates/knox-gateway/tailscale-serve.json` (mounted read-only in compose, **C4**)
  - `crates/knox-gateway/Caddyfile`

### Phase 1 — Local People Registry, Tauri IPC & Desktop UI
- Extended `src/core/profile.rs` with `Role` (with strict `Role::parse_strict`), `IdentitySource`, `ActorIdentity`, `LocalPerson`, `PeopleRegistry`, and `AuthorIdentity::from_active_or_env()`.
- Added Tauri commands in `src-tauri/src/commands/people.rs` (`list_people`, `add_person`, `set_active_person`, `remove_person`, `import_local_person_from_git`) and registered them in `src-tauri/src/lib.rs`.
- Wired `AuthorIdentity::from_active_or_env()` into `src-tauri/src/commands/thoughts.rs` when `actor` is omitted or blank (**C1**).
- Added **People & Team** settings tab in `ui/src/components/modals/settings/PeopleTab.tsx` with explicit error banner in Tauri mode (removed silent `localStorage` fallback on load errors, **S5**).

### Phase 2 — Persistent Gateway Members, Hashed Revocable Tokens & Audit Log
- Enforced `GatewayConfig.allowed_teams` **uniformly across all verifiers** (static, `AdminStore`, and JWT) inside `KnoxGateway::handle` (**C2**).
- Hardened `crates/knox-gateway/src/admin.rs`:
  - Fails loudly on corrupt `admin_state.json` instead of silently wiping state (**S1**).
  - Atomic writes via `admin_state.json.tmp` → `fs::rename` (**S2**).
  - Propagates `append_audit_file` errors instead of dropping them (**S3**).
  - Added `set_member_active` + `POST /admin/members/active` and enforced `member.active` during token verification (**C5**).
  - Strict role validation (`Role::parse_strict`) returning `400 invalid_role` on unknown values (**S4**).
  - Deduplicated `sha256_hex` (`lib.rs` now delegates to `admin::sha256_hex`).
- Gateway startup enables RS256 JWKS verification from `KNOX_OIDC_JWKS_JSON` or live `KNOX_OIDC_JWKS_URL` when an issuer is configured.

### Phase 3 — Repo-Scoped Sync & MCP Handoff Wiring
- Extended `SyncDecision` in `crates/knox-gateway/src/sync.rs` with backward-compatible optional fields (`repo`, `kind`, `team`, `target_actors`, `supersedes`, `created_at`, `refs`).
- Wired MCP tools in `crates/knox-gateway/src/lib.rs` when `egress_enabled` is true (**C3**):
  - `knox_record` pushes `SyncRecordKind::Decision` records to `sync_store`.
  - `knox_handoff` pushes `SyncRecordKind::Handoff` records with `target_actors` & `refs` to `sync_store`.
  - `knox_begin` attaches matching `remote_handoffs` from `sync_store` targeted at `principal.subject`, `team:<t>`, or broadcast.

---

## 2. Verification Results

| Check | Result |
|---|---|
| `cargo test --lib core::profile::tests` *(pre-`Role::parse_strict` addition)* | **6 passed, 0 failed** |
| `cargo test -p knox-gateway` (unit tests) | **15 passed, 0 failed** |
| `cargo test -p knox-gateway --test live_http` | **3 passed, 0 failed** |
| `cargo test -p knox-gateway --test multi_user_integration` | **5 passed, 0 failed** (scope RBAC, member upsert, hashed token issue/auth/revoke, audit log, repo-filtered handoffs, `allowed_teams` across non-JWT tokens, strict role rejection, member deactivation, corrupt JSON failure & reopen persistence) |
| `npm run build` in `D:\Knox\ui` (`tsc && vite build`) | **Passed (0 errors)** |

---

## 3. Honestly Open Backlog & Product Decisions
- **Verified on 2026-12-23:** gateway crate tests, loopback `401` + authenticated `tools/list`, People tab Remote Gateway `/admin` panel, and `knox_check_includes_synced_teammate_decisions_from_same_org`.
- **Still unimplemented / externally gated:**
  - GitHub browser SSO / OAuth login in the desktop app.
  - Per-org gateway kernels (gateway `main` still attaches one profile).
  - Pagination / bounding for `GET /admin/audit` and removing duplicate in-memory audit storage vs `audit.jsonl`.
  - `repo`-relative cursor semantics on `GET /sync/decisions?repo=...` (**S6**).
- **Open product decisions:**
  1. Who may `supersede` another teammate's decision (author only, same team, or admin)?
  2. Should offline `knox_handoff` calls queue in a local outbox?
  3. Should `member` role be allowed to issue/revoke their *own* agent tokens (currently `admin` only)?
  4. Should creating a token require an active `Member` record?
