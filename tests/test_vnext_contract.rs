use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use chrono::Utc;
use knox::commands::import::{HookDebounceGuard, import_graphify_file};
use knox::commands::profile_sync::{
    export_shared_decisions_jsonl, import_shared_decisions_jsonl, migrate_sqlite_to_relate,
};
use knox::core::ids::{ActionId, SessionId};
use knox::core::ledger::{InMemoryLedger, TokenLedger};
use knox::core::profile::{ProfileId, ProfilePaths};
use knox::core::telemetry::SpanWriter;
use knox::core::types::KnoxAction;
use knox::kernel::{INSUFFICIENT_GRAPH_EVIDENCE, KnoxKernel};
use knox::storage::db::KnoxDb;
use knox::storage::fake_store::FakeStore;
use knox::storage::nodes::insert_action;
use knox::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};
use knox::storage::store::{
    CodeDelta, CodeFileNode, CodeSymbolNode, ContextScope, KnoxStore, Provenance, TraceAnchor,
    TraceOpts, WriteBatch,
};

fn run_store_contract(store: &dyn KnoxStore) {
    let session_id = SessionId::from("s-contract");
    store.start_session(&session_id, "alice", None).unwrap();
    let receipt = store
        .record_batch(WriteBatch {
            project_id: None,
            session_id: Some(session_id.clone()),
            actor: "alice".to_string(),
            actions: vec![
                KnoxAction {
                    id: ActionId::from("a-dec-1"),
                    actor: "alice".to_string(),
                    action_type: "decision".to_string(),
                    summary: "Adopt Parquet directory store".to_string(),
                    timestamp: Utc::now(),
                    ..Default::default()
                },
                KnoxAction {
                    id: ActionId::from("a-noise-1"),
                    actor: "alice".to_string(),
                    action_type: "observation".to_string(),
                    summary: "read_file src/lib.rs".to_string(),
                    timestamp: Utc::now(),
                    ..Default::default()
                },
            ],
        })
        .unwrap();

    assert_eq!(receipt.committed_ids.len(), 1);
    assert_eq!(receipt.skipped_noise, 1);

    let ctx = store
        .read_context(
            ContextScope {
                query: Some("Parquet".to_string()),
                ..ContextScope::default()
            },
            800,
        )
        .unwrap();
    assert!(ctx.markdown.contains("Parquet"));

    let handoff = store.close_session(&session_id, 800).unwrap();
    assert!(handoff.markdown.contains("Adopt Parquet"));

    let health = store.health().unwrap();
    assert!(health.total_actions >= 1);
}

#[test]
fn test_knox_store_contract_fake_and_relate() {
    let fake = FakeStore::new();
    run_store_contract(&fake);

    let dir = tempfile::tempdir().unwrap();
    let relate = RelateAdapter::open(RelateConfig::new(dir.path(), OpenMode::ReadWrite)).unwrap();
    run_store_contract(&relate);
}

