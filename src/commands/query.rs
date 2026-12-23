//! Query execution and result formatting command for Knox.
//! Allows searching the knowledge graph by file, actor, keyword, or project.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::core::error::KnoxResult;
use crate::core::types::{KnoxAction, QueryFilter, QueryResult};
use crate::graph::loader::KnoxGraph;
use crate::storage::db::KnoxDb;
use crate::storage::queries::{query_actions, search_actions};

/// Query filter payload from the desktop UI.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct QueryActionsParams {
    pub search: Option<String>,
    pub project: Option<String>,
    #[serde(alias = "filePath")]
    pub file_path: Option<String>,
    pub actor: Option<String>,
    #[serde(alias = "actionType")]
    pub action_type: Option<String>,
    pub since: Option<String>,
    #[serde(alias = "currentOnly")]
    pub current_only: Option<bool>,
    pub limit: Option<usize>,
    pub significance: Option<String>,
    #[serde(alias = "isResolved")]
    pub is_resolved: Option<bool>,
}

fn parse_since_timestamp(since: Option<&str>) -> Option<DateTime<Utc>> {
    since.and_then(|s| {
        DateTime::parse_from_rfc3339(s.trim())
            .ok()
            .map(|dt| dt.with_timezone(&Utc))
    })
}

/// Executes structured action queries through the backend-agnostic [`crate::storage::store::KnoxStore`] seam.
pub fn cmd_query_actions_store(
    store: &dyn crate::storage::store::KnoxStore,
    params: &QueryActionsParams,
) -> KnoxResult<QueryResult> {
    let filter = QueryFilter {
        file_path: params.file_path.clone(),
        project: params.project.clone(),
        actor: params.actor.clone(),
        action_type: params.action_type.clone(),
        since: parse_since_timestamp(params.since.as_deref()),
        current_only: params.current_only.unwrap_or(true),
        limit: params.limit.unwrap_or(100),
        query: params.search.clone(),
        ..Default::default()
    };
    let results = store.query_actions(&filter)?;
    let mut out = QueryResult {
        total_count: results.len(),
        has_more: false,
        reason: results.is_empty().then(|| "no_match".to_string()),
        next: None,
        results,
    };
    apply_in_memory_filters(
        &mut out,
        params.action_type.as_deref(),
        params.search.as_deref(),
        params.significance.as_deref(),
        params.is_resolved,
    );
    Ok(out)
}

/// Full-text search with optional `is_current` post-filtering.
pub fn search_via_fts(
    db: &KnoxDb,
    query: &str,
    limit: usize,
    current_only: bool,
) -> KnoxResult<QueryResult> {
    let actions = search_actions(db, query, limit)?;
    let filtered_actions: Vec<KnoxAction> = if current_only {
        actions.into_iter().filter(|a| a.is_current).collect()
    } else {
        actions
    };
    let count = filtered_actions.len();
    let reason = if count == 0 {
        Some("no_match".to_string())
    } else {
        None
    };
    Ok(QueryResult {
        results: filtered_actions,
        total_count: count,
        has_more: false,
        reason,
        next: None,
    })
}

/// Applies secondary filters in memory when SQL/FTS cannot express the full predicate.
pub fn apply_in_memory_filters(
    result: &mut QueryResult,
    action_type: Option<&str>,
    search: Option<&str>,
    significance: Option<&str>,
    is_resolved: Option<bool>,
) {
    let initial_len = result.results.len();
    if let Some(act_type) = action_type {
        let trimmed_type = act_type.trim().to_lowercase();
        if !trimmed_type.is_empty() {
            result
                .results
                .retain(|a| a.action_type.to_lowercase() == trimmed_type);
        }
    }

    if let Some(sig) = significance {
        let trimmed_sig = sig.trim().to_lowercase();
        if !trimmed_sig.is_empty() {
            result.results.retain(|a| {
                a.significance.as_deref().unwrap_or("major").to_lowercase() == trimmed_sig
            });
        }
    }

    if let Some(resolved) = is_resolved {
        result
            .results
            .retain(|a| a.is_resolved.unwrap_or(true) == resolved);
    }

    if let Some(q) = search {
        let trimmed = q.trim().to_lowercase();
        if !trimmed.is_empty() {
            result.results.retain(|a| {
                a.summary.to_lowercase().contains(&trimmed)
                    || a.files.iter().any(|f| f.to_lowercase().contains(&trimmed))
                    || a.tags.iter().any(|t| t.to_lowercase().contains(&trimmed))
            });
        }
    }

    if result.results.len() != initial_len {
        result.total_count = result.results.len();
    }
}

