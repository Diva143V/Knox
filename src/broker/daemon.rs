use std::fs;
use std::io::{BufRead, BufReader, Write};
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

pub struct BrokerDaemon {
    paths: ProfilePaths,
    idle_timeout: Duration,
    store: Arc<RelateAdapter>,
}

impl BrokerDaemon {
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
        fs::write(&self.paths.broker_state_path, state_json)?;

        let stop = Arc::new(AtomicBool::new(false));
        let mut last_activity = Instant::now();

        while !stop.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => {
                    last_activity = Instant::now();
                    let _ = stream.set_nonblocking(false);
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
                    let _ = fs::remove_file(&self.paths.broker_state_path);
                    return Err(KnoxError::Io(err));
                }
            }
        }

        if fs::metadata(self.store.wal_path())
            .map(|m| m.len())
            .unwrap_or(0)
            > 1024 * 1024
        {
            let _ = self.store.compact();
        }
        let _ = fs::remove_file(&self.paths.broker_state_path);
        Ok(())
    }
}

fn handle_connection(
    stream: TcpStream,
    store: &Arc<RelateAdapter>,
    profile_id: &str,
    stop: &Arc<AtomicBool>,
) -> KnoxResult<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut writer = stream;
    let mut line = String::new();
    let bytes = reader.read_line(&mut line)?;
    if bytes == 0 {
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
    };
    writeln!(writer, "{}", serde_json::to_string(&resp)?)?;
    writer.flush()?;
    Ok(())
}
