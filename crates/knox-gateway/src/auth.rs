use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::hmac;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// Authorization scope granted to an authenticated gateway principal.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Scope {
    /// Read access to MCP query/context tools and sync pull endpoints.
    Read,
    /// Write access to mutating MCP tools and sync push endpoints.
    Write,
    /// Administrative access to manage members, tokens, and audit logs.
    Admin,
}

/// Authenticated caller identity extracted from a verified token.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Principal {
    /// Caller subject identifier.
    pub subject: String,
    /// Tenant or organization identifier used for sync isolation.
    pub org: String,
    /// Granted authorization scopes.
    pub scopes: HashSet<Scope>,
    /// Team or group memberships extracted from JWT `teams` or `groups` claims.
    #[serde(default)]
    pub teams: Vec<String>,
}

/// Verifies an HTTP `Authorization` header and yields the authenticated [`Principal`].
pub trait TokenVerifier: Send + Sync {
    /// Validates `auth_header` and returns `Some(Principal)` only when authentication succeeds.
    fn verify(&self, auth_header: Option<&str>) -> Option<Principal>;
}

/// Static bearer-token verifier backed by an in-memory token map.
#[derive(Clone, Debug, Default)]
pub struct AuthVerifier {
    tokens: HashMap<String, Principal>,
}

impl AuthVerifier {
    /// Creates an empty static bearer-token verifier.
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a bearer `token` mapped to `principal`.
    pub fn register_token(&mut self, token: impl Into<String>, principal: Principal) {
        self.tokens.insert(token.into(), principal);
    }

    /// Returns the number of registered static tokens.
    pub fn len(&self) -> usize {
        self.tokens.len()
    }

    /// Returns `true` if no static tokens have been registered.
    pub fn is_empty(&self) -> bool {
        self.tokens.is_empty()
    }

    /// Verifies a `Bearer <token>` header against registered static tokens.
    pub fn verify_bearer(&self, auth_header: Option<&str>) -> Option<&Principal> {
        let header = auth_header?.trim();
        let token = header.strip_prefix("Bearer ")?.trim();
        self.tokens.get(token)
    }
}

impl TokenVerifier for AuthVerifier {
    fn verify(&self, auth_header: Option<&str>) -> Option<Principal> {
        self.verify_bearer(auth_header).cloned()
    }
}

/// Chains multiple [`TokenVerifier`] implementations and accepts the first match.
#[derive(Default)]
pub struct CompositeVerifier {
    verifiers: Vec<Arc<dyn TokenVerifier>>,
}

impl CompositeVerifier {
    /// Creates an empty composite verifier.
    pub fn new() -> Self {
        Self::default()
    }

    /// Appends a verifier to the chain in evaluation order.
    pub fn with_verifier(mut self, verifier: Arc<dyn TokenVerifier>) -> Self {
        self.verifiers.push(verifier);
        self
    }

    /// Returns `true` if no child verifiers are configured.
    pub fn is_empty(&self) -> bool {
        self.verifiers.is_empty()
    }
}

impl TokenVerifier for CompositeVerifier {
    fn verify(&self, auth_header: Option<&str>) -> Option<Principal> {
        for verifier in &self.verifiers {
            if let Some(principal) = verifier.verify(auth_header) {
                return Some(principal);
            }
        }
        None
    }
}

/// JWT verifier enforcing HMAC-SHA256 (`HS256`) signature verification and core claims.
#[derive(Clone, Debug)]
pub struct JwtClaimsVerifier {
    key: hmac::Key,
    /// Expected `iss` (issuer) claim.
    pub issuer: String,
    /// Expected `aud` (audience) claim.
    pub audience: String,
    /// Fallback `org` value when the token omits an `org` claim.
    pub default_org: String,
    /// Optional team/group allow-list; when non-empty, tokens must match at least one entry.
    pub allowed_teams: Vec<String>,
}

impl JwtClaimsVerifier {
    /// Constructs an HS256 JWT verifier using the given shared `secret`.
    ///
    /// Returns an error if `secret` is empty.
    pub fn new_hs256(
        secret: Vec<u8>,
        issuer: impl Into<String>,
        audience: impl Into<String>,
        default_org: impl Into<String>,
    ) -> Result<Self, &'static str> {
        if secret.is_empty() {
            return Err("JWT secret must not be empty");
        }
        Ok(Self {
            key: hmac::Key::new(hmac::HMAC_SHA256, &secret),
            issuer: issuer.into(),
            audience: audience.into(),
            default_org: default_org.into(),
            allowed_teams: Vec::new(),
        })
    }

    /// Restricts accepted JWTs to callers belonging to at least one team or group in `teams`.
    ///
    /// Empty or whitespace-only entries are ignored. Leaving the allow-list empty accepts any team.
    pub fn with_allowed_teams(
        mut self,
        teams: impl IntoIterator<Item = impl Into<String>>,
    ) -> Self {
        self.allowed_teams = teams
            .into_iter()
            .map(Into::into)
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect();
        self
    }

    fn verify_and_decode_claims(&self, token: &str) -> Option<Value> {
        let mut parts = token.split('.');
        let header_b64 = parts.next()?;
        let payload_b64 = parts.next()?;
        let sig_b64 = parts.next()?;
        if parts.next().is_some()
            || header_b64.is_empty()
            || payload_b64.is_empty()
            || sig_b64.is_empty()
        {
            return None;
        }

        let header_bytes = base64url_decode(header_b64)?;
        let header: Value = serde_json::from_slice(&header_bytes).ok()?;
        let alg = header.get("alg").and_then(Value::as_str)?;
        if alg != "HS256" {
            return None;
        }

        let sig_bytes = base64url_decode(sig_b64)?;
        let signing_input = format!("{header_b64}.{payload_b64}");
        hmac::verify(&self.key, signing_input.as_bytes(), &sig_bytes).ok()?;

        let payload_bytes = base64url_decode(payload_b64)?;
        serde_json::from_slice(&payload_bytes).ok()
    }
}

