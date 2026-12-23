use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::broker::{
    BrokerEnvelope, BrokerRequest, BrokerResponse, BrokerState, DEFAULT_SPAWN_TIMEOUT,
};
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::{ActionId, ProjectId, SessionId};
use crate::core::types::{KnoxAction, Project, Session};
use crate::core::profile::ProfilePaths;
use crate::storage::store::{CodeDelta, HandoffDigest, ImportReceipt, WriteBatch, WriteReceipt};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// Full-repo Code Layer imports can exceed the old 30s socket timeout on Windows.
const IO_TIMEOUT: Duration = Duration::from_secs(180);
const SPAWN_POLL_INTERVAL: Duration = Duration::from_millis(50);

/// Client for sending authenticated [`BrokerRequest`] messages to a running broker daemon.
pub struct BrokerClient {
    addr: String,
    auth_token: Option<String>,
}

impl BrokerClient {
    /// Connects to the broker described by `paths.broker_state_path`.
    pub fn connect(paths: &ProfilePaths) -> KnoxResult<Self> {
        let raw = fs::read_to_string(&paths.broker_state_path).map_err(|_| {
            KnoxError::DatabaseBusy(format!(
                "No running broker found for profile '{}'",
                paths.id.as_str()
            ))
        })?;
        let state: BrokerState = serde_json::from_str(&raw)?;
        Ok(Self {
            addr: state.addr,
            auth_token: state.auth_token,
        })
    }

    /// Connects to a running broker, removing stale state and spawning one on demand if needed.
    ///
    /// Resolves the broker executable from `KNOX_BIN`, then `spawn_bin`, then
    /// `std::env::current_exe()`. Uses a `spawn.lock` file so concurrent callers
    /// do not spawn duplicate broker daemons.
    pub fn connect_or_spawn(paths: &ProfilePaths, spawn_bin: Option<&Path>) -> KnoxResult<Self> {
        if let Ok(client) = Self::connect(paths) {
            if client.ping().is_ok() {
                return Ok(client);
            }
            if let Err(err) = fs::remove_file(&paths.broker_state_path)
                && err.kind() != std::io::ErrorKind::NotFound
            {
                tracing::debug!(
                    path = %paths.broker_state_path.display(),
                    error = %err,
                    "Failed to remove stale broker state file"
                );
            }
        }

        paths.ensure_dirs()?;
        let lock_path = paths.root_dir.join("spawn.lock");
        let _spawn_guard = try_acquire_spawn_lock(&lock_path);

        if _spawn_guard.is_some() {
            let exe = resolve_broker_bin(spawn_bin)?;
            spawn_detached_broker(&exe, paths.id.as_str())?;
        }

        let deadline = Instant::now() + DEFAULT_SPAWN_TIMEOUT;
        while Instant::now() < deadline {
            if let Ok(client) = Self::connect(paths)
                && client.ping().is_ok()
            {
                return Ok(client);
            }
            std::thread::sleep(SPAWN_POLL_INTERVAL);
        }

        Err(KnoxError::DatabaseBusy(format!(
            "Timed out waiting for Knox broker daemon for profile '{}'",
            paths.id.as_str()
        )))
    }

    /// Creates a client targeting an explicit loopback TCP socket address.
    pub fn from_addr(addr: impl Into<String>) -> Self {
        Self {
            addr: addr.into(),
            auth_token: None,
        }
    }

    /// Attaches the daemon's bearer token for authenticated requests.
    pub fn with_auth_token(mut self, token: impl Into<String>) -> Self {
        self.auth_token = Some(token.into());
        self
    }

