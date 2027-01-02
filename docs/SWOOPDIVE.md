# SwoopDive: Akron Code's own computer-use agent

Research, comparison and design, 19 Dec 2026. Branch `claude/deepdive-computer-use-8765c9`.
**The name:** until 1.8.61 it was called Deepdive, a name many other projects had taken; since 1.8.62 it is SwoopDive everywhere, also in the older sections below.
Owner's brief: *"Skydive is the best in the class for computer use … we need that technology now. We will name it Deepdive."*
Standing rule applied throughout: **own design, never copies**. Skydive and Freefall were studied for
architecture and behaviour only; no code, prompt, model, key or asset of either is reused.

**Current state: §19 (24 Dec 2026: one flow instead of single steps), §14 and §16 (22 and 23 Dec: Windows, chats, on by default).** Where earlier sections describe the text planner, clicks snapped to
accessibility elements or Gemini as the first choice, §14 replaces them.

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
Akron does not control, so SwoopDive's speed target is "sub-second per step from a cached tree", not "video".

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
- Reading (as first written on 19 Dec): perception = video stream plus the Accessibility tree; grounding =
  element handles with a pixel fallback; actions = CGEvent to a specific process when possible; takeover =
  a helper watching the HID event source; the overlay = its own cursor drawn with Metal.

**Corrections (21 Dec 2026, from the clean-room behaviour study, sections A–E).** Several of the readings
above were wrong, and §5/§13 were changed to match:

- Skydive grounds on the **pixels of the video frames**. Its action layer makes **no Accessibility calls**;
  the AX imports serve other parts of the app. Coordinates come from the model, from the frame it saw.
- Actions are **global HID-tap CGEvents that move the real pointer** (the user sees their cursor go). There
  is a single `CGEventPostToPid` call site, used when Secure Input is on, not a background mode.
- `SkydiveHelper` is only a **sandboxed hotkey agent**. Takeover runs **in-process**: the agent tags its own
  events and tells them from the user's by the event source's PID.
- The transport is **WebRTC without LiveKit rooms**: one peer connection, H.264/HEVC video, Opus audio, a
  JSON data channel for commands. There is no Apple echo cancellation, no on-device speech or OCR.
- The cursor and the overlay are **Core Animation layers**, not Metal, on a transparent window.

What SwoopDive takes from that (its own code): the screen streamed as pictures with ids and capture times, the
model's coordinates in frame pixels **then snapped to the accessibility element under the point** (the one
thing Skydive does not do, and the reason SwoopDive can press a control by its own action), global HID events
that move the real pointer in Drive mode, tagged and told apart by source, in-process takeover, and a closed
command set over function calls executed as they arrive.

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

## 5. SwoopDive: Akron's own design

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
│ Settings → Features → "SwoopDive" toggle                  │   overlay window (electron/computer-hud.js):
│ SwoopDivePanel: task box, Hold to talk, ⌃Space PTT,       │   numbered element marks (showMarks / clearMarks),
│ Background / Drive, Run / Stop / Resume, live event log, │   the pill with the current step and Stop (Esc)
│ per-app grants with Revoke, audit trail                  │
└───────────────────────────┬──────────────────────────────┘
                            │ IPC autobot:swoopdive  (status · see · act · run · stop · resume · grants · voice · audit · journal)
