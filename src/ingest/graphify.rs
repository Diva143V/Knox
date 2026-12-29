use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs;
use std::path::Path;

use serde::Deserialize;
use serde::de::{DeserializeSeed, IgnoredAny, MapAccess, SeqAccess, Visitor};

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

#[derive(Default)]
struct DeltaBuilder {
    cursor: Option<String>,
    files: Vec<CodeFileNode>,
    file_index_by_path: HashMap<String, usize>,
    symbols: Vec<CodeSymbolNode>,
    edges: Vec<CodeEdge>,
    subsystem_edges: Vec<CodeEdge>,
    seen_subsystem_edges: HashSet<(String, String)>,
    seen_keys: HashSet<String>,
}

impl DeltaBuilder {
    fn upsert_file(&mut self, path: String, subsystem: Option<&str>) {
        if let Some(&idx) = self.file_index_by_path.get(&path) {
            if self.files[idx].subsystem.is_none()
                && let Some(sub) = subsystem
            {
                self.files[idx].subsystem = Some(sub.to_string());
            }
            return;
        }
        let idx = self.files.len();
        self.file_index_by_path.insert(path.clone(), idx);
        self.files.push(CodeFileNode {
            path,
            subsystem: subsystem.map(ToString::to_string),
            content_hash: None,
        });
    }

    fn push_subsystem_edge(&mut self, from_key: String, subsystem: &str) {
        let to_key = format!("subsystem::{subsystem}");
        if self
            .seen_subsystem_edges
            .insert((from_key.clone(), to_key.clone()))
        {
            self.subsystem_edges.push(CodeEdge {
                from_key,
                to_key,
                edge_type: "in_subsystem".to_string(),
                provenance: Provenance::Extracted,
            });
        }
    }

    fn push_node(&mut self, node: GraphifyNode) {
        let kind = node.kind.unwrap_or_else(|| "symbol".to_string());
        let subsystem = node
            .subsystem
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let norm_file = node
            .file_path
            .as_deref()
            .map(normalize_repo_path)
            .unwrap_or_else(|| normalize_repo_path(&node.id));
        if kind.eq_ignore_ascii_case("file") || kind.eq_ignore_ascii_case("module") {
            self.seen_keys.insert(norm_file.clone());
            self.upsert_file(norm_file.clone(), subsystem.as_deref());
            if let Some(sub) = subsystem.as_deref() {
                self.push_subsystem_edge(norm_file, sub);
            }
        } else {
            let name = node.label.unwrap_or_else(|| node.id.clone());
            let key = format!("{norm_file}::{name}");
            self.seen_keys.insert(key.clone());
            self.seen_keys.insert(norm_file.clone());
            self.upsert_file(norm_file.clone(), subsystem.as_deref());
            if let Some(sub) = subsystem.as_deref() {
                self.push_subsystem_edge(norm_file.clone(), sub);
                self.push_subsystem_edge(key, sub);
            }
            self.symbols.push(CodeSymbolNode {
                file_path: norm_file,
                name,
                kind,
                subsystem,
            });
        }
    }

    fn push_link(&mut self, link: GraphifyLink) {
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
        self.edges.push(CodeEdge {
            from_key: normalize_repo_path(&link.source),
            to_key: normalize_repo_path(&link.target),
            edge_type: link
                .edge_type
                .unwrap_or_else(|| "CALLS".to_string())
                .to_ascii_uppercase(),
            provenance: prov,
        });
    }

    fn finish(mut self, project: &str, previous_keys: &HashSet<String>) -> CodeDelta {
        self.edges.extend(self.subsystem_edges);
        let removed_keys: Vec<String> =
            previous_keys.difference(&self.seen_keys).cloned().collect();
        CodeDelta {
            project: project.to_string(),
            source_cursor: self.cursor,
            files: self.files,
            symbols: self.symbols,
            edges: self.edges,
            removed_keys,
        }
    }
}

struct NodesSeed<'a>(&'a mut DeltaBuilder);

impl<'de> DeserializeSeed<'de> for NodesSeed<'_> {
    type Value = ();

    fn deserialize<D>(self, deserializer: D) -> Result<(), D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct NodesVisitor<'a>(&'a mut DeltaBuilder);

        impl<'de> Visitor<'de> for NodesVisitor<'_> {
            type Value = ();

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("an array of graphify nodes")
            }

            fn visit_seq<A>(self, mut seq: A) -> Result<(), A::Error>
            where
                A: SeqAccess<'de>,
            {
                while let Some(node) = seq.next_element::<GraphifyNode>()? {
                    self.0.push_node(node);
                }
                Ok(())
            }
        }

        deserializer.deserialize_seq(NodesVisitor(self.0))
    }
}

