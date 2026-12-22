use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::core::error::KnoxResult;

/// Default maximum byte size before the span JSONL log rotates to `.jsonl.1`.
pub const DEFAULT_SPAN_ROTATE_BYTES: u64 = 5 * 1024 * 1024;

/// A single OpenTelemetry-style performance and token span for a Knox tool call.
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
    /// Creates a new span with generated trace/span IDs stamped at the current UTC time.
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

/// Aggregated latency, error, and token statistics over a slice of [`OtelSpan`] records.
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
    /// Computes percentile latencies and token totals from `spans`, counting entries above `slow_threshold_ms`.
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

/// Append-only JSONL writer with single-file size-based rotation for [`OtelSpan`] records.
#[derive(Clone, Debug)]
pub struct SpanWriter {
    path: PathBuf,
    max_bytes: u64,
}

impl SpanWriter {
    /// Creates a writer targeting `path` with [`DEFAULT_SPAN_ROTATE_BYTES`].
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            max_bytes: DEFAULT_SPAN_ROTATE_BYTES,
        }
    }

    /// Overrides the rotation threshold in bytes (clamped to at least 1024 bytes).
    pub fn with_max_bytes(mut self, max_bytes: u64) -> Self {
        self.max_bytes = max_bytes.max(1024);
        self
    }

    /// Returns the filesystem path of the active span log file.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Appends `span` to the log file, rotating to `.jsonl.1` when the size limit is reached.
    pub fn record(&self, span: &OtelSpan) -> KnoxResult<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        if let Ok(meta) = fs::metadata(&self.path)
            && meta.len() >= self.max_bytes
        {
            let rotated = self.path.with_extension("jsonl.1");
            if let Err(err) = fs::remove_file(&rotated)
                && err.kind() != std::io::ErrorKind::NotFound
            {
                tracing::warn!(
                    path = %rotated.display(),
                    error = %err,
                    "Failed to remove previous rotated telemetry log"
                );
            }
            if let Err(err) = fs::rename(&self.path, &rotated) {
                tracing::warn!(
                    from = %self.path.display(),
                    to = %rotated.display(),
                    error = %err,
                    "Failed to rotate telemetry span log"
                );
            }
        }
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        writeln!(file, "{}", serde_json::to_string(span)?)?;
        Ok(())
    }

    /// Reads and deserializes all valid span entries from the active log file.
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

    /// Reads all recorded spans and summarizes them against `slow_threshold_ms`.
    pub fn summarize(&self, slow_threshold_ms: f64) -> KnoxResult<SpanSummary> {
        let spans = self.read_all()?;
        Ok(SpanSummary::from_spans(&spans, slow_threshold_ms))
    }
}

/// Optional OTLP/HTTP JSON span exporter strictly gated by explicit opt-in and Egress Gate.
///
/// Never performs outbound network traffic unless `egress_enabled` is `true` and an endpoint
/// is explicitly provided (or set via `KNOX_OTLP_ENDPOINT`).
pub fn export_span_otlp_json(
    span: &OtelSpan,
    endpoint: Option<&str>,
    egress_enabled: bool,
) -> KnoxResult<bool> {
    if !egress_enabled {
        return Ok(false);
    }
    let env_endpoint = std::env::var("KNOX_OTLP_ENDPOINT").ok();
    let Some(url) = endpoint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            env_endpoint
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
    else {
        return Ok(false);
    };
    let nanos = span
        .timestamp
        .timestamp_nanos_opt()
        .unwrap_or(0)
        .max(0)
        .to_string();
    let payload = serde_json::json!({
        "resourceSpans": [{
            "resource": {
                "attributes": [{
                    "key": "service.name",
                    "value": { "stringValue": "knox" }
                }]
            },
            "scopeSpans": [{
                "scope": { "name": "knox.telemetry" },
                "spans": [{
                    "traceId": span.trace_id,
                    "spanId": span.span_id,
                    "name": span.tool,
                    "startTimeUnixNano": nanos,
                    "endTimeUnixNano": nanos,
                    "attributes": [
                        { "key": "knox.profile_id", "value": { "stringValue": span.profile_id } },
                        { "key": "knox.latency_ms", "value": { "doubleValue": span.latency_ms } },
                        { "key": "knox.query_plan_ms", "value": { "doubleValue": span.query_plan_ms } },
                        { "key": "knox.rows_returned", "value": { "intValue": span.rows_returned.to_string() } },
                        { "key": "knox.schema_tax", "value": { "intValue": span.schema_tax.to_string() } },
                        { "key": "knox.write_tokens", "value": { "intValue": span.write_tokens.to_string() } },
                        { "key": "knox.read_tokens", "value": { "intValue": span.read_tokens.to_string() } },
                        { "key": "knox.cache_hit", "value": { "boolValue": span.cache_hit } }
                    ],
                    "status": {
                        "code": if span.error.is_some() { 2 } else { 1 },
                        "message": span.error.clone().unwrap_or_default()
                    }
                }]
            }]
        }]
    });
    let agent = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(3))
        .build();
    agent
        .post(url)
        .set("Content-Type", "application/json")
        .send_json(payload)
        .map_err(|err| {
            crate::core::error::KnoxError::Io(std::io::Error::other(format!(
                "OTLP export failed: {err}"
            )))
        })?;
    Ok(true)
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

    #[test]
    fn test_otlp_export_respects_egress_gate_and_opt_in() {
        let span = OtelSpan::new("knox_context", "repo-a");
        assert!(
            !export_span_otlp_json(&span, Some("http://127.0.0.1:1/v1/traces"), false).unwrap()
        );
        assert!(!export_span_otlp_json(&span, None, true).unwrap());
    }
}