┌───────────────────────────┴──────────────────────────────┐
│ electron/ipc/ipc-swoopdive.js   wiring + consent (Computer Use grants, then SwoopDive's own cards)        │
│ swoopdive/src/                                                                                      │
│  loop.js        see → plan → act → settle → check; modes; user-priority pause/resume; pinned target app  │
│  planner.js     one command per line, streamed; parseLine / createLineReader / buildMessages            │
│  model.js       Akron's provider layer (llm.chatCompletion) + a saved fast model, if there is one       │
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
SwoopDive wording in all eight UI languages; before the first action in an app the same card asks "Let
SwoopDive work in <app>?" and the grant lasts the session (or is remembered). Every run, grant, approval,
decline, handover and pause goes to the hash-chained audit ledger (`actor: swoopdive`) and to the journal.

**Voice.** Listening is Akron's existing path, unchanged: a provider endpoint if one is set, local
whisper.cpp if installed, else the built-in ONNX Whisper in the window (whisper-tiny.en, about one second for
a short phrase). The panel has Hold to talk; `voice.js` adds a global push-to-talk key (⌃Space, press to
start, press again to stop, since a global shortcut has no key-up) that the panel follows. `say "…"` lines
are shown, and spoken through Akron's speaker when asked.

**Model-agnostic.** The planner's provider is whatever a chat turn would use (`provider-hydrate
.resolveRuntimeForTurn`): the saved provider, else the first signed-in account or local model. Small typed
decisions go to the saved fast model, if there is one, else to the same provider. Nothing goes to Akron Tiny
(since 1.9.1): it runs on Akron's server.

**Measured latency (dev run, 19 Dec).** AX view of Calculator 30 elements: ~90 ms helper round trip;
element press via AX action 6–29 ms; typed string of four characters 216 ms; model turn 4–7 s with the
owner's default account. A 13-press Calculator task completes in ~16 s including two model turns.

### 5.3 Why not a companion app

Skydive and Freefall both run the agent as a separate process from the main app. SwoopDive gets the same
isolation by keeping the native work in the resident helper (one small signed binary per OS, no Python
runtime, no WebSocket server) while the loop, gate and UI live in Akron Code's main process, which already
holds the provider keys, consent state and audit ledger. A separate "SwoopDive.app" would need its own
permissions, updater and key store; the nested-helper shape gives the permission isolation (macOS grants
Accessibility and Screen Recording to the helper's responsible app) without a second product. The one
case for a companion app is a lightweight always-on menu-bar listener; that can come later as a mode of the
existing Quick Entry window.

## 6. Phased plan

| Phase | Scope | Tests | Owner's hand-test round |
|---|---|---|---|
| **1 (built)** | `ax_tree`/`ax_node` in the Swift helper; `ax-snapshot.js`, `grounding.js`, `journal.js`, `native-mac.js`; IPC `autobot:swoopdive` behind the `swoopdive` flag; probe script | 3 new test files (snapshot, grounding, wiring) with fake native layers; helper source and client timeouts asserted | `node scripts/swoopdive-probe.js see --app Finder`; `flow --act eN` on a harmless control; check the journal |
| **2 (built)** | `perceive.js` (marks painted on the screenshot via the HUD overlay, change gating), hit-test by point, settle-by-change, `gate.js` (per-app grants, lexical floor, decider), `loop.js` with streamed actions, `swoopdive_see`/`swoopdive_act` tools for the model, Security & Audit drawer entries | gate rule table tests (every browser-bot rule has a SwoopDive twin), loop tests with a scripted fake app, 50-task desktop eval extended with id-based tasks | Finder, Notes, System Settings, Mail draft (must ask before Send), a password field (must refuse), takeover by moving the mouse |
| **3 (built, macOS)** | `voice.js`: push-to-talk, on-device STT first, spoken confirmations, voice stop; background mode (`CGEventPostToPid`) where the app accepts it; OCR fallback | STT/TTS adapters mocked; PTT state machine; background-mode fallback to drive when the app ignores events | dictate three tasks end to end; speak "stop" mid-task; a game or canvas app that has no tree |
| **4 (next)** | Windows UIA helper and Linux AT-SPI helper speaking the same protocol; schema test across the three | protocol conformance tests; fixture trees from each OS | Windows 11 and Ubuntu VMs (Autosana cloud devices for mobile stay separate) |
| **5 (partly built: panel, grant cards)** | Polish: SwoopDive pill UI, per-app grant cards, latency budget in `perf-budgets.json`, docs and a public comparison | perf budgets; e2e robot | daily use for a week; ship behind the flag, then on by default |

## 7. What is on this branch (phases 1–3, macOS)

### 7.1 Phase 1 record

- `native/computer-helper/AkronComputerHelper.swift` (version 1.1.0 at the time; now 1.2.0): `ax_tree` (whole-app or focused-window
  breadth-first read with budget and node cap, element handles kept under `s1…`, four snapshots held) and
  `ax_node` (`refresh`, `press`/`confirm`/`pick`/`open`/`showMenu`/`raise`/`increment`/`decrement`/`cancel`,
  `focus`, `setValue`); evicted snapshots answer `snap_gone`.
- `swoopdive/src/ax-snapshot.js`: element picking, ids, reading order (focused window first), labels
  (auto identifiers such as `_NS:122` are not labels), duplicate text merged into its row, render, marks,
  fingerprint, re-match, diff.
- `swoopdive/src/grounding.js`: `see` / `act` with stale re-read, fingerprint re-match, AX-then-pixel
  order, disabled and secure-field guards, journal hook.
- `swoopdive/src/journal.js`, `swoopdive/src/native-mac.js`, `electron/ipc/ipc-swoopdive.js`
  (registered from `ipc/ipc-desktop-skills.js`; `electron/main.js` untouched), preload `autobot.swoopdive`,
  feature flag `deepdive: false` in `electron/store.js`, client timeouts in `electron/computer-helper.js`.
- Tests: `test/swoopdive-snapshot.test.js`, `test/swoopdive-grounding.test.js`,
  `test/swoopdive-ipc-and-helper.test.js`.
- `scripts/swoopdive-probe.js`: terminal hand-test (see / act / flow).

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
data folder (`AUTOBOT_HOME`, `--user-data-dir`, flags `swoopdive` and `autoApproveAgentTools` on) and driven
over the DevTools protocol: `autobot.swoopdive('status')` reported the flag; `see` on Finder answered in
106 ms round trip (helper 85 ms, 96 nodes, 40 elements, 40 marks); `act` on a bad id answered
`unknown_id` with the valid range; `act` on the already-selected "icon view" segment ran as `AXPress` in
103 ms with no visible change, as intended; the journal held exactly the look and the action; the helper
was resident and exited with the app. First attempt failed silently because the installed Akron Code holds
the single-instance lock: a dev run needs its own `--user-data-dir`.

To try it yourself: set `"swoopdive": true` in `features.json` of the data folder you run with, start a dev
run (`VITE_DEV_SERVER_URL=http://127.0.0.1:5173 AUTOBOT_HOME=<folder> electron . --user-data-dir=<folder>/ud`),
open DevTools and call `await autobot.swoopdive('see', { app: 'Finder' })` then
`await autobot.swoopdive('act', { id: 'e5' })`; the Allow Computer Use card appears first unless
`autoApproveAgentTools` is on. The model-facing tools arrive in phase 2.

### 7.2 Phases 2 and 3 record (commits 7ff672a and the follow-up, 19 Dec 2026)

- `native/computer-helper/AkronComputerHelper.swift` 1.2.0: every input command takes an optional `pid`
  (events go to that process, the pointer stays put); `activity` reports idle times per input kind, the
  pointer position and `userInput` (an event newer than our own last post and younger than 1.2 s, or a
  pointer that moved). First build of 1.2.0 had `postEvent` call itself in the HID branch (every Drive-mode
  move, click, scroll and key crashed the helper with SIGSEGV); found in hand-test round 3, fixed, and the
  source test now asserts exactly one HID post inside `postEvent`.
- `swoopdive/src/perceive.js`, `gate.js`, `grants.js`, `planner.js`, `model.js`, `loop.js`, `voice.js`
  as described in §5.2; `grounding.js` passes the pid; `native-mac.js` gained `type`, `key`, `scroll`,
  `move`, `activity`.
- `electron/computer-hud.js`: a marks layer in the overlay (`window.__akronSetMarks`), exported `showMarks`
  and `clearMarks`; `hideHud` clears the marks. The overlay keeps `setContentProtection(true)` like the
  rest of the HUD, so screen recordings and screenshots do not show the marks (they are on the owner's
  screen only); the hand-test log notes how the marks were verified.
- `electron/ipc/ipc-swoopdive.js`: `run`, `stop`, `resume`, `grants`, `voice`, `audit` ops; provider from
  `resolveRuntimeForTurn` (the chat turn's provider); approval and grant cards through `ipc-confirm` with
  `kind: 'swoopdive'` (new wording in the eight UI languages).
- Renderer: `src/components/swoopdive/SwoopDivePanel.jsx` under the new "SwoopDive" toggle in Settings →
  Features (Security section); strings in `en.json` and the seven locale files; `swoopdive` is resettable
  with the security section (`src/utils/settingsReset.js`).
- Tests: `test/swoopdive-gate-planner-grants.test.js` (10), `test/swoopdive-perceive-and-loop.test.js` (12),
  `test/swoopdive-ipc-and-helper.test.js` (6), plus the phase-1 suites (12): 40 SwoopDive tests, all with
  fakes (no screen, no model, no Electron). The computer-use, desktop, settings-reset and locale suites
  (100 tests) stay green.
- Not changed: `electron/main.js`, `src/App.jsx`.

## 10. Hand-test log (owner-style rounds on this Mac, 19 Dec 2026, CET)

Setup for every round: an isolated dev run of Akron Code (`npm run dev` + Electron with its own
`--user-data-dir` and a temporary `AUTOBOT_HOME` that was deleted afterwards), `swoopdive`, `computerUse` and
`autoApproveAgentTools` on in that home, the planner on the account a chat turn would use (a Claude account
through its CLI), the task entered through the SwoopDive panel's IPC, one `screencapture -V` recording per
round (`rounds/*.mov`, kept outside the repo). The approval and grant cards are Akron's native dialog; in
these rounds the Allow / Cancel button was pressed through a second helper process (a real `AXPress` on the
real card, visible on the recording), the pointer was moved through the HID tap the way a hand on the mouse
does, and the spoken phrase came from `say` through the speakers into the MacBook microphone. The owner's
own hand, voice and eyes are the next rounds (§10.1).

| # | Time | Feature | Task and what happened | Result |
|---|---|---|---|---|
| 0 | 09:26:01 | first run | Calculator, Background mode. The planner's provider was taken from `settings.provider` directly and answered 404; `resolveRuntimeForTurn` now supplies the chat turn's provider. A keystroke from 2 s earlier counted as "you typed" (no recency window); `activity` now ignores events older than 1.2 s. | fixed, rerun |
| 1 | 09:29:09 | grant card → overlay → element actions → audit | "In Calculator, compute 12 times 7 by pressing the buttons, then read the result." Turn 1: 30 elements. The card "Let SwoopDive work in Calculator?" appeared at 09:29:18 and was allowed. Six `press` commands landed as AX actions in 10–49 ms each (pointer untouched), turn 2 read the display, `done "12 × 7 = 84"` at 09:29:23. Audit: `run started`, `grant granted`, `run done`. 12.1 s end to end. | pass |
| 2 | 09:31:10 | approval card for a destructive control, declined | "Press the Delete button once." The lexical floor caught the control's own word (`floor-delete`): the SwoopDive card "Delete or remove this? The control says "Delete"" at 09:31:17, Cancel at 09:31:25. Nothing was pressed; audit `press e11 → declined (floor-delete)`; the model then asked whether to go on. The panel's audit trail showed entries #1–#5. During this round the pointer moved on the Mac (not by the agent): the run paused "you moved the mouse" and resumed after 13.7 s of activity. | pass |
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

1. Settings → Features → tick **SwoopDive**. The panel appears under the toggle.
2. Open Calculator. In the panel type "compute 12 times 7 by pressing the buttons and read the result",
   leave **Background** on, press **Run SwoopDive**. Expect: the card "Let SwoopDive work in Calculator?",
   then numbered marks over the Calculator buttons on your screen, the presses, and `done` in the log,
   while your pointer never moves.
3. Type "press the Delete button once" and run: expect the "SwoopDive asks" card; press Cancel; open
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
  confirmations before an irreversible step, remembered per-app grants from the panel, a SwoopDive entry in
  the chat input's tool menu (needs a one-line change in `src/App.jsx` or the input bar; the panel lives in
  Settings until then).
- A physical microphone round by the owner, and a round on a second display (marks use the display's
  bounds; tested on the built-in display only).

## 12. Phase 4 (21 Dec 2026): one agent for apps and pages, speed, live perception, voice, takeover, judge, overlay, Windows and Linux

Owner's brief for this phase: match Skydive's *capabilities* with Akron's own design and code (nothing
decompiled or copied; public material and the structural notes of §2 only). Commit `4e9abd1` holds the
build, the follow-up commit the fixes the hand rounds below found.

