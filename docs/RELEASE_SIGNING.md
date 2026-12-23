# Free (\$0) Release Signing & Publishing Guide

Knox can ship **cryptographically verifiable, reproducible, and publicly published releases for \$0/month** on public GitHub repositories. This guide covers every free option, how it maps to Knox's existing workflows, and the only two OS-vendor items that are not universally free (Apple notarization and Windows SmartScreen reputation).

---

## Quick Cost & Coverage Matrix

| Mechanism | Cost | Purpose | Status in Knox |
| --- | --- | --- | --- |
| **SHA-256 Checksums** | **\$0** | Integrity check after download | Active in [release.yml](../.github/workflows/release.yml) |
| **GitHub Build Provenance Attestations** (`actions/attest-build-provenance@v2`) | **\$0** | Proves binary was built by Knox's GitHub Actions workflow | Active in [release.yml](../.github/workflows/release.yml) |
| **Sigstore Cosign (Keyless OIDC)** | **\$0** | Publicly logged cryptographic signature via Rekor (no private keys to lose/rotate) | Wired in [release.yml](../.github/workflows/release.yml) (`ENABLE_COSIGN=true`) |
| **Tauri Updater Signing (Ed25519)** | **\$0** | Verifies in-app auto-updates in `knox-desktop` | Wired via env vars in [release.yml](../.github/workflows/release.yml) |
| **GitHub Releases** | **\$0** | Public binary/installer hosting | Active in [release.yml](../.github/workflows/release.yml) |
| **crates.io** (`release-plz`) | **\$0** | Rust CLI/library publishing (`cargo install`) | Ready in [release-plz.toml](../release-plz.toml) (`publish = false`) |
| **Scoop Bucket / Homebrew Tap** | **\$0** | One-command Windows & macOS/Linux installs | Free GitHub repos you can add anytime |
| **SignPath.io Foundation (Windows)** | **\$0*** | Trusted Windows Authenticode signing for qualifying public OSS | Apply at signpath.org (optional) |
| **macOS Developer ID + Notarization** | \$99/yr | Removes macOS Gatekeeper warning | Optional — not free; ad-hoc signing + `xattr` workaround below |
| **Paid Windows OV/EV Certificate** | ~\$100–400/yr | Removes Windows SmartScreen warning immediately | Optional — not needed if approved for SignPath OSS |

*\*SignPath Foundation grants free Authenticode signing to approved open-source projects with public source, OSI-approved license (Knox is MIT), and transparent CI builds.*

---

## Step 1: Already Active (\$0, Zero Setup)

Every tag push matching `v*` triggers [release.yml](../.github/workflows/release.yml), which automatically:
1. Builds Linux (`x86_64`), macOS (`x86_64` + `aarch64`), and Windows (`x86_64` + NSIS installer).
2. Generates `.sha256` checksum files for every archive and installer.
3. Attaches **GitHub Build Provenance Attestations** (backed by Sigstore/SLSA).

Users can verify any downloaded release right now:

```bash
# Verify GitHub build provenance (requires GitHub CLI `gh`)
gh attestation verify knox-v2.1.0-x86_64-unknown-linux-gnu.tar.gz --repo Diva143V/Knox

# Verify SHA-256 checksum
sha256sum -c knox-v2.1.0-x86_64-unknown-linux-gnu.tar.gz.sha256
```

---

## Step 2: Enable Keyless Sigstore Cosign (\$0, 30 Seconds)

Keyless Cosign uses GitHub's short-lived OIDC identity token (`id-token: write`, already enabled in `release.yml`) and logs signatures in the public **Rekor** transparency log — **no private keys to generate, store, or rotate**.

1. Go to GitHub repo **Settings → Secrets and variables → Actions → Variables**.
2. Click **New repository variable**:
   - Name: `ENABLE_COSIGN`
   - Value: `true`
3. Push a release tag (`git tag v2.1.1 && git push origin v2.1.1`). Every archive and Windows installer will now ship with a `.sigstore.json` bundle.

Users verify with:

```bash
cosign verify-blob \
  --bundle knox-v2.1.0-x86_64-unknown-linux-gnu.tar.gz.sigstore.json \
  --certificate-identity-regexp '^https://github.com/Diva143V/Knox/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' \
  knox-v2.1.0-x86_64-unknown-linux-gnu.tar.gz
```

---

## Step 3: Free Tauri Updater Signing (\$0)

Tauri's updater verifies downloads with a self-generated Ed25519 keypair (completely free, no certificate authority required).

