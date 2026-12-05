# Akron end-to-end robot

A robot that uses the **installed** Akron Code app the way a person does — real
mouse clicks and key presses, at a human pace — and checks every result
**independently of the agent**: macOS accessibility values (for example the
Calculator's own display), files on disk (`~/.autobot/memory.json`, the media
cache, a cloned `.git` folder), Akron's local API, and a screenshot per step.

It exists because a hand test of 1.7.0 found 19 bugs that unit tests missed.

## Run it

It takes over the mouse and keyboard while it runs, so it only starts on purpose:

```bash
AKRON_E2E=1 npm run e2e              # every scenario
AKRON_E2E=1 npm run e2e -- --no-ai   # skip scenarios that spend model tokens
AKRON_E2E=1 npm run e2e -- --only settings
npm run e2e -- --list                # list scenarios (safe, no screen use)
```

Leave the Mac alone while it runs. It refuses to start under `npm test`.

Each run writes `e2e/reports/<time>/index.html` (pass/fail per step, notes,
screenshots) and `results.json`. The exit code is non-zero if any scenario fails,
so a release can be blocked on it.

## Requirements (macOS)

- Akron Code installed in `/Applications`.
- The terminal (or app) that runs the robot has **Accessibility** and
  **Screen Recording** permission (System Settings › Privacy & Security).
- Xcode Command Line Tools (`swiftc`) — the native driver is built on first run.
- For AI scenarios: at least one working model account in Akron, and
  Settings › Permissions & Privacy › “Always allow everything” on (or someone
  present to answer permission cards).

## How it works

- `robot/akron-drive.swift` — the hands and eyes: walks the whole macOS
  accessibility tree of an app (Electron's web content included), finds
  controls by role/label/placeholder, and sends real CGEvent mouse/keyboard
  input (held ~50 ms, keys ~30 ms apart, real key codes plus Unicode).
- `robot/run.mjs` — runner: safety guard, home reset before each scenario
  (Agent view, Settings closed, menus dismissed), waits, screenshots, report.
- `robot/scenarios.mjs` — the scenarios. Each one acts like a user, then
  verifies with something the agent cannot fake.

## Scenarios

| Name | Checks |
|---|---|
| launch | app window on screen, `GET /health` ok |
| new-chat | New chat → empty composer |
| plan-build | clicking Plan / Build changes the selected radio |
| plus-menu | + menu items; Actions opens the slash list |
| deep-links | `akron://search`, `helio://settings` |
| settings-panels | all 25 Settings panels open (heading checked) |
| split-view | Conversation options → Open in split view → 2 windows |
| git-clone | IDE › Source Control › Clone → `.git` exists on disk |
| ai-reply (AI) | model replies with a random token |
| memory (AI) | memory_add / memory_delete → `memory.json` changes |
| custom-tool (AI) | CreateCustomTool → tool file (bash) + output 42 |
| computer-use (AI) | Calculator's own display shows 6,991,220 |
| image (AI) | new image in the media cache |
| video (AI) | new video in the media cache |

## Next

Windows (UI Automation) and Linux (AT-SPI) drivers so the same scenarios run in
the Windows 11 and Kali VMs, and a CI job that blocks tagging a release unless
the robot passes everywhere — see `docs/ROADMAP-10.md`, Phase 0.1.
