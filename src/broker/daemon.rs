use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use chrono::Utc;

use crate::broker::{BrokerRequest, BrokerResponse, BrokerState, DEFAULT_IDLE_TIMEOUT};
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

        let state = BrokerState {
            profile_id: self.paths.id.as_str().to_string(),
            pid: std::process::id(),
            addr: addr.clone(),
            started_at: Utc::now().to_rfc3339(),
        };
        let state_json = serde_json::to_string_pretty(&state)?;
        let tmp_path = self.paths.broker_state_path.with_extension("json.tmp");
        fs::write(&tmp_path, state_json)?;
        fs::rename(&tmp_path, &self.paths.broker_state_path)?;

        let stop = Arc::new(AtomicBool::new(false));
        let mut last_activity = Instant::now();

        while !stop.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => {
                    last_activity = Instant::now();
                    if let Err(err) = stream.set_nonblocking(false) {
                        tracing::debug!(error = %err, "Failed to switch broker stream to blocking mode");
                    }
                    if let Err(err) =
                        handle_connection(stream, &self.store, &self.paths.id.0, &stop)
                    {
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

fn handle_connection(
    stream: TcpStream,
    store: &Arc<RelateAdapter>,
    profile_id: &str,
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
    let req: BrokerRequest = match serde_json::from_str(line.trim()) {
        Ok(r) => r,
        Err(e) => {
            let resp = BrokerResponse::Error {
                message: format!("Invalid broker request: {e}"),
            };
            writeln!(writer, "{}", serde_json::to_string(&resp)?)?;
            return Ok(());
        }
    };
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
