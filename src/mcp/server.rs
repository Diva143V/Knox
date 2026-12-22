//! Model Context Protocol (MCP) stdio server implementation.
//!
//! Provides the stdio event loop that reads line-delimited JSON-RPC requests,
//! dispatches them to tool handlers, writes responses, and manages background timeouts.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt};

use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ledger::{InMemoryLedger, JsonlLedgerAdapter, TokenLedger};
use crate::core::profile::{ProfileId, ProfilePaths};
use crate::core::telemetry::SpanWriter;
use crate::kernel::KnoxKernel;
use crate::mcp::handlers::dispatch_request;
use crate::mcp::protocol::{McpError, McpRequest, McpResponse};
use crate::mcp::session_manager::SessionManager;
use crate::storage::db::KnoxDb;
use crate::storage::sqlite_adapter::SqliteAdapter;

/// Default background interval for checking stale sessions (60 seconds).
pub const DEFAULT_TIMEOUT_CHECK_INTERVAL: Duration = Duration::from_secs(60);

/// Default session idle expiration limit (30 minutes).
pub const DEFAULT_SESSION_MAX_IDLE: Duration = Duration::from_secs(1800);

/// Starts the MCP server on standard input/output with the given database handle.
/// Respects `KNOX_SESSION_TIMEOUT` configured via environment or configuration files,
/// falling back to [`DEFAULT_SESSION_MAX_IDLE`] (1800s).
pub async fn run_mcp_server(db: KnoxDb) -> KnoxResult<()> {
    let config = crate::core::config::KnoxConfig::from_env();
    let max_idle = if config.session_timeout.is_zero() {
        DEFAULT_SESSION_MAX_IDLE
    } else {
        config.session_timeout
    };
    // T1.7: Log resolved DB path and schema version to stderr only to prevent corrupting stdio JSON-RPC
    let db_path = db
        .path()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|| "in-memory".to_string());
    let schema_v = db.schema_version().unwrap_or(0);
    eprintln!("[knox-mcp] Connected database: {db_path} (schema v{schema_v})");
    tracing::info!(db_path = %db_path, schema_version = %schema_v, "Knox MCP server started");
    let stdin = tokio::io::BufReader::new(tokio::io::stdin());
    let stdout = tokio::io::stdout();
    run_mcp_server_loop(db, stdin, stdout, DEFAULT_TIMEOUT_CHECK_INTERVAL, max_idle).await
}

/// Generic MCP server event loop operating over arbitrary asynchronous reader and writer streams.
pub async fn run_mcp_server_loop<R, W>(
    db: KnoxDb,
    reader: R,
    mut writer: W,
    check_interval: Duration,
    max_idle: Duration,
) -> KnoxResult<()>
where
    R: AsyncBufRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let shared_db = Arc::new(Mutex::new(db));
    let session_manager = Arc::new(SessionManager::new());

    let (profile_id, ledger, span_writer): (String, Arc<dyn TokenLedger>, Option<SpanWriter>) = {
        let db_guard = shared_db.lock().unwrap_or_else(|p| p.into_inner());
        match db_guard.path() {
            Some(p) => {
                let id = ProfileId::from_repo(p, None);
                let paths = ProfilePaths::resolve(id.clone());
                let _ = paths.ensure_dirs();
                (
                    id.0,
                    Arc::new(JsonlLedgerAdapter::new(paths.ledger_path)),
                    Some(SpanWriter::new(paths.telemetry_dir.join("spans.jsonl"))),
                )
            }
            None => (
                "in-memory".to_string(),
                Arc::new(InMemoryLedger::new()),
                None,
            ),
        }
    };
    let egress_enabled = std::env::var("KNOX_ALLOW_CLOUD_EGRESS")
        .map(|v| matches!(v.as_str(), "1" | "true" | "TRUE"))
        .unwrap_or(false);
    let kernel_store = Arc::new(SqliteAdapter::from_shared(shared_db.clone()));
    let mut kernel = KnoxKernel::new(kernel_store, ledger, profile_id, egress_enabled);
    if let Some(writer) = span_writer {
        kernel = kernel.with_span_writer(writer);
    }
    debug_assert!(kernel.tool_names().len() <= 8);
    let shared_kernel = Arc::new(kernel);

    let timeout_handle = SessionManager::spawn_timeout_task(
        session_manager.clone(),
        shared_db.clone(),
        check_interval,
        max_idle,
    );

    let mut lines = reader.lines();
    loop {
        match lines.next_line().await {
            Ok(Some(line)) => {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }

                let shared_db_clone = shared_db.clone();
                let shared_kernel_clone = shared_kernel.clone();
                let trimmed_owned = trimmed.to_string();
                let resp = tokio::task::spawn_blocking(move || {
                    handle_line(&trimmed_owned, &shared_db_clone, &shared_kernel_clone)
                })
                .await
                .map_err(|e| {
                    KnoxError::Io(std::io::Error::other(format!(
                        "MCP blocking task failed: {e}"
                    )))
                })?;

                if let Some(resp) = resp {
                    send_response(&mut writer, &resp).await?;
                }
            }
            Ok(None) => break,
            Err(e) => {
                tracing::error!("MCP server standard input read failed: {e}");
                timeout_handle.abort();
                return Err(KnoxError::Io(e));
            }
        }
    }

    timeout_handle.abort();
    Ok(())
}

