//! Persistent org members, hashed revocable API tokens, and append-only audit logging.

use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use knox::core::profile::Role;
use ring::digest;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

use crate::auth::{Principal, Scope, TokenVerifier};

/// A remote workspace member record persisted by the gateway.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Member {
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
    #[serde(default = "default_true")]
    pub active: bool,
    pub created_at: u64,
}

fn default_true() -> bool {
    true
}

/// Stored metadata for a hashed API token. Never contains the plaintext secret.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiTokenRecord {
    pub id: String,
    pub label: String,
    pub prefix: String,
    pub token_hash_hex: String,
    pub subject: String,
    pub org: String,
    pub role: Role,
    pub scopes: HashSet<Scope>,
    #[serde(default)]
    pub teams: Vec<String>,
    pub created_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revoked_at: Option<u64>,
}

/// Safe public view of a token record with `token_hash_hex` stripped.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiTokenSummary {
    pub id: String,
    pub label: String,
    pub prefix: String,
    pub subject: String,
    pub org: String,
    pub role: Role,
    pub scopes: HashSet<Scope>,
    pub teams: Vec<String>,
    pub created_at: u64,
    pub expires_at: Option<u64>,
    pub revoked_at: Option<u64>,
}

impl From<&ApiTokenRecord> for ApiTokenSummary {
    fn from(r: &ApiTokenRecord) -> Self {
        Self {
            id: r.id.clone(),
            label: r.label.clone(),
            prefix: r.prefix.clone(),
            subject: r.subject.clone(),
            org: r.org.clone(),
            role: r.role,
            scopes: r.scopes.clone(),
            teams: r.teams.clone(),
            created_at: r.created_at,
            expires_at: r.expires_at,
            revoked_at: r.revoked_at,
        }
    }
}

/// Returned exactly once when an API token is created.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreatedToken {
    pub token: String,
    pub metadata: ApiTokenSummary,
}

/// Append-only audit event recording security and administrative mutations.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuditEntry {
    pub timestamp: u64,
    pub actor: String,
    pub org: String,
    pub action: String,
    pub target: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct PersistedState {
    members: Vec<Member>,
    tokens: Vec<ApiTokenRecord>,
    audit: Vec<AuditEntry>,
}

/// Input parameters for [`AdminStore::upsert_member`].
#[derive(Clone, Debug)]
pub struct UpsertMemberParams<'a> {
    pub actor: &'a str,
    pub subject: &'a str,
    pub display_name: &'a str,
    pub email: Option<String>,
    pub org: &'a str,
    pub role: Role,
    pub teams: Vec<String>,
}

/// Input parameters for [`AdminStore::create_token`].
#[derive(Clone, Debug)]
pub struct CreateTokenParams<'a> {
    pub actor: &'a str,
    pub label: &'a str,
    pub subject: &'a str,
    pub org: &'a str,
    pub role: Role,
    pub teams: Vec<String>,
    pub ttl_seconds: Option<u64>,
}

/// Thread-safe persistent store for members, hashed revocable API tokens, and audit logs.
pub struct AdminStore {
    state_path: Option<PathBuf>,
    audit_log_path: Option<PathBuf>,
    state: Mutex<PersistedState>,
}

impl AdminStore {
    /// Creates an in-memory admin store (useful for tests).
    pub fn in_memory() -> Self {
        Self {
            state_path: None,
            audit_log_path: None,
            state: Mutex::new(PersistedState::default()),
        }
    }

