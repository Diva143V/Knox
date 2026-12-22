pub mod auth;
pub mod sync;

use std::collections::HashSet;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::{self, JoinHandle};
use std::time::Duration;

pub use auth::{AuthVerifier, JwtClaimsVerifier, Principal, Scope, TokenVerifier};
use knox::core::types::KnoxAction;
use knox::kernel::KnoxKernel;
use knox::storage::store::{ContextScope, GuardrailCheck, TraceAnchor, TraceOpts, WriteBatch};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
pub use sync::{
    InMemorySyncAdapter, JsonlSyncAdapter, SyncDecision, SyncPullResponse, SyncPushReceipt,
    SyncStore,
};

pub const MCP_SPEC_VERSION: &str = "2026-07-28";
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

#[derive(Clone, Debug)]
pub struct GatewayConfig {
    pub allowed_origins: HashSet<String>,
    pub egress_enabled: bool,
}

impl GatewayConfig {
    pub fn new(egress_enabled: bool) -> Self {
        Self {
            allowed_origins: HashSet::new(),
            egress_enabled,
        }
    }

    pub fn allow_origin(mut self, origin: impl Into<String>) -> Self {
        self.allowed_origins.insert(origin.into());
        self
    }

    pub fn is_origin_allowed(&self, origin: Option<&str>) -> bool {
        match origin {
            None => true,
            Some(o) => self.allowed_origins.is_empty() || self.allowed_origins.contains(o),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HttpRequest {
    pub method: String,
    pub path: String,
    pub authorization: Option<String>,
    pub origin: Option<String>,
    pub accept_sse: bool,
    pub body: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HttpResponse {
    pub status: u16,
    pub content_type: String,
    pub body: String,
}

pub struct KnoxGateway {
    config: GatewayConfig,
    auth: Arc<dyn TokenVerifier>,
    kernel: Option<Arc<KnoxKernel>>,
    sync_store: Arc<dyn SyncStore>,
}

impl KnoxGateway {
    pub fn new(config: GatewayConfig, auth: AuthVerifier) -> Self {
        Self {
            config,
            auth: Arc::new(auth),
            kernel: None,
            sync_store: Arc::new(InMemorySyncAdapter::new()),
        }
    }

    pub fn with_verifier(config: GatewayConfig, auth: Arc<dyn TokenVerifier>) -> Self {
        Self {
            config,
            auth,
            kernel: None,
            sync_store: Arc::new(InMemorySyncAdapter::new()),
        }
    }

    pub fn with_kernel(mut self, kernel: Arc<KnoxKernel>) -> Self {
        self.kernel = Some(kernel);
        self
    }

    pub fn with_sync_store(mut self, sync_store: Arc<dyn SyncStore>) -> Self {
        self.sync_store = sync_store;
        self
    }

    pub fn tool_count(&self) -> usize {
        TOOL_NAMES.len()
    }

    pub fn handle(&self, req: &HttpRequest) -> HttpResponse {
        if !self.config.is_origin_allowed(req.origin.as_deref()) {
            return HttpResponse {
                status: 403,
                content_type: "application/json".to_string(),
                body: json!({ "error": "origin_rejected" }).to_string(),
            };
        }

        let Some(principal) = self.auth.verify(req.authorization.as_deref()) else {
            return HttpResponse {
                status: 401,
                content_type: "application/json".to_string(),
                body: json!({ "error": "unauthorized" }).to_string(),
            };
        };

        let (route, query) = req
            .path
            .split_once('?')
            .map(|(p, q)| (p, Some(q)))
            .unwrap_or((req.path.as_str(), None));

        match (req.method.as_str(), route) {
            ("POST", "/mcp") => {
                if !principal.scopes.contains(&Scope::Read) {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
                        body: json!({ "error": "insufficient_scope" }).to_string(),
                    };
                }
                let payload = self.dispatch_mcp_body(&req.body, &principal);
                if req.accept_sse {
                    HttpResponse {
                        status: 200,
                        content_type: "text/event-stream".to_string(),
                        body: format!("event: message\ndata: {payload}\n\n"),
                    }
                } else {
                    HttpResponse {
                        status: 200,
                        content_type: "application/json".to_string(),
                        body: payload,
                    }
                }
            }
            ("POST", "/sync/decisions") => {
                if !self.config.egress_enabled {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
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
                        body: json!({ "error": "write_scope_required" }).to_string(),
                    };
                }
                let items = parse_sync_items(&req.body, &principal);
                match self.sync_store.push_decisions(&principal.org, items) {
                    Ok(receipt) => HttpResponse {
                        status: 200,
                        content_type: "application/json".to_string(),
                        body: serde_json::to_string(&receipt).unwrap_or_else(|_| "{}".to_string()),
                    },
                    Err(e) => HttpResponse {
                        status: 500,
                        content_type: "application/json".to_string(),
                        body: json!({ "error": e.to_string() }).to_string(),
                    },
                }
            }
            ("GET", "/sync/decisions") => {
                if !self.config.egress_enabled {
                    return HttpResponse {
                        status: 403,
                        content_type: "application/json".to_string(),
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
                        body: json!({ "error": "insufficient_scope" }).to_string(),
                    };
                }
                let cursor = parse_cursor_param(query);
                match self.sync_store.pull_decisions(&principal.org, cursor) {
                    Ok(resp) => HttpResponse {
                        status: 200,
                        content_type: "application/json".to_string(),
                        body: serde_json::to_string(&resp).unwrap_or_else(|_| "{}".to_string()),
                    },
                    Err(e) => HttpResponse {
                        status: 500,
                        content_type: "application/json".to_string(),
                        body: json!({ "error": e.to_string() }).to_string(),
                    },
                }
            }
            _ => HttpResponse {
                status: 404,
                content_type: "application/json".to_string(),
                body: json!({ "error": "not_found" }).to_string(),
            },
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

pub struct RunningGateway {
    addr: SocketAddr,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl RunningGateway {
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    pub fn stop(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(self.addr);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

impl Drop for RunningGateway {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(self.addr);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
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
                .map(ToString::to_string)
                .unwrap_or_else(|| format!("{}-{}", principal.org, summary.len()));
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
                        let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                        if let Some(req) = read_http_request(&mut stream) {
                            let resp = gw.handle(&req);
                            let _ = write_http_response(&mut stream, &resp);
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
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        resp.status,
        reason,
        resp.content_type,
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
    fn test_jsonl_sync_push_pull_persists_across_reopen() {
        let dir = std::env::temp_dir().join(format!("knox-gw-sync-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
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

        let reopened = JsonlSyncAdapter::new(&dir);
        let pull = reopened.pull_decisions("acme", 0).unwrap();
        assert_eq!(pull.items.len(), 1);
        assert_eq!(pull.next_cursor, 1);
        assert_eq!(pull.items[0].summary, "Use KnoxStore seam");
        let empty = reopened.pull_decisions("acme", 1).unwrap();
        assert!(empty.items.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_jwt_claims_verifier_validates_iss_aud_exp_and_scopes() {
        fn b64url(s: &str) -> String {
            const TBL: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
            let bytes = s.as_bytes();
            let mut out = String::new();
            let mut i = 0;
            while i < bytes.len() {
                let b0 = bytes[i] as u32;
                let b1 = if i + 1 < bytes.len() {
                    bytes[i + 1] as u32
                } else {
                    0
                };
                let b2 = if i + 2 < bytes.len() {
                    bytes[i + 2] as u32
                } else {
                    0
                };
                let n = (b0 << 16) | (b1 << 8) | b2;
                out.push(TBL[((n >> 18) & 63) as usize] as char);
                out.push(TBL[((n >> 12) & 63) as usize] as char);
                if i + 1 < bytes.len() {
                    out.push(TBL[((n >> 6) & 63) as usize] as char);
                }
                if i + 2 < bytes.len() {
                    out.push(TBL[(n & 63) as usize] as char);
                }
                i += 3;
            }
            out
        }

        let future = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 3600;
        let verifier = JwtClaimsVerifier::new("https://token.github.com", "knox-gw", "default");
        let good_payload = format!(
            r#"{{"iss":"https://token.github.com","aud":"knox-gw","exp":{future},"sub":"bob","org":"acme","scope":"knox:read knox:write"}}"#
        );
        let good = format!(
            "Bearer {}.{}.sig",
            b64url(r#"{"alg":"none"}"#),
            b64url(&good_payload)
        );
        let p = verifier.verify(Some(&good)).unwrap();
        assert_eq!(p.subject, "bob");
        assert_eq!(p.org, "acme");
        assert!(p.scopes.contains(&Scope::Read));
        assert!(p.scopes.contains(&Scope::Write));

        let expired_payload =
            r#"{"iss":"https://token.github.com","aud":"knox-gw","exp":1,"sub":"bob"}"#;
        let expired = format!(
            "Bearer {}.{}.sig",
            b64url(r#"{"alg":"none"}"#),
            b64url(expired_payload)
        );
        assert!(verifier.verify(Some(&expired)).is_none());

        let bad_aud_payload = format!(
            r#"{{"iss":"https://token.github.com","aud":"other","exp":{future},"sub":"bob"}}"#
        );
        let bad_aud = format!(
            "Bearer {}.{}.sig",
            b64url(r#"{"alg":"none"}"#),
            b64url(&bad_aud_payload)
        );
        assert!(verifier.verify(Some(&bad_aud)).is_none());
    }
}
