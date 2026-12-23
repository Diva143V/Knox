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

    /// Derives a consistent repository profile ID from a database path.
    ///
    /// Strips a trailing database filename and `.knox` directory so `<repo>/.knox/knox.db`
    /// hashes to the exact same [`ProfileId`] as `<repo>`. When pointed at the global
    /// `~/.knox/knox.db`, falls back to the current working directory when available.
    pub fn from_db_path(db_path: &Path) -> Self {
        let mut dir = if is_db_file_path(db_path) {
            db_path.parent().unwrap_or(db_path)
        } else {
            db_path
        };
        let was_in_knox_dir = dir.file_name().and_then(|n| n.to_str()) == Some(".knox");
        if was_in_knox_dir && let Some(parent) = dir.parent() {
            dir = parent;
        }
        let resolved = canonicalize_best_effort(dir);
        if was_in_knox_dir
            && is_global_home_dir(&resolved)
            && let Ok(cwd) = std::env::current_dir()
        {
            return Self::from_repo(&canonicalize_best_effort(&cwd), None);
        }
        Self::from_repo(&resolved, None)
    }
}

fn is_db_file_path(path: &Path) -> bool {
    if path.is_file() {
        return true;
    }
    matches!(
        path.extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.to_ascii_lowercase())
            .as_deref(),
        Some("db" | "sqlite" | "sqlite3" | "wal" | "shm" | "knox")
    )
}

fn canonicalize_best_effort(path: &Path) -> PathBuf {
    if let Ok(canonical) = std::fs::canonicalize(path) {
        return canonical;
    }
    if path.is_absolute() {
        return path.to_path_buf();
    }
    std::env::current_dir()
        .map(|cwd| cwd.join(path))
        .unwrap_or_else(|_| path.to_path_buf())
}

fn is_global_home_dir(dir: &Path) -> bool {
    let global_dir = expand_tilde(DEFAULT_KNOX_DIR);
    if let Some(parent) = global_dir.parent()
        && !parent.as_os_str().is_empty()
        && canonicalize_best_effort(parent) == dir
    {
        return true;
    }
    for key in ["HOME", "USERPROFILE"] {
        if let Some(home) = std::env::var_os(key)
            && !home.is_empty()
            && canonicalize_best_effort(Path::new(&home)) == dir
        {
            return true;
        }
    }
    false
}

impl std::fmt::Display for ProfileId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

/// Role governing what an actor can do in local or remote Knox workspaces.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Viewer,
    #[default]
    Member,
    Admin,
}

impl Role {
    pub fn as_str(&self) -> &'static str {
        match self {
            Role::Viewer => "viewer",
            Role::Member => "member",
            Role::Admin => "admin",
        }
    }

    pub fn parse_strict(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "viewer" | "read" => Some(Role::Viewer),
            "member" | "write" => Some(Role::Member),
            "admin" | "owner" => Some(Role::Admin),
            _ => None,
        }
    }

    pub fn parse_lossy(raw: &str) -> Self {
        Self::parse_strict(raw).unwrap_or(Role::Member)
    }
}

/// Origin of an [`ActorIdentity`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IdentitySource {
    #[default]
    LocalProfile,
    EnvOverride,
    StaticBootstrap,
    ApiToken,
    OidcJwt,
}

/// Unified canonical actor identity shared across local Knox and `knox-gateway`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActorIdentity {
    pub id: String,
    pub subject: String,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    pub org: String,
    #[serde(default)]
    pub role: Role,
    #[serde(default)]
    pub teams: Vec<String>,
    #[serde(default)]
    pub source: IdentitySource,
}

impl ActorIdentity {
    pub fn local_profile(person: &LocalPerson) -> Self {
        Self {
            id: person.id.clone(),
            subject: person.handle.clone(),
            display_name: person.display_name.clone(),
            email: person.email.clone(),
            org: "local".to_string(),
            role: person.role,
            teams: person.teams.clone(),
            source: IdentitySource::LocalProfile,
        }
    }

    pub fn to_author(&self) -> AuthorIdentity {
        AuthorIdentity::local(&self.subject, self.email.clone())
    }
}

/// A persisted local person profile stored in `~/.knox/people.json`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalPerson {
    pub id: String,
    pub handle: String,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(default)]
    pub role: Role,
    #[serde(default)]
    pub teams: Vec<String>,
    #[serde(default = "default_person_color")]
    pub color: String,
}

fn default_person_color() -> String {
    "#6366f1".to_string()
}

/// Persisted roster of local people for single-machine multi-person authorship.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeopleRegistry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_id: Option<String>,
    #[serde(default)]
    pub people: Vec<LocalPerson>,
}

