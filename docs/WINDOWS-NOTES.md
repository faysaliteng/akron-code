# Windows notes (item 70: no empty squares, no freezes, a light build)

Owner's report (2 Dec 2026, Akron Code 1.7.25 on a 64 GB Core i9 PC): empty squares in the UI, a freeze about once a minute, hangs now and then, and a heavy build. This note covers what changed on branch `wt/item-70` (5 Dec 2026) and what still needs a real Windows check. The icon font is being replaced with SVG icons separately (item 46w); that is the main cause of the empty squares and is not covered here.

## 1. Light Windows build

**Before:** every package shipped all of `vendor/runtimes`: the agent CLIs plus Node, Git and Python.

**Now:** the Windows package ships Node, Git and Python and **none of the agent CLIs**:

- `package.json` `build`: the `vendor/runtimes` entry left the shared `extraResources` list, because electron-builder adds a platform's list to the shared one and never takes anything away (checked in `app-builder-lib/out/fileMatcher.js` `getFileMatchers`). `mac` and `linux` each copy the whole folder. `win` copies it with `filter: ["node/**/*", "git/**/*", "python/**/*"]`, plus `build/runtimes-on-demand.json` saved as `runtimes/ON_DEMAND.json`.
- Node stays because the Gemini, Kimi and Copilot CLIs and the language servers need it. Git stays because Windows has none (worktrees, checkpoints, Review). Python stays for the docx/pptx/xlsx/pdf skills.
- `predist:win` no longer runs `vendor-runtimes.js`. The CI job (`.github/workflows/build-desktop.yml`) skips it when `matrix.platform == win`.
- `electron/runtimes.js` reads `ON_DEMAND.json`. Those CLIs are handled like Cursor Agent: the background pass (`updateAll`, 20 s after launch and every 6 h) **does not** download them. Without this, the light build would have downloaded about 1.9 GB 20 seconds after the first launch. Each CLI installs:
  - the first time it is used (`cli-runner.js`: a chat notice reads "Installing Claude Code (first use, about 400 MB). This happens once…"), or at sign-in (`ipc-oauth-models.js`), or
  - from **Settings → Runtimes & Updates**: the row reads "installs on first use", the button reads "Install (about N MB)", and the paragraph above says this is the light build.
- **Bug fixed along the way:** the first-use install never ran. A missing CLI resolves to its bare name (`bin: 'claude'`, `source: 'missing'`), but the check was `!resolved.bin`. It now checks `source === 'missing'`, and CLI kinds such as `codex`, `agy` and `google` are mapped to their runtime ids (before this, only provider ids were mapped).
- **Bug fixed:** `runtimes.js which()` did not try the PATHEXT extensions, so a user's own `claude.exe` or `gemini.cmd` on PATH was reported as "missing" on Windows.

**Size saved** (from `du` of the vendored folders on this Mac, 5 Dec 2026; the Windows binaries are about the same size):

| Left out of the Windows package | On disk |
|---|---|
| Codex 0.174.0 | 670 MB |
| Claude Code 2.1.337 | 400 MB |
| Antigravity CLI 1.5.25 | 256 MB |
| GitHub Copilot CLI 1.0.121 | 224 MB |
| Grok CLI 1.0.104 | 192 MB |
| Gemini CLI 0.72.0 | 96 MB |
| Kimi Code CLI 2.9.0 | 51 MB |
| **Total** | **about 1.89 GB unpacked** |

Still shipped: Node 123 MB, Git 150 MB, Python 281 MB (Mac sizes; portable Git for Windows is larger). The note of 2 Dec measured the runtimes at 2.4 GB of a 3.3 GB unpacked app and about 1 GB per installer, so the installer should come out roughly 0.7 to 0.8 GB smaller (about 40% of its size) and the installed app about 1.9 GB smaller. These are estimates. The lead's Windows build gives the real figures.

## 2. Empty squares besides the icon font

- **Fonts:** Segoe UI has no ✓ ✕ ⌘ ⏎ ⇧ arrows, box-drawing characters or emoji. Every UI font stack now ends with `'Segoe UI Symbol', 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', 'Noto Sans Symbols 2'` before the generic family: the CSS variables `--sans`, `--micro`, `--serif` and `--mono` in `src/styles/app-1-base.css`, and every stack `src/typography.js` writes (presets and custom fonts, through `withSymbolFallback`).
- **Key names:** a new helper, `platformKeys()` in `src/ide/shortcuts.js`, writes Mac-style labels the way this computer writes them: "⇧⌘D" becomes "Ctrl+Shift+D", "⌘⏎" becomes "Ctrl+Enter", "⌘-click" becomes "Ctrl-click", "⌥" becomes "Alt". Labels on a Mac are unchanged. It is used in the Question dock hint, the link-choice dialog and Settings row, the browser pane's expand title, the session-pane menu keys, the Build/Plan toggle title, the attach shortcut, `/quit`, `/ide` and `/keybindings` notes, and the tutorial (its "Cmd+" text now reads "Ctrl+" off the Mac).
- **Linux:** `App.jsx` set `data-platform="darwin"` on Linux, so Linux showed ⌘ labels. It now sets `linux`.
- Left as they are: arrow glyphs (↑ ↓ →) and "↵" (Segoe UI Symbol has them, and the font fallback covers them), plus decorative ─ characters in code comments.

