<p align="center">
  <img src="docs/assets/icon.png" alt="Akron Code Logo" width="88" height="88" />
</p>

<h1 align="center">Akron Code</h1>

<p align="center">
  <strong>by <a href="https://akronlogic.com">Akronlogic.com</a></strong><br />
  <em>One desktop coding agent for all your AI subscriptions — Claude, Cursor, Gemini / Antigravity, Codex, Grok, Kimi, Copilot and Z.ai — with parallel Swarm workers, a built-in IDE with git, a debugger and an advanced terminal, your real browser, a terminal and a media studio.</em>
</p>

<p align="center">
  <a href="https://akroncode.dev/download">
    <img src="https://img.shields.io/badge/Release-latest-10b981?style=for-the-badge" alt="Latest release" />
  </a>
  <a href="https://akroncode.dev/download">
    <img src="https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows%20%7C%20Linux-111827?style=for-the-badge" alt="macOS Windows Linux" />
  </a>
  <a href="./test">
    <img src="https://img.shields.io/badge/Verified-310%2B%20Tests%20%C2%B7%2070%2F70%20Evals-059669?style=for-the-badge" alt="Verified Tests and Evals" />
  </a>
  <a href="./SECURITY.md">
    <img src="https://img.shields.io/badge/Security-Native%20CLI%20OAuth%20%2B%20Sealed%20Files-059669?style=for-the-badge" alt="Security Hardened" />
  </a>
  <a href="./LICENSE.md">
    <img src="https://img.shields.io/badge/License-Akron%20Open%20Ecosystem-334155?style=for-the-badge" alt="License" />
  </a>
</p>

<p align="center">
  <a href="#quickstart"><strong>Quickstart</strong></a> ·
  <a href="#whats-new-in-170">What's new</a> ·
  <a href="#akron-code-vs-claude-code">vs Claude Code</a> ·
  <a href="#feature-tour">Feature tour</a> ·
  <a href="#supported-runtimes--apis">Runtimes &amp; APIs</a> ·
  <a href="#build-from-source">Build from source</a> ·
  <a href="#security--privacy">Security</a>
</p>

<p align="center">
  <img src="docs/screenshots/v170-agent-hero.gif" alt="Pick any model from your subscriptions, and the agent edits code and runs the tests" width="900" />
</p>

---

## Why Akron Code

Most AI coding tools tie you to one vendor, one quota and one window. Akron Code runs the **official CLIs of the subscriptions you already pay for** — `claude`, `codex`, `agy` / `gemini`, `grok`, `kimi`, `copilot` — side by side in one app, and adds what none of them have alone:

- **Every subscription in one place.** Pick any model from Claude Max, Antigravity, ChatGPT / Codex, Grok, Kimi, Z.ai or Copilot per chat, or let **Auto** route each prompt to the right tier.
- **Failover across providers.** An orchestrator pool moves to the next model when one is rate-limited or out of credit — and skips the whole account until it recovers.
- **Swarm.** A supervisor splits a task, runs workers **in parallel in isolated git worktrees**, reviews and merges. It works with subscription CLIs too, and each worker can be given only the tools it needs.
- **A full workbench.** Monaco IDE, real terminal (node-pty + xterm), browser pane with dev-server detection, artifacts preview, Mission Control, MCP connectors, skills, automations, and an Images &amp; Video studio.
- **No token scraping, no header spoofing.** Subscriptions run through each vendor's own CLI and sign-in.

---

## What's new in 1.7.0

What 1.7.0 brought is below; every release since is in the [changelog](./CHANGELOG.md), newest first.

**Speed.** A plain "hi" on Claude or Gemini answers in ~3–5 s (was 12 s – 2 min): sign-in checks are cached and parallel, CLI turns end on the model's final answer, MCP servers start only when your message names them, and warm CLI workers stay ready for 10 minutes.

**More subscriptions.**
- **Cursor** joins Claude, Codex, Antigravity / Gemini, Grok, Kimi, Copilot and Z.ai — through Cursor's official `cursor-agent` CLI and your Cursor sign-in.
- **A plain name and a small icon** for every provider and model; signed-out providers are greyed out and never auto-picked.
- **Build | Plan** switch next to the composer (⇧Tab), and Auto / Orchestrator / Swarm routing in the model picker (List, Cards or Grid).

