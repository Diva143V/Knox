use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Classification of a replicated record in the shared team knowledge graph.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncRecordKind {
    #[default]
    Decision,
    Handoff,
    CheckRule,
    Tombstone,
}

/// A single decision or handoff record replicated through the gateway sync endpoint.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncDecision {
    /// Unique identifier used for deduplication within an organization.
    pub id: String,
    /// Owning organization identifier.
    pub org: String,
    /// Principal subject that submitted the decision.
    pub actor: String,
    /// Human-readable summary of the decision or handoff.
    pub summary: String,
    /// Raw JSON payload accompanying the decision.
    #[serde(default)]
    pub payload: Value,
    /// Optional normalized repository identifier (`ProfileId` or `owner/repo`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repo: Option<String>,
    /// Record classification for hybrid sync and agent-to-agent handoffs.
    #[serde(default)]
    pub kind: SyncRecordKind,
    /// Optional team tag associated with this record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team: Option<String>,
    /// Optional recipient handles or team tags (`["bob", "team:ui"]`) for handoffs.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub target_actors: Vec<String>,
    /// Optional decision ID that this record supersedes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub supersedes: Option<String>,
    /// Optional RFC 3339 creation timestamp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<String>,
    /// Optional file paths or symbol references linked to this record.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<String>,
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

    /// Returns decisions for `org` optionally filtered to a single normalized `repo` identifier.
    fn pull_decisions_filtered(
        &self,
        org: &str,
        cursor: usize,
        repo: Option<&str>,
    ) -> std::io::Result<SyncPullResponse> {
        let mut resp = self.pull_decisions(org, cursor)?;
        if let Some(target_repo) = repo.map(str::trim).filter(|s| !s.is_empty()) {
            resp.items
                .retain(|item| item.repo.as_deref() == Some(target_repo));
        }
        Ok(resp)
    }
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
        // Use a collision-free SHA-256 digest so distinct orgs like "a/b" and "a_b" never merge.
        let hash = crate::admin::sha256_hex(org.as_bytes());
        self.base_dir
            .join(format!("org-{}", &hash[..16]))
            .join("decisions.jsonl")
    }

    fn read_all(path: &Path) -> std::io::Result<Vec<SyncDecision>> {
        if !path.is_file() {
            return Ok(Vec::new());
        }
        let file = File::open(path)?;
        let reader = BufReader::new(file);
        let mut out = Vec::new();
        for (line_idx, line) in reader.lines().enumerate() {
            let line = line?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let item = serde_json::from_str::<SyncDecision>(trimmed).map_err(|e| {
                std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!(
                        "Corrupt JSONL line {} in {}: {e}",
                        line_idx + 1,
                        path.display()
                    ),
                )
            })?;
            out.push(item);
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
            file.sync_all()?;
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
        let mut hidden_ids: HashSet<String> = HashSet::new();
        for item in &all {
            if item.kind == SyncRecordKind::Tombstone {
                hidden_ids.insert(item.id.clone());
            }
            if let Some(ref sup) = item.supersedes {
                hidden_ids.insert(sup.clone());
            }
        }
        let items = if cursor < all.len() {
            all[cursor..]
                .iter()
                .filter(|item| {
                    item.kind != SyncRecordKind::Tombstone && !hidden_ids.contains(&item.id)
                })
                .cloned()
                .collect()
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
