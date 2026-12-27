# Rust version: parity with the Electron version

Made by `node scripts/tauri/parity.js --write` from the code of version 1.9.0; do not edit by hand. The reasons come from `src-tauri/sidecar/electron-shim/gaps.js`, what was seen from `docs/rust-parity-tried.json` (`scripts/tauri/seen.js`).

- **works**: seen in a running app of that system, by every proof that `scripts/tauri/proofs.js` asks for.
- **open**: the code is there and reaches no gap, but not everything of it was seen yet. "From the code" has a column of its own.
- **worse**, **missing**: known to be so.

The Rust version replaces the old one on a system when none of its features is open, worse or missing there.

## Where it was seen

| System | Commit | Where | Proofs |
|---|---|---|---|
| macOS | 236d45c | this Mac, unseen | extension-proof, first-steps-chats, first-steps-project, first-steps-setup, first-steps-user, guest-check, page-proof, smoke, tour, window-proof |

## Summary

|  | lines | macOS: works / open / worse / missing | Windows: works / open / worse / missing | Linux: works / open / worse / missing |
|---|---|---|---|---|
| Features | 47 | 39 / 8 / 0 / 0 | 0 / 47 / 0 / 0 | 0 / 47 / 0 / 0 |
| Channels | 715 | 314 / 401 / 0 / 0 | 0 / 715 / 0 / 0 | 0 / 715 / 0 / 0 |
| Electron calls and events in use | 199 | 137 / 62 / 0 / 0 | 17 / 182 / 0 / 0 | 17 / 181 / 1 / 0 |

| From the code alone | lines | macOS: works / worse / missing | Windows: works / worse / missing | Linux: works / worse / missing |
|---|---|---|---|---|
| Features | 47 | 47 / 0 / 0 | 47 / 0 / 0 | 47 / 0 / 0 |
| Channels | 715 | 715 / 0 / 0 | 715 / 0 / 0 | 715 / 0 / 0 |
| Electron calls and events in use | 199 | 199 / 0 / 0 | 199 / 0 / 0 | 198 / 1 / 0 |
| Pages and views (files) | 190 | 190 / 0 / 0 | 190 / 0 / 0 | 190 / 0 / 0 |
| Browser abilities the window uses | 20 | 20 / 0 / 0 | 20 / 0 / 0 | 20 / 0 / 0 |

## Features

| Feature | macOS | Windows | Linux | from the code | channels seen | proof | still to be seen |
|---|---|---|---|---|---|---|---|
| Chat with every AI (API keys, sign-ins, own servers, free router) | works | open | open | works | 14 / 0 / 0 of 48 | macOS: the walk through the app (tour.js): 7; macOS: a message and its answer (smoke.js): 1 | Windows, Linux: the walk through the app (tour.js); Windows, Linux: a message and its answer (smoke.js) |
| Command line agents (Claude Code, Codex, Gemini, Copilot, Kimi, Cursor, OpenCode …) | works | open | open | works | 6 / 0 / 0 of 19 | macOS: the walk through the app (tour.js): 3 | Windows, Linux: the walk through the app (tour.js) |
| Sub-agents, swarm, teammates | works | open | open | works | 9 / 0 / 0 of 20 | macOS: the walk through the app (tour.js): 4 | Windows, Linux: the walk through the app (tour.js) |
| SwoopDive with its button, bar and pointer | open | open | open | works | 4 / 0 / 0 of 12 | macOS: the walk through the app (tour.js): 1; macOS: its windows, its sign, Stop (window-proof.js): 8 | it sees a real screen (tour.js --show); Windows, Linux: the walk through the app (tour.js); Windows, Linux: its windows, its sign, Stop (window-proof.js) |
| Voice: typing, reading aloud, talking | open | open | open | works | 2 / 0 / 0 of 3 | macOS: the walk through the app (tour.js): 1; macOS: the microphone, also while the window is hidden (page-proof.js): 1 | a spoken sentence becomes text (tour.js --show); Windows, Linux: the walk through the app (tour.js); Windows, Linux: the microphone, also while the window is hidden (page-proof.js) |
| Browser pane with the agent's own tools | works | open | open | works | 5 / 0 / 0 of 30 | macOS: pages, tabs, the agent's hands, what a page may not (guest-check.js): 18; macOS: pictures of a page (page-proof.js): 2 | Windows, Linux: pages, tabs, the agent's hands, what a page may not (guest-check.js); Windows, Linux: pictures of a page (page-proof.js) |
| Live preview of the user's own app | works | open | open | works | 1 / 0 / 0 of 1 | macOS: a dev server in its frame, what goes wrong there, an element picked (guest-check.js): 4 | Windows, Linux: a dev server in its frame, what goes wrong there, an element picked (guest-check.js) |
| Browser extension in the user's Chrome | works | open | open | works | 1 / 0 / 0 of 4 | macOS: the walk through the app (tour.js): 2 | Windows, Linux: the walk through the app (tour.js) |
| VS Code extensions (views, icons, themes) | works | open | open | works | 5 / 0 / 0 of 10 | macOS: the walk through the app (tour.js): 2; macOS: windows of extensions with their background (extension-proof.js): 7 | Windows, Linux: the walk through the app (tour.js); Windows, Linux: windows of extensions with their background (extension-proof.js) |
| Terminals | works | open | open | works | 8 / 0 / 0 of 14 | macOS: the walk through the app (tour.js): 3; macOS: a command typed into the terminal (smoke.js): 1 | Windows, Linux: the walk through the app (tour.js); Windows, Linux: a command typed into the terminal (smoke.js) |
| Editor, files, search, language servers | works | open | open | works | 22 / 0 / 0 of 35 | macOS: the walk through the app (tour.js): 7; macOS: open a project, change a file, save it (first-steps.js): 7 | Windows, Linux: the walk through the app (tour.js); Windows, Linux: open a project, change a file, save it (first-steps.js) |
| Debugger and notebooks | works | open | open | works | 6 / 0 / 0 of 11 | macOS: the walk through the app (tour.js): 3 | Windows, Linux: the walk through the app (tour.js) |
| Git, pull requests, git accounts | works | open | open | works | 15 / 0 / 0 of 41 | macOS: the walk through the app (tour.js): 6 | Windows, Linux: the walk through the app (tour.js) |
| Worktrees | works | open | open | works | 7 / 0 / 0 of 10 | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |
| SSH, remote computers, containers, virtual machines | works | open | open | works | 8 / 0 / 0 of 24 | macOS: the walk through the app (tour.js): 3 | Windows, Linux: the walk through the app (tour.js) |
| Cloud tasks and sync | works | open | open | works | 3 / 0 / 0 of 30 | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |
| MCP servers and connectors | works | open | open | works | 9 / 0 / 0 of 15 | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |
| Skills, plugins, agents, hooks | works | open | open | works | 16 / 0 / 0 of 34 | macOS: the walk through the app (tour.js): 3 | Windows, Linux: the walk through the app (tour.js) |
| Memory, notebooks, documents, notepads | works | open | open | works | 22 / 0 / 0 of 32 | macOS: the walk through the app (tour.js): 4 | Windows, Linux: the walk through the app (tour.js) |
| Automations and schedules | works | open | open | works | 4 / 0 / 0 of 6 | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |
| Phone link | open | open | open | works | 1 / 0 / 0 of 8 | - | the walk through the app (tour.js) |
| Linear, BugBot, Slack relays | works | open | open | works | 4 / 0 / 0 of 12 | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |
| Pictures, films, documents, PDF | works | open | open | works | 9 / 0 / 0 of 26 | macOS: the walk through the app (tour.js): 4; macOS: two sheets with known text (page-proof.js): 1 | Windows, Linux: the walk through the app (tour.js); Windows, Linux: two sheets with known text (page-proof.js) |
| Check of made pages by eye | works | open | open | works | 1 / 0 / 0 of 1 | macOS: pictures, errors, requests, a sign-in flow (page-proof.js): 3 | Windows, Linux: pictures, errors, requests, a sign-in flow (page-proof.js) |
| Chats kept on this computer (database, search, trash, archive) | works | open | open | works | 15 / 0 / 0 of 18 | macOS: the walk through the app (tour.js): 2; macOS: old and new chats, search, a new start (first-steps.js): 7 | Windows, Linux: the walk through the app (tour.js); Windows, Linux: old and new chats, search, a new start (first-steps.js) |
| Usage, plans, storage page | works | open | open | works | 4 / 0 / 0 of 4 | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |
| Licence and sign-in to Akron | works | open | open | works | 2 / 0 / 0 of 11 | macOS: the walk through the app (tour.js): 1; macOS: the first setup of a new person (first-steps.js): 6 | Windows, Linux: the walk through the app (tour.js); Windows, Linux: the first setup of a new person (first-steps.js) |
| Permission questions and safety rules | works | open | open | works | 9 / 0 / 0 of 18 | macOS: the walk through the app (tour.js): 3 | Windows, Linux: the walk through the app (tour.js) |
| Settings, backup, repair | works | open | open | works | 7 / 0 / 0 of 13 | macOS: the walk through the app (tour.js): 3 | Windows, Linux: the walk through the app (tour.js) |
| Keyboard shortcuts | works | open | open | works | 2 / 0 / 0 of 3 | macOS: the walk through the app (tour.js): 2; macOS: a key reaches the back end (page-proof.js): 1 | Windows, Linux: the walk through the app (tour.js); Windows, Linux: a key reaches the back end (page-proof.js) |
| Quick Entry (shortcut from anywhere) | works | open | open | works | 2 / 0 / 0 of 2 | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |
| Several windows, split view | works | open | open | works | 3 / 0 / 0 of 5 | macOS: the walk through the app (tour.js): 2 | Windows, Linux: the walk through the app (tour.js) |
| Clipboard with pictures | works | open | open | works | 0 / 0 / 0 of 4 | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |
| Files dropped on the window | works | open | open | works | - | macOS: a file pulled from another window onto the app, with its place on the disk: 1 | Windows, Linux: a file pulled from another window onto the app, with its place on the disk |
| Notifications, with a click that opens the chat | open | open | open | works | 3 / 0 / 0 of 3 | macOS: the walk through the app (tour.js): 1 | macOS, Windows: a real one, clicked with the mouse (system-proof.js); Windows, Linux: the walk through the app (tour.js) |
| Tray, menus, dock | works | open | open | works | 1 / 0 / 0 of 1 | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |
| Links akron:// and helio:// | open | open | open | works | - | macOS: the walk through the app (tour.js): 1 | macOS, Windows: entered in the system, opened by another program (system-proof.js); Windows, Linux: the walk through the app (tour.js) |
| Start at login, keep awake | open | open | open | works | 1 / 0 / 0 of 1 | macOS: the walk through the app (tour.js): 1 | macOS, Windows: entered in the system and taken out (system-proof.js); Windows, Linux: the walk through the app (tour.js) |
| Updates of the app | open | open | open | works | 1 / 0 / 0 of 10 | macOS: the walk through the app (tour.js): 1 | the version people have today becomes this one, with all that it kept (over-old.js); Windows, Linux: the walk through the app (tour.js) |
| Languages of the window | works | open | open | works | - | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |
| Right-click menus | works | open | open | works | - | macOS: links, words, pictures, fields, spelling (page-proof.js): 11 | Windows, Linux: links, words, pictures, fields, spelling (page-proof.js) |
| Secrets of an Electron user are taken over | works | open | open | works | - | macOS: a saved key is opened (first-steps.js): 1 | Windows, Linux: a saved key is opened (first-steps.js) |
| Settings, chats and projects of an Electron user are taken over | works | open | open | works | - | macOS: all that a made-up user had (first-steps.js): 6 | Windows, Linux: all that a made-up user had (first-steps.js) |
| Sign-ins of the browser pane are taken over | works | open | open | works | - | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |
| Crash reports and stall watch | works | open | open | works | 1 / 0 / 0 of 6 | macOS: the walk through the app (tour.js): 2 | Windows, Linux: the walk through the app (tour.js) |
| Download and installation for this system | open | open | open | works | - | - | the package installed and started (self-check.js) |
| Everything else (channels in none of the lines above) | works | open | open | works | 0 / 0 / 0 of 197 | macOS: the walk through the app (tour.js): 1 | Windows, Linux: the walk through the app (tour.js) |

