use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use chrono::Utc;
use uuid::Uuid;

use crate::broker::{
    BrokerEnvelope, BrokerRequest, BrokerResponse, BrokerState, DEFAULT_IDLE_TIMEOUT,
};
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::profile::ProfilePaths;
use crate::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};
use crate::storage::store::KnoxStore;

/// Single-writer loopback TCP daemon managing mutations for a Knox profile.
pub struct BrokerDaemon {
    paths: ProfilePaths,
    idle_timeout: Duration,
    store: Arc<RelateAdapter>,
}

impl BrokerDaemon {
    /// Opens the profile store in read-write mode and prepares the broker daemon.
    pub fn open(paths: ProfilePaths, idle_timeout: Option<Duration>) -> KnoxResult<Self> {
        paths.ensure_dirs()?;
        let mut config = RelateConfig::new(&paths.store_dir, OpenMode::ReadWrite);
        config.overlay_dir = paths.org_overlay_dir.clone();
        let store = RelateAdapter::open(config)?;
        Ok(Self {
            paths,
            idle_timeout: idle_timeout.unwrap_or(DEFAULT_IDLE_TIMEOUT),
            store: Arc::new(store),
        })
    }

    /// Binds a local TCP socket, publishes broker state, and serves requests until shutdown or idle timeout.
    pub fn serve(&self) -> KnoxResult<()> {
        let listener = TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?.to_string();
        listener.set_nonblocking(true)?;

        let auth_token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
        let state = BrokerState {
            profile_id: self.paths.id.as_str().to_string(),
            pid: std::process::id(),
            addr: addr.clone(),
            started_at: Utc::now().to_rfc3339(),
            auth_token: Some(auth_token.clone()),
        };
        let state_json = serde_json::to_string_pretty(&state)?;
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp_path = self
            .paths
            .broker_state_path
            .with_extension(format!("json.{nonce}.tmp"));
        let mut state_file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp_path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            state_file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
        state_file.write_all(state_json.as_bytes())?;
        state_file.sync_all()?;
        drop(state_file);
        rename_with_retry(&tmp_path, &self.paths.broker_state_path)?;
        #[cfg(windows)]
        restrict_windows_owner_only(&self.paths.broker_state_path);

        let stop = Arc::new(AtomicBool::new(false));
        let mut last_activity = Instant::now();

        while !stop.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => {
                    last_activity = Instant::now();
                    if let Err(err) = stream.set_nonblocking(false) {
                        tracing::debug!(error = %err, "Failed to switch broker stream to blocking mode");
                    }
                    if let Err(err) = handle_connection(
                        stream,
                        &self.store,
                        &self.paths.id.0,
                        &auth_token,
                        &stop,
                    ) {
                        tracing::warn!(error = %err, "Broker connection error");
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    if last_activity.elapsed() >= self.idle_timeout {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(err) => {
                    if let Err(rm_err) = fs::remove_file(&self.paths.broker_state_path)
                        && rm_err.kind() != std::io::ErrorKind::NotFound
                    {
                        tracing::warn!(
                            path = %self.paths.broker_state_path.display(),
                            error = %rm_err,
                            "Failed to remove broker state file after accept error"
                        );
                    }
                    return Err(KnoxError::Io(err));
                }
            }
        }

        if fs::metadata(self.store.wal_path())
            .map(|m| m.len())
            .unwrap_or(0)
            > 1024 * 1024
            && let Err(err) = self.store.compact()
        {
            tracing::warn!(error = %err, "Broker WAL compaction on shutdown failed");
        }
        if let Err(err) = fs::remove_file(&self.paths.broker_state_path)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            tracing::warn!(
                path = %self.paths.broker_state_path.display(),
                error = %err,
                "Failed to remove broker state file on shutdown"
            );
        }
        Ok(())
    }
}

#[cfg(windows)]
fn restrict_windows_owner_only(path: &std::path::Path) {
    let Ok(user) = std::env::var("USERNAME") else {
        return;
    };
    if user.trim().is_empty() {
        return;
    }
    let grant = format!("{}:(R,W)", user.trim());
    if let Err(err) = std::process::Command::new("icacls")
        .arg(path)
        .args(["/inheritance:r", "/grant:r", &grant])
        .output()
    {
        tracing::debug!(path = %path.display(), error = %err, "Failed to restrict broker.json ACL");
    }
}

