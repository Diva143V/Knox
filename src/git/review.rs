//! Read-only Git inputs for local change review.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::core::error::{KnoxError, KnoxResult};

const MAX_REVIEW_FILE_BYTES: u64 = 1024 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewMode {
    Staged,
    Worktree,
}

pub struct ReviewCheckout {
    pub root: PathBuf,
    pub head: Option<String>,
}

pub struct ChangedPath {
    pub path: String,
    pub content_hash: Option<String>,
}

fn git(root: &Path, args: &[&str]) -> KnoxResult<Output> {
    Ok(Command::new("git")
        .arg("--no-optional-locks")
        .args(args)
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .current_dir(root)
        .output()?)
}

fn checked(output: Output) -> KnoxResult<Vec<u8>> {
    if output.status.success() {
        return Ok(output.stdout);
    }
    Err(KnoxError::InvalidInput(format!(
        "Git could not read the review scope: {}",
        String::from_utf8_lossy(&output.stderr).trim()
    )))
}

fn decode(bytes: Vec<u8>) -> KnoxResult<String> {
    String::from_utf8(bytes).map_err(|_| {
        KnoxError::InvalidInput("Git returned a path or revision that is not UTF-8".into())
    })
}

pub fn head_revision(root: &Path) -> KnoxResult<Option<String>> {
    let output = git(root, &["rev-parse", "--verify", "--quiet", "HEAD"])?;
    if output.status.success() {
        Ok(Some(decode(output.stdout)?.trim().to_string()))
    } else if output.status.code() == Some(1) || output.status.code() == Some(128) {
        // A repository without commits and an unversioned source scan have no HEAD.
        Ok(None)
    } else {
        checked(output).map(|_| None)
    }
}

pub fn content_hash(source: &[u8]) -> String {
    // Git may translate line endings between the index and the working tree.
    let normalized = String::from_utf8_lossy(source).replace("\r\n", "\n");
    format!("{:x}", Sha256::digest(normalized.as_bytes()))
}

impl ReviewCheckout {
    pub fn discover(path: &Path) -> KnoxResult<Self> {
        let output = checked(git(path, &["rev-parse", "--show-toplevel"])?)?;
        let root = PathBuf::from(decode(output)?.trim_end_matches(['\r', '\n'])).canonicalize()?;
        let head = head_revision(&root)?;
        Ok(Self { root, head })
    }

    pub fn changed_paths(
        &self,
        mode: ReviewMode,
        max_paths: usize,
    ) -> KnoxResult<(Vec<ChangedPath>, usize)> {
        // Disable rename detection so both sides of a move are checked.
        let mut diff = vec!["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff"];
        match (mode, self.head.as_deref()) {
            (ReviewMode::Staged, _) => diff.push("--cached"),
            (ReviewMode::Worktree, Some(head)) => diff.push(head),
            (ReviewMode::Worktree, None) => diff.push("--cached"),
        }
        let mut paths = self.path_list(&diff)?;
        let mut deleted = diff.clone();
        deleted.push("--diff-filter=D");
        let mut deleted_paths = self.path_list(&deleted)?;
        if matches!(mode, ReviewMode::Worktree) {
            if self.head.is_none() {
                let unstaged = ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff"];
                paths.extend(self.path_list(&unstaged)?);
                deleted_paths.extend(self.path_list(&[
                    "diff",
                    "--name-only",
                    "-z",
                    "--no-renames",
                    "--no-ext-diff",
                    "--diff-filter=D",
                ])?);
            }
            paths.extend(self.path_list(&["ls-files", "--others", "--exclude-standard", "-z"])?);
        }
        let omitted = paths.len().saturating_sub(max_paths);
        let changes = paths
            .into_iter()
            .take(max_paths)
            .map(|path| {
                let bytes = if crate::core::guardrails::is_file_excluded(&path) {
                    None
                } else {
                    match mode {
                        ReviewMode::Staged if !deleted_paths.contains(&path) => {
                            self.read_blob(&format!(":{path}"))?
                        }
                        ReviewMode::Staged => self.read_base_path(&path)?,
                        ReviewMode::Worktree => {
                            let file = self.root.join(&path);
                            match file.canonicalize() {
                                Ok(real) if real.starts_with(&self.root) && real.is_file() => {
                                    if real.metadata()?.len() <= MAX_REVIEW_FILE_BYTES {
                                        Some(std::fs::read(real)?)
                                    } else {
                                        None
                                    }
                                }
                                Ok(_) => None,
                                Err(err)
                                    if err.kind() == std::io::ErrorKind::NotFound
                                        && deleted_paths.contains(&path) =>
                                {
                                    self.read_base_path(&path)?
                                }
                                Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
                                Err(err) => return Err(err.into()),
                            }
                        }
                    }
                };
                let content_hash = bytes
                    .as_deref()
                    .filter(|bytes| std::str::from_utf8(bytes).is_ok())
                    .map(content_hash);
                Ok(ChangedPath { path, content_hash })
            })
            .collect::<KnoxResult<_>>()?;
        Ok((changes, omitted))
    }

    fn path_list(&self, args: &[&str]) -> KnoxResult<BTreeSet<String>> {
        let raw = decode(checked(git(&self.root, args)?)?)?;
        Ok(raw
            .split('\0')
            .filter(|path| !path.is_empty())
            .map(str::to_owned)
            .collect())
    }

    fn read_blob(&self, object: &str) -> KnoxResult<Option<Vec<u8>>> {
        let size = git(&self.root, &["cat-file", "-s", object])?;
        if !size.status.success()
            || !String::from_utf8_lossy(&size.stdout)
                .trim()
                .parse::<u64>()
                .is_ok_and(|bytes| bytes <= MAX_REVIEW_FILE_BYTES)
        {
            return Ok(None);
        }
        let output = git(&self.root, &["cat-file", "blob", object])?;
        // Gitlinks, unresolved index entries and unavailable objects have no reviewable bytes.
        Ok(output.status.success().then_some(output.stdout))
    }

    fn read_base_path(&self, path: &str) -> KnoxResult<Option<Vec<u8>>> {
        match &self.head {
            Some(head) => self.read_blob(&format!("{head}:{path}")),
            None => Ok(None),
        }
    }
}