## Known to be worse or missing

| What | macOS | Windows | Linux | why |
|---|---|---|---|---|
| `PowerMonitor.getSystemIdleTime` | works | works | worse | X11 and GNOME: written, not tried; other Wayland desktops do not say it ("in use") |

## Electron calls and events not seen everywhere

| Call or #event | macOS | Windows | Linux | used in | note |
|---|---|---|---|---|---|
| `App#activate` | open | open | open | main.js |  |
| `App#before-quit` | works | open | open | ipc/ipc-cloud.js, ipc/ipc-features-2.js, last-window-guard.js, lifecycle.js +1 |  |
| `App#browser-window-created` | works | open | open | perf-probe.js, quit-guard.js, swoopdive-underneath.js |  |
| `App#browser-window-focus` | open | open | open | main.js, swoopdive-underneath.js |  |
| `App#child-process-gone` | open | open | open | crash-report.js, gpu-safe.js | Windows tells of the drawing and helper processes; WebKit repairs its own by itself and says nothing |
| `App#open-url` | works | open | open | main.js |  |
| `App#quit` | works | open | open | quit-guard.js |  |
| `App#ready` | works | open | open | main.js, window-security.js |  |
| `App#render-process-gone` | works | open | open | crash-report.js, ide/ipc.js, ipc/ipc-voice.js, renderer-recovery.js | all three systems |
| `App#second-instance` | open | open | open | main.js |  |
| `App#web-contents-created` | works | open | open | main.js, swoopdive-underneath.js, window-security.js |  |
| `App#will-quit` | works | open | open | computer-hud.js, gpu-safe.js, ipc/ipc-ssh-vm.js, ipc/ipc-storage.js +3 |  |
| `App#window-all-closed` | open | open | open | main.js |  |
| `App.disableHardwareAcceleration` | open | open | open | gpu-safe.js | Windows: --disable-gpu for the app's pages and the browser pane |
| `App.dock` | works | open | open | main.js, notifications.js |  |
| `App.exit` | works | open | open | debug-port-guard.js, main.js, perf-probe.js |  |
| `App.getAppMetrics` | works | open | open | ipc/ipc-features-2.js, perf-probe.js |  |
| `App.getGPUFeatureStatus` | works | open | open | gpu-safe.js, perf-probe.js |  |
| `App.getName` | works | open | open | ipc/ipc-runtimes.js, main.js |  |
| `App.getVersion` | works | open | open | gpu-safe.js, ipc/ipc-features-2.js, ipc/ipc-features.js, ipc/ipc-light-setup.js +5 |  |
| `App.hide` | works | open | open | swoopdive-underneath.js |  |
| `App.isPackaged` | works | open | open | debug-port-guard.js, ide/ipc.js, ipc/ipc-features-2.js, ipc/ipc-features.js +6 |  |
| `App.quit` | works | open | open | gpu-safe.js, ipc/ipc-features-2.js, ipc/ipc-statusbar.js, main.js +1 |  |
| `App.requestSingleInstanceLock` | works | open | open | main.js | the shell refuses a second copy of this version; sidecar/alone.js keeps this version and an Electron version apart (Windows: written, not tried) |
| `App.setAppUserModelId` | open | open | open | main.js | toasts carry the app's own id: written, not tried in the app yet |
| `App.setAsDefaultProtocolClient` | open | open | open | main.js | written, not tried in the app yet; the schemes must also stand in the packages |
| `App.setLoginItemSettings` | open | open | open | app-system.js | macOS 13 and newer, and Windows: written, not tried (a test build must not enter itself) |
| `BrowserWindow#query-session-end` | open | open | open | last-window-guard.js |  |
| `BrowserWindow#ready-to-show` | works | open | open | ipc/ipc-windows-extensions.js, perf-probe.js, window-modes.js |  |
| `BrowserWindow#session-end` | open | open | open | last-window-guard.js, quit-guard.js |  |
| `BrowserWindow.flashFrame` | open | open | open | notifications.js |  |
| `BrowserWindow.fromId` | works | open | open | extensionhost.js |  |
| `BrowserWindow.fromWebContents` | works | open | open | ide/ipc.js, ipc/ipc-features.js, ipc/ipc-windows-extensions.js, ipc-confirm.js +3 |  |
| `BrowserWindow.getAllWindows` | works | open | open | computer.js, extensionhost.js, ide/ipc.js, ipc/ipc-exec-env.js +11 |  |
| `BrowserWindow.getBounds` | works | open | open | computer.js, extensionhost.js, ipc/ipc-windows-extensions.js, perm-gate.js +3 |  |
| `BrowserWindow.getContentBounds` | works | open | open | computer.js |  |
| `BrowserWindow.getContentSize` | works | open | open | browser.js |  |
| `BrowserWindow.getFocusedWindow` | works | open | open | ipc/ipc-features-2.js, ipc/ipc-windows-extensions.js, main.js, perm-gate.js +2 |  |
| `BrowserWindow.getMinimumSize` | works | open | open | window-modes.js |  |
| `BrowserWindow.getNormalBounds` | works | open | open | windowstate.js |  |
| `BrowserWindow.getOpacity` | open | open | open | swoopdive-underneath.js |  |
| `BrowserWindow.getParentWindow` | works | open | open | ipc/ipc-swoopdive.js |  |
| `BrowserWindow.isAlwaysOnTop` | works | open | open | extensionhost.js, ipc/ipc-swoopdive.js, window-modes.js |  |
| `BrowserWindow.isContentProtected` | works | open | open | swoopdive-underneath.js |  |
| `BrowserWindow.isFocusable` | works | open | open | ipc/ipc-swoopdive.js |  |
| `BrowserWindow.isFocused` | works | open | open | extensionhost.js, window-power.js |  |
| `BrowserWindow.isFullScreen` | works | open | open | swoopdive-underneath.js, window-modes.js, windowstate.js |  |
| `BrowserWindow.isMaximized` | works | open | open | extensionhost.js, window-modes.js, windowstate.js |  |
| `BrowserWindow.isMinimized` | works | open | open | extensionhost.js, ipc/ipc-phone.js, main.js, notifications.js +5 |  |
| `BrowserWindow.isVisible` | works | open | open | computer-hud.js, computer.js, ipc/ipc-swoopdive.js, notifications.js +4 |  |
| `BrowserWindow.loadFile` | works | open | open | computer-hud.js, doc-studio.js, ipc/ipc-windows-extensions.js, main.js |  |
| `BrowserWindow.maximize` | open | open | open | window-modes.js, windowstate.js |  |
| `BrowserWindow.minimize` | works | open | open | swoopdive-underneath.js |  |
| `BrowserWindow.moveTop` | open | open | open | computer-hud.js |  |
| `BrowserWindow.restore` | works | open | open | ipc/ipc-features.js, ipc/ipc-phone.js, llm.js, main.js +1 |  |
| `BrowserWindow.setAlwaysOnTop` | works | open | open | computer-hud.js, window-modes.js |  |
| `BrowserWindow.setBounds` | works | open | open | computer-hud.js, extensionhost.js, window-modes.js |  |
| `BrowserWindow.setContentProtection` | works | open | open | computer-hud.js, swoopdive-underneath.js |  |
| `BrowserWindow.setEnabled` | open | open | open | bridge-approval.js, ipc/ipc-bugbot.js, ipc/ipc-features.js, ipc/ipc-windows-extensions.js +1 |  |
| `BrowserWindow.setFullScreen` | open | open | open | window-modes.js |  |
| `BrowserWindow.setIgnoreMouseEvents` | works | open | open | computer-hud.js, swoopdive-underneath.js |  |
| `BrowserWindow.setMinimumSize` | works | open | open | window-modes.js |  |
| `BrowserWindow.setOpacity` | works | open | open | swoopdive-underneath.js |  |
| `BrowserWindow.setShape` | open | open | open | swoopdive-underneath.js | SwoopDive, the hole in the window beneath: Windows written, not yet seen; macOS and Linux never ask for it (swoopdive-underneath.js) |
| `BrowserWindow.setTitleBarOverlay` | open | open | open | ipc/ipc-features.js, main.js | the window's own strip with its buttons |
| `BrowserWindow.showInactive` | works | open | open | computer-hud.js, swoopdive-underneath.js |  |
| `BrowserWindow.unmaximize` | open | open | open | window-modes.js |  |
| `BrowserWindow.webContents` | works | open | open | computer-hud.js, computer.js, doc-studio.js, extensionhost.js +25 |  |
| `Clipboard.readImage` | open | open | open | native-clipboard.js |  |
| `Clipboard.readText` | open | open | open | commands.js, native-clipboard.js |  |
| `Clipboard.write` | open | open | open | swoopdive/src/own/hands.js |  |
| `Clipboard.writeImage` | open | open | open | ctx-image-items.js, ipc/ipc-features-2.js, window-modes.js |  |
| `Clipboard.writeText` | open | open | open | ctx-image-items.js, native-clipboard.js |  |
| `CommandLine.appendSwitch` | works | open | open | app-system.js, keychain-policy.js, main.js, perf-probe.js | switches of Chromium; there is no Chromium |
| `CommandLine.getSwitchValue` | open | open | open | app-system.js | as above |
| `CommandLine.hasSwitch` | works | open | open | debug-port-guard.js | as above |
| `CommandLine.removeSwitch` | open | open | open | debug-port-guard.js | as above |
| `Debugger.sendCommand` | works | open | open | ide/preview-net.js, perf-probe.js |  |
| `DesktopCapturer.getSources` | open | open | open | computer.js, computeruse.js, ipc/ipc-swoopdive.js | macOS asks for the permission with it and makes the picture with its own tool; Windows and Linux never need it, computer.js has its own way there |
| `Dialog.showErrorBox` | open | open | open | main.js |  |
| `Dialog.showMessageBox` | open | open | open | ipc/ipc-phone.js, ipc/ipc-windows-extensions.js, ipc-confirm.js, last-window-guard.js +3 |  |
| `Dialog.showOpenDialog` | open | open | open | ipc/ipc-features-2.js, ipc/ipc-features.js, ipc/ipc-runtimes.js, keybindings.js |  |
| `Dialog.showSaveDialog` | open | open | open | ipc/ipc-features-2.js, ipc/ipc-runtimes.js, ipc/ipc-windows-extensions.js |  |
| `Dock.bounce` | open | open | open | ipc/ipc-phone.js, notifications.js |  |
| `Dock.setBadge` | works | open | open | notifications.js |  |
| `GlobalShortcut.isRegistered` | works | open | open | main.js |  |
| `GlobalShortcut.register` | works | open | open | computer-hud.js, main.js, swoopdive/src/voice.js |  |
| `GlobalShortcut.unregister` | works | open | open | computer-hud.js, main.js, swoopdive/src/voice.js |  |
| `GlobalShortcut.unregisterAll` | works | open | open | main.js |  |
| `IpcMain.handle` | works | open | open | chat-archive.js, extensionhost.js, gpu-safe.js, ide/ipc.js +33 |  |
| `Menu.buildFromTemplate` | works | open | open | ipc/ipc-windows-extensions.js, main.js |  |
| `Menu.setApplicationMenu` | open | open | open | ipc/ipc-windows-extensions.js |  |
| `NativeImage.createEmpty` | works | open | open | main.js |  |
| `NativeImage.createFromBuffer` | works | open | open | ipc/ipc-features-2.js, media-gen.js |  |
| `NativeImage.createFromDataURL` | works | open | open | computeruse.js, ctx-image-items.js, ipc/ipc-features-2.js, window-modes.js |  |
| `NativeImage.createFromPath` | works | open | open | ipc/ipc-features-2.js, main.js, media-gen.js, verify-ui.js |  |
| `NativeImage.toDataURL` | works | open | open | browser.js, computeruse.js, ipc/ipc-cloud.js, ipc/ipc-phone.js +1 |  |
| `NativeImage.toJPEG` | works | open | open | verify-ui.js |  |
| `NativeImage.toPNG` | works | open | open | browser.js, computer.js, media-gen.js, perf-probe.js |  |
| `NativeTheme#updated` | open | open | open | main.js |  |
| `NativeTheme.shouldUseDarkColors` | works | open | open | main.js |  |
| `PowerMonitor.getSystemIdleTime` | open | open | worse | swoopdive-underneath.js | X11 and GNOME: written, not tried; other Wayland desktops do not say it ("in use") |
| `PowerSaveBlocker.start` | works | open | open | window-modes.js |  |
| `PowerSaveBlocker.stop` | works | open | open | window-modes.js |  |
| `Protocol.handle` | open | open | open | main.js, window-security.js |  |
| `Protocol.isProtocolHandled` | open | open | open | ipc/ipc-windows-extensions.js |  |
| `SafeStorage.decryptString` | open | open | open | secretstore.js, swoopdive-host.js | with the key above |
| `SafeStorage.encryptString` | open | open | open | secretstore.js, swoopdive-host.js | with the key above |
| `SafeStorage.isEncryptionAvailable` | works | open | open | secretstore.js, swoopdive-host.js | written for Windows (area `secrets`), not tried there: it opens the key of all saved secrets |
| `Screen.dipToScreenRect` | open | open | open | swoopdive-underneath.js |  |
| `Screen.getAllDisplays` | works | open | open | computer-hud.js, computer.js, main.js, perm-gate.js |  |
| `Screen.getCursorScreenPoint` | works | open | open | computer.js, desktop-recorder.js, ipc/ipc-windows-extensions.js, swoopdive-underneath.js |  |
| `Screen.getDisplayMatching` | works | open | open | window-modes.js |  |
| `Screen.getDisplayNearestPoint` | works | open | open | ipc/ipc-windows-extensions.js |  |
| `Screen.getPrimaryDisplay` | works | open | open | computer-hud.js, computer.js, ipc/ipc-windows-extensions.js |  |
| `Screen.screenToDipPoint` | open | open | open | ipc/ipc-swoopdive.js |  |
| `Session.clearStorageData` | works | open | open | ipc/ipc-features-2.js, verify-ui.js |  |
| `Session.defaultSession` | works | open | open | extensionhost.js, ipc/ipc-self-heal.js, ipc/ipc-storage.js, main.js +1 |  |
| `Session.extensions` | works | open | open | extensionhost.js, ide/lsp-registry.js, ipc/ipc-windows-extensions.js, linear-api.js +2 |  |
| `Session.fromPartition` | works | open | open | extensionhost.js, ipc/ipc-features-2.js, ipc/ipc-windows-extensions.js, window-security.js |  |
| `Session.loadExtension` | open | open | open | ipc/ipc-windows-extensions.js | the app shows an extension's pages itself and runs its background script in a page nobody sees; chrome.extension.getBackgroundPage answers nothing |
| `Session.protocol` | works | open | open | cli-runner.js |  |
| `Session.setPermissionCheckHandler` | works | open | open | ide/preview-net.js, main.js, window-security.js | the shell keeps the same rule: only the app's own page; the browser pane asks its session |
| `Session.setPermissionRequestHandler` | works | open | open | ide/preview-net.js, main.js, window-security.js | the shell keeps the same rule: only the app's own page; the browser pane asks its session |
| `Session.webRequest` | works | open | open | verify-ui.js |  |
| `Shell.beep` | open | open | open | desktop-recorder.js |  |
| `Shell.openExternal` | works | open | open | ide/ipc.js, ipc/ipc-features-2.js, ipc/ipc-features.js, ipc/ipc-oauth-models.js +8 |  |
| `Shell.openPath` | open | open | open | ipc/ipc-features-2.js, ipc/ipc-features.js, ipc/ipc-runtimes.js, ipc/ipc-self-heal.js +1 |  |
| `Shell.showItemInFolder` | open | open | open | ide/fs-watcher.js, ipc/ipc-features-2.js, ipc/ipc-features.js, report-problem.js |  |
| `Shell.trashItem` | works | open | open | git.js, ide/fs-watcher.js, ipc/ipc-features-2.js |  |
| `SystemPreferences.getMediaAccessStatus` | works | open | open | computeruse.js, ipc/ipc-self-heal.js |  |
| `SystemPreferences.isTrustedAccessibilityClient` | works | open | open | computer.js, computeruse.js, ipc/ipc-self-heal.js, ipc/ipc-swoopdive.js |  |
| `Tray#click` | open | open | open | main.js |  |
| `Tray.setContextMenu` | works | open | open | main.js |  |
| `Tray.setImage` | works | open | open | main.js |  |
| `Tray.setToolTip` | works | open | open | main.js |  |
| `UtilityProcess.fork` | open | open | open | ide/pty.js, ipc/ipc-voice.js |  |
| `WebContents#before-input-event` | works | open | open | ipc/ipc-windows-extensions.js, main.js, swoopdive-underneath.js |  |
| `WebContents#console-message` | works | open | open | main.js, verify-ui.js |  |
| `WebContents#context-menu` | works | open | open | main.js |  |
| `WebContents#destroyed` | works | open | open | extensionhost.js |  |
| `WebContents#did-fail-load` | works | open | open | browser.js, ipc/ipc-windows-extensions.js, verify-ui.js |  |
| `WebContents#did-finish-load` | works | open | open | main.js, perf-probe.js, system-check.js, window-modes.js +1 |  |
| `WebContents#did-navigate` | works | open | open | ide/ipc.js, ipc/ipc-features.js |  |
| `WebContents#did-navigate-in-page` | works | open | open | computer-hud.js |  |
| `WebContents#did-start-loading` | works | open | open | main.js, window-modes.js |  |
| `WebContents#did-start-navigation` | works | open | open | ipc/ipc-voice.js |  |
| `WebContents#did-stop-loading` | works | open | open | browser.js |  |
| `WebContents#input-event` | open | open | open | ipc/ipc-windows-extensions.js |  |
| `WebContents#will-attach-webview` | works | open | open | media-gen.js, window-security.js |  |
| `WebContents#will-navigate` | works | open | open | browser.js, extensionhost.js, ipc/ipc-features.js, main.js +2 |  |
| `WebContents#will-redirect` | works | open | open | browser.js, extensionhost.js, main.js, media-gen.js +1 |  |
| `WebContents.canGoBack` | open | open | open | browser.js |  |
| `WebContents.canGoForward` | open | open | open | browser.js |  |
| `WebContents.capturePage` | works | open | open | browser.js, media-gen.js, perf-probe.js, verify-ui.js |  |
| `WebContents.closeDevTools` | open | open | open | browser.js |  |
| `WebContents.copyImageAt` | open | open | open | ctx-image-items.js |  |
| `WebContents.disableDeviceEmulation` | works | open | open | browser.js |  |
| `WebContents.downloadURL` | works | open | open | ctx-image-items.js |  |
| `WebContents.enableDeviceEmulation` | works | open | open | browser.js |  |
| `WebContents.executeJavaScript` | works | open | open | browser.js, computer-hud.js, computer.js, main.js +2 |  |
| `WebContents.fromId` | open | open | open | browser.js, ide/preview-net.js |  |
| `WebContents.getOSProcessId` | open | open | open | perf-probe.js |  |
| `WebContents.getURL` | works | open | open | extensionhost.js |  |
| `WebContents.goBack` | works | open | open | browser.js, extensionhost.js, ipc/ipc-features-2.js, tools/browser-executors.js |  |
| `WebContents.goForward` | works | open | open | browser.js, extensionhost.js, ipc/ipc-features-2.js, tools/browser-executors.js |  |
| `WebContents.hostWebContents` | works | open | open | browser.js, ide/preview-net.js |  |
| `WebContents.id` | works | open | open | ipc/ipc-windows-extensions.js |  |
| `WebContents.isDevToolsOpened` | open | open | open | browser.js |  |
| `WebContents.isFocused` | works | open | open | computer.js, extensionhost.js, notifications.js, window-modes.js |  |
| `WebContents.isLoading` | works | open | open | main.js, notifications.js |  |
| `WebContents.openDevTools` | open | open | open | browser.js |  |
| `WebContents.postMessage` | open | open | open | ide/codebase-index.js, ide/pty-worker.js, ide/pty.js, ipc/ipc-voice.js +4 |  |
| `WebContents.printToPDF` | works | open | open | doc-studio.js, ipc/ipc-windows-extensions.js |  |
| `WebContents.selectAll` | works | open | open | main.js |  |
| `WebContents.send` | works | open | open | ide/ipc.js, ipc/ipc-exec-env.js, ipc/ipc-features-2.js, ipc/ipc-features.js +13 |  |
| `WebContents.session` | works | open | open | extensionhost.js, verify-ui.js |  |
| `WebContents.setWindowOpenHandler` | works | open | open | extensionhost.js, ide/preview-net.js, ipc/ipc-features.js, ipc/ipc-windows-extensions.js +4 |  |
| `WebContents.toggleDevTools` | open | open | open | main.js |  |
| `WebRequest.onBeforeRequest` | open | open | open | verify-ui.js |  |
| `WebRequest.onCompleted` | open | open | open | verify-ui.js |  |
| `WebRequest.onErrorOccurred` | open | open | open | verify-ui.js |  |

