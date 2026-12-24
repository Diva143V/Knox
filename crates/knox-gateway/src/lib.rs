pub mod admin;
pub mod auth;
mod http;
pub mod sync;

use std::collections::{HashMap, HashSet};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread::{self, JoinHandle};
use std::time::Duration;

pub use admin::{
    AdminStore, ApiTokenSummary, AuditEntry, CreateTokenParams, CreatedToken, Member,
    UpsertMemberParams, scopes_for_role,
};
pub use auth::{
    AuthVerifier, CompositeVerifier, DEFAULT_JWKS_MIN_REFRESH_INTERVAL, DEFAULT_JWKS_TTL,
    JwksCache, JwksFetcher, JwksVerifier, JwtClaimsVerifier, OidcConfig, Principal, Scope,
    TokenVerifier, discover_jwks_url, fetch_jwks_http, parse_jwks_uri_from_discovery, sign_hs256,
};
use knox::core::profile::Role;
use knox::core::types::KnoxAction;
use knox::kernel::KnoxKernel;
use knox::storage::store::{ContextScope, GuardrailCheck, TraceAnchor, TraceOpts, WriteBatch};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
pub use sync::{
    InMemorySyncAdapter, JsonlSyncAdapter, SyncDecision, SyncPullResponse, SyncPushReceipt,
    SyncRecordKind, SyncStore,
};

/// MCP Streamable HTTP protocol specification version advertised by the gateway.
pub const MCP_SPEC_VERSION: &str = "2026-07-28";
/// Canonical list of Knox MCP tools exposed by the gateway.
pub const TOOL_NAMES: &[&str] = &[
    "knox_begin",
    "knox_context",
    "knox_check",
    "knox_trace",
    "knox_record",
    "knox_handoff",
    "knox_ask",
    "knox_update",
];

/// Runtime configuration controlling CORS origins, OAuth discovery, and outbound sync egress.
#[derive(Clone, Debug)]
pub struct GatewayConfig {
    /// Explicit browser `Origin` allow-list; `"*"` permits any origin.
    pub allowed_origins: HashSet<String>,
    /// Whether outbound `/sync/decisions` endpoints are enabled.
    pub egress_enabled: bool,
    /// Optional public base URL advertised in RFC 9728 metadata and `WWW-Authenticate` challenges.
    pub public_url: Option<String>,
    /// Optional OAuth 2.1 authorization server URL advertised in RFC 9728 metadata.
    pub authorization_server: Option<String>,
    /// Optional team/group allow-list enforced uniformly across ALL token verifiers.
    pub allowed_teams: Vec<String>,
    /// Server-side directory root for `knox_update` transcript ingestion.
    ///
    /// When unset, gateway `knox_update` calls fail closed.
    pub transcript_root: Option<PathBuf>,
}

impl GatewayConfig {
    /// Creates a new configuration with an empty origin allow-list.
    pub fn new(egress_enabled: bool) -> Self {
        Self {
            allowed_origins: HashSet::new(),
            egress_enabled,
            public_url: None,
            authorization_server: None,
            allowed_teams: Vec::new(),
            transcript_root: None,
        }
    }

    /// Restricts gateway `knox_update` transcript ingestion to files under `root`.
    pub fn with_transcript_root(mut self, root: impl Into<PathBuf>) -> Self {
        let path = root.into();
        self.transcript_root = if path.as_os_str().is_empty() {
            None
        } else {
            Some(path)
        };
        self
    }

    /// Restricts all authenticated callers (static, DB-backed, and JWT) to at least one listed team.
    pub fn with_allowed_teams(
        mut self,
        teams: impl IntoIterator<Item = impl Into<String>>,
    ) -> Self {
        self.allowed_teams = teams
            .into_iter()
            .map(Into::into)
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect();
        self
    }

    /// Adds an allowed browser `Origin` value (or `"*"` to allow all origins).
    pub fn allow_origin(mut self, origin: impl Into<String>) -> Self {
        self.allowed_origins.insert(origin.into());
        self
    }

    /// Sets the public base URL used to construct RFC 9728 resource metadata URLs.
    ///
    /// Empty or whitespace-only values are normalized to `None`.
    pub fn with_public_url(mut self, url: impl Into<String>) -> Self {
        let trimmed = url.into().trim().trim_end_matches('/').to_string();
        self.public_url = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
        self
    }

    /// Sets the OAuth 2.1 authorization server URL advertised in RFC 9728 metadata.
    ///
    /// Empty or whitespace-only values are normalized to `None`.
    pub fn with_authorization_server(mut self, url: impl Into<String>) -> Self {
        let trimmed = url.into().trim().trim_end_matches('/').to_string();
        self.authorization_server = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        };
        self
    }

    /// Returns the RFC 9728 protected-resource metadata URL advertised in `401` challenges.
    pub fn resource_metadata_url(&self) -> String {
        match self.public_url.as_deref() {
            Some(base) => {
                let normalized = base.trim_end_matches('/');
                if normalized.is_empty() {
                    "/.well-known/oauth-protected-resource".to_string()
                } else {
                    format!("{normalized}/.well-known/oauth-protected-resource")
                }
            }
            None => "/.well-known/oauth-protected-resource".to_string(),
        }
    }

    /// Returns whether the request `Origin` header is permitted.
    ///
    /// Absent `Origin` headers are allowed for non-browser CLI/MCP clients.
    /// Present `Origin` headers are allowed only if `allowed_origins` explicitly
    /// contains that origin or `"*"`.
    pub fn is_origin_allowed(&self, origin: Option<&str>) -> bool {
        match origin {
            None => true,
            Some(o) => self.allowed_origins.contains("*") || self.allowed_origins.contains(o),
        }
    }
}

/// Parsed HTTP request passed into [`KnoxGateway::handle`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HttpRequest {
    /// HTTP method verb (for example, `"POST"` or `"GET"`).
    pub method: String,
    /// Request target path including optional query string.
    pub path: String,
    /// Raw `Authorization` header value, if provided.
    pub authorization: Option<String>,
    /// Raw `Origin` header value, if provided.
    pub origin: Option<String>,
    /// Whether the client requested `text/event-stream` via `Accept`.
    pub accept_sse: bool,
    /// Request body decoded as UTF-8.
    pub body: String,
}

/// Serialized HTTP response returned by [`KnoxGateway::handle`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HttpResponse {
    /// HTTP status code.
    pub status: u16,
    /// Response `Content-Type` header value.
    pub content_type: String,
    /// Optional `WWW-Authenticate` header value (for example, RFC 9728 `401` challenge).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub www_authenticate: Option<String>,
    /// Response body text.
    pub body: String,
}

/// Remote Streamable HTTP MCP and delta-sync gateway backed by Knox.
pub struct KnoxGateway {
    config: GatewayConfig,
    auth: Arc<dyn TokenVerifier>,
    kernel: Option<Arc<KnoxKernel>>,
    kernel_org: Option<String>,
    org_kernels: HashMap<String, Arc<KnoxKernel>>,
    sync_store: Arc<dyn SyncStore>,
    admin_store: Arc<AdminStore>,
}

impl KnoxGateway {
    /// Creates a gateway using a static [`AuthVerifier`].
    pub fn new(config: GatewayConfig, auth: AuthVerifier) -> Self {
        Self {
            config,
            auth: Arc::new(auth),
            kernel: None,
            kernel_org: None,
            org_kernels: HashMap::new(),
            sync_store: Arc::new(InMemorySyncAdapter::new()),
            admin_store: Arc::new(AdminStore::in_memory()),
        }
    }

    /// Creates a gateway using any [`TokenVerifier`] implementation.
    pub fn with_verifier(config: GatewayConfig, auth: Arc<dyn TokenVerifier>) -> Self {
        Self {
            config,
            auth,
            kernel: None,
            kernel_org: None,
            org_kernels: HashMap::new(),
            sync_store: Arc::new(InMemorySyncAdapter::new()),
            admin_store: Arc::new(AdminStore::in_memory()),
        }
    }

