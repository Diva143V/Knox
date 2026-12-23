use std::collections::{HashMap, HashSet};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::{hmac, signature};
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
        verify_claims(
            &claims,
            &self.issuer,
            &self.audience,
            &self.default_org,
            &self.allowed_teams,
        )
    }
}

fn verify_claims(
    claims: &Value,
    expected_issuer: &str,
    expected_audience: &str,
    default_org: &str,
    allowed_teams: &[String],
) -> Option<Principal> {
    let iss = claims.get("iss").and_then(Value::as_str)?;
    if iss != expected_issuer {
        return None;
    }

    let aud_ok = match claims.get("aud") {
        Some(Value::String(a)) => a == expected_audience,
        Some(Value::Array(arr)) => arr.iter().any(|v| v.as_str() == Some(expected_audience)),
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
    if let Some(nbf) = claims.get("nbf").and_then(Value::as_u64)
        && nbf > now
    {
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
        .unwrap_or(default_org)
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
            "admin" | "knox:admin" => {
                scopes.insert(Scope::Write);
                scopes.insert(Scope::Admin);
            }
            _ => {}
        }
    }
    let teams = parse_teams_claim(claims);
    if !allowed_teams.is_empty() && !teams.iter().any(|t| allowed_teams.contains(t)) {
        return None;
    }
    Some(Principal {
        subject,
        org,
        scopes,
        teams,
    })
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
            .unwrap_or_else(|| format!("{}/.well-known/jwks.json", issuer.trim_end_matches('/')));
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

#[derive(Clone, Debug)]
struct RsaJwk {
    kid: Option<String>,
    n: Vec<u8>,
    e: Vec<u8>,
}

/// Asymmetric RS256 JWT verifier backed by an RFC 7517 JWKS JSON document.
#[derive(Clone, Debug)]
pub struct JwksVerifier {
    keys: Vec<RsaJwk>,
    pub issuer: String,
    pub audience: String,
    pub default_org: String,
    pub allowed_teams: Vec<String>,
}

impl JwksVerifier {
    /// Parses an RFC 7517 JWKS JSON document and constructs an RS256 verifier.
    ///
    /// Keeps RSA keys whose `use` claim is absent or `"sig"`. Returns an error if the JSON
    /// is invalid or contains no usable RSA signing keys.
    pub fn from_jwks_json(jwks_json: &str, config: &OidcConfig) -> Result<Self, String> {
        let doc: Value = serde_json::from_str(jwks_json)
            .map_err(|e| format!("Invalid JWKS JSON document: {e}"))?;
        let arr = doc
            .get("keys")
            .and_then(Value::as_array)
            .ok_or_else(|| "JWKS document missing 'keys' array".to_string())?;
        let mut keys = Vec::new();
        for entry in arr {
            if entry.get("kty").and_then(Value::as_str) != Some("RSA") {
                continue;
            }
            if let Some(key_use) = entry.get("use").and_then(Value::as_str)
                && key_use != "sig"
            {
                continue;
            }
            let (Some(n_b64), Some(e_b64)) = (
                entry.get("n").and_then(Value::as_str),
                entry.get("e").and_then(Value::as_str),
            ) else {
                continue;
            };
            let (Some(n), Some(e)) = (base64url_decode(n_b64), base64url_decode(e_b64)) else {
                continue;
            };
            if n.is_empty() || e.is_empty() {
                continue;
            }
            let kid = entry
                .get("kid")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            keys.push(RsaJwk { kid, n, e });
        }
        if keys.is_empty() {
            return Err("JWKS document contains no usable RSA signing keys".to_string());
        }
        Ok(Self {
            keys,
            issuer: config.issuer.clone(),
            audience: config.audience.clone(),
            default_org: config.default_org.clone(),
            allowed_teams: config.allowed_teams.clone(),
        })
    }

    /// Returns the number of loaded RSA signing keys.
    pub fn key_count(&self) -> usize {
        self.keys.len()
    }

    fn select_key(&self, kid: Option<&str>) -> Option<&RsaJwk> {
        match kid {
            Some(target) => self.keys.iter().find(|k| k.kid.as_deref() == Some(target)),
            None if self.keys.len() == 1 => self.keys.first(),
            None => None,
        }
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
        if header.get("alg").and_then(Value::as_str)? != "RS256" {
            return None;
        }
        let kid = header.get("kid").and_then(Value::as_str);
        let jwk = self.select_key(kid)?;
        let sig_bytes = base64url_decode(sig_b64)?;
        let signing_input = format!("{header_b64}.{payload_b64}");

        let public_key = signature::RsaPublicKeyComponents {
            n: &jwk.n,
            e: &jwk.e,
        };
        public_key
            .verify(
                &signature::RSA_PKCS1_2048_8192_SHA256,
                signing_input.as_bytes(),
                &sig_bytes,
            )
            .ok()?;

        let payload_bytes = base64url_decode(payload_b64)?;
        serde_json::from_slice(&payload_bytes).ok()
    }
}

impl TokenVerifier for JwksVerifier {
    fn verify(&self, auth_header: Option<&str>) -> Option<Principal> {
        let header = auth_header?.trim();
        let token = header.strip_prefix("Bearer ")?.trim();
        let claims = self.verify_and_decode_claims(token)?;
        verify_claims(
            &claims,
            &self.issuer,
            &self.audience,
            &self.default_org,
            &self.allowed_teams,
        )
    }
}

/// Default JWKS cache TTL before a background/on-demand refresh is attempted (5 minutes).
pub const DEFAULT_JWKS_TTL: Duration = Duration::from_secs(300);
/// Default cooldown between consecutive JWKS refreshes to avoid hammering the IdP (15 seconds).
pub const DEFAULT_JWKS_MIN_REFRESH_INTERVAL: Duration = Duration::from_secs(15);

/// Injectable JWKS fetch function returning the raw RFC 7517 JSON document.
pub type JwksFetcher = Arc<dyn Fn(&str) -> Result<String, String> + Send + Sync>;

struct JwksCacheState {
    verifier: Option<JwksVerifier>,
    last_fetched: Option<Instant>,
    last_attempt: Option<Instant>,
}

/// Thread-safe RS256 JWKS verifier with TTL expiry, key-rotation refresh on unknown `kid`,
/// refresh cooldown throttling, and stale-cache fallback on transient fetch errors.
pub struct JwksCache {
    config: OidcConfig,
    ttl: Duration,
    min_refresh_interval: Duration,
    fetcher: JwksFetcher,
    state: RwLock<JwksCacheState>,
}

impl JwksCache {
    /// Creates a new cache using a custom [`JwksFetcher`].
    pub fn new(config: OidcConfig, fetcher: JwksFetcher) -> Self {
        Self {
            config,
            ttl: DEFAULT_JWKS_TTL,
            min_refresh_interval: DEFAULT_JWKS_MIN_REFRESH_INTERVAL,
            fetcher,
            state: RwLock::new(JwksCacheState {
                verifier: None,
                last_fetched: None,
                last_attempt: None,
            }),
        }
    }

    /// Creates a cache backed by `ureq` HTTPS GET and performs an initial fetch.
    pub fn with_http_fetcher(config: OidcConfig, ttl: Duration) -> Result<Self, String> {
        let cache = Self::new(config, Arc::new(fetch_jwks_http)).with_ttl(ttl);
        cache.refresh_now()?;
        Ok(cache)
    }

    /// Sets the maximum lifetime of a fetched JWKS document before refreshing.
    pub fn with_ttl(mut self, ttl: Duration) -> Self {
        self.ttl = ttl;
        self
    }

    /// Sets the minimum cooldown between consecutive refresh attempts.
    pub fn with_min_refresh_interval(mut self, interval: Duration) -> Self {
        self.min_refresh_interval = interval;
        self
    }

    /// Returns the configured JWKS URL.
    pub fn jwks_url(&self) -> &str {
        &self.config.jwks_url
    }

    /// Returns the number of currently cached RSA signing keys.
    pub fn key_count(&self) -> usize {
        self.state
            .read()
            .unwrap_or_else(|p| p.into_inner())
            .verifier
            .as_ref()
            .map(JwksVerifier::key_count)
            .unwrap_or(0)
    }

    /// Forces an immediate refresh from the configured fetcher.
    ///
    /// Preserves the previously cached verifier if the fetch or parse fails.
    pub fn refresh_now(&self) -> Result<usize, String> {
        let raw = (self.fetcher)(&self.config.jwks_url);
        let now = Instant::now();
        let mut guard = self.state.write().unwrap_or_else(|p| p.into_inner());
        guard.last_attempt = Some(now);
        match raw.and_then(|json| JwksVerifier::from_jwks_json(&json, &self.config)) {
            Ok(verifier) => {
                let count = verifier.key_count();
                guard.verifier = Some(verifier);
                guard.last_fetched = Some(now);
                Ok(count)
            }
            Err(err) => Err(err),
        }
    }

    fn can_refresh(&self, state: &JwksCacheState) -> bool {
        match state.last_attempt {
            None => true,
            Some(prev) => prev.elapsed() >= self.min_refresh_interval,
        }
    }

    fn needs_ttl_refresh(&self, state: &JwksCacheState) -> bool {
        match state.last_fetched {
            None => true,
            Some(prev) => prev.elapsed() >= self.ttl,
        }
    }

    fn extract_kid(auth_header: Option<&str>) -> Option<String> {
        let token = auth_header?.trim().strip_prefix("Bearer ")?.trim();
        let header_b64 = token.split('.').next()?;
        let header_bytes = base64url_decode(header_b64)?;
        let header: Value = serde_json::from_slice(&header_bytes).ok()?;
        header
            .get("kid")
            .and_then(Value::as_str)
            .map(ToString::to_string)
    }
}

/// Fetches a JWKS JSON document over HTTP/HTTPS using `ureq` with a 10-second timeout.
pub fn fetch_jwks_http(url: &str) -> Result<String, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(10))
        .build();
    let resp = agent
        .get(url)
        .call()
        .map_err(|e| format!("Failed fetching JWKS from {url}: {e}"))?;
    resp.into_string()
        .map_err(|e| format!("Failed reading JWKS response from {url}: {e}"))
}

