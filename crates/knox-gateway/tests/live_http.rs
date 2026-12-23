use std::collections::HashSet;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use knox::core::ledger::InMemoryLedger;
use knox::kernel::KnoxKernel;
use knox::storage::fake_store::FakeStore;
use knox_gateway::{
    AuthVerifier, CompositeVerifier, GatewayConfig, JsonlSyncAdapter, JwtClaimsVerifier,
    KnoxGateway, Principal, Scope, sign_hs256, spawn_http_gateway,
};
use serde_json::json;

fn send_method(
    addr: std::net::SocketAddr,
    method: &str,
    path: &str,
    auth: Option<&str>,
    origin: Option<&str>,
    accept: &str,
    body: &str,
) -> String {
    let mut stream = TcpStream::connect(addr).unwrap();
    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nAccept: {accept}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n",
        body.len()
    );
    if let Some(a) = auth {
        req.push_str(&format!("Authorization: {a}\r\n"));
    }
    if let Some(o) = origin {
        req.push_str(&format!("Origin: {o}\r\n"));
    }
    req.push_str("\r\n");
    req.push_str(body);
    stream.write_all(req.as_bytes()).unwrap();
    stream.flush().unwrap();
    let mut out = String::new();
    stream.read_to_string(&mut out).unwrap();
    out
}

fn send_raw(
    addr: std::net::SocketAddr,
    path: &str,
    auth: Option<&str>,
    origin: Option<&str>,
    accept: &str,
    body: &str,
) -> String {
    send_method(addr, "POST", path, auth, origin, accept, body)
}

#[test]
fn test_live_loopback_gateway_streamable_http_and_kernel_delegation() {
    let store = Arc::new(FakeStore::new());
    let ledger = Arc::new(InMemoryLedger::new());
    let kernel = Arc::new(KnoxKernel::new(store, ledger, "live-test", false));

    let mut auth = AuthVerifier::new();
    let mut rw_scopes = HashSet::new();
    rw_scopes.insert(Scope::Read);
    rw_scopes.insert(Scope::Write);
    auth.register_token(
        "tok-rw",
        Principal {
            subject: "alice".to_string(),
            org: "acme".to_string(),
            scopes: rw_scopes,
            teams: Vec::new(),
        },
    );

    let config = GatewayConfig::new(false).allow_origin("https://ide.example.com");
    let gw = Arc::new(KnoxGateway::new(config, auth).with_kernel(kernel));
    let running = spawn_http_gateway(gw, "127.0.0.1:0").unwrap();
    let addr = running.addr();

    let r401 = send_raw(
        addr,
        "/mcp",
        None,
        Some("https://ide.example.com"),
        "application/json",
        "{}",
    );
    assert!(r401.starts_with("HTTP/1.1 401"));

    let r403 = send_raw(
        addr,
        "/mcp",
        Some("Bearer tok-rw"),
        Some("https://evil.example.com"),
        "application/json",
        "{}",
    );
    assert!(r403.starts_with("HTTP/1.1 403"));

    let list_body = r#"{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}"#;
    let r_list = send_raw(
        addr,
        "/mcp",
        Some("Bearer tok-rw"),
        Some("https://ide.example.com"),
        "application/json",
        list_body,
    );
    assert!(r_list.starts_with("HTTP/1.1 200"));
    assert!(r_list.contains("knox_ask"));

    let rec_body = r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"knox_record","arguments":{"action_type":"decision","summary":"Gateway delegates to KnoxKernel"}}}"#;
    let r_rec = send_raw(
        addr,
        "/mcp",
        Some("Bearer tok-rw"),
        Some("https://ide.example.com"),
        "application/json",
        rec_body,
    );
    assert!(r_rec.starts_with("HTTP/1.1 200"));
    assert!(r_rec.contains("committed_ids"));

    let ask_body = r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"knox_ask","arguments":{"question":"KnoxKernel","require_remote":false}}}"#;
    let r_ask = send_raw(
        addr,
        "/mcp",
        Some("Bearer tok-rw"),
        Some("https://ide.example.com"),
        "text/event-stream",
        ask_body,
    );
    assert!(r_ask.starts_with("HTTP/1.1 200"));
    let r_ask_lower = r_ask.to_ascii_lowercase();
    assert!(r_ask_lower.contains("content-type: text/event-stream"));
    assert!(r_ask_lower.contains("cache-control: no-cache"));
    assert!(r_ask.contains("event: message\ndata: "));
    assert!(r_ask.contains("Gateway delegates to KnoxKernel"));

    let r_egress = send_raw(
        addr,
        "/mcp",
        Some("Bearer tok-rw"),
        Some("https://ide.example.com"),
        "application/json",
        r#"{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"knox_ask","arguments":{"question":"test","require_remote":true}}}"#,
    );
    assert!(r_egress.starts_with("HTTP/1.1 200"));
    assert!(r_egress.contains("Egress Gate"));

    running.stop();
}