    /// Attaches a per-organization [`KnoxKernel`] ensuring strict multi-tenant isolation.
    pub fn with_org_kernel(mut self, org: impl Into<String>, kernel: Arc<KnoxKernel>) -> Self {
        self.org_kernels.insert(org.into(), kernel);
        self
    }

    /// Restricts the fallback single-kernel instance to one owning organization.
    pub fn with_kernel_org(mut self, org: impl Into<String>) -> Self {
        self.kernel_org = Some(org.into());
        self
    }

    fn kernel_for_org(&self, org: &str) -> Result<Option<&Arc<KnoxKernel>>, &'static str> {
        if let Some(k) = self.org_kernels.get(org) {
            return Ok(Some(k));
        }
        if let Some(k) = &self.kernel {
            if let Some(owner) = self.kernel_org.as_deref()
                && owner != org
            {
                return Err("cross_org_denied");
            }
            return Ok(Some(k));
        }
        Ok(None)
    }

    /// Attaches a persistent [`AdminStore`] for member/token/audit endpoints.
    pub fn with_admin_store(mut self, admin_store: Arc<AdminStore>) -> Self {
        self.admin_store = admin_store;
        self
    }

    /// Attaches a [`KnoxKernel`] to serve live MCP tool calls.
    pub fn with_kernel(mut self, kernel: Arc<KnoxKernel>) -> Self {
        self.kernel = Some(kernel);
        self
    }

    /// Attaches a custom [`SyncStore`] implementation for `/sync/decisions`.
    pub fn with_sync_store(mut self, sync_store: Arc<dyn SyncStore>) -> Self {
        self.sync_store = sync_store;
        self
    }

    /// Returns the number of canonical Knox MCP tools exposed by this gateway.
    pub fn tool_count(&self) -> usize {
        TOOL_NAMES.len()
    }

    /// Routes and handles a single [`HttpRequest`].
    pub fn handle(&self, req: &HttpRequest) -> HttpResponse {
        if !self.config.is_origin_allowed(req.origin.as_deref()) {
            return HttpResponse {
                status: 403,
                content_type: "application/json".to_string(),
                www_authenticate: None,
                body: json!({ "error": "origin_rejected" }).to_string(),
            };
        }

        let (route, query) = req
            .path
            .split_once('?')
            .map(|(p, q)| (p, Some(q)))
            .unwrap_or((req.path.as_str(), None));

        if req.method == "OPTIONS" {
            return HttpResponse {
                status: 204,
                content_type: "text/plain".to_string(),
                www_authenticate: None,
                body: String::new(),
            };
        }

        if req.method == "GET" && (route == "/healthz" || route == "/health") {
            return HttpResponse {
                status: 200,
                content_type: "application/json".to_string(),
                www_authenticate: None,
                body: json!({ "status": "ok" }).to_string(),
            };
        }

        if req.method == "GET" && route == "/.well-known/oauth-protected-resource" {
            return self.oauth_protected_resource_metadata();
        }

        let Some(principal) = self.auth.verify(req.authorization.as_deref()) else {
            let resource_meta_url = self.config.resource_metadata_url();
            return HttpResponse {
                status: 401,
                content_type: "application/json".to_string(),
                www_authenticate: Some(format!(
                    r#"Bearer resource_metadata="{resource_meta_url}""#
                )),
                body: json!({ "error": "unauthorized" }).to_string(),
            };
        };

        // Enforce member deactivation uniformly across static, DB-backed, and JWT verifiers.
        if !self
            .admin_store
            .is_member_active(&principal.org, &principal.subject)
        {
            return HttpResponse {
                status: 401,
                content_type: "application/json".to_string(),
                www_authenticate: None,
                body: json!({ "error": "member_deactivated" }).to_string(),
            };
        }

        if !self.config.allowed_teams.is_empty()
            && !principal
                .teams
                .iter()
                .any(|t| self.config.allowed_teams.contains(t))
        {
            return HttpResponse {
                status: 403,
                content_type: "application/json".to_string(),
                www_authenticate: None,
                body: json!({ "error": "team_not_allowed" }).to_string(),
            };
        }

        match (req.method.as_str(), route) {
            ("POST", "/mcp") => {
                if !principal.scopes.contains(&Scope::Read) {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "insufficient_scope" }).to_string(),
                    };
                }
                let Some(payload) = self.dispatch_mcp_body(&req.body, &principal) else {
                    return HttpResponse {
                        status: 202,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: String::new(),
                    };
                };
                if req.accept_sse {
                    HttpResponse {
                        status: 200,
                        content_type: "text/event-stream".to_string(),
                        www_authenticate: None,
                        body: format!("event: message\ndata: {payload}\n\n"),
                    }
                } else {
                    HttpResponse {
                        status: 200,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: payload,
                    }
                }
            }
            ("GET", "/mcp") | ("DELETE", "/mcp") => HttpResponse {
                status: 405,
                content_type: "application/json".to_string(),
                www_authenticate: None,
                body: json!({ "error": "method_not_allowed", "allow": ["POST"] }).to_string(),
            },
            ("POST", "/sync/decisions") => {
                if !self.config.egress_enabled {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({
                            "error": "egress_disabled",
                            "message": "Outbound delta sync blocked because projects.egress = 0"
                        })
                        .to_string(),
                    };
                }
                if !principal.scopes.contains(&Scope::Write) {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "write_scope_required" }).to_string(),
                    };
                }
                let items = match parse_sync_items(&req.body, &principal) {
                    Ok(items) => items,
                    Err(msg) => {
                        return HttpResponse {
                            status: 400,
                            content_type: "application/json".to_string(),
                            www_authenticate: None,
                            body: json!({ "error": "invalid_payload", "message": msg }).to_string(),
                        };
                    }
                };
                match self.sync_store.push_decisions(&principal.org, items) {
                    Ok(receipt) => HttpResponse {
                        status: 200,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: serde_json::to_string(&receipt).unwrap_or_else(|_| "{}".to_string()),
                    },
                    Err(e) => HttpResponse {
                        status: 500,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": e.to_string() }).to_string(),
                    },
                }
            }
            ("GET", "/sync/decisions") => {
                if !self.config.egress_enabled {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({
                            "error": "egress_disabled",
                            "message": "Outbound delta sync blocked because projects.egress = 0"
                        })
                        .to_string(),
                    };
                }
                if !principal.scopes.contains(&Scope::Read) {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "insufficient_scope" }).to_string(),
                    };
                }
                let cursor = parse_cursor_param(query);
                let repo_filter = parse_query_param(query, "repo");
                match self.sync_store.pull_decisions_filtered(
                    &principal.org,
                    cursor,
                    repo_filter.as_deref(),
                ) {
                    Ok(mut resp) => {
                        // Apply the same targeted handoff visibility filter as knox_begin.
                        resp.items.retain(|item| {
                            item.kind != SyncRecordKind::Handoff
                                || item.target_actors.is_empty()
                                || item.actor == principal.subject
                                || item.target_actors.contains(&principal.subject)
                                || principal
                                    .teams
                                    .iter()
                                    .any(|t| item.target_actors.contains(&format!("team:{t}")))
                        });
                        HttpResponse {
                            status: 200,
                            content_type: "application/json".to_string(),
                            www_authenticate: None,
                            body: serde_json::to_string(&resp).unwrap_or_else(|_| "{}".to_string()),
                        }
                    }
                    Err(e) => HttpResponse {
                        status: 500,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": e.to_string() }).to_string(),
                    },
                }
            }
            ("GET", "/admin/members") => {
                if !principal.scopes.contains(&Scope::Admin) {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "admin_scope_required" }).to_string(),
                    };
                }
                let members = self.admin_store.list_members(&principal.org);
                HttpResponse {
                    status: 200,
                    content_type: "application/json".to_string(),
                    www_authenticate: None,
                    body: serde_json::to_string(&json!({ "members": members }))
                        .unwrap_or_else(|_| "{}".to_string()),
                }
            }
            ("POST", "/admin/members") => {
                if !principal.scopes.contains(&Scope::Admin) {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "admin_scope_required" }).to_string(),
                    };
                }
                let Ok(val) = serde_json::from_str::<Value>(&req.body) else {
                    return HttpResponse {
                        status: 400,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "invalid_json" }).to_string(),
                    };
                };
                let Some(subject) = val
                    .get("subject")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                else {
                    return HttpResponse {
                        status: 400,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "subject_required" }).to_string(),
                    };
                };
                let display_name = val
                    .get("display_name")
                    .and_then(Value::as_str)
                    .unwrap_or(subject);
                let email = val
                    .get("email")
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
                let role = match val.get("role").and_then(Value::as_str) {
                    Some(raw) => match Role::parse_strict(raw) {
                        Some(r) => r,
                        None => {
                            return HttpResponse {
                                status: 400,
                                content_type: "application/json".to_string(),
                                www_authenticate: None,
                                body: json!({ "error": "invalid_role" }).to_string(),
                            };
                        }
                    },
                    None => Role::Member,
                };
                let teams = parse_string_vec(val.get("teams"));
                match self.admin_store.upsert_member(UpsertMemberParams {
                    actor: &principal.subject,
                    subject,
                    display_name,
                    email,
                    org: &principal.org,
                    role,
                    teams,
                }) {
                    Ok(member) => HttpResponse {
                        status: 200,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: serde_json::to_string(&member).unwrap_or_else(|_| "{}".to_string()),
                    },
                    Err(e) => HttpResponse {
                        status: 500,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": e.to_string() }).to_string(),
                    },
                }
            }
            ("POST", "/admin/members/active") => {
                if !principal.scopes.contains(&Scope::Admin) {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "admin_scope_required" }).to_string(),
                    };
                }
                let Ok(val) = serde_json::from_str::<Value>(&req.body) else {
                    return HttpResponse {
                        status: 400,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "invalid_json" }).to_string(),
                    };
                };
                let Some(subject) = val
                    .get("subject")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                else {
                    return HttpResponse {
                        status: 400,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "subject_required" }).to_string(),
                    };
                };
                let Some(active) = val.get("active").and_then(Value::as_bool) else {
                    return HttpResponse {
                        status: 400,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "active_bool_required" }).to_string(),
                    };
                };
                match self.admin_store.set_member_active(
                    &principal.subject,
                    &principal.org,
                    subject,
                    active,
                ) {
                    Ok(updated) => HttpResponse {
                        status: if updated { 200 } else { 404 },
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "updated": updated, "subject": subject, "active": active })
                            .to_string(),
                    },
                    Err(e) => HttpResponse {
                        status: 500,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": e.to_string() }).to_string(),
                    },
                }
            }
            ("GET", "/admin/tokens") => {
                if !principal.scopes.contains(&Scope::Admin) {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "admin_scope_required" }).to_string(),
                    };
                }
                let tokens = self.admin_store.list_tokens(&principal.org);
                HttpResponse {
                    status: 200,
                    content_type: "application/json".to_string(),
                    www_authenticate: None,
                    body: serde_json::to_string(&json!({ "tokens": tokens }))
                        .unwrap_or_else(|_| "{}".to_string()),
                }
            }
            ("POST", "/admin/tokens") => {
                if !principal.scopes.contains(&Scope::Admin) {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "admin_scope_required" }).to_string(),
                    };
                }
                let Ok(val) = serde_json::from_str::<Value>(&req.body) else {
                    return HttpResponse {
                        status: 400,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "invalid_json" }).to_string(),
                    };
                };
                let Some(subject) = val
                    .get("subject")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                else {
                    return HttpResponse {
                        status: 400,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "subject_required" }).to_string(),
                    };
                };
                let label = val.get("label").and_then(Value::as_str).unwrap_or("");
                let role = match val.get("role").and_then(Value::as_str) {
                    Some(raw) => match Role::parse_strict(raw) {
                        Some(r) => r,
                        None => {
                            return HttpResponse {
                                status: 400,
                                content_type: "application/json".to_string(),
                                www_authenticate: None,
                                body: json!({ "error": "invalid_role" }).to_string(),
                            };
                        }
                    },
                    None => Role::Member,
                };
                let teams = parse_string_vec(val.get("teams"));
                let ttl_seconds = val.get("ttl_seconds").and_then(Value::as_u64);
                match self.admin_store.create_token(CreateTokenParams {
                    actor: &principal.subject,
                    label,
                    subject,
                    org: &principal.org,
                    role,
                    teams,
                    ttl_seconds,
                }) {
                    Ok(created) => HttpResponse {
                        status: 201,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: serde_json::to_string(&created).unwrap_or_else(|_| "{}".to_string()),
                    },
                    Err(e) => HttpResponse {
                        status: 500,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": e.to_string() }).to_string(),
                    },
                }
            }
            ("POST", "/admin/tokens/revoke") => {
                if !principal.scopes.contains(&Scope::Admin) {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "admin_scope_required" }).to_string(),
                    };
                }
                let Ok(val) = serde_json::from_str::<Value>(&req.body) else {
                    return HttpResponse {
                        status: 400,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "invalid_json" }).to_string(),
                    };
                };
                let Some(token_id) = val
                    .get("id")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                else {
                    return HttpResponse {
                        status: 400,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "token_id_required" }).to_string(),
                    };
                };
                match self
                    .admin_store
                    .revoke_token(&principal.subject, &principal.org, token_id)
                {
                    Ok(revoked) => HttpResponse {
                        status: if revoked { 200 } else { 404 },
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "revoked": revoked, "id": token_id }).to_string(),
                    },
                    Err(e) => HttpResponse {
                        status: 500,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": e.to_string() }).to_string(),
                    },
                }
            }
            ("GET", "/admin/audit") => {
                if !principal.scopes.contains(&Scope::Admin) {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": "admin_scope_required" }).to_string(),
                    };
                }
                let entries = self.admin_store.list_audit(&principal.org);
                HttpResponse {
                    status: 200,
                    content_type: "application/json".to_string(),
                    www_authenticate: None,
                    body: serde_json::to_string(&json!({ "audit": entries }))
                        .unwrap_or_else(|_| "{}".to_string()),
                }
            }
            _ => HttpResponse {
                status: 404,
                content_type: "application/json".to_string(),
                www_authenticate: None,
                body: json!({ "error": "not_found" }).to_string(),
            },
        }
    }

    fn oauth_protected_resource_metadata(&self) -> HttpResponse {
        let resource = self
            .config
            .public_url
            .as_deref()
            .map(|u| u.trim_end_matches('/').to_string())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| "/".to_string());
        let authorization_servers: Vec<&str> = self
            .config
            .authorization_server
            .as_deref()
            .filter(|u| !u.is_empty())
            .map(|u| vec![u])
            .unwrap_or_default();
        HttpResponse {
            status: 200,
            content_type: "application/json".to_string(),
            www_authenticate: None,
            body: json!({
                "resource": resource,
                "authorization_servers": authorization_servers,
                "scopes_supported": ["knox:read", "knox:write", "knox:admin"],
                "bearer_methods_supported": ["header"],
            })
            .to_string(),
        }
    }

    fn dispatch_mcp_body(&self, body: &str, principal: &Principal) -> Option<String> {
        let parsed: Value = match serde_json::from_str(body) {
            Ok(v) => v,
            Err(_) => {
                return Some(
                    json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": { "code": -32700, "message": "Parse error" }
                    })
                    .to_string(),
                );
            }
        };
        let has_id = parsed.get("id").is_some();
        let id = parsed.get("id").cloned().unwrap_or(Value::Null);
        let method = parsed.get("method").and_then(Value::as_str).unwrap_or("");
        let params = parsed.get("params").cloned().unwrap_or_else(|| json!({}));

        // JSON-RPC notifications carry no `id` and expect 202 Accepted with an empty body.
        if !has_id && method.starts_with("notifications/") {
            return None;
        }

        match method {
            "initialize" => Some(
                json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "protocolVersion": MCP_SPEC_VERSION,
                        "capabilities": {
                            "tools": { "listChanged": false }
                        },
                        "serverInfo": {
                            "name": "knox",
                            "version": env!("CARGO_PKG_VERSION")
                        }
                    }
                })
                .to_string(),
            ),
            "ping" => Some(
                json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {}
                })
                .to_string(),
            ),
            "tools/list" => {
                let tools: Vec<Value> = knox::mcp::tools::all_tools()
                    .into_iter()
                    .map(|mut t| {
                        if t.name == "knox_check" {
                            t.description = "Checks explicit file paths and symbols against authorized project Guardrails.".into();
                            t.input_schema["properties"].as_object_mut().expect("tool properties").remove("mode");
                            let schema = t.input_schema.as_object_mut().expect("tool schema");
                            schema.remove("anyOf");
                            schema.insert("required".into(), json!(["files"]));
                        }
                        json!({
                            "name": t.name,
                            "description": t.description,
                            "inputSchema": t.input_schema,
                        })
                    })
                    .collect();
                Some(
                    json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "tools": tools }
                    })
                    .to_string(),
                )
            }
            "tools/call" => {
                let kernel = match self.kernel_for_org(&principal.org) {
                    Ok(k) => k,
                    Err(err) => {
                        return Some(
                            json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "error": { "code": -32003, "message": err }
                            })
                            .to_string(),
                        );
                    }
                };
                let Some(kernel) = kernel else {
                    return Some(
                        json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32000, "message": "kernel_not_attached" }
                        })
                        .to_string(),
                    );
                };
                let name = params.get("name").and_then(Value::as_str).unwrap_or("");
                let args = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let res = self.call_kernel_tool(kernel, name, &args, principal);
                Some(match res {
                    Ok(val) => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": knox::mcp::protocol::tool_result(val)
                    })
                    .to_string(),
                    Err(msg) => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": knox::mcp::protocol::tool_error(msg)
                    })
                    .to_string(),
                })
            }
            _ => Some(
                json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": format!("Method not found: {method}") }
                })
                .to_string(),
            ),
        }
    }

    fn call_kernel_tool(
        &self,
        kernel: &KnoxKernel,
        name: &str,
        args: &Value,
        principal: &Principal,
    ) -> Result<Value, String> {
        match name {
            "knox_ask" => {
                let q = args.get("question").and_then(Value::as_str).unwrap_or("");
                let require_remote = args
                    .get("require_remote")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                kernel
                    .ask(q, require_remote)
                    .and_then(|a| serde_json::to_value(a).map_err(Into::into))
                    .map_err(|e| e.to_string())
            }
            "knox_begin" => {
                if !principal.scopes.contains(&Scope::Write) {
                    return Err("write_scope_required".to_string());
                }
                let mut val = kernel
                    .begin_session(args, &principal.subject, "default")
                    .map_err(|e| e.to_string())?;
                let project = val.pointer("/scope/project").and_then(Value::as_str);
                if self.config.egress_enabled
                    && let Ok(pulled) =
                        self.sync_store
                            .pull_decisions_filtered(&principal.org, 0, project)
                {
                    let handoffs: Vec<_> = pulled
                        .items
                        .iter()
                        .filter(|item| {
                            item.kind == SyncRecordKind::Handoff
                                && (item.target_actors.is_empty()
                                    || item.target_actors.contains(&principal.subject)
                                    || principal
                                        .teams
                                        .iter()
                                        .any(|t| item.target_actors.contains(&format!("team:{t}"))))
                        })
                        .collect();
                    val["remote_handoffs"] = json!(handoffs);
                }
                Ok(val)
            }
            "knox_context" => {
                let project = opt_str(args, "project");
                let query = opt_str(args, "query");
                let cursor = opt_str(args, "cursor");
                let files = str_vec(args, "files");
                let symbols = str_vec(args, "symbols");
                let budget = args
                    .get("budget")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize)
                    .unwrap_or(1200);
                let scope = ContextScope {
                    project,
                    files,
                    symbols,
                    query,
                    cursor,
                };
                kernel
                    .context(scope, budget)
                    .and_then(|c| serde_json::to_value(c).map_err(Into::into))
                    .map_err(|e| e.to_string())
            }
            "knox_check" => {
                if args
                    .get("mode")
                    .and_then(Value::as_str)
                    .is_some_and(|mode| mode != "files")
                {
                    return Err("Git change review is available through local Knox".into());
                }
                let project = opt_str(args, "project");
                let files = str_vec(args, "files");
                let symbols = str_vec(args, "symbols");
                let intent = opt_str(args, "intent");
                let strict = args.get("strict").and_then(Value::as_bool).unwrap_or(false);
                let mut val = kernel
                    .check(GuardrailCheck {
                        project: project.clone(),
                        files: files.clone(),
                        symbols: symbols.clone(),
                        intent: intent.clone(),
                        strict,
                    })
                    .and_then(|r| serde_json::to_value(r).map_err(Into::into))
                    .map_err(|e| e.to_string())?;
                if self.config.egress_enabled
                    && let Ok(pulled) = self.sync_store.pull_decisions_filtered(
                        &principal.org,
                        0,
                        project.as_deref(),
                    )
                {
                    let terms: Vec<String> = files
                        .iter()
                        .chain(symbols.iter())
                        .chain(intent.iter())
                        .map(|s| s.trim().to_ascii_lowercase())
                        .filter(|s| !s.is_empty())
                        .collect();
                    let teammate_decisions: Vec<&SyncDecision> = pulled
                        .items
                        .iter()
                        .filter(|item| {
                            item.kind == SyncRecordKind::Decision && item.actor != principal.subject
                        })
                        .filter(|item| {
                            if terms.is_empty() {
                                return true;
                            }
                            let hay = format!(
                                "{} {} {}",
                                item.summary,
                                item.refs.join(" "),
                                item.payload
                            )
                            .to_ascii_lowercase();
                            terms.iter().any(|t| hay.contains(t))
                        })
                        .collect();
                    if let Some(obj) = val.as_object_mut() {
                        obj.insert(
                            "remote_teammate_decisions".to_string(),
                            serde_json::to_value(teammate_decisions).unwrap_or_else(|_| json!([])),
                        );
                    }
                }
                Ok(val)
            }
            "knox_update" => {
                if !principal.scopes.contains(&Scope::Write) {
                    return Err("write_scope_required".to_string());
                }
                let transcript_path = opt_str(args, "transcript_path");
                let path = resolve_gateway_transcript_path(
                    self.config.transcript_root.as_deref(),
                    transcript_path.as_deref(),
                )?;
                let project = opt_str(args, "project");
                kernel
                    .update(
                        Some(&path),
                        project.as_deref(),
                        false,
                        Some(&principal.subject),
                    )
                    .and_then(|report| serde_json::to_value(report).map_err(Into::into))
                    .map_err(|e| e.to_string())
            }
            "knox_record" => {
                if !principal.scopes.contains(&Scope::Write) {
                    return Err("write_scope_required".to_string());
                }
                let batch_session =
                    opt_str(args, "session_id").map(knox::core::ids::SessionId::from);
                let batch_project = opt_str(args, "project").map(knox::core::ids::ProjectId::from);
                let raw_entries: Vec<Value> = args
                    .get("entries")
                    .or_else(|| args.get("actions"))
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_else(|| vec![args.clone()]);
                let actions: Vec<KnoxAction> = raw_entries
                    .iter()
                    .map(|entry| {
                        parse_action_entry(
                            entry,
                            &principal.subject,
                            &batch_session,
                            &batch_project,
                        )
                    })
                    .collect();
                let batch = WriteBatch {
                    project_id: batch_project,
                    session_id: batch_session,
                    actor: principal.subject.clone(),
                    actions,
                };
                let sync_decisions: Vec<SyncDecision> = if self.config.egress_enabled {
                    let project_str = opt_str(args, "project");
                    raw_entries
                        .iter()
                        .filter_map(|entry| {
                            let summary = entry.get("summary").and_then(Value::as_str)?.to_string();
                            let entry_id = entry
                                .get("id")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty());
                            let ts = entry.get("timestamp").and_then(Value::as_str).unwrap_or("");
                            let dkey = entry
                                .get("decision_key")
                                .and_then(Value::as_str)
                                .unwrap_or("");
                            let id = entry_id.map(ToString::to_string).unwrap_or_else(|| {
                                admin::sha256_hex(
                                    format!(
                                        "{}|{}|{}|{}|{}",
                                        principal.org, principal.subject, summary, ts, dkey
                                    )
                                    .as_bytes(),
                                )
                            });
                            Some(SyncDecision {
                                id,
                                org: principal.org.clone(),
                                actor: principal.subject.clone(),
                                summary,
                                payload: entry.clone(),
                                repo: project_str.clone(),
                                kind: SyncRecordKind::Decision,
                                team: principal.teams.first().cloned(),
                                target_actors: parse_string_vec(entry.get("target_actors")),
                                supersedes: opt_str(entry, "supersedes"),
                                created_at: opt_str(entry, "timestamp"),
                                refs: parse_string_vec(entry.get("refs")),
                            })
                        })
                        .collect()
                } else {
                    Vec::new()
                };
                let out = kernel
                    .record_scoped(batch)
                    .and_then(|r| serde_json::to_value(r).map_err(Into::into))
                    .map_err(|e| e.to_string())?;
                if !sync_decisions.is_empty()
                    && let Err(e) = self
                        .sync_store
                        .push_decisions(&principal.org, sync_decisions)
                {
                    eprintln!(
                        "knox-gateway error: failed to sync knox_record for org={}: {e}",
                        principal.org
                    );
                }
                Ok(out)
            }
            "knox_trace" => {
                let from = opt_str(args, "from");
                let to = opt_str(args, "to");
                let file_path = opt_str(args, "file_path");
                let symbol = opt_str(args, "symbol");
                let anchor = match (from, to, file_path, symbol) {
                    (Some(f), Some(t), _, _) => TraceAnchor::Path {
                        from: knox::core::ids::ActionId::from(f),
                        to: knox::core::ids::ActionId::from(t),
                    },
                    (_, _, Some(fp), Some(sym)) => TraceAnchor::CodeSymbol {
                        file_path: fp,
                        symbol: sym,
                    },
                    (Some(f), None, _, _) => {
                        TraceAnchor::Action(knox::core::ids::ActionId::from(f))
                    }
                    (_, _, Some(fp), _) => TraceAnchor::FilePath(fp),
                    _ => TraceAnchor::FilePath(String::new()),
                };
                let mut opts = TraceOpts {
                    project: opt_str(args, "project"),
                    ..TraceOpts::default()
                };
                if let Some(d) = args.get("depth").and_then(Value::as_u64) {
                    opts.depth = d as usize;
                }
                if let Some(m) = args.get("max_nodes").and_then(Value::as_u64) {
                    opts.max_nodes = m as usize;
                }
                if let Some(b) = args.get("budget").and_then(Value::as_u64) {
                    opts.budget = b as usize;
                }
                if let Some(dir) = opt_str(args, "direction") {
                    opts.direction = dir;
                }
                kernel
                    .trace(anchor, opts)
                    .and_then(|t| serde_json::to_value(t).map_err(Into::into))
                    .map_err(|e| e.to_string())
            }
            "knox_handoff" => {
                if !principal.scopes.contains(&Scope::Write) {
                    return Err("write_scope_required".into());
                }
                let (session, digest) = kernel
                    .handoff_scoped(args, &principal.subject)
                    .map_err(|e| e.to_string())?;
                let sid = &session.id.0;
                let out = serde_json::to_value(digest).map_err(|e| e.to_string())?;
                if self.config.egress_enabled && session.is_open {
                    let summary = opt_str(args, "summary").unwrap_or_else(|| {
                        format!("Handoff from {} (session {sid})", principal.subject)
                    });
                    let id = admin::sha256_hex(
                        format!(
                            "handoff|{}|{}|{sid}|{summary}",
                            principal.org, principal.subject
                        )
                        .as_bytes(),
                    );
                    if let Err(e) = self.sync_store.push_decisions(
                        &principal.org,
                        vec![SyncDecision {
                            id,
                            org: principal.org.clone(),
                            actor: principal.subject.clone(),
                            summary,
                            payload: out.clone(),
                            repo: session.project_id.map(|project| project.0),
                            kind: SyncRecordKind::Handoff,
                            team: principal.teams.first().cloned(),
                            target_actors: parse_string_vec(args.get("target_actors")),
                            supersedes: None,
                            created_at: None,
                            refs: parse_string_vec(args.get("files")),
                        }],
                    ) {
                        eprintln!(
                            "knox-gateway error: failed to sync knox_handoff for org={}: {e}",
                            principal.org
                        );
                    }
                }
                Ok(out)
            }
            other => Err(format!("unknown_tool: {other}")),
        }
    }
}