/// Executes flexible desktop action queries with FTS fast-path and in-memory refinements.
pub fn cmd_query_actions(db: &KnoxDb, params: &QueryActionsParams) -> KnoxResult<QueryResult> {
    let max_limit = params.limit.unwrap_or(50).clamp(1, 500);
    let parsed_since = parse_since_timestamp(params.since.as_deref());
    let current_only_flag = params.current_only.unwrap_or(true);

    if let Some(ref q) = params.search {
        let trimmed = q.trim();
        let no_extra_filters = params.file_path.is_none()
            && params.actor.is_none()
            && params.action_type.is_none()
            && params.project.is_none()
            && parsed_since.is_none()
            && params.significance.is_none()
            && params.is_resolved.is_none();
        if !trimmed.is_empty() && no_extra_filters {
            return search_via_fts(db, trimmed, max_limit, current_only_flag);
        }
    }

    let clean_action_type = params
        .action_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_search = params
        .search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_project = params
        .project
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let filter = QueryFilter {
        file_path: params.file_path.clone().filter(|s| !s.trim().is_empty()),
        actor: params.actor.clone().filter(|s| !s.trim().is_empty()),
        action_type: clean_action_type.clone(),
        query: clean_search.clone(),
        project: clean_project,
        since: parsed_since,
        current_only: current_only_flag,
        limit: max_limit,
        ..Default::default()
    };

    let mut result = query_actions(db, &filter)?;
    apply_in_memory_filters(
        &mut result,
        clean_action_type.as_deref(),
        clean_search.as_deref(),
        params.significance.as_deref(),
        params.is_resolved,
    );
    Ok(result)
}

/// Parses prefix query patterns such as project, actor, and tag.
pub fn parse_prefix_filter(trimmed: &str) -> Option<QueryFilter> {
    if let Some(rest) = trimmed.strip_prefix("project:") {
        Some(QueryFilter {
            project: Some(rest.trim().to_string()),
            ..Default::default()
        })
    } else if let Some(rest) = trimmed.strip_prefix("actor:") {
        Some(QueryFilter {
            actor: Some(rest.trim().to_string()),
            ..Default::default()
        })
    } else {
        trimmed.strip_prefix("tag:").map(|rest| QueryFilter {
            tags: vec![rest.trim().to_string()],
            ..Default::default()
        })
    }
}

/// Executes a query against the Knox knowledge graph.
///
/// 1. Inspects the pattern for prefixes (`project:`, `actor:`, `tag:`) or file paths.
/// 2. If the pattern is a keyword query, attempts full-text search on action summaries.
/// 3. Otherwise executes a filtered query on the database.
pub fn cmd_query(
    pattern: &str,
    db: &KnoxDb,
    _graph: Option<&KnoxGraph>,
    project: Option<String>,
    file: Option<String>,
    limit: Option<usize>,
) -> KnoxResult<QueryResult> {
    let start_instant = std::time::Instant::now();
    let trimmed = pattern.trim();
    let query_limit = limit.unwrap_or(20);

    let res = if let Some(mut filter) = parse_prefix_filter(trimmed) {
        if let Some(p) = project.clone() {
            filter.project = Some(p);
        }
        if let Some(f) = file.clone() {
            filter.file_path = Some(f);
        }
        filter.limit = query_limit;
        query_actions(db, &filter)?
    } else if is_file_pattern(trimmed) {
        let target_file = file.clone().unwrap_or_else(|| trimmed.to_string());
        let filter = QueryFilter {
            file_path: Some(target_file),
            project: project.clone(),
            limit: query_limit,
            ..Default::default()
        };
        query_actions(db, &filter)?
    } else {
        let fts_results = crate::storage::queries::search_actions_scoped(
            db,
            trimmed,
            project.as_deref(),
            file.as_deref(),
            query_limit,
        )?;
        if !fts_results.is_empty() {
            let count = fts_results.len();
            QueryResult {
                results: fts_results,
                total_count: count,
                has_more: false,
                reason: None,
                next: None,
            }
        } else {
            let filter = QueryFilter {
                file_path: Some(file.unwrap_or_else(|| trimmed.to_string())),
                project: project.clone(),
                limit: query_limit,
                ..Default::default()
            };
            query_actions(db, &filter)?
        }
    };

    let latency_ms = start_instant.elapsed().as_millis() as u64;
    crate::storage::record_query_log_best_effort(
        db,
        &crate::core::types::QueryLogEntry {
            id: format!("ql_{}", uuid::Uuid::new_v4().simple()),
            ts_ms: chrono::Utc::now().timestamp_millis(),
            tool: "knox_query".to_string(),
            project_id: project,
            rows: res.results.len(),
            tokens: 0,
            latency_ms,
            reason: res.reason.clone(),
        },
    );

    Ok(res)
}