## Channels not seen yet

Their handler is there. One that only refused in the trial (no account, no key) is among them.

| System | channels |
|---|---|
| macOS | 401: autobot:agentsMdReset, autobot:akronTiny, autobot:answerQuestion, autobot:artifactDocument, autobot:artifactOpenExternal, autobot:artifactPrint, autobot:artifactType, autobot:askHistory, autobot:auditStreamClear, autobot:auditStreamExport, autobot:autoCurateNow, autobot:autoRouterClear, autobot:autoRouterSave, autobot:autoRouterTest, autobot:bgList, autobot:bgStop, autobot:bgStopAll, autobot:browserCaptureElement, autobot:browserClearData, autobot:browserClick, autobot:browserEval, autobot:browserGetTitle, autobot:browserGetURL, autobot:browserGoBack, autobot:browserGoForward, autobot:browserHover, autobot:browserImportCookies, autobot:browserInspectSet, autobot:browserLoadURL, autobot:browserOpenExternal, autobot:browserOpenFile, autobot:browserPress, autobot:browserRead, autobot:browserReload, autobot:browserSaveScreenshot, autobot:browserScreenshot, autobot:browserScroll, autobot:browserSelect, autobot:browserStop, autobot:browserToggleDevTools, autobot:browserType, autobot:browserWaitFor, autobot:busyNote, autobot:chatOnce, autobot:checkPluginAndDepUpdates, autobot:claudeImportRun, autobot:cliAdoptSession, autobot:cliResumeId, autobot:cliTerminalTurns, autobot:closeCliSession, autobot:compact, autobot:complianceDeleteCheck, autobot:complianceReset, autobot:complianceSet, autobot:computerUseDoctor, autobot:computerUseGrant, autobot:computerUsePreviewHud, autobot:computerUseRequest, autobot:computerUseRevoke, autobot:configurePlugin, autobot:cu, autobot:curateMemory, autobot:customToolDelete, autobot:customToolSave, autobot:dbPurgeTrash, autobot:debugLogClear, autobot:debugLogSendReport, autobot:debugLogSetConfig, autobot:deleteCuratedMemory, autobot:deleteCustomRule, autobot:deleteMemoryEntry, autobot:deleteNotebook, autobot:deleteOutputStyle, autobot:depsInstallLsp, autobot:desktopRec, autobot:devServerStart, autobot:devcontainerStop, autobot:devcontainerUp, autobot:docsReindex, autobot:docsStop, autobot:doctorOnError, autobot:doctorRun, autobot:duetReview, autobot:enhancePrompt, autobot:envDeleteRemote, autobot:envSaveRemote, autobot:envSetActive, autobot:envTestRemote, autobot:envTestSsh, autobot:envToggleHostServer, autobot:expandMcpPrompt, autobot:extBridgeInstallBrowser, autobot:extBridgeLaunchBrowser, autobot:extBridgeOpenFolder, autobot:extensionClose, autobot:extensionScan, autobot:extensionServePage, autobot:extraFolderAdd, autobot:extraFolderRemove, autobot:extraFolders, autobot:freellmExportKeys, autobot:freellmImportKeys, autobot:freellmLaunchDesktop, autobot:freellmSave, autobot:freellmSaveSingleKey, autobot:gdriveConnect, autobot:gdriveDisconnect, autobot:gdrivePickFolder, autobot:gdriveRead, autobot:gdriveSearch, autobot:generateDiagnostics, autobot:installGitPlugin, autobot:installPlugin, autobot:installStarterRules, autobot:learnSkill, autobot:licenseLinkPoll, autobot:licenseLinkStart, autobot:licensePassword, autobot:licenseRefresh, autobot:licenseSignOut, autobot:licenseStart, autobot:licenseVerify, autobot:lightSetupPause, autobot:lightSetupStart, autobot:listAgents, autobot:liveRunsDrop, autobot:marketplaceAdd, autobot:marketplaceCheckUpdates, autobot:marketplaceInstall, autobot:marketplacePlugins, autobot:marketplaceRefresh, autobot:marketplaceRemove, autobot:marketplaceUpdate, autobot:mediaKeysSave, autobot:mediaStudioDelete, autobot:mediaStudioGenerate, autobot:mediaVerifyModels, autobot:migrationApply, autobot:netPolicySet, autobot:ollamaServe, autobot:openAbout, autobot:openArtifactWindow, autobot:openComputerPanel, autobot:openExternal, autobot:openLegalDoc, autobot:openPaneWindow, autobot:orchAutoDetectModels, autobot:orchPaidProviderDelete, autobot:orchPaidProviderFetchModels, autobot:orchPaidProviderSave, autobot:orgSync, autobot:paradevAddMcp, autobot:paradevSaveConfig, autobot:paradevTasks, autobot:paradevTranscribe, autobot:paradevWorkspaces, autobot:pause, autobot:phoneApprove, autobot:phoneInvite, autobot:phoneInviteLink, autobot:phoneReply, autobot:phoneReset, autobot:phoneStart, autobot:phoneStop, autobot:pickFiles, autobot:pickSkillFile, autobot:pluginAuthStart, autobot:pluginAuthStatus, autobot:pluginSignOut, autobot:primaryProviderModels, autobot:proactiveAction, autobot:proactiveBrief, autobot:proactiveSuggest, autobot:projectMemoryRemoveLine, autobot:projectMemoryWrite, autobot:projectTrustApprove, autobot:projectTrustRevoke, autobot:providerAddBearer, autobot:providerAdoptClaude, autobot:providerAutoHeal, autobot:providerImport, autobot:providerModels, autobot:providerReconnectClaude, autobot:providerReconnectClaudeCancel, autobot:providerReconnectClaudeCode, autobot:providerSetActive, autobot:providerSignIn, autobot:providerSignInCancel, autobot:providerSignInManual, autobot:providerSignInState, autobot:providerSignOut, autobot:providerSubmitCode, autobot:pushCommand, autobot:pushSaveConfig, autobot:pushStartPairing, autobot:pushTest, autobot:pushVerifyPairing, autobot:reaConnect, autobot:reaDoctor, autobot:reaInstall, autobot:reaStatus, autobot:rebuildSessionIndex, autobot:refreshModelCatalogs, autobot:refreshRegistry, autobot:relaunchApp, autobot:remoteKillSwitch, autobot:remoteRelayConfigure, autobot:rendererError, autobot:replyRecap, autobot:repoPackAddWorkflow, autobot:repoPackInstall, autobot:repoPackSetOptional, autobot:repoPackUninstall, autobot:resume, autobot:rewind, autobot:runtimeResolve, autobot:runtimesAutoUpdate, autobot:runtimesCheck, autobot:runtimesRollback, autobot:runtimesUpdate, autobot:saveCustomRule, autobot:saveFile, autobot:secretDelete, autobot:secretGet, autobot:secretSet, autobot:sessionResume, autobot:setAllSkillsEnabled, autobot:setFeatures, autobot:setMemoryAutoCurate, autobot:setOrchestrator, autobot:setPluginEnabled, autobot:setPreventSleep, autobot:setQuietHours, autobot:setSandbox, autobot:settingsResetFeatures, autobot:shellRead, autobot:shellWrite, autobot:slackConfigSet, autobot:slackTest, autobot:slidesExportPptx, autobot:slidesUpload, autobot:speak, autobot:specsRead, autobot:sshListDir, autobot:sshTrustHostKey, autobot:sshValidateHost, autobot:statusPortStop, autobot:steerAgent, autobot:stopSpeak, autobot:studioAction, autobot:studioInspect, autobot:swarmControl, autobot:swarmRoutingSetOverride, autobot:swarmRoutingState, autobot:taskNotifyDue, autobot:testPlugin, autobot:tinyData, autobot:tinySample, autobot:transcribeAudio, autobot:unfurl, autobot:unfurlMany, autobot:uninstallGitPlugin, autobot:uninstallPlugin, autobot:updateApply, autobot:updateCuratedMemory, autobot:updateDownload, autobot:updateScheduledTask, autobot:vmFrame, autobot:vmProbe, autobot:vmSnapshotBeforeRisky, autobot:voiceSound, autobot:worktreeRemove, autobot:worktreeSleep, autobot:worktreeWake, autobot:writeFile, bugbot:remove, bugbot:revealSecret, bugbot:serverStatus, bugbot:setEnabled, bugbot:setRepos, bugbot:setup, cloud:addSyncDevice, cloud:cancelTask, cloud:collect, cloud:disableSync, cloud:enableSync, cloud:joinSync, cloud:listSyncDevices, cloud:listTasks, cloud:pair, cloud:prepareJoin, cloud:pushSchedules, cloud:revokeKey, cloud:revokeSyncDevice, cloud:sendKeys, cloud:submitTask, cloud:syncNow, cloud:unpair, cloud:unpushSchedule, extension-host:agentic-call, extension-host:agentic-reply, extension-host:event, extension-host:event-ack, extension-host:installed, extension-host:listen, extension-host:port-to-context, extension-host:report-again, extension-host:serves-page, git:clone, git:createPr, git:fetch, git:init, git:issues, git:mergePr, git:prFeedback, git:prStatus, git:publish, git:sync, gitacct:add, gitacct:devicePoll, gitacct:deviceStart, gitacct:ghCli, gitacct:remove, gitacct:repos, ide:agentSnapshotClear, ide:dapCommand, ide:dapInstallAdapter, ide:dapStart, ide:generateCommitMsg, ide:gitStagePatch, ide:gitUnstage, ide:inlineComplete, ide:inlineCompleteCancel, ide:inlineEdit, ide:inlineEditCancel, ide:lspEnsure, ide:lspInstall, ide:lspRequest, ide:lspRestart, ide:notebookInterrupt, ide:notebookRestart, ide:predictNextEdit, ide:ptyAck, ide:ptyPersistConfig, ide:ptyRelease, ide:ptySetMeta, ide:revealInOS, ide:scmCommitMessage, ide:scmMarkResolved, ide:scmMergeSides, ide:scmPrSummary, ide:terminalSuggest, ide:terminalSuggestCancel, ide:testCancel, ideext:iconTheme, ideext:icons, keybindings:readVsCode, linear:pollNow, linear:test, oauth:cancelCliLogin, oauth:startCliLogin, oauth:submitCliLoginCode, orca:installRepo, orca:remove, perf:report, pr:checkout, pr:files, pr:list, pr:postReview, projects:addFolder, projects:clone, projects:create, projects:newWorkspace, projects:remove, projects:rename, projects:reorder, projects:setGroup, projects:setHidden, projects:setSettings, projects:workspaceSources, reviews:list, reviews:remove, reviews:save, reviews:summary, settingsSync:acceptPending, settingsSync:changePassphrase, settingsSync:disable, settingsSync:dismissPending, settingsSync:enable, settingsSync:setAuto, settingsSync:syncNow, settingsSync:updatePassphrase, settingsSync:wipeRemote, teammates:answer, teammates:itemComment, teammates:remember, teammates:setPaused, teammates:turnDone, teammates:update, teammates:worked, teammates:workerDone |
| Windows | all |
| Linux | all |

