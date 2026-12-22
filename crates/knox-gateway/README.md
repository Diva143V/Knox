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
| `KNOX_STATIC_TOKENS` | _(unset)_ | Optional comma-separated static bearer tokens formatted as `token:subject:org[:write]`. |
| `KNOX_PUBLIC_URL` | _(unset)_ | Public HTTPS base URL advertised in RFC 9728 metadata (`resource`) and `401` `WWW-Authenticate` challenges. |
| `KNOX_AUTH_SERVER` | _(unset)_ | OAuth 2.1 authorization server issuer URL advertised in RFC 9728 `authorization_servers`. |
| `KNOX_ALLOW_EGRESS` | `false` | Set to `1` or `true` to enable outbound `/sync/decisions` and egress in `knox-gateway`. |
| `KNOX_ALLOW_CLOUD_EGRESS` | `false` | Core `knox` opt-in for cloud model egress (read by the `knox` config and model router). |
| `KNOX_GATEWAY_PROFILE` | `gateway` | Knox profile name used for local storage and ledger paths. |
| `KNOX_SYNC_DIR` | `.knox-sync` | Directory used by the JSONL delta-sync store. |

> **Security notes:**
> - Keep `KNOX_GATEWAY_BIND` on loopback (`127.0.0.1:8787`) so unencrypted HTTP is never exposed directly to the network.
> - Startup logs print configuration metadata to `stderr` without printing `KNOX_JWT_SECRET` or `KNOX_STATIC_TOKENS`.
> - If neither `KNOX_JWT_SECRET` nor `KNOX_STATIC_TOKENS` is set, all authenticated endpoints return `401 Unauthorized`.

## Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/.well-known/oauth-protected-resource` | None | RFC 9728 protected-resource metadata (`resource`, `authorization_servers`, `scopes_supported`, `bearer_methods_supported`). |
| `POST` | `/mcp` | `knox:read` | MCP Streamable HTTP (`2026-07-28`) JSON-RPC endpoint (supports `application/json` and `text/event-stream`). |
| `GET` | `/sync/decisions?cursor=<n>` | `knox:read` | Pull tenant-scoped delta-sync decisions (requires egress enabled). |
| `POST` | `/sync/decisions` | `knox:write` | Push tenant-scoped delta-sync decisions with content-hash deduplication (requires egress enabled). |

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
