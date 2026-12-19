# Security Policy

## Reporting a Vulnerability

AkronLogic takes the security of **Akron Code** seriously. If you discover a security vulnerability in Akron Code, its Electron main process, execution sandbox, SSH/Remote transport, or Browser Bot bridge, please do **not** open a public GitHub issue with exploit details.

- Report vulnerabilities privately via GitHub Security Advisories or contact **security@akroncode.dev** (the same address is published at https://akroncode.dev/.well-known/security.txt and https://akroncode.dev/security.html).
- Include steps to reproduce, affected version (`Settings › About`), OS/architecture, and any proof-of-concept patch or logs (redacting API keys and tokens).
- **Response time:** we aim to acknowledge a security report within 24 hours (faster than the 48-hour target for ordinary issues) and to keep you informed until it is fixed.

## Hardening Controls Built into Akron Code

- **Electron Fuses**: Packaged builds enforce `RunAsNode=0`, `EnableNodeOptionsEnvironmentVariable=0`, `EnableNodeCliInspectArguments=0`, `EnableCookieEncryption=1`, `EnableEmbeddedAsarIntegrityValidation=1`, and `OnlyLoadAppFromAsar=1`.
- **Cryptographic Brand Seal**: `electron/brand-seal.json` + `electron/brand-guard.js` validate official branding and core extension integrity at runtime (`node scripts/seal-brand.js` / `npm run brand:check`).
- **Secret Store**: Provider API keys, OAuth/SSH/remote tokens, push-channel tokens, device keys and the phone pairing secret live in the main-process secret store (`electron/secretstore.js`: AES-256-GCM with the app's own key, DPAPI-wrapped on Windows, or the OS keychain where the build can use it without prompting), not in plain JSON files. Keys found in older plain files are moved once, checked by reading back before the plain copy is removed (`electron/secret-fields.js`, `electron/secret-migration.js`). Logs, diagnostics bundles and Report a Problem text are scrubbed of known key shapes (`electron/secret-scrub.js`). The permission modes are reviewed in `docs/PERMISSION-MODEL.md`.
- **OS-Level Sandbox & Policy Engine**: `electron/sandbox.js` + `electron/os-sandbox.js` inspect chained/wrapped shell subcommands (`canonicalizeShellCommand`) and support macOS Seatbelt, Linux `bwrap`, and Windows PowerShell policies.
- **Private Spill Files**: Tool outputs spilled to disk under `~/.autobot/spills/` are written with `0o600` file permissions and auto-pruned after 7 days.
