//! Grounded local A/B token benchmark across 10 real engineering task fixtures.
//!
//! Compares three retrieval arms using real repository files, real MCP tool
//! schema JSON, and real `KnoxDb` + `cmd_context` / `cmd_trace` execution:
//! - **Arm A (No Knox):** reads every fixture file verbatim from disk (`bytes / 4`).
//! - **Arm B (Flat Knox):** `schema_tax` + in-band `write_tax` + `cmd_context`
//!   markdown output (`bytes / 4`).
//! - **Arm C (Lean Graph Traversal):** `schema_tax` + out-of-band `write_tax = 0`
//!   + `cmd_trace` markdown output capped at `DEFAULT_TRACE_BUDGET` (`bytes / 4`).
//!
//! Metrics that require a live LLM harness (`output_tokens`, `cached_tokens`,
//! `tool_round_trips`, `pass_rate`) are intentionally NOT fabricated here.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use chrono::Utc;
use knox::commands::context::{ContextParams, cmd_context};
use knox::commands::trace::{TraceParams, cmd_trace};
use knox::core::budget::{DEFAULT_CONTEXT_BUDGET, DEFAULT_TRACE_BUDGET};
use knox::core::ids::{ActionId, ProjectId};
use knox::core::types::{Edge, KnoxAction, Project};
use knox::mcp::tools::all_tools;
use knox::storage::db::KnoxDb;
use knox::storage::edges::insert_edge;
use knox::storage::nodes::{insert_action, insert_project};
use knox::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};
use knox::storage::store::{
    CodeDelta, CodeFileNode, KnoxStore, TraceAnchor, TraceOpts, WriteBatch,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const BENCH_PROJECT: &str = "knox-bench";
const FIXTURES_DIR: &str = "fixtures/tasks";
const EXPECTED_FIXTURE_COUNT: usize = 10;
const TRACE_OVERHEAD_ALLOWANCE: usize = 64;

#[derive(Debug, Deserialize)]
struct SeedDecision {
    id: String,
    action_type: String,
    actor: String,
    summary: String,
    rationale: String,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    symbols: Vec<String>,
    #[serde(default)]
    rejected_alternatives: Vec<String>,
    #[serde(default)]
    relation_type: Option<String>,
    #[serde(default)]
    related_to: Option<String>,
}

#[derive(Debug, Deserialize)]
struct TaskFixture {
    id: String,
    category: String,
    #[allow(dead_code)]
    title: String,
    #[allow(dead_code)]
    prompt: String,
    files: Vec<String>,
    #[allow(dead_code)]
    symbols: Vec<String>,
    target_query: String,
    #[serde(default)]
    writes_in_band: bool,
    seed_decisions: Vec<SeedDecision>,
}

#[derive(Debug, Serialize)]
struct TaskBenchRow {
    id: String,
    category: String,
    arm_a_file_tokens: usize,
    arm_b_schema_tax: usize,
    arm_b_write_tax: usize,
    arm_b_kg_tokens: usize,
    arm_b_hits: usize,
    arm_b_total: usize,
    arm_c_schema_tax: usize,
    arm_c_write_tax: usize,
    arm_c_kg_tokens: usize,
    arm_c_total: usize,
    arm_c_budget_capped: bool,
    arm_d_relate_schema_tax: usize,
    arm_d_relate_write_tax: usize,
    arm_d_relate_kg_tokens: usize,
    arm_d_relate_total: usize,
    arm_d_relate_budget_capped: bool,
}

fn load_fixtures() -> Vec<TaskFixture> {
    let dir = Path::new(FIXTURES_DIR);
    assert!(
        dir.is_dir(),
        "Fixtures directory missing: {}",
        dir.display()
    );

    let mut paths: Vec<_> = fs::read_dir(dir)
        .expect("read fixtures/tasks directory")
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|e| e.to_str()) == Some("json"))
        .collect();
    paths.sort();

    paths
        .into_iter()
        .map(|path| {
            let raw = fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("failed reading fixture {}: {e}", path.display()));
            serde_json::from_str::<TaskFixture>(&raw)
                .unwrap_or_else(|e| panic!("failed parsing fixture {}: {e}", path.display()))
        })
        .collect()
}

fn measure_schema_tax_tokens() -> usize {
    let tools = all_tools();
    let json = serde_json::to_string(&tools).expect("serialize MCP tools");
    json.len() / 4
}

