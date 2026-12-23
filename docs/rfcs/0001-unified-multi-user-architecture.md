# RFC-0001: Unified Local-First & Remote Multi-User Architecture for Knox

**Status:** Accepted  
**Date:** 2026-12-22  
**Builds on:** [ADR-0002](../adr/0002-profile-outside-git-and-jsonl-export.md), [ADR-0003](../adr/0003-separate-knox-gateway-crate.md)  
**Target components:** `src/core/profile.rs`, `src/kernel/`, `crates/knox-gateway/`, `src-tauri/`, `ui/`

---

## 1. Executive Summary

Knox currently handles identity in two disconnected ways:
1. **Local authorship (`AuthorIdentity::from_env()` in `src/core/profile.rs`)** — read-only env vars (`KNOX_PRINCIPAL`, `KNOX_AUTHOR_EMAIL`, `GIT_AUTHOR_EMAIL`, or `git config user.email`). No persisted people roster, no switcher in the desktop app, and `ProfileId` is keyed only by repository rather than person.
2. **Remote gateway auth (`crates/knox-gateway/src/auth.rs`)** — static bearer tokens (`token:subject:org[:write]`) or HS256 JWTs parsed from env vars. Tokens cannot be created/revoked without restarting the gateway, static tokens always receive empty `teams: []` (so `KNOX_ALLOWED_TEAMS` does not apply to them), and there is no OIDC/JWKS integration yet.

For a **remote team collaborating on a GitHub project**, we want one unified architecture where:
- Every teammate works **locally and fast** (zero network dependency for offline coding).
- Everyone shares a **common knowledge graph** of settled decisions, architecture, handoffs, and code structure for the GitHub repo.
- **Agents directly interact through shared context** — Alice's agent can pull Bob's handoffs, decisions, and traces automatically before editing the same module.
- Access control, identity attribution, and token management work cleanly without editing env vars or restarting servers.

---

## 2. Local vs. Multi-User Architecture: Tradeoffs

| Dimension | Local-Only (Single Machine) | Pure Remote Multi-User (Central Gateway) | **Unified (Local-First + Sync Gateway)** |
|---|---|---|---|
| **Offline / latency** | Instant, works offline, zero network RTT | Requires connectivity; network latency on every query/check | **Instant local reads/writes**; background sync when online |
| **Setup complexity** | Zero infra (just `knox` + desktop app) | Must host `knox-gateway`, TLS, auth, backups | **Start local in 10 seconds**; connect a GitHub repo + gateway when ready |
| **Privacy & egress** | Nothing leaves the machine | All queries/decisions traverse the gateway | **Opt-in egress per project** (`KNOX_ALLOW_EGRESS` / `projects.egress = 1`) |
| **Shared knowledge graph** | Only via git-committed `.knox/shared-decisions.jsonl` (ADR-0002) | Single live graph shared by all members | **Shared repo layer + live decision/handoff sync** across teammates |
| **Agent-to-agent context** | Agents can only see *your* local sessions | Agents query the same live graph immediately | **Agents see teammate decisions, traces & handoffs** with clear author attribution |
| **Multi-person on 1 machine** | Awkward (must swap env vars) | Requires separate logins | **Built-in People Switcher** in Desktop UI |
| **Security & RBAC** | OS user boundary only | Full auth, roles, teams, revocable tokens, audit log | **OS boundary locally + RBAC/OIDC/audit on gateway** |
| **Merge conflicts** | Low (JSONL is append-only/diffable) | None (centralized write serialization) | **Low** (immutable decision IDs + append-only delta sync) |
| **Cost / ops** | Free | Small always-on server (Fly.io / Cloud Run / VM / Docker) | **Free for solo**, tiny gateway only for remote teams |

### Key Takeaway
- **Local-only** fails remote teams because context stays trapped on laptops until someone commits and pushes `.knox/shared-decisions.jsonl`.
- **Pure remote** fails developers because coding agents make dozens of `knox_context` / `knox_check` calls per turn and shouldn't stall on network failures or leak private drafts.
- **Unified Local-First + Remote Sync** gives you the speed and privacy of local Knox with the live shared memory and agent collaboration of a multi-user gateway.

---

## 3. Unified Architecture Overview

Both local `knox` (STDIO MCP) and remote `knox-gateway` (Streamable HTTP MCP `2026-07-28`) already share `KnoxKernel` and `src/mcp/handlers/` (ADR-0003). We extend this with a **unified Identity, Membership, and Sync layer**:

