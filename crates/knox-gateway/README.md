# `knox-gateway` Deployment Guide

`knox-gateway` exposes Knox over MCP Streamable HTTP (`2026-07-28`) and provides delta-sync endpoints (`/sync/decisions`) with HS256 JWT / static bearer auth, optional team/group RBAC, and RFC 9728 OAuth 2.1 Protected Resource discovery.

By default, `knox-gateway` binds plain HTTP on loopback (`127.0.0.1:8787`) and is designed to run behind a TLS-terminating reverse proxy (Caddy, nginx, or an ingress controller).

## Quick Start

```bash
export KNOX_GATEWAY_BIND="127.0.0.1:8787"
export KNOX_PUBLIC_URL="https://knox.example.com"
export KNOX_AUTH_SERVER="https://auth.example.com"
export KNOX_JWT_SECRET="$(openssl rand -hex 32)"
export KNOX_JWT_ISSUER="https://auth.example.com"
export KNOX_JWT_AUDIENCE="knox-gateway"
export KNOX_ALLOWED_TEAMS="platform,security"
export KNOX_ALLOWED_ORIGINS="https://ide.example.com"

cargo run --release -p knox-gateway
```

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `KNOX_GATEWAY_BIND` | `127.0.0.1:8787` | Local TCP address to bind plain HTTP behind a TLS reverse proxy. |
| `KNOX_JWT_SECRET` | _(unset)_ | Shared secret for HS256 JWT verification. Required to enable JWT auth. |
| `KNOX_JWT_ISSUER` | `knox` | Expected JWT `iss` (issuer) claim. |
| `KNOX_JWT_AUDIENCE` | `knox-gateway` | Expected JWT `aud` (audience) claim. |
| `KNOX_JWT_DEFAULT_ORG` | `default` | Fallback `org` value when a verified JWT omits the `org` claim. |
| `KNOX_ALLOWED_TEAMS` | _(empty = any)_ | Comma-separated team/group allow-list checked against JWT `teams` (or fallback `groups`) claims. |
| `KNOX_ALLOWED_ORIGINS` | _(empty)_ | Comma-separated browser `Origin` allow-list (`*` allows all). Absent `Origin` headers (CLI/MCP clients) are allowed. |
| `KNOX_STATIC_TOKENS` | _(unset)_ | Optional comma-separated static bearer tokens formatted as `token:subject:org[:read\|write\|admin[:team1+team2]]`. |
| `KNOX_PUBLIC_URL` | _(unset)_ | Public HTTPS base URL advertised in RFC 9728 metadata (`resource`) and `401` `WWW-Authenticate` challenges. |
| `KNOX_AUTH_SERVER` | _(unset)_ | OAuth 2.1 authorization server issuer URL advertised in RFC 9728 `authorization_servers`. |
| `KNOX_GATEWAY_TRANSCRIPT_ROOT` | _(unset)_ | Server-side directory root allowed for gateway `knox_update` transcript ingestion. When unset, gateway `knox_update` fails closed. Requires an explicit `transcript_path`, rejects canonical paths outside this root, and forces `discover=false`. |
| `KNOX_ALLOW_EGRESS` | `false` | Set to `1` or `true` to enable outbound `/sync/decisions` and egress in `knox-gateway`. |
| `KNOX_ALLOW_CLOUD_EGRESS` | `false` | Core `knox` opt-in for cloud model egress (read by the `knox` config and model router). |
| `KNOX_GATEWAY_PROFILE` | `gateway` | Knox profile name used for local storage and ledger paths. |
| `KNOX_PROFILES_DIR` | `~/.knox/profiles` | Base directory for RelateDB profile stores. |
| `KNOX_ORG_PROFILES` | _(unset)_ | Comma-separated `org:profile_id` mappings for per-org isolated stores. |
| `KNOX_BROKER_CLIENT` | `false` | Set to `1` or `true` to connect to an external `knox broker` (`OpenMode::Follow`). |
| `KNOX_SYNC_DIR` | `.knox-sync` | Directory used by the JSONL delta-sync store. |
| `KNOX_ADMIN_DIR` | `.knox-admin` | Directory used by the persisted `AdminStore` (members, tokens, audit log). |
| `KNOX_OIDC_ISSUER` | _(unset)_ | OIDC issuer URL for automatic JWKS discovery. |
| `KNOX_OIDC_JWKS_URL` | _(unset)_ | Explicit JWKS endpoint URL (RS256 verification). |
| `KNOX_OIDC_AUDIENCE` | _(unset)_ | Expected audience claim for OIDC/JWKS tokens. |
| `KNOX_OIDC_DEFAULT_ORG` | `default` | Fallback `org` when an OIDC/JWKS token omits the `org` claim. |
| `KNOX_OIDC_JWKS_JSON` | _(unset)_ | Inline static JWKS JSON document (useful for tests/air-gapped deploys). |
| `KNOX_OIDC_JWKS_TTL_SECS` | _(default)_ | Cache TTL in seconds for fetched JWKS keys. |

