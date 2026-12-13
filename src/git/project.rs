//! Project identifier resolution helpers that combine storage lookups with Git remote detection.

use std::path::Path;

use rusqlite::{Connection, params};

use crate::core::error::KnoxResult;
use crate::core::ids::ProjectId;
use crate::core::remote::normalize_remote_url;
use crate::git::remote::detect_remote;
use crate::storage::db::KnoxDb;

/// Returns a normalized remote URL when `identifier` is or resolves to a Git remote.
pub fn remote_hint_for_identifier(identifier: &str) -> Option<String> {
    let clean_path = identifier
        .strip_prefix(r"\\?\")
        .unwrap_or(identifier)
        .trim_end_matches(['\\', '/']);
    normalize_remote_url(clean_path).or_else(|| {
        let p = Path::new(clean_path);
        if p.exists() {
            detect_remote(p)
        } else {
            None
        }
    })
}

/// Resolves a project identifier, including Git remote hints from the filesystem.
pub fn resolve_project_identifier(db: &KnoxDb, identifier: &str) -> KnoxResult<Option<String>> {
    let hint = remote_hint_for_identifier(identifier);
    crate::storage::sessions::resolve_project_identifier(db, identifier, hint.as_deref())
}

/// Resolves or creates a project row for a repository path, detecting remotes when possible.
pub fn resolve_or_create_project(db: &KnoxDb, project_path: &Path) -> KnoxResult<ProjectId> {
    let canonical = project_path
        .canonicalize()
        .unwrap_or_else(|_| project_path.to_path_buf());
    let hint = detect_remote(&canonical);
    crate::storage::sessions::resolve_or_create_project_with_remote(db, &canonical, hint.as_deref())
}

/// Backfills `projects.remote` from local `.git/config` for rows that still have NULL remote.
pub fn backfill_project_remotes(conn: &Connection) -> KnoxResult<()> {
    let mut stmt = conn.prepare("SELECT id, path FROM projects WHERE remote IS NULL")?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;

    for (proj_id, proj_path) in rows {
        let clean_path = proj_path
            .strip_prefix(r"\\?\")
            .unwrap_or(&proj_path)
            .trim_end_matches(['\\', '/']);
        let p = Path::new(clean_path);
        if p.exists()
            && let Some(normalized_remote) = detect_remote(p)
        {
            conn.execute(
                "UPDATE projects SET remote = ?1 WHERE id = ?2",
                params![normalized_remote, proj_id],
            )?;
        }
    }
    Ok(())
}