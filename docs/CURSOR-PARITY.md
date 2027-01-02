# Cursor parity checklist

Written 11 Dec 2026. This compares Akron Code with Cursor's feature set as it stood in late 2026. It is the "written parity list" that ROADMAP-10 Phase 5 asks for ("a daily Cursor user can switch for a week without missing a feature").

Each row was checked against this repository: the evidence column names files (and functions where useful) that were opened or grepped while writing this. "Done" means the code exists in the repo. It does not mean the feature has passed the owner's 5 hand-test rounds in the installed app. Those results are kept in `docs/PRODUCTION-READY.md` and `docs/test-rounds/`.

Status words:

- **Done**: built, and the code is in the repo.
- **Partial**: some of it exists, but there is a real gap compared with Cursor.
- **Missing**: not built.
- **Won't do**: left out on purpose.

## Summary

| Status | Count |
|---|---|
| Done | 74 |
| Partial | 2 |
| Missing | 0 |
| Won't do | 1 |
| **Total rows** | **77** |

---

## 1. Editor AI (Tab and inline edit)

| Feature | Status | Note | Evidence |
|---|---|---|---|
| Tab autocomplete (fill-in-the-middle) | Done | Uses the provider's native FIM format where it has one (DeepSeek, Mistral/Codestral, Ollama), and verified FIM token templates for other servers. Has a cache, debounce, and cancels the old request on each new keystroke. | `electron/ide/fim.js` (`createFimPipeline`, `completeOnce`), `src/ide/monacoSetup.js` (`registerInlineCompletionsProvider`) |
| Multi-line completions | Done | A block mode allows up to 8 lines. A completion is dropped if it unbalances brackets or repeats the lines that follow. | `electron/ide/fim.js` (`completionMode`, `postProcess`, `maxTokensBlock`, `maxLines`) |
| Next-edit prediction (jump and apply) | Done | An arrow in the gutter marks the predicted line. Tab jumps there and shows the edit as ghost text, Tab again applies it, Esc dismisses it. | `electron/ide/ai-inline.js` (`predictNextEdit`), `src/ide/nextEditGhost.js` (`createNextEditController`) |
| Cmd-K inline edit | Done | Edits the selection from a prompt and shows an inline diff to accept or reject. The edit applies to the file Cmd-K was started in, even after a tab switch. | `src/ide/MonacoPane.jsx` (`openCmdK`), `src/ide/InlineEditWidget.jsx` (`buildInlineDiffLines`), `electron/ide/ai-inline.js` (`runInlineEdit`) |
| Tab settings (per language, provider) | Done | Tab can be turned off per language. Provider order: local Ollama first, then a cloud row with native FIM, then the fast tier. | `electron/ide/fim.js` (`isLanguageDisabled`, `sanitizeFimConfig`), `src/ide/FimSettingsButton.jsx` |
| Terminal Cmd-K (plain English to a shell command) | Done | Cmd/Ctrl-K in a terminal (or the sparkles button) opens a prompt box. One cheap helper-lane call turns the request into one command for that shell and OS, using the folder and the last command with its output (credential-looking lines removed). The command is shown, editable, with a warning when it can delete data; Enter types it at the prompt and never runs it. Inside a dev container or WSL it writes Linux commands. | `src/ide/TerminalCmdK.jsx`, `src/ide/TerminalPanel.jsx` (`openCmdK`), `electron/ide/terminal-cmdk.js` (`ide:terminalSuggest`), `test/terminal-cmdk.test.js` |

## 2. Chat and agent

