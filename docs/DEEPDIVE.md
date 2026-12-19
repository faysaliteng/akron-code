# Deepdive: Akron Code's own computer-use agent

Research, comparison and design, 19 Dec 2026. Branch `claude/deepdive-computer-use-8765c9`.
Owner's brief: *"Skydive is the best in the class for computer use … we need that technology now. We will name it Deepdive."*
Standing rule applied throughout: **own design, never copies**. Skydive and Freefall were studied for
architecture and behaviour only; no code, prompt, model, key or asset of either is reused.

## 1. In one page

| | Skydive (OpenAI, in ChatGPT.app) | Freefall (MIT, walidboulanouar) | Akron Code today |
|---|---|---|---|
| Perception | live screen **video** (ScreenCaptureKit) + streamed mic audio to the model; full Accessibility API linked | ScreenCaptureKit ≤4 fps JPEG, change-gated; AX tree ≤4,000 nodes → numbered element table (one app at a time) | `screencapture` CLI PNG per step; AX tree only when the model calls `ax_find` |
| Grounding | not public; binary links `AXUIElementCopyElementAtPosition`, `PerformAction`, `SetAttributeValue` → element-level | element ids (`press #N`) → pixels → optional pointing model; stale-target re-read | vision coordinates; `ax_click` by name; no persistent ids |
| Actions | CGEvent incl. **per-process posting**, AX actions, Apple Events, own drawn cursor | background (AX / `CGEventPostToPid`) vs drive (HID) vs dry-run | CGEvent via Swift helper (HID tap), JXA fallback; Windows PowerShell + UIA; Linux xdotool + AT-SPI |
| Voice | always-on duplex over WebRTC; speak while it works; no on-device speech framework | push-to-talk ⌃Space, pluggable STT (cloud or on-device ONNX), on-device TTS, barge-in in Live mode | STT/TTS exist for chat, **not** wired to desktop actions |
| Safety | synchronous two-tier safeguards; mouse-move takeover; pause before send / permanent delete; no screen video stored | 2,356-line regex + risk-score gate, 30 s confirm pill, Esc×2 kill switch, fail-closed password masking | global tiers (access / full control), Stop pill + Esc, browser-pane checkout guard; no per-app grants, no action journal |
| Platforms | macOS 26+ (arm64), Windows since 18 Dec | macOS 14+ arm64 only; Windows/Linux Rust clients in preview | macOS, Windows, Linux (helper macOS-only) |
| Maturity | shipped product, 5 h/week on Pro 100 | 4 days old, 31.6k stars, ~1,950 open issues+PRs, unsigned builds, core flows failing on real Macs | shipped, tested, but screenshot-loop class |

**Verdicts.** Freefall is **worth learning from and not worth copying or depending on**: its architecture
choices are good, its reliability is not Skydive-grade and its codebase is being rewritten daily. Skydive
does three things neither Freefall nor Akron does: a **continuous video + audio stream** to a model tuned
for it, **synchronous safety checks in the inference path**, and a product-grade **takeover model**
(move the mouse and it yields). Akron can match Skydive on perception structure (AX + marks), grounding,
safety and audit with its own code in weeks; matching its *latency* needs a streaming model endpoint
Akron does not control, so Deepdive's speed target is "sub-second per step from a cached tree", not "video".

## 2. Skydive: what it does and how (public and structural evidence only)