    /// Sends a single authenticated request line and decodes the daemon's response line.
    pub fn send(&self, request: &BrokerRequest) -> KnoxResult<BrokerResponse> {
        const MAX_BROKER_FRAME_BYTES: u64 = 16 * 1024 * 1024;
        let sock: SocketAddr = self.addr.parse().map_err(|_| {
            KnoxError::InvalidInput(format!(
                "Broker address must be a loopback socket address: {}",
                self.addr
            ))
        })?;
        if !sock.ip().is_loopback() {
            return Err(KnoxError::InvalidInput(format!(
                "Refusing non-loopback broker address: {sock}"
            )));
        }
        let mut stream = TcpStream::connect_timeout(&sock, CONNECT_TIMEOUT)?;
        if let Err(err) = stream.set_read_timeout(Some(IO_TIMEOUT)) {
            tracing::debug!(error = %err, "Failed to set broker stream read timeout");
        }
        if let Err(err) = stream.set_write_timeout(Some(IO_TIMEOUT)) {
            tracing::debug!(error = %err, "Failed to set broker stream write timeout");
        }
        let envelope = BrokerEnvelope {
            token: self.auth_token.clone(),
            request: request.clone(),
        };
        let payload = serde_json::to_string(&envelope)?;
        writeln!(stream, "{payload}")?;
        stream.flush()?;
        let mut reader = BufReader::new(stream.take(MAX_BROKER_FRAME_BYTES + 1));
        let mut line = String::new();
        let bytes = reader.read_line(&mut line)?;
        if bytes as u64 > MAX_BROKER_FRAME_BYTES {
            return Err(KnoxError::InvalidInput(
                "Broker response exceeded maximum frame size".to_string(),
            ));
        }
        let resp: BrokerResponse = serde_json::from_str(line.trim())?;
        Ok(resp)
    }

    /// Sends a liveness ping to the broker daemon.
    pub fn ping(&self) -> KnoxResult<BrokerResponse> {
        self.send(&BrokerRequest::Ping)
    }

    /// Requests live storage status metrics from the broker daemon.
    pub fn status(&self) -> KnoxResult<BrokerResponse> {
        self.send(&BrokerRequest::Status)
    }

    /// Requests graceful shutdown of the broker daemon.
    pub fn shutdown(&self) -> KnoxResult<BrokerResponse> {
        self.send(&BrokerRequest::Shutdown)
    }

    /// Submits a [`WriteBatch`] to the broker daemon for atomic persistence.
    pub fn record_batch(&self, batch: WriteBatch) -> KnoxResult<WriteReceipt> {
        match self.send(&BrokerRequest::RecordBatch { batch })? {
            BrokerResponse::WriteReceipt { receipt } => Ok(receipt),
            BrokerResponse::Error { message } => Err(KnoxError::Database(message)),
            other => Err(KnoxError::Database(format!(
                "Unexpected broker reply: {other:?}"
            ))),
        }
    }

    /// Submits a [`CodeDelta`] to the broker daemon for code-graph ingestion.
    pub fn import_code_graph(&self, delta: CodeDelta) -> KnoxResult<ImportReceipt> {
        match self.send(&BrokerRequest::ImportCodeGraph { delta })? {
            BrokerResponse::ImportReceipt { receipt } => Ok(receipt),
            BrokerResponse::Error { message } => Err(KnoxError::Database(message)),
            other => Err(KnoxError::Database(format!(
                "Unexpected broker reply: {other:?}"
            ))),
        }
    }

    /// Asks the broker daemon to close `session_id` and return a handoff digest.
    pub fn close_session(&self, session_id: SessionId, budget: usize) -> KnoxResult<HandoffDigest> {
        match self.send(&BrokerRequest::CloseSession { session_id, budget })? {
            BrokerResponse::HandoffDigest { digest } => Ok(digest),
            BrokerResponse::Error { message } => Err(KnoxError::Database(message)),
            other => Err(KnoxError::Database(format!(
                "Unexpected broker reply: {other:?}"
            ))),
        }
    }

    /// Marks `old_id` as superseded by `new_id` through the broker daemon.
    pub fn supersede(&self, old_id: ActionId, new_id: ActionId) -> KnoxResult<()> {
        match self.send(&BrokerRequest::Supersede { old_id, new_id })? {
            BrokerResponse::Superseded => Ok(()),
            BrokerResponse::Error { message } => Err(KnoxError::Database(message)),
            other => Err(KnoxError::Database(format!(
                "Unexpected broker reply: {other:?}"
            ))),
        }
    }