```mermaid
flowchart LR
    subgraph DevA["Alice (Remote Laptop)"]
        AUI["Knox Desktop UI<br/>(Person: Alice)"]
        ACLI["Local Knox + STDIO MCP<br/>(Alice's Agent)"]
        ADB[("Local RelateDB Profile<br/>~/.knox/profiles/repo-xxx/")]
        AUI --> ACLI --> ADB
    end

    subgraph DevB["Bob (Remote Laptop)"]
        BUI["Knox Desktop UI<br/>(Person: Bob)"]
        BCLI["Local Knox + STDIO MCP<br/>(Bob's Agent)"]
        BDB[("Local RelateDB Profile<br/>~/.knox/profiles/repo-xxx/")]
        BUI --> BCLI --> BDB
    end

    subgraph GH["GitHub Repository"]
        Code["Source Code + PRs + Issues"]
        JSONL[".knox/shared-decisions.jsonl<br/>(Optional Git Baseline)"]
    end

    subgraph GW["knox-gateway (Team Server)"]
        Auth["Auth & RBAC<br/>(GitHub OIDC / JWKS +<br/>Hashed API Tokens)"]
        Sync["Sync & Handoff Engine<br/>(Org + Repo + Team Scoped)"]
        GStore[("Shared Team Graph<br/>& Audit Log")]
        Auth --> Sync --> GStore
    end

    ACLI <-->|"Sync pull/push +<br/>Agent Handoffs (TLS)"| Auth
    BCLI <-->|"Sync pull/push +<br/>Agent Handoffs (TLS)"| Auth
    DevA <-->|"git pull / push"| GH
    DevB <-->|"git pull / push"| GH
    Auth <-->|"SSO / Repo Membership"| GH
```

### How the Knowledge Graph Is Partitioned (Crucial Design Choice)
Instead of duplicating the entire graph per person, every record belongs to one of **three visibility layers**:

1. **Private (Local Only)** — stays on the developer's machine, never synced:
   - Work-in-progress drafts, scratch context, local editor/UI preferences, unrecorded experiments.
2. **Team / Repo Shared (Synced via `knox-gateway`)** — shared across authorized members of the GitHub repo/org:
   - `:Action:Decision` records (architectural choices, rationales, rejected alternatives).
   - **Handoffs** (`knox_handoff`) — structured "what I changed, why, what's left, warnings" targeted at a teammate, team, or next agent session.
   - **Traces & Context Anchors** — linking code symbols/files (`src/...`) to the decisions and people behind them.
   - **Guardrail Checks** (`knox_check`) — org-wide constraints and architectural invariants.
3. **Code Layer (Derived from GitHub Repo)** — rebuilt deterministically from the cloned repo (tree-sitter / graphify) on every machine so binary Parquet files are never committed to Git (preserving ADR-0002).

---

## 4. Roles, Users & What They Can Do

### Roles & Permissions Matrix

| Capability / Action | `Local` (Offline) | `Viewer` (Read-only) | `Member` (Developer) | `Admin` (Maintainer) |
|---|:---:|:---:|:---:|:---:|
| Query local knowledge graph (`knox_context`, `knox_trace`, `knox_ask`) | ✅ | ✅ (remote too) | ✅ (local + remote) | ✅ (local + remote) |
| Run guardrail checks (`knox_check`) | ✅ | ✅ | ✅ | ✅ |
| Start session (`knox_begin`) & record private drafts | ✅ | Local only | ✅ | ✅ |
| Record shared decisions (`knox_record`) | Local only | ❌ | ✅ | ✅ |
| Publish & claim agent handoffs (`knox_handoff`) | Local only | ❌ | ✅ | ✅ |
| Push/pull `/sync/decisions` | ❌ | Pull only | Pull & Push | Pull & Push |
| View team members & author attribution | Local roster | ✅ | ✅ | ✅ |
| Switch active local person in Desktop UI | ✅ | ✅ | ✅ | ✅ |
| Invite/remove members, assign roles & teams | ❌ | ❌ | ❌ | ✅ |
| Create/revoke scoped API tokens (for agents/CI) | ❌ | Own tokens | Own tokens | All tokens |
| Connect GitHub repo & set allowed teams/egress | ❌ | ❌ | ❌ | ✅ |
| View security & mutation audit log | ❌ | ❌ | Own actions | Full org log |

