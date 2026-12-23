//! Shared runtime storage resolver honoring `KNOX_STORE` (`ADR-0001`).

use std::path::Path;
use std::sync::Arc;

use crate::broker::BrokeredRelateStore;
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::profile::{ProfileId, ProfilePaths};
use crate::storage::db::KnoxDb;
use crate::storage::sqlite_adapter::SqliteAdapter;
use crate::storage::store::KnoxStore;

/// Returns `true` only when the user explicitly opted into legacy SQLite mode (`KNOX_STORE=sqlite`).
pub fn is_legacy_sqlite_mode() -> bool {
    std::env::var("KNOX_STORE")
        .map(|v| v.trim().eq_ignore_ascii_case("sqlite"))
        .unwrap_or(false)
}

/// Opens the default runtime [`KnoxStore`] for `profile_id`.
///
/// Defaults to [`BrokeredRelateStore`] (RelateDB Parquet + single-writer broker).
/// Falls back to [`SqliteAdapter`] **only** when `KNOX_STORE=sqlite` is explicitly set.
pub fn open_default_store(
    profile_id: &ProfileId,
    legacy_db_path: Option<&Path>,
) -> KnoxResult<Arc<dyn KnoxStore>> {
    if is_legacy_sqlite_mode() {
        let path = legacy_db_path.ok_or_else(|| {
            KnoxError::InvalidInput(
                "KNOX_STORE=sqlite requires a legacy SQLite database path".to_string(),
            )
        })?;
        let db = KnoxDb::open(path)?;
        return Ok(Arc::new(SqliteAdapter::new(db)));
    }
    let paths = ProfilePaths::resolve(profile_id.clone());
    let store = BrokeredRelateStore::open(paths).map_err(|err| {
        KnoxError::Database(format!(
            "RelateDB open failed ({err}). Set KNOX_STORE=sqlite to explicitly run legacy SQLite mode."
        ))
    })?;
    Ok(Arc::new(store))
}