/// Handle to a running background HTTP gateway listener.
pub struct RunningGateway {
    addr: SocketAddr,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl RunningGateway {
    /// Returns the bound local socket address.
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    /// Signals the listener to stop and waits for its background thread to exit.
    pub fn stop(mut self) {
        self.shutdown();
    }

    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            if let Err(err) = TcpStream::connect(self.addr) {
                eprintln!(
                    "knox-gateway shutdown wakeup failed for {}: {err}",
                    self.addr
                );
            }
            if h.join().is_err() {
                eprintln!("knox-gateway listener thread panicked during shutdown");
            }
        }
    }
}

impl Drop for RunningGateway {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn parse_cursor_param(query: Option<&str>) -> usize {
    parse_query_param(query, "cursor")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(0)
}

fn parse_query_param(query: Option<&str>, key: &str) -> Option<String> {
    let q = query?;
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=')
            && k == key
        {
            return Some(percent_decode(v));
        }
    }
    None
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3])
            && let Ok(val) = u8::from_str_radix(hex, 16)
        {
            out.push(val);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_string_vec(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn sha256_hex(input: &[u8]) -> String {
    admin::sha256_hex(input)
}

fn parse_sync_items(body: &str, principal: &Principal) -> Result<Vec<SyncDecision>, String> {
    let val = serde_json::from_str::<Value>(body)
        .map_err(|e| format!("Invalid JSON sync payload: {e}"))?;
    let arr = val
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_else(|| {
            if val.is_array() {
                val.as_array().cloned().unwrap_or_default()
            } else if val.is_object() && val.get("summary").is_some() {
                vec![val]
            } else {
                Vec::new()
            }
        });
    Ok(arr
        .into_iter()
        .filter_map(|item| {
            let summary = item.get("summary").and_then(Value::as_str)?.to_string();
            let id = item
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| {
                    let author = item
                        .get("author")
                        .or_else(|| item.get("actor"))
                        .and_then(Value::as_str)
                        .unwrap_or(&principal.subject);
                    let timestamp = match item.get("timestamp") {
                        Some(Value::String(s)) => s.clone(),
                        Some(Value::Null) | None => String::new(),
                        Some(other) => other.to_string(),
                    };
                    let decision_key = item
                        .get("decision_key")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let canonical = format!(
                        "{}|{}|{}|{}|{}",
                        principal.org, author, summary, timestamp, decision_key
                    );
                    sha256_hex(canonical.as_bytes())
                });
            let repo = item
                .get("repo")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            let kind = item
                .get("kind")
                .and_then(|v| serde_json::from_value::<SyncRecordKind>(v.clone()).ok())
                .unwrap_or_default();
            let team = item
                .get("team")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or_else(|| principal.teams.first().cloned());
            let target_actors = parse_string_vec(item.get("target_actors"));
            let supersedes = item
                .get("supersedes")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            let created_at = item
                .get("created_at")
                .or_else(|| item.get("timestamp"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            let refs = parse_string_vec(item.get("refs"));
            Some(SyncDecision {
                id,
                org: principal.org.clone(),
                actor: principal.subject.clone(),
                summary,
                payload: item,
                repo,
                kind,
                team,
                target_actors,
                supersedes,
                created_at,
                refs,
            })
        })
        .collect())
}

/// Binds a TCP listener on `addr` and serves `gateway` on a background thread.
pub fn spawn_http_gateway(
    gateway: Arc<KnoxGateway>,
    addr: &str,
) -> std::io::Result<RunningGateway> {
    const MAX_CONCURRENT_CONNECTIONS: usize = 128;
    struct ConnGuard(Arc<AtomicUsize>);
    impl Drop for ConnGuard {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::AcqRel);
        }
    }

    let listener = TcpListener::bind(addr)?;
    let local_addr = listener.local_addr()?;
    listener.set_nonblocking(false)?;
    let stop = Arc::new(AtomicBool::new(false));
    let stop_bg = stop.clone();
    let active_conns = Arc::new(AtomicUsize::new(0));

    let handle = thread::spawn(move || {
        while !stop_bg.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    if stop_bg.load(Ordering::SeqCst) {
                        break;
                    }
                    let prev = active_conns.fetch_add(1, Ordering::AcqRel);
                    if prev >= MAX_CONCURRENT_CONNECTIONS {
                        active_conns.fetch_sub(1, Ordering::AcqRel);
                        let busy = HttpResponse {
                            status: 503,
                            content_type: "application/json".to_string(),
                            www_authenticate: None,
                            body: json!({ "error": "server_busy" }).to_string(),
                        };
                        let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
                        let _ = http::write_http_response(&mut stream, &busy);
                        continue;
                    }
                    let gw = gateway.clone();
                    let guard = ConnGuard(active_conns.clone());
                    thread::spawn(move || {
                        let _guard = guard;
                        if let Err(err) = stream.set_read_timeout(Some(Duration::from_secs(5))) {
                            eprintln!("knox-gateway failed to set read timeout: {err}");
                        }
                        if let Err(err) = stream.set_write_timeout(Some(Duration::from_secs(5))) {
                            eprintln!("knox-gateway failed to set write timeout: {err}");
                        }
                        if let Some(req) = http::read_http_request(&mut stream) {
                            let resp = gw.handle(&req);
                            if let Err(err) = http::write_http_response(&mut stream, &resp) {
                                eprintln!("knox-gateway failed to write HTTP response: {err}");
                            }
                        }
                    });
                }
                Err(_) => break,
            }
        }
    });

    Ok(RunningGateway {
        addr: local_addr,
        stop,
        handle: Some(handle),
    })
}

