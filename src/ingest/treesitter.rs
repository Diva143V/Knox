use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use ignore::WalkBuilder;
use tree_sitter::{Language, Node, Parser};

use crate::core::error::{KnoxError, KnoxResult};
use crate::ingest::graphify::{CodeGraphImporter, normalize_repo_path};
use crate::storage::store::{CodeDelta, CodeEdge, CodeFileNode, CodeSymbolNode, Provenance};

const SKIP_DIRS: &[&str] = &[
    "target",
    "node_modules",
    ".git",
    "dist",
    "build",
    "__pycache__",
    ".venv",
    ".knox",
    "graphify-out",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SourceLang {
    Rust,
    TypeScript,
    Tsx,
    JavaScript,
    Python,
}

impl SourceLang {
    fn from_path(path: &Path) -> Option<Self> {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        match ext.as_str() {
            "rs" => Some(Self::Rust),
            "ts" => Some(Self::TypeScript),
            "tsx" => Some(Self::Tsx),
            "js" | "mjs" | "cjs" | "jsx" => Some(Self::JavaScript),
            "py" => Some(Self::Python),
            _ => None,
        }
    }

    fn language(self) -> Language {
        match self {
            Self::Rust => tree_sitter_rust::LANGUAGE.into(),
            Self::TypeScript => tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
            Self::Tsx => tree_sitter_typescript::LANGUAGE_TSX.into(),
            Self::JavaScript => tree_sitter_javascript::LANGUAGE.into(),
            Self::Python => tree_sitter_python::LANGUAGE.into(),
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct TreeSitterAdapter {
    pub use_label_propagation: bool,
}

impl TreeSitterAdapter {
    pub fn new() -> Self {
        Self {
            use_label_propagation: false,
        }
    }

    pub fn with_label_propagation(mut self, enabled: bool) -> Self {
        self.use_label_propagation = enabled;
        self
    }

    pub fn scan_repo(
        &self,
        root: &Path,
        project: &str,
        previous_keys: &HashSet<String>,
    ) -> KnoxResult<CodeDelta> {
        let mut files = Vec::new();
        let mut symbols = Vec::new();
        let mut raw_edges = Vec::new();
        let mut seen_keys = HashSet::new();
        let mut symbol_keys_by_name: HashMap<String, Vec<String>> = HashMap::new();

        let walker = WalkBuilder::new(root)
            .standard_filters(true)
            .hidden(false)
            .filter_entry(|entry| {
                if entry.file_type().is_some_and(|ft| ft.is_dir())
                    && let Some(name) = entry.file_name().to_str()
                {
                    return !SKIP_DIRS.contains(&name);
                }
                true
            })
            .build();

        for entry in walker {
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue,
            };
            if !entry.file_type().is_some_and(|ft| ft.is_file()) {
                continue;
            }
            let path = entry.path();
            let Some(lang) = SourceLang::from_path(path) else {
                continue;
            };
            let rel = match path.strip_prefix(root) {
                Ok(r) => normalize_repo_path(&r.to_string_lossy()),
                Err(_) => normalize_repo_path(&path.to_string_lossy()),
            };
            let Ok(source) = fs::read_to_string(path) else {
                continue;
            };

            let subsystem = derive_folder_subsystem(&rel);
            let Ok(parsed) = parse_source_file(lang, &rel, &source, &subsystem) else {
                continue;
            };
            seen_keys.insert(rel.clone());
            files.push(CodeFileNode {
                path: rel.clone(),
                subsystem: Some(subsystem),
                content_hash: Some(crate::git::review::content_hash(source.as_bytes())),
            });

            {
                for sym in parsed.symbols {
                    let key = format!("{}::{}", sym.file_path, sym.name);
                    seen_keys.insert(key.clone());
                    symbol_keys_by_name
                        .entry(sym.name.clone())
                        .or_default()
                        .push(key);
                    symbols.push(sym);
                }
                raw_edges.extend(parsed.edges);
            }
        }

        let mut edges = Vec::with_capacity(raw_edges.len());
        for (from_key, raw_target, edge_type) in raw_edges {
            if edge_type == "IMPORTS" {
                edges.push(CodeEdge {
                    from_key,
                    to_key: raw_target,
                    edge_type,
                    provenance: Provenance::Extracted,
                });
                continue;
            }
            if let Some(targets) = symbol_keys_by_name.get(&raw_target) {
                if targets.len() == 1 {
                    edges.push(CodeEdge {
                        from_key,
                        to_key: targets[0].clone(),
                        edge_type,
                        provenance: Provenance::Extracted,
                    });
                } else {
                    for target in targets {
                        edges.push(CodeEdge {
                            from_key: from_key.clone(),
                            to_key: target.clone(),
                            edge_type: edge_type.clone(),
                            provenance: Provenance::Inferred,
                        });
                    }
                }
            }
        }

        if self.use_label_propagation {
            apply_label_propagation(&mut files, &mut symbols, &edges);
        }

        let removed_keys: Vec<String> = previous_keys.difference(&seen_keys).cloned().collect();

        Ok(CodeDelta {
            project: project.to_string(),
            source_cursor: crate::git::review::head_revision(root).ok().flatten(),
            files,
            symbols,
            edges,
            removed_keys,
        })
    }
}

impl CodeGraphImporter for TreeSitterAdapter {
    fn load_delta(
        &self,
        path: &Path,
        project: &str,
        previous_keys: &HashSet<String>,
    ) -> KnoxResult<CodeDelta> {
        self.scan_repo(path, project, previous_keys)
    }
}

struct ParsedFile {
    symbols: Vec<CodeSymbolNode>,
    edges: Vec<(String, String, String)>,
}

fn parse_source_file(
    lang: SourceLang,
    rel_path: &str,
    source: &str,
    subsystem: &str,
) -> KnoxResult<ParsedFile> {
    let mut parser = Parser::new();
    parser
        .set_language(&lang.language())
        .map_err(|e| KnoxError::InvalidInput(format!("tree-sitter language error: {e}")))?;
    let tree = parser
        .parse(source, None)
        .ok_or_else(|| KnoxError::InvalidInput(format!("Failed to parse {rel_path}")))?;

    let mut symbols = Vec::new();
    let mut edges = Vec::new();
    let bytes = source.as_bytes();
    collect_node(
        lang,
        tree.root_node(),
        bytes,
        rel_path,
        subsystem,
        None,
        &mut symbols,
        &mut edges,
    );
    Ok(ParsedFile { symbols, edges })
}

#[allow(clippy::too_many_arguments)]
fn collect_node(
    lang: SourceLang,
    node: Node<'_>,
    source: &[u8],
    rel_path: &str,
    subsystem: &str,
    enclosing_symbol: Option<&str>,
    symbols: &mut Vec<CodeSymbolNode>,
    edges: &mut Vec<(String, String, String)>,
) {
    let kind = node.kind();

    if let Some((sym_kind, name)) = extract_symbol_decl(lang, node, source) {
        let sym_key = format!("{rel_path}::{name}");
        symbols.push(CodeSymbolNode {
            file_path: rel_path.to_string(),
            name: name.clone(),
            kind: sym_kind.to_string(),
            subsystem: Some(subsystem.to_string()),
        });
        let mut cursor = node.walk();
        for child in node.children(&mut cursor) {
            collect_node(
                lang,
                child,
                source,
                rel_path,
                subsystem,
                Some(&sym_key),
                symbols,
                edges,
            );
        }
        return;
    }

    if let Some(import_target) = extract_import(lang, node, source) {
        edges.push((rel_path.to_string(), import_target, "IMPORTS".to_string()));
    } else if let Some(callee) = extract_call(lang, node, source) {
        let from_key = enclosing_symbol.unwrap_or(rel_path);
        edges.push((from_key.to_string(), callee, "CALLS".to_string()));
    }

    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if kind == "string_literal" || kind == "comment" || kind == "line_comment" {
            continue;
        }
        collect_node(
            lang,
            child,
            source,
            rel_path,
            subsystem,
            enclosing_symbol,
            symbols,
            edges,
        );
    }
}

fn node_text<'a>(node: Node<'_>, source: &'a [u8]) -> &'a str {
    node.utf8_text(source).unwrap_or("").trim()
}

fn extract_symbol_decl(
    lang: SourceLang,
    node: Node<'_>,
    source: &[u8],
) -> Option<(&'static str, String)> {
    let (sym_kind, field) = match (lang, node.kind()) {
        (SourceLang::Rust, "function_item") => ("function", "name"),
        (SourceLang::Rust, "struct_item") => ("struct", "name"),
        (SourceLang::Rust, "enum_item") => ("enum", "name"),
        (SourceLang::Rust, "trait_item") => ("trait", "name"),
        (SourceLang::Rust, "type_item") => ("type", "name"),
        (
            SourceLang::TypeScript | SourceLang::Tsx | SourceLang::JavaScript,
            "function_declaration",
        ) => ("function", "name"),
        (
            SourceLang::TypeScript | SourceLang::Tsx | SourceLang::JavaScript,
            "method_definition",
        ) => ("method", "name"),
        (
            SourceLang::TypeScript | SourceLang::Tsx | SourceLang::JavaScript,
            "class_declaration",
        ) => ("class", "name"),
        (SourceLang::TypeScript | SourceLang::Tsx, "interface_declaration") => {
            ("interface", "name")
        }
        (SourceLang::TypeScript | SourceLang::Tsx, "type_alias_declaration") => ("type", "name"),
        (SourceLang::Python, "function_definition") => ("function", "name"),
        (SourceLang::Python, "class_definition") => ("class", "name"),
        _ => return None,
    };
    let name_node = node.child_by_field_name(field)?;
    let name = node_text(name_node, source);
    if name.is_empty() {
        return None;
    }
    Some((sym_kind, name.to_string()))
}

fn extract_import(lang: SourceLang, node: Node<'_>, source: &[u8]) -> Option<String> {
    match (lang, node.kind()) {
        (SourceLang::Rust, "use_declaration") => {
            let arg = node.child_by_field_name("argument")?;
            let text = node_text(arg, source);
            if text.is_empty() {
                None
            } else {
                Some(text.to_string())
            }
        }
        (SourceLang::TypeScript | SourceLang::Tsx | SourceLang::JavaScript, "import_statement") => {
            let src = node.child_by_field_name("source")?;
            let cleaned = node_text(src, source).trim_matches(&['\'', '"'][..]);
            if cleaned.is_empty() {
                None
            } else {
                Some(cleaned.to_string())
            }
        }
        (SourceLang::Python, "import_from_statement") => {
            let module = node.child_by_field_name("module_name")?;
            let text = node_text(module, source);
            if text.is_empty() {
                None
            } else {
                Some(text.to_string())
            }
        }
        (SourceLang::Python, "import_statement") => {
            let name = node.child_by_field_name("name")?;
            let text = node_text(name, source);
            if text.is_empty() {
                None
            } else {
                Some(text.to_string())
            }
        }
        _ => None,
    }
}

fn extract_call(lang: SourceLang, node: Node<'_>, source: &[u8]) -> Option<String> {
    let func_node = match (lang, node.kind()) {
        (
            SourceLang::Rust | SourceLang::TypeScript | SourceLang::Tsx | SourceLang::JavaScript,
            "call_expression",
        ) => node.child_by_field_name("function")?,
        (SourceLang::Python, "call") => node.child_by_field_name("function")?,
        _ => return None,
    };
    let raw = node_text(func_node, source);
    let leaf = raw
        .rsplit("::")
        .next()
        .unwrap_or(raw)
        .rsplit('.')
        .next()
        .unwrap_or(raw)
        .trim();
    if leaf.is_empty() || leaf.len() > 80 {
        return None;
    }
    Some(leaf.to_string())
}

pub fn derive_folder_subsystem(rel_path: &str) -> String {
    let parts: Vec<&str> = rel_path.split('/').collect();
    if parts.len() <= 1 {
        return "root".to_string();
    }
    if parts.len() >= 3 && (parts[0] == "src" || parts[0] == "crates" || parts[0] == "ui") {
        return format!("{}/{}", parts[0], parts[1]);
    }
    parts[0].to_string()
}

pub fn apply_label_propagation(
    files: &mut [CodeFileNode],
    symbols: &mut [CodeSymbolNode],
    edges: &[CodeEdge],
) {
    let mut labels: HashMap<String, String> = HashMap::new();
    let mut adj: HashMap<String, Vec<String>> = HashMap::new();

    for f in files.iter() {
        let label = f.subsystem.clone().unwrap_or_else(|| "root".to_string());
        labels.insert(f.path.clone(), label);
    }
    for s in symbols.iter() {
        let key = format!("{}::{}", s.file_path, s.name);
        let label = s.subsystem.clone().unwrap_or_else(|| "root".to_string());
        labels.insert(key, label);
    }
    for e in edges {
        if labels.contains_key(&e.from_key) && labels.contains_key(&e.to_key) {
            adj.entry(e.from_key.clone())
                .or_default()
                .push(e.to_key.clone());
            adj.entry(e.to_key.clone())
                .or_default()
                .push(e.from_key.clone());
        }
    }

    let mut nodes: Vec<String> = labels.keys().cloned().collect();
    nodes.sort();

    for _ in 0..8 {
        let mut changed = false;
        for node in &nodes {
            let Some(neighbors) = adj.get(node) else {
                continue;
            };
            if neighbors.is_empty() {
                continue;
            }
            let mut counts: HashMap<&str, usize> = HashMap::new();
            for n in neighbors {
                if let Some(lbl) = labels.get(n) {
                    *counts.entry(lbl.as_str()).or_insert(0) += 1;
                }
            }
            let best = counts
                .into_iter()
                .max_by(|(la, ca), (lb, cb)| ca.cmp(cb).then_with(|| lb.cmp(la)))
                .map(|(l, _)| l.to_string());
            if let Some(new_lbl) = best
                && labels.get(node).is_some_and(|old| old != &new_lbl)
            {
                labels.insert(node.clone(), new_lbl);
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }

    for f in files.iter_mut() {
        if let Some(lbl) = labels.get(&f.path) {
            f.subsystem = Some(lbl.clone());
        }
    }
    for s in symbols.iter_mut() {
        let key = format!("{}::{}", s.file_path, s.name);
        if let Some(lbl) = labels.get(&key) {
            s.subsystem = Some(lbl.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_treesitter_scans_rust_ts_js_py() {
        let dir = tempdir().unwrap();
        let src = dir.path().join("src");
        fs::create_dir_all(src.join("core")).unwrap();
        fs::write(
            src.join("core").join("mod.rs"),
            "use std::fs;\npub fn parse_config() { load_raw(); }\npub fn load_raw() {}\n",
        )
        .unwrap();
        fs::write(
            src.join("app.ts"),
            "import { helper } from './helper';\nexport function runApp() { helper(); }\n",
        )
        .unwrap();
        fs::write(src.join("helper.js"), "export function helper() {}\n").unwrap();
        fs::write(
            src.join("worker.py"),
            "import os\ndef execute_job():\n    runApp()\n",
        )
        .unwrap();
        fs::create_dir_all(dir.path().join("target")).unwrap();
        fs::write(
            dir.path().join("target").join("ignored.rs"),
            "pub fn skip_me() {}\n",
        )
        .unwrap();

        let adapter = TreeSitterAdapter::new();
        let mut prev = HashSet::new();
        prev.insert("src/old.rs::deleted_fn".to_string());
        let delta = adapter.scan_repo(dir.path(), "demo", &prev).unwrap();

        assert!(delta.files.iter().any(|f| f.path == "src/core/mod.rs"));
        assert!(!delta.files.iter().any(|f| f.path.contains("target/")));
        assert!(delta.symbols.iter().any(|s| s.name == "parse_config"));
        assert!(delta.symbols.iter().any(|s| s.name == "runApp"));
        assert!(delta.symbols.iter().any(|s| s.name == "helper"));
        assert!(delta.symbols.iter().any(|s| s.name == "execute_job"));
        assert!(delta.edges.iter().any(|e| e.edge_type == "CALLS"
            && e.from_key == "src/core/mod.rs::parse_config"
            && e.to_key == "src/core/mod.rs::load_raw"
            && e.provenance == Provenance::Extracted));
        assert!(delta.edges.iter().any(|e| e.edge_type == "IMPORTS"));
        assert_eq!(
            delta.removed_keys,
            vec!["src/old.rs::deleted_fn".to_string()]
        );
    }

    #[test]
    fn test_label_propagation_groups_connected_symbols() {
        let mut files = vec![
            CodeFileNode {
                path: "a.rs".to_string(),
                subsystem: Some("alpha".to_string()),
                content_hash: None,
            },
            CodeFileNode {
                path: "b.rs".to_string(),
                subsystem: Some("beta".to_string()),
                content_hash: None,
            },
            CodeFileNode {
                path: "c.rs".to_string(),
                subsystem: Some("alpha".to_string()),
                content_hash: None,
            },
        ];
        let mut symbols = Vec::new();
        let edges = vec![
            CodeEdge {
                from_key: "b.rs".to_string(),
                to_key: "a.rs".to_string(),
                edge_type: "CALLS".to_string(),
                provenance: Provenance::Extracted,
            },
            CodeEdge {
                from_key: "b.rs".to_string(),
                to_key: "c.rs".to_string(),
                edge_type: "CALLS".to_string(),
                provenance: Provenance::Extracted,
            },
        ];
        apply_label_propagation(&mut files, &mut symbols, &edges);
        assert_eq!(files[1].subsystem.as_deref(), Some("alpha"));
    }
}