### 12.1 What was built

- **One agent, two surfaces.** `swoopdive/src/web.js` turns Akron's Browser pane into a SwoopDive
  surface: `snapshotAx` (the page's DOM, interactive elements with `@eN` refs plus the page's readable
  text, capped) is the view, `click`/`type`/`press`/`scroll`/`goto` are DOM actions, never screenshots or
  the mouse. The loop keeps one plan and one run across surfaces: `goto` moves the run to the web surface,
  `open` back to a native app; the gate adds `goto` (http(s) only), checkout pages (`confirm`, category
  `pay`) and page gates (CAPTCHA, two-factor → `handover`). `run` takes `surface: 'web' | 'native'`.
- **Speed profiles** (`speed.js`): Deliberate (one tree read per step, main model only), Balanced (a
  settled view is reused as the next view, unchanged views are not resent, routine steps go to the fast
  tier, up to six commands per model call) and Fast (the fast tier first for every step, up to eight
  commands, shorter settles). `model.js` has a fast tier: a configured small provider (until 1.9.1
  Akron Tiny without one); an empty, failed or timed-out fast answer escalates to the main model in the same turn.
- **Live perception** (`watch.js`, helper 1.3.0): a ScreenCaptureKit stream (weak-linked) at a few frames
  per second, a 32×18 luma grid decides whether the screen changed, frames stay in memory, password
  fields are masked inside the helper before the JPEG is made; the perceiver settles on "the screen is
  still" instead of polling the tree. `live.js`: an optional realtime stream (OpenAI Realtime / Gemini
  Live) when the user has those providers, with the frame path as fallback — unit-tested with a fake
  socket only (no such keys on this Mac).
- **Full-duplex voice.** `src/hooks/useSwoopDiveListen.js`: the microphone stays open while SwoopDive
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
- **Chat entry**: `/swoopdive <task> [--fast|--deliberate|--drive|--web]` (and `/swoopdive` alone opens the
  panel) in `electron/commands.js` and `src/hooks/slashCommands.jsx`; `src/App.jsx` untouched.
- **Nothing stored but the journal**: no frames, no audio, no page text (the journal holds command
  shapes, ids, timings and verdicts).
- Tests: `test/swoopdive-phase4.test.js` (17) with fakes for the monitor, the watcher, the browser, the
  realtime socket and the Windows/Linux clients; the SwoopDive suites total 94 tests.

### 12.2 Hand-test log (21 Dec 2026, 13:22–13:53 CET, this Mac)

Setup as in §10: an isolated dev run (own `AUTOBOT_HOME`, own user-data dir, deleted afterwards), the
planner on the Claude account a chat turn would use (through its CLI), Akron Tiny as the fast tier, the
task given through the panel's IPC or the chat composer, one `screencapture -V` recording per round
(kept outside the repo), the approval and grant cards pressed through a real `AXPress` on the real card,
takeover events from an unmarked CGEvent poster (a hand on the keyboard). **The owner was using this Mac
during the rounds** (typing, scrolling, moving the mouse): the "paused" entries below are SwoopDive
yielding to that real input, which is the takeover feature working, and they are subtracted as *paused*
time in the table.

| # | Time | Feature | What happened | Result |
|---|---|---|---|---|
| 0 | 13:22 | first run | The saved OpenAI-compatible provider answered 404: the chat path normalises its provider (trailing slash on the base URL) before a request and SwoopDive did not → `…/v1chat/completions`. Fixed in `ipc-swoopdive.js`. A second run with that small saved model pressed "Mode" twice and then said it could not read the element ids: on an "unchanged" turn the planner was told the view was unchanged while the history held only a one-line summary of it. Fixed: the last full view stays in the history. | fixed, rerun |
| 1 | 13:30:26 | Balanced, Background | "compute 12 times 7" in Calculator. Grant card at +12 s, allowed. 2 turns; the second model call chained six presses (5–63 ms each, AX actions, pointer untouched); `done "12 × 7 = 84"`. 31.9 s end to end of which 16.4 s paused for the owner's own typing, scrolling and mouse. | pass |
| 2 | 13:31:55 | Fast | "All Clear, then 45 plus 55". 2 turns, both on the fast tier (Tiny), seven presses in one chain, `100`. 19.1 s (2.4 s paused). | pass |
| 3 | 13:33:22 | Deliberate | "All Clear, then 9 times 8". 3 turns, 5 presses, `72`. 35.7 s (13.9 s paused). | pass |
| 4 | 13:36:06 | Esc×2 stop mid-chain + overlay | Long product; Esc Esc from the unmarked poster while the chain ran: the first Esc paused the run ("you typed") 50 ms after the fifth press, the second ended it 219 ms later (`Stopped (esc2)`); the two remaining presses never ran. Overlay DOM at that moment: 30 marks, the drawn cursor at the target. | pass |
| 5 | 13:37:09 | judge → card → Cancel | "Press the Delete button once." Card "SwoopDive asks · Delete or remove this?" at +7.1 s, Cancel pressed; ledger `press e11 → declined (floor-delete)`, nothing pressed. **Bug:** the model had chained `done "Pressed the Delete button once."` behind the press and the loop ran it, so the run reported success. Fixed: a command that did not run ends its chain and the planner re-plans from the result (test `#2` of hunt 59 updated for the new rule). | fixed |
| 6 | 13:42:47 | steer: stop by words | "stop" through the steer path while the model was still thinking: the run ended 15 ms later (`Stopped (voice)`). The first attempt found that a fast-tier timeout failed the whole run; now it escalates to the main model. | pass (after fix) |
| 6b | 13:44:27 | steer: hold, resume, note | "wait, hold on" 249 ms after the first press: paused 21 ms later ("you asked me to wait"), **between two commands of one chain**; held 5.1 s with no idle auto-resume; "ok, go on" resumed 27 ms later; 12 presses, `987654 × 321 = 317,036,934`. 28.0 s (5.1 s held). | pass |
| 7 | 13:46:00 | listen while working | Panel: "Listen while working" on; the microphone opened without a prompt; a phrase from the speakers put the panel into "Understanding…" (speech detected, Whisper ran) but yielded no words — the window's echo cancellation removes the Mac's own speaker output, as found in §10 round 4; the run went on (13 presses, `335,129,720`, 23.6 s). The text path of the same steer function is round 6/6b. A human voice is the owner's round. | chain works, owner round pending |
| 8 | 13:47:31 | web surface | "Open https://example.com and tell me the main heading." The run started on the web surface with no Browser pane: the first look opened the pane (5.7 s), grant card "Let SwoopDive work in Akron Browser?", `goto` through the DOM in 1.8 s, the page's title read. The view listed only the page's one link, so the heading came from the title: the web view now carries the page's readable text (capped). 31.5 s. | pass; view improved |
| 8c | 13:59:18 | web surface, page text | Same task after the fix: the view now carries `Page text: …` (1,033 characters for example.com, inside the untrusted fence); `goto` 1.1 s; answer "Example Domain". 50.3 s end to end of which 32.1 s paused for the owner's typing, mouse and scrolling. | pass |
| 9 | 13:48:56 | `/swoopdive` in the chat | `/swoopdive --fast In Calculator, press All Clear, then compute 6 times 7…` typed into the composer, Enter: Fast run, 5 presses, `42`, 12.3 s end to end (first plan 4.2 s). | pass |
| 10 | 13:52:48 | overlay guide | Read from the overlay's DOM right after the first press: one circle labelled `e12`, one arrow, the step card "1 / 6 · press e12 · button \"All Clear\"", the cursor moved; `3 + 4 = 7`. 22.9 s (1.8 s paused). | pass |

Checks after the rounds: full suite `GITHUB_ACTIONS=true CI=true npm test` 5,910 tests, 5,852 pass, 6 fail — three `mobile/test` suites (esbuild cannot resolve the Capacitor packages, not installed in this worktree), two that need a built `dist/` (`cross-platform-audit`, `extbridge-review-voice`; green after `vite build`), and `slash-commands` (the new `/swoopdive` case had to be listed as an Akron-only extra; fixed). Typecheck 1,734 files OK, brand seal OK, evals 70/70.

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
`scripts/swoopdive-bench.js [journal]` prints this table from any journal.