/// Determines whether a search string resembles a file path.
pub fn is_file_pattern(pattern: &str) -> bool {
    pattern.contains('/')
        || pattern.contains('\\')
        || pattern.ends_with(".rs")
        || pattern.ends_with(".md")
        || pattern.ends_with(".json")
        || pattern.ends_with(".toml")
        || pattern.ends_with(".txt")
}

/// Formats a `QueryResult` into a human-readable table for terminal display.
pub fn format_query_results_table(result: &QueryResult) -> String {
    if result.results.is_empty() {
        return "No actions found matching the query.".to_string();
    }

    let mut lines = Vec::new();
    lines.push(format!(
        "{:<8} | {:<12} | {:<8} | {:<40} | {:<19}",
        "ID", "ACTOR", "TYPE", "SUMMARY", "TIMESTAMP"
    ));
    lines.push("-".repeat(95));

    for action in &result.results {
        let short_id = if action.id.as_str().len() > 8 {
            &action.id.as_str()[..8]
        } else {
            action.id.as_str()
        };

        let summary = truncate_summary(&action.summary, 40);
        let time_str = action.timestamp.format("%Y-%m-%d %H:%M:%S").to_string();

        lines.push(format!(
            "{:<8} | {:<12} | {:<8} | {:<40} | {:<19}",
            short_id, action.actor, action.action_type, summary, time_str
        ));
    }

    if result.has_more {
        lines.push(format!(
            "\n... and {} more results (use --limit to expand)",
            result.total_count - result.results.len()
        ));
    }

    lines.join("\n")
}

/// Formats a `QueryResult` into pretty-printed JSON.
pub fn format_query_results_json(result: &QueryResult) -> KnoxResult<String> {
    serde_json::to_string_pretty(result).map_err(crate::core::error::KnoxError::Json)
}

/// Truncates summary to max length safely.
fn truncate_summary(s: &str, max: usize) -> String {
    if s.chars().count() > max {
        let mut truncated: String = s.chars().take(max - 3).collect();
        truncated.push_str("...");
        truncated
    } else {
        s.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::ids::ActionId;
    use crate::core::types::KnoxAction;
    use crate::storage::nodes::insert_action;
    use chrono::Utc;

    #[test]
    fn test_cmd_query_by_file_and_fts() {
        let db = KnoxDb::open_memory().unwrap();

        let action = KnoxAction {
            id: ActionId::new(),
            actor: "antigravity".to_string(),
            action_type: "write".to_string(),
            summary: "Implemented parser grammar rules".to_string(),
            files: vec!["src/parser.rs".to_string()],
            tags: vec![],
            confidence: None,
            timestamp: Utc::now(),
            session_id: None,
            parent_action_id: None,
            supersedes: None,
            is_current: true,
            ..Default::default()
        };
        insert_action(&db, &action).unwrap();

        // Query by file path
        let res_file = cmd_query("src/parser.rs", &db, None, None, None, None).unwrap();
        assert_eq!(res_file.results.len(), 1);
        assert_eq!(res_file.results[0].id, action.id);

        // Query by keyword
        let res_kw = cmd_query("grammar", &db, None, None, None, None).unwrap();
        assert_eq!(res_kw.results.len(), 1);
        assert_eq!(res_kw.results[0].id, action.id);

        // Table formatting
        let table = format_query_results_table(&res_kw);
        assert!(table.contains("antigravity"));
        assert!(table.contains("parser"));
    }

    #[test]
    fn cmd_query_actions_filters_by_type_desktop() {
        let db = KnoxDb::open_memory().unwrap();
        let action1 = KnoxAction {
            id: ActionId::new(),
            actor: "human".to_string(),
            action_type: "decide".to_string(),
            summary: "Decided on SQLite".to_string(),
            files: vec![],
            tags: vec![],
            confidence: None,
            timestamp: Utc::now(),
            session_id: None,
            parent_action_id: None,
            supersedes: None,
            is_current: true,
            ..Default::default()
        };
        let mut action2 = action1.clone();
        action2.id = ActionId::new();
        action2.action_type = "write".to_string();
        action2.summary = "Wrote code".to_string();
        insert_action(&db, &action1).unwrap();
        insert_action(&db, &action2).unwrap();

        let res = cmd_query_actions(
            &db,
            &QueryActionsParams {
                action_type: Some("decide".to_string()),
                current_only: Some(false),
                limit: Some(50),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(res.results.len(), 1);
        assert_eq!(res.results[0].action_type, "decide");
    }
}