impl PeopleRegistry {
    pub fn default_path() -> PathBuf {
        if let Ok(override_path) = std::env::var("KNOX_PEOPLE_PATH")
            && !override_path.trim().is_empty()
        {
            return expand_tilde(override_path.trim());
        }
        expand_tilde(DEFAULT_KNOX_DIR).join("people.json")
    }

    pub fn load_from(path: &Path) -> KnoxResult<Self> {
        if !path.is_file() {
            return Ok(Self::default());
        }
        let raw = std::fs::read_to_string(path)?;
        let registry: Self = serde_json::from_str(&raw)?;
        Ok(registry)
    }

    pub fn save_to(&self, path: &Path) -> KnoxResult<()> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let json = serde_json::to_string_pretty(self)?;
        let tmp_path = path.with_extension("json.tmp");
        std::fs::write(&tmp_path, json)?;
        std::fs::rename(&tmp_path, path)?;
        Ok(())
    }

    pub fn load_default() -> KnoxResult<Self> {
        Self::load_from(&Self::default_path())
    }

    pub fn save_default(&self) -> KnoxResult<()> {
        self.save_to(&Self::default_path())
    }

    pub fn active_person(&self) -> Option<&LocalPerson> {
        if let Some(id) = self.active_id.as_deref()
            && let Some(found) = self.people.iter().find(|p| p.id == id)
        {
            return Some(found);
        }
        self.people.first()
    }

    pub fn add_person(
        &mut self,
        handle: impl Into<String>,
        display_name: impl Into<String>,
        email: Option<String>,
        role: Role,
        teams: Vec<String>,
        color: Option<String>,
    ) -> LocalPerson {
        let raw_handle = handle.into();
        let slug = sanitize_handle(&raw_handle);
        let id = format!("local:{slug}");
        let email = email
            .map(|e| e.trim().to_string())
            .filter(|e| !e.is_empty());
        let display = display_name.into().trim().to_string();
        let display_name = if display.is_empty() {
            slug.clone()
        } else {
            display
        };
        let teams = teams
            .into_iter()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect();
        let person = LocalPerson {
            id: id.clone(),
            handle: slug,
            display_name,
            email,
            role,
            teams,
            color: color
                .map(|c| c.trim().to_string())
                .filter(|c| !c.is_empty())
                .unwrap_or_else(default_person_color),
        };
        if let Some(existing) = self.people.iter_mut().find(|p| p.id == id) {
            *existing = person.clone();
        } else {
            self.people.push(person.clone());
        }
        if self.active_id.is_none() {
            self.active_id = Some(id);
        }
        person
    }

    pub fn set_active(&mut self, id: &str) -> bool {
        if self.people.iter().any(|p| p.id == id) {
            self.active_id = Some(id.to_string());
            true
        } else {
            false
        }
    }

    pub fn remove_person(&mut self, id: &str) -> bool {
        let before = self.people.len();
        self.people.retain(|p| p.id != id);
        let removed = self.people.len() < before;
        if removed && self.active_id.as_deref() == Some(id) {
            self.active_id = self.people.first().map(|p| p.id.clone());
        }
        removed
    }

    pub fn import_from_env(&mut self) -> LocalPerson {
        let env_author = AuthorIdentity::from_env();
        let handle = env_author
            .email
            .as_deref()
            .and_then(|e| e.split('@').next())
            .unwrap_or(&env_author.principal)
            .to_string();
        let display_name = env_author.principal.clone();
        self.add_person(
            handle,
            display_name,
            env_author.email,
            Role::Admin,
            vec!["local".to_string()],
            None,
        )
    }
}

