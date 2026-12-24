//! Transcript ingestion command for Knox.
//! Parses conversational transcripts and persists them into the knowledge graph.

use std::collections::HashSet;
use std::hash::{Hash, Hasher};
use std::path::Path;

use crate::core::error::{KnoxError, KnoxResult};
use crate::core::types::{IngestPreview, IngestReport, KnoxAction};
use crate::ingest::{ingest_bytes_with_tool, ingest_file_with_tool, rules};
use crate::models::router::ModelRouter;
use crate::storage::db::KnoxDb;
use crate::storage::edges::link_follows;
use crate::storage::ingest::{
    find_exact_action_duplicate, is_exact_action_duplicate, record_ingest_log_deduped,
    record_ingest_log_imported,
};
use crate::storage::nodes::insert_action;
use crate::storage::sessions::{end_session, start_session};

pub use crate::storage::ingest::{
    ensure_ingest_offsets_table, get_ingest_offset, prune_ingest_log, set_ingest_offset,
};

/// Explanation of a single ingestion classification decision.
#[derive(Clone, Debug)]
pub struct IngestExplanation {
    pub source_offset: usize,
    pub rule_id: String,
    pub confidence: f64,
    pub reason: String,
    pub action_type: Option<String>,
    pub excluded: bool,
}

/// Persists parsed actions through [`crate::storage::store::KnoxStore`] in a single batch.
pub fn persist_actions_to_store(
    actions: Vec<KnoxAction>,
    tool_detected: String,
    project_scope: Option<&str>,
    store: &dyn crate::storage::store::KnoxStore,
) -> KnoxResult<IngestReport> {
    let project_id = project_scope.and_then(|scope| {
        let lower = scope.to_lowercase();
        store.list_projects().ok().and_then(|list| {
            list.into_iter()
                .find(|p| p.id.as_str() == scope || p.path.to_lowercase() == lower)
                .map(|p| p.id)
        })
    });
    persist_actions_to_store_scoped(actions, tool_detected, project_id, None, store)
}

/// Persists parsed actions with a pre-resolved project and optional actor override.
///
/// When `actor_override` is set, imported actions, the write batch, and the ingest
/// session are all attributed to that actor (used by the gateway to bind imports to the
/// authenticated principal).
pub fn persist_actions_to_store_scoped(
    mut actions: Vec<KnoxAction>,
    tool_detected: String,
    project_id: Option<crate::core::ids::ProjectId>,
    actor_override: Option<&str>,
    store: &dyn crate::storage::store::KnoxStore,
) -> KnoxResult<IngestReport> {
    if actions.is_empty() {
        return Ok(IngestReport {
            tool_detected,
            ..Default::default()
        });
    }

    let actor_override = actor_override.map(str::trim).filter(|s| !s.is_empty());
    let session_actor = actor_override
        .map(ToString::to_string)
        .unwrap_or_else(|| tool_detected.clone());
    if let Some(actor) = actor_override {
        for a in &mut actions {
            a.actor = actor.to_string();
        }
    }
    if let Some(ref project_id) = project_id {
        for a in &mut actions {
            if a.project_id.is_none() {
                a.project_id = Some(project_id.clone());
            }
        }
    }

    let mut files_touched = HashSet::new();
    for a in &actions {
        for f in &a.files {
            files_touched.insert(f.clone());
        }
    }

    let session_id = crate::core::ids::SessionId::new();
    let _ = store.start_session(&session_id, &session_actor, project_id.as_ref());

    let total = actions.len();
    let receipt = store.record_batch(crate::storage::store::WriteBatch {
        project_id,
        session_id: Some(session_id.clone()),
        actor: session_actor,
        actions,
    })?;

    let mut prev_id = None;
    for id in &receipt.committed_ids {
        if let Some(ref prev) = prev_id {
            let _ = store.link_actions(prev, id, "follows");
        }
        prev_id = Some(id.clone());
    }
    let _ = store.end_session(&session_id);

    let actions_imported = receipt.committed_ids.len();
    Ok(IngestReport {
        actions_imported,
        files_touched: files_touched.len(),
        sessions_created: usize::from(actions_imported > 0),
        duplicates_skipped: total.saturating_sub(actions_imported).saturating_sub(receipt.skipped_noise),
        tool_detected,
    })
}