/// Resolves `jwks_uri` from an OIDC issuer's `/.well-known/openid-configuration` document.
pub fn discover_jwks_url(issuer: &str) -> Result<String, String> {
    let url = format!(
        "{}/.well-known/openid-configuration",
        issuer.trim_end_matches('/')
    );
    let agent = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(10))
        .build();
    let resp = agent
        .get(&url)
        .call()
        .map_err(|e| format!("Failed fetching OIDC discovery from {url}: {e}"))?;
    let body = resp
        .into_string()
        .map_err(|e| format!("Failed reading OIDC discovery response from {url}: {e}"))?;
    parse_jwks_uri_from_discovery(&body)
}

/// Parses the `jwks_uri` field from an OIDC discovery JSON document.
pub fn parse_jwks_uri_from_discovery(discovery_json: &str) -> Result<String, String> {
    let doc: Value = serde_json::from_str(discovery_json)
        .map_err(|e| format!("Invalid OIDC discovery JSON: {e}"))?;
    doc.get("jwks_uri")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .ok_or_else(|| "OIDC discovery document missing 'jwks_uri'".to_string())
}

impl TokenVerifier for JwksCache {
    fn verify(&self, auth_header: Option<&str>) -> Option<Principal> {
        let should_refresh_ttl = {
            let guard = self.state.read().unwrap_or_else(|p| p.into_inner());
            self.needs_ttl_refresh(&guard) && self.can_refresh(&guard)
        };
        if should_refresh_ttl {
            let _ = self.refresh_now();
        }

        let (result, should_refresh_kid) = {
            let guard = self.state.read().unwrap_or_else(|p| p.into_inner());
            let verifier = guard.verifier.as_ref()?;
            let verified = verifier.verify(auth_header);
            if verified.is_some() {
                return verified;
            }
            let unknown_kid = Self::extract_kid(auth_header)
                .is_some_and(|kid| verifier.select_key(Some(&kid)).is_none());
            (None, unknown_kid && self.can_refresh(&guard))
        };

        if should_refresh_kid && self.refresh_now().is_ok() {
            let guard = self.state.read().unwrap_or_else(|p| p.into_inner());
            if let Some(ref verifier) = guard.verifier {
                return verifier.verify(auth_header);
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_oidc_config() -> OidcConfig {
        OidcConfig {
            issuer: "https://idp.example.com".to_string(),
            audience: "knox-gateway".to_string(),
            jwks_url: "https://idp.example.com/.well-known/jwks.json".to_string(),
            default_org: "acme".to_string(),
            allowed_teams: vec!["platform".to_string()],
        }
    }

    #[test]
    fn test_jwks_verifier_parses_rsa_and_filters_non_sig_keys() {
        let jwks = json!({
            "keys": [
                { "kty": "EC", "kid": "ec-1", "x": "AA", "y": "BB" },
                { "kty": "RSA", "use": "enc", "kid": "enc-1", "n": "AQAB", "e": "AQAB" },
                { "kty": "RSA", "use": "sig", "kid": "sig-1", "n": "AQAB", "e": "AQAB" }
            ]
        })
        .to_string();
        let verifier = JwksVerifier::from_jwks_json(&jwks, &test_oidc_config()).unwrap();
        assert_eq!(verifier.key_count(), 1);
    }

    #[test]
    fn test_jwks_verifier_rejects_empty_or_invalid_jwks() {
        assert!(JwksVerifier::from_jwks_json("not-json", &test_oidc_config()).is_err());
        assert!(JwksVerifier::from_jwks_json(r#"{"keys":[]}"#, &test_oidc_config()).is_err());
    }

    #[test]
    fn test_jwks_verifier_rejects_alg_downgrade_and_bad_kid() {
        let jwks = json!({
            "keys": [
                { "kty": "RSA", "use": "sig", "kid": "k1", "n": "AQAB", "e": "AQAB" }
            ]
        })
        .to_string();
        let verifier = JwksVerifier::from_jwks_json(&jwks, &test_oidc_config()).unwrap();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let hs_token = sign_hs256(
            b"secret",
            &json!({
                "iss": "https://idp.example.com",
                "aud": "knox-gateway",
                "sub": "alice",
                "exp": now + 60,
                "teams": ["platform"]
            }),
        )
        .unwrap();
        assert!(
            verifier
                .verify(Some(&format!("Bearer {hs_token}")))
                .is_none()
        );

        let hdr = URL_SAFE_NO_PAD.encode(r#"{"alg":"RS256","kid":"wrong"}"#);
        let pay = URL_SAFE_NO_PAD.encode(
            json!({
                "iss": "https://idp.example.com",
                "aud": "knox-gateway",
                "sub": "alice",
                "exp": now + 60,
                "teams": ["platform"]
            })
            .to_string(),
        );
        let fake = format!("Bearer {hdr}.{pay}.AAAA");
        assert!(verifier.verify(Some(&fake)).is_none());
    }

    #[test]
    fn test_verify_claims_enforces_issuer_audience_exp_and_teams() {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let allowed = vec!["platform".to_string()];
        let valid = json!({
            "iss": "https://idp.example.com",
            "aud": ["other", "knox-gateway"],
            "sub": "alice",
            "exp": now + 120,
            "scope": "read write",
            "teams": ["platform"]
        });
        let p = verify_claims(
            &valid,
            "https://idp.example.com",
            "knox-gateway",
            "acme",
            &allowed,
        )
        .unwrap();
        assert_eq!(p.subject, "alice");
        assert_eq!(p.org, "acme");
        assert!(p.scopes.contains(&Scope::Read) && p.scopes.contains(&Scope::Write));

        let expired = json!({
            "iss": "https://idp.example.com",
            "aud": "knox-gateway",
            "sub": "alice",
            "exp": now.saturating_sub(1),
            "teams": ["platform"]
        });
        assert!(
            verify_claims(
                &expired,
                "https://idp.example.com",
                "knox-gateway",
                "acme",
                &allowed
            )
            .is_none()
        );

        let wrong_team = json!({
            "iss": "https://idp.example.com",
            "aud": "knox-gateway",
            "sub": "alice",
            "exp": now + 120,
            "teams": ["sales"]
        });
        assert!(
            verify_claims(
                &wrong_team,
                "https://idp.example.com",
                "knox-gateway",
                "acme",
                &allowed
            )
            .is_none()
        );
    }

    #[test]
    fn test_jwks_cache_ttl_refresh_cooldown_and_stale_fallback() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

        let calls = Arc::new(AtomicUsize::new(0));
        let fail_next = Arc::new(AtomicBool::new(false));
        let calls_c = calls.clone();
        let fail_c = fail_next.clone();
        let jwks_v1 = json!({
            "keys": [{ "kty": "RSA", "use": "sig", "kid": "k1", "n": "AQAB", "e": "AQAB" }]
        })
        .to_string();
        let jwks_v2 = json!({
            "keys": [
                { "kty": "RSA", "use": "sig", "kid": "k1", "n": "AQAB", "e": "AQAB" },
                { "kty": "RSA", "use": "sig", "kid": "k2", "n": "AQAB", "e": "AQAB" }
            ]
        })
        .to_string();

        let fetcher: JwksFetcher = Arc::new(move |_| {
            let n = calls_c.fetch_add(1, Ordering::SeqCst);
            if fail_c.load(Ordering::SeqCst) {
                return Err("network down".to_string());
            }
            if n == 0 {
                Ok(jwks_v1.clone())
            } else {
                Ok(jwks_v2.clone())
            }
        });

        let cache = JwksCache::new(test_oidc_config(), fetcher)
            .with_ttl(Duration::from_millis(60))
            .with_min_refresh_interval(Duration::from_millis(40));

        assert_eq!(cache.refresh_now().unwrap(), 1);
        assert_eq!(cache.key_count(), 1);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // Immediately sending an unknown kid hits cooldown and does NOT re-fetch.
        let hdr = URL_SAFE_NO_PAD.encode(r#"{"alg":"RS256","kid":"k2"}"#);
        let pay = URL_SAFE_NO_PAD.encode("{}");
        let fake = format!("Bearer {hdr}.{pay}.AAAA");
        assert!(cache.verify(Some(&fake)).is_none());
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // After cooldown elapses, unknown kid triggers refresh and loads k2.
        std::thread::sleep(Duration::from_millis(50));
        assert!(cache.verify(Some(&fake)).is_none());
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(cache.key_count(), 2);

        // On transient fetch failure after TTL expiry, stale cached keys are preserved.
        fail_next.store(true, Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(70));
        assert!(cache.refresh_now().is_err());
        assert_eq!(cache.key_count(), 2);
    }

    #[test]
    fn test_jwks_cache_http_fetcher_loopback() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let body = json!({
            "keys": [{ "kty": "RSA", "use": "sig", "kid": "loop-1", "n": "AQAB", "e": "AQAB" }]
        })
        .to_string();
        let body_clone = body.clone();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body_clone.len(),
                body_clone
            );
            let _ = stream.write_all(resp.as_bytes());
        });

        let mut cfg = test_oidc_config();
        cfg.jwks_url = format!("http://{addr}/.well-known/jwks.json");
        let cache = JwksCache::with_http_fetcher(cfg, Duration::from_secs(300)).unwrap();
        assert_eq!(cache.key_count(), 1);
        handle.join().unwrap();
    }

    #[test]
    fn test_discover_jwks_url_loopback_and_parse() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        assert!(parse_jwks_uri_from_discovery("not-json").is_err());
        assert!(parse_jwks_uri_from_discovery(r#"{"issuer":"https://x"}"#).is_err());
        assert_eq!(
            parse_jwks_uri_from_discovery(r#"{"jwks_uri":"https://idp.example.com/custom-jwks"}"#)
                .unwrap(),
            "https://idp.example.com/custom-jwks"
        );

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let body = json!({ "issuer": format!("http://{addr}"), "jwks_uri": format!("http://{addr}/keys.json") })
            .to_string();
        let body_clone = body.clone();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body_clone.len(),
                body_clone
            );
            let _ = stream.write_all(resp.as_bytes());
        });

        let discovered = discover_jwks_url(&format!("http://{addr}")).unwrap();
        assert_eq!(discovered, format!("http://{addr}/keys.json"));
        handle.join().unwrap();
    }
}