fn seed_task_db(fixture: &TaskFixture) -> KnoxDb {
    let db = KnoxDb::open_memory().expect("open in-memory KnoxDb");
    let now = Utc::now();
    let project_id = ProjectId::from(BENCH_PROJECT);

    insert_project(
        &db,
        &Project {
            id: project_id.clone(),
            name: BENCH_PROJECT.to_string(),
            path: ".".to_string(),
            remote: None,
            created_at: now,
        },
    )
    .expect("insert benchmark project");

    for (idx, dec) in fixture.seed_decisions.iter().enumerate() {
        let action = KnoxAction {
            id: ActionId::from(dec.id.as_str()),
            actor: dec.actor.clone(),
            action_type: dec.action_type.clone(),
            summary: dec.summary.clone(),
            rationale: Some(dec.rationale.clone()),
            files: dec.files.clone(),
            symbols: dec.symbols.clone(),
            rejected_alternatives: dec.rejected_alternatives.clone(),
            tags: vec![fixture.id.clone(), fixture.category.clone()],
            is_current: true,
            project_id: Some(project_id.clone()),
            timestamp: now + chrono::Duration::seconds(idx as i64),
            ..Default::default()
        };
        insert_action(&db, &action).unwrap_or_else(|e| {
            panic!(
                "failed inserting seed decision {} for {}: {e}",
                dec.id, fixture.id
            )
        });
    }

    for (idx, dec) in fixture.seed_decisions.iter().enumerate() {
        if let (Some(edge_type), Some(target_id)) =
            (dec.relation_type.as_deref(), dec.related_to.as_deref())
        {
            let edge = Edge {
                id: format!("{}:{}:{}:{idx}", fixture.id, dec.id, target_id),
                from_action_id: ActionId::from(dec.id.as_str()),
                to_id: target_id.to_string(),
                edge_type: edge_type.to_string(),
                created_at: now + chrono::Duration::seconds(idx as i64),
                label: None,
                provenance: Some("fixture-seed".to_string()),
                note: None,
            };
            insert_edge(&db, &edge).unwrap_or_else(|e| {
                panic!(
                    "failed inserting edge {} -[{edge_type}]-> {} for {}: {e}",
                    dec.id, target_id, fixture.id
                )
            });
        }
    }

    db
}

fn seed_task_relate(fixture: &TaskFixture) -> (tempfile::TempDir, RelateAdapter) {
    let dir = tempfile::tempdir().expect("create temp dir for Relate benchmark store");
    let relate = RelateAdapter::open(RelateConfig::new(
        dir.path().join("relate_store"),
        OpenMode::ReadWrite,
    ))
    .expect("open RelateAdapter for benchmark");
    let now = Utc::now();
    let project_id = ProjectId::from(BENCH_PROJECT);

    let actions: Vec<KnoxAction> = fixture
        .seed_decisions
        .iter()
        .enumerate()
        .map(|(idx, dec)| KnoxAction {
            id: ActionId::from(dec.id.as_str()),
            actor: dec.actor.clone(),
            action_type: dec.action_type.clone(),
            summary: dec.summary.clone(),
            rationale: Some(dec.rationale.clone()),
            files: dec.files.clone(),
            symbols: dec.symbols.clone(),
            rejected_alternatives: dec.rejected_alternatives.clone(),
            tags: vec![fixture.id.clone(), fixture.category.clone()],
            is_current: true,
            project_id: Some(project_id.clone()),
            timestamp: now + chrono::Duration::seconds(idx as i64),
            ..Default::default()
        })
        .collect();

    relate
        .record_batch(WriteBatch {
            project_id: Some(project_id),
            actor: "bench".to_string(),
            actions,
            ..Default::default()
        })
        .expect("record seed decisions into RelateAdapter");

    let edges: Vec<(String, String, String)> = fixture
        .seed_decisions
        .iter()
        .filter_map(|dec| {
            let (Some(edge_type), Some(target_id)) =
                (dec.relation_type.as_deref(), dec.related_to.as_deref())
            else {
                return None;
            };
            Some((dec.id.clone(), target_id.to_string(), edge_type.to_string()))
        })
        .collect();
    if !edges.is_empty() {
        relate
            .record_migration_extras(edges, Vec::new(), Vec::new())
            .expect("record seed edges into RelateAdapter");
    }

    // Import fixture files into the Code Layer so DECIDED_ON bridge edges exist for FilePath trace.
    let files: Vec<CodeFileNode> = fixture
        .files
        .iter()
        .map(|path| CodeFileNode {
            path: path.clone(),
            subsystem: Some(fixture.category.clone()),
            content_hash: None,
        })
        .collect();
    relate
        .import_code_graph(CodeDelta {
            project: BENCH_PROJECT.to_string(),
            files,
            ..Default::default()
        })
        .expect("import fixture Code Layer files into RelateAdapter");

    (dir, relate)
}

fn measure_arm_b_write_tax(fixture: &TaskFixture) -> usize {
    if !fixture.writes_in_band {
        return 0;
    }
    let Some(last) = fixture.seed_decisions.last() else {
        return 0;
    };
    let payload = json!({
        "actor": last.actor,
        "project": BENCH_PROJECT,
        "entries": [{
            "action_type": last.action_type,
            "summary": last.summary,
            "rationale": last.rationale,
            "files": last.files,
            "symbols": last.symbols,
        }]
    });
    let serialized = serde_json::to_string(&payload).expect("serialize knox_record payload");
    serialized.len() / 4
}