fn sanitize_handle(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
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
        "local".to_string()
    } else {
        trimmed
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

    /// Resolves author identity preferring explicit env overrides, then the active person in
    /// `~/.knox/people.json`, and finally falling back to [`Self::from_env`].
    pub fn from_active_or_env() -> Self {
        let has_env_override = std::env::var("KNOX_PRINCIPAL")
            .ok()
            .is_some_and(|v| !v.trim().is_empty())
            || std::env::var("KNOX_AUTHOR_EMAIL")
                .ok()
                .is_some_and(|v| !v.trim().is_empty());
        if has_env_override {
            return Self::from_env();
        }
        if let Ok(registry) = PeopleRegistry::load_default()
            && let Some(person) = registry.active_person()
        {
            return Self::local(&person.handle, person.email.clone());
        }
        Self::from_env()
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
        let org_overlay_dir = std::env::var("KNOX_ORG_OVERLAY_DIR")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(|s| expand_tilde(&s));
        Self::resolve_under(base, id, org_overlay_dir)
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
        let root = norm_root.trim_end_matches('/');
        !(norm_store == root || norm_store.starts_with(&format!("{root}/")))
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
    // True deterministic FNV-1a 32-bit hash (stable across Rust versions and platforms).
    const FNV_OFFSET_BASIS: u32 = 0x811c_9dc5;
    const FNV_PRIME: u32 = 0x0100_0193;
    let mut hash = FNV_OFFSET_BASIS;
    for byte in input.as_bytes() {
        hash ^= *byte as u32;
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    format!("{hash:08x}")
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

    #[test]
    fn test_from_db_path_handles_dot_directory_names() {
        let temp = tempfile::tempdir().expect("tempdir");
        let repo_dir = temp.path().join("my.repo");
        let knox_dir = repo_dir.join(".knox");
        std::fs::create_dir_all(&knox_dir).expect("create .knox");

        let from_repo = ProfileId::from_repo(&canonicalize_best_effort(&repo_dir), None);
        let from_db = ProfileId::from_db_path(&knox_dir.join("knox.db"));
        let from_dir = ProfileId::from_db_path(&repo_dir);
        assert_eq!(from_repo, from_db);
        assert_eq!(from_repo, from_dir);
    }

    #[test]
    fn test_from_db_path_canonicalizes_relative_segments() {
        let temp = tempfile::tempdir().expect("tempdir");
        let alpha = temp.path().join("alpha");
        let beta = temp.path().join("beta");
        std::fs::create_dir_all(alpha.join(".knox")).expect("create alpha/.knox");
        std::fs::create_dir_all(&beta).expect("create beta");

        let direct = ProfileId::from_repo(&canonicalize_best_effort(&alpha), None);
        let traversed =
            ProfileId::from_db_path(&beta.join("..").join("alpha").join(".knox").join("knox.db"));
        assert_eq!(direct, traversed);
    }

    #[test]
    fn test_from_db_path_global_home_falls_back_to_cwd() {
        let home = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))
            .expect("home env var");
        let cwd = std::env::current_dir().expect("cwd");
        let expected = ProfileId::from_repo(&canonicalize_best_effort(&cwd), None);
        let global_db = PathBuf::from(home).join(".knox").join("knox.db");
        assert_eq!(ProfileId::from_db_path(&global_db), expected);
    }

    #[test]
    fn test_people_registry_roundtrip_switch_and_remove() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("people.json");

        let mut registry = PeopleRegistry::default();
        let alice = registry.add_person(
            "Alice",
            "Alice Chen",
            Some("alice@acme.dev".to_string()),
            Role::Admin,
            vec!["platform".to_string()],
            Some("#10b981".to_string()),
        );
        let bob = registry.add_person(
            "Bob",
            "Bob Patel",
            Some("bob@acme.dev".to_string()),
            Role::Member,
            vec!["ui".to_string()],
            None,
        );
        assert_eq!(registry.active_id.as_deref(), Some(alice.id.as_str()));
        assert!(registry.set_active(&bob.id));
        registry.save_to(&path).expect("save registry");

        let loaded = PeopleRegistry::load_from(&path).expect("load registry");
        assert_eq!(loaded.people.len(), 2);
        assert_eq!(loaded.active_person().unwrap().handle, "bob");

        let actor = ActorIdentity::local_profile(loaded.active_person().unwrap());
        assert_eq!(actor.subject, "bob");
        assert_eq!(actor.org, "local");
        assert_eq!(actor.role, Role::Member);
        assert_eq!(actor.source, IdentitySource::LocalProfile);

        let mut mutable = loaded;
        assert!(mutable.remove_person(&bob.id));
        assert_eq!(mutable.active_person().unwrap().handle, "alice");
    }

    #[test]
    fn test_profile_paths_resolve_accepts_org_overlay_env() {
        let key = "KNOX_ORG_OVERLAY_DIR";
        let prev = std::env::var_os(key);
        // SAFETY: isolated unit test restoring env var immediately after check.
        unsafe {
            std::env::set_var(key, "  /opt/knox/org-overlay  ");
        }
        let paths = ProfilePaths::resolve(ProfileId::sanitize("overlay-env-test"));
        assert_eq!(
            paths.org_overlay_dir,
            Some(PathBuf::from("/opt/knox/org-overlay"))
        );
        unsafe {
            match prev {
                Some(v) => std::env::set_var(key, v),
                None => std::env::remove_var(key),
            }
        }
    }
}