fn rename_with_retry(from: &std::path::Path, to: &std::path::Path) -> std::io::Result<()> {
    let mut last_err = None;
    for attempt in 0..5 {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(err) if attempt < 4 => {
                last_err = Some(err);
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(err) => return Err(err),
        }
    }
    Err(last_err.unwrap_or_else(|| std::io::Error::other("rename failed")))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn handle_connection(
    stream: TcpStream,
    store: &Arc<RelateAdapter>,
    profile_id: &str,
    auth_token: &str,
    stop: &Arc<AtomicBool>,
) -> KnoxResult<()> {
    const MAX_BROKER_FRAME_BYTES: u64 = 16 * 1024 * 1024;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(60)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(60)));
    let mut reader = BufReader::new(stream.try_clone()?.take(MAX_BROKER_FRAME_BYTES + 1));
    let mut writer = stream;
    let mut line = String::new();
    let bytes = reader.read_line(&mut line)?;
    if bytes == 0 {
        return Ok(());
    }
    if bytes as u64 > MAX_BROKER_FRAME_BYTES {
        let resp = BrokerResponse::Error {
            message: "Broker request exceeded maximum frame size".to_string(),
        };
        writeln!(writer, "{}", serde_json::to_string(&resp)?)?;
        return Ok(());
    }
    let envelope: BrokerEnvelope = match serde_json::from_str(line.trim()) {
        Ok(e) => e,
        Err(e) => {
            let resp = BrokerResponse::Error {
                message: format!("Invalid broker request: {e}"),
            };
            writeln!(writer, "{}", serde_json::to_string(&resp)?)?;
            return Ok(());
        }
    };
    let supplied = envelope.token.as_deref().unwrap_or("");
    if !constant_time_eq(supplied.as_bytes(), auth_token.as_bytes()) {
        let resp = BrokerResponse::Error {
            message: "unauthorized".to_string(),
        };
        writeln!(writer, "{}", serde_json::to_string(&resp)?)?;
        return Ok(());
    }
    let req = envelope.request;
    let resp = match req {
        BrokerRequest::Ping => BrokerResponse::Pong {
            pid: std::process::id(),
            profile_id: profile_id.to_string(),
        },
        BrokerRequest::Status => match store.health() {
            Ok(stats) => BrokerResponse::Status {
                pid: std::process::id(),
                profile_id: profile_id.to_string(),
                stats,
            },
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
        BrokerRequest::Shutdown => {
            stop.store(true, Ordering::Relaxed);
            BrokerResponse::ShuttingDown
        }
        BrokerRequest::RecordBatch { batch } => match store.record_batch(batch) {
            Ok(receipt) => BrokerResponse::WriteReceipt { receipt },
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
        BrokerRequest::ImportCodeGraph { delta } => match store.import_code_graph(delta) {
            Ok(receipt) => BrokerResponse::ImportReceipt { receipt },
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
        BrokerRequest::CloseSession { session_id, budget } => {
            match store.close_session(&session_id, budget) {
                Ok(digest) => BrokerResponse::HandoffDigest { digest },
                Err(e) => BrokerResponse::Error {
                    message: e.to_string(),
                },
            }
        }
        BrokerRequest::Supersede { old_id, new_id } => match store.supersede(&old_id, &new_id) {
            Ok(()) => BrokerResponse::Superseded,
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
        BrokerRequest::UpdateAction { action } => match store.update_action(&action) {
            Ok(()) => BrokerResponse::Ok,
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
        BrokerRequest::UpsertProject { project } => match store.upsert_project(&project) {
            Ok(()) => BrokerResponse::Ok,
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
        BrokerRequest::SetProjectEgress {
            project_id,
            allowed,
        } => match store.set_project_egress(&project_id, allowed) {
            Ok(()) => BrokerResponse::Ok,
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
        BrokerRequest::StartSession {
            session_id,
            actor,
            project_id,
        } => match store.start_session(&session_id, &actor, project_id.as_ref()) {
            Ok(()) => BrokerResponse::Ok,
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
        BrokerRequest::EndSession { session_id } => match store.end_session(&session_id) {
            Ok(session) => BrokerResponse::Session { session },
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
        BrokerRequest::ResolveDoubt { doubt_id, note } => {
            match store.resolve_doubt(&doubt_id, &note) {
                Ok(resolved) => BrokerResponse::Resolved { resolved },
                Err(e) => BrokerResponse::Error {
                    message: e.to_string(),
                },
            }
        }
        BrokerRequest::LinkActions {
            from,
            to,
            edge_type,
        } => match store.link_actions(&from, &to, &edge_type) {
            Ok(()) => BrokerResponse::Ok,
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
        BrokerRequest::RecordIdempotency {
            key,
            payload_hash,
            response_json,
        } => match store.record_idempotency(&key, &payload_hash, &response_json) {
            Ok(()) => BrokerResponse::Ok,
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
        BrokerRequest::PutEmbedding { action_id, vector } => {
            match store.put_embedding(&action_id, &vector) {
                Ok(()) => BrokerResponse::Ok,
                Err(e) => BrokerResponse::Error {
                    message: e.to_string(),
                },
            }
        }
        BrokerRequest::Compact => match store.compact() {
            Ok(reclaimed_bytes) => BrokerResponse::Compacted { reclaimed_bytes },
            Err(e) => BrokerResponse::Error {
                message: e.to_string(),
            },
        },
    };
    writeln!(writer, "{}", serde_json::to_string(&resp)?)?;
    writer.flush()?;
    Ok(())
}