| Feature | Status | Note | Evidence |
|---|---|---|---|
| Agent mode (multi-step, tools) | Done | Full tool loop with file, shell, search, web, sub-agent and MCP tools. | `electron/agent-loop.js`, `electron/tools.js` |
| Ask mode (read-only) | Done | Plan mode is read-only. ⇧Tab switches between Build and Plan. | `electron/permissions.js` (`MODES`, `decide`), `src/components/chat/InputBarView.jsx` (`togglePlan`) |
| Manual mode (approve each step) | Done | The `manual` permission mode puts up an Allow card for each tool call. | `electron/permissions.js`, `electron/perm-gate.js`, `src/components/PermissionDock.jsx` |
| Plan mode with plan approval | Done | The agent proposes a plan and the user approves it before any edits. There are also editable spec files. | `electron/tools.js` (`ExitPlanMode`), `src/components/chat/SpecsPane.jsx` |
| Custom modes / custom agents | Done | Sub-agent definitions are read from disk. Built-in and custom agents can be picked with `@agent`. | `electron/agentdefs.js`, `src/components/chat/InputBarView.jsx` (`BUILTIN_MENTION_AGENTS`) |
| Custom slash commands | Done | Reads `.claude/commands/**/*.md`, so `db/migrate.md` becomes `/db:migrate`. | `electron/commands.js` |
| Image input | Done | Images can be attached, pasted from the clipboard, and sent to API and CLI models. | `src/components/chat/InputBarView.jsx` (`akron:clipboard-image`), `electron/ctx-image-items.js`, `electron/cli-images.js` |
| Voice input | Done | Live dictation, answers read aloud and a voice loop, on the user's computer; the OS voice reads languages the natural voices do not have. | `electron/voice/`, `src/live-voice/`, `src/voice.js` |
| Queued messages | Done | Messages typed while the agent works wait in a queue for that chat. | `src/components/MessageQueueTray.jsx` |
| To-do list | Done | The agent keeps a structured task list during a run. | `electron/tools.js` (`TodoWrite`) |
| Context compaction | Done | A long chat is summarised so the turn stays inside the context window. | `electron/compact-digest.js`, `electron/compaction-archive.js` |
| Search and resume past chats | Done | Full-text search over old sessions, with "Resume in a new chat". | `electron/session-search.js`, `electron/session-db.js` |

## 3. Context: indexing, mentions, rules, memory, MCP