1. Generate your keypair locally:
   ```bash
   pnpm tauri signer generate -w ~/.tauri/knox.key
   ```
   *(Back up `~/.tauri/knox.key` and its password in a password manager — if lost, existing users can't verify auto-updates from the old key.)*
2. Add GitHub Actions **Secrets** (**Settings → Secrets and variables → Actions → Secrets**):
   - `TAURI_SIGNING_PRIVATE_KEY` → contents of `~/.tauri/knox.key`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` → the password you chose
3. The public key from `~/.tauri/knox.key.pub` is configured in `src-tauri/tauri.conf.json` under `plugins.updater.pubkey`, and `release.yml` emits and uploads `*.exe.sig` + `latest.json` for `windows-x86_64` and `windows-x86_64-nsis`. The Windows release job fails if the signing key, signature, or `latest.json` is missing.

---

## Step 4: Free Publishing Channels (\$0)

### A. GitHub Releases (Already Active)
`release.yml` automatically uploads binaries, NSIS installer, `.sha256` files, and (when enabled) `.sigstore.json` bundles.

### B. crates.io (Free Rust Publishing)
1. Sign in to [crates.io](https://crates.io) with GitHub.
2. Go to **Account Settings → API Tokens → New Token** (scope: `publish-new`, `publish-update`).
3. Add the token as GitHub Actions **Secret** `CARGO_REGISTRY_TOKEN`.
4. Flip `publish = true` for the crate(s) you want to publish in [release-plz.toml](../release-plz.toml):
   ```toml
   [[package]]
   name = "knox"
   publish = true
   ```
5. Users can then install via: `cargo install knox`.

### C. Package Managers (Free GitHub Repos)
- **Windows (Scoop):** create a public repo `Diva143V/scoop-bucket` with `bucket/knox.json` pointing to the GitHub Release `.zip` URL + SHA-256.
  - Install: `scoop bucket add knox https://github.com/Diva143V/scoop-bucket && scoop install knox`
- **macOS / Linux (Homebrew):** create a public repo `Diva143V/homebrew-tap` with `Formula/knox.rb` pointing to the GitHub Release `.tar.gz` URLs + SHA-256.
  - Install: `brew install Diva143V/tap/knox`

---

## Step 5: Handling Windows SmartScreen & macOS Gatekeeper at \$0

### Windows (Free Options)
1. **Best free option:** Apply for **SignPath Foundation** ([signpath.org](https://signpath.org/)) using Knox's public GitHub repo and MIT license. Once approved, SignPath signs your NSIS installer and `knox.exe` directly from GitHub Actions for free.
2. **Immediate \$0 fallback:** Ship unsigned with SHA-256 + Cosign + GitHub provenance attestation, and note in release notes:
   > On Windows SmartScreen, click **More info → Run anyway**. Verify authenticity with `gh attestation verify` or `cosign verify-blob`.

### macOS (Free Options)
Apple does **not** offer free Developer ID notarization. At \$0:
- Users installing from Homebrew or GitHub Releases can clear the quarantine flag once:
  ```bash
  xattr -d com.apple.quarantine /path/to/knox
  ```
- If you later decide to pay \$99/yr for the Apple Developer Program, add these GitHub Actions **Secrets** (already wired in [release.yml](../.github/workflows/release.yml)):
  - `APPLE_CERTIFICATE` (base64-encoded `.p12`)
  - `APPLE_CERTIFICATE_PASSWORD`
  - `APPLE_SIGNING_IDENTITY`
  - `APPLE_ID`
  - `APPLE_APP_SPECIFIC_PASSWORD`
  - `APPLE_TEAM_ID`

### Optional Paid Windows Certificate Secrets (Already Wired)
If you ever purchase an OV/EV certificate instead of SignPath Foundation:
- `WINDOWS_CERTIFICATE` (base64-encoded `.pfx`)
- `WINDOWS_CERTIFICATE_PASSWORD`

---

## Recommended \$0 Launch Checklist

1. Set GitHub repo variable **`ENABLE_COSIGN = true`** (instant keyless signing).
2. Add **`CARGO_REGISTRY_TOKEN`** and set `publish = true` in [release-plz.toml](../release-plz.toml) for `knox`.
3. Generate Ed25519 keys with `pnpm tauri signer generate` and store them in GitHub secrets when enabling auto-updates.
4. Optionally apply to **SignPath Foundation** for free Windows Authenticode signing.
5. Publish a tag (`v*`) — `release.yml` handles builds, checksums, attestations, Cosign bundles, and uploads automatically.
