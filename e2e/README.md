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

The app is started with **its own data folder**: `AUTOBOT_HOME` is `AKRON_E2E_AUTOBOT_HOME`
when set, else a fresh temp folder (printed at the start). A copy of the app that is already
running is closed first by the `launch` scenario, so the one under test uses that folder. The
owner's real `~/.autobot` is never touched: the scenarios that write app data (memory,
custom-tool, image, video) refuse to run against a copy the robot did not start, or when
`AKRON_E2E_AUTOBOT_HOME` is the real folder, unless `AKRON_ROBOT_ALLOW_REAL_HOME=1` says so on
purpose. For the AI scenarios point `AKRON_E2E_AUTOBOT_HOME` at a folder made for the robot
(start the app once with that `AUTOBOT_HOME`, sign in with the test account, add a model).

A scenario that cannot run is reported as **skipped**, never as a pass (sign-in with no gate to
exercise, or no test account file); a run in which no scenario ran exits 2. A cleanup that
fails is a failed `cleanup` step of its scenario.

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

## Requirements (Windows)

- Akron Code installed (the NSIS default is `%LOCALAPPDATA%\Programs\Akron Code`; set
  `AKRON_E2E_APP_PATH` for another place).
- Windows PowerShell 5.1 (on every Windows 10/11). The driver uses the .NET
  **UI Automation** client and `SendInput`; there is no permission prompt.
- An **interactive, unlocked desktop session**. UI Automation and `SendInput` do not
  reach a service session or a locked screen, so a CI runner must run as a normal
  logged-in user (`run.cmd` in an auto-logon session, not the Windows service), with
  the screen saver and lock off.
- Display scaling can be anything: the driver is DPI-aware.

## Requirements (Linux)

- Akron Code installed: the `.deb` / `.rpm` puts `akronbot` on `PATH`; for an AppImage set
  `AKRON_E2E_APP_PATH` (and `APPIMAGE_EXTRACT_AND_RUN=1` without FUSE 2).