/// Ingests a transcript file into [`crate::storage::store::KnoxStore`].
pub fn cmd_ingest_store(
    transcript_path: &Path,
    store: &dyn crate::storage::store::KnoxStore,
    explain: bool,
) -> KnoxResult<IngestReport> {
    let (tool_detected, actions) = ingest_file_with_tool(transcript_path)?;
    let existing_projects = store.list_projects().unwrap_or_default();
    let inferred = infer_project_path(transcript_path, &actions, &existing_projects);
    let report = persist_actions_to_store(actions, tool_detected, inferred.as_deref(), store)?;
    if explain {
        eprintln!("{}", rules::rule_table_summary());
    }
    Ok(report)
}

/// Ingests raw transcript content into [`crate::storage::store::KnoxStore`].
pub fn cmd_ingest_raw_store(
    content: &str,
    store: &dyn crate::storage::store::KnoxStore,
    actor_override: Option<&str>,
    explain: bool,
) -> KnoxResult<IngestReport> {
    let (mut tool_detected, mut actions) = ingest_bytes_with_tool(content.as_bytes())?;
    if let Some(actor) = actor_override {
        let trimmed = actor.trim();
        if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("auto") {
            tool_detected = trimmed.to_string();
            for a in &mut actions {
                a.actor = trimmed.to_string();
            }
        }
    }
    let report = persist_actions_to_store(actions, tool_detected, None, store)?;
    if explain {
        eprintln!("{}", rules::rule_table_summary());
    }
    Ok(report)
}

/// Ingests git commit history into [`crate::storage::store::KnoxStore`].
pub fn cmd_ingest_git_store(
    project_path: &Path,
    max_commits: usize,
    store: &dyn crate::storage::store::KnoxStore,
) -> KnoxResult<IngestReport> {
    let actions = crate::ingest::git_log::run_git_log(project_path, max_commits)?;
    let project_str = project_path.to_string_lossy().to_string();
    persist_actions_to_store(actions, "git".to_string(), Some(&project_str), store)
}

/// Generates a dry-run transcript preview against [`crate::storage::store::KnoxStore`].
pub fn cmd_preview_store(
    path: Option<&Path>,
    content: Option<&str>,
    store: &dyn crate::storage::store::KnoxStore,
) -> KnoxResult<IngestPreview> {
    let (tool_detected, actions) = if let Some(p) = path {
        ingest_file_with_tool(p)?
    } else if let Some(c) = content {
        ingest_bytes_with_tool(c.as_bytes())?
    } else {
        return Err(KnoxError::ParseError(
            "Neither path nor content provided for preview".to_string(),
        ));
    };

    let existing = store
        .query_actions(&crate::core::types::QueryFilter {
            current_only: false,
            limit: 1000,
            ..Default::default()
        })
        .unwrap_or_default();

    let mut plans_count = 0;
    let mut writes_count = 0;
    let mut debugs_count = 0;
    let mut decisions_count = 0;
    let mut files_set = HashSet::new();
    let mut duplicates_count = 0;

    for a in &actions {
        match a.action_type.as_str() {
            "plan" => plans_count += 1,
            "write" => writes_count += 1,
            "debug" => debugs_count += 1,
            "decide" => decisions_count += 1,
            _ => {}
        }
        for f in &a.files {
            files_set.insert(f.clone());
        }
        if existing
            .iter()
            .any(|e| e.actor == a.actor && e.action_type == a.action_type && e.summary == a.summary)
        {
            duplicates_count += 1;
        }
    }

    let sample_actions = actions.iter().take(6).cloned().collect();
    let mut files_touched: Vec<String> = files_set.into_iter().collect();
    files_touched.sort();

    Ok(IngestPreview {
        tool_detected,
        total_actions: actions.len(),
        plans_count,
        writes_count,
        debugs_count,
        decisions_count,
        files_touched,
        duplicates_count,
        sample_actions,
    })
}