    fn expect_ok(&self, request: &BrokerRequest) -> KnoxResult<()> {
        match self.send(request)? {
            BrokerResponse::Ok => Ok(()),
            BrokerResponse::Error { message } => Err(KnoxError::Database(message)),
            other => Err(KnoxError::Database(format!(
                "Unexpected broker reply: {other:?}"
            ))),
        }
    }

    /// Updates an existing action record through the broker daemon.
    pub fn update_action(&self, action: KnoxAction) -> KnoxResult<()> {
        self.expect_ok(&BrokerRequest::UpdateAction { action })
    }

    /// Inserts or updates a project record through the broker daemon.
    pub fn upsert_project(&self, project: Project) -> KnoxResult<()> {
        self.expect_ok(&BrokerRequest::UpsertProject { project })
    }

    /// Persists outbound cloud model egress permission for a project through the broker daemon.
    pub fn set_project_egress(&self, project_id: String, allowed: bool) -> KnoxResult<()> {
        self.expect_ok(&BrokerRequest::SetProjectEgress {
            project_id,
            allowed,
        })
    }

    /// Starts or records a new session through the broker daemon.
    pub fn start_session(
        &self,
        session_id: SessionId,
        actor: String,
        project_id: Option<ProjectId>,
    ) -> KnoxResult<()> {
        self.expect_ok(&BrokerRequest::StartSession {
            session_id,
            actor,
            project_id,
        })
    }

    /// Ends an active session through the broker daemon.
    pub fn end_session(&self, session_id: SessionId) -> KnoxResult<Session> {
        match self.send(&BrokerRequest::EndSession { session_id })? {
            BrokerResponse::Session { session } => Ok(session),
            BrokerResponse::Error { message } => Err(KnoxError::Database(message)),
            other => Err(KnoxError::Database(format!(
                "Unexpected broker reply: {other:?}"
            ))),
        }
    }

    /// Marks an open doubt action as resolved through the broker daemon.
    pub fn resolve_doubt(&self, doubt_id: ActionId, note: String) -> KnoxResult<bool> {
        match self.send(&BrokerRequest::ResolveDoubt { doubt_id, note })? {
            BrokerResponse::Resolved { resolved } => Ok(resolved),
            BrokerResponse::Error { message } => Err(KnoxError::Database(message)),
            other => Err(KnoxError::Database(format!(
                "Unexpected broker reply: {other:?}"
            ))),
        }
    }

    /// Creates a directed causal link between two actions through the broker daemon.
    pub fn link_actions(&self, from: ActionId, to: ActionId, edge_type: String) -> KnoxResult<()> {
        self.expect_ok(&BrokerRequest::LinkActions {
            from,
            to,
            edge_type,
        })
    }

    /// Persists an idempotency record through the broker daemon.
    pub fn record_idempotency(
        &self,
        key: String,
        payload_hash: String,
        response_json: String,
    ) -> KnoxResult<()> {
        self.expect_ok(&BrokerRequest::RecordIdempotency {
            key,
            payload_hash,
            response_json,
        })
    }

    /// Persists a vector embedding for `action_id` through the broker daemon.
    pub fn put_embedding(&self, action_id: ActionId, vector: Vec<f32>) -> KnoxResult<()> {
        self.expect_ok(&BrokerRequest::PutEmbedding { action_id, vector })
    }

    /// Requests a Parquet snapshot checkpoint and WAL compaction on the broker daemon.
    pub fn compact(&self) -> KnoxResult<u64> {
        match self.send(&BrokerRequest::Compact)? {
            BrokerResponse::Compacted { reclaimed_bytes } => Ok(reclaimed_bytes),
            BrokerResponse::Error { message } => Err(KnoxError::Database(message)),
            other => Err(KnoxError::Database(format!(
                "Unexpected broker reply: {other:?}"
            ))),
        }
    }
}

