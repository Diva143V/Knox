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
use crate::kernel::{
    KnoxKernel, MAX_AVOIDED_TOKENS_PER_CALL, ToolEvent, estimate_avoided_file_tokens,
    extract_referenced_files,
};
use crate::mcp::handlers::dispatch_request;
use crate::mcp::protocol::{McpError, McpRequest, McpResponse, tool_error, tool_result};
use crate::mcp::session_manager::SessionManager;
use crate::mcp::tools::all_tools;
use crate::storage::db::KnoxDb;

fn compute_schema_tax_per_call() -> usize {
    let serialized = serde_json::to_vec(&all_tools()).unwrap_or_default();
    serialized.len() / 4
}

fn extract_session_id(
    args: Option<&serde_json::Value>,
    result: Option<&serde_json::Value>,
) -> Option<String> {
    let from_args = args
        .and_then(|v| v.get("session_id"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    from_args.or_else(|| {
        result
            .and_then(|v| v.get("session_id"))
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
    })
}

fn is_mutating_tool(tool: &str) -> bool {
    matches!(
        tool,
        "knox_record" | "knox_handoff" | "knox_update" | "knox_begin"
    )
}

fn is_retrieval_tool(tool: &str) -> bool {
    matches!(
        tool,
        "knox_context" | "knox_trace" | "knox_ask" | "knox_check"
    )
}

/// Default background interval for checking stale sessions (60 seconds).
pub const DEFAULT_TIMEOUT_CHECK_INTERVAL: Duration = Duration::from_secs(60);

/// Default session idle expiration limit (30 minutes).
pub const DEFAULT_SESSION_MAX_IDLE: Duration = Duration::from_secs(1800);

/// Starts the MCP server on standard input/output with the given database handle.
/// Respects `KNOX_SESSION_TIMEOUT` configured via environment or configuration files,
/// falling back to [`DEFAULT_SESSION_MAX_IDLE`] (1800s).
pub async fn run_mcp_server(db: KnoxDb) -> KnoxResult<()> {
    let config = crate::core::config::KnoxConfig::from_env();
    let legacy_sqlite = crate::storage::runtime::is_legacy_sqlite_mode();
    let max_idle = if config.session_timeout.is_zero() {
        DEFAULT_SESSION_MAX_IDLE
    } else {
        config.session_timeout
    };
    if legacy_sqlite {
        let db_path = db
            .path()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| "in-memory".to_string());
        let schema_v = db.schema_version().unwrap_or(0);
        eprintln!("[knox-mcp] Connected database: {db_path} (schema v{schema_v})");
        tracing::info!(db_path = %db_path, schema_version = %schema_v, "Knox MCP server started");
    } else {
        eprintln!("[knox-mcp] Connected store: RelateDB (BrokeredRelateStore)");
        tracing::info!(store = "relate", "Knox MCP server started");
    }
    let stdin = tokio::io::BufReader::new(tokio::io::stdin());
    let stdout = tokio::io::stdout();
    run_server_loop(
        db,
        stdin,
        stdout,
        DEFAULT_TIMEOUT_CHECK_INTERVAL,
        max_idle,
        legacy_sqlite,
    )
    .await
}

/// Generic MCP server event loop operating over arbitrary asynchronous reader and writer streams.
pub async fn run_mcp_server_loop<R, W>(
    db: KnoxDb,
    reader: R,
    writer: W,
    check_interval: Duration,
    max_idle: Duration,
) -> KnoxResult<()>
where
    R: AsyncBufRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    // An embedded in-memory database is the entire store. The CLI selects
    // RelateDB explicitly when its in-memory database is only a legacy shim.
    let legacy_sqlite = db.path().is_none() || crate::storage::runtime::is_legacy_sqlite_mode();
    run_server_loop(db, reader, writer, check_interval, max_idle, legacy_sqlite).await
}

