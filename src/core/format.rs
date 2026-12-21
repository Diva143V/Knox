//! Token-efficient Markdown formatting and context synthesis for Knox tools and CLI output.

use crate::core::types::KnoxAction;

/// Formats one compact, information-dense line per action.
pub fn format_compact_digest(actions: &[KnoxAction]) -> String {
    format_compact_digest_with_reason(actions, None)
}

/// Formats one compact, information-dense line per action with an honest empty reason.
pub fn format_compact_digest_with_reason(actions: &[KnoxAction], reason: Option<&str>) -> String {
    if actions.is_empty() {
        return match reason {
            Some("no_records") => {
                "No actions recorded in Knox yet (reason: no_records).".to_string()
            }
            Some("out_of_scope") => {
                "Target is out of project scope (reason: out_of_scope).".to_string()
            }
            Some("no_match") | None => "No matching Knox context (reason: no_match).".to_string(),
            Some(other) => format!("No matching Knox context (reason: {other})."),
        };
    }

    actions
        .iter()
        .map(|action| {
            let scope = action.files.first().map(String::as_str).unwrap_or("-");
            let state = if action.is_current { "cur" } else { "old" };
            format!(
                "{} {} {} {:.2} {} | {}",
                action.id,
                action.action_type.to_ascii_uppercase(),
                state,
                action.confidence.unwrap_or(0.0),
                scope,
                action.summary
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Formats a list of `KnoxAction` records into a token-dense, agent-readable Markdown digest.
///
/// Reduces token usage compared to verbose pretty-printed JSON while highlighting
/// architectural decisions, constraints, and causal relationships.
pub fn format_markdown_digest(title: &str, actions: &[KnoxAction], synthesis: bool) -> String {
    format_markdown_digest_with_reason(title, actions, synthesis, None)
}

/// Formats a list of `KnoxAction` records into a Markdown digest with honest empty reason feedback.
pub fn format_markdown_digest_with_reason(
    title: &str,
    actions: &[KnoxAction],
    synthesis: bool,
    reason: Option<&str>,
) -> String {
    if actions.is_empty() {
        return match reason {
            Some("no_records") => format!(
                "### {title}\n*No actions recorded in Knox for this project yet (reason: no_records). Proceed with your task and record significant actions.*"
            ),
            Some("out_of_scope") => format!(
                "### {title}\n*Requested target is out of project scope (reason: out_of_scope). Check your workspace or file parameters.*"
            ),
            Some("no_match") | None => format!(
                "### {title}\n*No matching actions recorded in Knox (reason: no_match). Consider broadening your search or scope.*"
            ),
            Some(other) => {
                format!("### {title}\n*No matching actions recorded in Knox (reason: {other}).*")
            }
        };
    }

    if synthesis {
        format_grouped_digest(title, actions)
    } else {
        format_linear_digest(title, actions)
    }
}

/// Formats actions as a structured chronological list with callouts for decisions.
fn format_linear_digest(title: &str, actions: &[KnoxAction]) -> String {
    let mut out = String::with_capacity(1024);
    out.push_str(&format!("### {title} ({} entries)\n\n", actions.len()));

    for act in actions {
        let ts = act.timestamp.format("%Y-%m-%d %H:%M").to_string();
        if act.action_type == "decide" {
            let callout_type = if act.significance.as_deref() == Some("minor") {
                "[!NOTE]\n> **Minor Decision"
            } else {
                "[!IMPORTANT]\n> **Decision"
            };
            out.push_str(&format!(
                "> {callout_type} [{}]** by `@{}` ({}):\n> {}\n",
                act.id, act.actor, ts, act.summary
            ));
            if let Some(ref r) = act.rationale {
                out.push_str(&format!("> - **Rationale**: {}\n", r));
            }
            if !act.rejected_alternatives.is_empty() {
                out.push_str(&format!(
                    "> - **Rejected**: {}\n",
                    act.rejected_alternatives.join(", ")
                ));
            }
            if !act.files.is_empty() {
                out.push_str(&format!("> - **Files**: {}\n", act.files.join(", ")));
            }
            if let Some(ref d) = act.delta_summary {
                out.push_str(&format!(
                    "> - **Deltas**: {} file(s) (+{} / -{} lines)\n",
                    d.total_files, d.lines_added, d.lines_deleted
                ));
            }
            if !act.symbols.is_empty() {
                out.push_str(&format!("> - **Symbols**: {}\n", act.symbols.join(", ")));
            }
            out.push('\n');
        } else if act.action_type == "doubt" || act.action_type == "question" {
            let status = if act.is_resolved == Some(true) {
                "[RESOLVED]"
            } else {
                "[OPEN DOUBT]"
            };
            out.push_str(&format!(
                "> [!WARNING]\n> **Technical Doubt {} [{}]** by `@{}` ({}):\n> {}\n",
                status, act.id, act.actor, ts, act.summary
            ));
            if let Some(ref note) = act.resolution_note {
                out.push_str(&format!("> - **Resolution**: {}\n", note));
            }
            if let Some(ref ctx) = act.context_summary {
                out.push_str(&format!("> - **Context**: {}\n", ctx));
            }
            if !act.files.is_empty() {
                out.push_str(&format!("> - **Files**: {}\n", act.files.join(", ")));
            }
            out.push('\n');
        } else {
            let files_str = if act.files.is_empty() {
                String::new()
            } else {
                format!(" (`{}`)", act.files.join("`, `"))
            };
            out.push_str(&format!(
                "- **{}** [`{}`] by `@{}` ({}){}\n  {}\n",
                act.action_type.to_uppercase(),
                act.id,
                act.actor,
                ts,
                files_str,
                act.summary
            ));
            if let Some(ref d) = act.delta_summary {
                out.push_str(&format!(
                    "  *Deltas*: {} file(s) (+{} / -{} lines)\n",
                    d.total_files, d.lines_added, d.lines_deleted
                ));
            }
            if !act.symbols.is_empty() {
                out.push_str(&format!("  *Symbols*: {}\n", act.symbols.join(", ")));
            }
            if let Some(ref ctx) = act.context_summary {
                out.push_str(&format!("  *Context*: {}\n", ctx));
            }
            if !act.relations.is_empty() {
                let rels: Vec<String> = act
                    .relations
                    .iter()
                    .map(|r| format!("{} `{}`", r.relation_type, r.target_id))
                    .collect();
                out.push_str(&format!("  *Relations*: {}\n", rels.join(", ")));
            }
        }
    }

    out
}

/// Formats actions grouped into four semantic categories: Open Doubts & Unresolved Questions,
/// Architectural Decisions & Constraints, Touched Symbols & Deltas, and Recent Engineering Actions.
fn format_grouped_digest(title: &str, actions: &[KnoxAction]) -> String {
    let mut out = String::with_capacity(1500);
    out.push_str(&format!("### {title} — Grouped Context\n\n"));

    let open_doubts: Vec<&KnoxAction> = actions
        .iter()
        .filter(|a| {
            (a.action_type == "doubt" || a.action_type == "question") && a.is_resolved != Some(true)
        })
        .collect();
    let decisions: Vec<&KnoxAction> = actions
        .iter()
        .filter(|a| a.action_type == "decide")
        .collect();
    let writes: Vec<&KnoxAction> = actions
        .iter()
        .filter(|a| a.action_type == "write")
        .collect();
    let other: Vec<&KnoxAction> = actions
        .iter()
        .filter(|a| {
            a.action_type != "decide"
                && a.action_type != "write"
                && !(a.action_type == "doubt" || a.action_type == "question")
        })
        .collect();

    // 0. Architectural Contradictions & Conflicts
    let mut contradictions = Vec::new();
    for a in actions {
        for rel in &a.relations {
            if rel.relation_type == crate::core::types::RelationType::Contradicts {
                contradictions.push((a, &rel.target_id));
            }
        }
    }
    if !contradictions.is_empty() {
        out.push_str("#### ⚠️ Architectural Contradictions & Conflicts\n");
        for (act, target_id) in &contradictions {
            let ts = act.timestamp.format("%Y-%m-%d").to_string();
            out.push_str(&format!(
                "> [!WARNING]\n> **Contradiction Detected**: [`{}`] ({}) contradicts established decision [`{}`]\n",
                act.id, ts, target_id
            ));
            out.push_str(&format!("> - **Summary**: {}\n", act.summary));
            if let Some(ref r) = act.rationale {
                out.push_str(&format!("> - **Rationale**: {}\n", r));
            }
            out.push('\n');
        }
    }

    // 0. Open Doubts & Technical Inquiries
    if !open_doubts.is_empty() {
        out.push_str("#### ❓ Open Doubts & Unresolved Questions\n");
        for d in &open_doubts {
            let ts = d.timestamp.format("%Y-%m-%d").to_string();
            out.push_str(&format!(
                "> [!WARNING]\n> **Open Doubt [{}]** ({}): {}\n",
                d.id, ts, d.summary
            ));
            if let Some(ref ctx) = d.context_summary {
                out.push_str(&format!("> - **Context**: {}\n", ctx));
            }
            if !d.files.is_empty() {
                out.push_str(&format!(
                    "> - **Target Files**: `{}`\n",
                    d.files.join("`, `")
                ));
            }
            out.push('\n');
        }
    }

    // 1. Active Decisions
    if !decisions.is_empty() {
        out.push_str("#### 1. Architectural Decisions & Constraints\n");
        for d in decisions {
            let ts = d.timestamp.format("%Y-%m-%d").to_string();
            let callout_type = if d.significance.as_deref() == Some("minor") {
                "[!NOTE]\n> **Minor Decision"
            } else {
                "[!IMPORTANT]\n> **Decision"
            };
            out.push_str(&format!(
                "> {callout_type} [{}]** ({}): {}\n",
                d.id, ts, d.summary
            ));
            if let Some(ref r) = d.rationale {
                out.push_str(&format!("> - **Rationale**: {}\n", r));
            }
            if !d.rejected_alternatives.is_empty() {
                out.push_str(&format!(
                    "> - **Rejected Alternatives**: {}\n",
                    d.rejected_alternatives.join("; ")
                ));
            }
            out.push('\n');
        }
    }

    // 2. Touched Symbols
    let mut all_symbols: Vec<String> = actions
        .iter()
        .flat_map(|a| a.symbols.iter().cloned())
        .collect();
    all_symbols.sort();
    all_symbols.dedup();
    if !all_symbols.is_empty() {
        out.push_str("#### 2. Key Code Symbols Referenced\n");
        out.push_str(&format!("`{}`\n\n", all_symbols.join("`, `")));
    }

    // 3. Recent Implementation Writes
    if !writes.is_empty() {
        out.push_str("#### 3. Recent Code Modifications\n");
        for w in writes.iter().take(5) {
            let files = if w.files.is_empty() {
                "".to_string()
            } else {
                format!(" on `{}`", w.files.join(", "))
            };
            let delta_tag = if let Some(ref d) = w.delta_summary {
                format!(" (+{}/-{} lines)", d.lines_added, d.lines_deleted)
            } else {
                String::new()
            };
            out.push_str(&format!(
                "- **[{}]** {}{}{}\n",
                w.id, w.summary, files, delta_tag
            ));
        }
        out.push('\n');
    }

    // 4. Semantic Relations & Lineage
    let mut related_items = Vec::new();
    for a in actions {
        for rel in &a.relations {
            related_items.push(format!(
                "- [{}] {} [{}]",
                a.id, rel.relation_type, rel.target_id
            ));
        }
        if let Some(ref parent) = a.parent_action_id {
            related_items.push(format!("- [{}] caused_by [{parent}]", a.id));
        }
    }
    if !related_items.is_empty() {
        out.push_str("#### 4. Related Actions & Graph Lineage\n");
        for item in &related_items {
            out.push_str(item);
            out.push('\n');
        }
        out.push('\n');
    }

    // 5. Other actions summary
    if !other.is_empty() {
        out.push_str(&format!(
            "*+ {} other actions (debug/plan/read)*\n",
            other.len()
        ));
    }

    out
}

/// Formats a causal chain into an indented tree showing root plan down to leaf execution.
pub fn format_lineage_markdown(target_label: &str, chain: &[KnoxAction]) -> String {
    format_lineage_markdown_with_reason(target_label, chain, None)
}

/// Formats a causal chain with explicit empty reason feedback when no lineage exists.
pub fn format_lineage_markdown_with_reason(
    target_label: &str,
    chain: &[KnoxAction],
    reason: Option<&str>,
) -> String {
    if chain.is_empty() {
        if let Some(r) = reason {
            return format!(
                "### Causal Lineage for `{target_label}`\n*No causal parent chain found (reason: {r}).*"
            );
        } else {
            return format!(
                "### Causal Lineage for `{target_label}`\n*No causal parent chain found.*"
            );
        }
    }

    let mut out = String::with_capacity(1024);
    out.push_str(&format!(
        "### Causal Lineage for `{target_label}` ({} hops)\n\n",
        chain.len()
    ));

    // The chain is returned starting with the queried action and walking back to root ancestor.
    // We reverse it to display chronologically: Root Plan -> Architecture -> Implementation.
    let chronological: Vec<&KnoxAction> = chain.iter().rev().collect();
    for (i, act) in chronological.iter().enumerate() {
        let indent = "    ".repeat(i);
        let prefix = if i == 0 { "── [Root]" } else { "└──" };
        let ts = act.timestamp.format("%Y-%m-%d %H:%M").to_string();
        out.push_str(&format!(
            "{}{} **{}** [`{}`] by `@{}` ({}):\n{}   {}\n",
            indent,
            prefix,
            act.action_type.to_uppercase(),
            act.id,
            act.actor,
            ts,
            indent,
            act.summary
        ));
        if let Some(ref r) = act.rationale {
            out.push_str(&format!("{}   *Rationale*: {}\n", indent, r));
        }
    }

    out
}

/// Formats downstream causal impact (descendants) grouped by file showing blast radius.
pub fn format_impact_markdown_with_reason(
    target_label: &str,
    descendants: &[KnoxAction],
    reason: Option<&str>,
) -> String {
    if descendants.is_empty() {
        if let Some(r) = reason {
            return format!(
                "### Downstream Impact for `{target_label}`\n*No downstream dependent actions found (reason: {r}).*"
            );
        } else {
            return format!(
                "### Downstream Impact for `{target_label}`\n*No downstream dependent actions found.*"
            );
        }
    }

    let mut file_set = std::collections::BTreeSet::new();
    for act in descendants {
        for file in &act.files {
            file_set.insert(file.clone());
        }
    }
    let file_count = file_set.len();
    let action_count = descendants.len();
    let file_noun = if file_count == 1 { "file" } else { "files" };
    let action_noun = if action_count == 1 {
        "action"
    } else {
        "actions"
    };

    let mut out = String::with_capacity(1024);
    out.push_str(&format!(
        "### Downstream Impact for `{target_label}` (Affects {action_count} {action_noun} across {file_count} {file_noun})\n\n"
    ));

    if file_set.is_empty() {
        for (i, act) in descendants.iter().enumerate() {
            let ts = act.timestamp.format("%Y-%m-%d %H:%M").to_string();
            out.push_str(&format!(
                "{}. **{}** [`{}`] by `@{}` ({}):\n   {}\n",
                i + 1,
                act.action_type.to_uppercase(),
                act.id,
                act.actor,
                ts,
                act.summary
            ));
            if let Some(ref r) = act.rationale {
                out.push_str(&format!("   *Rationale*: {}\n", r));
            }
        }
    } else {
        for file in &file_set {
            let acts_for_file: Vec<&KnoxAction> = descendants
                .iter()
                .filter(|a| a.files.contains(file))
                .collect();
            let count = acts_for_file.len();
            let noun = if count == 1 { "action" } else { "actions" };
            out.push_str(&format!("#### `{file}` ({count} {noun})\n"));
            for act in acts_for_file {
                let ts = act.timestamp.format("%Y-%m-%d %H:%M").to_string();
                out.push_str(&format!(
                    "- **{}** [`{}`] by `@{}` ({}): {}\n",
                    act.action_type.to_uppercase(),
                    act.id,
                    act.actor,
                    ts,
                    act.summary
                ));
                if let Some(ref r) = act.rationale {
                    out.push_str(&format!("  *Rationale*: {}\n", r));
                }
            }
            out.push('\n');
        }

        let no_file_acts: Vec<&KnoxAction> =
            descendants.iter().filter(|a| a.files.is_empty()).collect();
        if !no_file_acts.is_empty() {
            out.push_str("#### (other downstream actions)\n");
            for act in no_file_acts {
                let ts = act.timestamp.format("%Y-%m-%d %H:%M").to_string();
                out.push_str(&format!(
                    "- **{}** [`{}`] by `@{}` ({}): {}\n",
                    act.action_type.to_uppercase(),
                    act.id,
                    act.actor,
                    ts,
                    act.summary
                ));
                if let Some(ref r) = act.rationale {
                    out.push_str(&format!("  *Rationale*: {}\n", r));
                }
            }
            out.push('\n');
        }
    }

    out
}

/// Formats guardrails (active decisions, constraint violations, open doubts, and rejected patterns) for target files before editing.
pub fn format_guardrails_markdown(
    files: &[String],
    active_decisions: &[KnoxAction],
    stale_decisions: &[KnoxAction],
    violations: &[String],
    open_doubts: &[KnoxAction],
) -> String {
    format_guardrails_markdown_with_reason(
        files,
        active_decisions,
        stale_decisions,
        violations,
        open_doubts,
        None,
    )
}

/// Formats guardrails with explicit empty reason feedback when no constraints are matched.
pub fn format_guardrails_markdown_with_reason(
    files: &[String],
    active_decisions: &[KnoxAction],
    stale_decisions: &[KnoxAction],
    violations: &[String],
    open_doubts: &[KnoxAction],
    reason: Option<&str>,
) -> String {
    let mut out = String::with_capacity(1024);
    out.push_str(&format!(
        "### Knox Pre-Flight Guardrails ({} target files)\n\n",
        files.len()
    ));

    if !files.is_empty() {
        out.push_str(&format!("**Files**: `{}`\n\n", files.join("`, `")));
    }

    if !violations.is_empty() {
        out.push_str("#### 🚨 Architectural Violations Detected\n");
        for v in violations {
            out.push_str(&format!("> [!CAUTION]\n> **Conflict**: {}\n", v));
        }
        out.push('\n');
    }

    if !open_doubts.is_empty() {
        out.push_str("#### ❓ Open Doubts & Technical Inquiries\n");
        for d in open_doubts {
            out.push_str(&format!(
                "> [!WARNING]\n> **Open Doubt [{}]** ({}): {}\n",
                d.id,
                d.timestamp.format("%Y-%m-%d"),
                d.summary
            ));
            if let Some(ref ctx) = d.context_summary {
                out.push_str(&format!("> - **Context**: {}\n", ctx));
            }
            out.push('\n');
        }
    }

    if active_decisions.is_empty()
        && stale_decisions.is_empty()
        && violations.is_empty()
        && open_doubts.is_empty()
    {
        if let Some(r) = reason {
            out.push_str(&format!("✅ *No restrictive architectural constraints or warnings found for these files (reason: {r}). Proceed with standard implementation.*\n"));
        } else {
            out.push_str("✅ *No restrictive architectural constraints or warnings found for these files. Proceed with standard implementation.*\n");
        }
        return out;
    }

    if !active_decisions.is_empty() {
        out.push_str("#### ⚠️ Active Architectural Constraints\n");
        for d in active_decisions {
            out.push_str(&format!(
                "> [!IMPORTANT]\n> **Decision [{}]** ({}): {}\n",
                d.id,
                d.timestamp.format("%Y-%m-%d"),
                d.summary
            ));
            if let Some(ref r) = d.rationale {
                out.push_str(&format!("> - **Mandatory Rationale**: {}\n", r));
            }
            if !d.rejected_alternatives.is_empty() {
                out.push_str(&format!(
                    "> - **Prohibited Patterns**: {}\n",
                    d.rejected_alternatives.join("; ")
                ));
            }
            out.push('\n');
        }
    }

    if !stale_decisions.is_empty() {
        out.push_str("#### ❌ Previously Rejected or Superseded Anti-Patterns\n");
        for s in stale_decisions {
            out.push_str(&format!(
                "- **Superseded [{}]**: {} *(Do not re-propose this approach)*\n",
                s.id, s.summary
            ));
        }
        out.push('\n');
    }

    out
}