| Feature | Status | Note | Evidence |
|---|---|---|---|
| Codebase indexing | Done | Chunks code by syntax scope in about 12 languages. Builds incrementally from a Merkle tree, with optional dense embeddings. | `electron/ide/codebase-index.js`, `electron/ide/ast-chunker.js`, `electron/ide/embedder.js` |
| Semantic search for the agent | Done | Hybrid symbol, BM25 and vector search, merged with reciprocal rank fusion. | `electron/tools.js` (`CodebaseSearch`) |
| @files | Done | `@` opens a picker of the mention kinds, agents, folders and files. Sent mentions show as chips with an icon. | `src/components/chat/mentionList.mjs` (`buildMentionItems`), `src/components/chat/InputBarView.jsx`, `src/components/chat/MentionChips.jsx`, `electron/ipc/ipc-features.js` (`autobot:listWorkspaceFiles`) |
| @folders | Done | Folders are offered in the `@` list (`@src/components/`). The turn gets a tree of the folder (up to 160 entries, 3 levels) and the first lines of its README, manifest and entry files, capped at 6,000 characters. Paths outside the project (also through a symlink) and credential files and folders are refused. | `electron/ipc/ipc-features.js` (`listWorkspaceFiles` with `dirs`), `electron/turn-mentions.js` (`folderContext`) |
| @docs (indexed library docs) | Done | Add a docs URL in Settings › Memory & Notebooks › Docs or with "+ Add docs" in the `@` list. Akron crawls the pages under that path: it obeys robots.txt (and its Crawl-delay), sends one request at a time with a delay, follows no query strings, and stops at 150 pages (500 at most) or 30 MB. Chunks split at headings go into a local SQLite FTS5 index with the code index's sparse vectors. `@docs:<name>` attaches the best passages for the message. Network & Privacy has a "Docs indexing" switch. A crawl that was running when Akron quit carries on from where it stopped, shortly after the next start or when its `@docs:` is used. Cloud metadata addresses are refused, by URL and by DNS answer, and a public docs host that later resolves to a private address stops the crawl; redirects must stay on the same site. | `electron/docs-index.js`, `electron/net-policy.js` (`docsIndexing`), `src/components/settings/DocsIndexCard.jsx`, `src/components/chat/AddDocsDialog.jsx` |
| @web | Done | `@web <text>` runs the WebSearch tool before the model answers and attaches its results, capped at 4,500 characters. It obeys the Web search switch in Network & Privacy. | `electron/turn-mentions.js` (`webContext`), `electron/mention-tokens.js` (`webQuery`), `electron/tools/web-search.js` |
| @git (commits, branches, diffs) | Done | `@git:diff` attaches the working changes, `@git:log` the recent commits, `@git:<sha>` one commit, and `@git:branch:<name>` a branch compared with HEAD. The `@git:` list shows recent commits and branches. Diffs are capped, credential files are left out and secret values are redacted. | `electron/turn-mentions.js` (`gitContext`, `gitPicker`), `electron/ide/scm.js` (`filterDiffForModel`) |
| @past chats | Done | `@chat:` lists recent chats and searches them by their words. The turn gets a short summary of the chat: its first request, the local compaction digest and its last answer, capped at 3,000 characters. | `electron/turn-mentions.js` (`chatContext`, `chatPicker`), `electron/session-search.js`, `electron/compact-digest.js` |
| Project rules: AGENTS.md / CLAUDE.md | Done | Loaded every turn, from the global level down through parent folders to the project and local files. | `electron/memory.js` (`FILENAMES`, `loadMemoryText`), `electron/agent-loop.js` (`<project_memory>`) |
| `.cursor/rules` (`.mdc`, attached by file glob) | Done | `.cursor/rules/**/*.mdc` and Akron's own `.akron/rules/**/*.md` are read live on every turn. `alwaysApply` rules are always attached. `globs` rules are attached when the message, its mentions or the IDE's active file name a matching file, or when the agent reads or edits one during the turn. `description`-only rules are listed for the agent to read, and `@rule:<name>` attaches any rule. Rule folders in subfolders (a monorepo's `packages/web/.cursor/rules`) apply to the files under that subfolder: their globs are read relative to it and their `alwaysApply` rules attach when the turn touches a file there (up to 30 such folders, 5 levels deep, dependency folders skipped). Each rule is capped at 6,000 characters and all rules together at 16,000. Import & Migrate no longer copies `.mdc` rules into AGENTS.md. `.cursorrules` is still imported once. | `electron/live-rules.js`, `electron/agent-loop.js` (7c, `turnRuleTracker`), `electron/importer.js` |
| Memories | Done | Long-term memory is sorted into categories and deduplicated. There is also a memory store per project. | `electron/memory.js`, `electron/memory-curator.js`, `electron/project-context.js`, `electron/tools.js` (`memory_add`) |
| Notepads | Done | The Notepads panel (Workspace in the sidebar) keeps markdown notes for the open project and global ones for every project: make, rename, edit (saves as you type, with a preview), delete and search by name and text. They are stored under Akron's data folder (`notepads/global`, `notepads/projects/<folder hash>`), never in the project. `@notepad:<name>` attaches one to a message (this project's first, then the global one; capped at 8,000 characters) and the `@` list has a Notepads drill-down. The agent reads them with the read-only NotepadRead tool (list, search, read in pages). | `electron/notepads.js`, `electron/ipc/ipc-notepads.js`, `src/components/notepads/NotepadsPage.jsx`, `electron/turn-mentions.js` (`notepad`), `electron/mention-tokens.js`, `src/components/chat/mentionList.mjs`, `electron/tools.js` (`NotepadRead`), `test/notepads.test.js` |
| MCP servers | Done | stdio, SSE and HTTP transports, OAuth 2.1 sign-in, and a registry browser. | `electron/mcp.js`, `electron/mcpoauth.js`, `electron/mcpregistry.js` |
| Import Cursor setup | Done | Imports MCP servers from `~/.cursor/mcp.json`, plus Cursor rules. | `electron/importer.js` |

## 4. Safety, review and privacy

| Feature | Status | Note | Evidence |
|---|---|---|---|
| Auto-run / YOLO with allow and deny lists | Done | Rules are checked deny first, then ask, then allow. Bypass mode exists. In `auto` mode, risky calls go to a small classifier model before running. | `electron/permissions.js` (`decide`, `denyMatch`), `electron/auto-review.js` |
| Sandboxed commands | Done | Seatbelt on macOS, bwrap on Linux, a policy on Windows, with the network turned off. | `electron/os-sandbox.js` (`buildSeatbeltProfile`), `electron/win-sandbox.js` |
| Checkpoints and restore | Done | Files are snapshotted before each edit, and the chat can rewind to any turn. | `electron/checkpoints.js`, `electron/preload.js` (`rewind`), `src/components/chat/WorkspaceViews.jsx` |
| Review of multi-file changes (per hunk) | Done | The Agent Changes panel accepts or rejects each hunk. | `src/ide/AgentChangesPanel.jsx` |
| Reviewer agent on the diff | Done | A second model reviews the diff before the turn ends. | `electron/review-gate.js`, `electron/duet-review.js` |
| Linter / fix-lint loop | Done | Runs the project's typecheck and lint on the changed files before the turn ends. LSP diagnostics are checked after each edit. The Problems panel has "Fix" and "Fix all". | `electron/verify-gate.js`, `electron/ide/edit-guard.js` (`collectPostEditDiagnostics`), `src/ide/ProblemsPanel.jsx` |
| Privacy mode | Done | The connections Akron itself makes are listed, each optional one with an on/off switch. A Local-only switch blocks the rest. Akron has no telemetry. | `electron/net-policy.js`, `src/components/settings/NetworkPrivacyCard.jsx` |

