use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::core::error::KnoxResult;

pub const DEFAULT_SPAN_ROTATE_BYTES: u64 = 5 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OtelSpan {
    pub trace_id: String,
    pub span_id: String,
    pub timestamp: DateTime<Utc>,
    pub tool: String,
    pub profile_id: String,
    pub latency_ms: f64,
    pub query_plan_ms: f64,
    pub rows_returned: usize,
    pub schema_tax: usize,
    pub write_tokens: usize,
    pub read_tokens: usize,
    pub cache_hit: bool,
    pub error: Option<String>,
}

impl OtelSpan {
    pub fn new(tool: impl Into<String>, profile_id: impl Into<String>) -> Self {
        Self {
            trace_id: Uuid::new_v4().simple().to_string(),
            span_id: Uuid::new_v4().simple().to_string()[..16].to_string(),
            timestamp: Utc::now(),
            tool: tool.into(),
            profile_id: profile_id.into(),
            latency_ms: 0.0,
            query_plan_ms: 0.0,
            rows_returned: 0,
            schema_tax: 0,
            write_tokens: 0,
            read_tokens: 0,
            cache_hit: false,
            error: None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SpanSummary {
    pub total_spans: usize,
    pub error_count: usize,
    pub p50_latency_ms: f64,
    pub p95_latency_ms: f64,
    pub slow_query_count: usize,
    pub total_read_tokens: usize,
    pub total_write_tokens: usize,
}

impl SpanSummary {
    pub fn from_spans(spans: &[OtelSpan], slow_threshold_ms: f64) -> Self {
        if spans.is_empty() {
            return Self::default();
        }
        let mut latencies: Vec<f64> = spans.iter().map(|s| s.latency_ms).collect();
        latencies.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let p50 = percentile(&latencies, 0.50);
        let p95 = percentile(&latencies, 0.95);
        let error_count = spans.iter().filter(|s| s.error.is_some()).count();
        let slow_query_count = spans
            .iter()
            .filter(|s| s.latency_ms > slow_threshold_ms)
            .count();
        let total_read_tokens = spans.iter().map(|s| s.read_tokens).sum();
        let total_write_tokens = spans.iter().map(|s| s.write_tokens).sum();
        Self {
            total_spans: spans.len(),
            error_count,
            p50_latency_ms: p50,
            p95_latency_ms: p95,
            slow_query_count,
            total_read_tokens,
            total_write_tokens,
        }
    }
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() as f64) * p).ceil().max(1.0) as usize - 1;
    sorted[idx.min(sorted.len() - 1)]
}

#[derive(Clone, Debug)]
pub struct SpanWriter {
    path: PathBuf,
    max_bytes: u64,
}

impl SpanWriter {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            max_bytes: DEFAULT_SPAN_ROTATE_BYTES,
        }
    }

    pub fn with_max_bytes(mut self, max_bytes: u64) -> Self {
        self.max_bytes = max_bytes.max(1024);
        self
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn record(&self, span: &OtelSpan) -> KnoxResult<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        if let Ok(meta) = fs::metadata(&self.path)
            && meta.len() >= self.max_bytes
        {
            let rotated = self.path.with_extension("jsonl.1");
            let _ = fs::remove_file(&rotated);
            let _ = fs::rename(&self.path, rotated);
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        writeln!(file, "{}", serde_json::to_string(span)?)?;
        Ok(())
    }

    pub fn read_all(&self) -> KnoxResult<Vec<OtelSpan>> {
        if !self.path.exists() {
            return Ok(Vec::new());
        }
        let file = OpenOptions::new().read(true).open(&self.path)?;
        let reader = BufReader::new(file);
        let mut spans = Vec::new();
        for line in reader.lines() {
            let line = line?;
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(span) = serde_json::from_str::<OtelSpan>(trimmed) {
                spans.push(span);
            }
        }
        Ok(spans)
    }

    pub fn summarize(&self, slow_threshold_ms: f64) -> KnoxResult<SpanSummary> {
        let spans = self.read_all()?;
        Ok(SpanSummary::from_spans(&spans, slow_threshold_ms))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_span_writer_and_summary() {
        let dir = tempfile::tempdir().unwrap();
        let writer = SpanWriter::new(dir.path().join("spans.jsonl"));
        for ms in [10.0, 20.0, 30.0, 40.0, 120.0] {
            let mut span = OtelSpan::new("knox_trace", "repo-a");
            span.latency_ms = ms;
            span.rows_returned = 3;
            span.read_tokens = 100;
            writer.record(&span).unwrap();
        }
        let summary = writer.summarize(50.0).unwrap();
        assert_eq!(summary.total_spans, 5);
        assert_eq!(summary.slow_query_count, 1);
        assert_eq!(summary.p50_latency_ms, 30.0);
        assert_eq!(summary.p95_latency_ms, 120.0);
        assert_eq!(summary.total_read_tokens, 500);
    }
}
