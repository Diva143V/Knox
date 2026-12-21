pub mod client;
pub mod daemon;

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::core::ids::SessionId;
use crate::storage::db::StorageStats;
use crate::storage::store::{CodeDelta, HandoffDigest, ImportReceipt, WriteBatch, WriteReceipt};

pub const DEFAULT_IDLE_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BrokerState {
    pub profile_id: String,
    pub pid: u32,
    pub addr: String,
    pub started_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum BrokerRequest {
    Ping,
    Status,
    Shutdown,
    RecordBatch {
        batch: WriteBatch,
    },
    ImportCodeGraph {
        delta: CodeDelta,
    },
    CloseSession {
        session_id: SessionId,
        budget: usize,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum BrokerResponse {
    Pong {
        pid: u32,
        profile_id: String,
    },
    Status {
        pid: u32,
        profile_id: String,
        stats: StorageStats,
    },
    ShuttingDown,
    WriteReceipt {
        receipt: WriteReceipt,
    },
    ImportReceipt {
        receipt: ImportReceipt,
    },
    HandoffDigest {
        digest: HandoffDigest,
    },
    Error {
        message: String,
    },
}