**Public (OpenAI's post of 14 Dec 2026, updated 18 Dec, and its help article).** Skydive is a mode of the
ChatGPT desktop app. You speak or type; it sees the whole desktop as a live video feed and hears the mic as a
stream, so it can start on step one while you are still talking and it "understands the passage of time".
It clicks, types and navigates any app, draws on a transparent overlay (circles, arrows, step cards) and
answers in text or voice. Takeover: type, move the mouse, click Stop, or press Esc twice within a second;
OpenAI warns some in-flight actions may still land. It pauses for a few seconds before sending a message or
permanently deleting files. It needs Screen Recording and Accessibility (macOS 26 calls it "Device Control
and Data Access"); microphone is optional. Speed: "17×" (Default) and "26×" (Fastest, Pro 500 only) faster
response than the older computer-use feature on the same model; OSWorld 2.1 tasks fall from ~11 min to
~2 min at similar accuracy. Action speed is a separate setting (Deliberate / Balanced / Fast). Retention:
no screen images, video or audio stored; a transcript, a text summary of the screen and an action record
may be kept if safety checks flag a concern. Allowances: Pro 100 ≈5 h/week, Pro 200 ≈10 h, Pro 500 ≈25 h,
Business Premium ≈5 h; 50 credits/min after that. The safety appendix (GPT‑6.1 Terra system card addendum)
describes synchronous safeguards that can stop an action before it runs, a fast first-tier probe escalating
to a reasoning second tier, ~400 h of human prompt-injection red-teaming (6 of 24 retested findings still
reproduced), and ~4,600 automated attacks. OpenAI admits it waits on slow apps, that takeover does not
always stop in-flight actions, and that background listening burns the allowance.

**Structural (ChatGPT.app 26.1215.41732 on this Mac; plists, entitlements, linked frameworks and imported
symbol names only).** The terms of use forbid reverse engineering, so nothing was decompiled, no strings,
prompts, models or assets were extracted, and nothing from the bundle is reused. What the structure shows:

- Skydive is a **nested app**, `Contents/Resources/Skydive.app` (`com.openai.sky.dive`), arm64 only,
  `LSMinimumSystemVersion 26.0`, an 18 MB Swift binary with its own usage strings for mic and screen.
  A twin copy ships as `Hyperdrive.app` (same bundle id). A menu-bar sibling, `Spot.app` ("ChatGPT Dot",
  `com.openai.sky.app`), says it talks to Computer Use to capture "Appshots".
- Linked frameworks: **ScreenCaptureKit** (screen video), **AVFAudio/AVFoundation** (mic), **Metal**
  (overlay drawing, a `.metallib` is bundled), **ApplicationServices** with the full `AXUIElement*` import
  set (create for app and system-wide, copy element at position, perform action, set attribute value,
  AXObserver notifications, text markers), **CoreGraphics** events (`CGEventCreateMouseEvent`,
  `CGEventPost` and **`CGEventPostToPid`**, `CGEventSourceSetLocalEventsSuppressionInterval`,
  `CGEventSourceKeyState`, `CGDisplayHideCursor`), **ScriptingBridge** with the Apple Events entitlement,
  **LocalAuthentication**, and **`LiveKitWebRTC.framework`**. No Speech or Vision framework is linked, so
  speech recognition and any OCR run server-side over the WebRTC stream.
- `SharedSupport/SkydiveHelper.app` (`com.openai.sky.dive.agent`) is a **sandboxed LaunchAgent** that imports
  only `CGEventGetFlags`/`CGEventGetIntegerValueField`: the shape of a global hotkey and user-input
  (takeover) monitor kept separate from the main agent.
- Reading: perception = video stream (not screenshots) plus the Accessibility tree; grounding = element
  handles with a pixel fallback; actions = CGEvent to a specific process when possible (the real pointer
  need not move), AX actions, Apple Events; takeover = watching the HID event source for the user's keys and
  mouse; the overlay = its own cursor drawn with Metal while the system cursor can be hidden.

## 3. Freefall: how it does it (read-only study of commit 67d3757, 18 Dec 2026)

**Health.** Repository created 15 Dec 2026; four days later 31,586 stars, 5,469 forks, 12 contributors,
releases v0.2.0 and v0.3.0, ~1,950 open issues and PRs, PRs "ported, not merged". Releases are ad-hoc
signed (users must "Open Anyway"). macOS 14+, Apple silicon only because of the bundled CPython 3.13 and
`cryptography` wheels, not because of the Swift code.

**Shape.** A Swift menu-bar client (capture, mic, AX, input, overlay) and a Python "brain" (planner loop,
decider, safety gate, STT) on `ws://127.0.0.1:8765`, with a 41 KB JSON-Schema protocol that Python, Swift
and Rust tests all validate; an owner-only control socket with an HMAC handshake. Windows and Linux are Rust
clients (Graphics.Capture + UI Automation + SendInput; X11/Wayland portals + AT-SPI) speaking the same
protocol.

**Perception.** ScreenCaptureKit `SCStream`, ≤4 fps, 1280 px longest edge, JPEG 0.7, luma-grid change gating
with client capture timestamps; a "private" mode crops to one app's window. AX tree: bounded DFS ≤4,000
nodes → a numbered element table (≤300 kept, ≤150 shown) with role, name, value, rect, nearest named
ancestor and dialog text, only when capture is scoped to one app. No OCR. No pixel set-of-marks: the table
is text beside the screenshot. Optional "Dexter" lane: a small pointing model on MLX that turns "click the
Apply button" into coordinates.

**Grounding.** Element ids (`press #N`, `type #N`) first, screenshot pixels second (mapped to Quartz points
with per-display origins), Dexter third; before acting it re-reads the element and fails `stale_target` if
role, name or frame moved; after acting it waits for a frame whose timestamp is later than the dispatch and
tells the model "no visible screen change" otherwise; a cheap "decider" model confirms `done`.

**Actions.** Three paths: dry-run, **background** (AXPress, AXValue writes verified by re-reading,
`CGEventPostToPid` so the pointer never moves, app launch without activation) and **drive** (HID
`CGEventPost`). Background mode is fragile in practice (issues #2294, #2137, #2288: apps ignoring
pid-targeted events).

**Voice.** Push-to-talk ⌃Space or typed text; STT pluggable (OpenAI, Gemini, DeepSeek, any OpenAI-compatible,
loopback Whisper, on-device ONNX Parakeet/Canary/Whisper, Apple Speech last); TTS on-device by default.
Latency tricks: transcription starts in the end-of-utterance pause, a local grammar answers ~20 phrasings
with no model, a gate fast path lets one plain line into a named text field skip the decider, model lines
are dispatched as they stream. Barge-in exists in the opt-in Live mode.

**Safety.** A 2,356-line gate: hard denies (remote-script pipes, encoded PowerShell, obfuscation), always-confirm
combos (⌘Q/⌘W, ⌘↩ send, ⇧⌫, line breaks in typed text), a decider risk score ≥0.6 with offline fallback,
and a lexical "name floor" (a target labelled send/submit/delete/pay always asks, because scores for the same
button varied 0.93→0.36). 30 s countdown confirm pill, Esc×2 kill switch, user input pauses Drive, one agent
at a time, egress allow-list, fail-closed password masking that holds frames when a focused field cannot be
classified, per-session JSONL audit (which includes typed text). No per-app allow lists.

**Benchmarks.** Mostly offline overhead numbers with stub models (~23–46 ms per command); the only model
comparison is 10 fixture tasks × 3 runs. Nothing against Skydive, OSWorld or real apps.

**Verdict.** Not as good as Skydive: day-one issues show Drive clicks, background mode and Live voice failing
on real Macs, builds are unsigned, and the gate both over- and under-blocks. Ideas worth adopting *as ideas*:
client/brain split with a tested protocol; change-gated streaming with capture clocks; streamed command
dispatch with the safety check overlapping generation; a cheap typed decider beside the planner; AX-first
background mode with verified writes; fail-closed secure-field handling and a lexical floor under any ML
risk score; loopback-only brain with an owner handshake and signed updates.

## 4. Akron Code today and the gaps

Code: `electron/computer.js`, `computer-helper.js`, `computeruse.js`, `computer-hud.js`, `computer-verify.js`,
`computer-win-linux.js`, `native/computer-helper/AkronComputerHelper.swift`, tools in `electron/tools.js`
and `electron/tools/browser-executors.js`, consent in `bridge-approval.js`.

What works: a long-lived Swift helper (CGEvent at human pace, layout-aware typing through `UCKeyTranslate`,
time-budgeted AX walks with `AXUIElementCopyMultipleAttributeValues`, `ax_click` through AXPress), JXA and
Windows/Linux fallbacks, a see→act→check verifier (`signal`: front app, window, focused field hash + a tiny
grey thumbnail), a click-through HUD with Stop/Esc, tiered consent, a 50-task offline desktop eval, and
tests that mock the native layer and refuse real input under `node --test`.

Gaps against Skydive-class:

1. Perception is a PNG per step through the `screencapture` CLI; the AX tree is not read alongside it, so
   the model works from pixels unless it asks. No element ids, no marks overlay, no OCR, no change gating.
2. Grounding is vision coordinates; `ax_click` re-walks the tree by name every time.
3. Every action goes to the HID event tap: the user's pointer moves, nothing runs in the background.
4. Voice (`voice-io.js`, `useVoiceConversation`) is a chat feature, not a desktop-agent input; no push-to-talk,
   no spoken confirmations, no voice stop.
5. Grants are global tiers, not per app; the only content-aware gate is the in-app browser pane's checkout
   guard; nothing inspects the native control a click lands on; secure fields are not detected before typing.
6. Interruption is Stop/Esc; no mouse-move takeover; no pause/resume.
7. The audit ledger records denials and permission decisions, not individual desktop actions; redaction
   masks are stored but never painted into screenshots.
8. Windows/Linux spawn PowerShell or xdotool per action; no helper binary; weak Linux multi-display scaling.

## 5. Deepdive: Akron's own design

### 5.1 Principles

- **Tree first, pixels second.** Every step the model gets a compact Accessibility view with short element
  ids plus the screenshot with those ids drawn on it (set-of-marks). It acts on ids; coordinates are the
  fallback for canvases, games and apps with empty trees, and OCR fills the gap when both fail.
- **Act on the element, not the screen.** AX actions and per-process events when the app accepts them;
  the HID path when it does not. A user who moves the mouse takes over at once.
- **Safety is structural.** Per-app grants, a semantic gate for destructive / financial / credential /
  send actions that matches the browser bot's rules, secure-field refusal, and a journal of every look and
  action. Nothing the model says can widen a grant.
- **Model-agnostic.** The planner is any provider through Akron's provider layer; small typed decisions
  (is this step done? is this risky? did the user address me?) go to the Tiny router's cheap models.
- **One codebase, three OSes.** The JavaScript core (snapshot, grounding, gate, loop) is shared; only the
  native adapter differs: macOS Swift helper, Windows UIA helper, Linux AT-SPI helper.

### 5.2 Components

```
┌───────────────── renderer (src/) ─────────────────┐
│ Deepdive pill: PTT mic, transcript, Stop, marks   │  overlay window (computer-hud.js): ids on the screen,
│ toggle, per-app grant cards, action feed          │  own cursor, confirm pill with countdown
└───────────────────────┬───────────────────────────┘
                        │ IPC autobot:deepdive
┌───────────────────────┴───────────────────────────┐
│ electron/deepdive/                                 │
│  ax-snapshot.js   tree → elements, ids, marks, diff│  ← phase 1 (built)
│  grounding.js     id → AX action | pixel fallback  │  ← phase 1 (built)
│  journal.js       JSONL audit, no typed text       │  ← phase 1 (built)
│  perceive.js      snapshot + screenshot + marks + OCR fallback, change gating       (phase 2)
│  gate.js          per-app grants, destructive/financial/credential/send rules      (phase 2)
│  loop.js          see → plan → act → settle → check, decider questions via Tiny    (phase 2)
│  voice.js         push-to-talk, local STT first, spoken confirmations, voice stop  (phase 3)
│  native-mac.js    Swift helper: ax_tree / ax_node / click / signal                 ← phase 1 (built)
│  native-win.js    UIA helper (C# or Rust), native-linux.js AT-SPI helper           (phase 4)
└────────────────────────────────────────────────────┘
```

**Perception.** `ax_tree` (new helper command) reads one app's windows breadth-first within a time budget
and keeps the element handles under a snapshot id. `ax-snapshot.js` picks the elements a person could use
(controls, fields, links, rows, text with words), orders them by window then reading order, gives them ids
`e1…eN`, renders one line each (`[e12] button "Save" (410,220 120×30) focused`) and lists marks for the
overlay. Phase 2 adds the screenshot with marks painted, a luma-grid change detector so unchanged screens
are not re-sent, and Apple Vision OCR (`VNRecognizeTextRequest` in the helper) for regions with no AX
coverage; Windows uses the OCR in `Windows.Media.Ocr`, Linux Tesseract if installed.

**Grounding.** `grounding.js` resolves an id to its snapshot element. A view older than 1.5 s is re-read
(`ax_node refresh`); a control the app rebuilt is matched again by fingerprint (role + its own words, never
position alone); a control that is gone is reported, not guessed. Action order: AX action on the element
(`AXPress`/`AXConfirm`/`AXPick`/`AXOpen`, focus, set value) → pixel click at the centre. Double-click and
right-click are always pixel events. Phase 2 adds `ax_node_by_point` (hit-test the tree at a model-given
coordinate so a vision click still becomes an element action) and settle-by-change (wait for the diff or
the thumbnail to change, as computer-verify does today).

**Action layer per OS.** macOS: the existing Swift helper, extended with per-process posting
(`CGEventPostToPid`) as a "background" mode when the target accepts it, plus AX actions; HID posting stays
the default "drive" mode. Windows: a small UIA helper process (same JSON-lines protocol) for the tree,
`Invoke`/`Toggle`/`Select`/`SetValue` patterns and `SendInput`. Linux: an AT-SPI helper for the tree and
actions, `xdotool`/`ydotool` for input as today. The protocol is one JSON object per line in both directions
with `id`, `cmd` and a typed error `code`; a schema test keeps the three helpers in step.

**Voice.** Push-to-talk (hold a key, default ⌃Space, configurable; tap-to-toggle as an option) rather than
always-on, so nothing is heard unless asked. STT: on-device first (the existing whisper.cpp / ONNX Whisper
path in `voice-io.js`), a provider endpoint when the owner picks one. Transcription starts during the
end-of-utterance pause; the planner may begin on the first clear step while the user is still speaking,
but never a destructive one. TTS for short confirmations ("opening Mail", "needs your OK to send") via the
existing `say`/`System.Speech`/`spd-say` path; typed mode is always available. A spoken "stop" or any
keyboard/mouse activity by the user pauses the loop.

**Safety.** Match what Akron already enforces for the browser bot
(`resources/akron-browser-bot/background/prompts.js`, `shared/permissions.js`, `electron/browser-bot-v2.js`)
and the permission model (`docs/PERMISSION-MODEL.md`):

- *Per-app grants*: "Deepdive may use Finder and Notes; Mail read-only" cards, remembered per app like the
  current tiers; a new app in the plan asks first. The frontmost-app check runs before every action.
- *Semantic gate* before an action on an element: a lexical floor (label or role says send / submit / pay /
  buy / delete / remove / empty trash / sign in / password / card / transfer) always asks, whatever a model
  score says; a cheap decider (Tiny router) scores the rest against what the user asked, as Auto-Review does
  for shell commands; typed text with a line break into a chat-like field asks; `AXSecureTextField` and
  password-like fields are never filled by the agent; CAPTCHAs and 2FA prompts stop the loop and hand over.
  Payment pages inside Akron's own browser pane keep today's checkout guard.
- *Takeover*: the helper watches the HID source (`CGEventSourceKeyState` and pointer deltas) and the loop
  pauses within one step when the user types or moves the mouse; Esc twice or the Stop pill aborts; the
  pill shows a countdown before an irreversible action, as the browser bot's confirm queue does.
- *Audit*: `journal.js` writes one JSON line per look and action (app, element, how, where, result), never
  typed text or pixels; it is shown in the Security & Audit drawer and rotates at 5 MB. Denials keep going to
  the hash-chained ledger.
- *Privacy*: screenshots are kept only for the step, redaction masks are painted before the image leaves
  the machine, the local-only flag disables cloud STT, and the tree view is scoped to the granted app.

**Model-agnostic.** The planner uses Akron's provider layer with the existing `mcp__computer__*` tool shape
extended by `deepdive_see` / `deepdive_act`; the view is text, so a model without vision can still work on
ids; vision models also get the marked screenshot. Decider questions (step done? risky? addressed to me?)
route through the Tiny router to a small local or cheap model with a 2.5 s timeout and an offline fallback.

**Latency plan.** Target under one second per step from a warm tree: the helper stays resident (it does
today), `ax_tree` on Finder takes ~60–110 ms, rendering is microseconds, and the screenshot is only sent when
the change detector says so. The model round-trip dominates; streaming tool calls so the first action runs
while the model is still writing (as Freefall does) is the phase-2 step.

### 5.3 Why not a companion app

Skydive and Freefall both run the agent as a separate process from the main app. Deepdive gets the same
isolation by keeping the native work in the resident helper (one small signed binary per OS, no Python
runtime, no WebSocket server) while the loop, gate and UI live in Akron Code's main process, which already
holds the provider keys, consent state and audit ledger. A separate "Deepdive.app" would need its own
permissions, updater and key store; the nested-helper shape gives the permission isolation (macOS grants
Accessibility and Screen Recording to the helper's responsible app) without a second product. The one
case for a companion app is a lightweight always-on menu-bar listener; that can come later as a mode of the
existing Quick Entry window.

## 6. Phased plan

| Phase | Scope | Tests | Owner's hand-test round |
|---|---|---|---|
| **1 (built, this branch)** | `ax_tree`/`ax_node` in the Swift helper; `ax-snapshot.js`, `grounding.js`, `journal.js`, `native-mac.js`; IPC `autobot:deepdive` behind the `deepdive` flag; probe script | 3 new test files (snapshot, grounding, wiring) with fake native layers; helper source and client timeouts asserted | `node scripts/deepdive-probe.js see --app Finder`; `flow --act eN` on a harmless control; check the journal |
| **2** | `perceive.js` (marks painted on the screenshot via the HUD overlay, change gating), hit-test by point, settle-by-change, `gate.js` (per-app grants, lexical floor, decider), `loop.js` with streamed actions, `deepdive_see`/`deepdive_act` tools for the model, Security & Audit drawer entries | gate rule table tests (every browser-bot rule has a Deepdive twin), loop tests with a scripted fake app, 50-task desktop eval extended with id-based tasks | Finder, Notes, System Settings, Mail draft (must ask before Send), a password field (must refuse), takeover by moving the mouse |
| **3** | `voice.js`: push-to-talk, on-device STT first, spoken confirmations, voice stop; background mode (`CGEventPostToPid`) where the app accepts it; OCR fallback | STT/TTS adapters mocked; PTT state machine; background-mode fallback to drive when the app ignores events | dictate three tasks end to end; speak "stop" mid-task; a game or canvas app that has no tree |
| **4** | Windows UIA helper and Linux AT-SPI helper speaking the same protocol; schema test across the three | protocol conformance tests; fixture trees from each OS | Windows 11 and Ubuntu VMs (Autosana cloud devices for mobile stay separate) |
| **5** | Polish: Deepdive pill UI, per-app grant cards, latency budget in `perf-budgets.json`, docs and a public comparison | perf budgets; e2e robot | daily use for a week; ship behind the flag, then on by default |

## 7. Phase 1 prototype: what is on this branch

- `native/computer-helper/AkronComputerHelper.swift` (version 1.1.0): `ax_tree` (whole-app or focused-window
  breadth-first read with budget and node cap, element handles kept under `s1…`, four snapshots held) and
  `ax_node` (`refresh`, `press`/`confirm`/`pick`/`open`/`showMenu`/`raise`/`increment`/`decrement`/`cancel`,
  `focus`, `setValue`); evicted snapshots answer `snap_gone`.
- `electron/deepdive/ax-snapshot.js`: element picking, ids, reading order (focused window first), labels
  (auto identifiers such as `_NS:122` are not labels), duplicate text merged into its row, render, marks,
  fingerprint, re-match, diff.
- `electron/deepdive/grounding.js`: `see` / `act` with stale re-read, fingerprint re-match, AX-then-pixel
  order, disabled and secure-field guards, journal hook.
- `electron/deepdive/journal.js`, `electron/deepdive/native-mac.js`, `electron/ipc/ipc-deepdive.js`
  (registered from `ipc/ipc-desktop-skills.js`; `electron/main.js` untouched), preload `autobot.deepdive`,
  feature flag `deepdive: false` in `electron/store.js`, client timeouts in `electron/computer-helper.js`.
- Tests: `test/deepdive-snapshot.test.js`, `test/deepdive-grounding.test.js`,
  `test/deepdive-ipc-and-helper.test.js`.
- `scripts/deepdive-probe.js`: terminal hand-test (see / act / flow).

**Hand-test record (this Mac, macOS 27.2.1, 19 Dec 2026).** Helper built universal (arm64 + x86_64) with
`swiftc`; `ping` reported trusted. `see --app Finder`: 95 nodes in 63–69 ms (helper), 58 elements, two
windows, titlebar buttons, view-mode segments, search field, path-bar items and status text all named.
`see --menus` on the frontmost Electron app: 287 nodes in 98 ms but only 11 elements (menu bar and
titlebar), because the web content behind `AXWebArea` is not exposed until Chromium builds its tree; a
phase-2 item (set `AXEnhancedUserInterface`, wait, re-read). `flow --act`: the action ran as `AXOpen` on a
path-bar item and the follow-up view reported the change (+2 −2 ~2, focus moved, title "reports" → "Users");
the window was put back with the Back segment the same way. The helper exits when its stdin closes; no
process was left running. Lesson recorded: ids shift between runs when the ordering rule changes, so a
model must act on ids from the *same* view, which `grounding.js` enforces.

**Dev-run hand test in Akron Code (same day).** A dev build (`vite` + `electron .`) started with its own
data folder (`AUTOBOT_HOME`, `--user-data-dir`, flags `deepdive` and `autoApproveAgentTools` on) and driven
over the DevTools protocol: `autobot.deepdive('status')` reported the flag; `see` on Finder answered in
106 ms round trip (helper 85 ms, 96 nodes, 40 elements, 40 marks); `act` on a bad id answered
`unknown_id` with the valid range; `act` on the already-selected "icon view" segment ran as `AXPress` in
103 ms with no visible change, as intended; the journal held exactly the look and the action; the helper
was resident and exited with the app. First attempt failed silently because the installed Akron Code holds
the single-instance lock: a dev run needs its own `--user-data-dir`.

To try it yourself: set `"deepdive": true` in `features.json` of the data folder you run with, start a dev
run (`VITE_DEV_SERVER_URL=http://127.0.0.1:5173 AUTOBOT_HOME=<folder> electron . --user-data-dir=<folder>/ud`),
open DevTools and call `await autobot.deepdive('see', { app: 'Finder' })` then
`await autobot.deepdive('act', { id: 'e5' })`; the Allow Computer Use card appears first unless
`autoApproveAgentTools` is on. The model-facing tools arrive in phase 2.

## 8. Decisions for the owner

1. **Ship shape**: part of Akron Code behind a flag (recommended, §5.3) or a companion menu-bar app.
2. **Default mode**: tree-first with marks (recommended) or keep vision-first and add the tree as a tool.
3. **Voice**: push-to-talk only (recommended for privacy and allowance) or an always-listening option.
4. **Speech**: on-device STT first (whisper.cpp / ONNX) with a provider as opt-in, or provider by default.
5. **Background mode**: allow `CGEventPostToPid` actions on unfocused apps (faster, pointer stays with the
   user, but some apps ignore them) or always bring the app forward.
6. **Grant granularity**: per app (recommended) or keep the global tiers.
7. **Windows/Linux helper language**: C# (UIA is native there) and Python `gi` (AT-SPI), or one Rust helper.

## 9. Sources

- OpenAI, "Meet Skydive" (14 Dec 2026, updated 18 Dec): https://openai.com/index/meet-skydive
- OpenAI Help, "Using Skydive on Mac and Windows": https://help.openai.com/articles/20001745
- OpenAI Deployment Safety Hub, GPT‑6.1 Terra addendum, Skydive appendix: https://deploymentsafety.openai.com/gpt-6-1-terra/skydive
- Press: TechCrunch https://techcrunch.com/2026/12/14/openais-skydive-offers-high-speed-voice-controlled-computer-use/ · CNBC https://www.cnbc.com/2026/12/14/openai-rolls-out-skydive-lets-users-control-computer-by-talking-to-it.html · VentureBeat https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime · Digital Trends (Windows) https://www.digitaltrends.com/computing/chatgpt-skydive-has-landed-on-windows-and-chatgpt-plus-users-are-also-getting-a-brief-taste-for-free/
- Freefall: https://github.com/walidboulanouar/freefall (MIT; studied at commit 67d3757, clone read with `cat`/`grep` only, nothing executed)
- Structural inspection of `/Applications/ChatGPT.app` 26.1215.41732: `plutil`, `codesign -d --entitlements`, `otool -L`, `nm -u` on `Resources/Skydive.app` and `SharedSupport/SkydiveHelper.app`; no decompilation, no string or asset extraction.
