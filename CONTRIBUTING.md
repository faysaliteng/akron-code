# Contributing to Akron Code

Thank you for helping improve **Akron Code**!

## Response times

- **Issues and pull requests:** we aim to give a first reply within **48 hours** — a fix, a question, a label or a plan. Weekends and public holidays can add a day.
- **Security reports:** faster — we aim to acknowledge a private report within **24 hours** and keep you updated until it is fixed. Please never open a public issue for a vulnerability; follow [SECURITY.md](SECURITY.md) instead.
- If you have not heard back within these times, add a comment to the issue to bring it back to the top of our list.

Use the issue templates (bug report or feature request); they ask for what we need to reproduce a problem the first time. The [docs](https://akroncode.dev/docs/) and its [troubleshooting page](https://akroncode.dev/docs/troubleshooting) answer many questions straight away.

## Development Setup

```bash
git clone https://github.com/faysaliteng/akron-code.git
cd akron-code
npm ci
npm run tauri:dev # run the app (needs Rust; the README says what else)
```

## Required Quality & Security Gates

Before opening a pull request, every change must pass:

1. **Syntax / JSX Static Check:**
   ```bash
   npm run typecheck
   ```
2. **Production Bundle + Zero Source Maps Audit:**
   ```bash
   npm run build
   node test/cross-platform-audit.test.js
   ```
3. **Full Test Suite:**
   ```bash
   for f in test/*.test.js; do node "$f" || exit 1; done
   ```
4. **Brand Seal Check:**
   ```bash
   npm run brand:check
   ```

## Coding & Architecture Guidelines

- Keep main-process secrets, filesystem tools, SQLite DB (`electron/session-db.js`), and sandbox enforcement in the back end (`electron/`, a Node process), behind the IPC handlers in `electron/main.js` and `electron/preload.js`. The window itself is a Rust shell (`src-tauri/`).
- Never embed external CDN scripts for core IDE, Mermaid, or Markmap rendering (`100%` offline capability).
- Preserve cross-platform compatibility across **macOS**, **Windows 11/10 (`x64` & `arm64`)**, and **Linux**.
- Keep all tests passing with real assertions — never weaken test gates or ship `.map` source maps in packaged builds.
