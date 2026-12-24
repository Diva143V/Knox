//! Shared local review for the CLI and stdio MCP.

use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;

use crate::core::error::KnoxResult;
use crate::git::review::{ReviewCheckout, ReviewMode};
use crate::storage::store::{GuardrailCheck, GuardrailReport, KnoxStore};

const MAX_CHANGED_PATHS: usize = 200;

#[derive(Debug, Serialize)]
pub struct ChangeReview {
    mode: ReviewMode,
    project: String,
    head_revision: Option<String>,
    status: &'static str,
    pub strict_failed: bool,
    files: Vec<FileEvidence>,
    omitted_paths: usize,
    guardrails: GuardrailReport,
}

#[derive(Debug, Serialize)]
struct FileEvidence {
    path: String,
    coverage: &'static str,
    indexed_revision: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct IndexReadiness {
    project: String,
    head_revision: Option<String>,
    indexed_files: usize,
    files_indexed_at_head: usize,
}

impl IndexReadiness {
    pub fn render(&self) -> String {
        format!(
            "Code Layer for {}: {} tracked file(s), {} indexed at HEAD ({})",
            self.project,
            self.indexed_files,
            self.files_indexed_at_head,
            self.head_revision.as_deref().unwrap_or("unborn")
        )
    }
}

fn repository_name(checkout: &ReviewCheckout) -> String {
    checkout
        .root
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| checkout.root.to_string_lossy().into_owned())
}

pub(crate) fn local_project(
    store: &dyn KnoxStore,
    checkout: &ReviewCheckout,
    explicit: Option<&str>,
) -> KnoxResult<String> {
    let repository = repository_name(checkout);
    let resolved = store.list_projects()?.into_iter().find(|project| {
        Path::new(&project.path)
            .canonicalize()
            .is_ok_and(|path| path == checkout.root)
            && explicit.is_none_or(|id| {
                id == project.id.as_str()
                    || id == project.name
                    || project.remote.as_deref() == Some(id)
            })
    });
    Ok(resolved
        .map(|project| project.id.0)
        .or_else(|| explicit.map(str::to_owned))
        .unwrap_or(repository))
}

pub fn index_readiness(store: &dyn KnoxStore, workspace: &Path) -> KnoxResult<IndexReadiness> {
    let checkout = ReviewCheckout::discover(workspace)?;
    let project = repository_name(&checkout);
    let indexed = store.indexed_code_files(&project)?;
    let files_indexed_at_head = indexed
        .iter()
        .filter(|file| checkout.head.is_some() && file.revision == checkout.head)
        .count();
    Ok(IndexReadiness {
        project,
        head_revision: checkout.head,
        indexed_files: indexed.len(),
        files_indexed_at_head,
    })
}

pub fn review_changes(
    store: &dyn KnoxStore,
    workspace: &Path,
    mode: ReviewMode,
    mut check: GuardrailCheck,
) -> KnoxResult<ChangeReview> {
    let checkout = ReviewCheckout::discover(workspace)?;
    let (changes, omitted_paths) = checkout.changed_paths(mode, MAX_CHANGED_PATHS)?;
    let repository = repository_name(&checkout);
    let project = local_project(store, &checkout, check.project.as_deref())?;
    check.project = Some(project.clone());
    let indexed: HashMap<_, _> = store
        .indexed_code_files(&repository)?
        .into_iter()
        .map(|file| (file.path.clone(), file))
        .collect();
    check.files = changes.iter().map(|change| change.path.clone()).collect();
    let strict = check.strict;
    let has_changes = !changes.is_empty();
    let guardrails = if has_changes {
        store.check_guardrails(check)?
    } else {
        GuardrailReport {
            passed: true,
            ..Default::default()
        }
    };
    let files: Vec<_> = changes
        .into_iter()
        .map(|change| {
            let indexed_file =
                indexed.get(&crate::ingest::graphify::normalize_repo_path(&change.path));
            let coverage = match (indexed_file, change.content_hash.as_deref()) {
                (Some(file), Some(hash))
                    if file.content_hash == hash && file.revision == checkout.head =>
                {
                    "covered"
                }
                (Some(_), Some(_)) => "stale",
                (None, Some(_)) => "missing",
                (_, None) => "unavailable",
            };
            FileEvidence {
                path: change.path,
                coverage,
                indexed_revision: indexed_file.and_then(|file| file.revision.clone()),
            }
        })
        .collect();
    let incomplete = omitted_paths > 0 || files.iter().any(|file| file.coverage != "covered");
    let status = if incomplete {
        "incomplete"
    } else if !guardrails.passed {
        "violations"
    } else if has_changes {
        "clear"
    } else {
        "no_changes"
    };
    Ok(ChangeReview {
        mode,
        project,
        head_revision: checkout.head,
        status,
        strict_failed: strict && (incomplete || !guardrails.passed),
        files,
        omitted_paths,
        guardrails,
    })
}

impl ChangeReview {
    pub fn render(&self) -> String {
        let mut lines = vec![format!(
            "Change review ({:?}): {}. {} path(s) reviewed, {} omitted.",
            self.mode,
            self.status,
            self.files.len(),
            self.omitted_paths
        )];
        if let Some(head) = &self.head_revision {
            lines.push(format!("HEAD: {head}"));
        }
        for file in &self.files {
            lines.push(format!(
                "  {}: {}{}",
                file.path,
                file.coverage,
                file.indexed_revision
                    .as_ref()
                    .map(|revision| format!(" (indexed at {revision})"))
                    .unwrap_or_default()
            ));
        }
        for violation in &self.guardrails.violations {
            lines.push(format!("  Guardrail: {violation}"));
        }
        for warning in &self.guardrails.warnings {
            lines.push(format!("  Warning: {warning}"));
        }
        lines.join("\n")
    }
}
