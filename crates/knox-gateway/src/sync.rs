use std::collections::HashMap;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncDecision {
    pub id: String,
    pub org: String,
    pub actor: String,
    pub summary: String,
    #[serde(default)]
    pub payload: Value,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncPushReceipt {
    pub org: String,
    pub accepted: usize,
    pub cursor: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncPullResponse {
    pub org: String,
    pub items: Vec<SyncDecision>,
    pub next_cursor: usize,
}

pub trait SyncStore: Send + Sync {
    fn push_decisions(
        &self,
        org: &str,
        items: Vec<SyncDecision>,
    ) -> std::io::Result<SyncPushReceipt>;
    fn pull_decisions(&self, org: &str, cursor: usize) -> std::io::Result<SyncPullResponse>;
}

#[derive(Default)]
pub struct InMemorySyncAdapter {
    orgs: Mutex<HashMap<String, Vec<SyncDecision>>>,
}

impl InMemorySyncAdapter {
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
        let accepted = items.len();
        entry.extend(items);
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

pub struct JsonlSyncAdapter {
    base_dir: PathBuf,
    write_lock: Mutex<()>,
}

impl JsonlSyncAdapter {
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
}

impl SyncStore for JsonlSyncAdapter {
    fn push_decisions(
        &self,
        org: &str,
        items: Vec<SyncDecision>,
    ) -> std::io::Result<SyncPushReceipt> {
        let _guard = self.write_lock.lock().unwrap_or_else(|p| p.into_inner());
        let path = self.org_file(org);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let existing = Self::read_all(&path)?.len();
        let mut file = OpenOptions::new().create(true).append(true).open(&path)?;
        let accepted = items.len();
        for item in items {
            let line = serde_json::to_string(&item)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
            writeln!(file, "{line}")?;
        }
        file.flush()?;
        Ok(SyncPushReceipt {
            org: org.to_string(),
            accepted,
            cursor: existing + accepted,
        })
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