    /// Opens or initializes a file-backed admin store under `base_dir`.
    pub fn open_dir(base_dir: impl Into<PathBuf>) -> std::io::Result<Self> {
        let dir = base_dir.into();
        fs::create_dir_all(&dir)?;
        let state_path = dir.join("admin_state.json");
        let audit_log_path = dir.join("audit.jsonl");
        let state = if state_path.is_file() {
            let raw = fs::read_to_string(&state_path)?;
            serde_json::from_str::<PersistedState>(&raw).map_err(|e| {
                std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!("Corrupt admin state at {}: {e}", state_path.display()),
                )
            })?
        } else {
            PersistedState::default()
        };
        Ok(Self {
            state_path: Some(state_path),
            audit_log_path: Some(audit_log_path),
            state: Mutex::new(state),
        })
    }

    fn save_locked(&self, state: &PersistedState) -> std::io::Result<()> {
        if let Some(path) = &self.state_path {
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            let json = serde_json::to_string_pretty(state)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let tmp_path = path.with_extension(format!("json.{nonce}.tmp"));
            let mut file = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&tmp_path)?;
            file.write_all(json.as_bytes())?;
            file.sync_all()?;
            drop(file);
            fs::rename(&tmp_path, path)?;
        }
        Ok(())
    }

    fn append_audit_file(path: &Path, entry: &AuditEntry) -> std::io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut f = OpenOptions::new().create(true).append(true).open(path)?;
        let line = serde_json::to_string(entry)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        writeln!(f, "{line}")?;
        f.sync_all()
    }

    fn commit_locked(
        &self,
        state: &mut PersistedState,
        mut staged: PersistedState,
        entry: AuditEntry,
    ) -> std::io::Result<()> {
        if let Some(path) = &self.audit_log_path {
            self.save_locked(&staged)?;
            Self::append_audit_file(path, &entry)?;
        } else {
            staged.audit.push(entry);
            self.save_locked(&staged)?;
        }
        *state = staged;
        Ok(())
    }

    /// Adds or updates a member within `org` and logs an audit entry.
    pub fn upsert_member(&self, params: UpsertMemberParams<'_>) -> std::io::Result<Member> {
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let subject = params.subject.trim().to_string();
        let org = params.org.trim().to_string();
        let display_name = params.display_name.trim().to_string();
        let id = format!("{org}:{subject}");
        let now = unix_now();
        let member = Member {
            id: id.clone(),
            subject: subject.clone(),
            display_name: if display_name.is_empty() {
                subject.clone()
            } else {
                display_name
            },
            email: params
                .email
                .map(|e| e.trim().to_string())
                .filter(|e| !e.is_empty()),
            org: org.clone(),
            role: params.role,
            teams: params
                .teams
                .into_iter()
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
                .collect(),
            active: true,
            created_at: now,
        };
        let mut staged = state.clone();
        if let Some(existing) = staged.members.iter_mut().find(|m| m.id == id) {
            *existing = member.clone();
        } else {
            staged.members.push(member.clone());
        }
        self.commit_locked(
            &mut state,
            staged,
            AuditEntry {
                timestamp: now,
                actor: params.actor.to_string(),
                org,
                action: "member.upsert".to_string(),
                target: id,
                detail: Some(format!("role={}", params.role.as_str())),
            },
        )?;
        Ok(member)
    }

    /// Returns `false` only when a member record exists and has been explicitly deactivated.
    pub fn is_member_active(&self, org: &str, subject: &str) -> bool {
        let state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let id = format!("{org}:{subject}");
        !state.members.iter().any(|m| m.id == id && !m.active)
    }

    /// Activates or deactivates a member. Deactivated members fail verification uniformly.
    pub fn set_member_active(
        &self,
        actor: &str,
        org: &str,
        subject: &str,
        active: bool,
    ) -> std::io::Result<bool> {
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let id = format!("{org}:{subject}");
        if !state.members.iter().any(|m| m.id == id) {
            return Ok(false);
        }
        let mut staged = state.clone();
        if let Some(member) = staged.members.iter_mut().find(|m| m.id == id) {
            member.active = active;
        }
        let now = unix_now();
        self.commit_locked(
            &mut state,
            staged,
            AuditEntry {
                timestamp: now,
                actor: actor.to_string(),
                org: org.to_string(),
                action: if active {
                    "member.activate".to_string()
                } else {
                    "member.deactivate".to_string()
                },
                target: id,
                detail: None,
            },
        )?;
        Ok(true)
    }

    /// Lists all members belonging to `org`.
    pub fn list_members(&self, org: &str) -> Vec<Member> {
        let state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        state
            .members
            .iter()
            .filter(|m| m.org == org)
            .cloned()
            .collect()
    }

    /// Issues a new opaque API token, stores only its SHA-256 hash, and returns the plaintext once.
    pub fn create_token(&self, params: CreateTokenParams<'_>) -> std::io::Result<CreatedToken> {
        let CreateTokenParams {
            actor,
            label,
            subject,
            org,
            role,
            teams,
            ttl_seconds,
        } = params;
        let mut raw_bytes = [0u8; 24];
        SystemRandom::new()
            .fill(&mut raw_bytes)
            .map_err(|_| std::io::Error::other("RNG failure"))?;
        let plaintext = format!("knox_live_{}", URL_SAFE_NO_PAD.encode(raw_bytes));
        let prefix = plaintext.chars().take(16).collect::<String>();
        let token_hash_hex = sha256_hex(plaintext.as_bytes());
        let id = format!("tok_{}", &sha256_hex(&raw_bytes)[..12]);
        let now = unix_now();
        let expires_at = ttl_seconds.map(|ttl| now.saturating_add(ttl));
        let scopes = scopes_for_role(role);
        let org = org.trim().to_string();
        let subject = subject.trim().to_string();
        let label = label.trim().to_string();

        let record = ApiTokenRecord {
            id: id.clone(),
            label: if label.is_empty() {
                format!("{subject}-token")
            } else {
                label
            },
            prefix,
            token_hash_hex,
            subject: subject.clone(),
            org: org.clone(),
            role,
            scopes,
            teams: teams
                .into_iter()
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
                .collect(),
            created_at: now,
            expires_at,
            revoked_at: None,
        };
        let summary = ApiTokenSummary::from(&record);

        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let mut staged = state.clone();
        staged.tokens.push(record);
        self.commit_locked(
            &mut state,
            staged,
            AuditEntry {
                timestamp: now,
                actor: actor.to_string(),
                org,
                action: "token.create".to_string(),
                target: id,
                detail: Some(format!("subject={subject}, role={}", role.as_str())),
            },
        )?;

        Ok(CreatedToken {
            token: plaintext,
            metadata: summary,
        })
    }

    /// Lists token metadata for `org` (never includes hashes or secrets).
    pub fn list_tokens(&self, org: &str) -> Vec<ApiTokenSummary> {
        let state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        state
            .tokens
            .iter()
            .filter(|t| t.org == org)
            .map(ApiTokenSummary::from)
            .collect()
    }

    /// Immediately revokes a token by ID within `org`.
    pub fn revoke_token(&self, actor: &str, org: &str, token_id: &str) -> std::io::Result<bool> {
        let mut state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let now = unix_now();
        let mut staged = state.clone();
        let mut revoked = false;
        for tok in &mut staged.tokens {
            if tok.org == org && tok.id == token_id && tok.revoked_at.is_none() {
                tok.revoked_at = Some(now);
                revoked = true;
                break;
            }
        }
        if revoked {
            self.commit_locked(
                &mut state,
                staged,
                AuditEntry {
                    timestamp: now,
                    actor: actor.to_string(),
                    org: org.to_string(),
                    action: "token.revoke".to_string(),
                    target: token_id.to_string(),
                    detail: None,
                },
            )?;
        }
        Ok(revoked)
    }

    /// Lists audit events for `org`.
    pub fn list_audit(&self, org: &str) -> Vec<AuditEntry> {
        if let Some(path) = &self.audit_log_path {
            let Ok(content) = fs::read_to_string(path) else {
                return Vec::new();
            };
            return content
                .lines()
                .filter_map(|line| serde_json::from_str::<AuditEntry>(line.trim()).ok())
                .filter(|a| a.org == org)
                .collect();
        }
        let state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        state
            .audit
            .iter()
            .filter(|a| a.org == org)
            .cloned()
            .collect()
    }
}

