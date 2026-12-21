//! IPC handlers for database maintenance, relocation, and stray-DB migration.

use knox::commands::migrate::migration_consolidate;
use knox::commands::{
    relocate_database as relocate_knox_database, scan_stray_databases as scan_stray_knox_databases,
};
use knox::storage::db::StorageStats;
use tauri::State;

use crate::AppState;

use super::dto::{ConfigDto, StrayDatabaseDto};

/// Fetches storage and health telemetry (size, WAL size, counts, schema version).
#[tauri::command]
pub async fn get_db_stats(state: State<'_, AppState>) -> Result<StorageStats, String> {
    let cfg_arc = state.config.clone();
    let db_arc = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let kg_path = {
            let cfg = cfg_arc.blocking_lock();
            cfg.kg_path.clone()
        };
        let db = db_arc.blocking_lock();
        db.get_storage_stats(Some(&kg_path))
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Executes a SQLite PRAGMA integrity_check against the active database.
#[tauri::command]
pub async fn run_db_integrity(state: State<'_, AppState>) -> Result<String, String> {
    let db_arc = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db_arc.blocking_lock();
        db.integrity_check().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reclaims unused disk space and defragments SQLite pages via VACUUM.
#[tauri::command]
pub async fn run_db_vacuum(state: State<'_, AppState>) -> Result<String, String> {
    let db_arc = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db_arc.blocking_lock();
        db.vacuum().map_err(|e| e.to_string())?;
        Ok("Database vacuum completed successfully.".to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Scans known project directories for legacy stray SQLite databases.
#[tauri::command]
pub async fn scan_stray_databases(
    state: State<'_, AppState>,
) -> Result<Vec<StrayDatabaseDto>, String> {
    let db_arc = state.db.clone();
    let cfg_arc = state.config.clone();
    tokio::task::spawn_blocking(move || {
        let kg_path = {
            let cfg = cfg_arc.blocking_lock();
            cfg.kg_path.clone()
        };
        let db = db_arc.blocking_lock();
        scan_stray_knox_databases(&db, &kg_path)
            .map(|rows| rows.into_iter().map(StrayDatabaseDto::from).collect())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Consolidates a legacy stray project SQLite database into the active global database.
#[tauri::command]
pub async fn consolidate_stray_database(
    state: State<'_, AppState>,
    path: String,
) -> Result<knox::commands::migrate::ConsolidationReport, String> {
    let db_arc = state.db.clone();
    tokio::task::spawn_blocking(move || {
        let db = db_arc.blocking_lock();
        let src_path = std::path::PathBuf::from(path);
        migration_consolidate(&db, &src_path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Relocates the active database to a new directory or file path.
#[tauri::command]
pub async fn relocate_database(
    state: State<'_, AppState>,
    new_dir: String,
) -> Result<ConfigDto, String> {
    let db_arc = state.db.clone();
    let cfg_arc = state.config.clone();
    tokio::task::spawn_blocking(move || {
        let mut cfg = cfg_arc.blocking_lock();
        let mut db = db_arc.blocking_lock();
        relocate_knox_database(&mut cfg, &mut db, &new_dir).map_err(|e| e.to_string())?;
        Ok(ConfigDto::from_config(&cfg))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reveals the SQLite database folder in the OS file explorer.
#[tauri::command]
pub async fn reveal_db_folder(state: State<'_, AppState>) -> Result<(), String> {
    let path = {
        let cfg = state.config.lock().await;
        cfg.kg_path.clone()
    };
    tokio::task::spawn_blocking(move || crate::util::reveal::reveal_path_in_explorer(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use knox::core::config::KnoxConfig;
    use knox::storage::db::KnoxDb;
    use std::sync::Arc;
    use tokio::sync::Mutex;

    #[tokio::test]
    async fn test_db_maintenance_flow() {
        let config = KnoxConfig::default();
        let db = KnoxDb::open_memory().unwrap();
        let state = AppState {
            db: Arc::new(Mutex::new(db)),
            config: Arc::new(Mutex::new(config)),
        };

        let integrity = {
            let db = state.db.lock().await;
            db.integrity_check().unwrap()
        };
        assert_eq!(integrity.to_lowercase(), "ok");

        {
            let db = state.db.lock().await;
            db.vacuum().unwrap();
            let stats = db.get_storage_stats(None).unwrap();
            assert!(stats.schema_version >= 3);
        }
    }
}
