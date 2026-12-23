//! Tauri IPC command for Knox doctor diagnostics.

use tauri::State;

use crate::AppState;
use knox::commands::doctor::{DoctorReport, cmd_doctor_store};

/// Runs operational diagnostics and returns a `DoctorReport`.
#[tauri::command]
pub async fn run_doctor(
    state: State<'_, AppState>,
    project: Option<String>,
) -> Result<DoctorReport, String> {
    let store = state.store.clone();
    tokio::task::spawn_blocking(move || {
        cmd_doctor_store(store.as_ref(), project.as_deref()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
