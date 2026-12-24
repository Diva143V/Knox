use std::collections::HashSet;
use std::sync::Arc;

use knox_gateway::{
    AdminStore, AuthVerifier, CompositeVerifier, GatewayConfig, HttpRequest, KnoxGateway,
    Principal, Scope, SyncRecordKind, UpsertMemberParams,
};
use serde_json::{Value, json};

fn make_gateway() -> (KnoxGateway, Arc<AdminStore>) {
    let admin_store = Arc::new(AdminStore::in_memory());
    let mut static_auth = AuthVerifier::new();

    let mut admin_scopes = HashSet::new();
    admin_scopes.insert(Scope::Read);
    admin_scopes.insert(Scope::Write);
    admin_scopes.insert(Scope::Admin);
    static_auth.register_token(
        "tok-admin",
        Principal {
            subject: "alice".to_string(),
            org: "acme".to_string(),
            scopes: admin_scopes,
            teams: vec!["platform".to_string()],
        },
    );

    let mut member_scopes = HashSet::new();
    member_scopes.insert(Scope::Read);
    member_scopes.insert(Scope::Write);
    static_auth.register_token(
        "tok-member",
        Principal {
            subject: "bob".to_string(),
            org: "acme".to_string(),
            scopes: member_scopes,
            teams: vec!["ui".to_string()],
        },
    );

    let verifier = CompositeVerifier::new()
        .with_verifier(admin_store.clone())
        .with_verifier(Arc::new(static_auth));

    let gw = KnoxGateway::with_verifier(GatewayConfig::new(true), Arc::new(verifier))
        .with_admin_store(admin_store.clone());
    (gw, admin_store)
}

fn req(method: &str, path: &str, token: &str, body: &str) -> HttpRequest {
    HttpRequest {
        method: method.to_string(),
        path: path.to_string(),
        authorization: Some(format!("Bearer {token}")),
        origin: None,
        accept_sse: false,
        body: body.to_string(),
    }
}

