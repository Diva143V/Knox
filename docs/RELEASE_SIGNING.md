# Release Signing & Publishing Setup

Knox releases already produce SHA-256 checksums and GitHub build-provenance attestations (`actions/attest-build-provenance@v2`) in [.github/workflows/release.yml](../.github/workflows/release.yml). Every signing mechanism below is wired behind optional GitHub Actions variables or secrets so unsigned builds continue to work on forks.

## 1. Keyless Sigstore Cosign (Zero Secrets)

To attach `.sigstore.json` bundles to every release archive and Windows installer:

1. In GitHub repo **Settings → Secrets and variables → Actions → Variables**, create:
   - `ENABLE_COSIGN` = `true`
2. Verify a downloaded artifact locally:
   ```bash
   cosign verify-blob \
     --bundle knox-v2.1.0-x86_64-unknown-linux-gnu.tar.gz.sigstore.json \
     --certificate-identity-regexp '^https://github.com/.+/.github/workflows/release.yml@refs/tags/v' \
     --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
     knox-v2.1.0-x86_64-unknown-linux-gnu.tar.gz
   ```

## 2. Tauri Updater Signing

1. Generate a signing keypair:
   ```bash
   pnpm tauri signer generate -w ~/.tauri/knox.key
   ```
2. Add the **private** key and password as GitHub Actions **Secrets**:
   - `TAURI_SIGNING_PRIVATE_KEY`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
3. Add the **public** key to `src-tauri/tauri.conf.json` under `plugins.updater.pubkey`.

## 3. macOS Code Signing & Notarization

Add these GitHub Actions **Secrets**:
- `APPLE_CERTIFICATE` (base64-encoded `.p12`)
- `APPLE_CERTIFICATE_PASSWORD`
- `APPLE_SIGNING_IDENTITY`
- `APPLE_ID`
- `APPLE_APP_SPECIFIC_PASSWORD`
- `APPLE_TEAM_ID`

## 4. Windows Authenticode Signing

Add these GitHub Actions **Secrets**:
- `WINDOWS_CERTIFICATE` (base64-encoded `.pfx`)
- `WINDOWS_CERTIFICATE_PASSWORD`

## 5. Crates.io Publishing (`release-plz`)

1. Add `CARGO_REGISTRY_TOKEN` to GitHub Actions **Secrets**.
2. Flip `publish = true` for the crates you intend to publish in [release-plz.toml](../release-plz.toml).
