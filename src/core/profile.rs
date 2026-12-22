use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::core::config::{DEFAULT_KNOX_DIR, expand_tilde};
use crate::core::error::KnoxResult;

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct ProfileId(pub String);

impl ProfileId {
    pub fn from_repo(repo_root: &Path, remote: Option<&str>) -> Self {
        let seed = remote
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(normalize_remote)
            .unwrap_or_else(|| {
                repo_root
                    .to_string_lossy()
                    .replace('\\', "/")
                    .to_lowercase()
            });
        let slug = derive_slug(&seed);
        let hash = fnv1a_hex(&seed);
        Self(format!("{slug}-{hash}"))
    }

    pub fn sanitize(raw: &str) -> Self {
        let cleaned: String = raw
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c.to_ascii_lowercase()
                } else {
                    '-'
                }
            })
            .collect();
        let trimmed = cleaned.trim_matches('-').to_string();
        if trimmed.is_empty() {
            Self("default".to_string())
        } else {
            Self(trimmed)
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for ProfileId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuthorIdentity {
    pub principal: String,
    pub email: Option<String>,
}

impl AuthorIdentity {
    pub fn local(principal: impl Into<String>, email: Option<String>) -> Self {
        let p = principal.into();
        let normalized = if p.trim().is_empty() {
            "local".to_string()
        } else {
            p.trim().to_string()
        };
        Self {
            principal: normalized,
            email: email
                .map(|e| e.trim().to_string())
                .filter(|e| !e.is_empty()),
        }
    }

    /// Resolves author identity from environment variables, falling back to `git config user.email`.
    pub fn from_env() -> Self {
        let email = std::env::var("KNOX_AUTHOR_EMAIL")
            .ok()
            .or_else(|| std::env::var("GIT_AUTHOR_EMAIL").ok())
            .or_else(read_git_user_email);
        let principal = std::env::var("KNOX_PRINCIPAL")
            .ok()
            .or_else(|| email.clone())
            .or_else(|| std::env::var("USERNAME").ok())
            .or_else(|| std::env::var("USER").ok())
            .unwrap_or_else(|| "local".to_string());
        Self::local(principal, email)
    }
}

fn read_git_user_email() -> Option<String> {
    let output = std::process::Command::new("git")
        .args(["config", "--get", "user.email"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let email = String::from_utf8_lossy(&output.stdout).trim().to_string();
    (!email.is_empty()).then_some(email)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProfilePaths {
    pub id: ProfileId,
    pub root_dir: PathBuf,
    pub store_dir: PathBuf,
    pub telemetry_dir: PathBuf,
    pub ledger_path: PathBuf,
    pub broker_state_path: PathBuf,
    pub org_overlay_dir: Option<PathBuf>,
}

impl ProfilePaths {
    pub fn resolve(id: ProfileId) -> Self {
        let base = profiles_base_dir();
        Self::resolve_under(base, id, None)
    }

    pub fn resolve_under(
        base_dir: PathBuf,
        id: ProfileId,
        org_overlay_dir: Option<PathBuf>,
    ) -> Self {
        let root_dir = base_dir.join(id.as_str());
        let store_dir = root_dir.join("parquet");
        let telemetry_dir = root_dir.join("telemetry");
        let ledger_path = telemetry_dir.join("token_ledger.jsonl");
        let broker_state_path = root_dir.join("broker.json");
        Self {
            id,
            root_dir,
            store_dir,
            telemetry_dir,
            ledger_path,
            broker_state_path,
            org_overlay_dir,
        }
    }

    pub fn ensure_dirs(&self) -> KnoxResult<()> {
        std::fs::create_dir_all(&self.store_dir)?;
        std::fs::create_dir_all(&self.telemetry_dir)?;
        Ok(())
    }

    pub fn is_outside_repo(&self, repo_root: &Path) -> bool {
        let norm_root = repo_root
            .to_string_lossy()
            .replace('\\', "/")
            .to_lowercase();
        let norm_store = self
            .root_dir
            .to_string_lossy()
            .replace('\\', "/")
            .to_lowercase();
        !norm_store.starts_with(norm_root.trim_end_matches('/'))
    }
}

pub fn profiles_base_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var("KNOX_PROFILES_DIR")
        && !override_dir.trim().is_empty()
    {
        return expand_tilde(override_dir.trim());
    }
    expand_tilde(DEFAULT_KNOX_DIR).join("profiles")
}

pub fn shared_decisions_path(repo_root: &Path) -> PathBuf {
    repo_root.join(".knox").join("shared-decisions.jsonl")
}

fn normalize_remote(remote: &str) -> String {
    remote
        .trim()
        .trim_end_matches(".git")
        .replace('\\', "/")
        .to_lowercase()
}

fn derive_slug(seed: &str) -> String {
    let last = seed.rsplit('/').next().unwrap_or(seed);
    let cleaned: String = last
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect();
    let slug = cleaned.trim_matches('-');
    if slug.is_empty() {
        "repo".to_string()
    } else {
        slug.chars().take(24).collect()
    }
}

fn fnv1a_hex(input: &str) -> String {
    let mut hasher = DefaultHasher::new();
    input.hash(&mut hasher);
    format!("{:08x}", (hasher.finish() & 0xffff_ffff) as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_profile_id_stability_and_isolation() {
        let a = ProfileId::from_repo(
            Path::new("/work/repo-a"),
            Some("https://github.com/org/repo-a.git"),
        );
        let b = ProfileId::from_repo(
            Path::new("/other/repo-a"),
            Some("https://github.com/org/repo-a"),
        );
        let c = ProfileId::from_repo(
            Path::new("/work/repo-b"),
            Some("https://github.com/org/repo-b.git"),
        );
        assert_eq!(a, b);
        assert_ne!(a, c);
    }

    #[test]
    fn test_profile_paths_outside_repo() {
        let repo = Path::new("/tmp/my-repo");
        let id = ProfileId::from_repo(repo, None);
        let paths = ProfilePaths::resolve_under(PathBuf::from("/tmp/knox-profiles"), id, None);
        assert!(paths.is_outside_repo(repo));
    }
}
