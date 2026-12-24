//! Concrete model provider adapters and shared prompt/citation helpers.

pub mod cloud;
pub mod local;

pub use cloud::CloudAdapter;
pub use local::LocalAdapter;

use crate::core::types::KnoxAction;
use crate::models::traits::{Citation, PlannedStep, ReasoningAction, ReasoningStepDto};
use crate::storage::store::HopEdge;

/// Retains only citations explicitly referenced via `[ref:ACTION_ID]` when `strict` is true
/// or when at least one citation was referenced in `answer`.
pub(super) fn filter_cited_citations(
    answer: &str,
    candidates: Vec<Citation>,
    strict: bool,
) -> Vec<Citation> {
    let cited: Vec<Citation> = candidates
        .iter()
        .filter(|c| answer.contains(&format!("[ref:{}]", c.action_id)))
        .cloned()
        .collect();
    if cited.is_empty() && !strict {
        candidates
    } else {
        cited
    }
}

/// System prompt defining the full JSON tool schema for agentic multi-hop planning.
pub(super) fn planner_system_prompt() -> &'static str {
    "You are a multi-hop graph reasoning planner for Knox.\n\
     Decide the single next tool action to gather missing evidence for the question, or finish when you have enough evidence.\n\
     Respond with ONLY a JSON object: {\"thought\": \"...\", \"tool\": { ... }}.\n\
     Valid tool variants:\n\
     - {\"action\": \"search_actions\", \"query\": \"...\", \"file_path\": null}\n\
     - {\"action\": \"expand_neighbors\", \"action_ids\": [\"...\"], \"direction\": \"both\", \"depth\": 2}\n\
     - {\"action\": \"trace_path\", \"from_id\": \"...\", \"to_id\": \"...\"}\n\
     - {\"action\": \"get_action\", \"action_id\": \"...\"}\n\
     - {\"action\": \"code_impact\", \"target_key\": \"...\", \"kind\": \"file\"}\n\
     - {\"action\": \"finish\", \"rationale\": \"...\"}"
}

/// Formats the current evidence, graph edges, and prior reasoning steps for `plan_hop`.
pub(super) fn format_planner_user_prompt(
    question: &str,
    evidence: &[KnoxAction],
    edges: &[HopEdge],
    history: &[ReasoningStepDto],
    hop: usize,
) -> String {
    let ev_lines: String = evidence
        .iter()
        .take(15)
        .map(|a| format!("- [{}] ({}) {}", a.id, a.action_type, a.summary))
        .collect::<Vec<_>>()
        .join("\n");
    let edge_lines: String = edges
        .iter()
        .take(25)
        .map(|e| {
            let prov = e.provenance.as_deref().unwrap_or("untagged");
            format!(
                "- {} --{} [{} | {}]--> {}",
                e.from_id, e.edge_type, e.category, prov, e.to_id
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let hist_lines: String = history
        .iter()
        .map(|s| format!("- Hop {}: {} -> {}", s.hop, s.tool, s.summary))
        .collect::<Vec<_>>()
        .join("\n");

    format!(
        "Hop: {hop}\nQuestion: {question}\n\nKnown actions:\n{ev_lines}\n\nKnown edges:\n{edge_lines}\n\nPrior steps:\n{hist_lines}"
    )
}

/// Parses a planner JSON response, stripping optional markdown code fences and
/// falling back safely to `Finish` on malformed output.
pub(super) fn parse_planned_step(raw: &str) -> PlannedStep {
    let trimmed = raw
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    if let Ok(step) = serde_json::from_str::<PlannedStep>(trimmed) {
        return step;
    }
    PlannedStep {
        thought: "Could not parse planner JSON; proceeding to grounded synthesis.".to_string(),
        tool: ReasoningAction::Finish {
            rationale: "Fallback finish on unparseable planner output.".to_string(),
        },
    }
}
