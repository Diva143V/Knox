use knox::core::ids::{ActionId, ProjectId, SessionId};
use knox::core::types::{KnoxAction, QueryFilter};
use knox::storage::db::KnoxDb;
use knox::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};
use knox::storage::sqlite_adapter::SqliteAdapter;
use knox::storage::store::{ContextScope, GuardrailCheck, KnoxStore, WriteBatch};

fn sample_action(
    id: &str,
    project: &str,
    actor: &str,
    action_type: &str,
    summary: &str,
    files: &[&str],
    symbols: &[&str],
) -> KnoxAction {
    KnoxAction {
        id: ActionId::from(id),
        project_id: Some(ProjectId::from(project)),
        session_id: Some(SessionId::from("sess-1")),
        actor: actor.to_string(),
        action_type: action_type.to_string(),
        summary: summary.to_string(),
        files: files.iter().map(|s| s.to_string()).collect(),
        symbols: symbols.iter().map(|s| s.to_string()).collect(),
        ..Default::default()
    }
}

fn seed_batch() -> WriteBatch {
    WriteBatch {
        project_id: Some(ProjectId::from("proj-a")),
        session_id: Some(SessionId::from("sess-1")),
        actor: "alice".to_string(),
        actions: vec![
            sample_action(
                "a1",
                "proj-a",
                "alice",
                "decision",
                "Use Argon2id for hashing",
                &["src/auth.rs"],
                &["hash_token"],
            ),
            sample_action(
                "a2",
                "proj-a",
                "bob",
                "guardrail",
                "Never store raw tokens",
                &["src/auth.rs"],
                &["store_token"],
            ),
            sample_action(
                "b1",
                "proj-b",
                "carol",
                "decision",
                "Use Argon2id in other project",
                &["src/auth.rs"],
                &["hash_token"],
            ),
        ],
    }
}

fn assert_shared_read_contract(store: &dyn KnoxStore) {
    let receipt = store.record_batch(seed_batch()).expect("record batch");
    assert_eq!(receipt.committed_ids.len(), 3);

    let fetched = store
        .get_action(&ActionId::from("a1"))
        .expect("get_action")
        .expect("a1 exists");
    assert_eq!(fetched.summary, "Use Argon2id for hashing");

    let queried = store
        .query_actions(&QueryFilter {
            project: Some("proj-a".to_string()),
            actor: Some("bob".to_string()),
            current_only: true,
            limit: 10,
            ..Default::default()
        })
        .expect("query_actions");
    assert_eq!(queried.len(), 1);
    assert_eq!(queried[0].id.0, "a2");
}

fn seed_sqlite_fk(sqlite: &SqliteAdapter) {
    sqlite
        .with_db(|db| {
            db.with_tx(|conn| {
                conn.execute(
                    "INSERT OR IGNORE INTO projects (id, name, path, created_at) VALUES ('proj-a', 'Project A', '/tmp/proj-a', '2026-01-01T00:00:00Z')",
                    [],
                )?;
                conn.execute(
                    "INSERT OR IGNORE INTO projects (id, name, path, created_at) VALUES ('proj-b', 'Project B', '/tmp/proj-b', '2026-01-01T00:00:00Z')",
                    [],
                )?;
                conn.execute(
                    "INSERT OR IGNORE INTO sessions (id, actor, project_id, started_at, is_open) VALUES ('sess-1', 'alice', 'proj-a', '2026-01-01T00:00:00Z', 1)",
                    [],
                )?;
                Ok(())
            })
        })
        .expect("seed sqlite foreign keys");
}