## 5. Agents at scale

| Feature | Status | Note | Evidence |
|---|---|---|---|
| Background agents (cloud) | Partial | Background jobs and agents can run locally or in a daemon. Turns can run on the user's own SSH host or Akron remote server. Akron has no hosted cloud VMs. | `electron/bg.js`, `electron/daemon.js`, `electron/remote-turn.js`, `electron/environments.js` |
| Several agents in parallel, each in its own worktree | Done | Spare worktrees are kept ready for Swarm workers. A safe merge-back stops if there is a conflict. | `electron/worktree-pool.js`, `electron/worktree-merge.js`, `electron/swarm.js`, `src/components/worktrees/WorktreeActions.jsx` |
| Same task on several models (best-of-N) | Done | Runs 2 to 4 models, each in its own worktree. Tests run in each worktree, then a judge model from another vendor picks the winner. | `electron/best-of-n.js` |
| Board of all running agents | Done | Mission Control shows every chat, team and background agent with its state and cost. | `src/components/MissionControlPane.jsx` |
| Web and mobile agents | Partial | There is a phone and web remote control over an encrypted relay. It drives the desktop and does not run in the cloud. The App Store and Play Store apps are waiting on the owner (PRODUCTION-READY items 9 and 9a). | `website/app/relay.js`, `mobile/` |
| CLI agent | Done | Multi-turn REPL and headless `-p` mode. | `bin/akron.js`, `electron/cli/index.js` |
| Hooks | Done | The same ten lifecycle events as Claude Code. | `electron/hooks.js` |

## 6. Git and pull requests

| Feature | Status | Note | Evidence |
|---|---|---|---|
| Source control panel | Done | Stage, diff, commit, branches. | `src/ide/GitPanel.jsx`, `src/ide/scm/`, `electron/ide/scm.js` |
| Commit message generation | Done | A button in the Git panel generates the message. | `electron/ide/ai-inline.js` (`generateCommitMessage`), `src/ide/GitPanel.jsx` (`genCommitMsg`), `electron/preload.js` (`ideScmCommitMessage`) |
| Merge-conflict resolution | Done | A three-way merge editor (Current, Incoming, Both) with "Resolve All with Agent". | `src/ide/scm/MergeEditor.jsx`, `src/ide/scm/merge-core.mjs` (`buildAgentConflictPrompt`) |
| BugBot (automatic PR review) | Done | Reviews pull requests when they open or change, and on `@akron` or `/review` comments. Two ways in: the self-hosted webhook on the daemon (needs a reachable port and a secret), or, with no port opened, Settings › Git › BugBot: akroncode.dev gives a per-user webhook URL and secret, checks GitHub's signature, drops replays (delivery id), caps size (1 MB) and rate (60 a minute per hook, 200 waiting), and hands each event to the user's signed-in Akron over the relay, sealed to that computer's X25519 key; the queue holds only ciphertext, events wait up to 24 h while Akron is offline, and acknowledged ones keep only an empty replay mark. The review runs on the user's computer (read-only agent in an isolated worktree of the matching repository folder) and is posted as a comment through the Git account; the website never runs agent work. The card shows connected, last event and events waiting. No GitHub App (the App-manifest flow) yet: the webhook is added by hand. | `electron/remote-server.js` (`/webhooks/github`, `runIsolatedWebhookReview`), `electron/bugbot-relay.js`, `src/components/settings/BugBotRelayCard.jsx`, `website/app/lib/ghrelay.js`, `website/app/routes/github-relay.js`, `website/app/relay.js` (`toHost`, `gh-ack`), `test/bugbot-relay.test.js`, `website/app/test/github-relay.test.mjs` |
| PR loop (fix CI failures and review comments, then merge) | Done | Ran against real GitHub on 11 Dec (2/2 rounds, `docs/test-rounds/pr-loop-1.8.3.md`): failing check → agent fix pushed → green → review comment addressed → merged. Waits on notes from people after the last commit, skips checks that never ran (billing, no runner) and merges only the head it saw green. | `electron/git-flow.js` (`prStatus`, `prFeedback`, `pendingNotes`, `mergePr`), `src/utils/issuePrompt.js` (`prLoopNext`) |
| Review someone else's PR (list, check out, diff, post review) | Done | Lists open PRs (GitHub) and merge requests (GitLab), checks one out into its own worktree without touching the current checkout, shows its files in the Review pane with line comments, and posts Approve, Request changes or Comment. No `gh` CLI fallback yet: it needs a signed-in Git account. | `electron/pr-review.js`, `src/components/chat/PrReviewList.jsx`, `src/components/CodeReviewPane.jsx` |