#[test]
fn test_graphify_bridge_edges_and_soft_invalidation() {
    let dir = tempfile::tempdir().unwrap();
    let graph_path = dir.path().join("graph.json");
    std::fs::write(
        &graph_path,
        r#"{
            "nodes": [
                {"id": "src/config.rs", "type": "file", "community": "core"},
                {"id": "s1", "label": "parse_config", "type": "function", "file": "src/config.rs", "community": "core"},
                {"id": "s2", "label": "load_config_file", "type": "function", "file": "src/config.rs", "community": "core"}
            ],
            "links": [
                {"source": "src/main.rs::main", "target": "src/config.rs::parse_config", "relation": "calls", "confidence": "EXTRACTED"}
            ]
        }"#,
    )
    .unwrap();

    let store_dir = dir.path().join("store");
    let relate = RelateAdapter::open(RelateConfig::new(&store_dir, OpenMode::ReadWrite)).unwrap();
    let mut files = HashMap::new();
    files.insert("a-1".to_string(), vec!["src/config.rs".to_string()]);
    let mut syms = HashMap::new();
    syms.insert(
        "a-1".to_string(),
        vec!["parse_config".to_string(), "load_config".to_string()],
    );

    relate
        .record_with_links(
            WriteBatch {
                actor: "bob".to_string(),
                actions: vec![KnoxAction {
                    id: ActionId::from("a-1"),
                    actor: "bob".to_string(),
                    action_type: "decision".to_string(),
                    summary: "Validate config strictly".to_string(),
                    timestamp: Utc::now(),
                    ..Default::default()
                }],
                ..Default::default()
            },
            &files,
            &syms,
        )
        .unwrap();

    let receipt = import_graphify_file(&relate, &graph_path, "knox", &HashSet::new()).unwrap();
    assert!(receipt.bridge_edges_extracted >= 2);
    assert!(receipt.bridge_edges_inferred >= 1);

    let trace = relate
        .trace(
            TraceAnchor::CodeSymbol {
                file_path: "src/config.rs".to_string(),
                symbol: "parse_config".to_string(),
            },
            TraceOpts::default(),
        )
        .unwrap();
    assert!(trace.markdown.contains("Validate config strictly"));

    let remove_receipt = relate
        .import_code_graph(CodeDelta {
            project: "knox".to_string(),
            source_cursor: None,
            files: vec![CodeFileNode {
                path: "src/config.rs".to_string(),
                subsystem: Some("core".to_string()),
                content_hash: None,
            }],
            symbols: vec![CodeSymbolNode {
                file_path: "src/config.rs".to_string(),
                name: "parse_config".to_string(),
                kind: "function".to_string(),
                subsystem: Some("core".to_string()),
            }],
            edges: Vec::new(),
            removed_keys: vec!["src/config.rs::load_config_file".to_string()],
        })
        .unwrap();
    assert_eq!(remove_receipt.soft_invalidated, 1);
    assert!(relate.is_closed("src/config.rs::load_config_file").unwrap());
    let _ = Provenance::Extracted;
}

#[test]
fn test_hook_debounce_shared_jsonl_and_migration_parity() {
    let dir = tempfile::tempdir().unwrap();
    let lock_path = dir.path().join(".knox").join("hook.lock");
    let first = HookDebounceGuard::try_acquire(&lock_path, Duration::from_secs(5)).unwrap();
    assert!(first.is_some());
    let second = HookDebounceGuard::try_acquire(&lock_path, Duration::from_secs(5)).unwrap();
    assert!(second.is_none());
    drop(first);
    let after_drop = HookDebounceGuard::try_acquire(&lock_path, Duration::from_secs(5)).unwrap();
    assert!(after_drop.is_none());

    let db_path = dir.path().join("knox.db");
    let db = KnoxDb::open(&db_path).unwrap();
    let dec = KnoxAction {
        id: ActionId::from("mig-1"),
        actor: "carol".to_string(),
        action_type: "decision".to_string(),
        summary: "Keep local binary pure Rust".to_string(),
        timestamp: Utc::now(),
        ..Default::default()
    };
    let noise = KnoxAction {
        id: ActionId::from("mig-noise"),
        actor: "carol".to_string(),
        action_type: "observation".to_string(),
        summary: "read_file src/main.rs".to_string(),
        timestamp: Utc::now(),
        ..Default::default()
    };
    insert_action(&db, &dec).unwrap();
    insert_action(&db, &noise).unwrap();
    drop(db);

    let profile = ProfilePaths::resolve_under(
        dir.path().join("profiles"),
        ProfileId::sanitize("mig-test"),
        None,
    );
    let report = migrate_sqlite_to_relate(&db_path, &profile).unwrap();
    assert_eq!(report.sqlite_actions, 2);
    assert_eq!(report.relate_actions, 1);
    assert_eq!(report.skipped_noise, 1);
    assert!(report.backup_created);

    let exported = export_shared_decisions_jsonl(dir.path(), &[dec]).unwrap();
    assert_eq!(exported, 1);
    let fake = FakeStore::new();
    let imported = import_shared_decisions_jsonl(dir.path(), &fake, "carol").unwrap();
    assert_eq!(imported, 1);
}