#[test]
fn parity_relate_and_sqlite_share_core_contract() {
    let dir = tempfile::tempdir().expect("tempdir");
    let relate = RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::ReadWrite))
        .expect("open relate");
    assert_shared_read_contract(&relate);

    let sqlite_db = KnoxDb::open_memory().expect("open sqlite memory");
    let sqlite = SqliteAdapter::new(sqlite_db);
    seed_sqlite_fk(&sqlite);
    assert_shared_read_contract(&sqlite);

    let fake = knox::storage::fake_store::FakeStore::new();
    let fake_receipt = fake.record_batch(seed_batch()).expect("fake record_batch");
    assert_eq!(fake_receipt.committed_ids.len(), 3);
    let fake_ctx = fake
        .read_context(
            ContextScope {
                project: Some("proj-a".to_string()),
                query: Some("argon2id".to_string()),
                ..Default::default()
            },
            1000,
        )
        .expect("fake read_context");
    assert!(!fake_ctx.actions.is_empty());

    let ctx_a = relate
        .read_context(
            ContextScope {
                project: Some("proj-a".to_string()),
                query: Some("argon2id".to_string()),
                ..Default::default()
            },
            1000,
        )
        .expect("read context proj-a");
    assert_eq!(ctx_a.actions.len(), 1);
    assert_eq!(ctx_a.actions[0].id.0, "a1");
    assert_eq!(ctx_a.actions[0].actor, "alice");

    let page1 = relate
        .read_context(
            ContextScope {
                project: Some("proj-a".to_string()),
                ..Default::default()
            },
            1,
        )
        .expect("page1");
    assert_eq!(page1.actions.len(), 1);
    assert!(page1.truncated);
    assert_eq!(page1.next_cursor.as_deref(), Some("1"));

    let page2 = relate
        .read_context(
            ContextScope {
                project: Some("proj-a".to_string()),
                cursor: page1.next_cursor,
                ..Default::default()
            },
            1000,
        )
        .expect("page2");
    assert_eq!(page2.actions.len(), 1);
    assert_ne!(page1.actions[0].id, page2.actions[0].id);

    let g_proj_b = relate
        .check_guardrails(GuardrailCheck {
            project: Some("proj-b".to_string()),
            files: vec!["src/auth.rs".to_string()],
            ..Default::default()
        })
        .expect("guardrails proj-b");
    assert!(g_proj_b.passed);

    let g_sym_a = relate
        .check_guardrails(GuardrailCheck {
            project: Some("proj-a".to_string()),
            symbols: vec!["store_token".to_string()],
            strict: true,
            ..Default::default()
        })
        .expect("guardrails symbol");
    assert!(!g_sym_a.passed);
    assert_eq!(g_sym_a.violations.len(), 1);

    let missing = relate.supersede(&ActionId::from("a1"), &ActionId::from("nonexistent"));
    assert!(missing.is_err());

    KnoxStore::supersede(&relate, &ActionId::from("a1"), &ActionId::from("b1"))
        .expect("valid supersede");

    let mut updated = relate
        .get_action(&ActionId::from("b1"))
        .expect("get b1")
        .expect("b1 exists");
    updated.summary = "Updated decision summary".to_string();
    relate.update_action(&updated).expect("update_action");
    assert_eq!(
        relate.get_action(&ActionId::from("b1")).unwrap().unwrap().summary,
        "Updated decision summary"
    );

    relate
        .start_session(
            &SessionId::from("sess-2"),
            "alice",
            Some(&ProjectId::from("proj-a")),
        )
        .expect("start_session");
    assert!(!relate.list_sessions(10).expect("list_sessions").is_empty());

    relate
        .upsert_project(&knox::core::types::Project {
            id: ProjectId::from("proj-a"),
            name: "Project A".to_string(),
            path: "/tmp/proj-a".to_string(),
            remote: None,
            created_at: chrono::Utc::now(),
        })
        .expect("upsert_project");
    assert_eq!(relate.list_projects().expect("list_projects").len(), 1);
    assert!(!relate.get_project_egress("proj-a").expect("default egress"));
    relate
        .set_project_egress("proj-a", true)
        .expect("enable egress");
    assert!(relate.get_project_egress("proj-a").expect("enabled egress"));
    assert!(!sqlite.get_project_egress("proj-a").expect("sqlite default egress"));
    sqlite
        .set_project_egress("proj-a", true)
        .expect("sqlite enable egress");
    assert!(sqlite.get_project_egress("proj-a").expect("sqlite enabled egress"));

    assert!(relate
        .link_actions(&ActionId::from("a2"), &ActionId::from("a2"), "CAUSES")
        .is_err());
    assert!(relate
        .link_actions(&ActionId::from("a2"), &ActionId::from("missing"), "CAUSES")
        .is_err());
    relate
        .link_actions(&ActionId::from("a2"), &ActionId::from("b1"), "CAUSES")
        .expect("link_actions");

    assert!(relate.integrity_check().expect("relate integrity"));
    assert!(sqlite.integrity_check().expect("sqlite integrity"));

    assert!(relate.end_session(&SessionId::from("missing-session")).is_err());
    let closed_sess = relate
        .end_session(&SessionId::from("sess-2"))
        .expect("end_session relate");
    assert!(!closed_sess.is_open);
    assert!(closed_sess.ended_at.is_some());

    assert!(!relate.resolve_doubt(&ActionId::from("missing-doubt"), "n/a").unwrap());
    assert!(!sqlite.resolve_doubt(&ActionId::from("missing-doubt"), "n/a").unwrap());
    let resolved = relate
        .resolve_doubt(&ActionId::from("a2"), "Resolved via parity test")
        .expect("resolve_doubt relate");
    assert!(resolved);
    let a2 = relate
        .get_action(&ActionId::from("a2"))
        .expect("get a2")
        .expect("a2 exists");
    assert_eq!(a2.is_resolved, Some(true));

    assert!(relate.get_action_deltas(&ActionId::from("a1")).is_ok());
    assert!(sqlite.get_action_deltas(&ActionId::from("a1")).is_ok());

    assert_idempotency_and_embedding_contract(&relate);

    let status_r = knox::commands::cmd_status_store(&relate).expect("status relate");
    let status_s = knox::commands::cmd_status_store(&sqlite).expect("status sqlite");
    assert_eq!(status_r.total_actions, status_s.total_actions);

    let qr_r = knox::commands::cmd_query_actions_store(
        &relate,
        &knox::commands::QueryActionsParams {
            project: Some("proj-a".to_string()),
            actor: Some("bob".to_string()),
            current_only: Some(true),
            limit: Some(10),
            ..Default::default()
        },
    )
    .expect("query_actions_store relate");
    let qr_s = knox::commands::cmd_query_actions_store(
        &sqlite,
        &knox::commands::QueryActionsParams {
            project: Some("proj-a".to_string()),
            actor: Some("bob".to_string()),
            current_only: Some(true),
            limit: Some(10),
            ..Default::default()
        },
    )
    .expect("query_actions_store sqlite");
    assert_eq!(qr_r.results.len(), 1);
    assert_eq!(qr_s.results.len(), 1);
    assert_eq!(qr_r.results[0].id, qr_s.results[0].id);
}