## 7. Terminal, debugger, tests, notebooks

| Feature | Status | Note | Evidence |
|---|---|---|---|
| Agent runs commands and sees the output | Done | The agent can read every terminal tab's recent output and the exit codes of finished commands through the IdeState tool. | `electron/tools.js` (`Bash`, `IdeState`), `src/ide/TerminalPanel.jsx` (`recentCommandsRef`) |
| Integrated terminal | Done | Shell profiles (WSL is one on Windows), split panes, search, exit-status badges from OSC 133, renamable tabs. | `src/ide/TerminalPanel.jsx`, `electron/ide/pty.js`, `electron/ide/shell-integration.js` |
| Persistent terminal sessions and tab colours | Done | IDE shells run in a detached host (`pty-host.js`, bundled Node) and survive an app restart; the next start reattaches them with their last output. Orphans end after 12 h, the host exits when empty, and with "Keep terminals running after quit" off everything ends at quit. Right-click a tab for a colour; names and colours are kept. | `electron/ide/pty-host.js`, `electron/ide/pty-host-client.js`, `electron/ide/pty.js` (`createPtyAsync`, `restorePersistent`), `src/ide/TerminalPanel.jsx` |
| Debugger | Done | DAP adapters for JS/TS, Python, Go, Rust/C/C++ and Java. Breakpoints, stack, variables, watches, hover. | `electron/ide/dap-adapters.js`, `electron/ide/dap-session.js`, `src/ide/debug/` |
| Agent controls the debugger (set breakpoints, step, evaluate) | Done | The IdeDebug tool sets and clears breakpoints (shown in the gutter), continues, pauses, steps over/in/out (waiting for the next pause), evaluates, and reads the live stack and variables. Control actions go through the normal permission check. | `electron/ide/agent-debug.js` (`runDebug`), `electron/tools.js` (`IdeDebug`), `electron/ide/dap-session.js` (`currentSession`) |
| List of running processes for the agent | Done | The IdeProcesses tool lists what runs under each IDE terminal tab (pid, run time, CPU, memory). | `electron/ide/agent-debug.js` (`listProcesses`), `electron/tools.js` (`IdeProcesses`) |
| Test running (inline gutters) | Done | Supports vitest, jest, pytest, go test, cargo test, node:test and mocha, with results in the gutter. | `electron/ide/test-runner.js`, `src/ide/tests/` |
| Notebooks | Done | `.ipynb` kernels for Python and Node, with inline charts. | `src/ide/NotebookPane.jsx`, `electron/ide/notebook-runner.js` |

## 8. Editor platform

