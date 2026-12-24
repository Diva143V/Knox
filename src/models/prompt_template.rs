//! Modular prompt-template, system-context, and thinking-block helpers for any
//! local or cloud chat model (Ollama, llama.cpp, vLLM, LM Studio, OpenAI-compatible).

use serde::{Deserialize, Serialize};

/// Predefined Knox context injected into the `system` role for any chat model.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct KnoxSystemContext {
    pub project_name: Option<String>,
    pub custom_instructions: Option<String>,
    pub active_guardrails: Vec<String>,
    pub include_edge_legend: bool,
    pub strict_citations: bool,
}

impl KnoxSystemContext {
    /// Default Knox grounding rules suitable for both `answer` and general chat.
    pub fn for_grounded_answer(project: Option<&str>, strict_citations: bool) -> Self {
        Self {
            project_name: project.map(ToString::to_string),
            custom_instructions: std::env::var("KNOX_SYSTEM_PROMPT_EXTRA")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            active_guardrails: Vec::new(),
            include_edge_legend: true,
            strict_citations,
        }
    }
}

/// Builds a concise, model-agnostic `system` prompt carrying Knox grounding rules,
/// project scope, guardrails, and optional custom instructions.
pub fn build_knox_system_prompt(ctx: &KnoxSystemContext) -> String {
    let mut parts = vec![
        "You are Knox, an engineering memory assistant grounded strictly in the provided knowledge graph actions and relationships.".to_string(),
        "Write a concise, direct reply. Do not recap earlier conversation turns.".to_string(),
    ];

    if let Some(ref project) = ctx.project_name
        && !project.trim().is_empty()
    {
        parts.push(format!("Active project scope: {project}."));
    }

    if ctx.include_edge_legend {
        parts.push(
            "Edge categories: `causal` links express cause/effect; do NOT confuse `associative`, `contradiction`, `bridge`, or `code` edges with causal links. Treat `untagged` provenance as unknown.".to_string(),
        );
    }

    if ctx.strict_citations {
        parts.push("Cite every factual claim inline using `[ref:ACTION_ID]`.".to_string());
    }

    if !ctx.active_guardrails.is_empty() {
        let rules = ctx
            .active_guardrails
            .iter()
            .map(|g| format!("- {g}"))
            .collect::<Vec<_>>()
            .join("\n");
        parts.push(format!("Active guardrails:\n{rules}"));
    }

    if let Some(ref extra) = ctx.custom_instructions
        && !extra.trim().is_empty()
    {
        parts.push(format!("Additional instructions:\n{}", extra.trim()));
    }

    parts.join("\n\n")
}

/// One role-tagged message for ChatML rendering or structured chat APIs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TemplateMessage {
    pub role: String,
    pub content: String,
}

/// Renders messages into standard ChatML (`<|startoftext|><|im_start|>role\n...<|im_end|>`)
/// compatible with Liquid AI LFM, Qwen, Hermes, and other ChatML local models.
///
/// Intentionally does NOT prefill `<think>` on generation prompts so tool-calling
/// models can emit tool calls cleanly without forced thinking wrappers.
pub fn render_chatml(
    messages: &[TemplateMessage],
    tools_xml: Option<&str>,
    add_generation_prompt: bool,
) -> String {
    let mut out = String::from("<|startoftext|>");
    let mut injected_tools = false;

    for msg in messages {
        out.push_str("<|im_start|>");
        out.push_str(&msg.role);
        out.push('\n');
        out.push_str(&msg.content);
        if msg.role == "system"
            && !injected_tools
            && let Some(tools) = tools_xml
            && !tools.trim().is_empty()
        {
            out.push_str("\n<tools>\n");
            out.push_str(tools.trim());
            out.push_str("\n</tools>");
            injected_tools = true;
        }
        out.push_str("<|im_end|>\n");
    }

    if !injected_tools
        && let Some(tools) = tools_xml
        && !tools.trim().is_empty()
    {
        out.push_str("<|im_start|>system\n<tools>\n");
        out.push_str(tools.trim());
        out.push_str("\n</tools><|im_end|>\n");
    }

    if add_generation_prompt {
        out.push_str("<|im_start|>assistant\n");
    }
    out
}

/// Output after separating optional `<think>...</think>` reasoning from visible content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedModelOutput {
    pub thought: Option<String>,
    pub content: String,
}

/// Extracts `<think>...</think>` reasoning (used by LFM, DeepSeek-R1, Qwen3, etc.)
/// and strips stray chat control tokens from the visible answer.
pub fn split_thinking_block(raw: &str) -> ParsedModelOutput {
    let mut thought = None;
    let mut content = raw.to_string();

    if let Some(start) = raw.find("<think>")
        && let Some(rel_end) = raw[start + 7..].find("</think>")
    {
        let end = start + 7 + rel_end;
        let extracted = raw[start + 7..end].trim();
        if !extracted.is_empty() {
            thought = Some(extracted.to_string());
        }
        content = format!("{}{}", &raw[..start], &raw[end + 8..]);
    }

    for tok in ["<|im_end|>", "<|startoftext|>", "<|eot_id|>", "<|end|>"] {
        if content.contains(tok) {
            content = content.replace(tok, "");
        }
    }

    ParsedModelOutput {
        thought,
        content: content.trim().to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_system_prompt_with_project_guardrails_and_extra() {
        let prompt = build_knox_system_prompt(&KnoxSystemContext {
            project_name: Some("Knox".to_string()),
            custom_instructions: Some("Prefer concise bullet points.".to_string()),
            active_guardrails: vec!["Never expose API keys.".to_string()],
            include_edge_legend: true,
            strict_citations: true,
        });
        assert!(prompt.contains("Active project scope: Knox."));
        assert!(prompt.contains("Never expose API keys."));
        assert!(prompt.contains("Prefer concise bullet points."));
        assert!(prompt.contains("[ref:ACTION_ID]"));
        assert!(prompt.contains("untagged"));
    }

    #[test]
    fn renders_chatml_without_prefilling_think() {
        let rendered = render_chatml(
            &[
                TemplateMessage {
                    role: "system".to_string(),
                    content: "You are Knox.".to_string(),
                },
                TemplateMessage {
                    role: "user".to_string(),
                    content: "Why WAL?".to_string(),
                },
            ],
            Some("{\"name\": \"trace_path\"}"),
            true,
        );
        assert!(rendered.starts_with("<|startoftext|><|im_start|>system\n"));
        assert!(rendered.contains("<tools>\n{\"name\": \"trace_path\"}\n</tools><|im_end|>\n"));
        assert!(rendered.ends_with("<|im_start|>assistant\n"));
        assert!(!rendered.contains("<think>"));
    }

    #[test]
    fn splits_thinking_block_and_strips_control_tokens() {
        let parsed = split_thinking_block(
            "<think>Need to check WAL rationale.</think>\nWAL enables concurrent reads [ref:a1].<|im_end|>",
        );
        assert_eq!(parsed.thought.as_deref(), Some("Need to check WAL rationale."));
        assert_eq!(parsed.content, "WAL enables concurrent reads [ref:a1].");
    }

    #[test]
    fn leaves_plain_output_untouched() {
        let parsed = split_thinking_block("Plain grounded answer [ref:a1].");
        assert_eq!(parsed.thought, None);
        assert_eq!(parsed.content, "Plain grounded answer [ref:a1].");
    }
}