> **Security notes:**
> - Keep `KNOX_GATEWAY_BIND` on loopback (`127.0.0.1:8787`) so unencrypted HTTP is never exposed directly to the network.
> - Startup logs print configuration metadata to `stderr` without printing `KNOX_JWT_SECRET` or `KNOX_STATIC_TOKENS`.
> - If no static tokens, OIDC/JWKS verifier, `KNOX_JWT_SECRET`, or persisted `AdminStore` tokens are configured, authenticated endpoints return `401 Unauthorized`.
> - Gateway `knox_update` only reads regular files under `KNOX_GATEWAY_TRANSCRIPT_ROOT` (after canonicalization), requires an explicit `transcript_path`, forces `discover=false`, and attributes imported actions/sessions to the authenticated principal. Imported transcript history is local to the org kernel and is not pushed to delta sync; use `knox_record` for decisions that should sync to teammates.

## Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/healthz` (`/health`) | None | Public liveness probe returning `{"status":"ok"}`. |
| `GET` | `/.well-known/oauth-protected-resource` | None | RFC 9728 protected-resource metadata (`resource`, `authorization_servers`, `scopes_supported`, `bearer_methods_supported`). |
| `POST` | `/mcp` | `knox:read` | MCP Streamable HTTP (`2026-07-28`) JSON-RPC endpoint (`application/json` and `text/event-stream`). `GET`/`DELETE /mcp` return `405 Method Not Allowed`. |
| `GET` | `/sync/decisions?cursor=<n>&repo=<r>` | `knox:read` | Pull tenant-scoped delta-sync decisions (filters tombstones/superseded entries; requires egress enabled). |
| `POST` | `/sync/decisions` | `knox:write` | Push tenant-scoped delta-sync decisions with content-hash deduplication (`400` on invalid JSON; requires egress enabled). |
| `GET`/`POST` | `/admin/members`, `/admin/members/active` | `knox:admin` | List, create, or activate/deactivate org members. |
| `GET`/`POST` | `/admin/tokens`, `/admin/tokens/revoke` | `knox:admin` | List, issue (`201 Created`), or revoke persisted bearer tokens. |
| `GET` | `/admin/audit` | `knox:admin` | Retrieve persisted admin audit log entries. |

Unauthenticated or unauthorized requests return `401 Unauthorized` with:

```http
WWW-Authenticate: Bearer resource_metadata="https://knox.example.com/.well-known/oauth-protected-resource"
```

When `KNOX_PUBLIC_URL` is unset, `resource_metadata` defaults to `"/.well-known/oauth-protected-resource"`.

## TLS Reverse-Proxy Configuration

### Caddy

Caddy automatically provisions and renews TLS certificates and streams SSE responses without buffering:

```caddyfile
knox.example.com {
    reverse_proxy 127.0.0.1:8787 {
        flush_interval -1
    }
}
```

### nginx

Disable proxy buffering for `text/event-stream` responses and forward standard host/proto headers:

```nginx
server {
    listen 443 ssl http2;
    server_name knox.example.com;

    ssl_certificate     /etc/letsencrypt/live/knox.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/knox.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # Required for MCP Streamable HTTP SSE responses
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 300s;
    }
}
```

## MCP `2026-07-28` Client Connection Example

`knox_begin`, `knox_record`, and `knox_handoff` require write scope. Session calls use the authenticated principal and organization. Use the Session ID from `knox_begin` to record work and hand off. Successful tool calls return MCP content blocks, and tool execution failures set `isError`.

Remote `knox_check` accepts explicit files or symbols. Use local Knox for staged or working-tree review.

### Client Config (JSON)

```json
{
  "mcpServers": {
    "knox": {
      "type": "streamable-http",
      "url": "https://knox.example.com/mcp",
      "protocolVersion": "2026-07-28",
      "headers": {
        "Authorization": "Bearer <HS256_JWT>"
      }
    }
  }
}
```

### Smoke Test (`curl`)

```bash
# 1. RFC 9728 OAuth 2.1 Protected Resource discovery (unauthenticated)
curl -sS https://knox.example.com/.well-known/oauth-protected-resource | jq .

# 2. Verify 401 challenge advertises resource_metadata
curl -i -sS -X POST https://knox.example.com/mcp -d '{}'

# 3. Call MCP tools/list over Streamable HTTP (SSE)
curl -N -sS -X POST https://knox.example.com/mcp \
  -H "Authorization: Bearer $KNOX_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```