#[test]
fn test_live_llm_ab_benchmark() {
    if std::env::var("KNOX_RUN_LIVE_BENCH").as_deref() != Ok("1") {
        println!(
            "Skipping live LLM A/B benchmark (set KNOX_RUN_LIVE_BENCH=1 with OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, XAI_API_KEY/GROK_API_KEY, or OPENROUTER_API_KEY)."
        );
        return;
    }

    let provider = LiveProvider::from_env().expect(
        "KNOX_RUN_LIVE_BENCH=1 requires one of OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY/GOOGLE_API_KEY, XAI_API_KEY/GROK_API_KEY, or OPENROUTER_API_KEY",
    );
    let fixtures = load_fixtures();
    let tools_json = serde_json::to_string(&all_tools()).expect("serialize MCP tools");

    let mut results = Vec::new();
    for fixture in &fixtures {
        let mut full_files = String::new();
        for rel_path in &fixture.files {
            if let Ok(content) = fs::read_to_string(rel_path) {
                full_files.push_str(&format!("\n--- FILE: {rel_path} ---\n{content}\n"));
            }
        }
        // Cap Arm A context to keep single-request live runs safely within provider limits.
        let arm_a_context: String = full_files.chars().take(120_000).collect();

        let db = seed_task_db(fixture);
        let ctx_res = cmd_context(
            &db,
            ContextParams {
                project: Some(BENCH_PROJECT.to_string()),
                query: Some(fixture.target_query.clone()),
                format: Some("markdown".to_string()),
                budget: Some(DEFAULT_CONTEXT_BUDGET),
                view: Some("query".to_string()),
                ..ContextParams::default()
            },
        )
        .expect("cmd_context for live bench");
        let arm_b_context = format!(
            "MCP_TOOLS_SCHEMA:\n{tools_json}\n\nKNOX_CONTEXT:\n{}",
            ctx_res.markdown.as_deref().unwrap_or("")
        );

        let trace_anchor = fixture.files.first().cloned().unwrap_or_default();
        let trace_res = cmd_trace(
            &db,
            TraceParams {
                project: Some(BENCH_PROJECT.to_string()),
                file_path: Some(trace_anchor),
                direction: Some("both".to_string()),
                budget: Some(DEFAULT_TRACE_BUDGET),
                depth: Some(4),
                ..TraceParams::default()
            },
        )
        .expect("cmd_trace for live bench");
        let arm_c_context = format!(
            "MCP_TOOLS_SCHEMA:\n{tools_json}\n\nKNOX_TRACE:\n{}",
            trace_res.markdown
        );

        let system = "You are a senior software engineer. Answer concisely, citing specific files, symbols, and decisions found in the provided context.";
        let user_prompt = |ctx: &str| format!("Task: {}\n\nContext:\n{ctx}", fixture.prompt);

        let a = provider.call(system, &user_prompt(&arm_a_context));
        let b = provider.call(system, &user_prompt(&arm_b_context));
        let c = provider.call(system, &user_prompt(&arm_c_context));

        results.push(LiveTaskResult {
            id: fixture.id.clone(),
            category: fixture.category.clone(),
            arm_a: score_live_arm(a, fixture),
            arm_b: score_live_arm(b, fixture),
            arm_c: score_live_arm(c, fixture),
        });
    }

    let count = results.len().max(1) as f64;
    let pass_a = results.iter().filter(|r| r.arm_a.passed).count();
    let pass_b = results.iter().filter(|r| r.arm_b.passed).count();
    let pass_c = results.iter().filter(|r| r.arm_c.passed).count();

    println!(
        "\nLive LLM A/B Benchmark — provider={} model={}",
        provider.name(),
        provider.model()
    );
    println!(
        "{:<6} | {:>16} | {:>16} | {:>16} | {:>9}",
        "Task", "ArmA (in/c/out)", "ArmB (in/c/out)", "ArmC (in/c/out)", "Pass(A/B/C)"
    );
    for r in &results {
        println!(
            "{:<6} | {:>4}/{:>4}/{:>4} | {:>4}/{:>4}/{:>4} | {:>4}/{:>4}/{:>4} | {}/{}/{}",
            r.id,
            r.arm_a.input_tokens,
            r.arm_a.cached_tokens,
            r.arm_a.output_tokens,
            r.arm_b.input_tokens,
            r.arm_b.cached_tokens,
            r.arm_b.output_tokens,
            r.arm_c.input_tokens,
            r.arm_c.cached_tokens,
            r.arm_c.output_tokens,
            if r.arm_a.passed { "P" } else { "F" },
            if r.arm_b.passed { "P" } else { "F" },
            if r.arm_c.passed { "P" } else { "F" },
        );
    }
    println!(
        "Pass rate: ArmA={:.0}% ArmB={:.0}% ArmC={:.0}%",
        (pass_a as f64 / count) * 100.0,
        (pass_b as f64 / count) * 100.0,
        (pass_c as f64 / count) * 100.0
    );

    let report = build_live_benchmark_report(provider.name(), provider.model(), &results);
    let out_path = Path::new("audits/token_benchmark_live.json");
    if let Some(parent) = out_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(out_path, serde_json::to_string_pretty(&report).unwrap())
        .expect("write audits/token_benchmark_live.json");
    println!("Wrote live benchmark report to {}", out_path.display());
}