impl TokenVerifier for JwtClaimsVerifier {
    fn verify(&self, auth_header: Option<&str>) -> Option<Principal> {
        let header = auth_header?.trim();
        let token = header.strip_prefix("Bearer ")?.trim();
        let claims = self.verify_and_decode_claims(token)?;

        let iss = claims.get("iss").and_then(Value::as_str)?;
        if iss != self.issuer {
            return None;
        }

        let aud_ok = match claims.get("aud") {
            Some(Value::String(a)) => a == &self.audience,
            Some(Value::Array(arr)) => arr.iter().any(|v| v.as_str() == Some(&self.audience)),
            _ => false,
        };
        if !aud_ok {
            return None;
        }

        let exp = claims.get("exp").and_then(Value::as_u64)?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs();
        if exp <= now {
            return None;
        }

        let subject = claims
            .get("sub")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())?
            .to_string();
        let org = claims
            .get("org")
            .and_then(Value::as_str)
            .unwrap_or(&self.default_org)
            .to_string();
        let scope_str = claims
            .get("scope")
            .and_then(Value::as_str)
            .unwrap_or("read");
        let mut scopes = HashSet::new();
        for tok in scope_str.split_whitespace() {
            match tok {
                "read" | "knox:read" => {
                    scopes.insert(Scope::Read);
                }
                "write" | "knox:write" => {
                    scopes.insert(Scope::Write);
                }
                _ => {}
            }
        }
        let teams = parse_teams_claim(&claims);
        if !self.allowed_teams.is_empty() && !teams.iter().any(|t| self.allowed_teams.contains(t)) {
            return None;
        }
        Some(Principal {
            subject,
            org,
            scopes,
            teams,
        })
    }
}

fn parse_teams_claim(claims: &Value) -> Vec<String> {
    claims
        .get("teams")
        .and_then(Value::as_array)
        .or_else(|| claims.get("groups").and_then(Value::as_array))
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default()
}

/// Signs a JSON claims object as a compact HS256 JWT.
///
/// Returns `None` if `secret` is empty or serialization fails.
pub fn sign_hs256(secret: &[u8], claims: &Value) -> Option<String> {
    if secret.is_empty() {
        return None;
    }
    let header = json!({ "alg": "HS256", "typ": "JWT" });
    let header_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&header).ok()?);
    let payload_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(claims).ok()?);
    let signing_input = format!("{header_b64}.{payload_b64}");
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret);
    let tag = hmac::sign(&key, signing_input.as_bytes());
    let sig_b64 = URL_SAFE_NO_PAD.encode(tag.as_ref());
    Some(format!("{signing_input}.{sig_b64}"))
}

/// Strictly decodes an unpadded base64url (RFC 4648 §5) string.
pub fn base64url_decode(input: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(input).ok()
}

/// Configuration scaffold for Phase 4 OIDC / JWKS asymmetric JWT verification (GitHub, Okta, Keycloak).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OidcConfig {
    pub issuer: String,
    pub audience: String,
    pub jwks_url: String,
    pub default_org: String,
    #[serde(default)]
    pub allowed_teams: Vec<String>,
}

impl OidcConfig {
    pub fn from_env() -> Option<Self> {
        let issuer = std::env::var("KNOX_OIDC_ISSUER")
            .ok()
            .filter(|s| !s.trim().is_empty())?;
        let jwks_url = std::env::var("KNOX_OIDC_JWKS_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                format!("{}/.well-known/jwks.json", issuer.trim_end_matches('/'))
            });
        let audience = std::env::var("KNOX_OIDC_AUDIENCE")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "knox-gateway".to_string());
        let default_org = std::env::var("KNOX_OIDC_DEFAULT_ORG")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "default".to_string());
        let allowed_teams = std::env::var("KNOX_ALLOWED_TEAMS")
            .ok()
            .map(|raw| {
                raw.split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .collect()
            })
            .unwrap_or_default();
        Some(Self {
            issuer,
            audience,
            jwks_url,
            default_org,
            allowed_teams,
        })
    }
}