- `python3-gi`, `gir1.2-atspi-2.0`, `at-spi2-core` (the **AT-SPI** bus), `xdotool`
  (real X11 input; AT-SPI's own events are the fallback), and for screenshots
  `gir1.2-gtk-3.0` or ImageMagick. Debian/Ubuntu/Kali:
  `sudo apt install python3-gi gir1.2-atspi-2.0 at-spi2-core xdotool wmctrl imagemagick`.
- An **X11** session (a desktop, or Xvfb with a window manager such as openbox).
  Wayland gives AT-SPI clients no screen coordinates.
- The robot starts the app with `--force-renderer-accessibility` and
  `ACCESSIBILITY_ENABLED=1`, without which Chromium hides its web content from AT-SPI.
  GNOME users can also turn on `gsettings set org.gnome.desktop.interface toolkit-accessibility true`.

## One runner, three drivers

| OS | Driver | Finds controls with | Input |
|---|---|---|---|
| macOS | `robot/akron-drive.swift` | Accessibility API | CGEvent |
| Windows | `robot/akron-drive.ps1` | UI Automation | SendInput |
| Linux | `robot/akron-drive.py` | AT-SPI | xdotool (AT-SPI fallback) |

All three answer the same commands (`trusted`, `front`, `activate`, `find`, `click`,
`clickxy`, `type <app> <text>`, `key <app> <combo>`, `texts`, `setvalue`, `windows`,
`screenshot`, `closewindow`) with the same one-line JSON. Keystrokes are global, so `type`
and `key` name the app that must be in front and answer `ok:false` when another one is;
`click` answers `ok:false` when the element's centre is outside every window of the app
(off screen, behind another app, a stale tree); an unknown key name is an error, never a
guess. `e2e/robot/ctx.mjs` (the context every scenario gets, and the runner) throws on every
`ok:false`, so "the app is closed" is never read from a driver that simply failed. `robot/platform.mjs` picks the driver, maps the
scenarios' macOS roles (`AXButton`, `AXTextArea`…) to UI Automation and AT-SPI names,
turns `cmd+` into `ctrl+`, and opens deep links and the app with each OS's own tools.
A scenario that cannot run on an OS says why (`skipOn`), and the skip is printed and
shown in the report: today only Calculator Computer Use, which waits for the Windows
and Linux Computer Use helpers (Phase 3).

`test/e2e-robot-platforms.test.js` checks the mapping, the dispatch and the CI gate
with fakes; no unit test drives a screen.

## CI release gate (self-hosted runners)

`.github/workflows/build-desktop.yml` (and the release runner's copy) has an `e2e` job
after `package` on version tags. It installs the build that was just packaged
(`e2e/ci/install-app.mjs`) and runs the robot on three self-hosted machines; the
`release` job waits for it. It is **off until the owner turns it on**, so tags keep
releasing while the runners are set up:

| Setting (repository › Settings › Secrets and variables › Actions › Variables) | Effect |
|---|---|
| `E2E_GATE` = `on` | the robot runs on every tag and a failure blocks the release |
| `E2E_AI` = `on` | also the scenarios that spend model tokens (default: `--no-ai`) |

Register one runner per OS (repository › Settings › Actions › Runners › New
self-hosted runner) with these extra labels:

| Label | Machine | Notes |
|---|---|---|
| `akron-e2e-macos` | a Mac (arm64) | run the runner as the logged-in user (`./run.sh` or a LaunchAgent, not a LaunchDaemon); give the runner's `node` (and `Runner.Listener`) Accessibility and Screen Recording; the runner user must be able to write `/Applications`. |
| `akron-e2e-windows` | Windows 11 (x64 or arm64; the matching installer is picked) | auto-logon user, runner started with `run.cmd` in that session (not as a service), lock screen and sleep off. |
| `akron-e2e-linux` | Ubuntu/Debian/Kali x64 | packages above plus `xvfb` and `dbus-x11`; inside a desktop session the runner uses `DISPLAY`, otherwise the job starts Xvfb and a session bus itself. |

Each machine runs the local account server (`AKRON_E2E_ACCOUNT_API`,
`AKRON_E2E_ACCOUNT_FILE`) so the sign-in scenario signs in through the screen; in CI
(`CI` set) a missing account file fails the scenario instead of skipping it, unless
`AKRON_E2E_ACCOUNT_OPTIONAL=1`. Give each machine `AKRON_E2E_AUTOBOT_HOME` (a data folder made
for the robot; it survives the reinstall) so the app never uses the runner user's `~/.autobot`. The account server and its `dev/test-account.env` are part of
the website, which lives outside this repository: in the folder named by `AKRON_WEBSITE`,
else `../akron-website` next to this one (`cd <website>/website/app && node
--env-file=dev/test-account.env dev/mem-server.mjs`). Without that folder the sign-in
scenario is skipped with the reason. For AI scenarios add a model account on each machine.

The release runner repository is public: put these runners in a **runner group
limited to that repository and its release workflow** (organisation › Settings ›
Actions › Runner groups), so no other workflow or fork can reach the machines.
Reports are uploaded as `akron-e2e-report-<platform>` artifacts on pass and fail.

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
| git-clone | IDE › Source Control › Clone → `.git` exists on disk (the robot removes only a clone it made: its `.akron-robot-clone` marker is inside) |
| ai-reply (AI) | model replies with a random token |
| memory (AI) | memory_add / memory_delete → `memory.json` changes |
| custom-tool (AI) | CreateCustomTool → tool file (bash) + the tool's own one-off marker `ROBOT-TOOL-<id>=42` in the reply |
| computer-use (AI) | Calculator's own display shows 6,991,220 |
| image (AI) | new image in the media cache |
| video (AI) | new video in the media cache |

## Next

Windows Computer Use (UI Automation) and Linux Computer Use (AT-SPI) in the app
itself (Phase 3), which bring calc.exe / gnome-calculator variants of the
`computer-use` scenario. See `docs/ROADMAP-10.md`, Phase 0.1 and Phase 3.