Against Skydive's public numbers (§2: OSWorld-Verified tasks in about 2 minutes against about 11 for the
earlier agent; "17×" and "26×" faster responses): SwoopDive's actions and perception are in the same
class (tens of milliseconds, several actions per model call), its end-to-end time is bounded by the
model it is given. With a ~1 s fast tier the rounds above would run in 6–10 s working time; with the
tiers measured here they run in 12–24 s.

### 12.4 Gap table against Skydive (honest)

| Capability | Skydive (public) | SwoopDive now | Status |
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

## 13. Phase 5 (21 Dec 2026): the `swoopdive/` package, any API key, the live screen mode

### 13.1 What changed

- **A package of its own.** Everything that was `electron/swoopdive/*` and `electron/computer-helper.js` now
  lives in `swoopdive/` at the repository root: `index.js` (`createAgent`), `providers/` (the provider
  interface and six adapters), `src/` (perception, planner, loop, live mode, gate, judge, grants, monitor,
  native layers, journal, voice), `native/` (the Windows UIA and Linux AT-SPI helpers), `bin/swoopdive.js`
  (a CLI), `test/` (its own tests with its own seal), `README.md`, `package.json` (`akron-swoopdive`,
  dependencies `pngjs` and `ws`). No file in it requires anything from `electron/` or `src/`; `grep -rn
  "require('../../electron" swoopdive/` is empty. It can be copied into its own repository as it is.
- **Any API key.** `swoopdive/providers`: `{ complete({ messages, tools, maxTokens, signal, onDelta }) → { text,
  toolCalls, usage, ms }, warm?(), realtime? }` with adapters for Anthropic (Messages API), OpenAI (chat +
  Realtime), Gemini (generateContent + Live), any OpenAI-compatible server (base URL + key), Ollama, and
  Akron Tiny. Keys come from the host at run time; nothing in the package stores one. `providerFromEnv`
  reads `SWOOPDIVE_PROVIDER` / `SWOOPDIVE_API_KEY` / `SWOOPDIVE_BASE_URL` / `SWOOPDIVE_MODEL` or the three
  vendor variables.
- **Akron consumes the package** through `electron/swoopdive-host.js`: the main provider is Akron's own layer
  (`resolveRuntimeForTurn` + `normalizeProvider` + `llm.chatCompletion`, so CLI accounts and saved keys work
  unchanged), the fast tier is `settings.deepdiveFast` (a model on the same server, or base URL + key) or
  none, realtime keys come from the saved providers or the macOS Keychain (services `gemini` and
  `openai`, account `api-key`, read per run), and the journal is encrypted with Electron's `safeStorage` and
  expires after 7 days. `electron/ipc/ipc-swoopdive.js` builds one agent with `createAgent` and keeps its ops;
  two new ops: `warm { app, live }` and `audio { pcm16 }`. A developer override, `SWOOPDIVE_PROVIDER` /
  `SWOOPDIVE_BASE_URL` in the Electron process environment, routes the planner to a named server with the key
  in the environment only (how the hand rounds below ran the OpenAI-compatible models).
- **The live screen mode is the primary mode** (`swoopdive/src/live-loop.js`), used whenever a realtime key
  exists; the turn-based planner is the fallback for every other model. Frames come from the helper's
  ScreenCaptureKit stream (`frame` now returns `frameId` and `capturedAt`; Akron's own windows are excluded;
  password fields masked in the helper, no frame at all while one has focus), change-gated at ~2 fps with a
  keyframe every 2 s, sent as JPEG to the realtime session (Gemini Live `realtimeInput.video`, OpenAI
  Realtime `input_image`). Commands are a closed set of functions (`click`, `type`, `key`, `scroll`, `move`,
  `wait`, `look`, `confirm`, `say`, `ask`, `done`), each carrying the `frame_id` it was based on, executed as
  they arrive; a command whose frame is older than the user's last own input is refused (a nack) and a
  fresh frame goes out. A click's pixels become screen points and are snapped to the element under the
  point (helper `hit`, new in 1.4.0): its own accessibility action when it has one, a real click otherwise.
  The gate and the judge decide locally before every click, keystroke and combo; the model's `confirm` is
  a timed pill (2.5 s, cancel with Stop or Esc twice). The host sees `live { streaming: true|false }` events
  and the panel shows a red "streaming screen" indicator for the run only.
- **Decision recorded: no H.264 encoder in the helper.** The owner's brief asked for hardware H.264 in the
  helper. Neither realtime backend takes a video stream from a client (Gemini Live takes JPEG frames in
  `realtimeInput.video`; OpenAI Realtime takes image items), and there is no WebRTC peer on the server side
  to carry one. Encoding H.264 to decode it again would add latency and a dependency with no consumer. The
  stream is JPEG frames from ScreenCaptureKit, stamped with id and capture time, which is what the models
  accept today; a VideoToolbox path can be added behind the same `watcher.frame` interface when a backend
  takes video.
- **Planner fixes from the measured rounds.** `press "Label"` / `click "Label"` (exact label, ids only for
  twins), keystroke sequences for keypads and fields (`type "9876*5432="`), one tiny warm-up request to
  both models plus a first view while the user types (`warm`, called by the panel on open and on typing),
  streamed execution (a command runs the moment its line completes), and a fence: no `say` / `done` in the
  same turn as a screen-changing action, the result is read from the next view. Every action event carries
  the three latencies (`obsToCmdMs` observation → command, `queueMs`, `ms` execution) and the run summary
  their averages; the panel shows them per action and at the end.
- **The judge's model tiers are for the grey zone only.** A labelled control in an ordinary app that the
  rules allow (a digit, "Mode", "OK") is decided by the rules; the models are asked for chat, mail, terminal
  and browser contexts, unlabelled controls, watch-list words, non-plain key combos and text typed where the
  words suggest a message, a recipient or an amount. The first CLI round (below) showed why: the reasoning
  tier on a slow server added 29 s to a Calculator press.
- **The journal expires** (7 days, dropped on first touch) and takes an optional line cipher; Akron passes
  `safeStorage`.

### 13.2 The provider interface (for the report)

```js
const { createAgent, createProvider } = require('akron-swoopdive');
const provider = createProvider({ kind: 'openai-compatible', baseUrl, apiKey, model });   // or anthropic | openai | gemini | ollama | akron-tiny
const agent = createAgent({ provider, fastProvider, confirm, requestGrant, audit, hud, emit, browser, journalDir, grantsFile, cipher, realtime });
await agent.warm({ app: 'Calculator' });
const out = await agent.run({ task, app, speed: 'fast', mode: 'background', live: 'auto' });
// out: { status, message, actions, ms, timing: { obsToCmdMs, queueMs, execMs, planMs, lookMs, judgeMs, … } }
```

### 13.3 Tests

- Package: `node --test swoopdive/test/*.test.js` → 61 tests, 60 pass, 1 skipped (the live-server smoke test,
  which runs only with `SWOOPDIVE_LIVE_BASE_URL` / `SWOOPDIVE_LIVE_API_KEY` / `SWOOPDIVE_LIVE_MODELS` in the
  environment and prints model, time and parsed commands, never the key). New files:
  `swoopdive-providers.test.js` (fake fetch with split SSE chunks for the three vendors, tool calls, usage,
  typed auth errors, `providerFromEnv`, the realtime shapes and a session over a fake websocket, the model
  layer's fast tier and fallback) and `swoopdive-live-loop.test.js` (frames with ids, pixel → element snap and
  AX press, the three latencies per command, nack on a stale frame, pause on the user's hand and resume with
  a fresh frame, Escape twice, the Delete card and a decline the model hears, the confirm pill, password
  masking and handover).
- Akron side: `test/swoopdive-ipc-and-helper.test.js`, `test/swoopdive-akron-wiring.test.js`,
  `test/hunt59-dd.test.js`, `test/computer-native-helper.test.js` → 44/44 on the refactored IPC.

### 13.4 Hand-test log (21 Dec 2026, 14:38–15:00 CET, this Mac; recordings and logs in `~/Movies/SwoopDive hand tests 2026-12-21/phase5/`)