| Feature | Status | Note | Evidence |
|---|---|---|---|
| Language servers | Done | 40+ servers are defined. Where Akron can, it installs a missing one with its usual package manager the first time a file of its language is opened. TypeScript, Pyright, HTML/CSS/JSON, shell script and YAML are in the package on Windows, Linux and Intel Macs, and are fetched on first need on Apple-chip Macs. PHP (Intelephense) is fetched from its maker through npm the first time a PHP file is opened, because its licence forbids passing it on. The native servers (rust-analyzer, clangd, jdtls, gopls and others) are not in the package. | `electron/ide/lsp-registry.js` (`bundledLspBinDir`), `electron/parts.json`, `scripts/vendor-lsp.js` |
| VS Code extensions and marketplace | Won't do | Dropped on purpose (decided 1 Dec 2026). Akron loads only the declarative parts of an extension (color themes, TextMate grammars, icon themes, snippets, language configs) from Open VSX, `.vsix` files or local VS Code/Cursor installs. It has no VS Code extension host. | `electron/ide-extensions.js`, `electron/ide-contributions.js`, `docs/ROADMAP-10.md` Phase 5 |
| Themes (including from VS Code/Cursor) | Done | Color and icon themes can come from local VS Code/Cursor installs, `.vsix` files or Open VSX. | `electron/ide-extensions.js`, `src/ide/ThemesPanel.jsx`, `src/ide/extensions/themeConvert.js` |
| Keybindings: custom, and imported from VS Code | Done | Settings → Shortcuts lists every rebindable command: record a new chord, conflicts are marked, reset one or all. The map is saved in `keybindings.json` under Akron's data folder, read by the app, IDE, Monaco editor, terminal and menu handlers, and synced by settings sync. "Import VS Code keybindings" maps the commands Akron has and lists the rest (and two-step chords); a `-command` removal entry removes that command's shortcut in Akron too when it names no key or the key the command has (Cmd and Ctrl count as the same key, for a file from the other platform). | `src/ide/keybindings.js`, `src/components/settings/ShortcutsEditor.jsx`, `electron/keybindings.js`, `src/ide/editorKeys.js`, `test/keybindings.test.js` |
| Settings import from VS Code | Done | Besides font, tab size, word wrap, line numbers and minimap: the color theme (closest Akron theme), cursor style and blinking, render whitespace, rulers, format on save, auto save, `files.exclude` (file tree) and `search.exclude` (project search), and the terminal's font, cursor and default profile. Values already changed in Akron are kept; every setting Akron has no place for is listed. Settings → Appearance → Code editor and terminal edits the same values. | `electron/importer.js` (`VSCODE_EDITOR_KEYS`), `src/utils/vscodePrefsImport.js` (`applyVsCodePrefs`), `src/editorPrefs.js`, `src/components/settings/EditorBehaviourCard.jsx` |
| Remote SSH | Done | The file tree, editor and agent tools work on an SSH host. Host keys are checked against known_hosts. | `electron/environments.js`, `electron/ssh-hosts.js`, `electron/ide/ipc.js` (`dispatchIde`) |
| Dev containers | Done | `.devcontainer/devcontainer.json` or `.devcontainer.json` is detected and "Reopen in Container" builds and starts it with the user's Docker or Podman (image, Dockerfile or compose; forwardPorts; workspace mounted). The container becomes the environment: the agent's shell and the IDE terminals run inside it through `exec`, and it can be picked per chat in the chat's environment picker and the sidebar's Run elsewhere. Every lifecycle command in the spec's order (string, array and object forms): `initializeCommand` on this computer before create, `onCreateCommand` / `updateContentCommand` / `postCreateCommand` once per container, `postStartCommand` on start, `postAttachCommand` on every attach. `containerEnv`, `remoteEnv` (with `${containerEnv:VAR}`), `remoteUser`, `workspaceFolder` / `workspaceMount`, `init` / `privileged` / `capAdd` / `securityOpt`. Features: OCI features (ghcr.io and any registry with anonymous pulls, digest-verified, cached) and local ones, dependsOn / installsAfter / overrideFeatureInstallOrder, built into a derived image from a generated Dockerfile that runs each install.sh with its options, cached by hash; their runtime needs and entrypoints reach `docker run`. Clear errors when no Docker is installed or running. Not yet: features on Docker Compose dev containers, private registries. | `electron/devcontainer.js`, `electron/devcontainer-features.js`, `electron/exec-env.js`, `src/components/settings/ExecEnvCards.jsx`, `src/components/chat/EnvExecRows.jsx`, `test/devcontainer.test.js`, `test/devcontainer-lifecycle.test.js`, `test/env-picker-exec.test.js` |
| WSL | Done | On Windows, an installed WSL distro can be the environment: the agent's shell and the IDE terminals run through `wsl.exe -d <distro> --cd`, with `C:\` and `/mnt/c` paths translated both ways. Listed in Settings when WSL exists, and pickable per chat in the chat's environment picker and the sidebar's Run elsewhere. | `electron/wsl-env.js`, `electron/exec-env.js`, `src/utils/envSwitch.js`, `test/wsl-env.test.js`, `test/env-picker-exec.test.js` |
| Settings sync | Done | Opt-in sync of settings, keybindings, skills and custom commands (never keys or secrets) through the user's Akron account. End-to-end encrypted with a passphrase-derived key (scrypt + AES-256-GCM): akroncode.dev stores only ciphertext. Last writer wins per section, with a note when two computers changed the same one. Behind the `settingsSync` switch in the network policy. | `electron/settings-sync.js`, `src/components/settings/SettingsSyncCard.jsx`, `website/app/routes/settings-sync.js`, `website/app/migrations/016_settings_sync.sql` |
| Browser tool and live preview | Done | Built-in browser tools for the agent, element inspect with "Send to Agent", and a live preview pane. | `electron/browser.js`, `electron/tools/browser-executors.js`, `src/ide/preview/LivePreviewPane.jsx` |