pub fn cmd_ingest(transcript_path: &Path, db: &KnoxDb, explain: bool) -> KnoxResult<IngestReport> {
    let (tool_detected, actions) = ingest_file_with_tool(transcript_path)?;
    if actions.is_empty() {
        return Ok(IngestReport {
            tool_detected,
            ..Default::default()
        });
    }

    let existing_projects = crate::storage::list_projects(db).unwrap_or_default();
    let inferred_project = infer_project_path(transcript_path, &actions, &existing_projects);

    let report =
        persist_actions_with_session(actions, tool_detected, inferred_project.as_deref(), db)?;

    if explain {
        eprintln!("{}", rules::rule_table_summary());
    }

    Ok(report)
}

pub fn cmd_ingest_raw(
    content: &str,
    db: &KnoxDb,
    actor_override: Option<&str>,
    explain: bool,
) -> KnoxResult<IngestReport> {
    let (mut tool_detected, mut actions) = ingest_bytes_with_tool(content.as_bytes())?;
    if actions.is_empty() {
        return Ok(IngestReport {
            tool_detected,
            ..Default::default()
        });
    }

    if let Some(actor) = actor_override {
        let trimmed = actor.trim();
        if !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("auto") {
            tool_detected = trimmed.to_string();
            for a in &mut actions {
                a.actor = trimmed.to_string();
            }
        }
    }

    let report = persist_actions_with_session(actions, tool_detected, None, db)?;

    if explain {
        eprintln!("{}", rules::rule_table_summary());
    }

    Ok(report)
}

pub fn cmd_ingest_git(
    project_path: &Path,
    max_commits: usize,
    db: &KnoxDb,
) -> KnoxResult<IngestReport> {
    let actions = crate::ingest::git_log::run_git_log(project_path, max_commits)?;
    if actions.is_empty() {
        return Ok(IngestReport {
            tool_detected: "git".to_string(),
            ..Default::default()
        });
    }

    let project_str = project_path.to_string_lossy().to_string();
    persist_actions_with_session(actions, "git".to_string(), Some(&project_str), db)
}

pub fn cmd_preview(
    path: Option<&Path>,
    content: Option<&str>,
    db: &KnoxDb,
) -> KnoxResult<IngestPreview> {
    let (tool_detected, actions) = if let Some(p) = path {
        ingest_file_with_tool(p)?
    } else if let Some(c) = content {
        ingest_bytes_with_tool(c.as_bytes())?
    } else {
        return Err(KnoxError::ParseError(
            "Neither path nor content provided for preview".to_string(),
        ));
    };

    let mut plans_count = 0;
    let mut writes_count = 0;
    let mut debugs_count = 0;
    let mut decisions_count = 0;
    let mut files_set = HashSet::new();
    let mut duplicates_count = 0;

    for a in &actions {
        match a.action_type.as_str() {
            "plan" => plans_count += 1,
            "write" => writes_count += 1,
            "debug" => debugs_count += 1,
            "decide" => decisions_count += 1,
            _ => {}
        }

        for f in &a.files {
            files_set.insert(f.clone());
        }

        if is_exact_action_duplicate(db, &a.actor, &a.action_type, &a.summary)? {
            duplicates_count += 1;
        }
    }

    let sample_actions = actions.iter().take(6).cloned().collect();
    let mut files_touched: Vec<String> = files_set.into_iter().collect();
    files_touched.sort();

    Ok(IngestPreview {
        tool_detected,
        total_actions: actions.len(),
        plans_count,
        writes_count,
        debugs_count,
        decisions_count,
        files_touched,
        duplicates_count,
        sample_actions,
    })
}

pub fn ingest_source_hash(
    tool_detected: &str,
    project_scope: Option<&str>,
    offset: usize,
    summary: &str,
) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    tool_detected.hash(&mut hasher);
    project_scope.unwrap_or_default().hash(&mut hasher);
    offset.hash(&mut hasher);
    summary.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