#[test]
fn test_live_loopback_jwt_hs256_sse_and_dedup_sync() {
    let secret = b"live-integration-hs256-secret".to_vec();
    let jwt_verifier = Arc::new(
        JwtClaimsVerifier::new_hs256(secret.clone(), "https://auth.example", "knox-gw", "default")
            .unwrap(),
    );
    let verifier = Arc::new(CompositeVerifier::new().with_verifier(jwt_verifier));

    let sync_dir = std::env::temp_dir().join(format!("knox-gw-live-sync-{}", std::process::id()));
    if sync_dir.exists() {
        std::fs::remove_dir_all(&sync_dir).unwrap();
    }
    let sync_store = Arc::new(JsonlSyncAdapter::new(&sync_dir));
    let config = GatewayConfig::new(true).allow_origin("https://ide.example.com");
    let gw = Arc::new(KnoxGateway::with_verifier(config, verifier).with_sync_store(sync_store));
    let running = spawn_http_gateway(gw, "127.0.0.1:0").unwrap();
    let addr = running.addr();

    let future = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 3600;

    // Unsigned alg: "none" token is rejected.
    let none_hdr = URL_SAFE_NO_PAD.encode(br#"{"alg":"none"}"#);
    let none_pay = URL_SAFE_NO_PAD.encode(
        serde_json::to_vec(&json!({
            "iss": "https://auth.example",
            "aud": "knox-gw",
            "exp": future,
            "sub": "bob",
            "org": "acme",
            "scope": "knox:read knox:write"
        }))
        .unwrap(),
    );
    let r_none = send_raw(
        addr,
        "/mcp",
        Some(&format!("Bearer {none_hdr}.{none_pay}.sig")),
        Some("https://ide.example.com"),
        "application/json",
        "{}",
    );
    assert!(r_none.starts_with("HTTP/1.1 401"));

    // Forged JWT signed with wrong secret is rejected.
    let forged = sign_hs256(
        b"wrong-secret",
        &json!({
            "iss": "https://auth.example",
            "aud": "knox-gw",
            "exp": future,
            "sub": "bob",
            "org": "acme",
            "scope": "knox:read knox:write"
        }),
    )
    .unwrap();
    let r_forged = send_raw(
        addr,
        "/mcp",
        Some(&format!("Bearer {forged}")),
        Some("https://ide.example.com"),
        "application/json",
        "{}",
    );
    assert!(r_forged.starts_with("HTTP/1.1 401"));

    // Valid HS256 JWT is accepted and receives SSE framing with Cache-Control: no-cache.
    let valid = sign_hs256(
        &secret,
        &json!({
            "iss": "https://auth.example",
            "aud": "knox-gw",
            "exp": future,
            "sub": "bob",
            "org": "acme",
            "scope": "knox:read knox:write"
        }),
    )
    .unwrap();
    let auth_header = format!("Bearer {valid}");
    let r_sse = send_raw(
        addr,
        "/mcp",
        Some(&auth_header),
        Some("https://ide.example.com"),
        "text/event-stream",
        "{}",
    );
    assert!(r_sse.starts_with("HTTP/1.1 200"));
    assert!(
        r_sse
            .to_ascii_lowercase()
            .contains("cache-control: no-cache")
    );
    assert!(r_sse.contains("event: message\ndata: {"));

    // Repeated sync push deduplicates while keeping equal-length distinct summaries separate.
    let sync_body = r#"{"items":[{"summary":"alpha","timestamp":"2026-01-01T00:00:00Z"},{"summary":"bravo","timestamp":"2026-01-01T00:00:00Z"}]}"#;
    let r_push1 = send_raw(
        addr,
        "/sync/decisions",
        Some(&auth_header),
        Some("https://ide.example.com"),
        "application/json",
        sync_body,
    );
    assert!(r_push1.starts_with("HTTP/1.1 200"));
    assert!(r_push1.contains(r#""accepted":2,"cursor":2"#));

    let r_push2 = send_raw(
        addr,
        "/sync/decisions",
        Some(&auth_header),
        Some("https://ide.example.com"),
        "application/json",
        sync_body,
    );
    assert!(r_push2.starts_with("HTTP/1.1 200"));
    assert!(r_push2.contains(r#""accepted":0,"cursor":2"#));

    running.stop();
    std::fs::remove_dir_all(&sync_dir).unwrap();
}

#[test]
fn test_live_oauth_discovery_www_authenticate_and_team_rbac() {
    let secret = b"live-rbac-hs256-secret".to_vec();
    let jwt_verifier = Arc::new(
        JwtClaimsVerifier::new_hs256(secret.clone(), "https://auth.example", "knox-gw", "default")
            .unwrap()
            .with_allowed_teams(["platform", "security"]),
    );
    let config = GatewayConfig::new(false)
        .allow_origin("https://ide.example.com")
        .with_public_url("https://knox.example.com/")
        .with_authorization_server("https://auth.example");
    let gw = Arc::new(KnoxGateway::with_verifier(config, jwt_verifier));
    let running = spawn_http_gateway(gw, "127.0.0.1:0").unwrap();
    let addr = running.addr();

    // Unauthenticated RFC 9728 protected-resource discovery succeeds with 200 OK.
    let r_meta = send_method(
        addr,
        "GET",
        "/.well-known/oauth-protected-resource",
        None,
        None,
        "application/json",
        "",
    );
    assert!(r_meta.starts_with("HTTP/1.1 200"));
    let (_, meta_body) = r_meta.split_once("\r\n\r\n").unwrap();
    let meta: serde_json::Value = serde_json::from_str(meta_body).unwrap();
    assert_eq!(meta["resource"], "https://knox.example.com");
    assert_eq!(
        meta["authorization_servers"],
        json!(["https://auth.example"])
    );
    assert_eq!(
        meta["scopes_supported"],
        json!(["knox:read", "knox:write", "knox:admin"])
    );
    assert_eq!(meta["bearer_methods_supported"], json!(["header"]));

    // 401 Unauthorized includes RFC 9728 WWW-Authenticate header.
    let r_401 = send_raw(addr, "/mcp", None, None, "application/json", "{}");
    assert!(r_401.starts_with("HTTP/1.1 401"));
    assert!(r_401.contains(
        r#"WWW-Authenticate: Bearer resource_metadata="https://knox.example.com/.well-known/oauth-protected-resource""#
    ));

    let future = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 3600;

    // Matching `teams` claim is accepted.
    let team_ok = sign_hs256(
        &secret,
        &json!({
            "iss": "https://auth.example",
            "aud": "knox-gw",
            "exp": future,
            "sub": "alice",
            "org": "acme",
            "scope": "knox:read",
            "teams": ["core", "platform"]
        }),
    )
    .unwrap();
    let r_team_ok = send_raw(
        addr,
        "/mcp",
        Some(&format!("Bearer {team_ok}")),
        None,
        "application/json",
        "{}",
    );
    assert!(r_team_ok.starts_with("HTTP/1.1 200"));

    // Matching `groups` fallback claim is accepted.
    let group_ok = sign_hs256(
        &secret,
        &json!({
            "iss": "https://auth.example",
            "aud": "knox-gw",
            "exp": future,
            "sub": "carol",
            "org": "acme",
            "scope": "knox:read",
            "groups": ["security"]
        }),
    )
    .unwrap();
    let r_group_ok = send_raw(
        addr,
        "/mcp",
        Some(&format!("Bearer {group_ok}")),
        None,
        "application/json",
        "{}",
    );
    assert!(r_group_ok.starts_with("HTTP/1.1 200"));

    // Non-matching team claim is rejected with 401 and WWW-Authenticate challenge.
    let team_bad = sign_hs256(
        &secret,
        &json!({
            "iss": "https://auth.example",
            "aud": "knox-gw",
            "exp": future,
            "sub": "eve",
            "org": "acme",
            "scope": "knox:read",
            "teams": ["sales"]
        }),
    )
    .unwrap();
    let r_team_bad = send_raw(
        addr,
        "/mcp",
        Some(&format!("Bearer {team_bad}")),
        None,
        "application/json",
        "{}",
    );
    assert!(r_team_bad.starts_with("HTTP/1.1 401"));
    assert!(r_team_bad.contains(
        r#"WWW-Authenticate: Bearer resource_metadata="https://knox.example.com/.well-known/oauth-protected-resource""#
    ));

    // JWT omitting both `teams` and `groups` is rejected when allow-list is configured.
    let no_team = sign_hs256(
        &secret,
        &json!({
            "iss": "https://auth.example",
            "aud": "knox-gw",
            "exp": future,
            "sub": "dan",
            "org": "acme",
            "scope": "knox:read"
        }),
    )
    .unwrap();
    let r_no_team = send_raw(
        addr,
        "/mcp",
        Some(&format!("Bearer {no_team}")),
        None,
        "application/json",
        "{}",
    );
    assert!(r_no_team.starts_with("HTTP/1.1 401"));

    running.stop();
}
