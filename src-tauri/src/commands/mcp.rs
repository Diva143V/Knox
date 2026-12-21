//! Thin Tauri IPC adapters for MCP configuration commands.
//! Filesystem probing and JSON parsing live in `knox::commands::mcp`.

use knox::commands::mcp::{
    DetectedMcpApp, McpScanLog, cmd_deep_scan_mcp_configs, cmd_detect_mcp_configs,
    cmd_inject_mcp_config, cmd_inspect_custom_mcp_config, cmd_remove_mcp_config,
};
use tauri::Emitter;

fn emit_scan_log(app: &tauri::AppHandle, level: &str, message: &str) {
    let log = McpScanLog {
        level: level.to_string(),
        message: message.to_string(),
        timestamp: chrono::Local::now().format("%H:%M:%S%.3f").to_string(),
    };
    let _ = app.emit("mcp-scan-log", log);
}

/// Scans standard predefined directories for known IDE and application MCP configs.
#[tauri::command]
pub async fn detect_mcp_configs(app: tauri::AppHandle) -> Result<Vec<DetectedMcpApp>, String> {
    tokio::task::spawn_blocking(move || {
        cmd_detect_mcp_configs(Some(|level: String, message: String| {
            emit_scan_log(&app, &level, &message);
        }))
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Recursively scans drives for MCP configuration files.
#[tauri::command]
pub async fn deep_scan_mcp_configs(app: tauri::AppHandle) -> Result<Vec<DetectedMcpApp>, String> {
    tokio::task::spawn_blocking(move || {
        cmd_deep_scan_mcp_configs(Some(|level: String, message: String| {
            emit_scan_log(&app, &level, &message);
        }))
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Inspects a custom file path provided by user.
#[tauri::command]
pub async fn inspect_custom_mcp_config(file_path: String) -> Result<DetectedMcpApp, String> {
    tokio::task::spawn_blocking(move || {
        cmd_inspect_custom_mcp_config(&file_path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Injects Knox MCP stdio configuration into the target JSON file.
#[tauri::command]
pub async fn inject_mcp_config(
    file_path: String,
    use_system_command: Option<bool>,
) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        cmd_inject_mcp_config(&file_path, use_system_command).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Removes Knox MCP stdio configuration from the target JSON file.
#[tauri::command]
pub async fn remove_mcp_config(file_path: String) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        cmd_remove_mcp_config(&file_path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