## 3. Freezes: blocking main-process work fixed

| Where | What blocked | Now |
|---|---|---|
| Review pane (`autobot:gitDiffFiles`) | up to 5 `execFileSync('git' …)` calls back to back (4–6 s timeouts each), again on every tool-list change during a turn | `git.reviewDiffs()`: async `execFile`, overlapping calls for one folder share a run |
| Every Bash tool call (`agent-loop.js` → `checkpoints.js`) | a synchronous walk of up to 1,500 files (`statSync` each) plus a synchronous `git status -uall`, before **and** after the call | `captureWorkspaceStateAsync` / `snapshotWorkspaceChangesAsync`, same results |
| Doctor (`self-heal.js`): startup pass at 25 s, after a failed turn, manual runs | `spawnSync` of netstat, tasklist, `reg query`, and PowerShell `Get-CimInstance Win32_Process` (15 s timeout) | async `runProcess` |
| Doctor, **bug** | inside `createDoctor`, `deps.exec \|\| run` picked up the Doctor's own `run` (the name was shadowed), so on Windows the long-paths check re-ran every check, itself included, without end (manual "Diagnose & repair") | the process runner is now called `runProcess`; a test proves the check finishes |
| Housekeeping, 55 s after launch and daily (`worktree-limits.js`) | a synchronous size walk of every worker worktree (whole checkouts) and a synchronous `rmSync` of each removed one | async walk, 64 entries at a time; `fs.promises.rm` |
| Start-up, before the window (`gpu-safe.js`) | `reg query … /s` (up to 2.5 s) on every launch | adapter list kept in `userData/gpu-adapters.json`: the registry is read only on the first launch or when the file is a week old, and refreshed in the background 60 s after start |
| ffmpeg/ffprobe lookup (`media-gen.js`, at start-up and after each runtime update) | synchronous `where` with no time limit whenever the bundled package had no binary for this platform | 3 s limit; the result is kept for the session (a miss is kept for 10 min) |
| Settings → Computer Use status (`computer-win-linux.js`) | started PowerShell synchronously (3 s) on every open | checks that `System32\WindowsPowerShell\v1.0\powershell.exe` exists |
| Composer plugin badge, every 60 s (`plugins.js`) | rebuilt the merged catalog (curated plus thousands of registry entries) on every call | rebuilt only when the registry list changes |

Fixed earlier, as part of the same item: session-database checkpoints write in the background (`session-db.js`, item 70 (h)), and the CLI command line fits Windows' limit (`cli-argv-fit.js`, item 70 (d)).

### Still synchronous (not changed here; candidates if the stall monitor points at them)

- **Computer Use on Windows** (`computer-win-linux.js runPS`): every click, keypress and screenshot starts PowerShell with `spawnSync`, about 0.3–1 s each, with the window frozen during each one. Making it async means changing the whole `computer.js` API (it is synchronous). This affects Computer Use only.
- `housekeeping.js` `sizeOf` and `pruneOlderThan` over Akron's own data folders (small; they run once a day).
- `duet-review.js buildDuetBundle` still uses the synchronous `gitDiffFiles` (only on an explicit second-opinion review).
- The scheduler lease file (every 10 s) and the Automations tick (every 30 s) read and write small JSON files synchronously: milliseconds each, but slower under Defender.

## 4. Tests

- `test/windows-light.test.js` (10 tests): the package config, checked with electron-builder's own `FileMatcher` on a fake vendor folder; packaging scripts and CI; on-demand behaviour in `runtimes.js` (light versus full build, `updateAll` downloads nothing); Windows `which` with PATHEXT; first-use detection and the notice; Settings labels; `platformKeys`; a check that the patched views have no Mac-only key labels left; the font fallbacks.
- `test/windows-light-freezes.test.js` (9 tests): async Review diffs match the sync ones, and overlapping calls share one run; async Bash snapshots match the sync ones; Doctor process calls are async and the long-paths check finishes; the GPU adapter cache; the ffmpeg lookup is time-limited and remembered; the PowerShell probe checks a file; the plugin catalog is reused; the worktree size walk is async.
- `test/edit-line-count.test.js`: one source assertion updated for the async IPC handler.

## 5. Needs a real Windows check (the lead's build)

1. The installer and installed sizes compared with 1.7.25: does `resources/runtimes` hold only `node`, `git`, `python` and `ON_DEMAND.json`?
2. A fresh install: Settings → Runtimes & Updates shows "installs on first use" and "Install (about N MB)". The first Claude or Codex chat shows the install notice, the CLI installs into `%APPDATA%\Akron Code\runtimes\…`, and the turn goes on. Signing in to a provider installs its CLI first.
3. Offline first use: the chat says the CLI could not be installed and points to Settings (no ENOENT).
4. A user's own `claude.exe` on PATH is listed as "from PATH" and used.
5. No empty squares in chat, Settings, Review or the tutorial (✓ ✕ arrows, emoji); shortcut labels read Ctrl/Shift/Alt.
6. The stall monitor, 30 idle minutes and 30 busy ones, with nothing over 200 ms: open Review during a turn with many Bash calls, wait through the 25 s Doctor pass and the 55 s housekeeping pass, and run Diagnose & repair → all checks (the long-paths check must finish).
7. Second launch: start-up does not call `reg query` (`gpu-adapters.json` exists in userData).
