# Resume on Thursday (paused Sat 5 Dec 2026, about 21:00; updated Mon 7 Dec 12:00)

The owner paused all Akron Code work on 5 Dec at about 20:50 to keep the remaining Claude limit for another project (88% of the week used; the limit resets **Thursday 18:00**). Nothing runs in the background now: the every-20-minutes production-readiness job (`7ccaf431`) was cancelled. The owner's separate weekday 09:00 "rae-check-in" task was left as it was. Between the pause and 6 Dec 04:54 the owner asked for a few things (one installed copy, the black window, Spotlight, Akron Tiny); they are done or logged below and in the plan (items 113–115, "Owner's requests").

Read this file first, then `handoff.md`, then `docs/PRODUCTION-READY.md`.


## 0. Mac housekeeping done on 7 Dec (owner requests, after items 117 and 118)

- Mac free space 26 → 197 GB. Moved to MacSSD with links back at the old paths: `~/Parallels`, `~/akron-showcase/video`, `~/akron-evals`, `~/akron-demo-66` (the item 64 test project lives there now, so MacSSD must be plugged in for those rounds) and `~/akron-rec-92`.
- **OrbStack is uninstalled.** Docker Desktop is the only Docker, and its disk image is on MacSSD (`/Volumes/MacSSD/DockerDesktop`), so Docker also needs MacSSD. The item 10 cloud test box is the Docker container `akron-cloud-test` (`docker start akron-cloud-test`, ssh 127.0.0.1:2222). Backups: `/Volumes/MacSSD/orbstack-backup-2026-12-07/`.
- Root fixes shipped to GitHub: showcase capture scripts close Chrome cleanly (`scripts/showcase/chrome-close.mjs`); `test/lanes-db.test.js` removes its container with `-v` (it had leaked 21 GB of volumes); release install steps delete the old app instead of moving it to the Trash.
- The mock model and the local account server (port 8787) are stopped. Start them again before the VM or demo rounds (the VM's Akron signs out without the account server and its relay).
- The Windows 11 VM in Akron Desktop may still be running (5.5 GB); shut it down when no VM test is planned.
- A stuck macOS "Force Quit Applications" window was closed: `~/.local/bin/close-force-quit` presses its close button through accessibility.

## 1. What shipped before the pause

| What | State |
|---|---|
| **v1.7.57** | Live on akroncode.dev (published 20:37 on 5 Dec, 6 installers). Mirror run 47560719748. Website deployed 20:38 from a v1.7.57 tag worktree. |
| **v1.7.58** | Never released: its runner build (47562822903) stopped on the privacy test 46o (a home-folder path in this note). Fixed in commit `f9e13a00`. |
| **v1.7.59–1.7.61** | Released 5–6 Dec, replaced. 1.7.60: no keychain read on the main thread, Chromium on the mock keychain, old keychain record moved in the background; one Akron Code in Spotlight (builds in `release/*.noindex`, out of Launch Services). 1.7.61: no ~/Documents or ~/Downloads check at startup (Browser Bot Documents copy synced in the background). |
| **v1.7.62** | **LIVE** since 03:45 on 6 Dec (runner 47593702435, mirror 47599840248, site 03:45). Startup workspace repair looks only inside the projects folder. Installed in Applications 03:48; window drew within seconds, main thread not blocked (sampled). |
| Installed | `/Applications/Akron Code.app` = 1.7.62, the only Akron Code registered with Launch Services. Older copies are in the Trash (unregistered). Install the demo again from a build (`h46-install.sh`, now reads `release/mac-arm64.noindex`) before test rounds, and unregister/remove it afterwards. |
| Fixed bug | The black/missing window after an update: sampled main thread showed synchronous reads waiting on macOS prompts (keychain, then Documents twice). Fixed in 1.7.60–1.7.62. A Documents prompt may still appear after an update (background Browser Bot sync), but it no longer holds the window. |
| Item 115 (6 Dec, owner said "Yes, fix it now") | **v1.7.64 LIVE (6 Dec 06:58) and installed** fixes it: small talk anywhere in a chat → Akron Tiny with the last few messages, else (or when Tiny fails) the built-in reply, both 0 tokens; a model answer goes lean (about 250 tokens); Auto no longer classifies "hi" in a coding chat; a bare ok/sure/yes still does the work. Root cause found too: Tiny's Node path was only set when Settings › Akron Tiny was opened, so Tiny failed after every start. v1.7.63 tagged, never released. Real-Tiny rounds in `docs/test-rounds/item-115.md`; **5 hand rounds still to do** (computer-use access cards timed out while the owner was away). |
| v1.7.65 (6 Dec 10:16) LIVE and installed | Item 116: the Akron Desktop VM row shows only in a chat whose agent drives the VM (owner asked 08:41). This is now the installed version. |
| 7 Dec, items 117 and 118 (owner) | Both DONE. **117**: 1.7.66 live 08:44 (Agent ↔ IDE switch no longer rebuilds a view; `src/components/KeepAlive.jsx`); Windows 11 VM: 1.7.51 logged slow IPC up to 852 ms and main stalls up to 806 ms on switches, 1.7.66 none in 40 switches. **118**: showcase clinic run re-recorded in 1.7.65 (Gemini only, 14 min 11 s, 81/81 tests), video loops and autoplays on screen, every showcase asset URL carries `?v=<hash>` (Cloudflare kept old files 7 days), cost-report link now generated. VM tools: `scripts/dev/vm-exec.py`, `scripts/dev/vm-shot.py` (QMP screenshot), `scripts/dev/vm-switch-timing.ps1`; the VM's Akron uses the Mac's local test account server through `C:\akron-test\relay.ps1` (start it, then launch with `AKRON_ACCOUNT_API=http://127.0.0.1:8787`). |
| Akron Tiny facts | Its router IS trained (since 3 Dec, items 8 and 78c: 200 hand-checked cases + the owner's recorded turns, about 1,070 in `~/.autobot/tiny-dataset`; held-out 54: rules 27, rules + Tiny 40, none wrong). Only the MiniCPM language model is not fine-tuned (item 11a, needs a GPU rental account: BLOCKED-ON-OWNER). Never say "Tiny is not trained". |
| Last pushed code | Branch `release/1.7.1-trial`. See `git log -3`. |

## 2. The release chain (check where it stopped)

1. `curl -s https://akroncode.dev/api/releases/latest | head -c 200`: does it say v1.7.59?
2. If not, find the runner run with `gh run list -R faysaliteng/akron-release-runner --limit 3`.
   - If the run succeeded: `bash scripts/release/publish-from-runner.sh v1.7.59 <runId>` in the background. The upload takes about 45–60 min.
   - If it failed: read the log, fix, bump to **v1.7.60** (never move a tag), tag, build again.
3. After the API serves it:
   - `gh workflow run mirror-latest.yml -R faysaliteng/akron-code`
   - Website from a tag worktree, so unreleased code stays off the site:
     ```bash
     git worktree add --detach <scratch>/site159 v1.7.59
     ln -s "$PWD/node_modules" <scratch>/site159/node_modules
     cp website/deploy/.deploy.env <scratch>/site159/website/deploy/
     cd <scratch>/site159
     node scripts/site/sync-site.mjs
     bash website/deploy/deploy.sh
     cd -
     git worktree remove --force <scratch>/site159
     ```
   - Check the site with curl: `/`, `/changelog.html`, `/download` must answer 200 and show the new version. The in-app browser refuses akroncode.dev.

## 3. What changed in 1.7.59 (all in CHANGELOG.md [1.7.59]; 1.7.58 was never released)

- **Item 63, DONE:** Continue in chat. A new chat started from the terminal keeps its folder.
- **46s, DONE:** a notice sent while the sign-in screen is up is queued and shown afterwards.
- **46p, DONE:** "Pick best models" says how ranking works on each plan (8 languages).
- **46t, DONE:** the suite passes with an empty HOME, 5/5 rounds.
- **The chat stays at the newest message** after auto-compaction.
- **Item 64 (OpenCode):**
  - Sync CLIs refreshes OpenCode's models.
  - OpenCode counts as ready without a login (free models and its configured providers).
  - The cost OpenCode reports, $0 included, wins over Akron's list-price guess.
  - A used-up free allowance is named as such, not "rate limiting this key".
  - A chat's terminal opens the chat's own agent (it opened Claude Code for an OpenCode chat).
  - The terminal status reads "Ready" once the agent's screen waits for input.
- **Skills (owner, 5 Dec 20:50):**
  - The open skills CLI (`npx skills`, github.com/vercel-labs/skills, registry skills.sh) is set up.
  - The `find-skills` skill is installed globally (canonical copy in `~/.agents/skills/find-skills`, symlinked for Claude Code and Antigravity, read by Codex, OpenCode, Cursor, Gemini CLI, Kimi and Copilot from `~/.agents/skills`).
  - Akron now also reads every global folder that CLI writes to: `~/.config/agents`, `~/.config/opencode`, `~/.cursor`, `~/.gemini`, `~/.gemini/config` and `~/.copilot` skills (`electron/skill-folders.js`, `test/skill-folders.test.js`).
  - Any agent in Akron can now search skills.sh and offer to install a skill when a task needs one.
  - Snyk rated the skill "medium" on skills.sh. Its text was read before use: it only runs `npx skills find/add` and tells the agent to check install counts and the source before recommending anything.

## 4. Item 64 (OpenCode) hand rounds: where they stopped

Log: `docs/test-rounds/item-64-hand.md`. The rule is 5 hand rounds, all passing, on one build; any failure is fixed at the root and the rounds restart.

- Rounds 1–2 passed on the 20:40 build: write a file through the mock model, a follow-up turn, Review.
- Round 3 found three faults (usage-limit wording, terminal agent, "Starting" forever). All three are fixed and unit-tested, and ship in 1.7.58.
- **Left:** 5 fresh rounds on the installed release (1.7.62 or later):
  1. chat turn with a file write (mock model);
  2. follow-up turn in the same session;
  3. Review of the change;
  4. the chat's terminal opens **OpenCode** by itself and reads **Ready**;
  5. a free model whose quota is spent shows "The usage limit for this model was reached".

  Then mark 64 DONE.

Test setup used (scratch folders can be wiped by a reboot; rebuild them if missing):

- Demo copy: `~/Applications/Akron Code Demo.app`, bundle `com.akronbot.demo`.
  - Started with HOME and AUTOBOT_HOME in a scratch folder, never the real `~/.autobot`.
  - Never start it with `open`: use the launch script.
- Mock model server: `node scripts/dev/mock-llm.mjs --port 8799` (OpenAI-compatible, model `mock-frontier`, no key).
- OpenCode's test config in the demo HOME: `~/.config/opencode/opencode.json`, with a provider "mock" (`@ai-sdk/openai-compatible`, baseURL `http://127.0.0.1:8799/v1`, model `mock-frontier`).
- Test project: `~/akron-demo-66/projects/tip-calc`, a clean git checkout. Remove what a test writes.
- Full suite as on a clean machine: `env -i PATH=… HOME=<empty dir> TMPDIR=$TMPDIR LANG=en_US.UTF-8 npm test`, with `md5 -q ~/.autobot/tiny-dataset/*` the same before and after.

## 5. What is left on the plan (docs/PRODUCTION-READY.md)

Order for Thursday: **item 115 hand rounds** (5, demo copy, `h115-install.sh` style: test profile, Auto, mock model, Tiny clone), then the item 64 rounds (section 4, on the released 1.7.62 or later), then the list below.

From the answer given on 5 Dec at about 20:34:

- **98 DONE.**
- **About 15 built and waiting for hand rounds:**
  - 64 (above);
  - 46r (desktop part done; phone part on Autosana cloud devices);
  - 49, 61 (live part blocked), 62, 70, 71, 72, 74, 75, 80, and others listed in the plan.
- **15 BLOCKED-ON-OWNER:** certificates, the Apple developer account, payments, accounts. The plan names exactly what each needs.
- **About 20 not finished:**
  - website and video: 17, 48, 51, 56, 78, 92, 109;
  - end campaigns: 16, 47, 55, 76, 77;
  - small fixes: 105–108, 111.
- **Then 79**, which comes after 1–78. It starts with a full backup to PortableSSD or MacSSD (never AkronDrive). Never delete the private repository's history.

**Owner questions still open:**

- item 72's helper model;
- the 46h note on non-ASCII skill folder names;
- whether to run a round in the owner's real Akron.

## 6. How to restart the autonomous run on Thursday

The paused job was a session cron, every 20 minutes (`7,27,47 * * * *`), with the prompt that starts "Autonomous production-readiness run for Akron Code (this repository)…". The full text is in this session's transcript. To restart it:

- ask Claude Code to "resume the Akron production-readiness run from docs/RESUME-THURSDAY.md and recreate the 20-minute cron with the same prompt"; or
- `/loop` the same prompt.

Owner rules that still hold (see the memory index):

- 5 hand rounds per item;
- fix at the root immediately;
- build first, test last;
- builds go on MacSSD;
- ship without asking (push, release to the VPS, delete the old build);
- never type passwords, keys or tokens;
- never click Allow;
- never force-push or move a tag;
- tests never touch the real `~/.autobot`;
- phone tests on Autosana cloud devices.