## 9. Models, usage and teams

| Feature | Status | Note | Evidence |
|---|---|---|---|
| Model picker with your own API keys | Done | Keys are stored per endpoint, with a live key/quota status dot. Existing Claude, ChatGPT, Gemini and Grok subscriptions can be used. | `src/components/chat/ModelPickerPopover.jsx`, `electron/providerstatus.js`, `electron/provider-oauth.js` |
| Auto model selection | Done | Picks a model per task and live-tests the strongest models on each account. | `electron/model-autopick.js`, `electron/task-router.js` |
| Usage and cost display | Done | Token chip, subscription plan usage, usage history. | `src/components/chat/TokenUsageChip.jsx`, `src/components/chat/PlanUsageCard.jsx`, `electron/usage-history.js` |
| Team admin (SSO, shared rules, team usage) | Done | Built in 1.8.0: SAML sign-in, SCIM provisioning, organisation policies enforced in the app, shared org skills, plugins and automations, and CyberHunt verification. Tested end to end in 1.8.3 (92/92) against independent IdPs (samlify; Entra- and Okta-shaped responses), with SCIM as Okta and Entra send it and the policy enforced in the desktop app on every request path. That round fixed 8 bugs, including desktop sign-in when SSO is required. SOC 2 / ISO audits are deferred by the owner (they need a company and a budget). | `docs/test-rounds/team-admin-1.8.3.md`, `website/app/lib/saml.js`, `website/app/lib/scim.js`, `electron/org-policy.js` (`assertProviderAllowed`, `cliPolicy`), `electron/license.js` (`startLink`) |

## 10. Integrations

| Feature | Status | Note | Evidence |
|---|---|---|---|
| GitHub | Done | Issues, PR status and feedback, merge, comment triggers, signed-in Git accounts, and polling for new events. | `electron/git-flow.js`, `electron/event-triggers.js`, `electron/git-accounts.js` |
| Slack | Done | Mention @Akron in a channel or use the slash command: Akron runs the task and replies in the thread (slash commands get a 3 s acknowledgement, then the answer). Mentions sent while Akron was closed are picked up on the next start. Needs Akron running (or Akron Server). | `electron/slack-reply.js`, `electron/net-policy.js` |
| Linear | Done | Assign an issue to Akron: it runs the task on a branch, opens or links the pull request and comments on the issue; an interrupted run leaves a comment naming the branch. Needs Akron running (or Akron Server). | `electron/linear-agent.js`, `electron/net-policy.js` |

---

## Biggest gaps

1. **Hosted background agents.** Cursor runs agents on its own cloud VMs, started from the web, Slack or Linear. Akron needs the user's own SSH host or Akron Server; Slack thread replies and Linear assignment already work through the user's own Akron.
2. **A GitHub App for BugBot.** BugBot works through akroncode.dev with no open port, using a per-user webhook added by hand; the one-click GitHub App (App-manifest flow) is not built yet.

Built on 11 Dec 2026, each still needing its hand rounds: terminal persistence, agent debugger control, the running-process list, reviewing other people's PRs (Phase 5); Notepads (@notepad) and BugBot through the akroncode.dev relay; the richer @-mentions (@folders, @git, @past chats, @web, @docs, @rule) and live `.cursor/rules`; Terminal Cmd-K, custom keybindings with VS Code import, the fuller VS Code settings import, dev containers, WSL environments and settings sync. SSO, SCIM, org policies and shared org items were built in 1.8.0 (ROADMAP-10 Phase 10).
