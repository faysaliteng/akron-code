# Performance budgets

Roadmap Phase 2, "Performance budgets enforced in CI". `npm run perf:budgets` measures the app built from
this checkout and compares the numbers with `perf-budgets.json`. It is never part of `npm test`; only the
budget logic and report parsing are unit-tested (`test/perf-budgets.test.js`).

## What is measured

| Budget | How | Default |
| --- | --- | --- |
| `coldStart.readyToShowMs` | The finished app named with `--app` (the Rust version) started in a fresh throwaway HOME, AUTOBOT_HOME and profile; launcher spawn to the main window's `ready-to-show` | 2000 ms |
| `coldStart.firstPaintMs` | spawn to the renderer's `akron:first-meaningful-paint` mark (`src/utils/perfMarks.js`: the first frame where the root shows content) | 2000 ms |
| `firstToken.agentLoopMs` | headless: Akron's agent loop (`electron/llm.js runAgent`) with the mock model (`scripts/dev/mock-llm.mjs`, no added latency), call to first streamed token; median of the runs after the first | 1500 ms |
| `firstToken.appMs` | in the app: a chat sent through the UI (`akron:start-chat`) to a streaming mock, send to first token (warn-only for now, see below) | 1500 ms |
| `memory.afterStartMb` / `memory.afterTurnMb` | working set of the main process plus the window's renderer, after start and after that one mock turn | 560 / 760 MB, 5 % tolerance (see "Memory" below) |
| `frames.p95Ms` | p95 of `requestAnimationFrame` deltas while the mock reply streams in the chat (3 s sample) | 16.7 ms, 20 % tolerance |
| `installer.maxMb` | the biggest installer of this version in `release/` | mac 720, Linux 560, Windows 420 MB |

Each app run is a separate cold start; the report uses the median over `runs` (default 3). The report also
records, without a budget, first-contentful-paint, the cold first run of the agent loop, the reload paint, all
processes' memory and the number of frames over 50 ms.

## Budgets file

`perf-budgets.json` has `defaults` and per-platform overrides (`platforms.<darwin|linux|win32>.budgets`,
`launchArgs`). Each budget is `{ "max": n, "unit": "ms" }` plus optional:

- `tolerancePct` (else the file's `tolerancePct`, 10): a value over `max` but within the tolerance is
  **NEAR**, not a failure;
- `warnOnly`: a miss is a **WARN** (with the budget's `note`);
- `warnOnlyWithoutGpu`: a miss is a WARN only when the window has no GPU compositing (CI runners under xvfb);
- `platforms.<os>.ci.budgets`: overlaid last on a hosted CI runner only (`GITHUB_ACTIONS` set), marked
  "CI runner" in the report. GitHub's macOS runners are shared virtual machines without a real GPU: on
  19 Dec 2026 they measured a 3.6 s cold start and 88 ms frames where the owner's Mac did 0.9-1.3 s and
  18 ms, so the product budgets for cold start and frames are judged on real Macs and the runner gets
  looser ones (5 s, frames warn-only). Memory and first-token budgets matched the Mac and stay as they are;
- `required`: a budget that could not be measured fails instead of being skipped.

## Running it

```
npm run build
npm run perf:budgets                       # everything; report in perf-report/perf-report.json
npm run perf:budgets -- --only cold        # cold start, in-app first token, memory, frames
npm run perf:budgets -- --only first-token # headless agent loop only
npm run perf:budgets -- --only installer --installers release
npm run perf:budgets -- --runs 5 --out /tmp/perf.json --no-fail
```

The starts need the program of a finished build (`--app <program>`) and a graphics card, which GitHub's machines have not got: CI
measures the agent loop on every push, and the starts are measured on a real computer before a release.

On Linux without a display, wrap it in `xvfb-run -a`. `AKRON_PERF_KEEP=1` keeps each run's throwaway home
(its `.autobot/logs/debug.jsonl` has the turn's `run` stages and `perf` stalls).

The app side is `electron/perf-probe.js`, inert unless `AKRON_PERF_PROBE=1` (set only by the runner). It
moves the profile to a temp folder before the single-instance lock, so a running Akron Code is never
touched, prints one `PERF_PROBE_RESULT {json}` line and quits.

Each run's report also has `memory.afterStartDetail` / `afterTurnDetail` (no budget): the main process's V8
heap, loaded modules by package and native addons, the renderer's JS heap and DOM size, and every child
process the main process started (MCP servers, REA, terminals, language servers), which Electron's own
metrics leave out; and `memory.afterReload` (after the reload that points the page at the mock, before the
turn). Two switches for digging further, never used by CI:

- `AKRON_PERF_MEMDUMP=1`: one Chromium memory-infra dump per snapshot, per process and allocator (malloc,
  partition_alloc, v8, blink_gc, cc, gpu, skia...), as `afterStartAllocators` / `afterTurnAllocators`;
- `AKRON_PERF_GCDIAG=1`: after the turn, a forced garbage collection in the window and a third snapshot
  (`afterTurnGc`), to tell garbage from memory that is really kept.

## CI

`.github/workflows/build-desktop.yml`:

- job `perf-budgets` (Linux under xvfb, and macOS) after `test`: builds, runs
  `npm run perf:budgets -- --only cold,first-token`, uploads `perf-report-<OS>` (the JSON report) even when a
  budget fails;
- job `package`: after packaging, the installer budget for that platform, report uploaded as
  `perf-installer-<platform>` (the macOS package job builds a folder, not an installer, so it is skipped there).

## A finished app

The job `measure` of `.github/workflows/rust-builds.yml` (started by hand with "measure", or by a branch whose name
begins with `rust-measure`) builds the Mac app of the Rust version as it ships, starts it three times on GitHub's Mac in
an empty home (`scripts/perf/packaged-start.js`) and writes size, seconds to the first content and memory after 60 s
into the run's summary. What opens there is the sign-in screen. The run fails when the app does not start or asks for a
part (`electron/parts.js`) with nobody at work.

## Known issue (11 December 2026)

The first chat sent right after a start waits for MCP auto-connect before the model is called
(`electron/main.js` `autoConnectMcp`: the built-in REA server's start-up took 12 to 27 s on the owner's Mac while it was busy;
the debug log shows `mcp-connect +13ms` then `mcp-connected +11974ms`). The headless agent loop reaches its
first token in about 10 ms, so the delay is entirely that wait. `firstToken.appMs` is warn-only until the
first turn no longer blocks on it; then remove `warnOnly` from the budget.

## Memory (11 December 2026)

`memory.afterTurnMb` was 1,090 to 1,136 MB against a 1,100 MB budget. Measured with the probe's breakdown
(owner's Mac, Apple silicon, 2560 px wide window, median of 3 cold runs each, same harness):

| After one mock turn | Before | After |
| --- | --- | --- |
| Main process | 397 MB | 309 MB |
| Window renderer | 707 MB | 347 MB |
| **Budgeted (main + renderer)**: runs | 1103, 1107, 1105 MB | 666, 653, 644 MB |
| **Budgeted, median** | **1105 MB** | **653 MB** (-41 %) |
| After start (main + renderer), median | 671 MB | 477 MB |
| GPU process (not budgeted) | 121 MB | 120 MB |
| Child processes (not budgeted): REA `npm exec rea-agents` and its two Node workers | 616 MB | none |
| Everything (Chromium processes + children) | ~1,935 MB | ~865 MB |
| Cold start: first paint, median | 1038 ms | 734 ms |

Where it was (bare Electron with one window is 148 MB main + 86 MB renderer here):

- **Renderer, start-up code.** `App.jsx` imported the IDE (`IdeWorkbench` → `monacoSetup.js` → Monaco with
  its TypeScript/CSS/HTML/JSON workers inlined as strings, ~19.5 MB of code) and the mind map (markmap,
  d3). Rollup also put its shared helpers (Vite's preload helper, the CommonJS helper, DOMPurify) into the
  first vendor chunk that used them, so the entry statically imported `vendor-monaco` and
  `vendor-diagrams` even for code that was already dynamic. 26 MB of JavaScript was parsed in every window;
  now 5 MB.
- **Renderer, the turn.** Every streamed token updated the app's state (one render per token) and turned
  the whole reply into HTML again (marked, highlight.js, DOMPurify) and replaced its whole DOM: 500 tokens
  left ~100-200 MB of JS and Oilpan garbage (memory-infra: `v8` 23 → 86 MB, `blink_gc` 7 → 74 MB; a forced
  GC freed ~100 MB).
- **Main.** `doc-studio.js` required pdf-lib, pdf-parse, docx, mammoth, xlsx, pptxgenjs, jszip, adm-zip and
  katex at start-up (316 of the main process's 656 modules); and in a run from source the Dock icon was the
  1,024 px PNG, ~30 MB of decoded copies (`vmmap`: CG Image 32 MB → 8 MB).
- **Helpers.** Built-in REA was started 1.2 s after launch, by the chat's MCP status refresh and in the
  background by every turn, although its tools only join a turn that asks for REA: 200 MB idle, ~620 MB
  with its workers after the first turn. Not in the budgeted figure, but the largest single cost.
- Left as they are: the renderer's compositor (`cc` ~100-130 MB: the root scroller of a 2560 x 1606 px window
  at 2x), and ~150 MB of main-process native memory that bare Electron does not have but no single owner
  explains.

What changed (the saving is the measured difference, after-turn main + renderer unless stated):

| Change | Saving |
| --- | --- |
| IDE and mind map load on first use (`src/ide/lazyViews.jsx`, `React.lazy`); helpers get their own `vendor-runtime` chunk (`vite.config.mjs`) | ~230 MB (after start: ~140 MB) |
| Streamed text applied once per frame (`useAutobotEventStream.js`); the streaming reply drawn in blocks, each finished block made into HTML once (`src/utils/mdStreamBlocks.js`, `StreamingMarkdown.jsx`) | ~190 MB |
| doc-studio's engines loaded on first use | ~25 MB (main) |
| Dev Dock icon scaled to 512 px (only runs from source, which is what CI measures) | ~25 MB (main) |
| REA starts with the first turn that asks for it (`main.js`, `mcp-autoconnect.js`, `ipc-features-2.js`) | ~620 MB of child processes (not budgeted) |

The budgets are now 560 MB after start and 760 MB after the turn, each with 5 % tolerance (fails above 588
and 798 MB): Monaco back in the start-up bundle or per-token re-rendering coming back fails CI. The
numbers above are from macOS; Linux under xvfb and Windows have no baseline of their own yet.

The probe also had a race: it set the mock provider in the page without `_updatedAt`, and when the first
load had already saved its default provider to settings, the page kept that one ("no AI model is
connected") and the probe timed out. It now marks its provider as the newer one, and a turn that never ends
is reported after half the timeout instead of failing the whole run.

The probe's runs never use the real data folder: each run has its own throwaway HOME / AUTOBOT_HOME /
profile (`sealedEnv`); checked on 11 Dec with md5 and mtime of ten files in `~/.autobot` and its file count
before and after all runs (unchanged).

