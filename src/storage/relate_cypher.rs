//! Shared Cypher parameter, value, and path helpers for [super::relate_adapter::RelateAdapter].

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

use relate::{Connection, Error as RelateError, Value as RelateValue};

use crate::core::error::{KnoxError, KnoxResult};
use crate::storage::store::Provenance;

pub(super) fn map_relate_err(err: RelateError) -> KnoxError {
    match err {
        RelateError::Locked(msg) => KnoxError::DatabaseBusy(msg),
        RelateError::Capacity { .. } => KnoxError::OversizeInput(err.to_string()),
        RelateError::Io(msg) => KnoxError::Io(std::io::Error::other(msg)),
        other => {
            let text = other.to_string();
            let lower = text.to_ascii_lowercase();
            if lower.contains("locked") || lower.contains("writer lease") {
                KnoxError::DatabaseBusy(text)
            } else if lower.contains("memory limit") || lower.contains("logical_graph_size_limit") {
                KnoxError::OversizeInput(text)
            } else {
                KnoxError::Database(text)
            }
        }
    }
}

pub(super) fn query_count(conn: &mut Connection, cypher: &str) -> KnoxResult<usize> {
    let res = conn.query(cypher).map_err(map_relate_err)?;
    Ok(res
        .rows
        .first()
        .and_then(|r| r.first())
        .and_then(|v| match v {
            RelateValue::Int(i) => usize::try_from(*i).ok(),
            _ => None,
        })
        .unwrap_or(0))
}

pub(super) fn query_string_set(conn: &mut Connection, cypher: &str) -> KnoxResult<HashSet<String>> {
    let res = conn.query(cypher).map_err(map_relate_err)?;
    let mut set = HashSet::with_capacity(res.rows.len());
    for r in res.rows {
        if let Some(s) = r.first().and_then(val_as_str) {
            set.insert(s.to_string());
        }
    }
    Ok(set)
}

pub(super) fn query_code_keys(
    conn: &mut Connection,
    active_only: bool,
) -> KnoxResult<HashSet<String>> {
    let filter = if active_only {
        " WHERE n.closed_at IS NULL"
    } else {
        ""
    };
    let mut keys = query_string_set(conn, &format!("MATCH (n:CodeFile){filter} RETURN n.path"))?;
    keys.extend(query_string_set(
        conn,
        &format!("MATCH (n:CodeSymbol){filter} RETURN n.key"),
    )?);
    Ok(keys)
}

pub(super) fn params(pairs: &[(&str, RelateValue)]) -> BTreeMap<String, RelateValue> {
    pairs
        .iter()
        .map(|(k, v)| ((*k).to_string(), v.clone()))
        .collect()
}

pub(super) fn s_val(s: &str) -> RelateValue {
    RelateValue::String(s.to_string().into())
}

pub(super) fn val_as_str(v: &RelateValue) -> Option<&str> {
    match v {
        RelateValue::String(s) => Some(s.as_ref()),
        _ => None,
    }
}

pub(super) fn val_as_i64(v: &RelateValue) -> Option<i64> {
    match v {
        RelateValue::Int(i) => Some(*i),
        _ => None,
    }
}

pub(super) fn val_as_string_vec(v: &RelateValue) -> Vec<String> {
    match v {
        RelateValue::List(items) => items
            .iter()
            .filter_map(|i| val_as_str(i).map(ToString::to_string))
            .collect(),
        _ => Vec::new(),
    }
}

pub(super) fn provenance_str(p: Provenance) -> &'static str {
    match p {
        Provenance::Extracted => "EXTRACTED",
        Provenance::Inferred => "INFERRED",
    }
}

pub(super) fn sanitize_rel_type(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_uppercase()
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "RELATES_TO".to_string()
    } else {
        cleaned
    }
}

pub(super) fn sanitize_code_rel_type(raw: &str) -> &'static str {
    match raw.to_ascii_lowercase().as_str() {
        "calls" => "CALLS",
        "imports" => "IMPORTS",
        "in_subsystem" => "IN_SUBSYSTEM",
        _ => "RELATES_TO",
    }
}

pub(super) fn normalize_path(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches("./").to_string()
}

pub(super) fn dir_size_bytes(dir: &Path) -> u64 {
    if !dir.exists() {
        return 0;
    }
    if dir.is_file() {
        return fs::metadata(dir).map(|m| m.len()).unwrap_or(0);
    }
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            total = total.saturating_add(dir_size_bytes(&entry.path()));
        }
    }
    total
}

pub(super) fn matches_word_boundary(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() || needle.len() < 5 {
        return false;
    }
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.len() > h.len() {
        return false;
    }
    for start in 0..=(h.len() - n.len()) {
        if &h[start..start + n.len()] == n {
            let left_ok = start == 0 || !h[start - 1].is_ascii_alphanumeric();
            let right_idx = start + n.len();
            let right_ok = right_idx == h.len() || !h[right_idx].is_ascii_alphanumeric();
            if left_ok && right_ok {
                return true;
            }
        }
    }
    false
}
