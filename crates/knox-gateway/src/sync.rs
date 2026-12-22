use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A single decision record replicated through the gateway sync endpoint.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncDecision {
    /// Unique identifier used for deduplication within an organization.
    pub id: String,
    /// Owning organization identifier.
    pub org: String,
    /// Principal subject that submitted the decision.
    pub actor: String,
    /// Human-readable summary of the decision.
    pub summary: String,
    /// Raw JSON payload accompanying the decision.
    #[serde(default)]
    pub payload: Value,
}

/// Receipt returned after pushing decisions into a [`SyncStore`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncPushReceipt {
    /// Organization that received the push.
    pub org: String,
    /// Number of newly stored (non-duplicate) decisions.
    pub accepted: usize,
    /// Total persisted decision count after the push.
    pub cursor: usize,
}

/// Response returned when pulling decisions from a [`SyncStore`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncPullResponse {
    /// Organization queried for decisions.
    pub org: String,
    /// Decisions stored at or after the requested cursor.
    pub items: Vec<SyncDecision>,
    /// Next cursor offset to pass on subsequent pulls.
    pub next_cursor: usize,
}

/// Persistence seam for organization-scoped decision delta sync.
pub trait SyncStore: Send + Sync {
    /// Appends decisions for `org`, skipping IDs that have already been persisted.
    fn push_decisions(
        &self,
        org: &str,
        items: Vec<SyncDecision>,
    ) -> std::io::Result<SyncPushReceipt>;

    /// Returns decisions for `org` starting at `cursor`.
    fn pull_decisions(&self, org: &str, cursor: usize) -> std::io::Result<SyncPullResponse>;
}

/// Non-persistent in-memory [`SyncStore`] used by default and in tests.
#[derive(Default)]
pub struct InMemorySyncAdapter {
    orgs: Mutex<HashMap<String, Vec<SyncDecision>>>,
}

impl InMemorySyncAdapter {
    /// Creates an empty in-memory sync store.
    pub fn new() -> Self {
        Self::default()
    }
}

impl SyncStore for InMemorySyncAdapter {
    fn push_decisions(
        &self,
        org: &str,
        items: Vec<SyncDecision>,
    ) -> std::io::Result<SyncPushReceipt> {
        let mut guard = self.orgs.lock().unwrap_or_else(|p| p.into_inner());
        let entry = guard.entry(org.to_string()).or_default();
        let mut seen_ids: HashSet<String> = entry.iter().map(|d| d.id.clone()).collect();
        let mut accepted = 0usize;
        for item in items {
            if seen_ids.insert(item.id.clone()) {
                entry.push(item);
                accepted += 1;
            }
        }
        Ok(SyncPushReceipt {
            org: org.to_string(),
            accepted,
            cursor: entry.len(),
        })
    }

    fn pull_decisions(&self, org: &str, cursor: usize) -> std::io::Result<SyncPullResponse> {
        let guard = self.orgs.lock().unwrap_or_else(|p| p.into_inner());
        let list = guard.get(org);
        let items = match list {
            Some(v) if cursor < v.len() => v[cursor..].to_vec(),
            _ => Vec::new(),
        };
        let next_cursor = list.map(Vec::len).unwrap_or(0);
        Ok(SyncPullResponse {
            org: org.to_string(),
            items,
            next_cursor,
        })
    }
}

/// File-backed [`SyncStore`] that persists one JSONL log per organization.
pub struct JsonlSyncAdapter {
    base_dir: PathBuf,
    write_lock: Mutex<()>,
}

impl JsonlSyncAdapter {
    /// Creates a JSONL-backed sync store rooted at `base_dir`.
    pub fn new(base_dir: impl Into<PathBuf>) -> Self {
        Self {
            base_dir: base_dir.into(),
            write_lock: Mutex::new(()),
        }
    }

    fn org_file(&self, org: &str) -> PathBuf {
        let safe: String = org
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        self.base_dir.join(safe).join("decisions.jsonl")
    }

    fn read_all(path: &Path) -> std::io::Result<Vec<SyncDecision>> {
        if !path.is_file() {
            return Ok(Vec::new());
        }
        let file = File::open(path)?;
        let reader = BufReader::new(file);
        let mut out = Vec::new();
        for line in reader.lines() {
            let line = line?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(item) = serde_json::from_str::<SyncDecision>(trimmed) {
                out.push(item);
            }
        }
        Ok(out)
    }

    fn append_decisions(
        &self,
        org: &str,
        items: Vec<SyncDecision>,
    ) -> std::io::Result<SyncPushReceipt> {
        let _guard = self.write_lock.lock().unwrap_or_else(|p| p.into_inner());
        let path = self.org_file(org);
        let existing = Self::read_all(&path)?;
        let existing_count = existing.len();
        let mut seen_ids: HashSet<String> = existing.into_iter().map(|d| d.id).collect();
        let mut to_write = Vec::new();
        for item in items {
            if seen_ids.insert(item.id.clone()) {
                to_write.push(item);
            }
        }

        let mut accepted = 0usize;
        if !to_write.is_empty() {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
            for item in to_write {
                let line = serde_json::to_string(&item)
                    .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
                writeln!(file, "{line}")?;
                accepted += 1;
            }
            file.flush()?;
        }

        Ok(SyncPushReceipt {
            org: org.to_string(),
            accepted,
            cursor: existing_count + accepted,
        })
    }
}

impl SyncStore for JsonlSyncAdapter {
    fn push_decisions(
        &self,
        org: &str,
        items: Vec<SyncDecision>,
    ) -> std::io::Result<SyncPushReceipt> {
        self.append_decisions(org, items)
    }

    fn pull_decisions(&self, org: &str, cursor: usize) -> std::io::Result<SyncPullResponse> {
        let _guard = self.write_lock.lock().unwrap_or_else(|p| p.into_inner());
        let path = self.org_file(org);
        let all = Self::read_all(&path)?;
        let next_cursor = all.len();
        let items = if cursor < all.len() {
            all[cursor..].to_vec()
        } else {
            Vec::new()
        };
        Ok(SyncPullResponse {
            org: org.to_string(),
            items,
            next_cursor,
        })
    }
}