struct SpawnLockGuard {
    _file: fs::File,
}

fn try_acquire_spawn_lock(lock_path: &Path) -> Option<SpawnLockGuard> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(lock_path)
        .ok()?;
    match file.try_lock() {
        Ok(()) => Some(SpawnLockGuard { _file: file }),
        Err(_) => None,
    }
}

fn resolve_broker_bin(spawn_bin: Option<&Path>) -> KnoxResult<PathBuf> {
    if let Ok(env_bin) = std::env::var("KNOX_BIN")
        && !env_bin.trim().is_empty()
    {
        return Ok(PathBuf::from(env_bin.trim()));
    }
    if let Some(bin) = spawn_bin {
        return Ok(bin.to_path_buf());
    }
    Ok(std::env::current_exe()?)
}

fn spawn_detached_broker(exe: &Path, profile_id: &str) -> KnoxResult<()> {
    let mut cmd = Command::new(exe);
    cmd.args(["broker", "start", "--profile", profile_id])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        // Parent stdio pipes stay usable, but must not leak into the daemon.
        // Inherited pipes keep MCP/CLI callers blocked after the parent exits.
        prevent_stdio_inheritance();
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }
    cmd.spawn().map_err(|err| {
        KnoxError::Io(std::io::Error::other(format!(
            "Failed to spawn Knox broker '{}': {err}",
            exe.display()
        )))
    })?;
    Ok(())
}

#[cfg(windows)]
fn prevent_stdio_inheritance() {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetStdHandle(n_std_handle: i32) -> *mut std::ffi::c_void;
        fn SetHandleInformation(
            h_object: *mut std::ffi::c_void,
            dw_mask: u32,
            dw_flags: u32,
        ) -> i32;
    }
    const STD_INPUT_HANDLE: i32 = -10;
    const STD_OUTPUT_HANDLE: i32 = -11;
    const STD_ERROR_HANDLE: i32 = -12;
    const HANDLE_FLAG_INHERIT: u32 = 0x0000_0001;
    unsafe {
        for std_handle in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            let handle = GetStdHandle(std_handle);
            if !handle.is_null() && handle != (-1_isize as *mut std::ffi::c_void) {
                let ok = SetHandleInformation(handle, HANDLE_FLAG_INHERIT, 0);
                if ok == 0 {
                    tracing::warn!(
                        std_handle,
                        "failed to clear HANDLE_FLAG_INHERIT on parent stdio before broker spawn"
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::broker::daemon::BrokerDaemon;
    use crate::core::profile::ProfileId;
    use crate::core::types::KnoxAction;
    use std::time::Duration;

    #[test]
    fn test_broker_daemon_roundtrip_and_shutdown() {
        let dir = tempfile::tempdir().unwrap();
        let paths = ProfilePaths::resolve_under(
            dir.path().to_path_buf(),
            ProfileId::sanitize("broker-test"),
            None,
        );
        let daemon = BrokerDaemon::open(paths.clone(), Some(Duration::from_secs(10))).unwrap();
        let handle = std::thread::spawn(move || daemon.serve().unwrap());

        for _ in 0..40 {
            if paths.broker_state_path.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }

        let client = BrokerClient::connect(&paths).unwrap();
        assert!(matches!(
            client.ping().unwrap(),
            BrokerResponse::Pong { .. }
        ));
        let receipt = client
            .record_batch(WriteBatch {
                actor: "agent".to_string(),
                actions: vec![KnoxAction {
                    actor: "agent".to_string(),
                    action_type: "decision".to_string(),
                    summary: "Brokered write succeeded".to_string(),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(receipt.committed_ids.len(), 1);
        assert!(matches!(
            client.shutdown().unwrap(),
            BrokerResponse::ShuttingDown
        ));
        handle.join().unwrap();
    }
}
