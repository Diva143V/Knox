use std::fs;
use std::path::Path;
use std::process::Command;

use knox::commands::review::{index_readiness, review_changes};
use knox::core::ids::{ActionId, ProjectId};
use knox::core::types::KnoxAction;
use knox::git::review::ReviewMode;
use knox::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};
use knox::storage::store::{GuardrailCheck, KnoxStore, WriteBatch};
use serde_json::{Value, json};

fn git(root: &Path, args: &[&str]) {
    let output = Command::new("git")
        .current_dir(root)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn run_review(store: &dyn KnoxStore, root: &Path, mode: ReviewMode, strict: bool) -> Value {
    serde_json::to_value(
        review_changes(
            store,
            root,
            mode,
            GuardrailCheck {
                strict,
                ..Default::default()
            },
        )
        .unwrap(),
    )
    .unwrap()
}

#[test]
fn staged_and_worktree_review_distinguish_violations_and_incomplete_evidence() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path().join("demo");
    fs::create_dir(&root).unwrap();
    git(&root, &["init", "-q"]);
    fs::write(root.join("lib.rs"), "pub fn count() -> u32 { 1 }\n").unwrap();
    git(&root, &["add", "lib.rs"]);
    git(
        &root,
        &[
            "-c",
            "user.name=Knox",
            "-c",
            "user.email=knox@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "base",
        ],
    );
    let store = RelateAdapter::open(RelateConfig::new(
        fixture.path().join("db"),
        OpenMode::ReadWrite,
    ))
    .unwrap();
    assert_eq!(
        run_review(&store, &root, ReviewMode::Staged, true)["status"],
        "no_changes"
    );
    assert!(
        review_changes(
            &store,
            fixture.path(),
            ReviewMode::Staged,
            GuardrailCheck::default()
        )
        .is_err()
    );

    fs::write(root.join("lib.rs"), "pub fn count() -> u32 { 2 }\n").unwrap();
    git(&root, &["add", "lib.rs"]);
    let missing = run_review(&store, &root, ReviewMode::Staged, true);
    assert_eq!(missing["status"], "incomplete");
    assert_eq!(missing["strict_failed"], true);
    assert_eq!(missing["files"][0]["coverage"], "missing");

    knox::commands::import::scan_code_repo(&store, &root, "demo", &Default::default(), false)
        .unwrap();
    let readiness = serde_json::to_value(index_readiness(&store, &root).unwrap()).unwrap();
    assert_eq!(readiness["files_indexed_at_head"], 1);
    assert_eq!(
        run_review(&store, &root, ReviewMode::Staged, true)["status"],
        "clear"
    );

    let receipt = store
        .record_batch(WriteBatch {
            project_id: Some(ProjectId::from("demo")),
            actor: "alice".into(),
            actions: vec![KnoxAction {
                id: ActionId::from("guardrail-test"),
                actor: "alice".into(),
                action_type: "guardrail".into(),
                summary: "Changes to this entry point require review".into(),
                files: vec!["lib.rs".into()],
                ..Default::default()
            }],
            ..Default::default()
        })
        .unwrap();
    assert_eq!(receipt.committed_ids.len(), 1, "{receipt:?}");
    let advisory = run_review(&store, &root, ReviewMode::Staged, false);
    assert_eq!(advisory["status"], "violations");
    assert_eq!(advisory["strict_failed"], false);
    assert_eq!(
        advisory["guardrails"]["violations"][0]["id"],
        "guardrail-test"
    );
    assert_eq!(
        run_review(&store, &root, ReviewMode::Staged, true)["strict_failed"],
        true
    );

    fs::write(root.join("lib.rs"), "pub fn count() -> u32 { 3 }\n").unwrap();
    fs::write(root.join("new.rs"), "fn untracked() {}\n").unwrap();
    let worktree = run_review(&store, &root, ReviewMode::Worktree, true);
    assert_eq!(worktree["status"], "incomplete");
    assert_eq!(worktree["strict_failed"], true);
    assert_eq!(worktree["files"][0]["coverage"], "stale");
    assert_eq!(worktree["files"][1]["path"], "new.rs");
    assert_eq!(
        worktree["guardrails"]["violations"][0]["id"],
        "guardrail-test"
    );
    assert_eq!(
        run_review(&store, &root, ReviewMode::Staged, false)["files"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(store.query_actions(&Default::default()).unwrap().len(), 1);

    fs::remove_file(root.join("new.rs")).unwrap();
    git(&root, &["mv", "-f", "lib.rs", "renamed.rs"]);
    let renamed = run_review(&store, &root, ReviewMode::Staged, true);
    assert_eq!(
        renamed["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|file| file["path"].clone())
            .collect::<Vec<_>>(),
        [json!("lib.rs"), json!("renamed.rs")]
    );
}
