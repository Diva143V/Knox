//! Typed operations shared by the Knox desktop shell (Tauri IPC adapters).

use std::path::{Path, PathBuf};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::core::config::{KnoxConfig, DEFAULT_DB_FILENAME, detect_project_db};
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::types::{KnoxAction, Project, QueryFilter, QueryResult};
use crate::storage::db::KnoxDb;
use crate::storage::nodes::list_projects;
use crate::storage::queries::{query_actions, search_actions};
use crate::storage::{is_project_egress_allowed, set_project_egress};

/// Partial configuration update payload from the desktop UI.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateConfigParams {
    pub session_timeout_seconds: Option<u64>,
    pub global_mode: Option<bool>,
    pub kg_path: Option<String>,
    pub model_profile: Option<String>,
    pub model_endpoint: Option<String>,
    pub model_api_key: Option<String>,
    pub embedding_model: Option<String>,
    pub chat_model: Option<String>,
    pub allow_cloud_egress: Option<bool>,
    pub stray_db_prompted: Option<bool>,
}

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

/// Legacy stray SQLite database detected outside the canonical global store.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StrayDatabase {
    pub project_path: String,
    pub db_path: String,
    pub action_count: usize,
}

/// Project row enriched with egress permission for desktop listing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectWithEgress {
    pub project: Project,
    pub egress: bool,
}

