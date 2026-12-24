//! Integration tests for Knox CLI command business logic.

use std::fs;
use std::path::PathBuf;
use tempfile::tempdir;

use knox::commands::*;
use knox::core::config::KnoxConfig;
use knox::storage::db::KnoxDb;

#[test]
fn test_command_init_flow_and_idempotency() {
    let dir = tempdir().unwrap();
    let project_dir = dir.path().join("demo-project");
    fs::create_dir_all(&project_dir).unwrap();

    let db_path = dir.path().join("knox_global.db");
    let config = KnoxConfig {
        kg_path: db_path,
        session_timeout: std::time::Duration::from_secs(1800),
        global_mode: true,
        transcript_path: None,
        ..Default::default()
    };

    // 1. First init creates knox.md
    cmd_init(&project_dir, &config).unwrap();
    let knox_md = project_dir.join("knox.md");
    assert!(knox_md.exists());

    let content_first = fs::read_to_string(&knox_md).unwrap();
    assert!(content_first.contains("<!-- knox:config"));
    assert!(content_first.contains("project_id:"));
    assert!(content_first.contains("MANDATORY PROTOCOL"));

    // 2. Second init is idempotent and preserves project_id
    cmd_init(&project_dir, &config).unwrap();
    let content_second = fs::read_to_string(&knox_md).unwrap();
    assert_eq!(content_first, content_second);
}

#[test]
fn test_command_ingest_and_status_and_query_flow() {
    let db = KnoxDb::open_memory().unwrap();
    let fixture_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("fixtures")
        .join("transcript_antigravity.jsonl");

    // 1. Ingest fixture
    let ingest_report = cmd_ingest(&fixture_path, &db, false).unwrap();
    assert_eq!(ingest_report.actions_imported, 6);
    assert_eq!(ingest_report.files_touched, 2);
    assert_eq!(ingest_report.sessions_created, 1);

    // 2. Status check
    let status_report = cmd_status(&db).unwrap();
    assert_eq!(status_report.total_actions, 6);
    assert_eq!(status_report.total_sessions, 1);
    assert_eq!(*status_report.actions_by_actor.get("human").unwrap(), 2);
    assert_eq!(
        *status_report.actions_by_actor.get("antigravity").unwrap(),
        4
    );
    assert_eq!(*status_report.actions_by_type.get("plan").unwrap(), 2);
    assert_eq!(*status_report.actions_by_type.get("write").unwrap(), 2);
    assert_eq!(*status_report.actions_by_type.get("debug").unwrap(), 2);

    let status_text = format_status_report(&status_report);
    assert!(status_text.contains("Total Actions:     6"));

    // 3. Query by file
    let query_file = cmd_query("src/parser.rs", &db, None, None, None, None).unwrap();
    assert!(!query_file.results.is_empty());
    assert!(
        query_file
            .results
            .iter()
            .all(|action| action.files.contains(&"src/parser.rs".to_string()))
    );

    // 4. Query by keyword
    let query_kw = cmd_query("parser", &db, None, None, None, None).unwrap();
    assert!(!query_kw.results.is_empty());

    // 5. Query by actor prefix
    let query_actor = cmd_query("actor:human", &db, None, None, None, None).unwrap();
    assert_eq!(query_actor.results.len(), 2);

    // 6. Query formatting
    let table = format_query_results_table(&query_file);
    assert!(table.contains("src/parser.rs"));

    let json_output = format_query_results_json(&query_file).unwrap();
    assert!(json_output.contains("\"total_count\":"));
}

#[test]
fn test_command_hook_management() {
    let dir = tempdir().unwrap();
    let git_dir = dir.path().join(".git");
    fs::create_dir_all(&git_dir).unwrap();

    cmd_hook_install(dir.path()).unwrap();
    let hook_path = git_dir.join("hooks").join("pre-commit");
    assert!(hook_path.exists());

    cmd_hook_uninstall(dir.path()).unwrap();
    assert!(!hook_path.exists());
}