struct LinksSeed<'a>(&'a mut DeltaBuilder);

impl<'de> DeserializeSeed<'de> for LinksSeed<'_> {
    type Value = ();

    fn deserialize<D>(self, deserializer: D) -> Result<(), D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        struct LinksVisitor<'a>(&'a mut DeltaBuilder);

        impl<'de> Visitor<'de> for LinksVisitor<'_> {
            type Value = ();

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("an array of graphify edges or links")
            }

            fn visit_seq<A>(self, mut seq: A) -> Result<(), A::Error>
            where
                A: SeqAccess<'de>,
            {
                while let Some(link) = seq.next_element::<GraphifyLink>()? {
                    self.0.push_link(link);
                }
                Ok(())
            }
        }

        deserializer.deserialize_seq(LinksVisitor(self.0))
    }
}

struct StreamingGraphifyVisitor;

impl<'de> Visitor<'de> for StreamingGraphifyVisitor {
    type Value = DeltaBuilder;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a graphify JSON object with nodes and links/edges arrays")
    }

    fn visit_map<M>(self, mut map: M) -> Result<Self::Value, M::Error>
    where
        M: MapAccess<'de>,
    {
        let mut builder = DeltaBuilder::default();
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "nodes" => map.next_value_seed(NodesSeed(&mut builder))?,
                "links" | "edges" => map.next_value_seed(LinksSeed(&mut builder))?,
                "cursor" => builder.cursor = map.next_value()?,
                _ => {
                    let _: IgnoredAny = map.next_value()?;
                }
            }
        }
        Ok(builder)
    }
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
        let mut de = serde_json::Deserializer::from_str(raw);
        let builder = serde::Deserializer::deserialize_map(&mut de, StreamingGraphifyVisitor)?;
        Ok(builder.finish(project, previous_keys))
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
        let mut de = serde_json::Deserializer::from_reader(reader);
        let builder = serde::Deserializer::deserialize_map(&mut de, StreamingGraphifyVisitor)?;
        Ok(builder.finish(project, previous_keys))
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
        assert_eq!(delta.files[0].subsystem.as_deref(), Some("core"));
        assert_eq!(delta.symbols.len(), 1);
        assert_eq!(delta.symbols[0].subsystem.as_deref(), Some("core"));
        assert_eq!(delta.edges.len(), 4);
        assert_eq!(delta.edges[0].provenance, Provenance::Extracted);
        assert_eq!(delta.edges[1].provenance, Provenance::Inferred);
        assert_eq!(delta.edges[2].edge_type, "in_subsystem");
        assert_eq!(delta.edges[2].from_key, "src/lib.rs");
        assert_eq!(delta.edges[2].to_key, "subsystem::core");
        assert_eq!(delta.edges[3].edge_type, "in_subsystem");
        assert_eq!(delta.edges[3].from_key, "src/lib.rs::parse_config");
        assert_eq!(delta.edges[3].to_key, "subsystem::core");
        assert_eq!(
            delta.removed_keys,
            vec!["src/old.rs::removed_fn".to_string()]
        );
    }

    #[test]
    fn test_graphify_streaming_ignores_unknown_fields_and_backfills_subsystem() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("graph.json");
        let raw = r#"{
            "unknown_meta": {"nested": [1, 2, 3]},
            "nodes": [
                {"id": "src/a.rs", "type": "file"},
                {"id": "fn1", "label": "run", "type": "function", "file": "src/a.rs", "subsystem": "engine"}
            ],
            "edges": [
                {"from": "src/a.rs::run", "to": "src/b.rs::helper", "type": "imports"}
            ]
        }"#;
        fs::write(&path, raw).unwrap();

        let adapter = GraphifyJsonAdapter::new();
        let delta = adapter.load_delta(&path, "knox", &HashSet::new()).unwrap();
        assert_eq!(delta.files.len(), 1);
        assert_eq!(delta.files[0].subsystem.as_deref(), Some("engine"));
        assert_eq!(delta.symbols.len(), 1);
        assert_eq!(delta.edges[0].edge_type, "IMPORTS");
        assert!(
            delta
                .edges
                .iter()
                .any(|e| e.edge_type == "in_subsystem" && e.to_key == "subsystem::engine")
        );
    }
}