fn opt_str(val: &Value, key: &str) -> Option<String> {
    val.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

fn str_vec(val: &Value, key: &str) -> Vec<String> {
    val.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn resolve_gateway_transcript_path(
    root: Option<&Path>,
    transcript_path: Option<&str>,
) -> Result<PathBuf, String> {
    let Some(root) = root else {
        return Err("transcript_root_not_configured".to_string());
    };
    let Some(raw_path) = transcript_path else {
        return Err("transcript_path_required".to_string());
    };
    let canonical_root = root
        .canonicalize()
        .map_err(|_| "transcript_root_unavailable".to_string())?;
    if !canonical_root.is_dir() {
        return Err("transcript_root_unavailable".to_string());
    }
    let canonical_path = Path::new(raw_path)
        .canonicalize()
        .map_err(|_| "transcript_path_not_allowed".to_string())?;
    if !canonical_path.is_file() || !canonical_path.starts_with(&canonical_root) {
        return Err("transcript_path_not_allowed".to_string());
    }
    Ok(canonical_path)
}

fn parse_action_entry(
    entry: &Value,
    default_actor: &str,
    default_session: &Option<knox::core::ids::SessionId>,
    default_project: &Option<knox::core::ids::ProjectId>,
) -> KnoxAction {
    let mut action = KnoxAction {
        // Always bind actor to the authenticated principal to prevent attribution spoofing.
        actor: default_actor.to_string(),
        action_type: opt_str(entry, "action_type").unwrap_or_else(|| "decision".to_string()),
        summary: opt_str(entry, "summary").unwrap_or_default(),
        rationale: opt_str(entry, "rationale"),
        context_summary: opt_str(entry, "context_summary"),
        files: str_vec(entry, "files"),
        symbols: str_vec(entry, "symbols"),
        tags: str_vec(entry, "tags"),
        rejected_alternatives: str_vec(entry, "rejected_alternatives"),
        session_id: opt_str(entry, "session_id")
            .map(knox::core::ids::SessionId::from)
            .or_else(|| default_session.clone()),
        project_id: opt_str(entry, "project")
            .map(knox::core::ids::ProjectId::from)
            .or_else(|| default_project.clone()),
        parent_action_id: opt_str(entry, "parent_action_id").map(knox::core::ids::ActionId::from),
        supersedes: opt_str(entry, "supersedes").map(knox::core::ids::ActionId::from),
        ..Default::default()
    };
    if let Some(id) = opt_str(entry, "id") {
        action.id = knox::core::ids::ActionId::from(id);
    }
    if let Some(sig) = opt_str(entry, "significance") {
        action.significance = Some(sig);
    }
    action
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gateway(egress: bool) -> KnoxGateway {
        let mut auth = AuthVerifier::new();
        let mut scopes = HashSet::new();
        scopes.insert(Scope::Read);
        auth.register_token(
            "tok-read",
            Principal {
                subject: "alice".to_string(),
                org: "acme".to_string(),
                scopes,
                teams: Vec::new(),
            },
        );
        let config = GatewayConfig::new(egress).allow_origin("https://ide.example.com");
        KnoxGateway::new(config, auth)
    }

    #[test]
    fn test_unauthenticated_returns_401() {
        let gw = gateway(false);
        let resp = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: None,
            origin: Some("https://ide.example.com".to_string()),
            accept_sse: false,
            body: "{}".to_string(),
        });
        assert_eq!(resp.status, 401);
        assert_eq!(
            resp.www_authenticate.as_deref(),
            Some(r#"Bearer resource_metadata="/.well-known/oauth-protected-resource""#)
        );
    }

    #[test]
    fn test_oauth_protected_resource_metadata_defaults_and_configured() {
        let gw_default = gateway(false);
        let resp = gw_default.handle(&HttpRequest {
            method: "GET".to_string(),
            path: "/.well-known/oauth-protected-resource".to_string(),
            authorization: None,
            origin: None,
            accept_sse: false,
            body: String::new(),
        });
        assert_eq!(resp.status, 200);
        let meta: Value = serde_json::from_str(&resp.body).unwrap();
        assert_eq!(meta["resource"], "/");
        assert_eq!(meta["authorization_servers"], json!([]));
        assert_eq!(
            meta["scopes_supported"],
            json!(["knox:read", "knox:write", "knox:admin"])
        );
        assert_eq!(meta["bearer_methods_supported"], json!(["header"]));

        let gw_pub = KnoxGateway::new(
            GatewayConfig::new(false)
                .with_public_url("https://knox.example.com/")
                .with_authorization_server("https://auth.example.com/"),
            AuthVerifier::new(),
        );
        let unauth = gw_pub.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: None,
            origin: None,
            accept_sse: false,
            body: "{}".to_string(),
        });
        assert_eq!(unauth.status, 401);
        assert_eq!(
            unauth.www_authenticate.as_deref(),
            Some(
                r#"Bearer resource_metadata="https://knox.example.com/.well-known/oauth-protected-resource""#
            )
        );
    }

    #[test]
    fn test_bad_origin_returns_403() {
        let gw = gateway(false);
        let resp = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: Some("Bearer tok-read".to_string()),
            origin: Some("https://evil.example.com".to_string()),
            accept_sse: false,
            body: "{}".to_string(),
        });
        assert_eq!(resp.status, 403);
    }

    #[test]
    fn test_streamable_http_sse_and_tool_count() {
        let gw = gateway(false);
        assert_eq!(gw.tool_count(), 8);
        let resp = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: Some("Bearer tok-read".to_string()),
            origin: Some("https://ide.example.com".to_string()),
            accept_sse: true,
            body: "{}".to_string(),
        });
        assert_eq!(resp.status, 200);
        assert_eq!(resp.content_type, "text/event-stream");
        assert!(resp.body.starts_with("event: message\ndata: "));
    }

    #[test]
    fn test_sync_blocked_when_egress_disabled() {
        let gw = gateway(false);
        let resp = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/sync/decisions".to_string(),
            authorization: Some("Bearer tok-read".to_string()),
            origin: Some("https://ide.example.com".to_string()),
            accept_sse: false,
            body: "{}".to_string(),
        });
        assert_eq!(resp.status, 403);
        assert!(resp.body.contains("egress_disabled"));
    }

    #[test]
    fn test_empty_allowed_origins_rejects_browser_origin_but_allows_absent() {
        let mut auth = AuthVerifier::new();
        let mut scopes = HashSet::new();
        scopes.insert(Scope::Read);
        auth.register_token(
            "tok-read",
            Principal {
                subject: "alice".to_string(),
                org: "acme".to_string(),
                scopes,
                teams: Vec::new(),
            },
        );
        let gw = KnoxGateway::new(GatewayConfig::new(false), auth);

        let browser_resp = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: Some("Bearer tok-read".to_string()),
            origin: Some("https://evil.example".to_string()),
            accept_sse: false,
            body: "{}".to_string(),
        });
        assert_eq!(browser_resp.status, 403);

        let cli_resp = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: Some("Bearer tok-read".to_string()),
            origin: None,
            accept_sse: false,
            body: "{}".to_string(),
        });
        assert_eq!(cli_resp.status, 200);
    }

    #[test]
    fn test_sync_items_distinct_ids_for_equal_length_summaries() {
        let mut scopes = HashSet::new();
        scopes.insert(Scope::Write);
        let principal = Principal {
            subject: "alice".to_string(),
            org: "acme".to_string(),
            scopes,
            teams: Vec::new(),
        };
        let body = r#"{"items":[{"summary":"alpha"},{"summary":"bravo"}]}"#;
        let items = parse_sync_items(body, &principal).unwrap();
        assert_eq!(items.len(), 2);
        assert_ne!(items[0].id, items[1].id);
        assert_eq!(items[0].id.len(), 64);

        let repeat = parse_sync_items(body, &principal).unwrap();
        assert_eq!(items[0].id, repeat[0].id);
        assert_eq!(items[1].id, repeat[1].id);
    }

    #[test]
    fn test_jsonl_sync_push_pull_persists_and_deduplicates() {
        let dir = std::env::temp_dir().join(format!("knox-gw-sync-{}", std::process::id()));
        if dir.exists() {
            std::fs::remove_dir_all(&dir).unwrap();
        }
        let sync = JsonlSyncAdapter::new(&dir);
        let push = sync
            .push_decisions(
                "acme",
                vec![SyncDecision {
                    id: "d1".to_string(),
                    org: "acme".to_string(),
                    actor: "alice".to_string(),
                    summary: "Use KnoxStore seam".to_string(),
                    payload: json!({}),
                    repo: None,
                    kind: SyncRecordKind::Decision,
                    team: None,
                    target_actors: Vec::new(),
                    supersedes: None,
                    created_at: None,
                    refs: Vec::new(),
                }],
            )
            .unwrap();
        assert_eq!(push.accepted, 1);
        assert_eq!(push.cursor, 1);

        let dup_push = sync
            .push_decisions(
                "acme",
                vec![
                    SyncDecision {
                        id: "d1".to_string(),
                        org: "acme".to_string(),
                        actor: "alice".to_string(),
                        summary: "Use KnoxStore seam".to_string(),
                        payload: json!({}),
                        repo: None,
                        kind: SyncRecordKind::Decision,
                        team: None,
                        target_actors: Vec::new(),
                        supersedes: None,
                        created_at: None,
                        refs: Vec::new(),
                    },
                    SyncDecision {
                        id: "d2".to_string(),
                        org: "acme".to_string(),
                        actor: "alice".to_string(),
                        summary: "Deduplicate sync IDs".to_string(),
                        payload: json!({}),
                        repo: None,
                        kind: SyncRecordKind::Decision,
                        team: None,
                        target_actors: Vec::new(),
                        supersedes: None,
                        created_at: None,
                        refs: Vec::new(),
                    },
                ],
            )
            .unwrap();
        assert_eq!(dup_push.accepted, 1);
        assert_eq!(dup_push.cursor, 2);

        let reopened = JsonlSyncAdapter::new(&dir);
        let pull = reopened.pull_decisions("acme", 0).unwrap();
        assert_eq!(pull.items.len(), 2);
        assert_eq!(pull.next_cursor, 2);
        assert_eq!(pull.items[0].summary, "Use KnoxStore seam");
        assert_eq!(pull.items[1].id, "d2");
        let empty = reopened.pull_decisions("acme", 2).unwrap();
        assert!(empty.items.is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn test_jwt_hs256_verifier_validates_signature_alg_iss_aud_exp_and_scopes() {
        use base64::Engine as _;
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;

        let secret = b"super-secret-hs256-key-for-tests".to_vec();
        let future = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 3600;
        assert!(
            JwtClaimsVerifier::new_hs256(
                Vec::new(),
                "https://token.github.com",
                "knox-gw",
                "default"
            )
            .is_err()
        );
        let verifier = Arc::new(
            JwtClaimsVerifier::new_hs256(
                secret.clone(),
                "https://token.github.com",
                "knox-gw",
                "default",
            )
            .unwrap(),
        );
        let gw = KnoxGateway::with_verifier(
            GatewayConfig::new(false).allow_origin("https://ide.example.com"),
            verifier.clone(),
        );

        let good_jwt = sign_hs256(
            &secret,
            &json!({
                "iss": "https://token.github.com",
                "aud": "knox-gw",
                "exp": future,
                "sub": "bob",
                "org": "acme",
                "scope": "knox:read knox:write"
            }),
        )
        .unwrap();
        let good_header = format!("Bearer {good_jwt}");
        let p = verifier.verify(Some(&good_header)).unwrap();
        assert_eq!(p.subject, "bob");
        assert_eq!(p.org, "acme");
        assert!(p.scopes.contains(&Scope::Read));
        assert!(p.scopes.contains(&Scope::Write));

        let ok_resp = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: Some(good_header),
            origin: Some("https://ide.example.com".to_string()),
            accept_sse: false,
            body: "{}".to_string(),
        });
        assert_eq!(ok_resp.status, 200);

        // alg: "none" must be rejected with 401.
        let none_header = URL_SAFE_NO_PAD.encode(br#"{"alg":"none"}"#);
        let none_payload = URL_SAFE_NO_PAD.encode(
            serde_json::to_vec(&json!({
                "iss": "https://token.github.com",
                "aud": "knox-gw",
                "exp": future,
                "sub": "bob",
                "scope": "knox:read"
            }))
            .unwrap(),
        );
        let alg_none_resp = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: Some(format!("Bearer {none_header}.{none_payload}.sig")),
            origin: Some("https://ide.example.com".to_string()),
            accept_sse: false,
            body: "{}".to_string(),
        });
        assert_eq!(alg_none_resp.status, 401);

        // Tampered signature must be rejected with 401.
        let mut tampered_chars: Vec<char> = good_jwt.chars().collect();
        let last = tampered_chars.last_mut().unwrap();
        *last = if *last == 'A' { 'B' } else { 'A' };
        let tampered_jwt: String = tampered_chars.into_iter().collect();
        let tampered_resp = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: Some(format!("Bearer {tampered_jwt}")),
            origin: Some("https://ide.example.com".to_string()),
            accept_sse: false,
            body: "{}".to_string(),
        });
        assert_eq!(tampered_resp.status, 401);

        // Expired token must be rejected with 401.
        let expired_jwt = sign_hs256(
            &secret,
            &json!({
                "iss": "https://token.github.com",
                "aud": "knox-gw",
                "exp": 1,
                "sub": "bob",
                "scope": "knox:read"
            }),
        )
        .unwrap();
        let expired_resp = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: Some(format!("Bearer {expired_jwt}")),
            origin: Some("https://ide.example.com".to_string()),
            accept_sse: false,
            body: "{}".to_string(),
        });
        assert_eq!(expired_resp.status, 401);

        // Wrong audience must be rejected.
        let bad_aud_jwt = sign_hs256(
            &secret,
            &json!({
                "iss": "https://token.github.com",
                "aud": "other",
                "exp": future,
                "sub": "bob"
            }),
        )
        .unwrap();
        assert!(
            verifier
                .verify(Some(&format!("Bearer {bad_aud_jwt}")))
                .is_none()
        );
    }

    #[test]
    fn test_gateway_knox_update_ingests_transcript_incrementally() {
        use knox::core::ledger::InMemoryLedger;
        use knox::kernel::KnoxKernel;
        use knox::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};

        let store_dir = tempfile::tempdir().unwrap();
        let transcript_dir = tempfile::tempdir().unwrap();
        let transcript_path = transcript_dir.path().join("session.jsonl");
        std::fs::write(
            &transcript_path,
            r#"{"type":"USER_INPUT","content":"Please add authentication"}
{"type":"PLANNER_RESPONSE","thinking":"I should use JWT tokens for auth","content":"Plan: use JWT"}
{"type":"TOOL_CALL","tool_name":"write_file","parameters":{"path":"src/auth.rs"}}
"#,
        )
        .unwrap();

        let store = Arc::new(
            RelateAdapter::open(RelateConfig::new(store_dir.path(), OpenMode::ReadWrite)).unwrap(),
        );
        let kernel = Arc::new(KnoxKernel::new(
            store.clone(),
            Arc::new(InMemoryLedger::new()),
            "gateway-update",
            false,
        ));
        let kernel_for_assert = kernel.clone();

        let mut auth = AuthVerifier::new();
        let mut scopes = HashSet::new();
        scopes.insert(Scope::Read);
        scopes.insert(Scope::Write);
        auth.register_token(
            "tok-rw",
            Principal {
                subject: "alice".to_string(),
                org: "acme".to_string(),
                scopes,
                teams: Vec::new(),
            },
        );
        let gw = KnoxGateway::new(
            GatewayConfig::new(false)
                .allow_origin("https://ide.example.com")
                .with_transcript_root(transcript_dir.path().to_path_buf()),
            auth,
        )
        .with_kernel(kernel);

        let body = json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": {
                "name": "knox_update",
                "arguments": {
                    "transcript_path": transcript_path.display().to_string(),
                    "project": "demo",
                    "discover": false
                }
            }
        })
        .to_string();

        let first = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: Some("Bearer tok-rw".to_string()),
            origin: Some("https://ide.example.com".to_string()),
            accept_sse: false,
            body: body.clone(),
        });
        assert_eq!(first.status, 200);
        let first_json: Value = serde_json::from_str(&first.body).unwrap();
        let first_result: Value =
            serde_json::from_str(first_json["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert!(
            first_result["actions_imported"].as_u64().unwrap_or(0) > 0,
            "gateway knox_update must ingest transcript actions, got {first_json}"
        );
        assert!(first_result.get("committed_ids").is_none());

        use knox::storage::store::{ContextScope, KnoxStore};
        let ctx = kernel_for_assert
            .context(
                ContextScope {
                    project: Some("demo".to_string()),
                    ..Default::default()
                },
                2048,
            )
            .unwrap();
        assert!(
            !ctx.actions.is_empty(),
            "imported actions must be queryable under project demo"
        );
        assert!(
            ctx.actions.iter().all(|a| a.actor == "alice"),
            "gateway knox_update must attribute imported actions to the authenticated principal, got {:?}",
            ctx.actions.iter().map(|a| a.actor.as_str()).collect::<Vec<_>>()
        );
        assert!(
            ctx.actions
                .iter()
                .all(|a| a.project_id.as_ref().map(|p| p.as_str()) == Some("demo")),
            "gateway knox_update must scope imported actions to the requested project"
        );
        let projects = store.list_projects().unwrap();
        assert!(
            projects.iter().any(|p| p.id.as_str() == "demo"),
            "gateway knox_update must persist the created project, got {projects:?}"
        );

        let second = gw.handle(&HttpRequest {
            method: "POST".to_string(),
            path: "/mcp".to_string(),
            authorization: Some("Bearer tok-rw".to_string()),
            origin: Some("https://ide.example.com".to_string()),
            accept_sse: false,
            body,
        });
        assert_eq!(second.status, 200);
        let second_json: Value = serde_json::from_str(&second.body).unwrap();
        let second_result: Value = serde_json::from_str(
            second_json["result"]["content"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            second_result["actions_imported"]
                .as_u64()
                .unwrap_or(u64::MAX),
            0,
            "second gateway knox_update call must import 0 new lines, got {second_json}"
        );
    }

    #[test]
    fn test_gateway_knox_update_enforces_transcript_root_and_requires_path() {
        use knox::core::ledger::InMemoryLedger;
        use knox::kernel::KnoxKernel;
        use knox::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};
        use knox::storage::store::KnoxStore;

        let store_dir = tempfile::tempdir().unwrap();
        let allowed_dir = tempfile::tempdir().unwrap();
        let outside_dir = tempfile::tempdir().unwrap();
        let inside_path = allowed_dir.path().join("session.jsonl");
        let outside_path = outside_dir.path().join("secret.jsonl");
        std::fs::write(
            &inside_path,
            r#"{"type":"USER_INPUT","content":"Please add authentication"}
"#,
        )
        .unwrap();
        std::fs::write(&outside_path, "secret host file contents").unwrap();

        let store = Arc::new(
            RelateAdapter::open(RelateConfig::new(store_dir.path(), OpenMode::ReadWrite)).unwrap(),
        );
        let kernel = Arc::new(KnoxKernel::new(
            store.clone(),
            Arc::new(InMemoryLedger::new()),
            "gateway-update-guard",
            false,
        ));

        let make_auth = || {
            let mut auth = AuthVerifier::new();
            let mut scopes = HashSet::new();
            scopes.insert(Scope::Read);
            scopes.insert(Scope::Write);
            auth.register_token(
                "tok-rw",
                Principal {
                    subject: "alice".to_string(),
                    org: "acme".to_string(),
                    scopes,
                    teams: Vec::new(),
                },
            );
            auth
        };
        let make_body = |path: Option<&std::path::Path>| {
            let mut arguments = json!({
                "project": "demo",
                "discover": true
            });
            if let Some(path) = path {
                arguments["transcript_path"] = json!(path.display().to_string());
            }
            json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "knox_update",
                    "arguments": arguments
                }
            })
            .to_string()
        };
        let call = |gw: &KnoxGateway, body: String| -> Value {
            let resp = gw.handle(&HttpRequest {
                method: "POST".to_string(),
                path: "/mcp".to_string(),
                authorization: Some("Bearer tok-rw".to_string()),
                origin: None,
                accept_sse: false,
                body,
            });
            assert_eq!(resp.status, 200);
            serde_json::from_str(&resp.body).unwrap()
        };

        // Fail closed when no server-side transcript root is configured.
        let gw_without_root =
            KnoxGateway::new(GatewayConfig::new(false), make_auth()).with_kernel(kernel.clone());
        let unconfigured = call(&gw_without_root, make_body(Some(&inside_path)));
        assert_eq!(
            unconfigured["error"]["message"].as_str(),
            Some("transcript_root_not_configured"),
            "gateway must fail closed without a transcript root, got {unconfigured}"
        );

        let gw = KnoxGateway::new(
            GatewayConfig::new(false)
                .with_transcript_root(allowed_dir.path().to_path_buf()),
            make_auth(),
        )
        .with_kernel(kernel);
        let outside = call(&gw, make_body(Some(&outside_path)));
        assert_eq!(
            outside["error"]["message"].as_str(),
            Some("transcript_path_not_allowed"),
            "gateway must reject transcripts outside the configured root, got {outside}"
        );

        let missing_path = call(&gw, make_body(None));
        assert_eq!(
            missing_path["error"]["message"].as_str(),
            Some("transcript_path_required"),
            "gateway must require an explicit transcript path even when discover=true, got {missing_path}"
        );

        assert!(
            store.list_projects().unwrap().is_empty(),
            "rejected gateway knox_update calls must not create projects or import actions"
        );
    }
}