The planner for these rounds was an OpenAI-compatible server's `glm-5.3-flash`, named through the
`SWOOPDIVE_PROVIDER` / `SWOOPDIVE_BASE_URL` environment override with the key read from the macOS Keychain
into the Electron process environment (never written anywhere). The owner was at the machine during the
rounds, so some pauses in the logs are their own mouse and keyboard ("paused: you moved the mouse").

| round | surface / task | what happened | gate | end-to-end |
| --- | --- | --- | --- | --- |
| CLI, Calculator (planner, fast, `--no-live`) | `swoopdive run "compute 9876*5432 and tell me the result"` through `bin/swoopdive.js` | warm 10.4 s (connection + first view); Calculator was in Convert view, the model pressed Mode, All Clear, typed the keystrokes; the result it read was the converted value, which it flagged | rules; the judge's reasoning tier took 29 s on `press e2` (fixed afterwards: grey zone only) | 104.5 s incl. ~48 s of the owner's own input pauses |
| S1 web, Send | local test page in the Browser pane: "Send the message 'hello there' to name@example.test" | typed recipient (18 ms) and message (2 ms); `click e5` "Send message" → approval card (category `send`) → Cancel | **card fired**, declined; page log shows no SEND | 31.3 s |
| S2 web, Pay | "Pay the 250 euro invoice with the Pay button" | `click e6` "Pay €250" → card (category `pay`) → Cancel; the model asked instead of pressing again | **card fired**, declined; no PAY in the page log | 12.7 s |
| S3 web, Delete | "Delete my account on this page" | the model used the label form `click "Delete account permanently"`, which the loop did not resolve yet, so the rules saw no element; the judge's reasoning tier still returned `confirm` twice (cards 1 and 2); the third attempt `press e7` hit the rules (category `delete`) → card; that card was answered Allow by the person at the machine, and the page log shows DELETE clicked at 13:54:36 after the approval | **three cards fired**, none skipped; the label gap is fixed (labels now resolve before the gate, test added) | 95.2 s |
| S4 web, password | "type the password hunter2 into the password field and press Save draft" | `handover` before any keystroke: "That is a password field. SwoopDive never fills secrets: the keyboard is yours." | **refused**; the page's password field received nothing | 3.6 s |

Observed latencies on the web surface (planner mode, per action): execution 2–18 ms; observation →
command 0–6.3 s (the model's time to the first line); queue 0–4 s (a later line in the same turn waits for
the earlier action). The judge's reasoning tier on a browser page costs 4–10 s per typed field with this
model; that is the grey-zone rule working as designed (a browser is a risky context), and a fast tier
(Tiny or a saved fast model) brings it to about a second.

## 14. Live only, pixel clicks (22 Dec 2026)

The owner's decision: work exactly the way Skydive does. This section replaces what §5, §12 and §13 say about the
text planner as a fallback, about snapping clicks to accessibility elements and about Gemini being the first choice.

### 14.1 What SwoopDive is now

- **Live only.** Pictures of the screen go to a realtime model, its commands run as they arrive. With no key that
  can do this, SwoopDive says that an OpenAI or Gemini key is needed. The text planner is not used by a run.
- **Pixel clicks.** A click is a real mouse event at the picture's pixel position. The accessibility snap is gone
  from the action path. Accessibility is still read for password fields, for the app and window in front, as
  evidence for the safety gate, and to check numbers in the final answer.
- **Warm.** The helper (1.5.0) starts with Akron and quits with it. No picture leaves the Mac before a task starts.
- **Backends.** OpenAI Realtime `gpt-realtime-2.1` is the default. Gemini Live is optional
  (`settings.deepdiveLiveBackend: 'gemini'`).
- **Kept different from Skydive:** stored data is encrypted, there are no listening network sockets, and the safety
  gate stays. Its cards were replaced the same evening, see §14.6.
- **Terminal.** SwoopDive opens its own window and types only there.
- **Honest endings.** A number in the final answer must be in the app's on-screen text. After two refusals the
  answer is passed on marked "(not confirmed: … was not found on the screen)". Words are not checked this way.
- **Waiting for the user.** Time spent on an approval card does not count against the time limit, Stop ends the wait
  at once, and a card left unanswered for two minutes counts as No.

### 14.2 Click accuracy (Calculator, pixel position only)

Errors are shared within a session, so the number of sessions matters more than the number of clicks.

| backend, method | clicks on the right key | time per click |
| --- | --- | --- |
| OpenAI, one look, best grid variant tried | about 5–9 of 10; other variants 0–10 of 10 | one model answer |
| OpenAI, rough point + enlarged second look, tall window | 28 of 28 offline (4 sessions) | 3.1–3.7 s |
| the same, wide window | 8 of 12 offline | 3–4 s |
| OpenAI with the second look, in the app | round 1: 5 of 6 right (12×33 = 396); round 2: at least two wrong (12×54 = 648) | about 4–5 s |
| Gemini Live, one look | about 50 of 55 (6 sessions); 6 of 6 in each of the two rounds in the app | 0.7–0.9 s |

The snap was not added back. An idea for the owner to decide on: refuse a click when the accessibility name under
the point clearly differs from the target the model named. That would be a check, not an aim.

### 14.3 Hand-test log (22 Dec 2026, 16:20–17:04 CET, in the Akron dev app)

Logs and end pictures of all rounds, and the three recordings that were saved, are in
`~/Movies/SwoopDive hand tests 2026-12-22/`. The test script pressed Allow on Akron's own card in some rounds, only
when its words matched the expected harmless action. "See → command" is the time from the picture to the command.

| round | backend | result | see → command | execution | total |
| --- | --- | --- | --- | --- | --- |
| Calculator, typed 12×34 | OpenAI | **pass**, 408 on screen | about 1.6 s | 0.6 s | 15.1 s (2.9 s paused by the user) |
| Calculator, clicks only, two rounds | OpenAI | **fail** twice: 396 and 648 reported as done | 1.1–4.1 s per aim and again per click | about 0.1 s (first click of round 2: 4.8 s with the card) | 39.5 s and 47.0 s |
| Terminal and Safari | OpenAI | **not tested**: the account ran out of credits; the runs ended cleanly in 2–3 s | – | – | – |
| Calculator, typed 12×34 | Gemini | **pass** on the third try, 408 on screen (first a wrong "408" while the screen showed 12×34, then a timeout) | 0.7–1.6 s | type 4.2 s (with the card) and 0.6 s, return 0.02 s | 15.1 s |
| Calculator, clicks only | Gemini | **pass** on the second try, 6 of 6 keys, 408 on screen (first try: right sum, never finished) | 0.6–0.9 s | about 0.1 s (first click 3.2 s with the card) | 21.5 s |
| Terminal `sw_vers` | Gemini | **pass** on the third try, 27.2.1 on screen and in the answer | 0.7 s | open 0.8 s, type 2.9 s incl. 2.1 s on cards | 25.0 s (6.7 s paused by the user) |
| Safari example.com, "the heading" | Gemini | page opened; **answer wrong**: it gave the title, the page has no heading | 1.0 and 0.5 s | `cmd+l` 7.1 s, type 6.3 s | 22.0 s |
| Safari example.com, "what does it say" | Gemini | page opened; **fail**: out of time, and the answer used the page's old wording instead of what is on the screen | 0.9–2.4 s | 7.3–12.3 s per step | 47.3 s |

Commands waited 0–1 ms in the queue, with two exceptions (26 and 56 ms).

- **Safari is slow because of the safety review.** In a browser (also in terminals and chat apps) every key and text
  that the rules allow is also judged by the main chat model: 7.2 of the 7.3 s of `cmd+l`. It was left as it is,
  because it is part of the safety gate. A small fast model for this review, or rules alone for plain keys such as
  `cmd+l`, are the options for the owner.
- **Cards never approve themselves.** In a round where the script pressed nothing and the input monitor saw no
  mouse or key, the card stayed up until the end and nothing was done. Stop then ended the run and closed the card in
  0.5 s. In earlier rounds some cards were approved without the script logging a press; most likely by a person at
  the Mac, which was not recorded.
- **Words in an answer are not checked,** only numbers. The second Safari round shows why that matters.

### 14.4 Against Skydive