fn setup_temp_git_repo(path: &std::path::Path) {
    use std::process::Command;
    let _ = Command::new("git")
        .args(["init"])
        .current_dir(path)
        .output();
    let _ = Command::new("git")
        .args(["config", "user.name", "Test"])
        .current_dir(path)
        .output();
    let _ = Command::new("git")
        .args(["config", "user.email", "test@example.com"])
        .current_dir(path)
        .output();
    fs::write(path.join("init.txt"), "hello").unwrap();
    let _ = Command::new("git")
        .args(["add", "init.txt"])
        .current_dir(path)
        .output();
    let _ = Command::new("git")
        .args(["commit", "-m", "init"])
        .current_dir(path)
        .output();
}

fn verify_human_edit_detected(path: &std::path::Path, db: &KnoxDb) {
    fs::write(path.join("human_edit.txt"), "modifications").unwrap();
    let _ = std::process::Command::new("git")
        .args(["add", "human_edit.txt"])
        .current_dir(path)
        .output();

    let report1 = cmd_scan(path, db).unwrap();
    assert_eq!(report1.human_edits_detected, 1);
    assert_eq!(report1.actions_recorded, 1);

    let query_human = cmd_query("human_edit.txt", db, None, None, None, None).unwrap();
    assert_eq!(query_human.results[0].actor, "human");
    assert_eq!(query_human.results[0].action_type, "human_write");

    let _ = std::process::Command::new("git")
        .args(["commit", "-m", "commit human edit"])
        .current_dir(path)
        .output();
}

fn verify_recent_ai_edit_skipped(path: &std::path::Path, db: &KnoxDb) {
    use chrono::Utc;
    use knox::core::ids::ActionId;
    use knox::core::types::KnoxAction;

    let ai_action = KnoxAction {
        id: ActionId::new(),
        actor: "gemini".to_string(),
        action_type: "write".to_string(),
        summary: "AI generated code".to_string(),
        files: vec!["ai_file.txt".to_string()],
        tags: vec![],
        confidence: None,
        is_current: true,
        timestamp: Utc::now(),
        session_id: None,
        parent_action_id: None,
        supersedes: None,
        ..Default::default()
    };
    knox::storage::nodes::insert_action(db, &ai_action).unwrap();

    fs::write(path.join("ai_file.txt"), "ai code").unwrap();
    let _ = std::process::Command::new("git")
        .args(["add", "ai_file.txt"])
        .current_dir(path)
        .output();

    let report2 = cmd_scan(path, db).unwrap();
    assert_eq!(report2.human_edits_detected, 0);
    assert_eq!(report2.actions_recorded, 0);
}

#[test]
fn test_command_scan_records_human_edit_and_skips_recent_ai() {
    let dir = tempdir().unwrap();
    setup_temp_git_repo(dir.path());
    let db = KnoxDb::open_memory().unwrap();

    verify_human_edit_detected(dir.path(), &db);
    verify_recent_ai_edit_skipped(dir.path(), &db);
}