pub fn persist_actions_to_db(
    mut actions: Vec<KnoxAction>,
    tool_detected: String,
    project_scope: Option<&str>,
    active_session_id: Option<&crate::core::ids::SessionId>,
    db: &KnoxDb,
) -> KnoxResult<IngestReport> {
    let (session_id, was_created) = match active_session_id {
        Some(id) => (id.clone(), false),
        None => {
            let session = start_session(db, &tool_detected, project_scope)?;
            (session.id, true)
        }
    };

    let mut files_touched = HashSet::new();
    let mut previous_action_id = None;
    let mut actions_imported = 0;
    let mut duplicates_skipped = 0;

    let project_id = if let Some(scope) = project_scope {
        crate::git::resolve_project_identifier(db, scope)?.map(crate::core::ids::ProjectId::from)
    } else {
        None
    };

    let config = crate::core::config::KnoxConfig::from_env();
    let router =
        ModelRouter::for_project(&config, Some(db), project_id.as_ref().map(|p| p.as_str()));

    for (offset, action) in actions.iter_mut().enumerate() {
        let source_hash = ingest_source_hash(
            &tool_detected,
            project_scope,
            offset,
            action.summary.as_str(),
        );

        let existing_match =
            find_exact_action_duplicate(db, &action.actor, &action.action_type, &action.summary)?;

        let classification = classify_action(action, offset);
        let (rule_id, reason) = classification
            .as_ref()
            .map(|c| (c.rule_id.clone(), c.reason.as_str()))
            .unzip();

        if let Some((existing_id, seen_count)) = existing_match {
            duplicates_skipped += 1;
            crate::storage::ingest::bump_action_seen_count(db, &existing_id, seen_count + 1)?;
            record_ingest_log_deduped(db, &source_hash, offset as i64, rule_id.as_deref(), reason)?;
            continue;
        }

        if action.session_id.is_none() {
            action.session_id = Some(session_id.clone());
        }

        if action.project_id.is_none() && project_id.is_some() {
            action.project_id = project_id.clone();
        }

        for file in &action.files {
            files_touched.insert(file.clone());
        }

        let current_id = insert_action(db, action)?;
        actions_imported += 1;

        if router.is_enabled()
            && let Ok(vec) = router.embed(&action.summary)
            && let Err(e) = crate::storage::embeddings::insert_embedding(
                db,
                &current_id,
                &vec,
                &router.profile.embedding_model,
            )
        {
            tracing::warn!(
                error = %e,
                action_id = %current_id,
                "failed to persist embedding for ingested action"
            );
        }
        record_ingest_log_imported(
            db,
            &source_hash,
            offset as i64,
            rule_id.as_deref(),
            reason,
            &current_id,
        )?;

        if let Some(ref prev_id) = previous_action_id {
            link_follows(db, prev_id, &current_id)?;
        }
        previous_action_id = Some(current_id);
    }

    if was_created {
        end_session(db, &session_id)?;
    }

    Ok(IngestReport {
        actions_imported,
        files_touched: files_touched.len(),
        sessions_created: if was_created && actions_imported > 0 {
            1
        } else {
            0
        },
        duplicates_skipped,
        tool_detected,
    })
}