fn handle_line(
    line: &str,
    db: &Arc<Mutex<KnoxDb>>,
    kernel: &Arc<KnoxKernel>,
) -> Option<McpResponse> {
    let req_result: Result<McpRequest, _> = serde_json::from_str(line);

    match req_result {
        Ok(req) => {
            if req.is_notification() && req.method.starts_with("notifications/") {
                tracing::debug!(method = %req.method, "Received MCP client notification");
                return None;
            }

            tracing::debug!(method = %req.method, id = ?req.id, "Processing MCP request");
            let tool_name = if req.method == "tools/call" {
                req.params
                    .as_ref()
                    .and_then(|p| p.get("name"))
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string)
            } else if req.method.starts_with("knox_") {
                Some(req.method.clone())
            } else {
                None
            };
            let is_remote_ask = tool_name.as_deref() == Some("knox_ask")
                && req
                    .params
                    .as_ref()
                    .and_then(|p| p.get("arguments").unwrap_or(p).get("require_remote"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
            if is_remote_ask && !kernel.egress_enabled() {
                let msg =
                    "Egress Gate is disabled (projects.egress = 0); remote model calls are blocked";
                kernel.record_tool_event("knox_ask", None, 0.0, 0, 0, 0, 0, Some(msg.to_string()));
                return Some(McpResponse::error(
                    req.id.clone(),
                    McpError::invalid_params(msg.to_string()),
                ));
            }
            let start = Instant::now();
            let db_guard = match db.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            let resp = dispatch_request(&req, &db_guard);
            if let Some(ref tool) = tool_name {
                let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
                let err_msg = resp.error.as_ref().map(|e| e.message.clone());
                let read_tokens = resp
                    .result
                    .as_ref()
                    .map(|v| (v.to_string().len() / 4).max(1))
                    .unwrap_or(0);
                kernel.record_tool_event(tool, None, elapsed_ms, 1, 0, read_tokens, 0, err_msg);
            }
            Some(resp)
        }
        Err(err) => Some(McpResponse::error(
            None,
            McpError::parse_error(format!("Malformed JSON-RPC request: {err}")),
        )),
    }
}

/// Formats and transmits an `McpResponse` over the asynchronous output stream.
async fn send_response<W>(writer: &mut W, response: &McpResponse) -> KnoxResult<()>
where
    W: AsyncWrite + Unpin,
{
    let mut payload = serde_json::to_string(response)?;
    payload.push('\n');
    writer.write_all(payload.as_bytes()).await?;
    writer.flush().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::duplex;

    #[tokio::test]
    async fn test_run_mcp_server_loop_initialization_and_ping() {
        let db = KnoxDb::open_memory().unwrap();
        let (client_read, server_write) = duplex(4096);
        let (server_read_pipe, mut client_write) = duplex(4096);

        let server_task = tokio::spawn(async move {
            let reader = tokio::io::BufReader::new(server_read_pipe);
            run_mcp_server_loop(
                db,
                reader,
                server_write,
                Duration::from_millis(50),
                Duration::from_secs(1800),
            )
            .await
        });

        let mut client_lines = tokio::io::BufReader::new(client_read).lines();

        // Send initialize
        let init_req = json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}});
        client_write
            .write_all(format!("{init_req}\n").as_bytes())
            .await
            .unwrap();
        client_write.flush().await.unwrap();
        let resp: serde_json::Value =
            serde_json::from_str(&client_lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(resp.get("id").unwrap(), 1);

        // Send ping
        let ping_req = json!({"jsonrpc": "2.0", "id": 2, "method": "ping"});
        client_write
            .write_all(format!("{ping_req}\n").as_bytes())
            .await
            .unwrap();
        client_write.flush().await.unwrap();
        let ping_resp: serde_json::Value =
            serde_json::from_str(&client_lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(ping_resp.get("id").unwrap(), 2);

        drop(client_write);
        assert!(server_task.await.unwrap().is_ok());
    }

    #[tokio::test]
    async fn test_run_mcp_server_loop_malformed_json_returns_parse_error() {
        let db = KnoxDb::open_memory().unwrap();
        let (client_read, server_write) = duplex(4096);
        let (server_read_pipe, mut client_write) = duplex(4096);

        let server_task = tokio::spawn(async move {
            let reader = tokio::io::BufReader::new(server_read_pipe);
            run_mcp_server_loop(
                db,
                reader,
                server_write,
                Duration::from_millis(50),
                Duration::from_secs(1800),
            )
            .await
        });

        let mut client_lines = tokio::io::BufReader::new(client_read).lines();

        // Send malformed line
        client_write
            .write_all(b"not a json string\n")
            .await
            .unwrap();
        client_write.flush().await.unwrap();

        let line = client_lines.next_line().await.unwrap().unwrap();
        let resp: serde_json::Value = serde_json::from_str(&line).unwrap();
        let err = resp.get("error").unwrap();
        assert_eq!(err.get("code").unwrap(), -32700);

        drop(client_write);
        assert!(server_task.await.unwrap().is_ok());
    }
}
