use std::collections::HashSet;
use std::sync::Arc;

use knox::core::ledger::JsonlLedgerAdapter;
use knox::core::profile::{ProfileId, ProfilePaths};
use knox::kernel::KnoxKernel;
use knox::storage::relate_adapter::{OpenMode, RelateAdapter, RelateConfig};
use knox_gateway::sync::JsonlSyncAdapter;
use knox_gateway::{
    AuthVerifier, GatewayConfig, KnoxGateway, Principal, Scope, spawn_http_gateway,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let bind = std::env::var("KNOX_GATEWAY_BIND").unwrap_or_else(|_| "127.0.0.1:8787".to_string());
    let egress = std::env::var("KNOX_ALLOW_EGRESS")
        .map(|v| matches!(v.as_str(), "1" | "true" | "TRUE"))
        .unwrap_or(false);
    let profile_id =
        std::env::var("KNOX_GATEWAY_PROFILE").unwrap_or_else(|_| "gateway".to_string());
    let sync_dir = std::env::var("KNOX_SYNC_DIR").unwrap_or_else(|_| ".knox-sync".to_string());

    let mut config = GatewayConfig::new(egress);
    if let Ok(origins) = std::env::var("KNOX_ALLOWED_ORIGINS") {
        for origin in origins.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            config = config.allow_origin(origin);
        }
    }

    let mut auth = AuthVerifier::new();
    if let Ok(tokens) = std::env::var("KNOX_STATIC_TOKENS") {
        for entry in tokens.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let mut parts = entry.split(':');
            if let (Some(tok), Some(sub), Some(org)) = (parts.next(), parts.next(), parts.next()) {
                let mut scopes = HashSet::new();
                scopes.insert(Scope::Read);
                if parts.next().is_some_and(|s| s == "write") {
                    scopes.insert(Scope::Write);
                }
                auth.register_token(
                    tok,
                    Principal {
                        subject: sub.to_string(),
                        org: org.to_string(),
                        scopes,
                    },
                );
            }
        }
    }

    let paths = ProfilePaths::resolve(ProfileId::sanitize(&profile_id));
    paths.ensure_dirs()?;
    let store = Arc::new(RelateAdapter::open(RelateConfig::new(
        &paths.store_dir,
        OpenMode::ReadWrite,
    ))?);
    let ledger = Arc::new(JsonlLedgerAdapter::new(paths.ledger_path));
    let kernel = Arc::new(KnoxKernel::new(store, ledger, profile_id, egress));
    let sync_store = Arc::new(JsonlSyncAdapter::new(sync_dir));

    let gateway = Arc::new(
        KnoxGateway::new(config, auth)
            .with_kernel(kernel)
            .with_sync_store(sync_store),
    );
    let running = spawn_http_gateway(gateway, &bind)?;
    println!("knox-gateway listening on http://{}", running.addr());

    loop {
        std::thread::sleep(std::time::Duration::from_secs(3600));
    }
}