async fn run_server_loop<R, W>(
    db: KnoxDb,
    reader: R,
    mut writer: W,
    check_interval: Duration,
    max_idle: Duration,
    legacy_sqlite: bool,
) -> KnoxResult<()>
where
    R: AsyncBufRead + Unpin + Send + 'static,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let shared_db = Arc::new(Mutex::new(db));
    let session_manager = Arc::new(SessionManager::new());

    let legacy_path = crate::core::config::KnoxConfig::from_env().resolve_db_path();
    let (profile_id, ledger, span_writer): (String, Arc<dyn TokenLedger>, Option<SpanWriter>) = {
        let db_guard = shared_db.lock().unwrap_or_else(|p| p.into_inner());
        let resolved_id = db_guard
            .path()
            .map(ProfileId::from_db_path)
            .or_else(|| (!legacy_sqlite).then(|| ProfileId::from_db_path(&legacy_path)));
        match resolved_id {
            Some(id) => {
                let paths = ProfilePaths::resolve(id.clone());
                if let Err(e) = paths.ensure_dirs() {
                    tracing::warn!(
                        profile_id = %id,
                        path = %paths.root_dir.display(),
                        error = %e,
                        "failed to ensure profile directories for MCP telemetry"
                    );
                }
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
    let schema_tax = compute_schema_tax_per_call();
    let pid = ProfileId::sanitize(&profile_id);
    let kernel_store: Arc<dyn crate::storage::store::KnoxStore> = if legacy_sqlite {
        Arc::new(crate::storage::sqlite_adapter::SqliteAdapter::from_shared(
            shared_db.clone(),
        ))
    } else {
        eprintln!(
            "[knox-mcp] RelateDB active (BrokeredRelateStore); set KNOX_STORE=sqlite for legacy rollback"
        );
        crate::storage::runtime::open_default_store(&pid, Some(&legacy_path))?
    };
    let mut kernel = KnoxKernel::new(kernel_store, ledger, profile_id, egress_enabled)
        .with_schema_tax(schema_tax);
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
                    handle_line(
                        &trimmed_owned,
                        &shared_db_clone,
                        &shared_kernel_clone,
                        legacy_sqlite,
                    )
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
    legacy_sqlite: bool,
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
            let tool_args = req.params.as_ref().map(|p| p.get("arguments").unwrap_or(p));
            let is_remote_ask = tool_name.as_deref() == Some("knox_ask")
                && tool_args
                    .and_then(|v| v.get("require_remote"))
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
            if is_remote_ask && !kernel.egress_enabled() {
                let msg =
                    "Egress Gate is disabled (projects.egress = 0); remote model calls are blocked";
                kernel.record_tool_event(ToolEvent {
                    tool: "knox_ask".to_string(),
                    session_id: extract_session_id(tool_args, None),
                    latency_ms: 0.0,
                    rows_returned: 0,
                    write_tokens: 0,
                    read_tokens: 0,
                    avoided_file_tokens_est: 0,
                    error: Some(msg.to_string()),
                });
                return Some(if req.method == "tools/call" {
                    McpResponse::success(req.id.clone(), tool_error(msg))
                } else {
                    McpResponse::error(req.id.clone(), McpError::invalid_params(msg.to_string()))
                });
            }
            let start = Instant::now();
            let git_review = tool_name.as_deref() == Some("knox_check")
                && tool_args
                    .and_then(|args| args.get("mode"))
                    .and_then(serde_json::Value::as_str)
                    .is_some_and(|mode| mode != "files");
            let use_kernel_dispatch = git_review || !legacy_sqlite;
            let resp = if use_kernel_dispatch && let Some(ref tool) = tool_name {
                let args_val = tool_args.cloned().unwrap_or(serde_json::Value::Null);
                let actor = crate::core::profile::AuthorIdentity::from_active_or_env().principal;
                match kernel.dispatch_tool(tool, &args_val, &actor) {
                    Ok(val) => McpResponse::success(
                        req.id.clone(),
                        if req.method == "tools/call" {
                            tool_result(val)
                        } else {
                            val
                        },
                    ),
                    Err(e) if req.method == "tools/call" => {
                        McpResponse::success(req.id.clone(), tool_error(e))
                    }
                    Err(e) => {
                        McpResponse::error(req.id.clone(), McpError::invalid_params(e.to_string()))
                    }
                }
            } else {
                let db_guard = match db.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                dispatch_request(&req, &db_guard)
            };
            if let Some(ref tool) = tool_name {
                let elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
                let err_msg = resp.error.as_ref().map(|e| e.message.clone());
                let read_tokens = resp
                    .result
                    .as_ref()
                    .map(|v| (v.to_string().len() / 4).max(1))
                    .unwrap_or(0);
                let write_tokens = if is_mutating_tool(tool) {
                    tool_args
                        .map(|a| (a.to_string().len() / 4).max(1))
                        .unwrap_or(0)
                } else {
                    0
                };
                let avoided_file_tokens_est = if resp.error.is_none() && is_retrieval_tool(tool) {
                    let mut refs = resp
                        .result
                        .as_ref()
                        .map(extract_referenced_files)
                        .unwrap_or_default();
                    if let Some(args) = tool_args {
                        refs.extend(extract_referenced_files(args));
                    }
                    estimate_avoided_file_tokens(&refs).min(MAX_AVOIDED_TOKENS_PER_CALL)
                } else {
                    0
                };
                let session_id = extract_session_id(tool_args, resp.result.as_ref());
                kernel.record_tool_event(ToolEvent {
                    tool: tool.clone(),
                    session_id,
                    latency_ms: elapsed_ms,
                    rows_returned: usize::from(resp.result.is_some()),
                    write_tokens,
                    read_tokens,
                    avoided_file_tokens_est,
                    error: err_msg,
                });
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

    #[test]
    fn test_schema_tax_and_tool_event_estimation() {
        assert!(compute_schema_tax_per_call() > 0);
        let args = json!({"session_id": "sess-123", "project": "demo"});
        assert_eq!(
            extract_session_id(Some(&args), None).as_deref(),
            Some("sess-123")
        );
        let res = json!({"session_id": "sess-from-res"});
        assert_eq!(
            extract_session_id(None, Some(&res)).as_deref(),
            Some("sess-from-res")
        );
        assert!(is_mutating_tool("knox_record"));
        assert!(!is_mutating_tool("knox_context"));
        assert!(is_retrieval_tool("knox_context"));
        assert!(!is_retrieval_tool("knox_record"));
    }
}