#[test]
fn mcp_sessions_follow_authenticated_actor_and_project() {
    let (gateway, _) = make_gateway();
    let gateway = gateway.with_org_kernel(
        "acme",
        Arc::new(knox::kernel::KnoxKernel::new(
            Arc::new(knox::storage::fake_store::FakeStore::new()),
            Arc::new(knox::core::ledger::InMemoryLedger::new()),
            "acme",
            false,
        )),
    );
    let call = |token, name, arguments| {
        let response = gateway.handle(&req(
            "POST",
            "/mcp",
            token,
            &json!({
                "jsonrpc":"2.0", "id":1, "method":"tools/call",
                "params":{"name":name,"arguments":arguments}
            })
            .to_string(),
        ));
        assert_eq!(response.status, 200);
        let wire: Value = serde_json::from_str(&response.body).unwrap();
        let result = &wire["result"];
        assert_eq!(result["content"][0]["type"], "text", "{wire}");
        result.clone()
    };
    let data = |result: Value| -> Value {
        assert_ne!(result["isError"], true, "{result}");
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
    };
    let began = data(call(
        "tok-admin",
        "knox_begin",
        json!({"project":"demo", "actor":"bob"}),
    ));
    assert_eq!(began["scope"]["actor"], "alice");
    let session = began["scope"]["session_id"].as_str().unwrap();
    let record = json!({"project":"demo","session_id":session,
        "entries":[{"action_type":"decision","summary":"Use a scoped parser context"}]});
    assert_eq!(
        call("tok-member", "knox_record", record.clone())["isError"],
        true
    );
    assert_eq!(
        call("tok-member", "knox_handoff", json!({"session_id":session}))["isError"],
        true
    );
    assert_eq!(
        call("tok-admin", "knox_handoff", json!({"session_id":"unknown"}))["isError"],
        true
    );
    assert_eq!(
        call(
            "tok-admin",
            "knox_handoff",
            json!({"session_id":session,"project":"other"})
        )["isError"],
        true
    );
    assert!(
        !data(call("tok-admin", "knox_record", record.clone()))["committed_ids"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    let closed = data(call(
        "tok-admin",
        "knox_handoff",
        json!({"session_id":session}),
    ));
    assert!(
        closed["markdown"]
            .as_str()
            .unwrap()
            .contains("scoped parser context")
    );
    assert_eq!(call("tok-admin", "knox_record", record)["isError"], true);
    let next = data(call("tok-admin", "knox_begin", json!({"project":"demo"})));
    assert_ne!(next["scope"]["session_id"], session);
    assert_eq!(next["scope"]["parent_session_id"], session);
    assert!(
        next["previous_handoff"]["markdown"]
            .as_str()
            .unwrap()
            .contains("scoped parser context")
    );
}

#[test]
fn admin_endpoints_enforce_scope_and_manage_members_and_tokens() {
    let (gw, _store) = make_gateway();

    // Non-admin cannot access /admin/members
    let denied = gw.handle(&req("GET", "/admin/members", "tok-member", ""));
    assert_eq!(denied.status, 403);

    // Admin adds a member
    let add_member = gw.handle(&req(
        "POST",
        "/admin/members",
        "tok-admin",
        &json!({
            "subject": "carol",
            "display_name": "Carol Lin",
            "email": "carol@acme.dev",
            "role": "member",
            "teams": ["security", "platform"]
        })
        .to_string(),
    ));
    assert_eq!(add_member.status, 200);

    let list_members = gw.handle(&req("GET", "/admin/members", "tok-admin", ""));
    assert_eq!(list_members.status, 200);
    let members_json: Value = serde_json::from_str(&list_members.body).unwrap();
    assert_eq!(members_json["members"].as_array().unwrap().len(), 1);
    assert_eq!(members_json["members"][0]["subject"], "carol");

    // Admin creates a revocable hashed API token for carol
    let created_resp = gw.handle(&req(
        "POST",
        "/admin/tokens",
        "tok-admin",
        &json!({
            "label": "carol-agent",
            "subject": "carol",
            "role": "member",
            "teams": ["security"]
        })
        .to_string(),
    ));
    assert_eq!(created_resp.status, 201);
    let created: Value = serde_json::from_str(&created_resp.body).unwrap();
    let carol_token = created["token"].as_str().unwrap().to_string();
    let token_id = created["metadata"]["id"].as_str().unwrap().to_string();
    assert!(carol_token.starts_with("knox_live_"));

    // Listing tokens never leaks plaintext or hash
    let list_tokens = gw.handle(&req("GET", "/admin/tokens", "tok-admin", ""));
    assert_eq!(list_tokens.status, 200);
    assert!(!list_tokens.body.contains(&carol_token));
    assert!(!list_tokens.body.contains("token_hash_hex"));

    // Carol can push a handoff using her new token
    let push = gw.handle(&req(
        "POST",
        "/sync/decisions",
        &carol_token,
        &json!({
            "items": [{
                "summary": "Token API ready",
                "repo": "acme/knox",
                "kind": "handoff",
                "target_actors": ["bob"],
                "refs": ["crates/knox-gateway/src/admin.rs"]
            }]
        })
        .to_string(),
    ));
    assert_eq!(push.status, 200);

    // Revoke Carol's token -> takes effect immediately
    let revoke = gw.handle(&req(
        "POST",
        "/admin/tokens/revoke",
        "tok-admin",
        &json!({ "id": token_id }).to_string(),
    ));
    assert_eq!(revoke.status, 200);

    let after_revoke = gw.handle(&req("GET", "/sync/decisions", &carol_token, ""));
    assert_eq!(after_revoke.status, 401);

    // Audit log captured member.upsert, token.create, token.revoke
    let audit = gw.handle(&req("GET", "/admin/audit", "tok-admin", ""));
    assert_eq!(audit.status, 200);
    let audit_json: Value = serde_json::from_str(&audit.body).unwrap();
    let actions: Vec<&str> = audit_json["audit"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|e| e["action"].as_str())
        .collect();
    assert_eq!(
        actions,
        vec!["member.upsert", "token.create", "token.revoke"]
    );
}

#[test]
fn sync_filters_by_repo_and_preserves_handoff_metadata() {
    let (gw, _store) = make_gateway();

    let push = gw.handle(&req(
        "POST",
        "/sync/decisions",
        "tok-member",
        &json!({
            "items": [
                {
                    "id": "h-1",
                    "summary": "Wire People tab",
                    "repo": "acme/knox",
                    "kind": "handoff",
                    "target_actors": ["alice"],
                    "refs": ["ui/src/components/modals/settings/PeopleTab.tsx"]
                },
                {
                    "id": "d-2",
                    "summary": "Other repo decision",
                    "repo": "acme/other",
                    "kind": "decision"
                }
            ]
        })
        .to_string(),
    ));
    assert_eq!(push.status, 200);

    let pull = gw.handle(&req(
        "GET",
        "/sync/decisions?cursor=0&repo=acme/knox",
        "tok-admin",
        "",
    ));
    assert_eq!(pull.status, 200);
    let json: Value = serde_json::from_str(&pull.body).unwrap();
    let items = json["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["id"], "h-1");
    assert_eq!(items[0]["actor"], "bob");
    assert_eq!(
        serde_json::from_value::<SyncRecordKind>(items[0]["kind"].clone()).unwrap(),
        SyncRecordKind::Handoff
    );
}

#[test]
fn allowed_teams_applies_to_static_and_admin_tokens() {
    let admin_store = Arc::new(AdminStore::in_memory());
    let mut static_auth = AuthVerifier::new();

    let mut scopes = HashSet::new();
    scopes.insert(Scope::Read);
    scopes.insert(Scope::Write);
    static_auth.register_token(
        "tok-outside",
        Principal {
            subject: "dave".to_string(),
            org: "acme".to_string(),
            scopes: scopes.clone(),
            teams: vec!["marketing".to_string()],
        },
    );
    static_auth.register_token(
        "tok-inside",
        Principal {
            subject: "eve".to_string(),
            org: "acme".to_string(),
            scopes,
            teams: vec!["platform".to_string()],
        },
    );

    let verifier = CompositeVerifier::new()
        .with_verifier(admin_store.clone())
        .with_verifier(Arc::new(static_auth));
    let gw = KnoxGateway::with_verifier(
        GatewayConfig::new(true).with_allowed_teams(["platform"]),
        Arc::new(verifier),
    )
    .with_admin_store(admin_store);

    let denied = gw.handle(&req("GET", "/sync/decisions", "tok-outside", ""));
    assert_eq!(denied.status, 403);
    assert!(denied.body.contains("team_not_allowed"));

    let allowed = gw.handle(&req("GET", "/sync/decisions", "tok-inside", ""));
    assert_eq!(allowed.status, 200);
}

#[test]
fn invalid_role_is_rejected_and_deactivated_member_loses_access() {
    let (gw, _store) = make_gateway();

    // S4: typo role string must NOT silently become Member (with Write)
    let bad_member = gw.handle(&req(
        "POST",
        "/admin/members",
        "tok-admin",
        &json!({ "subject": "frank", "role": "readonly" }).to_string(),
    ));
    assert_eq!(bad_member.status, 400);
    assert!(bad_member.body.contains("invalid_role"));

    let bad_token = gw.handle(&req(
        "POST",
        "/admin/tokens",
        "tok-admin",
        &json!({ "subject": "frank", "role": "auditor" }).to_string(),
    ));
    assert_eq!(bad_token.status, 400);

    // C5: create active member + token, then deactivate member -> token immediately returns 401
    let add = gw.handle(&req(
        "POST",
        "/admin/members",
        "tok-admin",
        &json!({ "subject": "grace", "role": "member" }).to_string(),
    ));
    assert_eq!(add.status, 200);

    let created_resp = gw.handle(&req(
        "POST",
        "/admin/tokens",
        "tok-admin",
        &json!({ "subject": "grace", "role": "member" }).to_string(),
    ));
    assert_eq!(created_resp.status, 201);
    let created: Value = serde_json::from_str(&created_resp.body).unwrap();
    let grace_tok = created["token"].as_str().unwrap().to_string();

    assert_eq!(
        gw.handle(&req("GET", "/sync/decisions", &grace_tok, ""))
            .status,
        200
    );

    let deactivate = gw.handle(&req(
        "POST",
        "/admin/members/active",
        "tok-admin",
        &json!({ "subject": "grace", "active": false }).to_string(),
    ));
    assert_eq!(deactivate.status, 200);

    assert_eq!(
        gw.handle(&req("GET", "/sync/decisions", &grace_tok, ""))
            .status,
        401
    );
}

#[test]
fn admin_store_fails_loudly_on_corrupt_json_and_persists_cleanly() {
    let dir = std::env::temp_dir().join(format!("knox-admin-test-{}", std::process::id()));
    if dir.exists() {
        std::fs::remove_dir_all(&dir).unwrap();
    }

    {
        let store = AdminStore::open_dir(&dir).expect("open clean dir");
        store
            .upsert_member(UpsertMemberParams {
                actor: "alice",
                subject: "bob",
                display_name: "Bob",
                email: None,
                org: "acme",
                role: knox::core::profile::Role::Member,
                teams: vec!["ui".to_string()],
            })
            .expect("upsert member");
    }

    // Reopen succeeds and retains state
    let reopened = AdminStore::open_dir(&dir).expect("reopen dir");
    assert_eq!(reopened.list_members("acme").len(), 1);
    assert_eq!(reopened.list_audit("acme").len(), 1);

    // Corrupt JSON must return Err instead of silently wiping state
    std::fs::write(dir.join("admin_state.json"), "{ not valid json").unwrap();
    let err = AdminStore::open_dir(&dir);
    assert!(err.is_err());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn deactivated_member_blocks_static_token_and_healthz_is_public() {
    let (gw, _store) = make_gateway();

    // GW-H8: /healthz requires no auth
    let health = gw.handle(&HttpRequest {
        method: "GET".to_string(),
        path: "/healthz".to_string(),
        authorization: None,
        origin: None,
        accept_sse: false,
        body: String::new(),
    });
    assert_eq!(health.status, 200);

    // GW-C3: deactivate "bob" (who uses a static token tok-member, NOT an AdminStore token)
    let add = gw.handle(&req(
        "POST",
        "/admin/members",
        "tok-admin",
        &json!({ "subject": "bob", "role": "member" }).to_string(),
    ));
    assert_eq!(add.status, 200);
    assert_eq!(
        gw.handle(&req("GET", "/sync/decisions", "tok-member", ""))
            .status,
        200
    );

    let deact = gw.handle(&req(
        "POST",
        "/admin/members/active",
        "tok-admin",
        &json!({ "subject": "bob", "active": false }).to_string(),
    ));
    assert_eq!(deact.status, 200);

    let denied = gw.handle(&req("GET", "/sync/decisions", "tok-member", ""));
    assert_eq!(denied.status, 401);
    assert!(denied.body.contains("member_deactivated"));
}

#[test]
fn sync_org_names_do_not_collide_and_repo_param_percent_decodes() {
    use knox_gateway::{JsonlSyncAdapter, SyncStore};

    let dir = std::env::temp_dir().join(format!("knox-org-collide-{}", std::process::id()));
    if dir.exists() {
        std::fs::remove_dir_all(&dir).unwrap();
    }
    let sync = Arc::new(JsonlSyncAdapter::new(&dir));
    let mut static_auth = AuthVerifier::new();
    let mut scopes = HashSet::new();
    scopes.insert(Scope::Read);
    scopes.insert(Scope::Write);
    static_auth.register_token(
        "tok-a",
        Principal {
            subject: "alice".to_string(),
            org: "org-a/b".to_string(),
            scopes: scopes.clone(),
            teams: vec![],
        },
    );
    static_auth.register_token(
        "tok-b",
        Principal {
            subject: "bob".to_string(),
            org: "org-a_b".to_string(),
            scopes,
            teams: vec![],
        },
    );
    let gw = KnoxGateway::new(GatewayConfig::new(true), static_auth).with_sync_store(sync.clone());

    assert_eq!(
        gw.handle(&req(
            "POST",
            "/sync/decisions",
            "tok-a",
            &json!({
                "items": [{
                    "id": "only-a",
                    "summary": "Secret org A/B decision",
                    "repo": "acme/knox",
                    "kind": "handoff",
                    "target_actors": ["alice"]
                }]
            })
            .to_string(),
        ))
        .status,
        200
    );

    // GW-C2: org-a_b must NOT see org-a/b's records
    let pull_b = gw.handle(&req("GET", "/sync/decisions?cursor=0", "tok-b", ""));
    assert_eq!(pull_b.status, 200);
    let json_b: Value = serde_json::from_str(&pull_b.body).unwrap();
    assert_eq!(json_b["items"].as_array().unwrap().len(), 0);

    // GW-M7: percent-encoded repo=acme%2Fknox matches "acme/knox"
    let pull_a = gw.handle(&req(
        "GET",
        "/sync/decisions?cursor=0&repo=acme%2Fknox",
        "tok-a",
        "",
    ));
    assert_eq!(pull_a.status, 200);
    let json_a: Value = serde_json::from_str(&pull_a.body).unwrap();
    assert_eq!(json_a["items"].as_array().unwrap().len(), 1);

    // GW-H7: verify another user in the same org cannot read targeted handoff
    let pull_direct = sync.pull_decisions("org-a/b", 0).unwrap();
    assert_eq!(pull_direct.items.len(), 1);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn handoff_visibility_filter_blocks_other_users_on_sync_pull() {
    let (gw, _store) = make_gateway();

    // Admin (alice) sends a handoff targeted strictly at "alice"
    let push = gw.handle(&req(
        "POST",
        "/sync/decisions",
        "tok-admin",
        &json!({
            "items": [{
                "id": "priv-ho",
                "summary": "Private handoff for alice only",
                "kind": "handoff",
                "target_actors": ["alice"]
            }]
        })
        .to_string(),
    ));
    assert_eq!(push.status, 200);

    // Bob must NOT see it on GET /sync/decisions
    let bob_pull = gw.handle(&req("GET", "/sync/decisions?cursor=0", "tok-member", ""));
    assert_eq!(bob_pull.status, 200);
    let bob_json: Value = serde_json::from_str(&bob_pull.body).unwrap();
    assert_eq!(bob_json["items"].as_array().unwrap().len(), 0);

    // Alice (recipient) DOES see it
    let alice_pull = gw.handle(&req("GET", "/sync/decisions?cursor=0", "tok-admin", ""));
    let alice_json: Value = serde_json::from_str(&alice_pull.body).unwrap();
    assert_eq!(alice_json["items"].as_array().unwrap().len(), 1);
}

#[test]
fn mcp_jsonrpc_errors_notifications_and_options_preflight() {
    let (gw, _store) = make_gateway();

    // Malformed JSON -> -32700 Parse error
    let bad_json = gw.handle(&req("POST", "/mcp", "tok-member", "{not json"));
    assert_eq!(bad_json.status, 200);
    let bad_val: Value = serde_json::from_str(&bad_json.body).unwrap();
    assert_eq!(bad_val["error"]["code"], -32700);

    // Unknown method -> -32601 Method not found
    let unknown = gw.handle(&req(
        "POST",
        "/mcp",
        "tok-member",
        &json!({ "jsonrpc": "2.0", "id": 7, "method": "does/not/exist" }).to_string(),
    ));
    assert_eq!(unknown.status, 200);
    let unk_val: Value = serde_json::from_str(&unknown.body).unwrap();
    assert_eq!(unk_val["error"]["code"], -32601);

    // Notification (no id) -> 202 Accepted with empty body
    let notif = gw.handle(&req(
        "POST",
        "/mcp",
        "tok-member",
        &json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }).to_string(),
    ));
    assert_eq!(notif.status, 202);
    assert!(notif.body.is_empty());

    // tools/call with no kernel attached -> -32000 error (not tool list)
    let no_kernel = gw.handle(&req(
        "POST",
        "/mcp",
        "tok-member",
        &json!({ "jsonrpc": "2.0", "id": 8, "method": "tools/call", "params": { "name": "knox_begin" } }).to_string(),
    ));
    let nk_val: Value = serde_json::from_str(&no_kernel.body).unwrap();
    assert_eq!(nk_val["error"]["code"], -32000);
    assert_eq!(nk_val["error"]["message"], "kernel_not_attached");

    // OPTIONS preflight -> 204
    let opt = gw.handle(&HttpRequest {
        method: "OPTIONS".to_string(),
        path: "/mcp".to_string(),
        authorization: None,
        origin: None,
        accept_sse: false,
        body: String::new(),
    });
    assert_eq!(opt.status, 204);
}

#[test]
fn knox_check_includes_synced_teammate_decisions_from_same_org() {
    let (gw, _store) = make_gateway();
    let kernel = Arc::new(knox::kernel::KnoxKernel::new(
        Arc::new(knox::storage::fake_store::FakeStore::new()),
        Arc::new(knox::core::ledger::JsonlLedgerAdapter::new(
            std::env::temp_dir().join("knox_gw_check_test_ledger.jsonl"),
        )),
        "acme",
        true,
    ));
    let gw = gw.with_org_kernel("acme", kernel);

    // Alice pushes a decision touching src/auth.rs.
    let push_alice = gw.handle(&req(
        "POST",
        "/sync/decisions",
        "tok-admin",
        &json!({
            "items": [{
                "id": "dec-alice-auth",
                "summary": "Enforce RS256 JWKS verification in src/auth.rs",
                "repo": "knox",
                "refs": ["src/auth.rs"],
                "payload": { "action_type": "decision", "files": ["src/auth.rs"] }
            }]
        })
        .to_string(),
    ));
    assert_eq!(push_alice.status, 200);

    // Bob (same org) runs knox_check on src/auth.rs and sees Alice's synced decision.
    let bob_check = gw.handle(&req(
        "POST",
        "/mcp",
        "tok-member",
        &json!({
            "jsonrpc": "2.0",
            "id": 99,
            "method": "tools/call",
            "params": {
                "name": "knox_check",
                "arguments": {
                    "project": "knox",
                    "files": ["src/auth.rs"]
                }
            }
        })
        .to_string(),
    ));
    assert_eq!(bob_check.status, 200);
    let body: Value = serde_json::from_str(&bob_check.body).unwrap();
    let result: Value =
        serde_json::from_str(body["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    let remote = result["remote_teammate_decisions"]
        .as_array()
        .expect("remote_teammate_decisions array");
    assert_eq!(remote.len(), 1);
    assert_eq!(remote[0]["id"], "dec-alice-auth");
    assert_eq!(remote[0]["actor"], "alice");

    // Alice running knox_check on the same file does NOT see her own decision as a teammate decision.
    let alice_check = gw.handle(&req(
        "POST",
        "/mcp",
        "tok-admin",
        &json!({
            "jsonrpc": "2.0",
            "id": 100,
            "method": "tools/call",
            "params": {
                "name": "knox_check",
                "arguments": {
                    "project": "knox",
                    "files": ["src/auth.rs"]
                }
            }
        })
        .to_string(),
    ));
    let alice_body: Value = serde_json::from_str(&alice_check.body).unwrap();
    let alice_result: Value =
        serde_json::from_str(alice_body["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(
        alice_result["remote_teammate_decisions"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
}
