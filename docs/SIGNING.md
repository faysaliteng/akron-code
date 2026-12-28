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
On a Mac that has run `xcrun notarytool store-credentials`, set `APPLE_KEYCHAIN_PROFILE`: it is used
even when the Apple ID values are also set, so the app-specific password never appears on a command
line (notarytool has no other way to take it; a failed command's error text would otherwise show it,
and `notarize.js` blanks it out of any error it rethrows).
Developer ID builds also keep macOS permissions (Screen Recording, Accessibility) across updates,
because the signature no longer changes every build.

### On a Mac that has the certificate in its Keychain (no secret in GitHub)

`scripts/mac-sign-notarize.sh "release/mac-arm64/Akron Code.app"` (or a finished `.dmg` / `.zip`) takes a build as it
is made today, signs a copy of it, has Apple notarize it, and puts the `.dmg`, the `.zip` and `latest-mac.yml` of the
release into `apple/` beside it. What it was given stays as it was. It finds the certificate by its kind, checks every
program file before and after packing, prints what Apple's log says, and ends with one sentence when something is
missing. `--rehearse` does the same without a certificate, signed ad hoc and with nothing sent.

- Once: create the "Developer ID Application" certificate in Xcode, then type `xcrun notarytool store-credentials
  apple-notary` in Terminal. It asks for the app-specific password without showing it and keeps it in the Keychain. The
  script knows only the name `apple-notary` (`--profile` for another one).
- The entitlements are the smallest set that works, each with its reason: `build/apple/*.plist`, given out by path in
  `scripts/mac-sign.config.js`. The files `build/entitlements.mac*.plist` stay for the ad-hoc, local and GitHub builds.
- Checksums change with the signature: make `SHA256SUMS.txt` and the blockmaps after this script.
- The updater never signs over a release with Apple's signature, also on the Mac with the builder's own key.
- The first signed update makes macOS ask once more for Screen Recording, Accessibility and the microphone.
- Where Python and Node are still inside the app, `pip install` and `npm install -g` with them write into it and break
  its seal. The app still runs, but `codesign --verify` then says so. The fetched ones (below) lie outside the app.

### Git, Python, Node, language servers and ffmpeg are fetched, not packed

`electron/parts.json` names their files with size and SHA-256; a platform it has no files for is packed as before.
A new version of one of them, in this order:

1. Change the version in `scripts/vendor-*.js` and start the workflow **Parts** by hand. It makes the files on a
   computer of each kind, tries every one, and publishes nothing.
2. Try the upload without uploading: `node scripts/parts/check.js --out <folder of the artifact "parts">` serves the
   files under the same address on 127.0.0.1, fetches every one, checks its size, SHA-256 and signatures, and uses it.
3. Upload the `.tar.zst` files and `SHA256SUMS` to a GitHub release of their own (`parts-2`, `parts-3` …; never
   replace a file there, installed apps look for it by name). It must not become the "latest" release.
4. Put that release's address into `base` of `electron/parts.json`, take over the artifact's list, commit.
5. Only then tag a version of the app. `scripts/parts/check.js --app` stops the build when a file is not there.

What makes a fetched file trustworthy is its SHA-256 in `electron/parts.json`, which lies inside the signed app; there is
no second signature file. On a Mac its programs are also checked with `codesign` before they are put in place.
Packages a person added with pip or npm go along to a newer part of the same Python 3.x (`electron/own-packages.js`);
a step to another 3.x would leave them behind, so that needs an answer first.

`AKRON_PARTS_INSIDE=1` packs everything, for a computer without internet.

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

## Windows: Microsoft Store (no certificate of ours)

Decided 19 Dec 2026. The Store signs MSIX/AppX packages itself after certification, so a Store listing
needs none of the Windows secrets above. The package is built by `npm run dist:store` (which first
vendors Node, Git, Python and the language servers like `dist:win`, so the Store copy carries the same runtimes;
`build/electron-builder.store.cjs` → `scripts/release/store.js`): package.json "build" with the Windows
targets replaced by AppX for x64 and arm64, every signing setting removed, artifact
`AkronCode-<version>-store-<arch>.appx`. The release runner builds it in the Windows job when the identity
secrets exist and uploads it as the `microsoft-store-<tag>` artifact (kept out of the akroncode.dev bundle:
it goes to Partner Center, not to the website).