fn build_live_benchmark_report(provider: &str, model: &str, results: &[LiveTaskResult]) -> Value {
    let count = results.len().max(1) as f64;
    let avg = |f: fn(&LiveTaskResult) -> usize| results.iter().map(f).sum::<usize>() as f64 / count;
    let pass_rate =
        |f: fn(&LiveTaskResult) -> bool| results.iter().filter(|r| f(r)).count() as f64 / count;
    json!({
        "provider": provider,
        "model": model,
        "timestamp": Utc::now().to_rfc3339(),
        "summary": {
            "task_count": results.len(),
            "arm_a": {
                "pass_rate": pass_rate(|r| r.arm_a.passed),
                "avg_input_tokens": avg(|r| r.arm_a.input_tokens),
                "avg_output_tokens": avg(|r| r.arm_a.output_tokens),
            },
            "arm_b": {
                "pass_rate": pass_rate(|r| r.arm_b.passed),
                "avg_input_tokens": avg(|r| r.arm_b.input_tokens),
                "avg_output_tokens": avg(|r| r.arm_b.output_tokens),
            },
            "arm_c": {
                "pass_rate": pass_rate(|r| r.arm_c.passed),
                "avg_input_tokens": avg(|r| r.arm_c.input_tokens),
                "avg_output_tokens": avg(|r| r.arm_c.output_tokens),
            }
        },
        "results": results,
    })
}

#[test]
fn test_live_provider_mock_server_and_summary_report() {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback mock server");
    let addr = listener.local_addr().unwrap();
    let handle = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let _ = stream.read(&mut buf);
        let body = json!({
            "choices": [{ "message": { "content": "Root cause is in src/auth.rs." } }],
            "usage": {
                "prompt_tokens": 120,
                "completion_tokens": 24,
                "prompt_tokens_details": { "cached_tokens": 40 }
            }
        })
        .to_string();
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        let _ = stream.write_all(resp.as_bytes());
    });

    let provider = LiveProvider::OpenAiCompat {
        provider_name: "mock-openai",
        api_key: "test-key".to_string(),
        base_url: format!("http://{addr}/v1"),
        model: "mock-model".to_string(),
    };
    let raw = provider.call("system", "user");
    assert_eq!(raw.input_tokens, 120);
    assert_eq!(raw.cached_tokens, 40);
    assert_eq!(raw.output_tokens, 24);
    handle.join().unwrap();

    let fixture = TaskFixture {
        id: "T00".to_string(),
        category: "bug_root_cause".to_string(),
        title: "mock".to_string(),
        prompt: "mock".to_string(),
        files: vec!["src/auth.rs".to_string()],
        symbols: vec![],
        target_query: "auth".to_string(),
        writes_in_band: false,
        seed_decisions: vec![],
    };
    let scored = score_live_arm(raw, &fixture);
    assert!(scored.passed);

    let report = build_live_benchmark_report(
        "mock-openai",
        "mock-model",
        &[LiveTaskResult {
            id: "T00".to_string(),
            category: "bug_root_cause".to_string(),
            arm_a: LiveArmMetrics {
                input_tokens: 500,
                cached_tokens: 0,
                output_tokens: 30,
                passed: true,
            },
            arm_b: LiveArmMetrics {
                input_tokens: 200,
                cached_tokens: 0,
                output_tokens: 25,
                passed: true,
            },
            arm_c: scored,
        }],
    );
    assert_eq!(report["summary"]["task_count"], 1);
    assert_eq!(report["summary"]["arm_c"]["pass_rate"], 1.0);
    assert_eq!(report["summary"]["arm_c"]["avg_input_tokens"], 120.0);
    assert_eq!(report["summary"]["arm_c"]["avg_output_tokens"], 24.0);
}

enum LiveProvider {
    OpenAiCompat {
        provider_name: &'static str,
        api_key: String,
        base_url: String,
        model: String,
    },
    Anthropic {
        api_key: String,
        model: String,
    },
    Gemini {
        api_key: String,
        model: String,
    },
}