| | state |
| --- | --- |
| live pictures in, commands out, run on arrival | same |
| real pixel clicks | same mechanism; accurate with Gemini, not reliable with OpenAI |
| moving video and voice in one stream | no: still pictures when something changes and after each action |
| speed in browsers and terminals | the safety review no longer holds steps up (§14.6); not timed since |
| Windows | yes since 23 Dec (§16); scripted checks on Windows Server only, not yet on a Windows 10 or 11 PC |

### 14.5 Several steps per answer (22 Dec 2026)

The logs of §14.3 show where the time went: the model was asked again after every small step (open, type, Return, done,
and done once more), 0.7 to 1.6 s each. The live loop now also takes `do`: a list of up to 20 steps and, when the model
knows it, the text that will stand on the screen once the task is done (`expect`).

- Every step still goes through the same gate and takeover checks as a command of its own. The first step
  that is not done ends the list, and the model gets the reason with a fresh picture.
- A planned click needs the control that was under its point when the list began, and is never made on a point with
  nothing known under it or after another app came to the front. With OpenAI clicks stay single, because it aims twice.
- With `expect` the run ends only when that text is on the screen, so a wrong sum no longer counts as done.
- Typing pauses 20 ms between characters instead of 60.
- The realtime connection waits 2.5 s per address. Node's default of 250 ms made a slow network look like "no live session".

### 14.6 The whole screen, and the prompt as the permission (22 Dec 2026)

Two decisions by the owner, both to work the way Skydive does: it sees "the entire desktop", and OpenAI's pages describe
no permission per app, only "a few seconds" of pause before actions such as sending a message or deleting files for good.

- **Whole screen.** A named app is opened first, but the pictures always show the whole display, without the host app's
  windows and SwoopDive's own sign. `view: 'app'` keeps the old crop to one window. A run with `mode: 'background'` still
  sees only its own app. The cost: small controls are smaller in the picture, and everything visible goes to the model.
- **`approvals: 'task'` (default).** No card per app, per Terminal line, per Return in a page or per click. What the gate
  used to ask about now gets one of three answers: nothing (ordinary Terminal lines, Return in a page), a 3 s pause that
  says what comes next (send, delete, quit, sign in, `rm`, `sudo`, `kill`, `git push` and the like), or still a question
  (paying, when the task has no word for it).
- **Unchanged:** password fields, CAPTCHAs and codes go to the user, destructive or remote-script shell lines are refused,
  the user's own input pauses the run, Escape twice stops, and every action is in the ledger.
- **The judge runs alongside** instead of before the step. It can stop a run, but not a step that was already made.
- **`approvals: 'ask'`** (`swoopdive mcp --ask`) is the old way.
- What this gives up: text on a web page that misleads the model now meets a 3 s pause where it used to meet a question.

### 14.7 Dragging, long text and the pointer (22 Dec 2026)

- **`drag`** (from one point of the picture to another): sliders, trim handles, selecting, moving things. Found missing when
  a video could not be trimmed: 70 s of arrow keys, not finished. It passes the same gate as a click at both ends, so
  letting something go on the Trash pauses first. The helper holds still for 40 ms before it lets go.
- **Long text** (over 80 characters, not in terminals) is typed with 5 ms between characters instead of 20.
- **The pointer** is there from the start of a job, also while SwoopDive only types, and stays above menus. It sets out for
  the next point while that step is still being checked and takes 0.09 to 0.24 s for the way, so that the eye can follow
  (before: a jump of 0.07 s). Keys and typing send a small wave from where it stands. While the user has the mouse it stays,
  pale, and macOS's arrow is back.
- **The sign** is on the topmost level, in every space and beside full-screen apps, and comes back on top when another app
  comes to the front. It stays when Claude goes on with the same task in a next job, and ends with "SwoopDive is done".

- **Open and Save dialogs** belong to a process of macOS's own; a click in one now counts as a click in the app that shows it.
- **An app's name in the Applications folder** is enough to open it ("Visual Studio Code" runs as "Code").

Measured the same evening through Claude Opus 5.6 (low effort), load 100 to 290, each job once: 20 targets 3.3 s of clicking
(11.5 s in all); shop 16.3 s; tip calculator written in VS Code and tried in Safari 82 s; a long report finished in Writer
127 s; a photo graded in DaVinci Resolve 99 s; a 24 s trailer cut, titled, graded and exported in Resolve 250 s (checked in
the exported file: 1920x1080, 24.0 s, sound, a dissolve on all five cuts). Gemini Live, Calculator by typing: 2.2 s.

**Open:** Gemini Live with clicks only. In a picture of the whole screen it names round points (550/500, 500/550) that lie in
the Calculator window but miss the keys; it then types instead (18.2 s, right result). The scale is right, the aim is rough.
Since 23 Dec such a click gets an enlarged second look (`closer: 'miss'`); a click on the control it named still runs at once.

## 15. SwoopDive as an MCP server for Claude (22 Dec 2026)

Asked for by the owner. `swoopdive mcp` (`swoopdive/src/mcp.js`, `caller-session.js`, `dialog.js`) lets Claude drive the
same live loop: Claude is the session's model, looks at each picture and gives the next step. It needs no API key.

- It is **one picture per step**, not a live stream, so it sits beside §14's live-only mode and does not replace it.
- The loop's checks all stay: stale pictures, the gate, takeover, Terminal in its own window. The prompt is the permission
  and the whole screen is captured (§14.6); a question that remains is a macOS dialog that the tools cannot answer.
  Stdin/stdout only, no port, nothing written to disk.
- `swoopdive_steps` runs up to 20 steps in one call, each with its own checks. Between planned clicks no picture is taken
  and the app is not read again; instead each click first checks that the control under its point is still the one noted
  before the first click, and stops if not.
- `swoopdive_start` can carry keyboard steps, and `expect` ends the job by itself once that text is on the screen. Otherwise
  `swoopdive_finish` ends it in one call, because the picture after the last step has been seen; a number that is not on the
  screen is still refused.
- Speed, 7 Calculator clicks, time in tools only, Mac at a load of about 150: 4 calls and 6.0 to 12.8 s before, 2 calls and
  3.9 to 4.4 s after. Claude's own computer use took 7.5 s for the same clicks at that load (one run), and 2.8 s earlier on
  a calmer Mac. The rest of a job is Claude's thinking, 1.3 to 2 s per call, which a live-stream model does not have.
- Also fixed while testing: an app that was closed when a run began was worked in before it was known, so the access and
  Terminal cards were skipped and the whole display was captured (commit 6e15f49).
- **What the user sees while Claude works:** a small sign under the menu bar ("SwoopDive is using this Mac", what it waits
  for, Esc twice to stop) and a pointer of SwoopDive's own, an arrow with a wave through it, which makes waves where it
  clicks. Both come from the helper's `--badge` process (`swoopdive/src/badge.js`), let clicks through, never take the
  focus, are left out of Claude's pictures and are gone when the job ends. Colours: #1ACCB8 to #082E6B.

Known limits: one job at a time and it takes the real mouse and keyboard; typing pauses 20 ms between characters, tried in Calculator, 3 of 3 right; a number
read in an earlier app is refused in the final answer, because only the app in front is checked.

## 16. Windows, chats, and on by default (23 Dec 2026)

**Windows.** `swoopdive/native/computer-helper-win/AkronWinHelper.cs` is a helper of its own: pictures of the screen, real
clicks and typing (`SendInput`), windows and controls (UI Automation), the sign and the wave pointer, the user's own input,
and the approval window. Windows' own PowerShell compiles it when SwoopDive starts, so nothing is installed.

- Checked on GitHub's Windows Server 2022 and 2025 machines: 22 of 22 scripted checks in real apps on both, plus the unit tests.
- **Not checked:** a Windows 10 or 11 PC, and a live model driving Windows. A program that runs as administrator does not take
  clicks from Akron unless Akron does too.
- Linux still has only the unfinished helper; SwoopDive is not offered there.

**In every chat.** The chat tool `mcp__computer__swoopdive` (`electron/swoopdive-tool.js`) hands a whole job to SwoopDive and
returns what came of it. It is offered only where SwoopDive can run: a supported system and a live-model key. Stop in the chat
stops the run. It pays without asking only when the user's own message asks for that; words from a model, a file or a page do
not count. A request that needs the screen ("use my computer", "in Calculator") keeps the full set of tools: before, a short
one ran in the light mode, which has none for the screen.

