# Akron Code `v1.6.9` on Windows 11 & 10 (`x64` & `ARM64`)

> **Install:** get Akron Code from the [Microsoft Store](https://apps.microsoft.com/detail/9PHLPQRTBXDP). Since 24 December 2026 no `.exe` is offered for download any more.

> **This page describes version 1.6.9**, which was built on Electron, and stays here as a record. Since 1.9.1 the app is a Rust program (Tauri): `npm run tauri:build` and then `npm run tauri:msix` make the package for the Microsoft Store, `.github/workflows/rust-release.yml` shows every step, and the [system requirements](SYSTEM-REQUIREMENTS.md) say what it needs.

Akron Code ships native **NSIS Setup installers** (`AkronCode-1.6.9-win-setup-x64.exe` and `AkronCode-1.6.9-win-setup-arm64.exe`) and a **Portable executable** (`AkronCode-1.6.9-win-portable-x64.exe`), plus zero-`node-gyp` PowerShell/C# Per-Monitor DPI v2 `user32.dll` + `SendInput` Unicode + `UIAutomationClient` Windows Computer Use 2.0 with live Emerald HUD & `Stop (Esc)` pill.

---

## 1. Installers, Electron Fuses & Windows Verification

| Artifact / Check | Verified Result |
|---|---|
| Windows x64 & ARM64 Packaging (`electron-builder --win nsis --x64 --arm64`, `portable --x64`) | Built `AkronCode-1.6.9-win-setup-x64.exe`, `AkronCode-1.6.9-win-setup-arm64.exe`, `AkronCode-1.6.9-win-portable-x64.exe` |
| Electron Security Fuses & ASAR Brand Seal (`scripts/harden-fuses.js`, `electron/brand-guard.js`) | `RunAsNode=0`, `OnlyLoadAppFromAsar=1`, `EnableEmbeddedAsarIntegrityValidation=1`, plus CI extracted-ASAR `verifyBrandIntegrity()` on Windows |
| Live Windows 11 ARM64 VM Verification (`v1.6.9`) | Silent NSIS `/S` install (`FileVersion 1.6.9`), `COLD_BOOT_OK` (`15` checked files, `0` console errors), standalone `%LOCALAPPDATA%\AkronLogic\Akron Browser Bot\akron-browser-bot.crx`, native `CopyFromScreen` / `UIAutomationClient` check, and live GUI window launch |
| Stdio Broken-Pipe Hardening (`electron/main.js`) | `EPIPE` / `ERR_STREAM_DESTROYED` guards on `process.stdout` / `process.stderr` + `uncaughtException` prevent GUI launch console crashes |
| SwoopDive on Windows (`electron/computer-win-linux.js`, `electron/computer-hud.js`) | Per-Monitor DPI v2 (`SetProcessDpiAwarenessContext(-4)`), `SendInput` Unicode (`KEYEVENTF_UNICODE`) + OEM key chords, 60Hz cubic glide, `winAppMenu` UIAutomation, Emerald HUD + `Stop (Esc)` pill, and `desktopCapturer` fallback |

---

## 2. Windows-Native Runtime Architecture

- **Shell & PTY (`electron/os-sandbox.js`, `electron/ide/ipc.js`):** Tool shell execution uses PowerShell (`powershell.exe -NoProfile -NonInteractive`) cleanly (no `/bin/zsh` assumption), paired with bundled ConPTY `node-pty` binaries for both `win32-x64` and `win32-arm64`.
- **Portable AES-256-GCM Secret Store (`electron/secretstore.js`):** OAuth tokens, provider API keys, and environment credentials persist encrypted in `~/.autobot/secrets.json` (`%USERPROFILE%\.autobot\secrets.json`) across Windows/macOS/Linux without relying on legacy DPAPI profile migration.
- **Native Windows Notifications (`electron/notifications.js`):** Renders Windows Toast XML payloads with unpacked PNG/ICO app artwork and registered `com.akronbot.app` AppUserModelID.
- **Bundled Native Tools (`electron/runtimes.js`):** Resolves `win32` x64/arm64 binaries for `@vscode/ripgrep`, FFmpeg, SQLite WASM (`sql-wasm.wasm`), `pdf-lib`, `docx`, `xlsx`, and `pptxgenjs` offline.

---

## 3. Standalone `Akron Browser Bot` Extension on Windows

On first launch (and from **Settings → Browser Extension**), Akron Code automatically:

1. Syncs the unpacked MV3 bundle + deterministic RSA-2048 signed **`akron-browser-bot.crx`** into `%LOCALAPPDATA%\AkronLogic\Akron Browser Bot\`.
2. Writes `HKCU\Software\{Google\Chrome|BraveSoftware\Brave-Browser|Microsoft\Edge}\Extensions\gbjcokihhhpgdhmhlgbchfanhaoaoegh` pointing to the local `.crx` package.
3. Exposes **1-Click Launch Browser with Extension Pre-Loaded** (`--load-extension`) wired over the `:8766` local WebSocket bridge (`127.0.0.1:8766`).

---

## 4. Building Windows Installers from Source

```bash
npm ci
npm run dist:win                          # x64 NSIS Setup + Portable .exe
npx electron-builder --win nsis --arm64   # ARM64 NSIS Setup
```

> **Note:** Installers are currently unsigned (no EV Authenticode certificate configured in local dev), so Windows SmartScreen may prompt **"More info → Run anyway"** on first run.
