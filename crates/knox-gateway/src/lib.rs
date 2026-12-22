pub mod auth;
pub mod sync;

use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, JoinHandle};
use std::time::Duration;

pub use auth::{
    AuthVerifier, CompositeVerifier, JwtClaimsVerifier, Principal, Scope, TokenVerifier, sign_hs256,
};
use knox::core::types::KnoxAction;
use knox::kernel::KnoxKernel;
use knox::storage::store::{ContextScope, GuardrailCheck, TraceAnchor, TraceOpts, WriteBatch};
use ring::digest;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
pub use sync::{
    InMemorySyncAdapter, JsonlSyncAdapter, SyncDecision, SyncPullResponse, SyncPushReceipt,
    SyncStore,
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
}

impl GatewayConfig {
    /// Creates a new configuration with an empty origin allow-list.
    pub fn new(egress_enabled: bool) -> Self {
        Self {
            allowed_origins: HashSet::new(),
            egress_enabled,
            public_url: None,
            authorization_server: None,
        }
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
    sync_store: Arc<dyn SyncStore>,
}

impl KnoxGateway {
    /// Creates a gateway using a static [`AuthVerifier`].
    pub fn new(config: GatewayConfig, auth: AuthVerifier) -> Self {
        Self {
            config,
            auth: Arc::new(auth),
            kernel: None,
            sync_store: Arc::new(InMemorySyncAdapter::new()),
        }
    }

    /// Creates a gateway using any [`TokenVerifier`] implementation.
    pub fn with_verifier(config: GatewayConfig, auth: Arc<dyn TokenVerifier>) -> Self {
        Self {
            config,
            auth,
            kernel: None,
            sync_store: Arc::new(InMemorySyncAdapter::new()),
        }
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
                let payload = self.dispatch_mcp_body(&req.body, &principal);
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
                let items = parse_sync_items(&req.body, &principal);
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
                match self.sync_store.pull_decisions(&principal.org, cursor) {
                    Ok(resp) => HttpResponse {
                        status: 200,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: serde_json::to_string(&resp).unwrap_or_else(|_| "{}".to_string()),
                    },
                    Err(e) => HttpResponse {
                        status: 500,
                        content_type: "application/json".to_string(),
                        www_authenticate: None,
                        body: json!({ "error": e.to_string() }).to_string(),
                    },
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
                "scopes_supported": ["knox:read", "knox:write"],
                "bearer_methods_supported": ["header"],
            })
            .to_string(),
        }
    }

    fn dispatch_mcp_body(&self, body: &str, principal: &Principal) -> String {
        let parsed: Value = serde_json::from_str(body).unwrap_or_else(|_| json!({}));
        let id = parsed.get("id").cloned().unwrap_or(Value::Null);
        let method = parsed.get("method").and_then(Value::as_str).unwrap_or("");
        let params = parsed.get("params").cloned().unwrap_or_else(|| json!({}));

        if let Some(ref kernel) = self.kernel {
            match method {
                "tools/list" => {
                    return json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": { "tools": kernel.tool_names() }
                    })
                    .to_string();
                }
                "tools/call" => {
                    let name = params.get("name").and_then(Value::as_str).unwrap_or("");
                    let args = params
                        .get("arguments")
                        .cloned()
                        .unwrap_or_else(|| json!({}));
                    let res = self.call_kernel_tool(kernel, name, &args, principal);
                    return match res {
                        Ok(val) => json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": val
                        })
                        .to_string(),
                        Err(msg) => json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32000, "message": msg }
                        })
                        .to_string(),
                    };
                }
                _ => {}
            }
        }

        json!({
            "jsonrpc": "2.0",
            "id": id,
            "protocolVersion": MCP_SPEC_VERSION,
            "tools": TOOL_NAMES,
            "principal": principal.subject,
        })
        .to_string()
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
            "knox_context" | "knox_begin" => {
                let query = args
                    .get("query")
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
                let budget = args
                    .get("budget")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize)
                    .unwrap_or(1200);
                let scope = ContextScope {
                    query,
                    ..ContextScope::default()
                };
                let res = if name == "knox_begin" {
                    kernel.begin(scope, budget)
                } else {
                    kernel.context(scope, budget)
                };
                res.and_then(|c| serde_json::to_value(c).map_err(Into::into))
                    .map_err(|e| e.to_string())
            }
            "knox_check" => {
                let files = args
                    .get("files")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(ToString::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let intent = args
                    .get("intent")
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
                kernel
                    .check(GuardrailCheck {
                        files,
                        intent,
                        ..GuardrailCheck::default()
                    })
                    .and_then(|r| serde_json::to_value(r).map_err(Into::into))
                    .map_err(|e| e.to_string())
            }
            "knox_record" | "knox_update" => {
                if !principal.scopes.contains(&Scope::Write) {
                    return Err("write_scope_required".to_string());
                }
                let summary = args
                    .get("summary")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let action_type = args
                    .get("action_type")
                    .and_then(Value::as_str)
                    .unwrap_or("decision")
                    .to_string();
                let batch = WriteBatch {
                    actor: principal.subject.clone(),
                    actions: vec![KnoxAction {
                        actor: principal.subject.clone(),
                        action_type,
                        summary,
                        ..Default::default()
                    }],
                    ..Default::default()
                };
                let res = if name == "knox_update" {
                    kernel.update(batch)
                } else {
                    kernel.record(batch)
                };
                res.and_then(|r| serde_json::to_value(r).map_err(Into::into))
                    .map_err(|e| e.to_string())
            }
            "knox_trace" => {
                let fp = args.get("file_path").and_then(Value::as_str).unwrap_or("");
                kernel
                    .trace(TraceAnchor::FilePath(fp.to_string()), TraceOpts::default())
                    .and_then(|t| serde_json::to_value(t).map_err(Into::into))
                    .map_err(|e| e.to_string())
            }
            "knox_handoff" => {
                let sid = args
                    .get("session_id")
                    .and_then(Value::as_str)
                    .unwrap_or("default");
                let budget = args
                    .get("budget")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize)
                    .unwrap_or(800);
                kernel
                    .handoff(&knox::core::ids::SessionId::from(sid), budget)
                    .and_then(|h| serde_json::to_value(h).map_err(Into::into))
                    .map_err(|e| e.to_string())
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
    let Some(q) = query else {
        return 0;
    };
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=')
            && k == "cursor"
        {
            return v.parse::<usize>().unwrap_or(0);
        }
    }
    0
}

