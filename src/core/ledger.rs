use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::core::error::KnoxResult;

/// Token accounting record for a single Knox tool invocation.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TokenEntry {
    pub timestamp: DateTime<Utc>,
    pub session_id: Option<String>,
    pub tool: String,
    pub schema_tax: usize,
    pub write_tokens: usize,
    pub read_tokens: usize,
    pub avoided_file_tokens_est: usize,
}

impl TokenEntry {
    /// Returns total measured token overhead (`schema_tax + write_tokens + read_tokens`).
    pub fn measured_overhead(&self) -> usize {
        self.schema_tax + self.write_tokens + self.read_tokens
    }

    /// Returns estimated net tokens saved (`avoided_file_tokens_est - measured_overhead`).
    pub fn net_tokens_saved_est(&self) -> isize {
        self.avoided_file_tokens_est as isize - self.measured_overhead() as isize
    }
}

/// Aggregated token overhead and estimated savings across a collection of [`TokenEntry`] rows.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LedgerSummary {
    pub total_calls: usize,
    pub total_schema_tax: usize,
    pub total_write_tokens: usize,
    pub total_read_tokens: usize,
    pub total_avoided_file_tokens_est: usize,
    pub net_tokens_saved_est: isize,
    pub net_positive_sessions: usize,
    pub net_negative_sessions: usize,
    pub is_estimated_savings: bool,
}

impl LedgerSummary {
    /// Aggregates token totals and per-session net savings from `entries`.
    pub fn from_entries(entries: &[TokenEntry]) -> Self {
        use std::collections::HashMap;
        let mut summary = Self {
            is_estimated_savings: true,
            ..Self::default()
        };
        let mut session_net: HashMap<String, isize> = HashMap::new();
        for e in entries {
            summary.total_calls += 1;
            summary.total_schema_tax += e.schema_tax;
            summary.total_write_tokens += e.write_tokens;
            summary.total_read_tokens += e.read_tokens;
            summary.total_avoided_file_tokens_est += e.avoided_file_tokens_est;
            let key = e
                .session_id
                .clone()
                .unwrap_or_else(|| "unscoped".to_string());
            *session_net.entry(key).or_insert(0) += e.net_tokens_saved_est();
        }
        let measured =
            summary.total_schema_tax + summary.total_write_tokens + summary.total_read_tokens;
        summary.net_tokens_saved_est =
            summary.total_avoided_file_tokens_est as isize - measured as isize;
        for net in session_net.values() {
            if *net >= 0 {
                summary.net_positive_sessions += 1;
            } else {
                summary.net_negative_sessions += 1;
            }
        }
        summary
    }
}

/// Persistence interface for recording and summarizing token accounting entries.
pub trait TokenLedger: Send + Sync {
    /// Records a single token usage entry.
    fn record(&self, entry: TokenEntry) -> KnoxResult<()>;
    /// Computes an aggregated summary over all recorded entries.
    fn summary(&self) -> KnoxResult<LedgerSummary>;
    /// Returns all recorded token entries.
    fn entries(&self) -> KnoxResult<Vec<TokenEntry>>;
}

/// Thread-safe in-memory [`TokenLedger`] implementation for tests and ephemeral sessions.
#[derive(Clone, Default)]
pub struct InMemoryLedger {
    inner: Arc<Mutex<Vec<TokenEntry>>>,
}

impl InMemoryLedger {
    /// Creates an empty in-memory token ledger.
    pub fn new() -> Self {
        Self::default()
    }
}

impl TokenLedger for InMemoryLedger {
    fn record(&self, entry: TokenEntry) -> KnoxResult<()> {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.push(entry);
        Ok(())
    }

    fn summary(&self) -> KnoxResult<LedgerSummary> {
        let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        Ok(LedgerSummary::from_entries(&guard))
    }

    fn entries(&self) -> KnoxResult<Vec<TokenEntry>> {
        let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        Ok(guard.clone())
    }
}

/// Append-only JSONL-backed [`TokenLedger`] adapter.
#[derive(Clone, Debug)]
pub struct JsonlLedgerAdapter {
    path: PathBuf,
}

impl JsonlLedgerAdapter {
    /// Creates a ledger adapter backed by the JSONL file at `path`.
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    /// Returns the filesystem path of the backing JSONL file.
    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl TokenLedger for JsonlLedgerAdapter {
    fn record(&self, entry: TokenEntry) -> KnoxResult<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        let line = serde_json::to_string(&entry)?;
        writeln!(file, "{line}")?;
        Ok(())
    }

    fn summary(&self) -> KnoxResult<LedgerSummary> {
        let entries = self.entries()?;
        Ok(LedgerSummary::from_entries(&entries))
    }

    fn entries(&self) -> KnoxResult<Vec<TokenEntry>> {
        if !self.path.exists() {
            return Ok(Vec::new());
        }
        let file = OpenOptions::new().read(true).open(&self.path)?;
        let reader = BufReader::new(file);
        let mut out = Vec::new();
        for line in reader.lines() {
            let line = line?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(entry) = serde_json::from_str::<TokenEntry>(trimmed) {
                out.push(entry);
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ledger_separates_measured_and_estimated() {
        let ledger = InMemoryLedger::new();
        ledger
            .record(TokenEntry {
                timestamp: Utc::now(),
                session_id: Some("s1".to_string()),
                tool: "knox_context".to_string(),
                schema_tax: 200,
                write_tokens: 0,
                read_tokens: 300,
                avoided_file_tokens_est: 2000,
            })
            .unwrap();
        ledger
            .record(TokenEntry {
                timestamp: Utc::now(),
                session_id: Some("s2".to_string()),
                tool: "knox_record".to_string(),
                schema_tax: 200,
                write_tokens: 150,
                read_tokens: 0,
                avoided_file_tokens_est: 0,
            })
            .unwrap();
        let summary = ledger.summary().unwrap();
        assert_eq!(summary.total_calls, 2);
        assert_eq!(summary.total_schema_tax, 400);
        assert_eq!(summary.total_write_tokens, 150);
        assert_eq!(summary.total_read_tokens, 300);
        assert_eq!(summary.total_avoided_file_tokens_est, 2000);
        assert_eq!(summary.net_tokens_saved_est, 1150);
        assert_eq!(summary.net_positive_sessions, 1);
        assert_eq!(summary.net_negative_sessions, 1);
        assert!(summary.is_estimated_savings);
    }

    #[test]
    fn test_jsonl_ledger_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let adapter = JsonlLedgerAdapter::new(dir.path().join("token_ledger.jsonl"));
        adapter
            .record(TokenEntry {
                timestamp: Utc::now(),
                session_id: Some("s1".to_string()),
                tool: "knox_trace".to_string(),
                schema_tax: 100,
                write_tokens: 0,
                read_tokens: 250,
                avoided_file_tokens_est: 1500,
            })
            .unwrap();
        assert_eq!(adapter.entries().unwrap().len(), 1);
        assert_eq!(adapter.summary().unwrap().net_tokens_saved_est, 1150);
    }
}