impl TokenVerifier for AdminStore {
    fn verify(&self, auth_header: Option<&str>) -> Option<Principal> {
        let header = auth_header?.trim();
        let token = header.strip_prefix("Bearer ")?.trim();
        if token.is_empty() {
            return None;
        }
        let hash = sha256_hex(token.as_bytes());
        let now = unix_now();
        let state = self.state.lock().unwrap_or_else(|p| p.into_inner());
        let rec = state
            .tokens
            .iter()
            .find(|t| ct_eq_bytes(t.token_hash_hex.as_bytes(), hash.as_bytes()))?;
        if rec.revoked_at.is_some() {
            return None;
        }
        if let Some(exp) = rec.expires_at
            && exp <= now
        {
            return None;
        }
        let member_id = format!("{}:{}", rec.org, rec.subject);
        if state.members.iter().any(|m| m.id == member_id && !m.active) {
            return None;
        }
        Some(Principal {
            subject: rec.subject.clone(),
            org: rec.org.clone(),
            scopes: rec.scopes.clone(),
            teams: rec.teams.clone(),
        })
    }
}

/// Maps a [`Role`] to its default gateway [`Scope`] set.
pub fn scopes_for_role(role: Role) -> HashSet<Scope> {
    let mut scopes = HashSet::new();
    scopes.insert(Scope::Read);
    match role {
        Role::Viewer => {}
        Role::Member => {
            scopes.insert(Scope::Write);
        }
        Role::Admin => {
            scopes.insert(Scope::Write);
            scopes.insert(Scope::Admin);
        }
    }
    scopes
}

/// Returns the lowercase hex SHA-256 digest of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = digest::digest(&digest::SHA256, bytes);
    let mut out = String::with_capacity(digest.as_ref().len() * 2);
    for b in digest.as_ref() {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn ct_eq_bytes(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}
