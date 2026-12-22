use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Scope {
    Read,
    Write,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Principal {
    pub subject: String,
    pub org: String,
    pub scopes: HashSet<Scope>,
}

pub trait TokenVerifier: Send + Sync {
    fn verify(&self, auth_header: Option<&str>) -> Option<Principal>;
}

#[derive(Clone, Debug, Default)]
pub struct AuthVerifier {
    tokens: HashMap<String, Principal>,
}

impl AuthVerifier {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register_token(&mut self, token: impl Into<String>, principal: Principal) {
        self.tokens.insert(token.into(), principal);
    }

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

#[derive(Clone, Debug)]
pub struct JwtClaimsVerifier {
    pub issuer: String,
    pub audience: String,
    pub default_org: String,
}

impl JwtClaimsVerifier {
    pub fn new(
        issuer: impl Into<String>,
        audience: impl Into<String>,
        default_org: impl Into<String>,
    ) -> Self {
        Self {
            issuer: issuer.into(),
            audience: audience.into(),
            default_org: default_org.into(),
        }
    }

    fn decode_payload(token: &str) -> Option<Value> {
        let mut parts = token.split('.');
        let _header = parts.next()?;
        let payload_b64 = parts.next()?;
        let _sig = parts.next()?;
        if parts.next().is_some() {
            return None;
        }
        let bytes = base64url_decode(payload_b64)?;
        serde_json::from_slice(&bytes).ok()
    }
}

impl TokenVerifier for JwtClaimsVerifier {
    fn verify(&self, auth_header: Option<&str>) -> Option<Principal> {
        let header = auth_header?.trim();
        let token = header.strip_prefix("Bearer ")?.trim();
        let claims = Self::decode_payload(token)?;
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
        let subject = claims.get("sub").and_then(Value::as_str)?.to_string();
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
        Some(Principal {
            subject,
            org,
            scopes,
        })
    }
}

pub fn base64url_decode(input: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf = 0u32;
    let mut bits = 0u32;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'-' => 62,
            b'_' => 63,
            b'=' => break,
            _ => return None,
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xff) as u8);
        }
    }
    Some(out)
}
