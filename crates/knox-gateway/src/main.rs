use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use knox::core::ledger::JsonlLedgerAdapter;
use knox::core::profile::{ProfileId, ProfilePaths};
use knox::kernel::KnoxKernel;
use knox::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};
use knox_gateway::sync::JsonlSyncAdapter;
use knox_gateway::{
    AdminStore, AuthVerifier, CompositeVerifier, DEFAULT_JWKS_TTL, GatewayConfig, JwksCache,
    JwksVerifier, JwtClaimsVerifier, KnoxGateway, OidcConfig, Principal, Scope, TokenVerifier,
    discover_jwks_url, spawn_http_gateway,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let bind = std::env::var("KNOX_GATEWAY_BIND").unwrap_or_else(|_| "127.0.0.1:8787".to_string());
    let egress = std::env::var("KNOX_ALLOW_EGRESS")
        .map(|v| matches!(v.as_str(), "1" | "true" | "TRUE"))
        .unwrap_or(false);
    let profile_id =
        std::env::var("KNOX_GATEWAY_PROFILE").unwrap_or_else(|_| "gateway".to_string());
    let sync_dir = std::env::var("KNOX_SYNC_DIR").unwrap_or_else(|_| ".knox-sync".to_string());
    let admin_dir = std::env::var("KNOX_ADMIN_DIR").unwrap_or_else(|_| ".knox-admin".to_string());

    let mut config = GatewayConfig::new(egress);
    if let Ok(origins) = std::env::var("KNOX_ALLOWED_ORIGINS") {
        for origin in origins.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            config = config.allow_origin(origin);
        }
    }
    if let Ok(public_url) = std::env::var("KNOX_PUBLIC_URL") {
        config = config.with_public_url(public_url);
    }
    if let Ok(auth_server) = std::env::var("KNOX_AUTH_SERVER") {
        config = config.with_authorization_server(auth_server);
    }
    if let Ok(transcript_root) = std::env::var("KNOX_GATEWAY_TRANSCRIPT_ROOT") {
        let trimmed = transcript_root.trim();
        if !trimmed.is_empty() {
            config = config.with_transcript_root(PathBuf::from(trimmed));
        }
    }

    let allowed_teams: Vec<String> = std::env::var("KNOX_ALLOWED_TEAMS")
        .ok()
        .map(|raw| {
            raw.split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    config = config.with_allowed_teams(allowed_teams.clone());
    let jwks_verifier = match (
        OidcConfig::from_env(),
        std::env::var("KNOX_OIDC_JWKS_JSON")
            .ok()
            .filter(|s| !s.trim().is_empty()),
    ) {
        (Some(oidc), Some(jwks_json)) => {
            let verifier = JwksVerifier::from_jwks_json(&jwks_json, &oidc)?;
            eprintln!(
                "knox-gateway auth: RS256 JWKS verifier enabled (issuer={}, audience={}, keys={})",
                verifier.issuer,
                verifier.audience,
                verifier.key_count()
            );
            Some(Arc::new(verifier) as Arc<dyn TokenVerifier>)
        }
        (Some(mut oidc), None) => {
            if std::env::var("KNOX_OIDC_JWKS_URL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .is_none()
            {
                match discover_jwks_url(&oidc.issuer) {
                    Ok(url) => {
                        eprintln!("knox-gateway auth: discovered jwks_uri={url}");
                        oidc.jwks_url = url;
                    }
                    Err(err) => {
                        eprintln!(
                            "knox-gateway warning: OIDC discovery failed ({err}); falling back to {}",
                            oidc.jwks_url
                        );
                    }
                }
            }
            let ttl_secs = std::env::var("KNOX_OIDC_JWKS_TTL_SECS")
                .ok()
                .and_then(|s| s.parse::<u64>().ok())
                .filter(|&n| n > 0)
                .unwrap_or(DEFAULT_JWKS_TTL.as_secs());
            let ttl = std::time::Duration::from_secs(ttl_secs);
            let cache = JwksCache::with_http_fetcher(oidc, ttl)?;
            eprintln!(
                "knox-gateway auth: live JWKS cache enabled (url={}, ttl={}s, keys={})",
                cache.jwks_url(),
                ttl_secs,
                cache.key_count()
            );
            Some(Arc::new(cache) as Arc<dyn TokenVerifier>)
        }
        (None, _) => None,
    };

    let mut static_auth = AuthVerifier::new();
    if let Ok(tokens) = std::env::var("KNOX_STATIC_TOKENS") {
        for entry in tokens.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let mut parts = entry.split(':');
            if let (Some(tok), Some(sub), Some(org)) = (parts.next(), parts.next(), parts.next()) {
                let mut scopes = HashSet::new();
                scopes.insert(Scope::Read);
                match parts.next().map(str::trim) {
                    Some("write") => {
                        scopes.insert(Scope::Write);
                    }
                    Some("admin") => {
                        scopes.insert(Scope::Write);
                        scopes.insert(Scope::Admin);
                    }
                    _ => {}
                }
                let teams: Vec<String> = parts
                    .next()
                    .map(|raw| {
                        raw.split('+')
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToString::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                static_auth.register_token(
                    tok,
                    Principal {
                        subject: sub.to_string(),
                        org: org.to_string(),
                        scopes,
                        teams,
                    },
                );
            } else {
                eprintln!(
                    "knox-gateway warning: ignoring malformed KNOX_STATIC_TOKENS entry (expected token:subject:org[:scope[:teams]])"
                );
            }
        }
    }

    let jwt_verifier = match std::env::var("KNOX_JWT_SECRET") {
        Ok(secret) => {
            let issuer = std::env::var("KNOX_JWT_ISSUER")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "knox".to_string());
            let audience = std::env::var("KNOX_JWT_AUDIENCE")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "knox-gateway".to_string());
            let default_org = std::env::var("KNOX_JWT_DEFAULT_ORG")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "default".to_string());
            let verifier =
                JwtClaimsVerifier::new_hs256(secret.into_bytes(), issuer, audience, default_org)?
                    .with_allowed_teams(allowed_teams.clone());
            eprintln!(
                "knox-gateway auth: HS256 JWT verifier enabled (issuer={}, audience={}, allowed_teams={})",
                verifier.issuer,
                verifier.audience,
                if verifier.allowed_teams.is_empty() {
                    "<any>".to_string()
                } else {
                    verifier.allowed_teams.join(",")
                }
            );
            Some(Arc::new(verifier) as Arc<dyn TokenVerifier>)
        }
        Err(_) => {
            if !allowed_teams.is_empty() {
                eprintln!(
                    "knox-gateway auth: team RBAC allow-list active for all verifiers ({})",
                    allowed_teams.join(",")
                );
            }
            None
        }
    };

    eprintln!(
        "knox-gateway config: bind={bind}, profile={profile_id}, egress={egress}, origins={}, public_url={}, auth_server={}, allowed_teams={}, transcript_root={}",
        if config.allowed_origins.is_empty() {
            "<none>".to_string()
        } else {
            config.allowed_origins.len().to_string()
        },
        config.public_url.as_deref().unwrap_or("<unset>"),
        config.authorization_server.as_deref().unwrap_or("<unset>"),
        if allowed_teams.is_empty() {
            "<any>".to_string()
        } else {
            allowed_teams.join(",")
        },
        config
            .transcript_root
            .as_deref()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| "<unset>".to_string())
    );

    let has_static = !static_auth.is_empty();
    if has_static {
        eprintln!(
            "knox-gateway auth: static bearer verifier enabled ({} token(s))",
            static_auth.len()
        );
    }

    let admin_store = Arc::new(AdminStore::open_dir(&admin_dir)?);
    let mut composite = CompositeVerifier::new().with_verifier(admin_store.clone());
    if has_static {
        composite = composite.with_verifier(Arc::new(static_auth));
    }
    if let Some(jwt) = jwt_verifier {
        composite = composite.with_verifier(jwt);
    }
    let has_jwks = jwks_verifier.is_some();
    if let Some(jwks) = jwks_verifier {
        composite = composite.with_verifier(jwks);
    }
    if !has_static && !has_jwks && std::env::var("KNOX_JWT_SECRET").is_err() {
        eprintln!(
            "knox-gateway info: no static, OIDC/JWKS, or JWT auth configured; use persisted tokens in {admin_dir}"
        );
    }
    let auth: Arc<dyn TokenVerifier> = Arc::new(composite);

    let paths = ProfilePaths::resolve(ProfileId::sanitize(&profile_id));
    paths.ensure_dirs()?;
    let use_broker = std::env::var("KNOX_BROKER_CLIENT")
        .map(|v| matches!(v.as_str(), "1" | "true" | "TRUE"))
        .unwrap_or(false);
    let store: Arc<dyn knox::storage::store::KnoxStore> = if use_broker {
        eprintln!("knox-gateway storage: connecting to external knox broker (OpenMode::Follow)");
        Arc::new(knox::broker::BrokeredRelateStore::open_without_spawn(
            paths.clone(),
        )?)
    } else {
        Arc::new(RelateAdapter::open(RelateConfig::new(
            &paths.store_dir,
            OpenMode::ReadWrite,
        ))?)
    };
    let ledger = Arc::new(JsonlLedgerAdapter::new(paths.ledger_path));
    let kernel = Arc::new(KnoxKernel::new(store, ledger, profile_id, egress));
    let sync_store = Arc::new(JsonlSyncAdapter::new(sync_dir));

    let mut gateway = KnoxGateway::with_verifier(config, auth)
        .with_kernel(kernel)
        .with_sync_store(sync_store)
        .with_admin_store(admin_store);
    if let Ok(default_org) = std::env::var("KNOX_JWT_DEFAULT_ORG")
        .or_else(|_| std::env::var("KNOX_OIDC_DEFAULT_ORG"))
    {
        let trimmed = default_org.trim();
        if !trimmed.is_empty() {
            gateway = gateway.with_kernel_org(trimmed.to_string());
        }
    }

    if let Ok(org_profiles) = std::env::var("KNOX_ORG_PROFILES") {
        for entry in org_profiles
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if let Some((org, org_profile_id)) = entry.split_once(':') {
                let org = org.trim();
                let org_profile_id = org_profile_id.trim();
                if org.is_empty() || org_profile_id.is_empty() {
                    continue;
                }
                let org_paths = ProfilePaths::resolve(ProfileId::sanitize(org_profile_id));
                org_paths.ensure_dirs()?;
                let org_store: Arc<dyn knox::storage::store::KnoxStore> = if use_broker {
                    Arc::new(knox::broker::BrokeredRelateStore::open_without_spawn(
                        org_paths.clone(),
                    )?)
                } else {
                    Arc::new(RelateAdapter::open(RelateConfig::new(
                        &org_paths.store_dir,
                        OpenMode::ReadWrite,
                    ))?)
                };
                let org_ledger = Arc::new(JsonlLedgerAdapter::new(org_paths.ledger_path));
                let org_kernel = Arc::new(KnoxKernel::new(
                    org_store,
                    org_ledger,
                    org_profile_id.to_string(),
                    egress,
                ));
                eprintln!(
                    "knox-gateway multi-org: attached kernel for org={org} (profile={org_profile_id})"
                );
                gateway = gateway.with_org_kernel(org.to_string(), org_kernel);
            }
        }
    }

    let gateway = Arc::new(gateway);
    let running = spawn_http_gateway(gateway, &bind)?;
    println!("knox-gateway listening on http://{}", running.addr());

    loop {
        std::thread::sleep(std::time::Duration::from_secs(3600));
    }
}
