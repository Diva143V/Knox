//! Wire protocol types shared by the Knox broker daemon and client.

use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::core::ids::{ActionId, ProjectId, SessionId};
use crate::core::types::{KnoxAction, Project, Session};
use crate::storage::db::StorageStats;
use crate::storage::store::{CodeDelta, HandoffDigest, ImportReceipt, WriteBatch, WriteReceipt};

/// Default idle timeout before the broker daemon exits cleanly.
pub const DEFAULT_IDLE_TIMEOUT: Duration = Duration::from_secs(300);

/// Default timeout when waiting for an auto-spawned broker daemon to become ready.
pub const DEFAULT_SPAWN_TIMEOUT: Duration = Duration::from_secs(15);

/// Persisted discovery metadata for a running broker daemon.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BrokerState {
    pub profile_id: String,
    pub pid: u32,
    pub addr: String,
    pub started_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth_token: Option<String>,
}

/// Authenticated envelope wrapping a [`BrokerRequest`] over loopback TCP.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BrokerEnvelope {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    pub request: BrokerRequest,
}

/// Request message sent over loopback TCP to the broker daemon.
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
    Supersede {
        old_id: ActionId,
        new_id: ActionId,
    },
    UpdateAction {
        action: KnoxAction,
    },
    UpsertProject {
        project: Project,
    },
    StartSession {
        session_id: SessionId,
        actor: String,
        project_id: Option<ProjectId>,
    },
    EndSession {
        session_id: SessionId,
    },
    ResolveDoubt {
        doubt_id: ActionId,
        note: String,
    },
    LinkActions {
        from: ActionId,
        to: ActionId,
        edge_type: String,
    },
    RecordIdempotency {
        key: String,
        payload_hash: String,
        response_json: String,
    },
    PutEmbedding {
        action_id: ActionId,
        vector: Vec<f32>,
    },
    SetProjectEgress {
        project_id: String,
        allowed: bool,
    },
    Compact,
}

/// Response message returned by the broker daemon.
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
    Superseded,
    Ok,
    Session {
        session: Session,
    },
    Resolved {
        resolved: bool,
    },
    WriteReceipt {
        receipt: WriteReceipt,
    },
    ImportReceipt {
        receipt: ImportReceipt,
    },
    HandoffDigest {
        digest: HandoffDigest,
    },
    Compacted {
        reclaimed_bytes: u64,
    },
    Error {
        message: String,
    },
}