fn sha256_hex(input: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let hash = digest::digest(&digest::SHA256, input);
    let mut out = String::with_capacity(hash.as_ref().len() * 2);
    for &b in hash.as_ref() {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

fn parse_sync_items(body: &str, principal: &Principal) -> Vec<SyncDecision> {
    let Ok(val) = serde_json::from_str::<Value>(body) else {
        return Vec::new();
    };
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
    arr.into_iter()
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
            Some(SyncDecision {
                id,
                org: principal.org.clone(),
                actor: principal.subject.clone(),
                summary,
                payload: item,
            })
        })
        .collect()
}

/// Binds a TCP listener on `addr` and serves `gateway` on a background thread.
pub fn spawn_http_gateway(
    gateway: Arc<KnoxGateway>,
    addr: &str,
) -> std::io::Result<RunningGateway> {
    let listener = TcpListener::bind(addr)?;
    let local_addr = listener.local_addr()?;
    listener.set_nonblocking(false)?;
    let stop = Arc::new(AtomicBool::new(false));
    let stop_bg = stop.clone();

    let handle = thread::spawn(move || {
        while !stop_bg.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    if stop_bg.load(Ordering::SeqCst) {
                        break;
                    }
                    let gw = gateway.clone();
                    thread::spawn(move || {
                        if let Err(err) = stream.set_read_timeout(Some(Duration::from_secs(5))) {
                            eprintln!("knox-gateway failed to set read timeout: {err}");
                        }
                        if let Some(req) = read_http_request(&mut stream) {
                            let resp = gw.handle(&req);
                            if let Err(err) = write_http_response(&mut stream, &resp) {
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

const MAX_HTTP_BODY_BYTES: usize = 16 * 1024 * 1024;

fn read_http_request(stream: &mut TcpStream) -> Option<HttpRequest> {
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line).ok()? == 0 {
        return None;
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts.next()?.to_string();

    let mut authorization = None;
    let mut origin = None;
    let mut accept_sse = false;
    let mut content_length = 0usize;

    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).ok()? == 0 {
            break;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            match key.as_str() {
                "authorization" => authorization = Some(val.to_string()),
                "origin" => origin = Some(val.to_string()),
                "accept" => accept_sse = val.to_ascii_lowercase().contains("text/event-stream"),
                "content-length" => {
                    let len = val.parse::<usize>().ok()?;
                    if len > MAX_HTTP_BODY_BYTES {
                        return None;
                    }
                    content_length = len;
                }
                _ => {}
            }
        }
    }

    let mut body_bytes = vec![0u8; content_length];
    if content_length > 0 {
        reader.read_exact(&mut body_bytes).ok()?;
    }
    let body = String::from_utf8_lossy(&body_bytes).to_string();

    Some(HttpRequest {
        method,
        path,
        authorization,
        origin,
        accept_sse,
        body,
    })
}

fn write_http_response(stream: &mut TcpStream, resp: &HttpResponse) -> std::io::Result<()> {
    let reason = match resp.status {
        200 => "OK",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        _ => "Error",
    };
    let cache_header = if resp.content_type == "text/event-stream" {
        "Cache-Control: no-cache\r\n"
    } else {
        ""
    };
    let auth_header = match resp.www_authenticate.as_deref() {
        Some(val) => format!("WWW-Authenticate: {val}\r\n"),
        None => String::new(),
    };
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\n{}{auth_header}Content-Length: {}\r\nConnection: close\r\n\r\n",
        resp.status,
        reason,
        resp.content_type,
        cache_header,
        resp.body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(resp.body.as_bytes())?;
    stream.flush()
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
        assert_eq!(meta["scopes_supported"], json!(["knox:read", "knox:write"]));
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
        let items = parse_sync_items(body, &principal);
        assert_eq!(items.len(), 2);
        assert_ne!(items[0].id, items[1].id);
        assert_eq!(items[0].id.len(), 64);

        let repeat = parse_sync_items(body, &principal);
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
                    },
                    SyncDecision {
                        id: "d2".to_string(),
                        org: "acme".to_string(),
                        actor: "alice".to_string(),
                        summary: "Deduplicate sync IDs".to_string(),
                        payload: json!({}),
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
}