/// Applies desktop configuration patches and persists to the default config file.
pub fn apply_config_update(cfg: &mut KnoxConfig, params: &UpdateConfigParams) -> KnoxResult<()> {
    if let Some(timeout) = params.session_timeout_seconds {
        cfg.session_timeout = Duration::from_secs(timeout);
    }
    if let Some(mode) = params.global_mode {
        cfg.global_mode = mode;
    }
    if let Some(path_str) = params.kg_path.as_deref().filter(|s| !s.trim().is_empty()) {
        cfg.kg_path = PathBuf::from(path_str.trim());
    }
    if let Some(profile) = &params.model_profile {
        cfg.model_profile = profile.clone();
    }
    if let Some(endpoint) = &params.model_endpoint {
        let trimmed = endpoint.trim();
        cfg.model_endpoint = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(key) = &params.model_api_key {
        let trimmed = key.trim();
        if !trimmed.starts_with('•') && !trimmed.starts_with('*') {
            if trimmed.is_empty() {
                cfg.model_api_key = None;
            } else {
                cfg.model_api_key = Some(trimmed.to_string());
            }
        }
    }
    if let Some(em) = &params.embedding_model {
        let trimmed = em.trim();
        cfg.embedding_model = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(cm) = &params.chat_model {
        let trimmed = cm.trim();
        cfg.chat_model = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
    }
    if let Some(egress) = params.allow_cloud_egress {
        cfg.allow_cloud_egress = egress;
    }
    if let Some(prompted) = params.stray_db_prompted {
        cfg.stray_db_prompted = prompted;
    }

    if let Err(e) = cfg.save_default() {
        tracing::warn!("Failed to persist config to default file: {e}");
    }
    Ok(())
}

/// Lists registered projects with per-project cloud egress flags.
pub fn list_projects_with_egress(db: &KnoxDb) -> KnoxResult<Vec<ProjectWithEgress>> {
    let projects = list_projects(db)?;
    let mut out = Vec::with_capacity(projects.len());
    for project in projects {
        let egress = is_project_egress_allowed(db, project.id.as_str())?;
        out.push(ProjectWithEgress { project, egress });
    }
    Ok(out)
}

/// Delegates egress toggling (thin wrapper for desktop IPC).
pub fn set_project_egress_flag(
    db: &KnoxDb,
    project_id: &str,
    allowed: bool,
) -> KnoxResult<()> {
    set_project_egress(db, project_id, allowed)
}

/// Scans project roots registered in the global database for legacy per-project DB files.
pub fn scan_stray_databases(db: &KnoxDb, kg_path: &Path) -> KnoxResult<Vec<StrayDatabase>> {
    let global_canonical = db
        .path()
        .and_then(|p| std::fs::canonicalize(p).ok())
        .unwrap_or_else(|| {
            std::fs::canonicalize(kg_path).unwrap_or_else(|_| kg_path.to_path_buf())
        });

    let project_paths = db.list_distinct_project_paths()?;
    let mut strays = Vec::new();

    for proj_path_str in project_paths {
        let p = Path::new(&proj_path_str);
        if let Some(candidate) = detect_project_db(p) {
            if std::fs::canonicalize(&candidate).is_ok_and(|c| c == global_canonical) {
                continue;
            }
            let action_count = KnoxDb::count_actions_at_path(&candidate).unwrap_or(0);
            strays.push(StrayDatabase {
                project_path: proj_path_str,
                db_path: candidate.display().to_string(),
                action_count,
            });
        }
    }
    Ok(strays)
}

/// Copies the active database to a new path, reopens it, and updates config.
pub fn relocate_database(
    cfg: &mut KnoxConfig,
    db: &mut KnoxDb,
    new_dir: &str,
) -> KnoxResult<()> {
    let target_dir = PathBuf::from(new_dir.trim());
    let new_path = if target_dir.extension().and_then(|s| s.to_str()) == Some("db") {
        target_dir
    } else {
        target_dir.join(DEFAULT_DB_FILENAME)
    };

    if let Some(parent) = new_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let old_path = cfg.kg_path.clone();
    if old_path.exists() && old_path != new_path && !new_path.exists() {
        let new_path_str = new_path.to_string_lossy().replace('\\', "/");
        db.vacuum_into(&new_path_str).map_err(|e| {
            KnoxError::Database(format!("Failed to copy database: {e}"))
        })?;
    }

    *db = KnoxDb::open(&new_path).map_err(|e| {
        KnoxError::Database(format!(
            "Failed to open database at {}: {e}",
            new_path.display()
        ))
    })?;
    cfg.kg_path = new_path;
    if let Err(e) = cfg.save_default() {
        tracing::warn!("Failed to persist config after relocation: {e}");
    }
    Ok(())
}

fn parse_since_timestamp(since: Option<&str>) -> Option<DateTime<Utc>> {
    since.and_then(|s| {
        DateTime::parse_from_rfc3339(s.trim())
            .ok()
            .map(|dt| dt.with_timezone(&Utc))
    })
}

fn search_via_fts(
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

fn apply_in_memory_filters(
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

/// Executes flexible action queries with FTS fast-path and in-memory refinements.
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
        file_path: params
            .file_path
            .clone()
            .filter(|s| !s.trim().is_empty()),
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::ids::{ActionId, ProjectId};
    use crate::storage::insert_project;

    #[test]
    fn apply_config_update_respects_masked_api_key() {
        let mut cfg = KnoxConfig::default();
        cfg.model_api_key = Some("secret-key-1234".to_string());

        apply_config_update(
            &mut cfg,
            &UpdateConfigParams {
                model_api_key: Some("••••1234".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(cfg.model_api_key.as_deref(), Some("secret-key-1234"));

        apply_config_update(
            &mut cfg,
            &UpdateConfigParams {
                model_api_key: Some("new-secret".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(cfg.model_api_key.as_deref(), Some("new-secret"));
    }

    #[test]
    fn list_projects_with_egress_reflects_toggle() {
        let db = KnoxDb::open_memory().unwrap();
        let proj = Project {
            id: ProjectId::new(),
            name: "Test".to_string(),
            path: "/tmp/test".to_string(),
            remote: None,
            created_at: Utc::now(),
        };
        insert_project(&db, &proj).unwrap();

        let listed = list_projects_with_egress(&db).unwrap();
        assert_eq!(listed.len(), 1);
        assert!(!listed[0].egress);

        set_project_egress_flag(&db, proj.id.as_str(), true).unwrap();
        let listed = list_projects_with_egress(&db).unwrap();
        assert!(listed[0].egress);
    }

    #[test]
    fn cmd_query_actions_filters_by_type() {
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
        crate::storage::nodes::insert_action(&db, &action1).unwrap();
        crate::storage::nodes::insert_action(&db, &action2).unwrap();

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