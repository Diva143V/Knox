# Spec Delta: `oidc-jwks-auth` — RS256 JWKS Verification

Status: active

## Objective
Replace the non-verifying `OidcConfig` scaffold in `knox-gateway` with real asymmetric RS256 JWKS JWT verification (`JwksVerifier`) using the existing `ring` dependency, with zero new crate dependencies.

## Current Behavior
- `JwtClaimsVerifier` supports HS256 shared-secret JWTs only.
- `OidcConfig` parses `KNOX_OIDC_ISSUER` / `KNOX_OIDC_JWKS_URL` / `KNOX_OIDC_AUDIENCE` / `KNOX_OIDC_DEFAULT_ORG` / `KNOX_ALLOWED_TEAMS`, and `main.rs` logs a warning that JWKS verification is not implemented.

## New Behavior
- Extract shared `verify_claims()` helper from `JwtClaimsVerifier` so `iss`, `aud`, `exp`, `sub`, `org`, `scope`, and `teams`/`groups` allow-list enforcement are identical for HS256 and RS256.
- Add `JwksVerifier` implementing `TokenVerifier`, constructed via `JwksVerifier::from_jwks_json(&str, &OidcConfig)`.
  - Parses RFC 7517 JWKS JSON (`keys` array with `kty: "RSA"`, `n`, `e`, optional `kid`, optional `use: "sig"`).
  - Enforces `alg == "RS256"` strictly (rejects `alg: "none"`, `HS256`, or missing `alg`).
  - Matches token header `kid` against the key map; if the token omits `kid`, succeeds only if exactly one RSA key is configured.
  - Verifies signature using `ring::signature::RsaPublicKeyComponents` with `RSA_PKCS1_2048_8192_SHA256`.
- Wire `KNOX_OIDC_JWKS_JSON` in `crates/knox-gateway/src/main.rs` into the `CompositeVerifier`. If only `KNOX_OIDC_ISSUER` is set without `KNOX_OIDC_JWKS_JSON`, keep the explicit startup warning.

## Success Criteria
- Valid RS256 JWT signed with a key present in JWKS authenticates and yields the expected `Principal` (including `org`, `scopes`, `teams`).
- Tampered payload, wrong `kid`, wrong `iss`/`aud`, expired `exp`, or `HS256`/`none` alg downgrade are rejected uniformly.
- `cargo fmt --all -- --check`, `cargo clippy -p knox-gateway --all-targets -- -D warnings`, and `cargo test -p knox-gateway` pass.

## Out of Scope (Deferred)
- Live HTTPS JWKS fetching with background TTL refresh (`ureq` is not currently a direct dependency of `knox-gateway`).
- Remote `/admin` management UI inside the desktop People tab.
