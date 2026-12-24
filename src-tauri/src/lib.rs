//! Knox Desktop Tauri application library.

pub mod commands;
pub mod util;

use knox::core::config::KnoxConfig;
use knox::core::profile::{ProfileId, ProfilePaths};
use knox::storage::db::KnoxDb;
use knox::storage::runtime::open_default_store;
#[cfg(test)]
use knox::storage::sqlite_adapter::SqliteAdapter;
use knox::storage::store::KnoxStore;
use std::sync::Arc;
use tauri::{
    Emitter, Manager, WindowEvent,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};
use tokio::sync::Mutex;

/// Shared state available to all Tauri command invocations.
pub struct AppState {
    pub store: Arc<dyn KnoxStore>,
    pub profile_paths: ProfilePaths,
    pub legacy_db: Option<Arc<Mutex<KnoxDb>>>,
    pub config: Arc<Mutex<KnoxConfig>>,
    pub ask_cancel: Arc<std::sync::atomic::AtomicBool>,
}

impl AppState {
    #[cfg(test)]
    pub fn from_memory(db: KnoxDb, config: KnoxConfig) -> Self {
        let shared = Arc::new(std::sync::Mutex::new(db));
        let store: Arc<dyn KnoxStore> = Arc::new(SqliteAdapter::from_shared(shared));
        Self {
            store,
            profile_paths: ProfilePaths::resolve(ProfileId::sanitize("test")),
            legacy_db: Some(Arc::new(Mutex::new(KnoxDb::open_memory().unwrap()))),
            config: Arc::new(Mutex::new(config)),
        }
    }
}

/// Logs a fatal startup or runtime error to stderr and the system temporary directory.
fn write_fatal_error(msg: &str) {
    eprintln!("{msg}");
    let temp_log = std::env::temp_dir().join("knox-desktop-error.log");
    if let Err(e) = std::fs::write(&temp_log, msg) {
        eprintln!(
            "Failed to write fatal error log to {}: {e}",
            temp_log.display()
        );
    }
    if let Ok(cwd) = std::env::current_dir()
        && cwd != std::env::temp_dir()
    {
        let cwd_log = cwd.join("knox-desktop-error.log");
        if let Err(e) = std::fs::write(&cwd_log, msg) {
            eprintln!(
                "Failed to write fatal error log to {}: {e}",
                cwd_log.display()
            );
        }
    }
}

/// Initializes the SQLite database or exits cleanly on fatal error.
fn init_db(kg_path: &std::path::Path) -> KnoxDb {
    match knox::open_knox_db(kg_path) {
        Ok(db) => db,
        Err(e) => {
            let msg = format!("Failed to initialize Knox SQLite database: {e}");
            write_fatal_error(&msg);
            std::process::exit(1);
        }
    }
}

/// Configures the system tray icon, menu items, and event handlers.
fn setup_tray(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(app, "show", "Show Knox", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Knox", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Knox 🛡️ Knowledge Graph");

    // Explicitly embed official 32x32 Knox logo for system tray
    if let Ok(tray_icon) = tauri::image::Image::from_bytes(include_bytes!("../icons/32x32.png")) {
        builder = builder.icon(tray_icon);
    } else if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    // Set high-res 128x128 Knox logo for main window & Windows taskbar
    if let (Some(window), Ok(win_icon)) = (
        app.get_webview_window("main"),
        tauri::image::Image::from_bytes(include_bytes!("../icons/128x128.png")),
    ) {
        let _ = window.set_icon(win_icon);
    }

    let _ = builder
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "quit" => {
                if let Some(state) = app.try_state::<AppState>() {
                    let _ = state.store.compact();
                    if let Some(legacy) = &state.legacy_db
                        && let Ok(db) = legacy.try_lock()
                    {
                        let _ = db.checkpoint_truncate();
                    }
                }
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
        })
        .build(app);

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }

    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let mut last_mtime: Option<std::time::SystemTime> = None;
        let mut last_wal_mtime: Option<std::time::SystemTime> = None;
        let mut last_wal_len: u64 = 0;

        loop {
            tokio::time::sleep(tokio::time::Duration::from_millis(1500)).await;

            let (target_path, has_legacy) = if let Some(state) = handle.try_state::<AppState>() {
                let conf = state.config.lock().await;
                let path = if state.legacy_db.is_some() {
                    conf.kg_path.clone()
                } else {
                    state.profile_paths.store_dir.clone()
                };
                (path, state.legacy_db.is_some())
            } else {
                break;
            };

            let wal_path = if has_legacy {
                std::path::PathBuf::from(format!("{}-wal", target_path.display()))
            } else {
                target_path.join("knox.wal")
            };

            let cur_mtime = std::fs::metadata(&target_path)
                .and_then(|m| m.modified())
                .ok();
            let wal_meta = std::fs::metadata(&wal_path).ok();
            let cur_wal_mtime = wal_meta.as_ref().and_then(|m| m.modified().ok());
            let cur_wal_len = wal_meta.as_ref().map(|m| m.len()).unwrap_or(0);

            let changed = matches!((last_mtime, cur_mtime), (Some(prev), Some(cur)) if cur > prev)
                || matches!((last_wal_mtime, cur_wal_mtime), (Some(prev), Some(cur)) if cur > prev)
                || (last_wal_len != cur_wal_len && cur_wal_len > 0);

            if last_mtime.is_some() && changed {
                let _ = handle.emit("knox://db-changed", ());
            }

            last_mtime = cur_mtime;
            last_wal_mtime = cur_wal_mtime;
            last_wal_len = cur_wal_len;
        }
    });

    Ok(())
}

