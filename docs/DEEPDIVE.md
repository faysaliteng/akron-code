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

### 5.2 Components (as built on this branch, 19 Dec 2026)

```
┌──────────────────── renderer (src/) ────────────────────┐
│ Settings → Features → "Deepdive" toggle                  │   overlay window (electron/computer-hud.js):
│ DeepdivePanel: task box, Hold to talk, ⌃Space PTT,       │   numbered element marks (showMarks / clearMarks),
│ Background / Drive, Run / Stop / Resume, live event log, │   the pill with the current step and Stop (Esc)
│ per-app grants with Revoke, audit trail                  │
└───────────────────────────┬──────────────────────────────┘
                            │ IPC autobot:deepdive  (status · see · act · run · stop · resume · grants · voice · audit · journal)
┌───────────────────────────┴──────────────────────────────┐
│ electron/ipc/ipc-deepdive.js   wiring + consent (Computer Use grants, then Deepdive's own cards)        │
│ electron/deepdive/                                                                                      │
│  loop.js        see → plan → act → settle → check; modes; user-priority pause/resume; pinned target app  │
│  planner.js     one command per line, streamed; parseLine / createLineReader / buildMessages            │
│  model.js       Akron's provider layer (llm.chatCompletion) + Akron Tiny for small decisions            │
│  perceive.js    AX view first; optional masked screenshot; 32×18 luma-grid change gate; settle          │
│  gate.js        allow / confirm / deny / handover: lexical floor, terminal lines, combos, CAPTCHA, shell │
│  grants.js      per-app grants (session or remembered, 0600 file)                                       │
│  grounding.js   id → AX action | pixel click (pid-targeted in Background mode); stale re-match          │
│  ax-snapshot.js tree → elements, ids, labels, reading order, marks, diff                                │
│  journal.js     JSONL of looks and actions (no typed text)   voice.js  ⌃Space hotkey, spoken replies    │
│  native-mac.js  Swift helper: ax_tree · ax_node · click/type/key/scroll/move (+pid) · activity          │
│  native-win.js / native-linux.js   UIA and AT-SPI helpers speaking the same protocol  (next phase)     │
└─────────────────────────────────────────────────────────────────────────────────────────────────────────┘
 native/computer-helper/AkronComputerHelper.swift 1.2.0 · electron/audit-ledger.js (hash-chained entries) · electron/ipc-confirm.js (the card)
```

**Perception.** Each turn starts with `ax_tree` on the pinned target app (budgeted breadth-first read, element
handles kept under a snapshot id). `ax-snapshot.js` keeps what a person could use, orders it by window and
reading order, gives ids `e1…eN`, renders one line per element and hands the overlay its marks. The AX diff
between two snapshots is the primary "did anything change?" signal and costs no pixels. A screenshot is
optional ("Send screenshots too"): it is reduced to a 32×18 mean-luma grid, and only when more than six
cells moved is the screen considered still changing; password fields are blacked out of the PNG, and while
one has focus no image is sent at all (frame hold). OCR for empty trees stays on the list for the next phase.

**Grounding and the action layer.** `grounding.js` resolves an id; a view older than 1.5 s is refreshed and a
rebuilt control is matched again by role and words. Action order: the element's own AX action, then a pixel
click at its centre. In **Background mode** (default) the helper posts every mouse and key event to the
target app's process (`CGEventPostToPid`), so the user's pointer never moves and they can keep working; in
**Drive mode** events go to the HID tap like the rest of Computer Use. The planner never sees the difference.

**Planner protocol.** No JSON tool calls: the model answers with plain lines (`press e12`, `type e7 "text"`,
`key cmd+s`, `scroll e5 down 3`, `open "Notes"`, `wait 800`, `see`, `say`, `ask`, `done`), at most eight per
turn. The line reader runs a command the moment its line is complete while the model is still writing the
next one, so a local model without tool calling works and the first action lands before the answer ends.
After an action the loop settles (polls the AX view until two reads agree) and, if the view changed, drops
the rest of the turn's id-based commands with a note, so ids from an old view are never pressed.