**Claude-app parity.** Split view, side chat (⌘;), the Environment panel (machine, folder, branch, Remote Control, context, connectors, outputs, changes with **Create PR**, background tasks), the agent's plan as a quiet list under its reply, summary & next steps, session status labels, an account menu, keep-awake per session, and a compact panel while Computer Use works.

**Never lose a chat.** Auto-compacted history stays on disk with no cap, shows above the summary, and comes back with **Restore to chat**; Retry works after compaction; copy or drag any image or file from an earlier message into a new one.

**IDE — the editor half, rebuilt.**
- **Language servers for 49 languages** from one registry (TypeScript, Python, Go, Rust, C/C++, Java, C#, PHP, Ruby, Swift, Kotlin, Vue, Svelte, Terraform, Zig, Elixir, Haskell, Scala, Dart, R, Julia, Nim, CMake, protobuf and more): completion, hover, go to definition, references, outline, formatting, rename and live diagnostics. Where Akron can, it installs a server you do not have the first time you open a file of its language.
- **Debugger (DAP):** breakpoints, call stack, variables and watch, hover values and an evaluate console for Node/TypeScript (js-debug), Python (debugpy), Go (delve), Rust/C/C++ (CodeLLDB) and Java (java-debug), driven by `.vscode/launch.json`.
- **Tab completion + next edit:** fill-in-the-middle completions from a local Ollama code model or a fast cloud tier (cached, cancelled on the next keystroke, bracket-checked), then **Tab** jumps to the next place that needs the same change.
- **Source control:** side-by-side or inline diffs, a **3-way merge** resolver (Accept Current / Incoming / Both / **Resolve with Agent**), and ✨ AI commit messages and PR summaries (secrets and `.env` files are never sent).
- **Live Preview** of your dev server next to the code, with device widths, console and network errors, and **Inspect → Send to Agent** (selector, styles, React component and source).
- **Terminal:** shell profiles for every OS (zsh, bash, fish, nu, PowerShell, cmd, Git Bash, WSL), split panes, search, and shell integration — every command gets a ✓/✗ badge with exit code and time, and a failed one has **Fix Error with Agent**. **Inline test gutters** for vitest, jest, pytest, go test and cargo test, with **Fix Failing Test**.
- **Never unfinished:** if a provider runs out of quota mid-reply, the next model finishes the same reply from where it stopped.
- **Network & Privacy:** the connections Akron itself makes are listed in Settings, each optional one with a switch, plus a Local-only mode. No telemetry.
- **Akron account:** sign in once with your [akroncode.dev](https://akroncode.dev) account (free forever with every feature; Pro, $10 a month or $96 a year, adds Akron's hosted decision maker) and stay signed in until you sign out. **Auto mode** can ask akroncode.dev which of your models should answer — the first 1,200 characters of the message, never stored; your own routing key takes priority, and it can be switched off.
- **The agent sees the IDE:** terminal output, failed commands with exit codes, and the debugger's paused line, call stack and variables — ask "what error did I just get?" and it answers from your screen. File paths in the terminal are clickable; Node/TypeScript debugging installs with one click.
- **Themes:** Akron, Tokyo Night, Dracula, GitHub and One Dark colour themes, and Akron's own colourful file icons. Akron is extended with its own **Plugins** and **Skills**, not VS Code extensions.
- **Git accounts** for GitHub, GitLab, Gitea / Forgejo / Codeberg or any host — Pull, Push, Sync, Publish, Clone. **Remote SSH / VPS** workspaces with host-key checking (keys only, passwords are never stored).
- Offline **codebase search**: BM25 + vectors fused with RRF, embeddings from a local Ollama model or the cloud.

**Composer.** A **magic wand** rewrites a rough prompt into a clear one (cheap frontier models only, with Undo); **+ → Plugins** has on/off switches, Reconnect and Manage; **+ → Add files or photos** (`⌘U`) replaces the separate paperclip; hover any image in the chat for a larger preview.

**Panes like the Claude app.** Move any side pane to the **left, right, top or bottom**, **Expand** it (`⇧⌘\`) and **Show session** again, or **Open in new window**. The browser has device viewports (Responsive, Mobile 375×812, Tablet 768×1024, 1024×768, 1280×800).

**Safe by default.** A **Security & Audit** drawer shows every tool call, outbound domain, secret redaction and quarantined prompt-injection attempt; Swarm's **Team & Routing board** shows each subtask's tier, model, tokens and cost, with per-task overrides and automatic re-routing when a worker fails. **Akron Doctor** checks and repairs the install on macOS, Windows and Linux, and any settings section can be reset (with backup and restore).

**Images & video that tell the truth.** **Check all models** tests every saved key and model before you generate — Verified, Key rejected (with the provider's reason), Not on this key, or Needs API key. Retired Google models (Imagen, Veo) switch to the newest one your key can use.

**Agents can use everything.** The **Akron Browser Bot** drives your real Chrome / Brave / Edge from every model (subscription CLIs included) and shows "Akron is working here" on the tab. **158 connectors** start a real MCP server (Docker, GitHub, Playwright, Postgres, …); the rest are shown as not available instead of pretending.

**Everywhere.** The whole UI is translated into বাংলা, Español, Français, Deutsch, हिन्दी, 简体中文 and العربية. In 1.7.0 all CLIs shipped inside the app on macOS, Windows and Linux; today each one comes from its maker the first time you use it, and is kept up to date.

Full list: [CHANGELOG.md](./CHANGELOG.md).

---

## How Akron Code compares

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/compare-dark.svg">
    <img alt="Radar chart comparing Akron Code, Cursor, GitHub Copilot, Windsurf and Claude Code across eight areas" src="docs/screenshots/compare-light.svg" width="100%">
  </picture>
</p>

| | Akron Code 1.8 | Cursor | GitHub Copilot | Windsurf | Antigravity | Claude Code | Codex |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| Many model vendors in one app | ✅ | ✅ | ✅ | ✅ | ◐ | — | — |
| Uses the subscriptions you already pay for (Claude, ChatGPT, Gemini, Grok, Copilot, Cursor) | ✅ via official CLIs | — | — | — | — | Claude only | ChatGPT only |
| Free-tier routing across 1,575 models on 97 platforms | ✅ | — | — | — | — | — | — |
| Parallel agents in git worktrees | ✅ cross-vendor Swarm | ✅ | ✅ | ◐ | ✅ | ✅ sub-agents | ✅ |
| Drives **your real browser** (logged-in tabs) | ✅ Browser Bot | ◐ | ◐ | ◐ | ◐ | ◐ Chrome extension | — |
| Desktop computer use + local VMs | ✅ Akron Desktop | — | — | — | — | ◐ | — |
| 1M-token context, all-day sessions | ✅ compacts at 60%, every compacted turn saved word for word | ◐ | ◐ | ◐ | ✅ | ✅ | ◐ |
| Plain, readable answers | ✅ since 1.8.5 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| VS Code extensions | — (Akron Plugins and Skills instead) | ✅ | ✅ | ✅ | ✅ | n/a | n/a |
| Tab completion | ◐ any FIM model, not yet benchmarked | ✅ best in class | ✅ | ✅ | ✅ | — | — |
| Team admin (SAML, SCIM, org policy) | ✅ tested 92/92 | ✅ | ✅ | ✅ | ◐ | ✅ | ✅ |
| Signed, notarised builds | ✅ since 1.9.1 (Windows through the Microsoft Store) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Image, video and document studios | ✅ | — | — | — | — | — | — |
| Offline dictation, local models (Ollama, LM Studio) | ✅ | ◐ | ◐ | ◐ | — | — | ◐ |

✅ yes · ◐ partly · — no. Our own hands-on assessment, re-rated 12 December 2026 after testing 1.8.7; these products move fast, so open an issue if something here is out of date.

**Where Akron leads:** one app for every model you already pay for, agents that drive your real browser and desktop, day-long sessions that never lose a compacted turn, and built-in studios.
**Where others lead:** Cursor, Copilot, Windsurf and Antigravity run VS Code extensions; Cursor's Tab runs on a model trained for that one job. Akron's Tab uses the FIM model you choose, not yet benchmarked against theirs.

**Measured on 1.8.7** (MacBook, Claude Code provider): a one-sentence question costs 7,408 input tokens (24,898 before 1.8.7); Opus 5.5, Fable 5.2 and Sonnet 5.5 run with a 1,000,000-token window; first answer 2–3 s warm.

## Akron Code vs Claude Code

Both run the same Claude models. Akron Code adds the multi-provider layer around them.

| | Claude Code | Akron Code |
|---|---|---|
| Models | Claude | Claude **+** Cursor, Gemini / Antigravity, Codex, Grok, Kimi, Z.ai, Copilot, local (Ollama, LM Studio, FreeLLMAPI) |
| Uses your existing subscriptions | Claude | All of the above, through their official CLIs |
| Provider failover | — | Orchestrator pool, account-wide credit cooldown |
| Parallel agents | Sub-agents | **Swarm**: supervisor + parallel workers in git worktrees, per-worker tool scopes, Mission Control |
| Plan mode | ✓ | ✓ (also for every subscription CLI) |
| IDE / terminal / browser in the app | — | Monaco IDE with git accounts, a DAP debugger, a PTY terminal with shell profiles, browser pane, and your real browser via the Akron Browser Bot |
| Media | — | Images &amp; Video studio (Gemini, Imagen, Veo, GPT-Image, Sora, Grok, Flux) |
| Commits without asking | Never | Never (Swarm auto-commit is opt-in) |

Where Claude Code is still ahead: it keeps its process for as long as the session is open. Akron keeps one per chat for Claude Code, Antigravity and Codex, for up to an hour without use, and starts the other CLIs per message, so the very first reply in a while costs a few seconds more.

---

## Quickstart

### 1. Download

On Windows, get Akron Code from the [**Microsoft Store**](https://apps.microsoft.com/detail/9PHLPQRTBXDP). For macOS and Linux, get the build from the [**download page**](https://akroncode.dev/download) and check it against `SHA256SUMS.txt`:

| OS | File |
|---|---|
| macOS (Apple Silicon) | `AkronCode-<version>-arm64.dmg` or `.zip` |
| macOS (Intel) | `AkronCode-<version>-x64.dmg` or `.zip` |
| Windows 10 / 11 (x64 and ARM64) | [Get it from Microsoft Store](https://apps.microsoft.com/detail/9PHLPQRTBXDP) |
| Linux x64 | `AkronCode-<version>-linux-x86_64.AppImage` · `AkronCode-<version>-linux-x64.tar.gz` |
| Linux ARM64 | `AkronCode-<version>-linux-arm64.AppImage` · `AkronCode-<version>-linux-arm64.tar.gz` |

The AppImage brings its own WebKitGTK and GTK. The `.tar.gz` needs WebKitGTK 4.1 and GTK 3 from your system (on Ubuntu and Debian: `libwebkit2gtk-4.1-0`, `libgtk-3-0` and `libayatana-appindicator3-1`).

#### System requirements

Measured on a real Mac, not guessed: the installed app takes 241 MB (Apple chip), and its open window about 430 MB of memory; with a chat of 2,000 messages and a project of 50,000 files open it was 1.3 GB. Each agent CLI adds roughly 150 to 250 MB while it works, and 50 to 610 MB on the disk the first time you use it (2.4 GB for all eight). Method and every reading are in [docs/SYSTEM-REQUIREMENTS.md](docs/SYSTEM-REQUIREMENTS.md).

| | Minimum | Recommended |
|---|---|---|
| Memory | 8 GB | 16 GB or more |
| Free disk | 6 GB to install, then 2 GB free | 10 GB or more |
| Processor | 64-bit, 4 cores | 8 cores or more |
| macOS | macOS 13.3 Ventura or later, Apple chip or Intel | latest |
| Windows | 10 or 11, x64 or ARM64 | 11 |
| Linux | 64-bit glibc, x64 or ARM64 (Ubuntu 22.04+, Debian 12+, Fedora 38+) | current LTS |
| Phone (Akron Remote) | Android 7.0 or iOS 15 | current |

If your computer has less memory, free disk or fewer processor cores than the minimum, Akron says so once, a few seconds after it opens, and still runs. On a macOS older than 13.3 it does not start: it says so and offers 1.8.70, the last version for those Macs (it needs an Apple chip). Local models (Ollama, LM Studio) need much more; see their own requirements.

### 2. First launch

- **macOS:** nothing to do. From 1.9.1 on the app is signed with an Apple Developer ID and checked by Apple (notarized), so it opens like any other app. It does not ask for your login password: Akron keeps its secrets encrypted in a file of its own. Grant **Screen Recording** and **Accessibility** once in System Settings if you use SwoopDive.
- **Windows:** nothing to do. The Microsoft Store version is signed by Microsoft and updates through the Store.
- **Linux:** `chmod +x AkronCode-*.AppImage && ./AkronCode-*.AppImage` (or extract the `.tar.gz` and run `bin/akron-code` in the unpacked folder; keep `bin` and `lib` together). No keyring prompt is needed.
  If the AppImage says `error loading libfuse.so.2` (Kali, Ubuntu 22.04+ ship without it), either install it (`sudo apt install libfuse2`, or `libfuse2t64` on Ubuntu 24.04), run it with `--appimage-extract-and-run`, or use the `.tar.gz`, which needs no FUSE.

### 3. Sign in

Open **Settings → Models &amp; Accounts** and press **Sign in / Reconnect** on each subscription — it runs the vendor's own login (`claude auth login`, `codex login`, `agy` / `gemini`, `grok login`, `kimi login`, `copilot`, `cursor-agent login`). API keys (DeepSeek, Z.ai, OpenAI-compatible routers, media APIs) go in the same screen and are stored encrypted.

---

## Feature tour

### Every subscription, one agent

Pick any model from Claude Max, Cursor, ChatGPT / Codex, Antigravity / Gemini, Grok, Kimi, Copilot or Z.ai — or let **Auto** route each prompt. The agent edits your project, runs the tests and shows exactly what changed.

<p align="center"><img src="docs/screenshots/v170-agent-hero.gif" alt="Model picker, then the agent adds an endpoint and runs the tests" width="880" /></p>

### Swarm: parallel workers, one result

Turn on **Swarm** and a supervisor splits the task across parallel workers in isolated git worktrees, then merges and verifies. **Mission Control** shows every worker live.

<p align="center"><img src="docs/screenshots/v170-swarm-mission-control.gif" alt="Swarm Mission Control running two workers in parallel" width="880" /></p>

### A real IDE: git, diffs, a powerful terminal and themes

Explorer, Monaco tabs, inline diffs with Accept / Reject Hunk, Source Control with Pull / Push / Sync / Publish / PR, Clone from any git host, a DAP debugger, and a PTY terminal with shell profiles for every OS and split panes. The agent stays docked beside the code.

<p align="center"><img src="docs/screenshots/v171-ide-source-control.png" alt="Source Control in the Akron IDE: branch, Pull / Push / Sync / PR, a changed README.md and its side-by-side diff" width="880" /></p>

<p align="center"><img src="docs/screenshots/v171-ide-terminal.png" alt="The Akron IDE terminal with its shell profiles menu (zsh, bash, sh, Split terminal) and Akron's colourful file icons in the Explorer" width="880" /></p>

Clone from GitHub, GitLab, Gitea / Forgejo / Codeberg, any HTTPS git host or a local path — in the IDE or straight into a chat with **Clone…**:

![Clone a repository from any git host](docs/screenshots/v170-clone-any-git-host.png)

### Your real browser, from any model

The **Akron Browser Bot** extension lets every model — subscription CLIs included — open pages, read them, click, fill forms and take screenshots in your own Chrome, Brave or Edge. The tab shows "Akron is working here" while it does.

<p align="center"><img src="docs/screenshots/v1747-browser-bot.gif" alt="Asked to use the Akron Browser Bot, the agent opens Hacker News in the user's browser and answers with the top three stories, each with its points, comment count and links, and says it read only the titles and points" width="880" /></p>

### A better prompt in one click, plugins one click away

The **magic wand** next to + rewrites a rough prompt into a clear one with a cheap frontier model (DeepSeek V4.1, Gemini 3 Flash, up to Claude Sonnet 5), with Undo. **+ → Plugins** lists your plugins and connectors with on/off switches, Reconnect for any that need it, and Manage plugins.

<p align="center"><img src="docs/screenshots/v170-composer-wand-plugins.gif" alt="The + menu, the Plugins panel with switches and Reconnect, then the magic wand rewriting a draft prompt" width="880" /></p>

### Panes where you want them

Move the session pane to the left, right, top or bottom, expand it (`⇧⌘\`), or open it in its own window, as in the Claude app. Hover an image in the chat for a larger preview.

<p align="center"><img src="docs/screenshots/v170-pane-docking.gif" alt="The pane layout menu moving the Environment pane to the bottom, then the left, then back to the right" width="880" /></p>

### The session at a glance

The Environment panel (as in the Claude app): where the agent works, the git branch, Remote Control, context use, connectors, outputs, changes with **Create PR**, and background tasks.

<p align="center"><img src="docs/screenshots/v170-environment-panel.png" alt="Environment panel" width="420" /></p>

### One-click sign-ins and self-updating CLIs

Every provider signs in with its own CLI. The official `claude`, `codex`, `agy` / `gemini`, `grok`, `kimi`, `copilot`, `cursor-agent` and `opencode` CLIs are in no package: each one installs from its maker the first time you use it and then updates itself.

![Sign-ins](docs/screenshots/v170-accounts-signin.png)

![Runtimes and updates](docs/screenshots/v170-runtimes-updates.png)

### Images &amp; Video studio

Images (Gemini 2.5 Flash Image, Imagen 3, GPT-Image-1, Grok, Flux) and 720p / 1080p video (Veo 2, Sora, Grok, Wan 2.1), saved to `~/.autobot/media-library`, with upscale, resize and background removal. Errors from a provider are shown as they are — never replaced by a fake placeholder.

![Images and Video Studio](docs/screenshots/images-video-studio-dark.png)

### MCP connectors, skills and plugins

158 connectors with a real MCP server — hosted (GitHub, Linear, Notion, Sentry, Stripe, …) or local (Docker, Playwright, Postgres, filesystem, git, …) — stdio, SSE and Streamable HTTP with OAuth 2.1; curated packs such as **REA** (263 reverse-engineering tools); 13 built-in skills; custom tools.

![MCP connectors and skills](docs/screenshots/mcp-plugins-ide-dark.png)

### Guardrails and automation

- **Permission modes:** Auto, Manual (ask), Accept edits, Plan, Bypass — plan mode is a real phase machine with an approval card.
- **OS sandbox and loop guard:** a command of Akron's own tools that would wipe a whole disk, the computer or your home folder runs only after you have said yes three times; the same holds for Claude Code when it asks Akron before a command, while the other agent CLIs run commands under their own rules. Akron's file tools do not open your SSH private keys, `~/.netrc` or the saved sign-ins of AWS, the GitHub CLI and Docker, and its shell refuses a command that names a usual SSH key or the AWS credentials file. Repeated identical tool calls trip a circuit breaker.
- **Automations:** cron / interval / file-watch scheduler with lease locking, and resumable workflow pipelines.
- **Offline:** live voice typing and answers read aloud on your own computer (each needs one download of its model), and a document studio for PDF, LaTeX, DOCX, XLSX, PPTX and ZIP with no Python needed.

---

## Core architecture

```mermaid
flowchart TB
  UI["Renderer: React 18, Monaco IDE, xterm.js, Media Studio, Mission Control"]
  IPC["Rust shell (Tauri) and the back end in a process of its own (sealed files)"]
  Router["Task and model router (cli-runner.js, task-router.js, secretstore.js)"]
  CLIs["Official CLIs: Claude Code, Codex, Gemini, Grok, Kimi, Cursor (app data runtimes folder)"]
  APIs["Direct provider APIs (Anthropic, OpenAI-compatible, DeepSeek, Z.ai and more)"]
  Swarm["Swarm orchestrator (swarm.js, isolated git worktrees, checkpoints)"]
  Tools["Tool runtime: 140+ tools, OS sandbox, loop guard, SwoopDive, Browser Bot"]
  MCP["MCP clients and connectors (stdio, SSE, Streamable HTTP, OAuth 2.1, Docker)"]
  Git["Git accounts: GitHub, GitLab, Gitea, any host (push, pull, clone, PRs)"]
  Heal["Self-heal and settings reset (checks, repairs, per-section reset)"]

  UI <--> IPC
  IPC --> Router
  IPC --> Swarm
  IPC --> Tools
  IPC --> Git
  IPC --> Heal
  Router -->|"CLI subprocess (NDJSON stream)"| CLIs
  Router -->|"API keys, OpenAI-compatible"| APIs
  Swarm --> CLIs
  Tools --> MCP
```

- **Runtimes:** the agent CLIs are downloaded from their makers on first use, into the app's data folder. Git, Python, Node.js, the video tools and the core language servers are inside the packages for Windows, Linux and Macs with an Intel chip; on a Mac with an Apple chip they are fetched into the data folder the first time something needs them. The signed app bundle is never modified. Updates are checked against the official vendor feeds, and the previous version is kept for one-click rollback.
- **Subscription sign-in** spawns the official CLI as a child process and turns its JSON stream into the chat. API keys are encrypted at rest (AES-256-GCM, see [Security & privacy](#security--privacy)).

---

## Supported runtimes &amp; APIs

| Category | Provider | How it connects | Notes |
|---|---|---|---|
| Subscription CLI | **Claude Code** | Official `claude` CLI + `claude auth login` | Opus, Sonnet, Haiku — `1M` context |
| Subscription CLI | **Antigravity / Gemini** | Official `agy` (or `gemini`) CLI | Gemini models, plus Claude via Antigravity |
| Subscription CLI | **Codex** | Official `codex` CLI + `codex login` | GPT-5.x and Codex models |
| Subscription CLI | **Grok** | Official `grok` CLI + `grok login` | Grok 4.x, 1M–2M context |
| Subscription CLI | **Kimi Code** | Official `kimi` CLI | Kimi K3 / K3.1 Pro |
| Subscription CLI | **GitHub Copilot** | Official `copilot` CLI (ACP) | Copilot models |
| Subscription CLI | **Cursor** | Official `cursor-agent` CLI + `cursor-agent login` (installed on first use) | Cursor Auto, Composer and the models your plan includes |
| Coding plan | **Z.ai GLM** | `api.z.ai` coding endpoint | GLM-5.x |
| API key | **DeepSeek, OpenAI-compatible routers** | HTTPS, key stored encrypted | Also powers **Auto** routing |
| Media API | Google, OpenAI, xAI, NVIDIA NIM, fal.ai, Replicate, Cloudflare | API keys in Settings | Images and video |
| Local | Ollama · LM Studio · vLLM · [FreeLLMAPI](./docs/FREELLMAPI-GUIDE.md) | Local OpenAI-compatible HTTP | Discovered automatically |

---

## Build from source

Requires **Node.js 22** with **npm**, and **Rust** (our own builds use 1.95.0) with what it needs to link programs: the Xcode Command Line Tools on macOS, the C++ build tools on Windows. On Linux, also the development packages of GTK 3 and WebKitGTK 4.1 (on Ubuntu and Debian: `build-essential file patchelf libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`).

```bash
git clone https://github.com/faysaliteng/akron-code.git
cd akron-code
npm install

npm run typecheck && npm run brand:check && npm run build
npm test && npm run eval:all

npm run tauri:dev            # run the app
```

Packages (build each OS on that OS — the shell, its Node.js and the native modules are per-platform):

```bash
npm run tauri:build         # macOS .app and .dmg
npm run tauri:build:win     # Windows installers (NSIS and MSI)
npm run tauri:msix          # Windows package for the Microsoft Store, after tauri:build:win
npm run tauri:build:linux   # Linux .deb and AppImage
```

These commands make test builds (on a Mac the app is then called "Akron Code (Rust test)"). Git, Python, Node.js with npm, FFmpeg and the language servers go into a package for Windows, Linux or an Intel Mac only when they were fetched before it: `node scripts/vendor-node.js`, `vendor-git.js`, `vendor-python.js`, `vendor-ffmpeg.js` and `vendor-lsp.js`. On a Mac with an Apple chip the app fetches them itself. More in [docs/RUST-PORT.md](./docs/RUST-PORT.md).

CI: [build-desktop.yml](./.github/workflows/build-desktop.yml) tests every push to `main` and every pull request. On a `v*` tag, [rust-release.yml](./.github/workflows/rust-release.yml) builds the packages for macOS (Apple silicon and Intel), Windows and Linux (x64 and ARM64 each), installs or unpacks them, starts them, and writes `SHA256SUMS.txt`. It publishes nothing: Apple's signature and the release itself are made on the maintainer's computer.

---

## Akron Server (your own VPS)

Run Akron headless on any VPS or cloud box with your own keys, then hand it work from the app and close the lid. The image is in [`docker/akron-server/`](./docker/akron-server/): Node 22, a non-root `akron` user, a healthcheck, and two volumes (`/data` for the server's own files, `/workspace` for repositories). No secret is baked in.

```bash
docker compose -f docker/akron-server/compose.yaml up -d --build
docker compose -f docker/akron-server/compose.yaml exec akron-server akron server pair --url https://akron.example.com
```

Paste the printed pairing string into **Settings → Environments → Your server**. The app checks the server key's fingerprint before it trusts the server (`akron server info` prints it again). From there:

- **Run on server**: the server button beside the message box sends the message (and the chat so far) to the server. The full agent loop runs there with the permissions you pick (read only, edit files, edit and run commands, with an optional list of allowed commands); it never gets screen, browser or secret-store tools. The result lands in the same chat when the Mac is next online, and the server sends a finish alert through your push channels.
- **Keys**: chosen API keys (and, if you like, your push channels) are sealed to the server's public key, so only that server can open them, and stored encrypted there (AES-256-GCM). They are never logged, and you can revoke each one from the app. Subscriptions stay on the Mac.
- **Automations**: pushed automations run on the server while the Mac is off. While the app is open the Mac runs them; a lease and per-slot claims make sure each time slot runs once, and server runs come back into the automation's history.
- **Chat sync** (opt-in): an append-only, end-to-end encrypted log per chat syncs through the server between your devices. Each device has its own key; the server stores only ciphertext and opaque ids. Titles follow the last writer.

| Setting | Default | What it does |
|---|---|---|
| `AKRON_SERVER_HOST` | `127.0.0.1` (`0.0.0.0` in the image) | Address the server listens on |
| `AKRON_SERVER_PORT` | `9478` | Port |
| `AKRON_SERVER_PUBLIC_URL` | | Address put into the pairing string (your TLS proxy's URL) |
| `AKRON_SERVER_MAX_STEPS` | `60` | Agent steps per submitted task (up to 1000; a task can ask for fewer) |
| `AKRON_SERVER_CONCURRENCY` | `2` | Tasks running at the same time |
| `AKRON_SERVER_VAULT_KEY_FILE` | | Keep the vault key outside the data volume (a Docker secret, 64 hex characters) |
| `AKRON_REMOTE_TOKEN` | made on first start | Use your own server token instead of the generated one |

The compose file publishes the port on the host's loopback only: put a TLS reverse proxy (Caddy, nginx) or an SSH tunnel in front. Every endpoint needs the server token (or, for the sync routes only, a per-device token), checked in constant time. Without Docker: `akron daemon start --foreground --host 127.0.0.1` on any machine with Node 22.

---

## Security &amp; privacy

- **Secrets:** API keys are encrypted at rest with AES-256-GCM in `~/.autobot/secrets.json` using a random per-install key (`~/.autobot/master.key`, mode `0600`). Builds signed with an Apple Developer ID can use the OS keychain instead (`AKRON_USE_SAFE_STORAGE=1`).
- **Your plans:** Akron Code starts each maker's own official program, signed in by you with your own account. It does not use the sign-in that program has saved for calls of its own and does not pass it on; it opens it only to delete it when you sign out. SwoopDive does not run on a Google Antigravity plan, because [Google does not allow that use](https://antigravity.google/docs/faq). Each maker's rules apply and can change, so check them before you rely on a plan.
- **Signed licenses:** akroncode.dev signs each license with Ed25519, bound to the device; the app verifies it with a built-in public key and enforces it in its back end, not in the page.
- **Sealed files:** `app.seal` in the packaged app lists every file of its back end with its checksum and is bound to the program; the app checks them when it starts and does not run changed ones.
- **Your repository:** agents never commit, push or rewrite history unless you ask; Swarm auto-commit is opt-in.
- **Honest errors:** when a provider rejects a request, you see its real error in the chat.

See [SECURITY.md](./SECURITY.md) to report a vulnerability.