impl LiveProvider {
    fn from_env() -> Option<Self> {
        if let Ok(api_key) = std::env::var("OPENAI_API_KEY")
            && !api_key.trim().is_empty()
        {
            return Some(Self::OpenAiCompat {
                provider_name: "openai",
                api_key,
                base_url: std::env::var("OPENAI_BASE_URL")
                    .unwrap_or_else(|_| "https://api.openai.com/v1".to_string()),
                model: std::env::var("OPENAI_MODEL").unwrap_or_else(|_| "gpt-4o-mini".to_string()),
            });
        }
        if let Ok(api_key) = std::env::var("XAI_API_KEY").or_else(|_| std::env::var("GROK_API_KEY"))
            && !api_key.trim().is_empty()
        {
            return Some(Self::OpenAiCompat {
                provider_name: "grok",
                api_key,
                base_url: std::env::var("XAI_BASE_URL")
                    .unwrap_or_else(|_| "https://api.x.ai/v1".to_string()),
                model: std::env::var("GROK_MODEL")
                    .or_else(|_| std::env::var("XAI_MODEL"))
                    .unwrap_or_else(|_| "grok-3-mini".to_string()),
            });
        }
        if let Ok(api_key) = std::env::var("OPENROUTER_API_KEY")
            && !api_key.trim().is_empty()
        {
            return Some(Self::OpenAiCompat {
                provider_name: "openrouter",
                api_key,
                base_url: std::env::var("OPENROUTER_BASE_URL")
                    .unwrap_or_else(|_| "https://openrouter.ai/api/v1".to_string()),
                model: std::env::var("OPENROUTER_MODEL")
                    .unwrap_or_else(|_| "openai/gpt-4o-mini".to_string()),
            });
        }
        if let Ok(api_key) = std::env::var("ANTHROPIC_API_KEY")
            && !api_key.trim().is_empty()
        {
            return Some(Self::Anthropic {
                api_key,
                model: std::env::var("ANTHROPIC_MODEL")
                    .unwrap_or_else(|_| "claude-3-5-sonnet-latest".to_string()),
            });
        }
        if let Ok(api_key) =
            std::env::var("GEMINI_API_KEY").or_else(|_| std::env::var("GOOGLE_API_KEY"))
            && !api_key.trim().is_empty()
        {
            return Some(Self::Gemini {
                api_key,
                model: std::env::var("GEMINI_MODEL")
                    .unwrap_or_else(|_| "gemini-2.5-flash".to_string()),
            });
        }
        None
    }

    fn name(&self) -> &'static str {
        match self {
            Self::OpenAiCompat { provider_name, .. } => provider_name,
            Self::Anthropic { .. } => "anthropic",
            Self::Gemini { .. } => "gemini",
        }
    }

    fn model(&self) -> &str {
        match self {
            Self::OpenAiCompat { model, .. }
            | Self::Anthropic { model, .. }
            | Self::Gemini { model, .. } => model,
        }
    }

    fn call(&self, system: &str, user: &str) -> RawLiveCall {
        let agent = ureq::AgentBuilder::new()
            .timeout(std::time::Duration::from_secs(60))
            .build();
        match self {
            Self::OpenAiCompat {
                api_key,
                base_url,
                model,
                ..
            } => {
                let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
                let body = json!({
                    "model": model,
                    "messages": [
                        { "role": "system", "content": system },
                        { "role": "user", "content": user }
                    ]
                });
                let resp: Value = agent
                    .post(&url)
                    .set("Authorization", &format!("Bearer {api_key}"))
                    .set("Content-Type", "application/json")
                    .send_json(body)
                    .expect("OpenAI API request failed")
                    .into_json()
                    .expect("parse OpenAI JSON");
                RawLiveCall {
                    text: resp["choices"][0]["message"]["content"]
                        .as_str()
                        .unwrap_or("")
                        .to_string(),
                    input_tokens: resp["usage"]["prompt_tokens"].as_u64().unwrap_or(0) as usize,
                    cached_tokens: resp["usage"]["prompt_tokens_details"]["cached_tokens"]
                        .as_u64()
                        .unwrap_or(0) as usize,
                    output_tokens: resp["usage"]["completion_tokens"].as_u64().unwrap_or(0)
                        as usize,
                }
            }
            Self::Anthropic { api_key, model } => {
                let body = json!({
                    "model": model,
                    "max_tokens": 1024,
                    "system": system,
                    "messages": [{ "role": "user", "content": user }]
                });
                let resp: Value = agent
                    .post("https://api.anthropic.com/v1/messages")
                    .set("x-api-key", api_key)
                    .set("anthropic-version", "2023-06-01")
                    .set("Content-Type", "application/json")
                    .send_json(body)
                    .expect("Anthropic API request failed")
                    .into_json()
                    .expect("parse Anthropic JSON");
                RawLiveCall {
                    text: resp["content"][0]["text"]
                        .as_str()
                        .unwrap_or("")
                        .to_string(),
                    input_tokens: resp["usage"]["input_tokens"].as_u64().unwrap_or(0) as usize,
                    cached_tokens: resp["usage"]["cache_read_input_tokens"]
                        .as_u64()
                        .unwrap_or(0) as usize,
                    output_tokens: resp["usage"]["output_tokens"].as_u64().unwrap_or(0) as usize,
                }
            }
            Self::Gemini { api_key, model } => {
                let url = format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
                );
                let body = json!({
                    "systemInstruction": { "parts": [{ "text": system }] },
                    "contents": [{ "role": "user", "parts": [{ "text": user }] }]
                });
                let resp: Value = agent
                    .post(&url)
                    .set("Content-Type", "application/json")
                    .send_json(body)
                    .expect("Gemini API request failed")
                    .into_json()
                    .expect("parse Gemini JSON");
                RawLiveCall {
                    text: resp["candidates"][0]["content"]["parts"][0]["text"]
                        .as_str()
                        .unwrap_or("")
                        .to_string(),
                    input_tokens: resp["usageMetadata"]["promptTokenCount"]
                        .as_u64()
                        .unwrap_or(0) as usize,
                    cached_tokens: resp["usageMetadata"]["cachedContentTokenCount"]
                        .as_u64()
                        .unwrap_or(0) as usize,
                    output_tokens: resp["usageMetadata"]["candidatesTokenCount"]
                        .as_u64()
                        .unwrap_or(0) as usize,
                }
            }
        }
    }
}