**The user has priority.** Before every action and after every look the loop asks the helper's `activity`
probe: an input event newer than our own last post (and younger than 1.2 s) or a pointer that moved means
the user is at the keyboard. The run pauses at once (the pill says why), an audit entry is written, and in
Background mode it resumes by itself after two idle seconds; Drive mode waits for Resume. The Stop pill and
the panel's Stop end the run, and so does **Cmd/Ctrl+Shift+Esc** in both modes. Bare Esc stops a run only in
Drive mode: in Background mode the keyboard is the user's, so Esc is left to their apps. While a run is live
the pill (and its Stop) stays up between steps instead of hiding after 4.5 idle seconds.
In **Drive mode** every input goes to the frontmost app, so before each input command the loop checks that
the granted (judged) app is in front; if it is not, the run pauses, brings the app forward, and skips the
command unless that app is then frontmost.

**Safety is code, not prompt.** `gate.js` gives every command a verdict before it runs: *handover* for a
password field, a CAPTCHA or a one-time code on screen; *deny* for shell lines that pipe the network into a
shell, wipe disks or disable protections; *confirm* for every line typed into a terminal, for ⌘Q / ⌘⌫ / ⌘↩ /
Return in a chat app, and through the lexical floor whenever the control's own words say send, post,
publish, pay, buy, transfer, delete, remove, empty trash, sign in, password, card, quit or log out (the same
families the browser bot asks about). Further rules from the hand-test rounds and hunt 59:

- `open` names an installed app by name (or bundle id) only: a path, a file or `file:` URL, a link or a URL
  scheme (`smb:`, `vscode:` …) is denied, since `/usr/bin/open` would run or mount it.
