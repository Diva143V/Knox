use std::sync::Arc;

use chrono::Utc;
use knox::core::budget::DEFAULT_TRACE_BUDGET;
use knox::core::ids::ActionId;
use knox::core::ledger::InMemoryLedger;
use knox::core::types::KnoxAction;
use knox::kernel::KnoxKernel;
use knox::storage::fake_store::FakeStore;
use knox::storage::store::{
    CodeDelta, CodeEdge, CodeFileNode, CodeSymbolNode, ContextScope, KnoxStore, Provenance,
    TraceAnchor, TraceOpts, WriteBatch,
};
use serde::Serialize;

#[derive(Debug, Serialize)]
struct ArmMetrics {
    arm: &'static str,
    schema_tax: usize,
    write_tax: usize,
    kg_read_tokens: usize,
    file_read_tokens: usize,
    output_tokens: usize,
    total_tokens: usize,
}

#[derive(Debug, Serialize)]
struct TaskResult {
    id: &'static str,
    category: &'static str,
    arm_a_no_knox: ArmMetrics,
    arm_b_flat_knox: ArmMetrics,
    arm_c_lean_graph: ArmMetrics,
}

fn task_fixtures() -> Vec<(&'static str, &'static str, usize, usize)> {
    vec![
        ("T01", "bug_root_cause", 6, 1800),
        ("T02", "bug_root_cause", 5, 1600),
        ("T03", "bug_root_cause", 7, 1500),
        ("T04", "refactor_blast_radius", 8, 2200),
        ("T05", "refactor_blast_radius", 6, 2000),
        ("T06", "refactor_blast_radius", 9, 1700),
        ("T07", "refactor_blast_radius", 5, 1900),
        ("T08", "adr_guardrail", 4, 1400),
        ("T09", "adr_guardrail", 5, 1600),
        ("T10", "short_single_file_edit", 1, 250),
    ]
}

#[test]
fn test_three_arm_ab_token_benchmark() {
    let store = Arc::new(FakeStore::new());
    let ledger = Arc::new(InMemoryLedger::new());
    let kernel =
        KnoxKernel::new(store.clone(), ledger.clone(), "bench", false).with_schema_tax(850);

    let root = KnoxAction {
        id: ActionId::from("a-root"),
        actor: "architect".to_string(),
        action_type: "decision".to_string(),
        summary: "Isolate storage behind KnoxStore trait".to_string(),
        timestamp: Utc::now(),
        ..Default::default()
    };
    let child = KnoxAction {
        id: ActionId::from("a-child"),
        actor: "agent".to_string(),
        action_type: "guardrail".to_string(),
        summary: "Never leak SQLite conn outside storage".to_string(),
        parent_action_id: Some(ActionId::from("a-root")),
        timestamp: Utc::now(),
        ..Default::default()
    };
    store.link_action_file(&root.id, "src/storage/store.rs");
    store.link_action_symbol(&root.id, "KnoxStore");
    store.link_action_file(&child.id, "src/storage/db.rs");

    kernel
        .record(WriteBatch {
            actor: "bench".to_string(),
            actions: vec![root, child],
            ..Default::default()
        })
        .unwrap();

    store
        .import_code_graph(CodeDelta {
            project: "knox".to_string(),
            source_cursor: Some("bench".to_string()),
            files: vec![
                CodeFileNode {
                    path: "src/storage/store.rs".to_string(),
                    subsystem: Some("storage".to_string()),
                },
                CodeFileNode {
                    path: "src/storage/db.rs".to_string(),
                    subsystem: Some("storage".to_string()),
                },
            ],
            symbols: vec![CodeSymbolNode {
                file_path: "src/storage/store.rs".to_string(),
                name: "KnoxStore".to_string(),
                kind: "trait".to_string(),
                subsystem: Some("storage".to_string()),
            }],
            edges: vec![CodeEdge {
                from_key: "src/storage/store.rs::KnoxStore".to_string(),
                to_key: "src/storage/db.rs".to_string(),
                edge_type: "CALLS".to_string(),
                provenance: Provenance::Extracted,
            }],
            removed_keys: Vec::new(),
        })
        .unwrap();

    let mut results = Vec::new();
    for (id, category, files_touched, avg_file_tokens) in task_fixtures() {
        let arm_a_file = files_touched * avg_file_tokens;
        let arm_a = ArmMetrics {
            arm: "A_no_knox",
            schema_tax: 0,
            write_tax: 0,
            kg_read_tokens: 0,
            file_read_tokens: arm_a_file,
            output_tokens: 350,
            total_tokens: arm_a_file + 350,
        };

        let ctx = kernel
            .context(
                ContextScope {
                    query: Some("KnoxStore".to_string()),
                    ..ContextScope::default()
                },
                2400,
            )
            .unwrap();
        let arm_b_file = (files_touched.saturating_sub(1)) * avg_file_tokens;
        let arm_b_kg = ctx.budget_used + 400;
        let arm_b = ArmMetrics {
            arm: "B_flat_knox",
            schema_tax: 850,
            write_tax: 120,
            kg_read_tokens: arm_b_kg,
            file_read_tokens: arm_b_file,
            output_tokens: 300,
            total_tokens: 850 + 120 + arm_b_kg + arm_b_file + 300,
        };

        let trace = kernel
            .trace(
                TraceAnchor::CodeSymbol {
                    file_path: "src/storage/store.rs".to_string(),
                    symbol: "KnoxStore".to_string(),
                },
                TraceOpts {
                    budget: DEFAULT_TRACE_BUDGET,
                    depth: 3,
                    ..TraceOpts::default()
                },
            )
            .unwrap();
        assert!(trace.budget_used <= DEFAULT_TRACE_BUDGET);
        let arm_c_file = avg_file_tokens;
        let arm_c = ArmMetrics {
            arm: "C_lean_graph",
            schema_tax: 850,
            write_tax: 0,
            kg_read_tokens: trace.budget_used,
            file_read_tokens: arm_c_file,
            output_tokens: 280,
            total_tokens: 850 + trace.budget_used + arm_c_file + 280,
        };

        if category == "short_single_file_edit" {
            assert!(arm_a.total_tokens < arm_c.total_tokens);
        } else {
            assert!(arm_c.total_tokens < arm_a.total_tokens);
        }

        results.push(TaskResult {
            id,
            category,
            arm_a_no_knox: arm_a,
            arm_b_flat_knox: arm_b,
            arm_c_lean_graph: arm_c,
        });
    }

    assert_eq!(results.len(), 10);
    let json = serde_json::to_string_pretty(&results).unwrap();
    let _ = std::fs::create_dir_all("audits");
    std::fs::write("audits/token_benchmark_baseline.json", json).unwrap();
}