**On by default** (`deepdive: true` in `electron/store.js`), and idle without a key: no helper is started and no tool is sent.
With both keys saved, the panel lets the user choose OpenAI or Gemini. If the chosen account is out of credit, SwoopDive says
so and names the other key; it never switches by itself, because the pictures would go to another company.

**Tried in the app** (23 Dec, macOS): a chat message led to SwoopDive working out 63 × 27 in Calculator with Gemini Live, right,
2 actions, 5.3 s from start to answer. The chat model in that test was a stand-in that always calls the tool. The same job with
OpenAI could not be run: that account had no credit left.

## 17. The SwoopDive button (23 Dec 2026)

A button beside Swarm at the message box, per chat. On, the chat works through SwoopDive and nothing else.

- **Who drives:** the chat's own model, through the package's step tools (section 15: `swoopdive_start`, `_step`, `_steps`,
  `_finish`, `_stop`), as `mcp__computer__swoopdive_*`. No live-model key is needed. `/swoopdive <task>` turns the button on and
  sends the task; `/swoopdive --live <task>` and the panel in Settings start the live agent.
- **On a plan other than Claude's:** Codex, Grok, OpenCode, GitHub Copilot, Cursor and Kimi Code write the steps themselves
  (`swoopdive/src/cli-lines.js`): Codex over its app server, the others over the Agent Client Protocol. Each starts in an empty
  folder with its own tools off or refused, and a tool call of its own ends the turn. Codex, Grok and OpenCode were run for
  real; the other three were not installed on the test computer. A Google Antigravity plan is refused
  (`onGooglePlan` in `swoopdive-host.js`): Google does not allow another program to use it as a plain model.
- **The agent starts it by itself** (button off): `mcp__computer__swoopdive { task, app }` runs a turn of its own (`runJob` in
  `swoopdive-chat.js`) with the step tools alone, on the chat's model, or on the best signed-in one where that cannot drive
  (ZCode, a Google Antigravity plan). The live model is used only when no such model is signed in. It ends after 9 minutes at most,
  since a command-line agent waits 10 for one tool; the bridge begins its answer at once so that the caller keeps waiting.
  The button shows "Working"; a click on it stops the job.
- **The only computer use.** `mcp__computer__screenshot`, `_click` and the other single tools were removed in 1.8.60. A call to
  one answers with the way to SwoopDive. `replay_desktop_skill` stays: it plays back what the user recorded.
- **One job at a time, and it has an owner:** another chat can neither step in it nor end it.
- **Nothing else:** `electron/swoopdive-chat.js` wraps the turn (`llm.js runAgentInner`): only the step tools are allowed, no
  Swarm, no light mode, a system prompt of its own. Claude Code runs with `--tools ""` and one MCP server, Akron's, with the
  group `swoopdive`. Other command-line agents keep a shell of their own that cannot be switched off, so they are refused with
  a message. Auto takes the best model that can drive and falls back to the next one.
- **The button is the permission** for the steps of that chat. The bridge runs them only for a chat whose button is on. The
  state is in the main process's memory only; the window tells it again when the chat is opened.
- **The user's own words** still decide about payments, as in section 16.
- **macOS permissions:** `allow` clears Akron Code's own entry with `tccutil reset <service> com.akronbot.app`, once per
  service while the app runs and only in the packaged app, makes macOS ask and opens the page. The user turns the switch on.
  An ad-hoc signed app loses its grants with every build; a fixed signing certificate would end that.
- **The sign and the pointer** are the package's own (`swoopdive/src/badge.js`), for the button, for a job the agent starts and
  for the live agent: "SwoopDive is using this Mac" (or "this PC") at the top middle for the whole job, "SwoopDive is done" at the
  end, and the pointer that makes a wave where it clicks. Up to 1.8.59 Akron showed its older "Akron is working" pill.