struct RawLiveCall {
    text: String,
    input_tokens: usize,
    cached_tokens: usize,
    output_tokens: usize,
}

#[derive(Debug, Serialize)]
struct LiveArmMetrics {
    input_tokens: usize,
    cached_tokens: usize,
    output_tokens: usize,
    passed: bool,
}

#[derive(Debug, Serialize)]
struct LiveTaskResult {
    id: String,
    category: String,
    arm_a: LiveArmMetrics,
    arm_b: LiveArmMetrics,
    arm_c: LiveArmMetrics,
}

fn score_live_arm(raw: RawLiveCall, fixture: &TaskFixture) -> LiveArmMetrics {
    let lower = raw.text.to_ascii_lowercase();
    let file_hit = fixture.files.iter().any(|f| {
        let base = Path::new(f)
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(f);
        lower.contains(&base.to_ascii_lowercase())
    });
    let sym_hit = fixture
        .symbols
        .iter()
        .any(|s| lower.contains(&s.to_ascii_lowercase()));
    let query_hit = lower.contains(&fixture.target_query.to_ascii_lowercase());
    let passed = !raw.text.trim().is_empty() && (file_hit || sym_hit || query_hit);
    LiveArmMetrics {
        input_tokens: raw.input_tokens,
        cached_tokens: raw.cached_tokens,
        output_tokens: raw.output_tokens,
        passed,
    }
}