### What **Humans** Can Do (Concrete Workflows)
- **Connect a GitHub Project:** Link a repo (e.g., `acme/knox`) using GitHub OAuth / OIDC; Knox maps the normalized remote URL (`ProfileId::from_repo`) to the shared team workspace automatically.
- **See Who Decided What:** Every decision, trace, and handoff displays author identity (`@alice`, email, timestamp, team, origin: local vs. synced).
- **Manage People (Desktop UI → Settings → People):**
  - *Local mode:* Add/edit/switch local profiles (one-click import from `git config user.email`).
  - *Team mode:* Admins invite teammates, assign `viewer`/`member`/`admin` roles and `teams` (`platform`, `security`, `frontend`), or revoke access instantly with zero server restart.
- **Issue Agent Tokens:** Generate scoped, expiring bearer tokens (e.g., `read` for a PR-review bot, `read+write` for a dev's local coding agent). Tokens are shown once and stored hashed.
- **Choose Sync Mode Per Project:** `Local Only` (air-gapped), `Git JSONL` (free, commit `.knox/shared-decisions.jsonl`), or `Live Gateway` (real-time team & agent sync).

### What **Agents** Can Do (Direct Agent-to-Agent Context Sharing)
Using the exact existing MCP tools (`knox_begin`, `knox_context`, `knox_check`, `knox_trace`, `knox_record`, `knox_handoff`, `knox_ask`, `knox_update`):

```mermaid
sequenceDiagram
    participant AliceAgent as Alice's Agent<br/>(auth: alice, team: core)
    participant GW as knox-gateway<br/>(org: acme, repo: knox)
    participant BobAgent as Bob's Agent<br/>(auth: bob, team: ui)

    AliceAgent->>GW: knox_record(Decision: "Use Argon2id for token hashing")
    GW-->>AliceAgent: stored (id: dec-42, actor: alice, team: core)

    AliceAgent->>GW: knox_handoff(to: "@bob / team:ui", summary: "Token API ready",<br/>files: ["crates/knox-gateway/src/auth.rs"], next: "Wire token modal")
    GW-->>AliceAgent: handoff queued (id: ho-19)

    Note over BobAgent: Bob starts a task on Token UI
    BobAgent->>GW: knox_begin(task: "Build token modal", files: ["ui/..."])
    GW-->>BobAgent: Active handoff ho-19 from @alice + Decision dec-42
    BobAgent->>GW: knox_context(query: "token hashing contract")
    GW-->>BobAgent: Returns Alice's decision, schema, and linked code symbols
    BobAgent->>GW: knox_check(change: "Store raw token in localStorage")
    GW-->>BobAgent: BLOCKED by Decision dec-42 (tokens must be shown once & hashed)
```

Every teammate's agent automatically inherits:
1. **Live decisions** recorded by other teammates' agents (prevents conflicting architectures across PRs).
2. **Targeted handoffs** (`knox_handoff`) with file paths, invariants, and next steps — no more copy-pasting prompts into Slack.
3. **Attribution & trust** — every context item carries `actor`, `team`, `repo`, and `timestamp`, so agents know whether a rule came from a teammate's settled decision or a draft.
4. **Cross-PR conflict awareness** — `knox_check` flags when an agent's planned change contradicts a decision another developer recorded on the same files/symbols.

---

## 5. How Local & Remote Unify Technically

### 5.1 Unified Identity Contract
Replace the split between `AuthorIdentity` and `Principal` with a single canonical identity type (core crate, reused by gateway + Tauri + UI):

```rust
pub struct ActorIdentity {
    pub id: String,              // stable user ID (e.g., "local:diwa" or "gh:123456")
    pub subject: String,         // handle/username ("diwa", "alice")
    pub display_name: String,    // "Alice Chen"
    pub email: Option<String>,
    pub org: String,             // "local" or GitHub org ("acme")
    pub role: Role,              // Viewer | Member | Admin
    pub teams: Vec<String>,      // ["platform", "core"]
    pub source: IdentitySource,  // LocalProfile | StaticBootstrap | ApiToken | OidcJwt
}
```

- **Local mode:** Active `ActorIdentity` comes from `~/.knox/people.json` (selected in UI or overridden by `KNOX_PRINCIPAL`/`KNOX_AUTHOR_EMAIL`), with fallback to `git config user.email`.
- **Gateway mode:** Active `ActorIdentity` comes from the verified token (DB-backed hashed API token, OIDC/GitHub JWT, or bootstrap `KNOX_STATIC_TOKENS`).
- Both populate the same `actor` / `org` / `team` metadata fields on decisions, handoffs, and ledger entries.

### 5.2 Extending `SyncDecision` for Real Multi-User Collaboration
Current `SyncDecision` in `crates/knox-gateway/src/sync.rs` has `{ id, org, actor, summary, payload }`. Extend it with backward-compatible optional fields:
- `repo: Option<String>` — normalized `ProfileId` / GitHub `owner/repo` slug so one org gateway can serve multiple repos cleanly.
- `kind: SyncRecordKind` — `Decision | Handoff | CheckRule | Tombstone` (supports revoking/superseding decisions without mutating history).
- `team: Option<String>` — enables team-scoped filtering and RBAC.
- `target_actors: Vec<String>` — optional recipients for `knox_handoff` (e.g. `["bob"]` or `["team:ui"]`).
- `supersedes: Option<String>` — links a new decision to an older one it replaces (clean conflict resolution).
- `created_at: String` — RFC 3339 timestamp for deterministic ordering.
- `refs: Vec<String>` — file paths or symbol IDs so agents can query context affecting what they're editing.

### 5.3 Storage Isolation & GitHub Mapping
- **Repository identity:** Already solved by `ProfileId::from_repo(repo_root, remote)` in `src/core/profile.rs` — Alice and Bob on different laptops get the **exact same `ProfileId`** for the same GitHub remote URL.
- **On a shared machine:** Keep the repo graph shared inside `~/.knox/profiles/<repo-id>/`, and store per-person local state (active session, cursor, drafts, UI prefs) under `~/.knox/people/<person-id>/`.
- **Zero binary conflicts in Git:** Parquet/WAL stay outside Git (ADR-0002). `.knox/shared-decisions.jsonl` remains available as a periodic snapshot/export for teams that want git-auditable history alongside live sync.

### 5.4 Security Design (`security-and-hardening`)
1. **Hash stored API tokens** (SHA-256 or Argon2id) with a short display prefix (`knox_live_ab12...`) — never store plaintext tokens in the DB.
2. **Fix static token `teams` gap:** Allow optional `teams` in `KNOX_STATIC_TOKENS` bootstrap format (and always store `teams` on DB-backed tokens) so `KNOX_ALLOWED_TEAMS` works consistently.
3. **Add RS256/ES256 JWKS verification** alongside existing HS256 so orgs can plug in GitHub/Google/Okta/Keycloak SSO without distributing a shared secret.
4. **Enforce org + repo + team isolation** on every `/mcp` tool call and `/sync/decisions` request (deny-by-default).
5. **Opt-in egress:** Local Knox never sends data to a gateway unless the user explicitly connects a project and enables sync (`egress = true`).
6. **Append-only audit log:** Record token creation/revocation, role changes, and remote mutations with `{ actor, action, target, timestamp }`.
7. **Fix `.env.example`:** Align the documented `KNOX_STATIC_TOKENS` field order with `main.rs` (`token:subject:org[:write]`).

---

## 6. Phased Implementation Plan

Each phase is a thin, independently shippable vertical slice with its own tests:

### Phase 0 — Quick Fixes & Hygiene (1 PR)
- Fix `.env.example` comment for `KNOX_STATIC_TOKENS` (`token:subject:org[:write]`).
- Fix `KNOX_STATIC_TOKENS` / `Principal` documentation and add optional team tags for bootstrap tokens.
- Verify existing `knox-gateway` auth & sync tests pass.

### Phase 1 — Local People Registry & Switcher (Offline First)
- Add persisted `~/.knox/people.json` + CRUD commands in `src/core/profile.rs` and `src-tauri/src/commands/`.
- Keep `AuthorIdentity::from_env()` as an explicit override / default fallback.
- Build **Settings → People** UI + quick **Active Person Switcher** in the desktop app (`ui/`).
- Attribute all local `knox_record` / `knox_handoff` / ledger entries to the active person.

### Phase 2 — Persistent Gateway Members, Roles & Revocable Tokens
- Add `Member`, `Role`, and `ApiToken` (hashed, prefix, scopes, teams, expires_at, revoked_at) to `crates/knox-gateway`.
- Add admin REST endpoints: `/admin/members`, `/admin/tokens`, `/admin/audit` (strictly `Admin` role).
- Implement `DatabaseTokenVerifier` inside `CompositeVerifier` alongside bootstrap static tokens and JWTs.
- Immediate revocation (no restart required).

### Phase 3 — Repo-Scoped Sync & Live Agent-to-Agent Handoffs
- Extend `SyncDecision` with `repo`, `kind`, `team`, `target_actors`, `supersedes`, `created_at`, `refs` (backward-compatible defaults).
- Add background sync client in local Knox (push local shared decisions, pull teammate decisions/handoffs using cursor pagination).
- Surface teammate handoffs automatically in `knox_begin` and conflicting decisions in `knox_check`.
- Add **Sync Status** indicator + **Team Feed** view in Desktop UI showing who/which agent did what.

### Phase 4 — GitHub SSO / OIDC (Production Remote Teams)
- Add RS256/ES256 JWKS verifier to `crates/knox-gateway/src/auth.rs`.
- Connect GitHub OAuth / OIDC login in Desktop UI (using RFC 9728 metadata already exposed by `GatewayConfig`).
- Optionally map GitHub repo collaborators & GitHub Teams → Knox `Role` and `teams` automatically.

---

## 7. Verification & Definition of Done

Before shipping any phase:
- **Unit & integration tests:** Auth deny-by-default, cross-org/cross-repo isolation, token revocation takes effect on the next request, `knox_begin` returns a teammate's handoff, offline mode works with zero network.
- **Security review (`security-and-hardening`):** No plaintext tokens at rest, no secrets logged, CORS/origin checks preserved, egress gate respected.
- **UI check (`frontend-ui-engineering` / `accessibility-engineering`):** Keyboard-accessible People Switcher and Admin panels, clear empty/offline/error states.
- **Docs (`documentation-and-adrs`):** Add an ADR if any boundary in ADR-0002/0003 changes.

---

## 8. Locked Decisions & Deployment Strategy

All three design decisions are now locked in:

| Decision | Choice | Summary |
|---|---|---|
| **Hosting** | **Self-hosted + Easy-Free Hybrid** | Ship `knox-gateway` as one portable binary + Docker image. Support zero-cost Git sharing, free private tunneling (Tailscale / Cloudflare Tunnel), and standard self-hosted VMs with Caddy auto-HTTPS. |
| **Default Sync Policy** | **Hybrid by record type** | Drafts and scratch sessions stay **local only**. Decisions (`knox_record`) and Handoffs (`knox_handoff`) **auto-sync** when connected to a gateway, with a clear badge and one-click **"Local only"** toggle. |
| **Auth Implementation Order** | **Tokens first → GitHub SSO second** | Build DB-backed members, roles, teams, and hashed revocable API tokens in Phase 2 (required for coding agents & CI bots anyway), then layer GitHub OAuth / OIDC JWKS verification on top in Phase 4. |

### Easy-Free Hybrid Hosting Tiers (Zero Rewrite Path)

Because `knox-gateway` is a single small Rust binary with local persistent files, teams can pick the cheapest/simplest option today and upgrade later without changing code:

| Tier | Cost | Setup | How Remote Teammates Connect | Tradeoff |
|---|---|---|---|---|
| **1. Git-only (Zero Server)** | Free | Built in (`.knox/shared-decisions.jsonl`, ADR-0002) | `git pull` / `git push` | No live agent-to-agent handoffs; updates arrive on push/pull |
| **2. Self-hosted + Tailscale** *(Easy-Free Live)* | Free (small teams) | Run `knox-gateway` locally or on a spare machine + Tailscale Serve | Private `https://<machine>.<tailnet>.ts.net` (zero open ports, auto-TLS) | Host machine must stay awake; only teammates on your tailnet can connect |
| **3. Self-hosted + Cloudflare Tunnel** *(Easy-Free Public HTTPS)* | Free | Run `knox-gateway` + `cloudflared` container | `https://knox.yourdomain.com` (zero port forwarding, optional CF Access) | Host machine must stay awake; requires a domain on Cloudflare (or temporary trycloudflare URL for testing) |
| **4. Always-On Self-Hosted VPS** | Free tier *(e.g. Oracle Always Free)* or ~$5–$10/mo | `docker compose up` (`knox-gateway` + Caddy auto-HTTPS) | `https://knox.yourdomain.com` | Always online 24/7; you manage OS updates & disk backups |

> **Recommended default for your remote team right now:** Run `knox-gateway` in Docker with **Tailscale** (private, zero domain needed) or **Cloudflare Tunnel** (if you want a public HTTPS URL without opening router ports). Use **Git-only JSONL** as the automatic offline/free fallback.

---

## 9. Next Step: Start Implementation

Ready to execute **Phase 0 (Quick Fixes & Hygiene)** followed by **Phase 1 (Local People Registry & Switcher)**:
1. Fix the `.env.example` comment for `KNOX_STATIC_TOKENS` (`token:subject:org[:write]`).
2. Add optional `teams` support to bootstrap static tokens so `KNOX_ALLOWED_TEAMS` works consistently.
3. Add `Dockerfile` + `docker-compose.yml` templates for self-hosted `knox-gateway` (with Caddy / Tailscale / `cloudflared` examples).
4. Begin Phase 1: persisted `~/.knox/people.json`, Tauri commands, and Desktop **Settings → People** + **Active Person Switcher**.
