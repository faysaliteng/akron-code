# Resource diet (plan item 46r)

Owner, 3 Dec 2026: "we need to find a way that our desktop and mobile will consume less ram and system resource".

What we measured on 3 Dec, with the app idle and nothing running:

- the window's renderer used about 33% CPU and the GPU helper 22–28%;
- the Akron Tiny helper held about 2 GB of memory while nobody used it.

This item changes what the app does while it is idle or cannot be seen. Nothing looks different while something is working; the dark carbon design is unchanged.

**Still to do: measure the installed app.** The numbers below are what we expect from the code changes. Nobody has measured them in the installed build yet. The lead does that with Activity Monitor (or `top -pid`) on an idle window, a hidden window and a minimized window, before and after.

## 1. Animations that ran for ever

We searched `src/` for `animation:`, `@keyframes`, `infinite` and SVG `<animate repeatCount="indefinite">`. Most endless loops were already tied to a state such as `.running`, `.working`, `.streaming`, `.busy`, `:hover`, or to an element that exists only while something works. Three ran all the time:

| What | Where | Why it cost so much | Now |
|---|---|---|---|
| The composer's magic wand: the wand moves and three sparkles twinkle | `src/styles/app-4-team-ide.css` | always on screen, so the window drew 60 frames a second | moves only while it works (`.busy`), on hover, or on keyboard focus |
| The welcome-screen mark (`FullMark`): 6 CSS loops and 14 SMIL `<animate>` loops behind a gooey blur filter | `src/utils/appHelpers.jsx` | the blur filter was redrawn on the main thread for every frame of about 20 animations, whenever a chat was empty (also on the IDE welcome screen) | moves only while `active` or on hover; at rest the SMIL elements are not rendered at all |
| The titlebar's agent icon: floats, blinks and glints, with a drop-shadow filter | `src/components/Icon.jsx` (inline style), switched in `src/styles/resource-diet.css` | always on screen; with the filter, every frame was a repaint | moves only while an agent works (the brand next to it has `.is-working`) or while the pointer is on the Agent button |

When these are still, each one shows its normal rest pose. With `prefers-reduced-motion: reduce` none of the three moves at all; before, the welcome mark's SMIL loops ignored that setting.

### Window classes, set from one place

`src/utils/visibilityTimers.js` (installed at start in `src/main.jsx`) sets three classes on `<html>`:

- `app-hidden`: the window cannot be seen (minimized, hidden, on another space, or fully covered). This comes from `document.visibilityState` and from the main process (see 4). **Every CSS animation is paused**: `animation-play-state: paused !important` on `*`, `::before` and `::after`. A paused animation goes on from where it stopped.
- `app-blurred`: the window is visible, but another app has the focus. The decorative loops (wand, agent icon, welcome mark) hold still. Spinners and pulses that mean "working" keep going, so a glance at a background window still shows the truth.
- `app-idle`: nobody has moved the mouse or pressed a key for 2 minutes. The same decorative loops hold still. Any input wakes the window at once.

The idle check uses one timer. Input only records the time, so a moving mouse never creates a timer per event.

## 2. Timers and pollers

`setVisibleInterval(fn, ms, { hiddenMs, idleMs })` from the same helper works like this:

- It **pauses while the window is hidden**. If `hiddenMs` is given, it slows down instead of stopping.
- If `idleMs` is given, it backs off while the user is idle.
- When the window comes back, it **runs once at once** if a tick was missed. After that it keeps its normal pace.

Converted, because their work is only useful while someone can see it:

| Site | Interval | Hidden |
|---|---|---|
| Mission Control health check (`healthPoller.js` via `timers: visibleTimers`) | 10 s, sends up to 60 chats over IPC | paused |
| `useTicker` (elapsed time, live spinners) | 0.5 s | paused |
| LiveProgress clocks (2) | 0.2 s / 0.3 s | paused |
| Voice recording seconds | 0.25 s | paused (the time is worked out from the start, so it is still right) |
| Automations live clock | 1 s | paused |
| Environment panel "Now running" | 1 s | paused |
| Remote Control row, phone link card, pairing code | 4 s / 3 s / 1 s | paused; the first two back off to 20 s / 15 s while idle |
| Settings: browser-extension status, pool health, Tiny card, Tiny data | 3 s / 3 s / 1–5 s / 8 s | paused; back off to 15 s / 15 s / 30 s / 30 s while idle (not while Tiny installs) |
| First run: agent sign-in status | 4 s | paused (asks again at once on return) |
| Plugins "needs attention" count, teammate clock | 60 s | paused |
| IDE snapshot for the agent (`IdeWorkbench.jsx`) | 1.5 s | **every 6 s**, because the agent still reads it while the window is hidden |

`healthPoller.js` itself is unchanged. The poller is still made once, with an empty dependency list, and never has two calls in flight. That is the fix for the 3 Dec freeze. Only its timers object changed.

Left as they were, on purpose:

- **Timers that must keep running while hidden.** The scheduled "continue" in `App.jsx` sends a message when its time comes. The licence check (6 h) and the sign-in-window watcher in Settings also stay.
- **Short-lived timers that the user starts.** These are session replay and the sidebar hover-card check (400 ms, and only while a card shows).
- **Files that other items in flight are changing.** These are `StatusBar.jsx` (item 69), `PlanUsageCard.jsx` and `PlanUsagePanel.jsx` (item 72), `NotificationCenter.jsx` and `StorageSection.jsx`. Each one is a 30 s clock or poll, and each can switch to `setVisibleInterval` with a one-line change once those items land.
- **Main-process pollers.** These are the scheduler (30 s), the scheduler lease (10 s), the updater (hours), model keep-alive (10 min), the folder watch (3 min), housekeeping (daily) and the extension-bridge pings. They do real work whether the window is open or not, and they are already slow and `unref()`'d.

## 3. Akron Tiny: starts on first use, stops when unused

`electron/akron-tiny.js` and `electron/ipc/ipc-features.js`:

- **No warm start.** Before this change, the helper started 6 seconds after launch, and it also started right after an install. Because no request had armed its idle timer, it held the model until the first request, which might never come. That was the 2 GB. Now nothing starts it before a request. It loads in under a second.
- **It stops after N minutes unused.** The setting is in Settings → Akron Tiny, "Stop when unused for": 2, 5, **10 (default)**, 15, 30 or 60 minutes. It is stored as `idleMinutes` in `akron-tiny/state.json`, next to the on/off switch, which it keeps. The idle clock starts again when the helper starts and after every answer. If the clock runs out while a request is still being answered, it waits for the answer instead of cutting it off.
- **It restarts without the user noticing.** The next greeting or recap starts the helper again.
- The IPC action is `akronTiny('idle:<minutes>')`. The status now includes `idleMinutes`, `idleChoices` and `lastUsedAt`.

Expected effect: about 2 GB less memory whenever Tiny has not been used for 10 minutes, including from launch onward.

## 4. Electron

- `electron/window-power.js` is attached to every main window in `createWindow`. It sends `{ type: 'window-state', hidden, focused }` on the existing `autobot:event` channel on `hide`, `show`, `minimize`, `restore`, `blur` and `focus`, but only when the state actually changes, and again after a reload. Chromium does not always report a hidden page at once (Cmd+H on macOS, minimize on Windows). This event fills that gap. The preload is unchanged.
- **Background throttling stays on.** No window sets `backgroundThrottling: false`, except verify-ui's short-lived offscreen capture window, which needs it to render while hidden and is closed after the check. No switch turns off renderer backgrounding or occlusion detection. A test pins all of this.
- **GPU features:** no new command-line switches. Turning off GPU compositing would move work onto the CPU and change how the app looks. The GPU cost we found came from the filtered, always-on SVG loops in step 1, and those are fixed. The 11 `backdrop-filter` surfaces are static, so they cost GPU time only when something beneath them repaints. We left them alone to keep the carbon look exactly as it is.

## 5. Phone app (Akron Remote, `mobile/`)

- The native shell, `mobile/src/native.js`, has no timers.
- The page code comes from `website/public/remote/remote.js`. In the app it polls nothing: the 5-second computer list is skipped when the page runs natively, and the 1.5-second sign-in poll runs only while a sign-in request is open.
- It sends no heartbeats. It keeps one WebSocket to the relay, which reconnects with a back-off of 1 s doubling up to 30 s. The only steady timer is a page-version check every 30 minutes.
- iOS suspends the WebView in the background, and Android's WebView throttles hidden pages.
- **No change was needed.** One possible follow-up for the site's owner: in `remote.js`, do not schedule a reconnect while `document.visibilityState === 'hidden'`, and reconnect on `visibilitychange`. That would stop reconnect attempts on Android when the relay drops a backgrounded socket. That file is outside this item's scope.

## Tests

- `test/resource-diet-css.test.js` scans every stylesheet and inline `<style>` under `src/`. Each endless animation must be guarded (`:hover`, `.busy`, `.running`, `.streaming` and so on) or be on an element listed as existing only while something works. The test checks itself against a sample with unguarded rules, including one inside `@media`. It also covers:
  - the wand, agent icon and welcome-mark guards;
  - that SMIL loops render only while live;
  - the `app-hidden` pause rule;
  - that the `app-*` classes are set in one place only;
  - reduced motion.
- `test/resource-diet-timers.test.js` uses a fake clock and a fake DOM. It covers:
  - the classes for hidden, blurred, idle and main-process window state;
  - `setVisibleInterval`: pause, catch up once, `hiddenMs`, `idleMs`, clear;
  - the health poller pausing while hidden and checking once on return;
  - `window-power.js` sending each change once;
  - the wiring, including that throttling stays on;
  - each converted timer site.
- `test/resource-diet-tiny.test.js` uses a fake helper process and node's mock timers. It covers:
  - the default of 10 minutes, the cap, and that the setting keeps the on/off switch;
  - start on first use, stop after the idle minutes, restart on the next request;
  - a helper started without a request still stopping;
  - a request that is still being answered never being cut off;
  - a new setting applying to the running helper;
  - no warm start in the IPC code;
  - the settings control.
