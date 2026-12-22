use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::core::error::KnoxResult;
use crate::core::profile::{ProfilePaths, shared_decisions_path};
use crate::core::types::KnoxAction;
use crate::storage::db::KnoxDb;
use crate::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};
use crate::storage::snapshot::export_sqlite_snapshot;
use crate::storage::store::{KnoxStore, WriteBatch};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MigrationParityReport {
    pub sqlite_actions: usize,
    pub relate_actions: usize,
    pub skipped_noise: usize,
    pub migrated_edges: usize,
    pub migrated_closed_sessions: usize,
    pub migrated_guardrails: usize,
    pub migrated_file_links: usize,
    pub migrated_symbol_links: usize,
    pub backup_created: bool,
    pub backup_path: Option<String>,
}

pub fn migrate_sqlite_to_relate(
    sqlite_path: &Path,
    profile: &ProfilePaths,
) -> KnoxResult<MigrationParityReport> {
    profile.ensure_dirs()?;
    let mut backup_os = sqlite_path.as_os_str().to_os_string();
    backup_os.push(".v11.bak");
    let backup_path = std::path::PathBuf::from(backup_os);
    let backup_created = if sqlite_path.exists() && !backup_path.exists() {
        fs::copy(sqlite_path, &backup_path)?;
        true
    } else {
        backup_path.exists()
    };

    let db = KnoxDb::open(sqlite_path)?;
    let snapshot = export_sqlite_snapshot(&db)?;
    let sqlite_count = snapshot.actions.len();
    let migrated_file_links: usize = snapshot.files_by_action.values().map(Vec::len).sum();
    let migrated_symbol_links: usize = snapshot.symbols_by_action.values().map(Vec::len).sum();

    let config = RelateConfig::new(&profile.store_dir, OpenMode::ReadWrite);
    let relate = RelateAdapter::open(config)?;
    let receipt = relate.record_with_links(
        WriteBatch {
            actor: "migration".to_string(),
            actions: snapshot.actions,
            ..Default::default()
        },
        &snapshot.files_by_action,
        &snapshot.symbols_by_action,
    )?;
    let (migrated_edges, migrated_closed_sessions, migrated_guardrails) = relate
        .record_migration_extras(
            snapshot.edges,
            snapshot.closed_sessions,
            snapshot.guardrails,
        )?;

    Ok(MigrationParityReport {
        sqlite_actions: sqlite_count,
        relate_actions: receipt.committed_ids.len(),
        skipped_noise: receipt.skipped_noise,
        migrated_edges,
        migrated_closed_sessions,
        migrated_guardrails,
        migrated_file_links,
        migrated_symbol_links,
        backup_created,
        backup_path: Some(backup_path.display().to_string()),
    })
}

pub fn export_shared_decisions_jsonl(
    repo_root: &Path,
    actions: &[KnoxAction],
) -> KnoxResult<usize> {
    let out_path = shared_decisions_path(repo_root);
    if let Some(parent) = out_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .open(&out_path)?;
    let mut count = 0usize;
    for action in actions {
        let kind = action.action_type.to_ascii_lowercase();
        if matches!(kind.as_str(), "decision" | "guardrail" | "adr") {
            writeln!(file, "{}", serde_json::to_string(action)?)?;
            count += 1;
        }
    }
    Ok(count)
}

pub fn import_shared_decisions_jsonl(
    repo_root: &Path,
    store: &dyn KnoxStore,
    actor: &str,
) -> KnoxResult<usize> {
    let in_path = shared_decisions_path(repo_root);
    if !in_path.exists() {
        return Ok(0);
    }
    let file = OpenOptions::new().read(true).open(&in_path)?;
    let reader = BufReader::new(file);
    let mut actions = Vec::new();
    for line in reader.lines() {
        let line = line?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        actions.push(serde_json::from_str::<KnoxAction>(trimmed)?);
    }
    let receipt = store.record_batch(WriteBatch {
        actor: actor.to_string(),
        actions,
        ..Default::default()
    })?;
    Ok(receipt.committed_ids.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::ids::ActionId;
    use crate::core::profile::ProfileId;

    #[test]
    fn test_migrate_sqlite_to_relate_v9_full_parity_and_pagination() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("source.db");
        let db = KnoxDb::open(&db_path).unwrap();
        crate::storage::snapshot::seed_migration_test_fixture(&db).unwrap();

        let profile_paths = ProfilePaths::resolve_under(
            dir.path().to_path_buf(),
            ProfileId::sanitize("test-mig"),
            None,
        );

        let report = migrate_sqlite_to_relate(&db_path, &profile_paths).unwrap();
        assert_eq!(report.sqlite_actions, 1005);
        assert_eq!(report.relate_actions, 1005);
        assert_eq!(report.skipped_noise, 0);
        assert_eq!(report.migrated_file_links, 1);
        assert_eq!(report.migrated_symbol_links, 1);
        assert_eq!(report.migrated_edges, 1);
        assert_eq!(report.migrated_closed_sessions, 1);
        assert_eq!(report.migrated_guardrails, 1);
        assert!(report.backup_created);

        let relate = RelateAdapter::open(RelateConfig::new(
            &profile_paths.store_dir,
            OpenMode::Follow,
        ))
        .unwrap();
        let (actions, _, _, _) = relate.counts().unwrap();
        assert_eq!(actions, 1005);
        let trace = relate
            .trace(
                crate::storage::store::TraceAnchor::Action(ActionId::from("act-0002")),
                crate::storage::store::TraceOpts::default(),
            )
            .unwrap();
        assert!(
            trace.markdown.contains("act-0001") || trace.markdown.contains("depends_on"),
            "expected migrated v9 edge in trace output: {}",
            trace.markdown
        );
    }
}
