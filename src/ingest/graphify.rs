use std::collections::HashSet;
use std::fs;
use std::path::Path;

use serde::Deserialize;

use crate::core::error::KnoxResult;
use crate::storage::store::{CodeDelta, CodeEdge, CodeFileNode, CodeSymbolNode, Provenance};

pub trait CodeGraphImporter: Send + Sync {
    fn load_delta(
        &self,
        path: &Path,
        project: &str,
        previous_keys: &HashSet<String>,
    ) -> KnoxResult<CodeDelta>;
}

#[derive(Default)]
pub struct GraphifyJsonAdapter;

#[derive(Debug, Deserialize)]
struct GraphifyFile {
    #[serde(default)]
    nodes: Vec<GraphifyNode>,
    #[serde(default, alias = "edges", alias = "links")]
    links: Vec<GraphifyLink>,
    #[serde(default)]
    cursor: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GraphifyNode {
    id: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default, alias = "type", alias = "node_type")]
    kind: Option<String>,
    #[serde(default, alias = "file", alias = "source_file")]
    file_path: Option<String>,
    #[serde(default, alias = "community")]
    subsystem: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GraphifyLink {
    #[serde(alias = "from")]
    source: String,
    #[serde(alias = "to")]
    target: String,
    #[serde(default, alias = "type", alias = "relation")]
    edge_type: Option<String>,
    #[serde(default, alias = "confidence")]
    provenance: Option<String>,
}

impl GraphifyJsonAdapter {
    pub fn new() -> Self {
        Self
    }

    pub fn parse_str(
        &self,
        raw: &str,
        project: &str,
        previous_keys: &HashSet<String>,
    ) -> KnoxResult<CodeDelta> {
        let parsed: GraphifyFile = serde_json::from_str(raw)?;
        self.convert_parsed(parsed, project, previous_keys)
    }

    fn convert_parsed(
        &self,
        parsed: GraphifyFile,
        project: &str,
        previous_keys: &HashSet<String>,
    ) -> KnoxResult<CodeDelta> {
        let mut files = Vec::new();
        let mut symbols = Vec::new();
        let mut seen_keys = HashSet::new();
        let mut emitted_files = HashSet::new();

        for node in parsed.nodes {
            let kind = node.kind.unwrap_or_else(|| "symbol".to_string());
            let norm_file = node
                .file_path
                .as_deref()
                .map(normalize_repo_path)
                .unwrap_or_else(|| normalize_repo_path(&node.id));
            if kind.eq_ignore_ascii_case("file") || kind.eq_ignore_ascii_case("module") {
                seen_keys.insert(norm_file.clone());
                if emitted_files.insert(norm_file.clone()) {
                    files.push(CodeFileNode {
                        path: norm_file,
                        subsystem: node.subsystem,
                    });
                }
            } else {
                let name = node.label.unwrap_or_else(|| node.id.clone());
                let key = format!("{norm_file}::{name}");
                seen_keys.insert(key);
                seen_keys.insert(norm_file.clone());
                if emitted_files.insert(norm_file.clone()) {
                    files.push(CodeFileNode {
                        path: norm_file.clone(),
                        subsystem: node.subsystem.clone(),
                    });
                }
                symbols.push(CodeSymbolNode {
                    file_path: norm_file,
                    name,
                    kind,
                    subsystem: node.subsystem,
                });
            }
        }

        let mut edges = Vec::with_capacity(parsed.links.len());
        for link in parsed.links {
            let prov = match link
                .provenance
                .as_deref()
                .unwrap_or("EXTRACTED")
                .to_ascii_uppercase()
                .as_str()
            {
                "INFERRED" | "AMBIGUOUS" | "HEURISTIC" => Provenance::Inferred,
                _ => Provenance::Extracted,
            };
            edges.push(CodeEdge {
                from_key: normalize_repo_path(&link.source),
                to_key: normalize_repo_path(&link.target),
                edge_type: link
                    .edge_type
                    .unwrap_or_else(|| "CALLS".to_string())
                    .to_ascii_uppercase(),
                provenance: prov,
            });
        }

        let removed_keys: Vec<String> = previous_keys.difference(&seen_keys).cloned().collect();

        Ok(CodeDelta {
            project: project.to_string(),
            source_cursor: parsed.cursor,
            files,
            symbols,
            edges,
            removed_keys,
        })
    }
}

impl CodeGraphImporter for GraphifyJsonAdapter {
    fn load_delta(
        &self,
        path: &Path,
        project: &str,
        previous_keys: &HashSet<String>,
    ) -> KnoxResult<CodeDelta> {
        let file = fs::File::open(path)?;
        let reader = std::io::BufReader::new(file);
        let parsed: GraphifyFile = serde_json::from_reader(reader)?;
        self.convert_parsed(parsed, project, previous_keys)
    }
}

pub fn normalize_repo_path(path: &str) -> String {
    path.replace('\\', "/").trim_start_matches("./").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_graphify_import_provenance_and_soft_invalidation() {
        let raw = r#"{
            "cursor": "abc123",
            "nodes": [
                {"id": "src/lib.rs", "type": "file", "community": "core"},
                {"id": "sym1", "label": "parse_config", "type": "function", "file": "src/lib.rs", "community": "core"}
            ],
            "links": [
                {"source": "src/main.rs::main", "target": "src/lib.rs::parse_config", "relation": "calls", "confidence": "EXTRACTED"},
                {"source": "src/a.rs::foo", "target": "src/lib.rs::parse_config", "relation": "calls", "confidence": "INFERRED"}
            ]
        }"#;
        let mut prev = HashSet::new();
        prev.insert("src/old.rs::removed_fn".to_string());
        prev.insert("src/lib.rs".to_string());

        let adapter = GraphifyJsonAdapter::new();
        let delta = adapter.parse_str(raw, "knox", &prev).unwrap();
        assert_eq!(delta.files.len(), 1);
        assert_eq!(delta.symbols.len(), 1);
        assert_eq!(delta.edges.len(), 2);
        assert_eq!(delta.edges[0].provenance, Provenance::Extracted);
        assert_eq!(delta.edges[1].provenance, Provenance::Inferred);
        assert_eq!(
            delta.removed_keys,
            vec!["src/old.rs::removed_fn".to_string()]
        );
    }
}
