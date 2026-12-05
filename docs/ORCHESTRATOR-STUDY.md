# How Orca, Emdash, Paradev and Cloudroom run agents — and what Akron takes from them

*Source study, 1 December 2026. Each repository was cloned and read; nothing in them was run. Commits: Orca `633891d`, Emdash `13ba5f2`, Paradev `a3032f1`, Cloudroom `155caec`.*

## Why this study

A 71-minute real build in Akron Code 1.7.5 ("Akron Queue") exposed these faults:

1. A subscription CLI that was still working was killed after a flat 300 seconds, twice, and the reply failed.
2. "You've hit your weekly limit…" was printed into the chat as the answer, once per model tried.
3. After Claude's weekly limit, failover tried ten more Claude models on the same account.
4. "Send now" during a Swarm run erased that run's reply, so the next model knew nothing about it.
5. A dev server started with `npm start &` died when the command returned, so the agent never checked its pages.
6. During planning the app showed only "Running tool…" for minutes.

## What the four projects do

| Topic | Orca | Emdash | Paradev | Cloudroom |
|---|---|---|---|---|
| How an agent runs | Vendor's own loop: TUI in a PTY owned by a detached daemon; chat = one long-lived process (Claude Agent SDK, `codex app-server`, ACP) | Same idea: ACP process pooled per provider + folder, or a PTY (optionally in tmux) | Same: one long-lived process per session; PTYs owned by a daemon that survives the app | One long-lived process per thread over stdio JSON |
| Spawn per turn | No | No | No | No (except cursor-agent) |
| State (working / waiting / done) | Hooks posting to a local server; OSC and title as fallback | Hooks posting to a local server; ACP protocol state | Hooks; typed turn failures | Protocol events |
| Stuck detection | 10-minute notice only, never stops the agent | None | None | Warn at 120 s without a start, stop at 10 min; warn after 10 min of silence; a running tool resets the clock |
| Usage limit detection | Typed event first, then text patterns per provider | None in the turn; a usage page probes Claude and Codex | Claude's typed event, text fallback | Typed, with scope: `five_hour`, `seven_day` and `overage` are the whole account, anything else one model |
| Limit text in the chat | Replaced by a status row | Turn fails with a typed outcome | Turn fails with kind `usage_limit` | Turn fails with `usage_limited{resets_at}` |
| What happens at a limit | Auto-sends "continue" at reset; account switch is a button | Nothing automatic | Pause; resume now, at reset, or switch login | Auto-retry at reset; manual account switch resumes all limited threads |
| **Automatic failover to another provider** | **No** | **No** | **No** | Only for scheduled loops |
| Hand a task to another agent | Button; prompt built from the transcript, "workspace is authoritative" | Not implemented | Button; bounded transcript | Button; history file + tail |
| Dev servers | Daemon-owned PTYs; port scanning | App-owned detached terminals; URL detection | Daemon-owned PTYs; port scanning | Tracked background tasks |
| Parallel work | Worktrees, up to 3 prepared in advance | Worktree per task | Worktree per workspace, created in the background | Worktree per thread with a prebuilt spare |

None of the four switches provider by itself when a subscription runs out. They pause and wait. Akron's automatic failover is the differentiator, which is why its faults mattered so much.

## Adopted in 1.7.7

| Fault | Fix | Where |
|---|---|---|
| 1 | Four clocks instead of one: no answer at all (150 s), silence with no tool running (240 s), a tool running (20 min), hard ceiling (60 min). Same shape as Cloudroom's watchdogs, but Akron stops the stuck CLI and fails over. | `electron/cli-watchdog.js` |
| 2 | Limit and "model refused" notices are classified, never streamed. Typed `rate_limit_event` first, text patterns second (Claude, Codex, Cursor, Antigravity). | `electron/cli-notices.js`, `electron/cli-runner.js` |
| 3 | A limit carries its scope and reset time. Account-wide limits take every model on that login out at once; the next account answers. Re-checked every 30 minutes, so an upgrade is noticed without a restart. | `electron/llm.js`, `electron/provider-gate.js` |
| 1, 3 | A single selected model that stops answering hands the turn to another signed-in account. The model that takes over is told how many steps ran and which files changed. | `electron/llm.js` (`buildHandoffNote`) |
| 4 | "Send now" waits for the stopped reply to be stored. Follow-ups after a Swarm run list each task as done, stopped or not started. | `src/App.jsx`, `src/utils/teamSummary.js` |
| 5 | `akron-bg start <name> -- <command>` starts a server in its own session; Akron stops them on quit. | `electron/bg-runner.js` |
| 6 | The status line and every agent card say what is happening in plain words. | `src/utils/liveStatus.js` |

## Next, in order of value

1. **One long-lived CLI process per conversation** (Claude stream-json input, `codex app-server`, ACP for agy / copilot / cursor / kimi / grok). All four do this. It removes the per-turn start-up cost and gives structured stop reasons. Akron's warm pool is a partial step.
2. **Auto-continue at reset.** When every account is spent, queue the turn and send "continue" when the first limit resets (Orca and Cloudroom do this; cap the retries).
3. **Usage shown before work is sent**, from compliant sources only: Claude's statusline `rate_limits`, Codex `account/rateLimits/read`, `agy -p /usage`.
4. **Hook-based state** for CLIs that support hooks, in place of output parsing.
5. **Resume a stopped Swarm run** from its saved plan instead of handing the remaining tasks to one agent.
6. **Prepared worktrees** so parallel workers start at once.

## Not adopted, on purpose

- Orca and Paradev read the CLIs' stored OAuth tokens from the keychain to draw usage meters. Akron's rule is official CLIs only and no token extraction, so this is out.
- Paradev's clone carries an MIT `LICENSE.md`; the listing that came with the links said Elastic License 2.0. Until that is settled, only its design ideas are used, no code. No code was copied from any of the four.

## Still open from the test run

- A Swarm worker on a DeepSeek API key sends about 74,000 tokens with every request and makes a request every two to three seconds: 15.5 million prompt tokens in under six minutes in the first run, 9.2 million in the second. The size of each request (tool list, skills, growing history) needs trimming for API-key workers. Akron's own cost estimate for this differed between the two runs ($4.36 and $0.02), so the price table for that model needs checking too.
- Token counts are missing for some subscription-CLI turns, so cost totals are a lower bound.
