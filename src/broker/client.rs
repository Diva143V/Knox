use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;

use crate::broker::{BrokerRequest, BrokerResponse, BrokerState};
use crate::core::error::{KnoxError, KnoxResult};
use crate::core::ids::SessionId;
use crate::core::profile::ProfilePaths;
use crate::storage::store::{CodeDelta, HandoffDigest, ImportReceipt, WriteBatch, WriteReceipt};

pub struct BrokerClient {
    addr: String,
}

impl BrokerClient {
    pub fn connect(paths: &ProfilePaths) -> KnoxResult<Self> {
        let raw = fs::read_to_string(&paths.broker_state_path).map_err(|_| {
            KnoxError::DatabaseBusy(format!(
                "No running broker found for profile '{}'",
                paths.id.as_str()
            ))
        })?;
        let state: BrokerState = serde_json::from_str(&raw)?;
        Ok(Self { addr: state.addr })
    }

    pub fn from_addr(addr: impl Into<String>) -> Self {
        Self { addr: addr.into() }
    }

    pub fn send(&self, request: &BrokerRequest) -> KnoxResult<BrokerResponse> {
        let mut stream = TcpStream::connect(&self.addr)?;
        let payload = serde_json::to_string(request)?;
        writeln!(stream, "{payload}")?;
        stream.flush()?;
        let mut reader = BufReader::new(stream);
        let mut line = String::new();
        reader.read_line(&mut line)?;
        let resp: BrokerResponse = serde_json::from_str(line.trim())?;
        Ok(resp)
    }

    pub fn ping(&self) -> KnoxResult<BrokerResponse> {
        self.send(&BrokerRequest::Ping)
    }

    pub fn status(&self) -> KnoxResult<BrokerResponse> {
        self.send(&BrokerRequest::Status)
    }

    pub fn shutdown(&self) -> KnoxResult<BrokerResponse> {
        self.send(&BrokerRequest::Shutdown)
    }

    pub fn record_batch(&self, batch: WriteBatch) -> KnoxResult<WriteReceipt> {
        match self.send(&BrokerRequest::RecordBatch { batch })? {
            BrokerResponse::WriteReceipt { receipt } => Ok(receipt),
            BrokerResponse::Error { message } => Err(KnoxError::Database(message)),
            other => Err(KnoxError::Database(format!(
                "Unexpected broker reply: {other:?}"
            ))),
        }
    }

    pub fn import_code_graph(&self, delta: CodeDelta) -> KnoxResult<ImportReceipt> {
        match self.send(&BrokerRequest::ImportCodeGraph { delta })? {
            BrokerResponse::ImportReceipt { receipt } => Ok(receipt),
            BrokerResponse::Error { message } => Err(KnoxError::Database(message)),
            other => Err(KnoxError::Database(format!(
                "Unexpected broker reply: {other:?}"
            ))),
        }
    }

    pub fn close_session(&self, session_id: SessionId, budget: usize) -> KnoxResult<HandoffDigest> {
        match self.send(&BrokerRequest::CloseSession { session_id, budget })? {
            BrokerResponse::HandoffDigest { digest } => Ok(digest),
            BrokerResponse::Error { message } => Err(KnoxError::Database(message)),
            other => Err(KnoxError::Database(format!(
                "Unexpected broker reply: {other:?}"
            ))),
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