pub fn cmd_ingest_incremental(
    transcript_path: &Path,
    db: &KnoxDb,
    active_session_id: Option<&crate::core::ids::SessionId>,
    project_scope: Option<&str>,
) -> KnoxResult<IngestReport> {
    if !transcript_path.exists() || !transcript_path.is_file() {
        return Ok(IngestReport::default());
    }

    if let Ok(meta) = std::fs::metadata(transcript_path)
        && meta.len() > crate::ingest::MAX_INGEST_FILE_BYTES
    {
        return Err(crate::core::error::KnoxError::InvalidInput(format!(
            "Transcript file exceeds maximum allowed size ({} MB limit): {}",
            crate::ingest::MAX_INGEST_FILE_BYTES / (1024 * 1024),
            transcript_path.display()
        )));
    }

    let path_key = transcript_path
        .canonicalize()
        .unwrap_or_else(|_| transcript_path.to_path_buf())
        .to_string_lossy()
        .to_string();

    let full_bytes = std::fs::read(transcript_path)?;
    if full_bytes.is_empty() {
        return Ok(IngestReport::default());
    }

    let (mut last_line_offset, _) = get_ingest_offset(db, &path_key)?.unwrap_or((0, 0));

    let full_text = String::from_utf8_lossy(&full_bytes);
    let all_lines: Vec<&str> = full_text.lines().collect();
    let total_lines = all_lines.len();

    if total_lines < last_line_offset {
        last_line_offset = 0;
    }

    if total_lines <= last_line_offset {
        return Ok(IngestReport::default());
    }

    let new_lines_slice = &all_lines[last_line_offset..];
    let new_lines_text = new_lines_slice.join("\n");
    let new_lines_bytes = new_lines_text.as_bytes();

    let (tool_detected, actions) = match ingest_bytes_with_tool(new_lines_bytes) {
        Ok(res) => res,
        Err(_) => {
            if let Ok((detected, full_actions)) = ingest_bytes_with_tool(&full_bytes) {
                let mut found_actions = Vec::new();
                for mapper in crate::ingest::all_mappers() {
                    if mapper.tool_name().eq_ignore_ascii_case(&detected)
                        && let Ok(mapped) = mapper.map(new_lines_bytes)
                    {
                        found_actions = mapped;
                        break;
                    }
                }
                if found_actions.is_empty() && last_line_offset > 0 {
                    found_actions = full_actions
                        .into_iter()
                        .filter(|action| {
                            !is_exact_action_duplicate(
                                db,
                                &action.actor,
                                &action.action_type,
                                &action.summary,
                            )
                            .unwrap_or(false)
                        })
                        .collect();
                }
                (detected, found_actions)
            } else {
                ("generic".to_string(), Vec::new())
            }
        }
    };

    if actions.is_empty() {
        set_ingest_offset(db, &path_key, total_lines, full_bytes.len())?;
        return Ok(IngestReport {
            tool_detected,
            ..Default::default()
        });
    }

    let existing_projects = crate::storage::list_projects(db).unwrap_or_default();
    let inferred = infer_project_path(transcript_path, &actions, &existing_projects);
    let resolved_scope = project_scope.or(inferred.as_deref());

    let report = persist_actions_to_db(
        actions,
        tool_detected,
        resolved_scope,
        active_session_id,
        db,
    )?;

    set_ingest_offset(db, &path_key, total_lines, full_bytes.len())?;

    Ok(report)
}

fn persist_actions_with_session(
    actions: Vec<KnoxAction>,
    tool_detected: String,
    project_scope: Option<&str>,
    db: &KnoxDb,
) -> KnoxResult<IngestReport> {
    persist_actions_to_db(actions, tool_detected, project_scope, None, db)
}

fn classify_action(action: &KnoxAction, _offset: usize) -> Option<rules::RuleMatch> {
    let action_type = action.action_type.as_str();
    let has_files = !action.files.is_empty();

    match action_type {
        "write" => Some(rules::RuleMatch {
            rule_id: "R01".to_string(),
            confidence: 0.90,
            reason: "tool call writes or edits a file".to_string(),
            action_type: Some("write".to_string()),
            excluded: false,
        }),
        "debug" => Some(rules::RuleMatch {
            rule_id: "R10".to_string(),
            confidence: 0.60,
            reason: "error output with exit code or stack trace".to_string(),
            action_type: Some("debug".to_string()),
            excluded: false,
        }),
        "decide" => {
            let confidence = if has_files { 0.80 } else { 0.50 };
            Some(rules::RuleMatch {
                rule_id: "R05".to_string(),
                confidence,
                reason: format!("explicit decision phrasing (file refs: {})", has_files),
                action_type: Some("decide".to_string()),
                excluded: false,
            })
        }
        "plan" => Some(rules::RuleMatch {
            rule_id: "R04".to_string(),
            confidence: 0.60,
            reason: "user imperative with task verb and object".to_string(),
            action_type: Some("plan".to_string()),
            excluded: false,
        }),
        "doubt" => Some(rules::RuleMatch {
            rule_id: "R06".to_string(),
            confidence: 0.70,
            reason: "question classified as doubt".to_string(),
            action_type: Some("doubt".to_string()),
            excluded: false,
        }),
        "dialogue" => Some(rules::RuleMatch {
            rule_id: "R07".to_string(),
            confidence: 0.0,
            reason: "acknowledgement or greeting; excluded as chatter".to_string(),
            action_type: None,
            excluded: true,
        }),
        _ => None,
    }
}