#[test]
fn test_grounded_three_arm_ab_benchmark() {
    let fixtures = load_fixtures();
    assert_eq!(
        fixtures.len(),
        EXPECTED_FIXTURE_COUNT,
        "Expected exactly {EXPECTED_FIXTURE_COUNT} fixtures under {FIXTURES_DIR}"
    );

    let mut category_counts: BTreeMap<String, usize> = BTreeMap::new();
    for fixture in &fixtures {
        *category_counts.entry(fixture.category.clone()).or_default() += 1;
        assert!(
            !fixture.files.is_empty(),
            "Fixture {} must reference at least one file",
            fixture.id
        );
        for rel_path in &fixture.files {
            assert!(
                Path::new(rel_path).exists(),
                "Fixture {} references missing path: {rel_path}",
                fixture.id
            );
        }
        assert!(
            fixture.seed_decisions.len() >= 2 && fixture.seed_decisions.len() <= 4,
            "Fixture {} must have 2-4 seed decisions",
            fixture.id
        );
    }

    assert_eq!(category_counts.get("bug_root_cause"), Some(&3));
    assert_eq!(category_counts.get("refactor_blast_radius"), Some(&4));
    assert_eq!(category_counts.get("adr_guardrail"), Some(&2));
    assert_eq!(category_counts.get("short_single_file_edit"), Some(&1));

    let schema_tax = measure_schema_tax_tokens();
    assert!(
        schema_tax > 0,
        "Real MCP tool schema tax from all_tools() must be > 0"
    );

    let mut rows = Vec::with_capacity(fixtures.len());

    for fixture in &fixtures {
        // Arm A (No Knox): read every referenced file directly from disk.
        let mut total_file_bytes = 0usize;
        for rel_path in &fixture.files {
            let content = fs::read_to_string(rel_path)
                .unwrap_or_else(|e| panic!("failed reading {rel_path} for {}: {e}", fixture.id));
            total_file_bytes += content.len();
        }
        let arm_a_file_tokens = total_file_bytes / 4;

        // Seed fresh in-memory KnoxDb for Arms B & C.
        let db = seed_task_db(fixture);

        // Arm B (Flat Knox): context query (no graph trace) + schema_tax + in-band write_tax.
        let ctx_res = cmd_context(
            &db,
            ContextParams {
                project: Some(BENCH_PROJECT.to_string()),
                query: Some(fixture.target_query.clone()),
                format: Some("markdown".to_string()),
                budget: Some(DEFAULT_CONTEXT_BUDGET),
                view: Some("query".to_string()),
                ..ContextParams::default()
            },
        )
        .unwrap_or_else(|e| panic!("cmd_context failed for {}: {e}", fixture.id));
        assert!(
            ctx_res.total_count > 0,
            "Fixture {} target_query '{}' returned 0 hits in cmd_context",
            fixture.id,
            fixture.target_query
        );
        let arm_b_kg_tokens = ctx_res.markdown.as_deref().unwrap_or("").len() / 4;
        let arm_b_write_tax = measure_arm_b_write_tax(fixture);
        let arm_b_total = schema_tax + arm_b_write_tax + arm_b_kg_tokens;

        // Arm C (SQLite Lean Graph Traversal): trace capped at DEFAULT_TRACE_BUDGET (800), write_tax = 0.
        let trace_anchor = fixture
            .files
            .first()
            .cloned()
            .expect("fixture has at least one file");
        let trace_res = cmd_trace(
            &db,
            TraceParams {
                project: Some(BENCH_PROJECT.to_string()),
                file_path: Some(trace_anchor.clone()),
                direction: Some("both".to_string()),
                budget: Some(DEFAULT_TRACE_BUDGET),
                depth: Some(4),
                ..TraceParams::default()
            },
        )
        .unwrap_or_else(|e| panic!("cmd_trace failed for {}: {e}", fixture.id));
        let arm_c_kg_tokens = trace_res.markdown.len() / 4;
        let arm_c_write_tax = 0usize; // Routine capture is out-of-band (git hook / handoff).
        let arm_c_total = schema_tax + arm_c_write_tax + arm_c_kg_tokens;

        assert!(
            arm_c_kg_tokens <= DEFAULT_TRACE_BUDGET + TRACE_OVERHEAD_ALLOWANCE,
            "Fixture {} Arm C kg_read_tokens ({arm_c_kg_tokens}) exceeded DEFAULT_TRACE_BUDGET ({DEFAULT_TRACE_BUDGET}) + allowance ({TRACE_OVERHEAD_ALLOWANCE})",
            fixture.id
        );

        // Arm D (RelateDB Lean Graph Traversal): Parquet/OpenCypher trace capped at DEFAULT_TRACE_BUDGET.
        let (_relate_dir, relate) = seed_task_relate(fixture);
        let relate_trace = relate
            .trace(
                TraceAnchor::FilePath(trace_anchor),
                TraceOpts {
                    project: Some(BENCH_PROJECT.to_string()),
                    depth: 4,
                    max_nodes: 200,
                    budget: DEFAULT_TRACE_BUDGET,
                    direction: "both".to_string(),
                },
            )
            .unwrap_or_else(|e| panic!("Relate trace failed for {}: {e}", fixture.id));
        let arm_d_relate_kg_tokens = relate_trace.markdown.len() / 4;
        let arm_d_relate_write_tax = 0usize;
        let arm_d_relate_total = schema_tax + arm_d_relate_write_tax + arm_d_relate_kg_tokens;

        assert!(
            arm_d_relate_kg_tokens > 0,
            "Fixture {} Arm D Relate trace returned 0 tokens (missing DECIDED_ON bridge edges?)",
            fixture.id
        );
        assert!(
            arm_d_relate_kg_tokens <= DEFAULT_TRACE_BUDGET + TRACE_OVERHEAD_ALLOWANCE,
            "Fixture {} Arm D Relate kg_read_tokens ({arm_d_relate_kg_tokens}) exceeded DEFAULT_TRACE_BUDGET ({DEFAULT_TRACE_BUDGET}) + allowance ({TRACE_OVERHEAD_ALLOWANCE})",
            fixture.id
        );

        rows.push(TaskBenchRow {
            id: fixture.id.clone(),
            category: fixture.category.clone(),
            arm_a_file_tokens,
            arm_b_schema_tax: schema_tax,
            arm_b_write_tax,
            arm_b_kg_tokens,
            arm_b_hits: ctx_res.total_count,
            arm_b_total,
            arm_c_schema_tax: schema_tax,
            arm_c_write_tax,
            arm_c_kg_tokens,
            arm_c_total,
            arm_c_budget_capped: trace_res.truncated,
            arm_d_relate_schema_tax: schema_tax,
            arm_d_relate_write_tax,
            arm_d_relate_kg_tokens,
            arm_d_relate_total,
            arm_d_relate_budget_capped: relate_trace.truncated,
        });
    }

    // Control-arm honesty: short 1-file edit pays real MCP schema_tax > 0.
    let control = rows
        .iter()
        .find(|r| r.category == "short_single_file_edit")
        .expect("control arm fixture must exist");
    assert!(control.arm_c_schema_tax > 0);
    assert!(
        control.arm_c_total > control.arm_a_file_tokens,
        "Honest control arm ({}): expected Knox total ({}) > direct 1-file read ({}) due to schema_tax ({})",
        control.id,
        control.arm_c_total,
        control.arm_a_file_tokens,
        control.arm_c_schema_tax
    );

    println!();
    println!(
        "Grounded Local A/B Token Benchmark (schema_tax = {schema_tax} tokens from all_tools() JSON)"
    );
    println!(
        "{:<6} | {:<22} | {:>15} | {:>13} | {:>14} | {:>15} | {:>10}",
        "Task",
        "Category",
        "ArmA_FileTokens",
        "ArmB_FlatKnox",
        "ArmC_LeanTrace",
        "ArmD_RelateLean",
        "Delta(D-A)"
    );
    println!("{}", "-".repeat(114));

    let mut sum_a = 0usize;
    let mut sum_b = 0usize;
    let mut sum_c = 0usize;
    let mut sum_d = 0usize;

    for row in &rows {
        let delta = row.arm_d_relate_total as isize - row.arm_a_file_tokens as isize;
        sum_a += row.arm_a_file_tokens;
        sum_b += row.arm_b_total;
        sum_c += row.arm_c_total;
        sum_d += row.arm_d_relate_total;
        println!(
            "{:<6} | {:<22} | {:>15} | {:>13} | {:>14} | {:>15} | {:>+10}",
            row.id,
            row.category,
            row.arm_a_file_tokens,
            row.arm_b_total,
            row.arm_c_total,
            row.arm_d_relate_total,
            delta
        );
    }

    let total_delta = sum_d as isize - sum_a as isize;
    println!("{}", "-".repeat(114));
    println!(
        "{:<6} | {:<22} | {:>15} | {:>13} | {:>14} | {:>15} | {:>+10}",
        "TOTAL", "10 real fixtures", sum_a, sum_b, sum_c, sum_d, total_delta
    );
    println!();
    println!("Per-task breakdown (Arm B hits/write/kg | Arm C kg | Arm D Relate kg):");
    for row in &rows {
        println!(
            "  {} => B(hits={}, write={}, kg={}) | C(kg={}) | D(kg={})",
            row.id,
            row.arm_b_hits,
            row.arm_b_write_tax,
            row.arm_b_kg_tokens,
            row.arm_c_kg_tokens,
            row.arm_d_relate_kg_tokens
        );
    }
    println!();
    println!(
        "Note: ArmB_FlatKnox = schema_tax ({}) + in-band knox_record write_tax + cmd_context markdown tokens.",
        rows[0].arm_b_schema_tax
    );
    println!(
        "Note: ArmC_LeanTrace = schema_tax ({}) + out-of-band write_tax (0) + SQLite cmd_trace markdown tokens (cap = {}).",
        rows[0].arm_c_schema_tax, DEFAULT_TRACE_BUDGET
    );
    println!(
        "Note: ArmD_RelateLean = schema_tax ({}) + out-of-band write_tax (0) + RelateDB trace markdown tokens (cap = {}).",
        rows[0].arm_d_relate_schema_tax, DEFAULT_TRACE_BUDGET
    );
    println!(
        "DISCLAIMER: output_tokens, cached_tokens, tool_round_trips, and pass_rate are NOT simulated or fabricated."
    );
    println!(
        "DISCLAIMER: Measuring those requires a live LLM harness (KNOX_RUN_LIVE_BENCH=1 with provider API credentials)."
    );

    if std::env::var("KNOX_WRITE_BENCH_BASELINE").as_deref() == Ok("1") {
        let baseline = json!({
            "version": 2,
            "method": "grounded_local_four_arm_bytes_div_4",
            "schema_tax_tokens": schema_tax,
            "trace_budget_tokens": DEFAULT_TRACE_BUDGET,
            "context_budget_tokens": DEFAULT_CONTEXT_BUDGET,
            "fixture_count": rows.len(),
            "totals": {
                "arm_a_file_tokens": sum_a,
                "arm_b_flat_knox": sum_b,
                "arm_c_sqlite_lean_trace": sum_c,
                "arm_d_relate_lean_trace": sum_d,
                "delta_d_minus_a": total_delta,
                "delta_c_minus_a": sum_c as isize - sum_a as isize,
            },
            "disclaimer": "output_tokens, cached_tokens, tool_round_trips, and pass_rate are omitted because measuring them requires a live LLM harness (KNOX_RUN_LIVE_BENCH=1).",
            "tasks": rows,
        });
        let out_path = Path::new("audits/token_benchmark_baseline.json");
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).expect("create audits directory");
        }
        fs::write(out_path, serde_json::to_string_pretty(&baseline).unwrap())
            .expect("write audits/token_benchmark_baseline.json");
        println!("Wrote grounded baseline to {}", out_path.display());
    }
}
