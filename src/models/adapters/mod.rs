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

/// Parses a planner response from any model (Knox JSON, raw tool JSON, or XML `<tool_call>`),
/// separating optional `<think>...</think>` into `thought` and falling back safely to `Finish`.
pub(super) fn parse_planned_step(raw: &str) -> PlannedStep {
    let parsed = crate::models::prompt_template::split_thinking_block(raw);
    let trimmed = parsed
        .content
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();

    if let Ok(mut step) = serde_json::from_str::<PlannedStep>(trimmed) {
        if step.thought.trim().is_empty()
            && let Some(t) = parsed.thought
        {
            step.thought = t;
        }
        return step;
    }

    if let Ok(tool) = serde_json::from_str::<ReasoningAction>(trimmed) {
        return PlannedStep {
            thought: parsed.thought.unwrap_or_default(),
            tool,
        };
    }

    if let Some(tool) = parse_xml_tool_call(trimmed) {
        return PlannedStep {
            thought: parsed.thought.unwrap_or_default(),
            tool,
        };
    }

    PlannedStep {
        thought: parsed
            .thought
            .unwrap_or_else(|| "Could not parse planner output; proceeding to synthesis.".to_string()),
        tool: ReasoningAction::Finish {
            rationale: "Fallback finish on unparseable planner output.".to_string(),
        },
    }
}

/// Parses ChatML/LFM-style XML tool calls:
/// `<tool_call><function=NAME><parameter=KEY>VAL</parameter></function></tool_call>`.
fn parse_xml_tool_call(text: &str) -> Option<ReasoningAction> {
    let fn_start = text.find("<function=")?;
    let rest = &text[fn_start + 10..];
    let name_end = rest.find('>')?;
    let fn_name = rest[..name_end].trim();
    let body_end = rest.find("</function>").unwrap_or(rest.len());
    let body = &rest[name_end + 1..body_end];

    let mut params = serde_json::Map::new();
    let mut cursor = body;
    while let Some(p_idx) = cursor.find("<parameter=") {
        let p_rest = &cursor[p_idx + 11..];
        let Some(k_end) = p_rest.find('>') else {
            break;
        };
        let key = p_rest[..k_end].trim();
        let val_rest = &p_rest[k_end + 1..];
        let Some(v_end) = val_rest.find("</parameter>") else {
            break;
        };
        let raw_val = val_rest[..v_end].trim();
        let json_val = serde_json::from_str::<serde_json::Value>(raw_val)
            .unwrap_or_else(|_| serde_json::Value::String(raw_val.to_string()));
        params.insert(key.to_string(), json_val);
        cursor = &val_rest[v_end + 12..];
    }

    params.insert(
        "action".to_string(),
        serde_json::Value::String(fn_name.to_string()),
    );
    serde_json::from_value::<ReasoningAction>(serde_json::Value::Object(params)).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_lfm_xml_tool_call_with_think_block() {
        let raw = r#"<think>Need to expand from seed a1.</think>
<tool_call>
<function=expand_neighbors>
<parameter=action_ids>["a1", "a2"]</parameter>
<parameter=direction>both</parameter>
<parameter=depth>2</parameter>
</function>
</tool_call>"#;
        let step = parse_planned_step(raw);
        assert_eq!(step.thought, "Need to expand from seed a1.");
        match step.tool {
            ReasoningAction::ExpandNeighbors {
                action_ids,
                direction,
                depth,
            } => {
                assert_eq!(action_ids, vec!["a1", "a2"]);
                assert_eq!(direction, "both");
                assert_eq!(depth, 2);
            }
            other => panic!("unexpected tool: {other:?}"),
        }
    }

    #[test]
    fn parses_knox_json_and_preserves_think_fallback() {
        let raw = r#"<think>Ready to answer.</think>
{"thought": "", "tool": {"action": "finish", "rationale": "done"}}"#;
        let step = parse_planned_step(raw);
        assert_eq!(step.thought, "Ready to answer.");
        assert!(matches!(step.tool, ReasoningAction::Finish { .. }));
    }
}