fn infer_project_path(
    transcript_path: &Path,
    actions: &[crate::core::types::KnoxAction],
    existing_projects: &[crate::core::types::Project],
) -> Option<String> {
    let trans_str = transcript_path.to_string_lossy().to_string();

    for proj in existing_projects {
        let norm_proj_path = proj.path.replace('\\', "/").to_lowercase();
        let norm_trans = trans_str.replace('\\', "/").to_lowercase();
        if !norm_proj_path.is_empty() && norm_trans.contains(&norm_proj_path) {
            return Some(proj.path.clone());
        }
        for action in actions {
            for file in &action.files {
                let norm_f = file.replace('\\', "/").to_lowercase();
                if !norm_proj_path.is_empty() && norm_f.contains(&norm_proj_path) {
                    return Some(proj.path.clone());
                }
            }
        }
    }

    if existing_projects.len() == 1 {
        return Some(existing_projects[0].path.clone());
    }

    for action in actions {
        for file in &action.files {
            let p = Path::new(file);
            if p.is_absolute()
                && let Some(parent) = p.parent()
            {
                let parent_str = parent.to_string_lossy().to_string();
                let clean = parent_str
                    .strip_prefix(r"\\?\")
                    .unwrap_or(&parent_str)
                    .to_string();
                if !clean.is_empty() {
                    return Some(clean);
                }
            }
        }
    }

    let mut curr = transcript_path.parent();
    while let Some(dir) = curr {
        let name = dir.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if !name.is_empty()
            && !name.starts_with('.')
            && name != "logs"
            && name != "fixtures"
            && name != "brain"
            && name != "target"
        {
            let path_str = dir.to_string_lossy().to_string();
            let clean = path_str
                .strip_prefix(r"\\?\")
                .unwrap_or(&path_str)
                .to_string();
            if !clean.is_empty() {
                return Some(clean);
            }
        }
        curr = dir.parent();
    }

    transcript_path.parent().map(|p| {
        let s = p.to_string_lossy().to_string();
        s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
    })
}

pub fn format_ingest_report(report: &IngestReport) -> String {
    let mut msg = format!(
        "Ingested {} actions across {} touched files ({} session created, format: {})",
        report.actions_imported,
        report.files_touched,
        report.sessions_created,
        report.tool_detected
    );
    if report.duplicates_skipped > 0 {
        msg.push_str(&format!(
            ", skipped {} duplicate(s)",
            report.duplicates_skipped
        ));
    }
    msg
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn test_cmd_ingest_with_antigravity_fixture() {
        let db = KnoxDb::open_memory().unwrap();
        let fixture_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("fixtures")
            .join("transcript_antigravity.jsonl");

        let report = cmd_ingest(&fixture_path, &db, false).unwrap();
        assert_eq!(report.actions_imported, 6);
        assert_eq!(report.files_touched, 2);
        assert_eq!(report.sessions_created, 1);
        assert_eq!(report.tool_detected, "antigravity");
        let imported_logs =
            crate::storage::ingest::count_ingest_log_by_outcome(&db, "imported").unwrap();
        assert_eq!(imported_logs, 6);

        let second_report = cmd_ingest(&fixture_path, &db, false).unwrap();
        assert_eq!(second_report.actions_imported, 0);
        assert_eq!(second_report.duplicates_skipped, 6);
        let deduped_logs =
            crate::storage::ingest::count_ingest_log_by_outcome(&db, "deduped").unwrap();
        assert_eq!(deduped_logs, 6);
    }

    #[test]
    fn test_cmd_preview_and_ingest_raw() {
        let db = KnoxDb::open_memory().unwrap();
        let raw_md = "## User\nBuild universal ingest\n\n## Assistant\nCreated universal mappers in src/ingest/";

        let preview = cmd_preview(None, Some(raw_md), &db).unwrap();
        assert_eq!(preview.total_actions, 2);

        let report = cmd_ingest_raw(raw_md, &db, None, false).unwrap();
        assert_eq!(report.actions_imported, 2);
    }
}