#[test]
fn test_command_ask_and_check_cli_dispatch() {
    use chrono::Utc;
    use knox::cli::args::{AskArgs, CheckArgs};
    use knox::cli::dispatch::{handle_ask, handle_check};
    use knox::core::ids::{ActionId, ProjectId};
    use knox::core::types::{KnoxAction, Project};
    use knox::storage::nodes::{insert_action, insert_project};

    let db = KnoxDb::open_memory().unwrap();

    let project = Project {
        id: ProjectId::new(),
        name: "cli-test".to_string(),
        path: "/workspace/cli-test".to_string(),
        remote: None,
        created_at: Utc::now(),
    };
    let proj_id = insert_project(&db, &project).unwrap();

    let action = KnoxAction {
        id: ActionId::new(),
        actor: "lead-dev".to_string(),
        project_id: Some(proj_id.clone()),
        action_type: "decide".to_string(),
        summary: "Mandate SQLite WAL for embedded local storage".to_string(),
        rationale: Some("Eliminates external database dependencies".to_string()),
        rejected_alternatives: vec!["PostgreSQL daemon in background".to_string()],
        files: vec!["src/db.rs".to_string()],
        timestamp: Utc::now(),
        is_current: true,
        ..Default::default()
    };
    insert_action(&db, &action).unwrap();

    // 1. Test check command dispatch with violation
    let check_args = CheckArgs {
        staged: false,
        worktree: false,
        files: vec!["src/db.rs".to_string()],
        intent: Some("Spin up PostgreSQL daemon in background for persistence".to_string()),
        project: Some("cli-test".to_string()),
        budget: 600,
        strict: false,
        json: true,
    };
    let check_res = handle_check(check_args, &db);
    assert!(check_res.is_ok(), "handle_check should succeed");

    // 2. Test check command dispatch with passing intent
    let check_pass_args = CheckArgs {
        staged: false,
        worktree: false,
        files: vec!["src/db.rs".to_string()],
        intent: Some("Configure rusqlite connection pooling".to_string()),
        project: Some("cli-test".to_string()),
        budget: 600,
        strict: false,
        json: false,
    };
    assert!(handle_check(check_pass_args, &db).is_ok());

    // 3. Test ask command dispatch
    let ask_args = AskArgs {
        question: "What storage engine was mandated?".to_string(),
        project: Some("cli-test".to_string()),
        file: Some("src/db.rs".to_string()),
        strict: true,
        json: false,
    };
    let ask_res = handle_ask(ask_args, &db);
    assert!(ask_res.is_ok(), "handle_ask should succeed");

    // 4. Test trace command dispatch (both ancestors and descendants)
    let child_action = KnoxAction {
        id: ActionId::new(),
        project_id: Some(knox::core::ids::ProjectId::from("cli-test")),
        actor: "human".to_string(),
        action_type: "write".to_string(),
        summary: "Initialize rusqlite schema".to_string(),
        parent_action_id: Some(action.id.clone()),
        files: vec!["src/schema.rs".to_string()],
        timestamp: Utc::now(),
        is_current: true,
        ..Default::default()
    };
    insert_action(&db, &child_action).unwrap();

    // Ancestor trace from child
    let trace_anc_args = knox::cli::args::TraceArgs {
        from: Some(child_action.id.to_string()),
        to: None,
        file: None,
        depth: 10,
        max_nodes: 200,
        direction: "ancestors".to_string(),
        budget: 800,
        json: true,
    };
    assert!(knox::cli::dispatch::handle_trace(trace_anc_args, &db).is_ok());

    // Descendant (impact) trace from root
    let trace_desc_args = knox::cli::args::TraceArgs {
        from: Some(action.id.to_string()),
        to: None,
        file: None,
        depth: 10,
        max_nodes: 200,
        direction: "descendants".to_string(),
        budget: 800,
        json: false,
    };
    assert!(knox::cli::dispatch::handle_trace(trace_desc_args, &db).is_ok());
}