## Pages and views

How many of the channels that a file asks for were seen (macOS / Windows / Linux).

| File | channels seen | of |
|---|---|---|
| components/AboutSection.jsx | 11 / 0 / 0 | 20 |
| components/AgentCardStack.jsx | 1 / 0 / 0 | 1 |
| components/AutomationsView.jsx | 20 / 0 / 0 | 33 |
| components/CliLoginModal.jsx | 1 / 0 / 0 | 10 |
| components/CodeReviewPane.jsx | 11 / 0 / 0 | 22 |
| components/DuetReviewPanel.jsx | 0 / 0 / 0 | 1 |
| components/EventTriggerFields.jsx | 1 / 0 / 0 | 3 |
| components/InteractiveTutorialModal.jsx | 4 / 0 / 0 | 4 |
| components/LicenseGate.jsx | 8 / 0 / 0 | 14 |
| components/LightSetup.jsx | 8 / 0 / 0 | 14 |
| components/LiveProgress.jsx | 0 / 0 / 0 | 1 |
| components/MediaDocCard.jsx | 1 / 0 / 0 | 3 |
| components/MediaStudioView.jsx | 1 / 0 / 0 | 6 |
| components/MissionControlPane.jsx | 9 / 0 / 0 | 15 |
| components/ProactiveDashboard.jsx | 2 / 0 / 0 | 5 |
| components/ProjectTrustCard.jsx | 0 / 0 / 0 | 1 |
| components/QuestionDock.jsx | 8 / 0 / 0 | 14 |
| components/StatusBar.jsx | 17 / 0 / 0 | 29 |
| components/browser/BrowserPaneView.jsx (has guest pages) | 13 / 0 / 0 | 29 |
| components/chat/AddDocsDialog.jsx | 1 / 0 / 0 | 1 |
| components/chat/AgentTerminal.jsx | 17 / 0 / 0 | 35 |
| components/chat/AgentTerminals.jsx | 0 / 0 / 0 | 2 |
| components/chat/CacheTimerChip.jsx | 0 / 0 / 0 | 1 |
| components/chat/ClaudeImportBanner.jsx | 1 / 0 / 0 | 2 |
| components/chat/ComputerBar.jsx | 1 / 0 / 0 | 1 |
| components/chat/DocPreviewPane.jsx | 9 / 0 / 0 | 15 |
| components/chat/EnvExecRows.jsx | 1 / 0 / 0 | 4 |
| components/chat/EnvPanelRows.jsx | 1 / 0 / 0 | 3 |
| components/chat/EnvPanelView.jsx | 24 / 0 / 0 | 65 |
| components/chat/InputBarView.jsx | 145 / 0 / 0 | 297 |
| components/chat/IssuesPrCard.jsx | 11 / 0 / 0 | 33 |
| components/chat/LibraryViews.jsx | 14 / 0 / 0 | 33 |
| components/chat/ModelPickerPopover.jsx | 10 / 0 / 0 | 27 |
| components/chat/PaneControls.jsx | 8 / 0 / 0 | 15 |
| components/chat/PlanUsageCard.jsx | 1 / 0 / 0 | 1 |
| components/chat/PluginsMenu.jsx | 2 / 0 / 0 | 6 |
| components/chat/PrReviewList.jsx | 11 / 0 / 0 | 29 |
| components/chat/PromptSuggestions.jsx | 0 / 0 / 0 | 3 |
| components/chat/ReadAloudButton.jsx | 9 / 0 / 0 | 17 |
| components/chat/RemoteControlRow.jsx | 1 / 0 / 0 | 7 |
| components/chat/SideChatPane.jsx | 8 / 0 / 0 | 15 |
| components/chat/SpecsPane.jsx | 4 / 0 / 0 | 5 |
| components/chat/SshHostDialog.jsx | 1 / 0 / 0 | 5 |
| components/chat/StreamingMarkdown.jsx | 8 / 0 / 0 | 14 |
| components/chat/TokenUsageChip.jsx | 8 / 0 / 0 | 14 |
| components/chat/VmLiveView.jsx | 1 / 0 / 0 | 3 |
| components/chat/WorkspaceViews.jsx | 110 / 0 / 0 | 216 |
| components/chat/WorktreeChip.jsx | 12 / 0 / 0 | 19 |
| components/common/ErrorBoundary.jsx | 0 / 0 / 0 | 1 |
| components/customizations/ClaudeMarketplaces.jsx | 3 / 0 / 0 | 18 |
| components/customizations/CustomizationsHub.jsx | 15 / 0 / 0 | 42 |
| components/customizations/DesktopRecorderPanel.jsx | 1 / 0 / 0 | 1 |
| components/customizations/FeaturedPacks.jsx | 2 / 0 / 0 | 6 |
| components/customizations/OrcaPlugins.jsx | 4 / 0 / 0 | 21 |
| components/customizations/PluginReviews.jsx | 0 / 0 / 0 | 3 |
| components/firstrun/FirstRun.jsx | 33 / 0 / 0 | 85 |
| components/firstrun/FirstRunSettings.jsx | 10 / 0 / 0 | 31 |
| components/firstrun/LookPicker.jsx | 2 / 0 / 0 | 3 |
| components/inbox/ActivityInbox.jsx | 1 / 0 / 0 | 3 |
| components/inbox/AgentHub.jsx | 6 / 0 / 0 | 12 |
| components/notepads/NotepadsPage.jsx | 14 / 0 / 0 | 21 |
| components/palette/JumpPalette.jsx | 3 / 0 / 0 | 4 |
| components/projects/NewWorkspacePanel.jsx | 0 / 0 / 0 | 3 |
| components/projects/ProjectsPage.jsx | 4 / 0 / 0 | 14 |
| components/sidebar/AccountMenu.jsx | 10 / 0 / 0 | 18 |
| components/sidebar/ProjectsSidebar.jsx | 4 / 0 / 0 | 6 |
| components/sidebar/RecentlyDeleted.jsx | 1 / 0 / 0 | 2 |
| components/statusbar/Popover.jsx | 8 / 0 / 0 | 14 |
| components/statusbar/RightSegments.jsx | 8 / 0 / 0 | 14 |
| components/statusbar/SegmentMenu.jsx | 8 / 0 / 0 | 14 |
| components/statusbar/SidebarFoot.jsx | 8 / 0 / 0 | 16 |
| components/statusbar/UsageSegment.jsx | 8 / 0 / 0 | 14 |
| components/swarm/TeamRoutingBoard.jsx | 8 / 0 / 0 | 14 |
| components/swoopdive/SwoopDivePanel.jsx | 3 / 0 / 0 | 6 |
| components/teammates/TeammateHome.jsx | 4 / 0 / 0 | 5 |
| components/teammates/TeammatesPage.jsx | 7 / 0 / 0 | 9 |
| components/teammates/TeammatesSidebar.jsx | 4 / 0 / 0 | 5 |
| components/worktrees/WorktreeActions.jsx | 3 / 0 / 0 | 5 |
| features/AppModals.jsx | 0 / 0 / 0 | 5 |
| features/ProjectMemorySection.jsx | 1 / 0 / 0 | 3 |
| features/WorkspacePanels.jsx | 4 / 0 / 0 | 11 |
| ide/AgentChangesPanel.jsx | 3 / 0 / 0 | 4 |
| ide/CloneDialog.jsx | 1 / 0 / 0 | 3 |
| ide/EmbedModeButton.jsx | 1 / 0 / 0 | 1 |
| ide/FileTree.jsx | 13 / 0 / 0 | 21 |
| ide/FimSettingsButton.jsx | 9 / 0 / 0 | 15 |
| ide/GitPanel.jsx | 10 / 0 / 0 | 22 |
| ide/IdeStatusBar.jsx | 12 / 0 / 0 | 18 |
| ide/IdeWorkbench.jsx | 56 / 0 / 0 | 96 |
| ide/InlineEditWidget.jsx | 2 / 0 / 0 | 4 |
| ide/MindMapView.jsx | 1 / 0 / 0 | 1 |
| ide/MonacoPane.jsx | 10 / 0 / 0 | 22 |
| ide/NotebookPane.jsx | 2 / 0 / 0 | 4 |
| ide/QuickOpenModal.jsx | 2 / 0 / 0 | 2 |
| ide/SearchPanel.jsx | 2 / 0 / 0 | 2 |
| ide/TerminalCmdK.jsx | 0 / 0 / 0 | 2 |
| ide/TerminalPanel.jsx | 10 / 0 / 0 | 18 |
| ide/ThemesPanel.jsx | 9 / 0 / 0 | 16 |
| ide/debug/DebugView.jsx | 0 / 0 / 0 | 1 |
| ide/lazyViews.jsx | 56 / 0 / 0 | 97 |
| ide/preview/LivePreviewPane.jsx (has guest pages) | 3 / 0 / 0 | 4 |
| ide/scm/MergeEditor.jsx | 2 / 0 / 0 | 5 |
| ide/scm/ScmDiffView.jsx | 2 / 0 / 0 | 3 |
| ide/scm/ScmEditorHost.jsx | 2 / 0 / 0 | 5 |
| ide/scm/ScmPanelParts.jsx | 1 / 0 / 0 | 6 |
| components/settings/AgentsMdSection.jsx | 2 / 0 / 0 | 4 |
| components/settings/AutoPickCard.jsx | 1 / 0 / 0 | 1 |
| components/settings/BugBotRelayCard.jsx | 2 / 0 / 0 | 9 |
| components/settings/DocsIndexCard.jsx | 2 / 0 / 0 | 2 |
| components/settings/ExecEnvCards.jsx | 1 / 0 / 0 | 4 |
| components/settings/ExtendedSettingsPanels.jsx | 9 / 0 / 0 | 30 |
| components/settings/HealthResetPanel.jsx | 9 / 0 / 0 | 30 |
| components/settings/LinearAgentCard.jsx | 4 / 0 / 0 | 7 |
| components/settings/LinkOpenRow.jsx | 2 / 0 / 0 | 2 |
| components/settings/LookLayoutCard.jsx | 2 / 0 / 0 | 3 |
| components/settings/MigrationWizard.jsx | 3 / 0 / 0 | 5 |
| components/settings/NetworkPrivacyCard.jsx | 1 / 0 / 0 | 2 |
| components/settings/OrchPaidProvidersPanel.jsx | 3 / 0 / 0 | 16 |
| components/settings/OrgSection.jsx | 1 / 0 / 0 | 2 |
| components/settings/ParadevIntegrationCard.jsx | 1 / 0 / 0 | 5 |
| components/settings/PartsSection.jsx | 1 / 0 / 0 | 1 |
| components/settings/PhoneLinkCard.jsx | 1 / 0 / 0 | 6 |
| components/settings/PlanUsagePanel.jsx | 1 / 0 / 0 | 1 |
| components/settings/ProjectSettingsPanel.jsx | 1 / 0 / 0 | 1 |
| components/settings/RemotePairing.jsx | 0 / 0 / 0 | 2 |
| components/settings/SettingsModalBody.jsx | 160 / 0 / 0 | 360 |
| components/settings/SettingsSections.jsx | 31 / 0 / 0 | 83 |
| components/settings/SettingsSyncCard.jsx | 1 / 0 / 0 | 9 |
| components/settings/SettingsView.jsx | 160 / 0 / 0 | 360 |
| components/settings/ShortcutsEditor.jsx | 2 / 0 / 0 | 3 |
| components/settings/StorageSection.jsx | 1 / 0 / 0 | 1 |
| components/settings/UsageHistorySection.jsx | 8 / 0 / 0 | 14 |
| components/settings/VoiceSection.jsx | 3 / 0 / 0 | 7 |
| components/settings/YourServerSection.jsx | 0 / 0 / 0 | 1 |
| App.jsx (has guest pages) | 52 / 0 / 0 | 85 |
| main.jsx | 1 / 0 / 0 | 2 |
| hooks/slashCommands.jsx | 19 / 0 / 0 | 26 |
| hooks/useAppResilience.js | 8 / 0 / 0 | 9 |
| hooks/useAutobotEventStream.js | 2 / 0 / 0 | 3 |
| hooks/useComposerVoice.js | 0 / 0 / 0 | 1 |
| hooks/useContinueInChat.js | 1 / 0 / 0 | 2 |
| hooks/usePerConvSessionState.js | 6 / 0 / 0 | 6 |
| hooks/useRendererReady.js | 1 / 0 / 0 | 1 |
| hooks/useStoreProjects.js | 1 / 0 / 0 | 2 |
| hooks/useTeammateFeed.js | 2 / 0 / 0 | 3 |
| hooks/useVoiceConversation.js | 1 / 0 / 0 | 3 |