- A click at a bare coordinate with no known control under it asks, in every app (a coordinate on a control
  is judged by that control's words, like a press).
- Return or Enter in a browser asks (it can submit a form, send or pay) unless the focus is a search or
  address field; in a chat app or a terminal it always asks.
- `type` refuses more than 2,000 characters in one command (the model is told to type in parts), and typing
  with no idea which field has focus asks first.
- Typed text is never stored: the audit ledger and the journal record a `type` as its target and its length
  (`type e7 (12 chars)`); only the approval card shows the text itself, so the owner approves the real text. Confirmations are the existing approval card (`ipc-confirm`) with a
Deepdive wording in all eight UI languages; before the first action in an app the same card asks "Let
Deepdive work in <app>?" and the grant lasts the session (or is remembered). Every run, grant, approval,
decline, handover and pause goes to the hash-chained audit ledger (`actor: deepdive`) and to the journal.

**Voice.** Listening is Akron's existing path, unchanged: a provider endpoint if one is set, local
whisper.cpp if installed, else the built-in ONNX Whisper in the window (whisper-tiny.en, about one second for
a short phrase). The panel has Hold to talk; `voice.js` adds a global push-to-talk key (⌃Space, press to
start, press again to stop, since a global shortcut has no key-up) that the panel follows. `say "…"` lines
are shown, and spoken through Akron's speaker when asked.

**Model-agnostic.** The planner's provider is whatever a chat turn would use (`provider-hydrate
.resolveRuntimeForTurn`): the saved provider, else the first signed-in account or local model. Small typed
decisions go to Akron Tiny when it is ready, else to the same provider.

**Measured latency (dev run, 19 Dec).** AX view of Calculator 30 elements: ~90 ms helper round trip;
element press via AX action 6–29 ms; typed string of four characters 216 ms; model turn 4–7 s with the
owner's default account. A 13-press Calculator task completes in ~16 s including two model turns.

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
| **1 (built)** | `ax_tree`/`ax_node` in the Swift helper; `ax-snapshot.js`, `grounding.js`, `journal.js`, `native-mac.js`; IPC `autobot:deepdive` behind the `deepdive` flag; probe script | 3 new test files (snapshot, grounding, wiring) with fake native layers; helper source and client timeouts asserted | `node scripts/deepdive-probe.js see --app Finder`; `flow --act eN` on a harmless control; check the journal |
| **2 (built)** | `perceive.js` (marks painted on the screenshot via the HUD overlay, change gating), hit-test by point, settle-by-change, `gate.js` (per-app grants, lexical floor, decider), `loop.js` with streamed actions, `deepdive_see`/`deepdive_act` tools for the model, Security & Audit drawer entries | gate rule table tests (every browser-bot rule has a Deepdive twin), loop tests with a scripted fake app, 50-task desktop eval extended with id-based tasks | Finder, Notes, System Settings, Mail draft (must ask before Send), a password field (must refuse), takeover by moving the mouse |
| **3 (built, macOS)** | `voice.js`: push-to-talk, on-device STT first, spoken confirmations, voice stop; background mode (`CGEventPostToPid`) where the app accepts it; OCR fallback | STT/TTS adapters mocked; PTT state machine; background-mode fallback to drive when the app ignores events | dictate three tasks end to end; speak "stop" mid-task; a game or canvas app that has no tree |
| **4 (next)** | Windows UIA helper and Linux AT-SPI helper speaking the same protocol; schema test across the three | protocol conformance tests; fixture trees from each OS | Windows 11 and Ubuntu VMs (Autosana cloud devices for mobile stay separate) |
| **5 (partly built: panel, grant cards)** | Polish: Deepdive pill UI, per-app grant cards, latency budget in `perf-budgets.json`, docs and a public comparison | perf budgets; e2e robot | daily use for a week; ship behind the flag, then on by default |

## 7. What is on this branch (phases 1–3, macOS)

### 7.1 Phase 1 record

- `native/computer-helper/AkronComputerHelper.swift` (version 1.1.0 at the time; now 1.2.0): `ax_tree` (whole-app or focused-window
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

### 7.2 Phases 2 and 3 record (commits 7ff672a and the follow-up, 19 Dec 2026)

- `native/computer-helper/AkronComputerHelper.swift` 1.2.0: every input command takes an optional `pid`
  (events go to that process, the pointer stays put); `activity` reports idle times per input kind, the
  pointer position and `userInput` (an event newer than our own last post and younger than 1.2 s, or a
  pointer that moved). First build of 1.2.0 had `postEvent` call itself in the HID branch (every Drive-mode
  move, click, scroll and key crashed the helper with SIGSEGV); found in hand-test round 3, fixed, and the
  source test now asserts exactly one HID post inside `postEvent`.
- `electron/deepdive/perceive.js`, `gate.js`, `grants.js`, `planner.js`, `model.js`, `loop.js`, `voice.js`
  as described in §5.2; `grounding.js` passes the pid; `native-mac.js` gained `type`, `key`, `scroll`,
  `move`, `activity`.
- `electron/computer-hud.js`: a marks layer in the overlay (`window.__akronSetMarks`), exported `showMarks`
  and `clearMarks`; `hideHud` clears the marks. The overlay keeps `setContentProtection(true)` like the
  rest of the HUD, so screen recordings and screenshots do not show the marks (they are on the owner's
  screen only); the hand-test log notes how the marks were verified.
- `electron/ipc/ipc-deepdive.js`: `run`, `stop`, `resume`, `grants`, `voice`, `audit` ops; provider from
  `resolveRuntimeForTurn` (the chat turn's provider); approval and grant cards through `ipc-confirm` with
  `kind: 'deepdive'` (new wording in the eight UI languages).
- Renderer: `src/components/deepdive/DeepdivePanel.jsx` under the new "Deepdive" toggle in Settings →
  Features (Security section); strings in `en.json` and the seven locale files; `deepdive` is resettable
  with the security section (`src/utils/settingsReset.js`).
- Tests: `test/deepdive-gate-planner-grants.test.js` (10), `test/deepdive-perceive-and-loop.test.js` (12),
  `test/deepdive-ipc-and-helper.test.js` (6), plus the phase-1 suites (12): 40 Deepdive tests, all with
  fakes (no screen, no model, no Electron). The computer-use, desktop, settings-reset and locale suites
  (100 tests) stay green.
- Not changed: `electron/main.js`, `src/App.jsx`.

## 10. Hand-test log (owner-style rounds on this Mac, 19 Dec 2026, CET)

Setup for every round: an isolated dev run of Akron Code (`npm run dev` + Electron with its own
`--user-data-dir` and a temporary `AUTOBOT_HOME` that was deleted afterwards), `deepdive`, `computerUse` and
`autoApproveAgentTools` on in that home, the planner on the account a chat turn would use (a Claude account
through its CLI), the task entered through the Deepdive panel's IPC, one `screencapture -V` recording per
round (`rounds/*.mov`, kept outside the repo). The approval and grant cards are Akron's native dialog; in
these rounds the Allow / Cancel button was pressed through a second helper process (a real `AXPress` on the
real card, visible on the recording), the pointer was moved through the HID tap the way a hand on the mouse
does, and the spoken phrase came from `say` through the speakers into the MacBook microphone. The owner's
own hand, voice and eyes are the next rounds (§10.1).

| # | Time | Feature | Task and what happened | Result |
|---|---|---|---|---|
| 0 | 09:26:01 | first run | Calculator, Background mode. The planner's provider was taken from `settings.provider` directly and answered 404; `resolveRuntimeForTurn` now supplies the chat turn's provider. A keystroke from 2 s earlier counted as "you typed" (no recency window); `activity` now ignores events older than 1.2 s. | fixed, rerun |
| 1 | 09:29:09 | grant card → overlay → element actions → audit | "In Calculator, compute 12 times 7 by pressing the buttons, then read the result." Turn 1: 30 elements. The card "Let Deepdive work in Calculator?" appeared at 09:29:18 and was allowed. Six `press` commands landed as AX actions in 10–49 ms each (pointer untouched), turn 2 read the display, `done "12 × 7 = 84"` at 09:29:23. Audit: `run started`, `grant granted`, `run done`. 12.1 s end to end. | pass |
| 2 | 09:31:10 | approval card for a destructive control, declined | "Press the Delete button once." The lexical floor caught the control's own word (`floor-delete`): the Deepdive card "Delete or remove this? The control says "Delete"" at 09:31:17, Cancel at 09:31:25. Nothing was pressed; audit `press e11 → declined (floor-delete)`; the model then asked whether to go on. The panel's audit trail showed entries #1–#5. During this round the pointer moved on the Mac (not by the agent): the run paused "you moved the mouse" and resumed after 13.7 s of activity. | pass |
| 3 | 09:32:43 | interrupt by moving the mouse | First attempt: the helper that moved the pointer crashed (`SIGSEGV`, the `postEvent` recursion above); the run itself completed 30 presses (123456 + 654321 = 777777). Second attempt (09:35:21): the pause landed 73 ms after the move, resumed after 1.7 s, but the next view came from Akron's own window because the grant card had brought it to the front → the target app is now pinned for every look. Third attempt (09:37:40): 15 presses, correct result, no pause (the moves came while the model was thinking). | fixed twice, rerun |
| 3b | 09:39:19 | interrupt mid-task | Same task, pointer moved right after the third press (09:39:24.131). Pause logged at 09:39:24.204 ("you moved the mouse"), automatic resume after 1.8 s, the remaining presses ran, `done "9876 × 5432 = 53,646,432"`; audit `pause → paused`. | pass |
| 4 | 09:40:36 | voice: ⌃Space push-to-talk | PTT ticked in the panel (`Control+Space` registered). ⌃Space on the keyboard tap → the panel showed "Listening… 1s" (microphone opened, no permission prompt); phrase spoken through the speakers; ⌃Space again → "Transcribing…" 6 s → empty task box. | hotkey path works, transcript empty |
| 4b/4c | 09:44:02 / 09:44:36 | voice: Hold to talk | Hold-to-talk by mouse events on the panel button: listening 4–6 s, "Transcribing…", transcript `"Uh"` in the task box after ~1 s (the built-in ONNX Whisper ran). Diagnosis: the window's `getUserMedia` keeps echo cancellation on, which removes the Mac's own speaker output from the microphone, so a phrase played by `say` reaches Whisper as noise. The same recording of the phrase (`say -o … LEI16@16000`) fed to the same `transcribeSamples` in the same window came back as "Open Calculator and Add 2 and 3." in 1.2 s. The chain works; a human voice is needed for the last step. | pass (chain), owner round pending |
| 5 | 09:45:06 | Drive mode: real keystrokes | "Press All Clear, then type 3+4= on the keyboard." AX press for All Clear (21 ms), then `type "3+4="` through the HID tap in 216 ms, display read 7, `done`. | pass |
| still | 09:46 | element overlay | A `see` of Calculator drew 30 marks; a screenshot shows Calculator and Akron but not the marks, because the overlay is content-protected (by design, like the rest of the HUD). The overlay window's own DOM was read instead: see the line under §10.1. | pass (DOM), not on recordings |

Overlay evidence (09:46): after `see` on Calculator the overlay window's DOM held 30 `.mk` marks, the first
four at `e1@107,526 16×16`, `e2@130,526`, `e3@153,526`, `e4@181,508 44×52`, matching the close / minimize /
zoom buttons and "Show Sidebar" frames the helper reported; the window was visible and the emerald glow on.

### 10.1 What the owner should try first

1. Settings → Features → tick **Deepdive**. The panel appears under the toggle.
2. Open Calculator. In the panel type "compute 12 times 7 by pressing the buttons and read the result",
   leave **Background** on, press **Run Deepdive**. Expect: the card "Let Deepdive work in Calculator?",
   then numbered marks over the Calculator buttons on your screen, the presses, and `done` in the log,
   while your pointer never moves.
3. Type "press the Delete button once" and run: expect the "Deepdive asks" card; press Cancel; open
   **Show audit trail** and see `press eN → declined (floor-delete)`.
4. Run a longer sum and move your mouse while it presses: the pill says "Paused: you moved the mouse" and
   the run goes on about two seconds after you stop.
5. Hold **Hold to talk**, say the task, let go: the words land in the task box (first use downloads the
   small speech model). Or tick **Push-to-talk key** and use ⌃Space anywhere.
6. Switch the mode to **Drive** and ask for typed input ("type 3+4= on the keyboard"): the keystrokes go
   through the normal input path.

## 11. Next phase

- Windows (UIA helper: `Invoke`/`Toggle`/`Select`/`SetValue` patterns, `SendInput`, per-window posting via
  `PostMessage` where apps accept it) and Linux (AT-SPI helper, `ydotool`/`xdotool`) speaking the same
  JSON-lines protocol; `native-win.js` / `native-linux.js`; a protocol conformance test with fixture trees.
- OCR for empty trees (Apple Vision in the helper), hit-test by point (`ax_node_by_point`), spoken
  confirmations before an irreversible step, remembered per-app grants from the panel, a Deepdive entry in
  the chat input's tool menu (needs a one-line change in `src/App.jsx` or the input bar; the panel lives in
  Settings until then).
- A physical microphone round by the owner, and a round on a second display (marks use the display's
  bounds; tested on the built-in display only).

## 12. Phase 4 (21 Dec 2026): one agent for apps and pages, speed, live perception, voice, takeover, judge, overlay, Windows and Linux

Owner's brief for this phase: match Skydive's *capabilities* with Akron's own design and code (nothing
decompiled or copied; public material and the structural notes of §2 only). Commit `4e9abd1` holds the
build, the follow-up commit the fixes the hand rounds below found.

### 12.1 What was built

- **One agent, two surfaces.** `electron/deepdive/web.js` turns Akron's Browser pane into a Deepdive
  surface: `snapshotAx` (the page's DOM, interactive elements with `@eN` refs plus the page's readable
  text, capped) is the view, `click`/`type`/`press`/`scroll`/`goto` are DOM actions, never screenshots or
  the mouse. The loop keeps one plan and one run across surfaces: `goto` moves the run to the web surface,
  `open` back to a native app; the gate adds `goto` (http(s) only), checkout pages (`confirm`, category
  `pay`) and page gates (CAPTCHA, two-factor → `handover`). `run` takes `surface: 'web' | 'native'`.
- **Speed profiles** (`speed.js`): Deliberate (one tree read per step, main model only), Balanced (a
  settled view is reused as the next view, unchanged views are not resent, routine steps go to the fast
  tier, up to six commands per model call) and Fast (the fast tier first for every step, up to eight
  commands, shorter settles). `model.js` has a fast tier: a configured small provider, else Akron Tiny's
  chat; an empty, failed or timed-out fast answer escalates to the main model in the same turn.
- **Live perception** (`watch.js`, helper 1.3.0): a ScreenCaptureKit stream (weak-linked) at a few frames
  per second, a 32×18 luma grid decides whether the screen changed, frames stay in memory, password
  fields are masked inside the helper before the JPEG is made; the perceiver settles on "the screen is
  still" instead of polling the tree. `live.js`: an optional realtime stream (OpenAI Realtime / Gemini
  Live) when the user has those providers, with the frame path as fallback — unit-tested with a fake
  socket only (no such keys on this Mac).
- **Full-duplex voice.** `src/hooks/useDeepdiveListen.js`: the microphone stays open while Deepdive
  works; speech start pauses the run before its next action (barge-in, and it stops Akron's own speech),
  the utterance goes through the on-device Whisper path and lands as a steer: stop words stop, hold words
  hold (sticky: no idle auto-resume), anything else is a note for the next plan, and a word while held
  resumes. `say` lines are spoken when "Speak replies" is on. Text steer box in the panel for the same
  path without a microphone.
- **Takeover** (`monitor.js`, helper `--monitor`): a second, listen-only event tap in its own process
  reports the user's mouse, key and scroll events (the helper's own events carry a source mark and are
  filtered out) and Esc×2; the loop pauses before the next action on any of them and stops on Esc×2, in
  the middle of a chain too.
- **Two-tier judge** (`judge.js`): rules (gate) → fast probe (Tiny, ~1.5 s cap) → reasoning tier (main
  model, 8 s cap) for the medium cases, synchronous before every risky action; `pay`, `send` and
  permanent-delete categories always stop at a card. Every verdict names its tier in the ledger.
- **Overlay guide** (`computer-hud.js`): a drawn cursor with ripple, a circle round the target, an arrow
  from the previous target, a step card ("1 / 6 · press e12 · button All Clear"); numbered marks as
  before. Content-protected like the rest of the HUD.
- **Windows and Linux** (`native.js`): a Windows UIA helper in PowerShell 5.1
  (`native/computer-helper-win/AkronUiaHelper.ps1`: UIA tree, `SendInput`, `PostMessage` to a window
  for background posting, `GetLastInputInfo`) and a Linux AT-SPI helper (`native/computer-helper-linux/
  akron_atspi.py`: AT-SPI tree, `generate_mouse_event`/`generate_keyboard_event`, no background posting)
  speaking the same JSON-lines protocol; role maps to the AX names the snapshot builder knows; the IPC
  picks the adapter by platform.
- **Chat entry**: `/deepdive <task> [--fast|--deliberate|--drive|--web]` (and `/deepdive` alone opens the
  panel) in `electron/commands.js` and `src/hooks/slashCommands.jsx`; `src/App.jsx` untouched.
- **Nothing stored but the journal**: no frames, no audio, no page text (the journal holds command
  shapes, ids, timings and verdicts).
- Tests: `test/deepdive-phase4.test.js` (17) with fakes for the monitor, the watcher, the browser, the
  realtime socket and the Windows/Linux clients; the Deepdive suites total 94 tests.

### 12.2 Hand-test log (21 Dec 2026, 13:22–13:53 CET, this Mac)

Setup as in §10: an isolated dev run (own `AUTOBOT_HOME`, own user-data dir, deleted afterwards), the
planner on the Claude account a chat turn would use (through its CLI), Akron Tiny as the fast tier, the
task given through the panel's IPC or the chat composer, one `screencapture -V` recording per round
(kept outside the repo), the approval and grant cards pressed through a real `AXPress` on the real card,
takeover events from an unmarked CGEvent poster (a hand on the keyboard). **The owner was using this Mac
during the rounds** (typing, scrolling, moving the mouse): the "paused" entries below are Deepdive
yielding to that real input, which is the takeover feature working, and they are subtracted as *paused*
time in the table.

| # | Time | Feature | What happened | Result |
|---|---|---|---|---|
| 0 | 13:22 | first run | The saved OpenAI-compatible provider answered 404: the chat path normalises its provider (trailing slash on the base URL) before a request and Deepdive did not → `…/v1chat/completions`. Fixed in `ipc-deepdive.js`. A second run with that small saved model pressed "Mode" twice and then said it could not read the element ids: on an "unchanged" turn the planner was told the view was unchanged while the history held only a one-line summary of it. Fixed: the last full view stays in the history. | fixed, rerun |
| 1 | 13:30:26 | Balanced, Background | "compute 12 times 7" in Calculator. Grant card at +12 s, allowed. 2 turns; the second model call chained six presses (5–63 ms each, AX actions, pointer untouched); `done "12 × 7 = 84"`. 31.9 s end to end of which 16.4 s paused for the owner's own typing, scrolling and mouse. | pass |
| 2 | 13:31:55 | Fast | "All Clear, then 45 plus 55". 2 turns, both on the fast tier (Tiny), seven presses in one chain, `100`. 19.1 s (2.4 s paused). | pass |
| 3 | 13:33:22 | Deliberate | "All Clear, then 9 times 8". 3 turns, 5 presses, `72`. 35.7 s (13.9 s paused). | pass |
| 4 | 13:36:06 | Esc×2 stop mid-chain + overlay | Long product; Esc Esc from the unmarked poster while the chain ran: the first Esc paused the run ("you typed") 50 ms after the fifth press, the second ended it 219 ms later (`Stopped (esc2)`); the two remaining presses never ran. Overlay DOM at that moment: 30 marks, the drawn cursor at the target. | pass |
| 5 | 13:37:09 | judge → card → Cancel | "Press the Delete button once." Card "Deepdive asks · Delete or remove this?" at +7.1 s, Cancel pressed; ledger `press e11 → declined (floor-delete)`, nothing pressed. **Bug:** the model had chained `done "Pressed the Delete button once."` behind the press and the loop ran it, so the run reported success. Fixed: a command that did not run ends its chain and the planner re-plans from the result (test `#2` of hunt 59 updated for the new rule). | fixed |
| 6 | 13:42:47 | steer: stop by words | "stop" through the steer path while the model was still thinking: the run ended 15 ms later (`Stopped (voice)`). The first attempt found that a fast-tier timeout failed the whole run; now it escalates to the main model. | pass (after fix) |
| 6b | 13:44:27 | steer: hold, resume, note | "wait, hold on" 249 ms after the first press: paused 21 ms later ("you asked me to wait"), **between two commands of one chain**; held 5.1 s with no idle auto-resume; "ok, go on" resumed 27 ms later; 12 presses, `987654 × 321 = 317,036,934`. 28.0 s (5.1 s held). | pass |
| 7 | 13:46:00 | listen while working | Panel: "Listen while working" on; the microphone opened without a prompt; a phrase from the speakers put the panel into "Understanding…" (speech detected, Whisper ran) but yielded no words — the window's echo cancellation removes the Mac's own speaker output, as found in §10 round 4; the run went on (13 presses, `335,129,720`, 23.6 s). The text path of the same steer function is round 6/6b. A human voice is the owner's round. | chain works, owner round pending |
| 8 | 13:47:31 | web surface | "Open https://example.com and tell me the main heading." The run started on the web surface with no Browser pane: the first look opened the pane (5.7 s), grant card "Let Deepdive work in Akron Browser?", `goto` through the DOM in 1.8 s, the page's title read. The view listed only the page's one link, so the heading came from the title: the web view now carries the page's readable text (capped). 31.5 s. | pass; view improved |
| 8c | 13:59:18 | web surface, page text | Same task after the fix: the view now carries `Page text: …` (1,033 characters for example.com, inside the untrusted fence); `goto` 1.1 s; answer "Example Domain". 50.3 s end to end of which 32.1 s paused for the owner's typing, mouse and scrolling. | pass |
| 9 | 13:48:56 | `/deepdive` in the chat | `/deepdive --fast In Calculator, press All Clear, then compute 6 times 7…` typed into the composer, Enter: Fast run, 5 presses, `42`, 12.3 s end to end (first plan 4.2 s). | pass |
| 10 | 13:52:48 | overlay guide | Read from the overlay's DOM right after the first press: one circle labelled `e12`, one arrow, the step card "1 / 6 · press e12 · button \"All Clear\"", the cursor moved; `3 + 4 = 7`. 22.9 s (1.8 s paused). | pass |

Checks after the rounds: full suite `GITHUB_ACTIONS=true CI=true npm test` 5,910 tests, 5,852 pass, 6 fail — three `mobile/test` suites (esbuild cannot resolve the Capacitor packages, not installed in this worktree), two that need a built `dist/` (`cross-platform-audit`, `extbridge-review-voice`; green after `vite build`), and `slash-commands` (the new `/deepdive` case had to be listed as an Akron-only extra; fixed). Typecheck 1,734 files OK, brand seal OK, evals 70/70.

Not run here: the Windows helper (no PowerShell on this Mac; the Windows 11 VM in Akron Desktop was not
running and this session found no way to start it without the owner), the Linux helper beyond a smoke test
on this Mac (`ping`/`front` answer; AT-SPI needs a Linux desktop), the realtime stream against a real
server (no OpenAI or Gemini key here), a physical microphone round.

### 12.3 Measured times (this Mac, Calculator, Claude account through its CLI as the main model, Akron Tiny as the fast tier)

| Round | Speed | Turns | Actions | End to end | Paused (user input) | Working | Per action | Plan, main | Plan, fast | Look | Action | Settle |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Balanced | 2 | 6 | 31.9 s | 16.4 s | 15.5 s | 2.6 s | 5.7 s | – | 60 ms | 21 ms | 73 ms |
| 2 | Fast | 2 | 7 | 19.1 s | 2.4 s | 16.7 s | 2.4 s | – | 7.3 s | 24 ms | 14 ms | 108 ms |
| 3 | Deliberate | 3 | 5 | 35.7 s | 13.9 s | 21.8 s | 4.4 s | 6.6 s | – | 29 ms | 18 ms | 152 ms |
| 6b | Balanced | 3 | 12 | 28.0 s | 5.1 s | 22.7 s | 1.9 s | 4.1 s | 5.9 s | 30 ms | 15 ms | 117 ms |
| 7 | Balanced | 3 | 13 | 23.5 s | 0 | 23.5 s | 1.8 s | 6.9 s | 6.9 s | 15 ms | 12 ms | 119 ms |
| 9 | Fast (chat) | 2 | 5 | 12.3 s | 0 | 12.3 s | 2.5 s | – | 5.8 s | 17 ms | 13 ms | 109 ms |
| 10 | Fast | 2 | 5 | 22.9 s | 1.8 s | 21.1 s | 4.2 s | – | 7.9 s | 20 ms | 18 ms | 110 ms |

Reading: an AX action costs 5–60 ms and a settle about 0.1 s; a look 15–60 ms (cached tree, no screenshot).
The model call is the whole cost: 4–12 s per turn whichever tier answers, because Akron Tiny's server
round trip measured 5.8–12 s here (its design target is about a second) and the Claude CLI 4–7 s.
`scripts/deepdive-bench.js [journal]` prints this table from any journal.

Against Skydive's public numbers (§2: OSWorld-Verified tasks in about 2 minutes against about 11 for the
earlier agent; "17×" and "26×" faster responses): Deepdive's actions and perception are in the same
class (tens of milliseconds, several actions per model call), its end-to-end time is bounded by the
model it is given. With a ~1 s fast tier the rounds above would run in 6–10 s working time; with the
tiers measured here they run in 12–24 s.

### 12.4 Gap table against Skydive (honest)

| Capability | Skydive (public) | Deepdive now | Status |
|---|---|---|---|
| Native apps by accessibility + screen | yes | AX tree, marks, AX actions, per-process events | **matches** |
| Web pages in the same agent | yes (its browser view) | Akron's Browser pane through the DOM, page text in the view, one plan across both | **matches** (own technique); other browsers not driven |
| Works in the background while you use the Mac | yes | `CGEventPostToPid` + AX actions, pointer untouched; pauses on your input | **matches** |
| Speed: several actions per model call, cached perception | yes | chains of up to 8, reused/unchanged views, change-gated frames | **matches** in mechanism |
| Speed: model latency | OpenAI's own streaming computer-use model | the user's provider + Akron Tiny; 4–12 s per turn measured | **short**: not Akron's to fix without a purpose-trained fast model; a ~1 s fast provider closes most of it |
| Live perception | screen stream to the model | SCK frames, change-gated, masked, memory-only; optional realtime stream (unit-tested) | **matches** in structure; realtime stream unverified against a server |
| Talk while it works, barge-in | yes (realtime audio) | mic open while working, barge-in pause, on-device Whisper, hold/resume/stop by words, spoken replies | **matches** in capability; a realtime audio model is not used (STT round trip ~1 s) |
| Takeover: mouse, keyboard, Esc×2 | yes | pause in 20–200 ms, Esc×2 stop in ~220 ms, mid-chain | **matches** |
| Safety before each action | yes (details unpublished) | rules → fast probe → reasoning tier, cards for pay/send/delete, hash-chained ledger, per-app grants | **matches or better** (ledger, grants) |
| Overlay: cursor, circles, arrows, step cards | yes | yes (content-protected: not on recordings) | **matches** |
| Windows, Linux | Windows: announced; Linux: no | helpers written, protocol-conformance tests; Windows not executed here, Linux smoke only | **unverified** |
| Stores nothing but a log | unknown | journal only; no frames, audio or page text | **matches or better** |
| OCR for empty trees, hit-test by point | likely | not yet | **short** |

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