/// Prevents window destruction on close request, hiding to system tray instead.
fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        let _ = window.hide();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config = KnoxConfig::from_env();
    let legacy_db = if knox::storage::runtime::is_legacy_sqlite_mode() {
        Some(Arc::new(Mutex::new(init_db(&config.kg_path))))
    } else {
        None
    };
    let profile_id = ProfileId::from_db_path(&config.kg_path);
    let profile_paths = ProfilePaths::resolve(profile_id.clone());
    let store: Arc<dyn KnoxStore> =
        match open_default_store(&profile_id, Some(&config.kg_path)) {
            Ok(s) => s,
            Err(e) => {
                let msg = format!("Failed to initialize Knox store: {e}");
                write_fatal_error(&msg);
                std::process::exit(1);
            }
        };

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(AppState {
            store,
            profile_paths,
            legacy_db,
            config: Arc::new(Mutex::new(config)),
            ask_cancel: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        })
        .invoke_handler(tauri::generate_handler![
            commands::status::get_status,
            commands::query::query_actions,
            commands::query::get_action,
            commands::query::get_action_deltas,
            commands::graph::get_graph_data,
            commands::graph::update_action,
            commands::ingest::ingest_transcript,
            commands::ingest::ingest_raw_transcript,
            commands::ingest::preview_transcript,
            commands::ingest::ingest_git_history,
            commands::ingest::detect_local_transcripts,
            commands::workspace::init_project,
            commands::workspace::get_projects,
            commands::workspace::set_project_egress,
            commands::workspace::install_hook,
            commands::workspace::uninstall_hook,
            commands::workspace::get_knox_md,
            commands::workspace::get_hook_status,
            commands::scan::scan_staged,
            commands::sessions::start_session,
            commands::sessions::end_session,
            commands::sessions::get_sessions,
            commands::config::get_config,
            commands::config::update_config,
            commands::config::save_config,
            commands::db_maintenance::get_db_stats,
            commands::db_maintenance::run_db_integrity,
            commands::db_maintenance::run_db_vacuum,
            commands::db_maintenance::reveal_db_folder,
            commands::db_maintenance::scan_stray_databases,
            commands::db_maintenance::consolidate_stray_database,
            commands::db_maintenance::relocate_database,
            commands::model::test_model_connection,
            commands::model::check_local_daemons,
            commands::model::ask_knox,
            commands::model::cancel_ask_knox,
            commands::dialog::open_file_dialog,
            commands::dialog::open_folder_dialog,
            commands::dialog::reveal_in_explorer,
            commands::mcp::detect_mcp_configs,
            commands::mcp::deep_scan_mcp_configs,
            commands::mcp::inspect_custom_mcp_config,
            commands::mcp::inject_mcp_config,
            commands::mcp::remove_mcp_config,
            commands::thoughts::record_quick_thought,
            commands::thoughts::resolve_doubt,
            commands::doctor::run_doctor,
            commands::ledger::get_token_ledger_summary,
            commands::ledger::get_recent_spans,
            commands::ledger::scan_code_layer,
            commands::ledger::get_code_layer_graph,
            commands::people::list_people,
            commands::people::add_person,
            commands::people::set_active_person,
            commands::people::remove_person,
            commands::people::import_local_person_from_git,
            commands::graph::explain_node,
            commands::graph::trace_path,
        ])
        .setup(setup_tray)
        .on_window_event(handle_window_event);

    let app = match builder.build(tauri::generate_context!()) {
        Ok(app) => app,
        Err(e) => {
            let msg = format!("Error while building Knox Tauri application: {e}");
            write_fatal_error(&msg);
            std::process::exit(1);
        }
    };

    app.run(|app_handle, event| {
        if let (tauri::RunEvent::ExitRequested { .. }, Some(state)) =
            (event, app_handle.try_state::<AppState>())
        {
            let _ = state.store.compact();
            if let Some(legacy) = &state.legacy_db
                && let Ok(db) = legacy.try_lock()
            {
                let _ = db.checkpoint_truncate();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_app_state_initialization() {
        let config = KnoxConfig::default();
        let db = KnoxDb::open_memory().unwrap();
        let state = AppState::from_memory(db, config);
        assert!(state.config.try_lock().unwrap().session_timeout.as_secs() > 0);
    }

    #[test]
    fn test_embedded_icons() {
        let tray_bytes = include_bytes!("../icons/32x32.png");
        let tray_img = tauri::image::Image::from_bytes(tray_bytes).unwrap();
        assert_eq!(tray_img.width(), 32);
        assert_eq!(tray_img.height(), 32);

        let win_bytes = include_bytes!("../icons/128x128.png");
        let win_img = tauri::image::Image::from_bytes(win_bytes).unwrap();
        assert_eq!(win_img.width(), 128);
        assert_eq!(win_img.height(), 128);
    }
}