## Browser abilities the window uses

From the code.

| Ability | macOS | Windows | Linux | files | note |
|---|---|---|---|---|---|
| &lt;webview> guest pages | works | works | works | 5 |  |
| Paths of dropped files (webUtils.getPathForFile) | works | works | works | 1 |  |
| Drag and drop inside the window | works | works | works | 5 |  |
| Microphone (getUserMedia) | works | works | works | 4 |  |
| Audio worklet | works | works | works | 1 |  |
| Speech recognition of the browser | works | works | works | 1 | only a last resort; the app has its own |
| Speech output of the browser | works | works | works | 1 |  |
| Workers | works | works | works | 2 |  |
| Clipboard: read by script | works | works | works | 1 |  |
| Clipboard: write by script | works | works | works | 9 |  |
| Window dragging by CSS (-webkit-app-region) | works | works | works | 5 |  |
| Browser storage (localStorage) | works | works | works | 36 | what an Electron copy kept there comes along once (area `takeover`) |
| requestIdleCallback | works | works | works | 1 |  |
| OffscreenCanvas | works | works | works | 1 |  |
| Notifications of the browser | works | works | works | 1 |  |
| Pop-up windows (window.open) | works | works | works | 6 |  |
| Right-click menu of the page | works | works | works | 4 |  |
| Scroll bars drawn by CSS (::-webkit-scrollbar) | works | works | works | 3 |  |
| Blurred backgrounds (backdrop-filter) | works | works | works | 9 |  |
| Custom elements zoom (CSS zoom) | works | works | works | 1 |  |

## Settings pages

General, Appearance, Notifications, Shortcuts, Models & Accounts, Orchestrator & Swarm, Images & Video APIs, Usage history, Memory & Notebooks, AGENTS.md, Capabilities & Tools, Skills & Plugins, MCP Connectors, Project & Budget, Worktrees, Environments, Import & Migrate, Git accounts, Browser Extension, Server & Pairing, Voice & Dictation, Reverse Engineering, Permissions & Privacy, Storage, Runtimes & Updates, About & License, Give Feedback