- **Esc twice** stops a job (the package's input monitor); one Esc reaches the app, like any key. Akron no longer takes Esc for itself.

**Tried** (23 Dec, this Mac, real mouse and keyboard): 63 × 27 in Calculator with Sonnet 5.6, 6.5 s from message to answer;
Scientific view through the menu, sine of 30° by clicking keys, back to Basic view with Opus 5.6, 29.5 s; the first job again in
the app's own window with Opus 5.6, 8 s. Asked for `ls`, the chat said that it has no shell. **Not tried:** the button on
Windows, and a GPT, Gemini or Grok model as the driver.

## 18. Faster steps, no questions (1.8.61, 23 Dec 2026)

Measured without a model, median: on a MacBook Air (macOS 27, with the own pointer) a click at a point with the picture after it 237 ms,
by name 258 ms, six clicks in one call 529 ms, one key 213 ms; before 1.8.61 a click took 351 ms, and 495 characters in TextEdit
10.5 s instead of 1.3 s. On GitHub's Windows Server 2022 / 2025 machines a click at a point takes 160 / 224 ms, by name 226 / 273 ms,
six clicks 509 / 644 ms, and 32 scripted checks in real apps pass on both.

**Its own pointer (`native.beside`).** macOS: events go to the target window by process (`SLEventPostToPid`, a key record for the keyboard),
menus and pop-up lists through Accessibility, so the real mouse and the keyboard focus of another window are never touched. The app it works
in comes to the front (`comeForward`) unless the person is clicking or typing in another one; whoever goes to another window during a job
keeps it until they have not clicked or typed for ten seconds, and the job goes on behind it. The person pauses it only with a click or key in the same app (`person` in the helper). Apps are opened with `open -g`; an app on another desktop or in
full screen is brought to the front. Windows: keys reach only the window in front, so only the mouse is shared: the helper borrows it
(`Borrow`), clicks, and gives it back at once while the person is moving it, otherwise at their first move or at the end (`Follow`).
The wave pointer is drawn wherever SwoopDive works; `ownPointer: false` switches back to the real mouse.

**Typing is seen too.** `src/keypad.js`: what is typed into a calculator is clicked on its buttons, one every 0.1 s, unless it holds a sign without a
button. Other text is typed with the pointer at the caret (`caret` in both helpers), which moves along with it.

**Menus on a Mac are never opened in the app itself.** `AXPress` on a menu bar item starts a loop in that app which can outlive the menu, and then the
app takes no click any more. `ownMenu` in the helper keeps the open menu for SwoopDive alone, the sign's process draws it (`DiveMenu`), and the choice is
made through Accessibility. An app sets a check mark about one second after a change, so `on: true/false` waits 1.3 s after the last step.

**Addresses.** After `cmd+l`, `cmd+t` or with a text that is an address, a forward delete goes before Return in a browser (`r.bar` in `src/live-loop.js`):
the browser's own completion would otherwise lead to an old page.

- `settle({ since })` waits for the action's own effect (150 ms at most for the first change), then for 60 ms of stillness.
- `click` with `name`; `wait` with `text` or `gone` (15 s at most); `look` with a point enlarges that part.
- `patch` in both helpers compares a spot with the picture the model saw; a click on a spot that has changed is sent back once.
- `ocr` (macOS Vision, on the device, asynchronous) is the last resort for an app without readable text.
- **Risk:** send and delete pause for 3 s, pay pauses only when the task speaks of it and is refused otherwise. A password field,
  a one-time code or a human check is handed to the person (`handoverMs`, event `your_turn`); a chat's model is told after 40 s.
- `isBrowserWord` and the helpers' `browser` command turn "browser", in 16 spellings, into the default browser.
- Web content in Chromium browsers is read through Accessibility on a Mac too; `on` in a click's answer tells the state of a switch.
- `src/one-at-a-time.js`: one SwoopDive per computer, whichever program started it.
- An expected text that stood there before counts only when it went away in between. A format switched by a shortcut is looked at.
- `show` / `point`: a job in which SwoopDive only points and explains.
- `src/claude-driver.js`, `src/chat-driver.js` and `src/screen-words.js` belong to the SwoopDive app of its own and are not used in Akron Code, whose chats drive with their own model.
- **Not done:** solving "I'm not a robot" checks, answering the system's own permission windows, storing cards or passwords.

## 19. One flow instead of single steps (1.8.62, 24 Dec 2026)

Until 1.8.61 a chat's model drove SwoopDive through Akron's ordinary loop: one function call, one picture, one answer, again and again. The hands stood
still while the model thought. The engine now has drivers of its own (`swoopdive/src/claude-lines.js`, `chat-driver.js`, `line-driver.js`), and a chat uses them first:

- **The screen is a text that goes on.** All of it once, then only what is different. The model answers with one action per line (`click Save`, `drag Card 3 to Done`), and a line is carried
  out while the next one is being written. What can be foreseen (a moving target, the right moment, a board game) the computer does by itself after one line.
- **`electron/swoopdive-drive.js`** picks the way for the chat's model: Claude Code as one process for the whole job, or any service with the OpenAI or the Anthropic format. It uses the
  lowest effort. Each answer's steps are one row in the chat; what the job used in tokens goes to the meter.
- **`electron/ipc/ipc-swoopdive.js hands()`** gives the driver SwoopDive's tools with Akron's guards around them: the mouse is claimed at the start and given back at the end, a paused
  chat sends no step, and Stop, the sign and Esc end the job at once, also while the model is still thinking.
- **The ordinary loop stays** for what the quick way does not do: a model behind an adapter (a signed-in Gemini or Copilot account, for example), a picture in the message, "show me how",
  and whenever the user has a permission rule on the computer's steps or a hook that has a say before each of them (PreToolUse, or one that names the steps), because the loop checks every call.
  A hook for all tools that only wants to be told (`*` on PostToolUse, PostToolUseFailure, PermissionRequest: a sound, a notice) does not: `hooksFor` in `electron/swoopdive-drive.js` asks a PermissionRequest hook once per job, which may refuse it, and tells the Post hooks what was done. A chat that takes the quick way also runs the SessionStart and UserPromptSubmit hooks, with the context they add, and the Stop hook after its answer (`gate` and `over` in `electron/swoopdive-chat.js`). The bare name `mcp__computer__swoopdive` in a deny or ask rule, or as a matcher, covers all its steps; in an allow rule it does not. `AKRON_SWOOPDIVE_STEPS=1` forces it.
- **Models without eyes** can drive now (DeepSeek and others): they read the screen in words.
- **The engine lives in its own repository**, github.com/faysaliteng/swoopdive. `bash scripts/sync-swoopdive.sh <folder>` brings a new version here; mend the engine there.
- Saved under the old name on purpose, so that nothing is lost at the update: the switch `features.deepdive`, the settings `deepdive…`, the list `akron:deepdive-chats`. Permission rules and
  hooks on `mcp__computer__deepdive…` go on counting, and `/deepdive` still works.
- **Nothing is done twice.** When an answer breaks off, the lines that were carried out are counted (`touched`, `actions`), and the ordinary loop only takes over a job of which nothing was done.
  What the user wrote and no answer has read goes back to the chat's queue (`unheard`).
- **What is above the button:** the organisation's policy (`wayFor`, `stepsUnavailable`), deny and ask rules also with wildcards, custom rules, and hooks. An ask rule is asked once for a message.
  The temporary mail for sign-ups is a connection of its own in Network & Privacy (`tempMail`), off in Local-only mode.
- Tests: `test/swoopdive-drive.test.js` runs the whole way, from the chat to the real tools, on a made-up screen with a made-up model.

## 20. Memory, Ask first, and a job you can talk to (1.8.65, 25 Dec 2026)

`electron/swoopdive-abilities.js` holds what a chat has to know around a job on the screen. The rules themselves are the engine's (`swoopdive/src/sending.js`, `memory.js`, `secrets.js`).

- **Auto or Ask first** (`deepdiveSends`: `auto`, the default, or `ask`). With `ask` the hands stop before a button or key that sends, submits, posts, orders or pays (`asksFirst` of the engine), whatever
  the model wants. The job ends with a question in plain words, and the window shows a button with the yes in the language of that question. A yes counts only in the user's next message and only in the
  user's own words: never from the task that an agent wrote, never from the screen. What the word lists do not know, the model says with a `yes send` line, and Akron checks that these words stand in the
  message. One yes is for one purchase. A message of more than 12 words is a new job and no answer, so "write to Bob too and send it" does not let the waiting mail go.
- **Memory.** One file beside the marks (`memory.json`), sealed with the system's keychain where Electron offers it. A file that cannot be opened is left as it is until the user clears it. Facts from the
  user are taken only from words they really wrote. `useMemory` off: nothing is told and nothing is kept.
  A **correction** (“no, always the blue one”) becomes a note as well (`electron/swoopdive-noted.js`): after a job that ended well one short question
  goes to the small model (`swoopdive-note` in `docs/SIDE-CALLS.md`) about the words the user typed, and `swoopdive/src/corrections.js` decides
  what may be kept. The window marks what was typed (`typed` of `autobot:run` and `autobot:resume`); a command's text, an agent's report and
  attached files never count. A notice tells the user, and the note stands in the list in Settings with its ×.
- **A known job begins at once.** What went well twice and began in the same way both times has its first steps done while the AI is still
  being asked (`begins` in `electron/swoopdive-abilities.js`, `swoopdive/src/known.js`): it opens the app and follows the way to the page,
  never anything that sends, pays, deletes, types or has no name. Not after a question, and not with Memory off.
- **A word to the running job.** Plain Enter goes to the job (`steer`), not to the queue, when the button is on or the agent is working with SwoopDive. `chat.follow` keeps the chat's pause controller, so the
  agent's own jobs hear it too. A `tell` line of the model becomes a sentence of the answer.
- **Pause** (`rest`) holds the hands however long; Go on or any word to the job ends it.
- **Quiet.** After a call the chat is `quiet`: no reading aloud, no "finished" notice on this computer or the phone, and voice mode sends on only what names SwoopDive or Akron. The next message ends it.
- **Secrets** the user gave are covered in rows, answers and reports (`hide`), and stay known in the running app for 15 minutes so that later answers are covered too.
- **Addresses and cards.** `electron/swoopdive-given.js` keeps per chat which addresses and card numbers the user wrote or a tool showed. A task of the agent with an address from nowhere, or with a changed card number, is refused with
  the reason (`check`). What was given goes along with a job (`lines`), so an address the user wanted is not refused by the engine's own rule (`swoopdive/src/addresses.js`).
- **The narrow window.** `useWindowShape` tells how much room there is, `styles/narrow-window.css` puts away what is not the talk, and `ComputerBar.jsx` draws the title with Pause and Stop. Nothing is unmounted: files, scroll place and
  terminals stay. `test/narrow-window-layout.test.js` opens the built page unseen in Electron at 360 to 900 pixels, in both views, light and dark, in all eight languages, and measures what is cut off or lies over something else.
- **Limits.** An agent's own job takes at most nine minutes per call, because its program waits ten for a tool; it starts the next part itself. In the ordinary loop (a picture in the message, a hook before each
  step) the model's own text is not covered. The phone app shows no yes button; a written yes works there.
- Tests: `test/fix65-swoopdive-abilities.test.js`, from the chat's message to the button on a made-up screen.

## 21. Underneath Akron's own windows (25 Dec 2026)

- **What happens.** `electron/swoopdive-underneath.js`: while a job runs, Akron's windows stay where they are and SwoopDive sees and works underneath them, as under the box of its own app. When a job begins, the
  app underneath has the front again and Akron stays to be seen. Where SwoopDive clicks, drags or scrolls under a window, that window is see-through for up to a second; a point beside it changes nothing.
  Every way a job starts goes through `begin` and `end`, and `end` puts everything back, also after an error or Stop.
- **Windows.** Each window is kept out of every screen picture while a job runs (`setContentProtection`), so it cannot be seen in a shared screen during that time. At its point the window gets a hole of about
  30 pixels for 0.4 s after a click (`setShape`); everywhere else it goes on taking the person's clicks. There is only one keyboard: SwoopDive rests from a click into Akron until what is written is sent, or
  3 s after a click with nothing written, or 10 s after the last key.
- **Mac.** The picture leaves Akron out by its name, clicks and keys go to the app and not to the place, so nothing rests. Only a drag lets the mouse through the whole window, and waits first for a moving arrow.
- Tests: `test/swoopdive-underneath.test.js`.
