# Signing, notarization and the release gate

Phase 1 of `docs/ROADMAP-10.md` (install trust) and the CI gate of Phase 0.1. Everything is
wired and waits for secrets: **with no secret set, every build is exactly what it was before**
(ad-hoc macOS, unsigned Windows, unsigned Linux, no robot gate). Each secret below switches on
one piece, and nothing else changes.

Add secrets in GitHub: repository › Settings › Secrets and variables › Actions › **Secrets**
(and **Variables** for the two switches at the end). Add them to every repository that builds
releases: `faysaliteng/akron-release-runner` (the real release build) and this source repository
(its own `build-desktop.yml`). Never paste a value into chat, a file, a commit or an issue.

To see what a build will get, the CI log prints a **Signing plan** step (names only, never values).
Locally: `node scripts/release/signing.js summary`.

## macOS: Developer ID, hardened runtime, notarization

Needs the Apple Developer Program ($99/year) and a **Developer ID Application** certificate.

| Secret | What it is | Unlocks |
|---|---|---|
| `CSC_LINK` | the Developer ID Application certificate + private key, exported from Keychain Access as `.p12`, then base64 (`base64 -i cert.p12 \| pbcopy`) | signing with Developer ID instead of ad-hoc |
| `CSC_KEY_PASSWORD` | the password chosen when exporting the `.p12` | opening `CSC_LINK` |
| `CSC_NAME` | optional: the certificate's name (`Developer ID Application: Name (TEAMID)`), when the Mac building has it in its keychain and no `CSC_LINK` is used | signing on a Mac without `CSC_LINK` |
| `APPLE_API_KEY` | App Store Connect API key (`.p8`, role Developer): the key text itself, or a path on the build machine | notarization (preferred login) |
| `APPLE_API_KEY_ID` | that key's ID | notarization |
| `APPLE_API_ISSUER` | the issuer ID shown above the keys list | notarization |
| `APPLE_ID` | Apple ID email of the developer account (alternative login) | notarization if no API key |
| `APPLE_APP_SPECIFIC_PASSWORD` | an app-specific password for that Apple ID (appleid.apple.com) | notarization if no API key |
| `APPLE_TEAM_ID` | the 10-character team ID | notarization with Apple ID; also picks the right certificate |

With `CSC_LINK` set, the build (`build/electron-builder.signed.cjs` → `scripts/release/signing.js`):

1. `scripts/harden-fuses.js` flips the Electron fuses and **does not** ad-hoc sign;
2. electron-builder signs every binary inside out with the Developer ID, `codesign --options runtime`
   (hardened runtime) and `--timestamp`, with `build/entitlements.mac.plist` for the app and
   `build/entitlements.mac.inherit.plist` for helpers and the bundled Node/Git/Python, and adds the
   microphone / camera / Apple Events usage strings to `Info.plist`;
3. `scripts/release/notarize.js` (afterSign) zips the app, runs `xcrun notarytool submit --wait`,
   then `xcrun stapler staple` and `stapler validate`;
4. `scripts/inject-mac-ext-folder.js` builds the zip and dmg from the stapled app and notarizes +
   staples the dmg too (`AKRON_NOTARIZE_DMG=0` skips that; a dmg failure only warns, the app inside
   is already stapled);
5. CI checks `codesign --verify --deep --strict`, the `runtime` flag, `stapler validate` and
   `spctl --assess`.

A certificate without a notarization login signs but warns "not notarized". Set the
repository variable `AKRON_REQUIRE_NOTARIZE` = `1` to make that a failure.
Developer ID builds also keep macOS permissions (Screen Recording, Accessibility) across updates,
because the signature no longer changes every build.

## Windows: Azure Trusted Signing or a certificate file

Pick one. Azure Trusted Signing is used when all seven of its settings exist; otherwise a PFX.

| Secret | Unlocks |
|---|---|
| `AZURE_TENANT_ID` | Azure Trusted Signing: the Entra ID tenant of the app registration |
| `AZURE_CLIENT_ID` | the app registration (service principal) with the "Trusted Signing Certificate Profile Signer" role |
| `AZURE_CLIENT_SECRET` | its client secret |
| `AZURE_TRUSTED_SIGNING_ENDPOINT` | the account's region endpoint, e.g. `https://weu.codesigning.azure.net` |
| `AZURE_TRUSTED_SIGNING_ACCOUNT` | the Trusted Signing account name |
| `AZURE_TRUSTED_SIGNING_PROFILE` | the certificate profile name |
| `AZURE_TRUSTED_SIGNING_PUBLISHER` | the publisher name exactly as in the certificate subject (CN) |
| `WIN_CSC_LINK` | or: the code-signing certificate as base64 `.pfx` (Certum open-source, OV or EV exported) |
| `WIN_CSC_KEY_PASSWORD` | the `.pfx` password |
| `WIN_PUBLISHER_NAME` | optional with a `.pfx`: the certificate's CN, so updates check the publisher |

Either way the installer, the uninstaller and `Akron Code.exe` are signed with SHA-256 and an RFC 3161
timestamp, and `forceCodeSigning` stops the build if signing fails, so a configured release can never
ship unsigned by accident. The bundled runtimes (Node, Git, Python) are not re-signed (they keep their
vendors' signatures).

## Linux: GPG signatures and signed apt / rpm repositories

| Secret | Unlocks |
|---|---|
| `AKRON_GPG_PRIVATE_KEY` | an armored GPG private key (`gpg --armor --export-secret-keys KEYID`), signing only, ideally a dedicated release key |
| `AKRON_GPG_PASSPHRASE` | its passphrase, if it has one |
| `AKRON_GPG_KEY_ID` | optional: which key in it to use (else the first secret key) |

With the key, `scripts/release/linux-repo.js sign` writes a detached `.asc` for every `.AppImage`,
`.tar.gz`, `.deb` and `.rpm` (and signs each `.rpm` inside with `rpmsign`), and the `linux-repo` CI job
builds `akron-linux-repo`: the apt repository (`dists/stable` with `Release`, `InRelease`, `Release.gpg`),
the rpm repository (`repodata/repomd.xml.asc`), the public key (`akron-code.asc`, `akron-code.gpg`) and
the signatures. Without it the packages are unsigned and the repository is marked `UNSIGNED` (apt and
dnf refuse it), and both steps say "signing skipped". Serving it on akroncode.dev: `docs/LINUX-PACKAGES.md`.

## Release gate switches (Variables, not Secrets)

| Variable | Effect |
|---|---|
| `E2E_GATE` = `on` | the robot (`e2e/`) runs on the self-hosted runners `akron-e2e-macos`, `akron-e2e-windows`, `akron-e2e-linux` on every tag, and a failure blocks the release. Off by default. Runner setup: `e2e/README.md`. |
| `E2E_AI` = `on` | the robot also runs the scenarios that spend model tokens. |

## Other switches

| Name | Effect |
|---|---|
| `AKRON_SIGNING_DISABLE` = `1` | ignore all signing secrets for a quick unsigned test build |
| `AKRON_REQUIRE_NOTARIZE` = `1` (variable) | a Developer ID build without a notarization login fails |
| `AKRON_REQUIRE_SIGNING` = `mac,win,linux` (variable) | the Signing plan step fails when its platform is listed and would ship unsigned (or, on macOS, un-notarized) |
| `AKRON_BUILD_COMPRESSION` | electron-builder compression for the CI config (CI sets `normal`) |

## What stays the owner's

Buying the Apple Developer Program and a Windows signing service or certificate, creating the GPG
release key, and adding the secrets above. The code never needs a value in the repository.