#[test]
fn test_query_flags_scoped() {
    let db = KnoxDb::open_memory().unwrap();
    let proj_a = knox::core::types::Project {
        id: knox::core::ids::ProjectId("proj_a".to_string()),
        name: "Project A".to_string(),
        path: "d:/dummy/proj_a".to_string(),
        remote: None,
        created_at: chrono::Utc::now(),
    };
    let proj_b = knox::core::types::Project {
        id: knox::core::ids::ProjectId("proj_b".to_string()),
        name: "Project B".to_string(),
        path: "d:/dummy/proj_b".to_string(),
        remote: None,
        created_at: chrono::Utc::now(),
    };
    knox::storage::nodes::insert_project(&db, &proj_a).unwrap();
    knox::storage::nodes::insert_project(&db, &proj_b).unwrap();

    let act_a = knox::core::types::KnoxAction {
        id: knox::core::ids::ActionId::new(),
        actor: "antigravity".to_string(),
        action_type: "write".to_string(),
        summary: "Query test in project A".to_string(),
        files: vec!["file_a.rs".to_string()],
        tags: vec![],
        confidence: None,
        timestamp: chrono::Utc::now(),
        project_id: Some(knox::core::ids::ProjectId("proj_a".to_string())),
        is_current: true,
        ..Default::default()
    };
    let act_b = knox::core::types::KnoxAction {
        id: knox::core::ids::ActionId::new(),
        actor: "antigravity".to_string(),
        action_type: "write".to_string(),
        summary: "Query test in project B".to_string(),
        files: vec!["file_b.rs".to_string()],
        tags: vec![],
        confidence: None,
        timestamp: chrono::Utc::now(),
        project_id: Some(knox::core::ids::ProjectId("proj_b".to_string())),
        is_current: true,
        ..Default::default()
    };
    knox::storage::nodes::insert_action(&db, &act_a).unwrap();
    knox::storage::nodes::insert_action(&db, &act_b).unwrap();

    // Query scoped to proj_a
    let res_a = cmd_query(
        "Query test",
        &db,
        None,
        Some("proj_a".to_string()),
        None,
        Some(10),
    )
    .unwrap();
    assert_eq!(res_a.results.len(), 1);
    assert_eq!(res_a.results[0].id, act_a.id);

    // Query scoped to file_b.rs
    let res_b = cmd_query(
        "Query test",
        &db,
        None,
        None,
        Some("file_b.rs".to_string()),
        Some(10),
    )
    .unwrap();
    assert_eq!(res_b.results.len(), 1);
    assert_eq!(res_b.results[0].id, act_b.id);
}

#[test]
fn test_retention_sweeps_prune_tables() {
    let db = KnoxDb::open_memory().unwrap();

    let old_date = (chrono::Utc::now() - chrono::Duration::days(100)).to_rfc3339();
    let recent_date = (chrono::Utc::now() - chrono::Duration::days(2)).to_rfc3339();

    db.with_tx(|conn| {
        // 1. Idempotency keys
        conn.execute(
            "INSERT INTO idempotency_keys (key, payload_hash, response_json, created_at)
             VALUES ('old_key', 'h1', '{}', ?1), ('new_key', 'h2', '{}', ?2)",
            rusqlite::params![old_date, recent_date],
        )?;

        // 2. Edge rejections
        conn.execute(
            "INSERT INTO edge_rejections (id, ts, project_id, from_id, to_id, attempted_type, reason)
             VALUES ('old_rej', ?1, 'p', 'f', 't', 'invalid', 'bad'), ('new_rej', ?2, 'p', 'f', 't', 'invalid', 'bad')",
            rusqlite::params![old_date, recent_date],
        )?;
        Ok(())
    }).unwrap();

    // Run doctor which invokes all retention sweeps
    let doc_report = knox::commands::doctor::cmd_doctor(&db, None).unwrap();
    assert_eq!(doc_report.integrity_check, "ok");

    // Verify old rows pruned and recent rows preserved
    let idemp_count: i64 = db
        .with_tx(|conn| {
            let count =
                conn.query_row("SELECT COUNT(*) FROM idempotency_keys", [], |r| r.get(0))?;
            Ok(count)
        })
        .unwrap();
    assert_eq!(idemp_count, 1, "Only recent idempotency key should survive");

    let edge_count: i64 = db
        .with_tx(|conn| {
            let count = conn.query_row("SELECT COUNT(*) FROM edge_rejections", [], |r| r.get(0))?;
            Ok(count)
        })
        .unwrap();
    assert_eq!(edge_count, 1, "Only recent edge rejection should survive");
}