fn assert_idempotency_and_embedding_contract(store: &dyn KnoxStore) {
    assert_eq!(
        store.check_idempotency("idem-parity-1").expect("check miss"),
        None
    );
    store
        .record_idempotency("idem-parity-1", "hash-abc", r#"{"ok":true}"#)
        .expect("record idempotency");
    assert_eq!(
        store.check_idempotency("idem-parity-1").expect("check hit"),
        Some(r#"{"ok":true}"#.to_string())
    );

    store
        .put_embedding(&ActionId::from("a1"), &[1.0, 0.0, 0.0])
        .expect("put_embedding a1");
    store
        .put_embedding(&ActionId::from("a2"), &[0.0, 1.0, 0.0])
        .expect("put_embedding a2");

    let hits = store
        .vector_search(&[1.0, 0.0, 0.0], 2)
        .expect("vector_search");
    assert!(!hits.is_empty());
    assert_eq!(hits[0].0.0, "a1");
    assert!(hits[0].1 > 0.99);

    assert!(store.vector_search(&[1.0, 0.0], 2).is_err());
}

#[test]
fn parity_brokered_relate_store_shares_contract() {
    let dir = tempfile::tempdir().expect("tempdir");
    let profile = knox::core::profile::ProfilePaths::resolve_under(
        dir.path().join("profiles"),
        knox::core::profile::ProfileId::sanitize("broker-parity"),
        None,
    );
    profile.ensure_dirs().expect("ensure dirs");

    let daemon_paths = profile.clone();
    let handle = std::thread::spawn(move || {
        let daemon = knox::broker::daemon::BrokerDaemon::open(
            daemon_paths,
            Some(std::time::Duration::from_secs(30)),
        )
        .expect("open daemon");
        let _ = daemon.serve();
    });

    for _ in 0..100 {
        if profile.broker_state_path.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(
        profile.broker_state_path.exists(),
        "broker state file did not appear"
    );

    let brokered = knox::broker::BrokeredRelateStore::open_without_spawn(profile.clone())
        .expect("open brokered store");

    let receipt = brokered.record_batch(seed_batch()).expect("record batch");
    assert_eq!(receipt.committed_ids.len(), 3);

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        if brokered
            .get_action(&ActionId::from("a1"))
            .expect("get_action")
            .is_some()
        {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "OpenMode::Follow did not observe brokered write within 2s"
        );
        std::thread::sleep(std::time::Duration::from_millis(25));
    }

    let queried = brokered
        .query_actions(&QueryFilter {
            project: Some("proj-a".to_string()),
            actor: Some("bob".to_string()),
            current_only: true,
            limit: 10,
            ..Default::default()
        })
        .expect("query_actions");
    assert_eq!(queried.len(), 1);
    assert_eq!(queried[0].id.0, "a2");

    assert_eq!(
        brokered
            .check_idempotency("idem-parity-1")
            .expect("check miss"),
        None
    );
    brokered
        .record_idempotency("idem-parity-1", "hash-abc", r#"{"ok":true}"#)
        .expect("record idempotency");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    loop {
        if let Some(hit) = brokered
            .check_idempotency("idem-parity-1")
            .expect("check hit")
        {
            assert_eq!(hit, r#"{"ok":true}"#);
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "OpenMode::Follow did not observe idempotency write within 2s"
        );
        std::thread::sleep(std::time::Duration::from_millis(25));
    }

    brokered
        .put_embedding(&ActionId::from("a1"), &[1.0, 0.0, 0.0])
        .expect("put_embedding a1");
    brokered
        .put_embedding(&ActionId::from("a2"), &[0.0, 1.0, 0.0])
        .expect("put_embedding a2");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
    let hits = loop {
        let h = brokered
            .vector_search(&[1.0, 0.0, 0.0], 2)
            .expect("vector_search");
        if h.len() >= 2 && h[0].0.0 == "a1" {
            break h;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "OpenMode::Follow did not observe embedding writes within 2s"
        );
        std::thread::sleep(std::time::Duration::from_millis(25));
    };
    assert!(hits[0].1 > 0.99);
    assert!(brokered.vector_search(&[1.0, 0.0], 2).is_err());

    let ctx = brokered
        .read_context(
            ContextScope {
                project: Some("proj-a".to_string()),
                query: Some("argon2id".to_string()),
                ..Default::default()
            },
            1000,
        )
        .expect("brokered read_context");
    assert_eq!(ctx.actions.len(), 1);
    assert_eq!(ctx.actions[0].id.0, "a1");

    let client =
        knox::broker::client::BrokerClient::connect(&profile).expect("connect for shutdown");
    let _ = client.shutdown();
    let _ = handle.join();
}

#[test]
fn migrate_sqlite_to_relate_is_idempotent_and_preserves_parity() {
    let dir = tempfile::tempdir().expect("tempdir");
    let sqlite_path = dir.path().join("knox.db");
    let db = KnoxDb::open(&sqlite_path).expect("open sqlite");
    let sqlite = SqliteAdapter::new(db);
    seed_sqlite_fk(&sqlite);
    let receipt = sqlite.record_batch(seed_batch()).expect("seed sqlite");
    assert_eq!(receipt.committed_ids.len(), 3);
    drop(sqlite);

    let profile = knox::core::profile::ProfilePaths::resolve_under(
        dir.path().join("profiles"),
        knox::core::profile::ProfileId::sanitize("mig-test"),
        None,
    );

    let first = knox::commands::profile_sync::migrate_sqlite_to_relate(&sqlite_path, &profile)
        .expect("first migrate");
    assert!(first.parity_ok);
    assert_eq!(first.sqlite_actions, 3);
    assert_eq!(first.relate_total_after, 3);
    assert!(first.backup_created);

    let second = knox::commands::profile_sync::migrate_sqlite_to_relate(&sqlite_path, &profile)
        .expect("second migrate");
    assert!(second.parity_ok);
    assert_eq!(second.relate_total_after, 3);

    let relate = RelateAdapter::open(RelateConfig::new(&profile.store_dir, OpenMode::Follow))
        .expect("open migrated relate");
    let fetched = relate
        .get_action(&ActionId::from("a1"))
        .expect("get a1")
        .expect("a1 exists");
    assert_eq!(fetched.summary, "Use Argon2id for hashing");
}
