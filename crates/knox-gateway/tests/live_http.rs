use std::collections::HashSet;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::Arc;

use knox::core::ledger::InMemoryLedger;
use knox::kernel::KnoxKernel;
use knox::storage::fake_store::FakeStore;
use knox_gateway::{
    AuthVerifier, GatewayConfig, KnoxGateway, Principal, Scope, spawn_http_gateway,
};

fn send_raw(
    addr: std::net::SocketAddr,
    path: &str,
    auth: Option<&str>,
    origin: Option<&str>,
    accept: &str,
    body: &str,
) -> String {
    let mut stream = TcpStream::connect(addr).unwrap();
    let mut req = format!(
        "POST {path} HTTP/1.1\r\nHost: {addr}\r\nAccept: {accept}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n",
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
    assert!(
        r_ask
            .to_ascii_lowercase()
            .contains("content-type: text/event-stream")
    );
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