| Secret | Value from Partner Center → the app → Product management → Product identity |
|---|---|
| `AKRON_STORE_IDENTITY_NAME` | `Package/Identity/Name` (e.g. `AkronLogic.AkronCode`) |
| `AKRON_STORE_PUBLISHER` | `Package/Identity/Publisher`, the whole `CN=…` value |
| `AKRON_STORE_PUBLISHER_DISPLAY` | `Package/Properties/PublisherDisplayName` |
| `AKRON_STORE_DISPLAY_NAME` | optional: the reserved Store name, when it is not "Akron Code" (the listing is **Akron Code App**: "Akron Code" was taken) |

Without all three a **dev** package with the placeholder identity `AkronLogic.AkronCodeDev` is built, with a
loud warning. With `AKRON_STORE_REQUIRE_IDENTITY=1` (the release runner's Store step sets it) an incomplete
identity fails the build instead, so an unset secret can never ship the placeholder to Partner Center. The gate is
that explicit variable, not "running on a build server": the config file is also loaded by the test suite.

Owner's steps, once:

1. Register at <https://developer.microsoft.com/store/register> (free for individuals since September 2025
   and for companies since May 2026; identity verification with an ID). If the page asks for a fee, it is the
   legacy flow: start from the Store marketing page instead.
2. Reserve the name (**Akron Code App**, Store ID 9PHLPQRTBXDP, reserved 19 Dec 2026; "Akron Code" was taken), create it as an **MSIX/PWA app** (not EXE/MSI), copy the three identity
   values into the runner repository's secrets.
3. Per release: download the `microsoft-store-<tag>` artifact and upload the two `.appx` files in a new
   submission. Certification takes about one to three days; the Store then signs and publishes.

What a Store copy does differently in the app: Electron sets `process.windowsStore`, and
`electron/updater.js` then neither checks, downloads nor installs updates (`storeManaged` results; Settings
says "updates arrive through the Store"). Everything else is the same build.

Store policy to keep in mind (version 7.20, 10.2.2 and 10.2.3): the app may not download and run code
outside its described purpose, and may not offer to install secondary software that does not enhance it.
Akron installs third-party CLIs (Claude Code, Gemini, Codex, …) only when the person asks, and they are the
product's engines, so the listing text must say so plainly: "Installs the AI command-line tools you choose
into your user profile." A reviewer decides, so a rejection on this point is answered with that description,
not with a code change.

Testing a Store build without the Store: on a Windows machine, create a self-signed certificate whose subject
equals the package's `publisher` (`New-SelfSignedCertificate -Type Custom -Subject "CN=AkronLogic Dev"
-KeyUsage DigitalSignature -CertStoreLocation Cert:\CurrentUser\My` plus the code-signing EKU text
extension from Microsoft's "Create a certificate for package signing" page), sign with `signtool sign /fd SHA256 /a <file>.appx`, trust the
certificate (Local Machine → Trusted People) and `Add-AppxPackage <file>.appx`. The dev identity
(`AkronLogic.AkronCodeDev`, `CN=AkronLogic Dev`) is used when the three variables are missing.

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
| `AKRON_STORE_REQUIRE_IDENTITY` = `1` | the Microsoft Store build fails unless all three `AKRON_STORE_*` values are set (implied on a build server) |

Both workflows stop at once when the tag is not `v` + package.json's version, so a tag made before the
version bump can never build (or upload) the previous version's installers under the new name. The app's
own workflow never publishes: the receiver takes only a checksum list signed by the release key, which
stays on the maintainers' machine, so its release job only leaves a `release-bundle-<tag>` artifact for the
publish script, and `mirror-latest.yml` verifies that signature (and exact file membership) with the key
pinned in `electron/release-key.js` before anything is copied to GitHub Releases.

## What stays the owner's

Buying the Apple Developer Program and a Windows signing service or certificate, creating the GPG
release key, and adding the secrets above. The code never needs a value in the repository.