#[test]
fn test_kernel_telemetry_and_ledger_end_to_end() {
    let dir = tempfile::tempdir().unwrap();
    let store = Arc::new(FakeStore::new());
    let ledger = Arc::new(InMemoryLedger::new());
    let span_writer = SpanWriter::new(dir.path().join("spans.jsonl"));
    let kernel = KnoxKernel::new(store, ledger.clone(), "repo-1", false)
        .with_span_writer(span_writer.clone())
        .with_schema_tax(150);

    let ans = kernel.ask("unknown arch question", false).unwrap();
    assert_eq!(ans.answer, INSUFFICIENT_GRAPH_EVIDENCE);

    let summary = ledger.summary().unwrap();
    assert_eq!(summary.total_calls, 1);
    assert_eq!(summary.total_schema_tax, 150);
    assert!(summary.net_tokens_saved_est < 0);

    let spans = span_writer.read_all().unwrap();
    assert_eq!(spans.len(), 1);
    assert_eq!(spans[0].tool, "knox_ask");
}

#[test]
fn test_broker_four_concurrent_writers_and_follow_readers() {
    use knox::broker::BrokerResponse;
    use knox::broker::BrokeredRelateStore;
    use knox::broker::client::BrokerClient;
    use knox::broker::daemon::BrokerDaemon;

    let dir = tempfile::tempdir().unwrap();
    let paths = ProfilePaths::resolve_under(
        dir.path().to_path_buf(),
        ProfileId::sanitize("four-proc-stress"),
        None,
    );
    let daemon = BrokerDaemon::open(paths.clone(), Some(Duration::from_secs(30))).unwrap();
    let server_handle = std::thread::spawn(move || daemon.serve().unwrap());

    for _ in 0..50 {
        if paths.broker_state_path.exists() {
            break;
        }
        std::thread::sleep(Duration::from_millis(20));
    }

    let roles = ["desktop", "mcp", "cli", "git-hook"];
    let mut workers = Vec::new();
    for (idx, role) in roles.iter().enumerate() {
        let p = paths.clone();
        let role_name = (*role).to_string();
        workers.push(std::thread::spawn(move || {
            let store = BrokeredRelateStore::open_without_spawn(p).unwrap();
            for j in 0..3 {
                let receipt = store
                    .record_batch(WriteBatch {
                        actor: role_name.clone(),
                        actions: vec![KnoxAction {
                            id: ActionId::from(format!("act-{idx}-{j}")),
                            actor: role_name.clone(),
                            action_type: "decision".to_string(),
                            summary: format!("Concurrent broker write {role_name} #{j}"),
                            ..Default::default()
                        }],
                        ..Default::default()
                    })
                    .unwrap();
                assert_eq!(receipt.committed_ids.len(), 1);
                // Follow reader reads are lock-free and may lag writes by the 50ms WAL poll interval.
                let _health = store.health().unwrap();
            }
            store
                .import_code_graph(CodeDelta {
                    project: "stress".to_string(),
                    files: vec![CodeFileNode {
                        path: format!("src/{role_name}.rs"),
                        subsystem: Some("core".to_string()),
                        content_hash: None,
                    }],
                    ..Default::default()
                })
                .unwrap();
        }));
    }

    for w in workers {
        w.join().unwrap();
    }

    let reader = BrokeredRelateStore::open_without_spawn(paths.clone()).unwrap();
    let mut ctx = reader.read_context(ContextScope::default(), 8000).unwrap();
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    while ctx.actions.len() < 12 && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(25));
        ctx = reader.read_context(ContextScope::default(), 8000).unwrap();
    }
    assert_eq!(ctx.actions.len(), 12);

    let _reclaimed = BrokerClient::connect(&paths).unwrap().compact().unwrap();
    assert!(matches!(
        BrokerClient::connect(&paths).unwrap().shutdown().unwrap(),
        BrokerResponse::ShuttingDown
    ));
    server_handle.join().unwrap();
}
