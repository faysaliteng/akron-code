# Rust version: parity with the Electron version

Made by `node scripts/tauri/parity.js --write` from the code of version 1.9.0; do not edit by hand. The reasons come from `src-tauri/sidecar/electron-shim/gaps.js`, what was seen from `docs/rust-parity-tried.json` (`scripts/tauri/seen.js`).

- **works**: seen in a running app of that system, by every proof that `scripts/tauri/proofs.js` asks for.
- **open**: the code is there and reaches no gap, but not everything of it was seen yet. "From the code" has a column of its own.
- **worse**, **missing**: known to be so.

The Rust version replaces the old one on a system when none of its features is open, worse or missing there.

## Where it was seen

| System | Commit | Where | Proofs |
|---|---|---|---|
| macOS | 26ae2ba | a Mac with an Apple chip, unseen | extension-proof, first-steps-chats, first-steps-project, first-steps-setup, first-steps-user, guest-check, page-proof, smoke, tour-atoms, tour-settings, tour, window-proof |
| Windows | 26ae2ba | GitHub's Windows Server 2025, visible | extension-proof, first-steps-chats, first-steps-project, first-steps-setup, first-steps-user, guest-check, install, page-proof, smoke, system-proof, tour-atoms, tour-settings, tour, window-proof |
| Linux | 26ae2ba | GitHub's Ubuntu 22.04, visible | extension-proof, first-steps-chats, first-steps-project, first-steps-setup, first-steps-user, guest-check, install, page-proof, smoke, tour-atoms, tour-settings, tour, window-proof |

## Summary

|  | lines | macOS: works / open / worse / missing | Windows: works / open / worse / missing | Linux: works / open / worse / missing |
|---|---|---|---|---|
| Features | 50 | 43 / 7 / 0 / 0 | 44 / 6 / 0 / 0 | 45 / 5 / 0 / 0 |
| Channels | 715 | 555 / 160 / 0 / 0 | 560 / 155 / 0 / 0 | 560 / 155 / 0 / 0 |
| Electron calls and events in use | 199 | 147 / 52 / 0 / 0 | 144 / 55 / 0 / 0 | 138 / 60 / 1 / 0 |

| From the code alone | lines | macOS: works / worse / missing | Windows: works / worse / missing | Linux: works / worse / missing |
|---|---|---|---|---|
| Features | 50 | 50 / 0 / 0 | 50 / 0 / 0 | 50 / 0 / 0 |
| Channels | 715 | 715 / 0 / 0 | 715 / 0 / 0 | 715 / 0 / 0 |
| Electron calls and events in use | 199 | 199 / 0 / 0 | 199 / 0 / 0 | 198 / 1 / 0 |
| Pages and views (files) | 190 | 190 / 0 / 0 | 190 / 0 / 0 | 190 / 0 / 0 |
| Browser abilities the window uses | 20 | 20 / 0 / 0 | 20 / 0 / 0 | 20 / 0 / 0 |

## Features

| Feature | macOS | Windows | Linux | from the code | channels seen | proof | still to be seen |
|---|---|---|---|---|---|---|---|
| Chat with every AI (API keys, sign-ins, own servers, free router) | works | works | works | works | 31 / 35 / 35 of 48 | the walk through the app (tour.js): 7; a message and its answer (smoke.js): 1 | - |
| Command line agents (Claude Code, Codex, Gemini, Copilot, Kimi, Cursor, OpenCode …) | works | works | works | works | 9 / 10 / 10 of 19 | the walk through the app (tour.js): 3 | - |
| Sub-agents, swarm, teammates | works | works | works | works | 18 / 18 / 18 of 20 | the walk through the app (tour.js): 4 | - |
| SwoopDive with its button, bar and pointer | open | works | works | works | 10 / 10 / 10 of 12 | macOS: the walk through the app (tour.js): 1; macOS: its windows, its sign, Stop (window-proof.js): 8; Windows, Linux: the walk through the app (tour.js): 2; Windows, Linux: it sees a real screen (tour.js --show): 1; Windows: its windows, its sign, Stop (window-proof.js): 7; Linux: its windows, its sign, Stop (window-proof.js): 3 | macOS: it sees a real screen (tour.js --show) |
| Voice: typing, reading aloud, talking | open | open | open | works | 3 / 3 / 3 of 3 | macOS, Linux: the walk through the app (tour.js): 1; macOS, Linux: the microphone, also while the window is hidden (page-proof.js): 1; Windows: the walk through the app (tour.js): 2; Windows: a spoken sentence becomes text (tour.js --show): 1 | macOS, Linux: a spoken sentence becomes text (tour.js --show); Windows: the microphone, also while the window is hidden (page-proof.js) |
| Browser pane with the agent's own tools | works | works | works | works | 30 / 30 / 30 of 30 | pages, tabs, the agent's hands, what a page may not (guest-check.js): 18; pictures of a page (page-proof.js): 2 | - |
| Live preview of the user's own app | works | works | works | works | 1 / 1 / 1 of 1 | a dev server in its frame, what goes wrong there, an element picked (guest-check.js): 4 | - |
| Browser extension in the user's Chrome | works | works | works | works | 2 / 2 / 2 of 4 | the walk through the app (tour.js): 2 | - |
| VS Code extensions (views, icons, themes) | works | works | works | works | 6 / 6 / 6 of 10 | the walk through the app (tour.js): 2; windows of extensions with their background (extension-proof.js): 7 | - |
| Terminals | works | works | works | works | 11 / 11 / 11 of 14 | the walk through the app (tour.js): 4; a command typed into the terminal (smoke.js): 1 | - |
| Editor, files, search, language servers | works | works | works | works | 32 / 32 / 32 of 35 | the walk through the app (tour.js): 7; open a project, change a file, save it (first-steps.js): 9 | - |
| Debugger and notebooks | works | works | works | works | 7 / 7 / 7 of 11 | the walk through the app (tour.js): 3 | - |
| Git, pull requests, git accounts | works | works | works | works | 24 / 24 / 24 of 41 | the walk through the app (tour.js): 6 | - |
| Worktrees | works | works | works | works | 10 / 10 / 10 of 10 | the walk through the app (tour.js): 1 | - |
| SSH, remote computers, containers, virtual machines | works | works | works | works | 14 / 14 / 14 of 24 | the walk through the app (tour.js): 3 | - |
| Cloud tasks and sync | works | works | works | works | 12 / 12 / 12 of 30 | the walk through the app (tour.js): 1 | - |
| MCP servers and connectors | works | works | works | works | 11 / 11 / 11 of 15 | the walk through the app (tour.js): 1 | - |
| Skills, plugins, agents, hooks | works | works | works | works | 29 / 29 / 29 of 34 | the walk through the app (tour.js): 3 | - |
| Memory, notebooks, documents, notepads | works | works | works | works | 29 / 29 / 29 of 32 | the walk through the app (tour.js): 6 | - |
| Automations and schedules | works | works | works | works | 5 / 5 / 5 of 6 | the walk through the app (tour.js): 1 | - |
| Phone link | works | works | works | works | 7 / 7 / 7 of 8 | the walk through the app (tour.js): 1 | - |
| Linear, BugBot, Slack relays | works | works | works | works | 9 / 9 / 9 of 12 | the walk through the app (tour.js): 1 | - |
| Pictures, films, documents, PDF | works | works | works | works | 18 / 18 / 18 of 26 | the walk through the app (tour.js): 4; two sheets with known text (page-proof.js): 1 | - |
| Check of made pages by eye | works | works | works | works | 1 / 1 / 1 of 1 | pictures, errors, requests, a sign-in flow (page-proof.js): 3 | - |
| Chats kept on this computer (database, search, trash, archive) | works | works | works | works | 17 / 17 / 17 of 18 | the walk through the app (tour.js): 2; old and new chats, search, a new start (first-steps.js): 8 | - |
| Usage, plans, storage page | works | works | works | works | 4 / 4 / 4 of 4 | the walk through the app (tour.js): 1 | - |
| Licence and sign-in to Akron | works | works | works | works | 7 / 7 / 7 of 11 | the walk through the app (tour.js): 1; the first setup of a new person (first-steps.js): 6 | - |
| Permission questions and safety rules | works | works | works | works | 17 / 17 / 17 of 18 | the walk through the app (tour.js): 3 | - |
| Settings, backup, repair | works | works | works | works | 9 / 9 / 9 of 13 | the walk through the app (tour.js): 3 | - |
| Keyboard shortcuts | works | works | works | works | 3 / 3 / 3 of 3 | the walk through the app (tour.js): 2; a key reaches the back end (page-proof.js): 1 | - |
| Quick Entry (shortcut from anywhere) | works | works | works | works | 2 / 2 / 2 of 2 | the walk through the app (tour.js): 1 | - |
| Several windows, split view | works | works | works | works | 5 / 5 / 5 of 5 | the walk through the app (tour.js): 2 | - |
| Clipboard with pictures | works | works | works | works | 0 / 0 / 0 of 4 | the walk through the app (tour.js): 1 | - |
| Files dropped on the window | works | open | open | works | - | macOS: a file pulled from another window onto the app, with its place on the disk: 1 | Windows, Linux: a file pulled from another window onto the app, with its place on the disk |
| Notifications, with a click that opens the chat | open | open | works | works | 3 / 3 / 3 of 3 | the walk through the app (tour.js): 1 | macOS: a real one, clicked with the mouse (system-proof.js); Windows: a real one, clicked with the mouse (system-proof.js): 1 of 1 failed |
| Tray, menus, dock | works | works | works | works | 1 / 1 / 1 of 1 | the walk through the app (tour.js): 1 | - |
| Links akron:// and helio:// | open | open | open | works | - | macOS: the walk through the app (tour.js): 1; Windows: entered in the system, opened by another program (system-proof.js): 1 | macOS: entered in the system, opened by another program (system-proof.js); Windows, Linux: the walk through the app (tour.js) |
| Start at login, keep awake | open | works | works | works | 1 / 1 / 1 of 1 | the walk through the app (tour.js): 1; Windows: entered in the system and taken out (system-proof.js): 1 | macOS: entered in the system and taken out (system-proof.js) |
| Updates of the app | open | open | open | works | 1 / 1 / 1 of 10 | the walk through the app (tour.js): 1 | the version people have today becomes this one, with all that it kept (over-old.js) |
| Languages of the window | works | works | works | works | - | the walk through the app (tour.js): 1 | - |
| Right-click menus | works | works | works | works | - | macOS, Windows: links, words, pictures, fields, spelling (page-proof.js): 11; Linux: links, words, pictures, fields, spelling (page-proof.js): 12 | - |
| Questions of a page wait for their answer | works | works | works | works | - | yes, no, a long wait, a message (page-proof.js): 5 | - |
| Unsaved work: asked before a window closes, reloads or the app quits | works | works | works | works | - | a changed file in the editor (first-steps.js): 2; what the page kept in its last moment (first-steps.js): 1 | - |
| Every setting stays after a new start | works | open | open | works | - | macOS: each switch, choice and field of every settings page (tour-settings.js): 27 | Windows, Linux: each switch, choice and field of every settings page (tour-settings.js): 1 of 27 failed |
| Secrets of an Electron user are taken over | works | works | works | works | - | a saved key is opened (first-steps.js): 1 | - |
| Settings, chats and projects of an Electron user are taken over | works | works | works | works | - | all that a made-up user had (first-steps.js): 6 | - |
| Sign-ins of the browser pane are taken over | works | works | works | works | - | the walk through the app (tour.js): 1 | - |
| Crash reports and stall watch | works | works | works | works | 6 / 6 / 6 of 6 | the walk through the app (tour.js): 2 | - |
| Download and installation for this system | open | works | works | works | - | Windows: the package installed and started (self-check.js): 2; Linux: the package installed and started (self-check.js): 1 | macOS: the package installed and started (self-check.js) |
| Everything else (channels in none of the lines above) | works | works | works | works | 0 / 0 / 0 of 197 | the walk through the app (tour.js): 1 | - |

## Known to be worse or missing

| What | macOS | Windows | Linux | why |
|---|---|---|---|---|
| `PowerMonitor.getSystemIdleTime` | works | works | worse | X11 and GNOME: written, not tried; other Wayland desktops do not say it ("in use") |

## Electron calls and events not seen everywhere

| Call or #event | macOS | Windows | Linux | used in | note |
|---|---|---|---|---|---|
| `App#activate` | open | open | open | main.js |  |
| `App#browser-window-focus` | open | works | works | main.js, swoopdive-underneath.js |  |
| `App#child-process-gone` | open | open | open | crash-report.js, gpu-safe.js | Windows tells of the drawing and helper processes; WebKit repairs its own by itself and says nothing |
| `App#open-url` | works | open | open | main.js |  |
| `App#second-instance` | open | works | open | main.js |  |
| `App.disableHardwareAcceleration` | open | works | open | gpu-safe.js | Windows: --disable-gpu for the app's pages and the browser pane |
| `App.dock` | works | open | open | main.js, notifications.js |  |
| `App.hide` | works | open | open | swoopdive-underneath.js |  |
| `App.setAppUserModelId` | open | open | open | main.js | toasts carry the app's own id: written, not tried in the app yet |
| `App.setAsDefaultProtocolClient` | open | open | open | main.js | written, not tried in the app yet; the schemes must also stand in the packages |
| `App.setLoginItemSettings` | open | open | open | app-system.js | macOS 13 and newer, and Windows: written, not tried (a test build must not enter itself) |
| `BrowserWindow#query-session-end` | open | open | open | last-window-guard.js |  |
| `BrowserWindow#session-end` | open | open | open | last-window-guard.js, quit-guard.js |  |
| `BrowserWindow.flashFrame` | open | works | open | notifications.js |  |
| `BrowserWindow.getOpacity` | open | open | open | swoopdive-underneath.js |  |
| `BrowserWindow.isContentProtected` | works | open | open | swoopdive-underneath.js |  |
| `BrowserWindow.isFocusable` | works | open | open | ipc/ipc-swoopdive.js |  |
| `BrowserWindow.maximize` | open | open | open | window-modes.js, windowstate.js |  |
| `BrowserWindow.minimize` | works | open | works | swoopdive-underneath.js |  |
| `BrowserWindow.moveTop` | open | works | works | computer-hud.js |  |
| `BrowserWindow.restore` | works | open | works | ipc/ipc-features.js, ipc/ipc-phone.js, llm.js, main.js +1 |  |
| `BrowserWindow.setEnabled` | open | open | open | bridge-approval.js, ipc/ipc-bugbot.js, ipc/ipc-features.js, ipc/ipc-windows-extensions.js +1 |  |
| `BrowserWindow.setFullScreen` | open | open | open | window-modes.js |  |
| `BrowserWindow.setShape` | open | open | open | swoopdive-underneath.js | SwoopDive, the hole in the window beneath: Windows written, not yet seen; macOS and Linux never ask for it (swoopdive-underneath.js) |
| `BrowserWindow.setTitleBarOverlay` | open | works | open | ipc/ipc-features.js, main.js | the window's own strip with its buttons |
| `BrowserWindow.unmaximize` | open | open | open | window-modes.js |  |
| `Clipboard.readImage` | open | open | open | native-clipboard.js |  |
| `Clipboard.readText` | open | open | open | commands.js, native-clipboard.js |  |
| `Clipboard.write` | open | open | open | swoopdive/src/own/hands.js |  |
| `Clipboard.writeImage` | open | open | open | ctx-image-items.js, ipc/ipc-features-2.js, window-modes.js |  |
| `Clipboard.writeText` | open | open | open | ctx-image-items.js, native-clipboard.js |  |
| `CommandLine.getSwitchValue` | open | open | open | app-system.js | as above |
| `CommandLine.removeSwitch` | open | open | open | debug-port-guard.js | as above |
| `DesktopCapturer.getSources` | open | open | open | computer.js, computeruse.js, ipc/ipc-swoopdive.js | macOS asks for the permission with it and makes the picture with its own tool; Windows and Linux never need it, computer.js has its own way there |
| `Dialog.showErrorBox` | open | open | open | main.js |  |
| `Dialog.showMessageBox` | open | open | open | ipc/ipc-phone.js, ipc/ipc-windows-extensions.js, ipc-confirm.js, last-window-guard.js +3 |  |
| `Dialog.showOpenDialog` | open | open | open | ipc/ipc-features-2.js, ipc/ipc-features.js, ipc/ipc-runtimes.js, keybindings.js |  |
| `Dialog.showSaveDialog` | open | open | open | ipc/ipc-features-2.js, ipc/ipc-runtimes.js, ipc/ipc-windows-extensions.js |  |
| `Dock.bounce` | open | open | open | ipc/ipc-phone.js, notifications.js |  |
| `Dock.setBadge` | works | open | open | notifications.js |  |
| `Menu.setApplicationMenu` | open | open | open | ipc/ipc-windows-extensions.js |  |
| `NativeTheme#updated` | open | open | open | main.js |  |
| `PowerMonitor.getSystemIdleTime` | open | open | worse | swoopdive-underneath.js | X11 and GNOME: written, not tried; other Wayland desktops do not say it ("in use") |
| `Protocol.handle` | open | open | open | main.js, window-security.js |  |
| `Protocol.isProtocolHandled` | open | open | open | ipc/ipc-windows-extensions.js |  |
| `SafeStorage.decryptString` | works | works | open | secretstore.js, swoopdive-host.js | with the key above |
| `SafeStorage.encryptString` | works | works | open | secretstore.js, swoopdive-host.js | with the key above |
| `Screen.dipToScreenRect` | open | open | open | swoopdive-underneath.js |  |
| `Screen.screenToDipPoint` | open | open | open | ipc/ipc-swoopdive.js |  |
| `Session.loadExtension` | open | open | open | ipc/ipc-windows-extensions.js | the app shows an extension's pages itself and runs its background script in a page nobody sees; chrome.extension.getBackgroundPage answers nothing |
| `Shell.beep` | open | open | open | desktop-recorder.js |  |
| `SystemPreferences.getMediaAccessStatus` | works | open | open | computeruse.js, ipc/ipc-self-heal.js |  |
| `SystemPreferences.isTrustedAccessibilityClient` | works | open | open | computer.js, computeruse.js, ipc/ipc-self-heal.js, ipc/ipc-swoopdive.js |  |
| `Tray#click` | open | open | open | main.js |  |
| `UtilityProcess.fork` | open | works | open | ide/pty.js, ipc/ipc-voice.js |  |
| `WebContents#did-navigate-in-page` | works | works | open | computer-hud.js |  |
| `WebContents#input-event` | open | open | open | ipc/ipc-windows-extensions.js |  |
| `WebContents.closeDevTools` | open | open | open | browser.js |  |
| `WebContents.copyImageAt` | open | open | open | ctx-image-items.js |  |
| `WebContents.getOSProcessId` | open | open | open | perf-probe.js |  |
| `WebContents.postMessage` | open | open | open | ide/codebase-index.js, ide/pty-worker.js, ide/pty.js, ipc/ipc-voice.js +4 |  |
| `WebContents.toggleDevTools` | open | open | open | main.js |  |
| `WebRequest.onBeforeRequest` | open | open | open | verify-ui.js |  |
| `WebRequest.onCompleted` | open | open | open | verify-ui.js |  |
| `WebRequest.onErrorOccurred` | open | open | open | verify-ui.js |  |

## Channels not seen yet

Their handler is there. One that only refused in the trial (no account, no key) is among them.

| System | channels |
|---|---|
| macOS | 160: autobot:artifactOpenExternal, autobot:autoRouterTest, autobot:cliResumeId, autobot:cliTerminalTurns, autobot:computerUsePreviewHud, autobot:configurePlugin, autobot:cu, autobot:depsInstallLsp, autobot:devServerStart, autobot:devcontainerStop, autobot:devcontainerUp, autobot:docsReindex, autobot:doctorRun, autobot:duetReview, autobot:enhancePrompt, autobot:envTestRemote, autobot:envTestSsh, autobot:expandMcpPrompt, autobot:extBridgeInstallBrowser, autobot:extBridgeLaunchBrowser, autobot:extensionClose, autobot:extensionServePage, autobot:freellmImportKeys, autobot:freellmLaunchDesktop, autobot:freellmSaveSingleKey, autobot:gdriveConnect, autobot:gdriveRead, autobot:gdriveSearch, autobot:installGitPlugin, autobot:licenseLinkPoll, autobot:licenseLinkStart, autobot:licensePassword, autobot:licenseVerify, autobot:listAgents, autobot:marketplaceAdd, autobot:marketplaceCheckUpdates, autobot:marketplaceInstall, autobot:marketplacePlugins, autobot:marketplaceRefresh, autobot:marketplaceRemove, autobot:marketplaceUpdate, autobot:ollamaServe, autobot:paradevAddMcp, autobot:paradevTasks, autobot:paradevTranscribe, autobot:paradevWorkspaces, autobot:phoneInviteLink, autobot:pluginAuthStart, autobot:proactiveAction, autobot:projectMemoryRemoveLine, autobot:providerAddBearer, autobot:providerAdoptClaude, autobot:providerAutoHeal, autobot:providerImport, autobot:providerReconnectClaude, autobot:providerReconnectClaudeCode, autobot:providerSetActive, autobot:providerSignIn, autobot:providerSignInManual, autobot:providerSubmitCode, autobot:pushCommand, autobot:pushVerifyPairing, autobot:reaConnect, autobot:reaDoctor, autobot:reaInstall, autobot:reaStatus, autobot:relaunchApp, autobot:remoteRelayConfigure, autobot:replyRecap, autobot:repoPackAddWorkflow, autobot:repoPackInstall, autobot:repoPackSetOptional, autobot:runtimesRollback, autobot:runtimesUpdate, autobot:sessionResume, autobot:slackTest, autobot:slidesUpload, autobot:speak, autobot:sshListDir, autobot:sshTrustHostKey, autobot:statusPortStop, autobot:studioAction, autobot:swarmControl, autobot:testPlugin, autobot:tinySample, autobot:transcribeAudio, autobot:unfurl, autobot:updateApply, autobot:updateCuratedMemory, autobot:updateDownload, autobot:vmFrame, autobot:vmProbe, autobot:vmSnapshotBeforeRisky, bugbot:serverStatus, bugbot:setup, cloud:addSyncDevice, cloud:cancelTask, cloud:enableSync, cloud:joinSync, cloud:listSyncDevices, cloud:listTasks, cloud:pair, cloud:pushSchedules, cloud:revokeKey, cloud:revokeSyncDevice, cloud:sendKeys, cloud:submitTask, cloud:unpushSchedule, extension-host:agentic-call, extension-host:agentic-reply, extension-host:installed, extension-host:listen, extension-host:report-again, extension-host:serves-page, git:createPr, git:issues, git:mergePr, git:prFeedback, git:prStatus, git:publish, gitacct:add, gitacct:devicePoll, gitacct:deviceStart, gitacct:ghCli, gitacct:repos, ide:dapCommand, ide:dapInstallAdapter, ide:dapStart, ide:inlineComplete, ide:lspInstall, ide:notebookInterrupt, ide:ptySetMeta, ide:scmCommitMessage, ide:scmPrSummary, ide:terminalSuggest, ide:terminalSuggestCancel, ide:testCancel, ideext:iconTheme, ideext:icons, linear:test, oauth:startCliLogin, oauth:submitCliLoginCode, orca:installRepo, orca:remove, pr:checkout, pr:files, pr:list, pr:postReview, projects:clone, reviews:list, reviews:remove, reviews:save, reviews:summary, settingsSync:changePassphrase, settingsSync:enable, settingsSync:syncNow, settingsSync:updatePassphrase, settingsSync:wipeRemote, teammates:answer, teammates:workerDone |
| Windows | 155: autobot:artifactOpenExternal, autobot:autoRouterTest, autobot:cliResumeId, autobot:cliTerminalTurns, autobot:computerUsePreviewHud, autobot:configurePlugin, autobot:cu, autobot:depsInstallLsp, autobot:devServerStart, autobot:devcontainerStop, autobot:devcontainerUp, autobot:docsReindex, autobot:doctorRun, autobot:duetReview, autobot:enhancePrompt, autobot:envTestRemote, autobot:envTestSsh, autobot:expandMcpPrompt, autobot:extBridgeInstallBrowser, autobot:extBridgeLaunchBrowser, autobot:extensionClose, autobot:extensionServePage, autobot:freellmImportKeys, autobot:freellmLaunchDesktop, autobot:freellmSaveSingleKey, autobot:gdriveConnect, autobot:gdriveRead, autobot:gdriveSearch, autobot:installGitPlugin, autobot:licenseLinkPoll, autobot:licenseLinkStart, autobot:licensePassword, autobot:licenseVerify, autobot:listAgents, autobot:marketplaceAdd, autobot:marketplaceCheckUpdates, autobot:marketplaceInstall, autobot:marketplacePlugins, autobot:marketplaceRefresh, autobot:marketplaceRemove, autobot:marketplaceUpdate, autobot:ollamaServe, autobot:paradevAddMcp, autobot:paradevTasks, autobot:paradevTranscribe, autobot:paradevWorkspaces, autobot:phoneInviteLink, autobot:pluginAuthStart, autobot:proactiveAction, autobot:projectMemoryRemoveLine, autobot:providerAddBearer, autobot:providerReconnectClaudeCode, autobot:providerSetActive, autobot:providerSignIn, autobot:providerSignInManual, autobot:providerSubmitCode, autobot:pushCommand, autobot:pushVerifyPairing, autobot:reaConnect, autobot:reaDoctor, autobot:reaInstall, autobot:reaStatus, autobot:relaunchApp, autobot:remoteRelayConfigure, autobot:replyRecap, autobot:repoPackAddWorkflow, autobot:repoPackInstall, autobot:repoPackSetOptional, autobot:runtimesRollback, autobot:runtimesUpdate, autobot:sessionResume, autobot:slackTest, autobot:slidesUpload, autobot:speak, autobot:sshListDir, autobot:sshTrustHostKey, autobot:statusPortStop, autobot:studioAction, autobot:swarmControl, autobot:testPlugin, autobot:tinySample, autobot:transcribeAudio, autobot:unfurl, autobot:updateApply, autobot:updateCuratedMemory, autobot:updateDownload, autobot:vmFrame, autobot:vmProbe, autobot:vmSnapshotBeforeRisky, bugbot:serverStatus, bugbot:setup, cloud:addSyncDevice, cloud:cancelTask, cloud:enableSync, cloud:joinSync, cloud:listSyncDevices, cloud:listTasks, cloud:pair, cloud:pushSchedules, cloud:revokeKey, cloud:revokeSyncDevice, cloud:sendKeys, cloud:submitTask, cloud:unpushSchedule, extension-host:agentic-call, extension-host:agentic-reply, extension-host:installed, extension-host:listen, extension-host:report-again, extension-host:serves-page, git:createPr, git:issues, git:mergePr, git:prFeedback, git:prStatus, git:publish, gitacct:add, gitacct:devicePoll, gitacct:deviceStart, gitacct:ghCli, gitacct:repos, ide:dapCommand, ide:dapInstallAdapter, ide:dapStart, ide:inlineComplete, ide:lspInstall, ide:notebookInterrupt, ide:ptySetMeta, ide:scmCommitMessage, ide:scmPrSummary, ide:terminalSuggest, ide:terminalSuggestCancel, ide:testCancel, ideext:iconTheme, ideext:icons, linear:test, oauth:submitCliLoginCode, orca:installRepo, orca:remove, pr:checkout, pr:files, pr:list, pr:postReview, projects:clone, reviews:list, reviews:remove, reviews:save, reviews:summary, settingsSync:changePassphrase, settingsSync:enable, settingsSync:syncNow, settingsSync:updatePassphrase, settingsSync:wipeRemote, teammates:answer, teammates:workerDone |
| Linux | 155: autobot:artifactOpenExternal, autobot:autoRouterTest, autobot:cliResumeId, autobot:cliTerminalTurns, autobot:computerUsePreviewHud, autobot:configurePlugin, autobot:cu, autobot:depsInstallLsp, autobot:devServerStart, autobot:devcontainerStop, autobot:devcontainerUp, autobot:docsReindex, autobot:doctorRun, autobot:duetReview, autobot:enhancePrompt, autobot:envTestRemote, autobot:envTestSsh, autobot:expandMcpPrompt, autobot:extBridgeInstallBrowser, autobot:extBridgeLaunchBrowser, autobot:extensionClose, autobot:extensionServePage, autobot:freellmImportKeys, autobot:freellmLaunchDesktop, autobot:freellmSaveSingleKey, autobot:gdriveConnect, autobot:gdriveRead, autobot:gdriveSearch, autobot:installGitPlugin, autobot:licenseLinkPoll, autobot:licenseLinkStart, autobot:licensePassword, autobot:licenseVerify, autobot:listAgents, autobot:marketplaceAdd, autobot:marketplaceCheckUpdates, autobot:marketplaceInstall, autobot:marketplacePlugins, autobot:marketplaceRefresh, autobot:marketplaceRemove, autobot:marketplaceUpdate, autobot:ollamaServe, autobot:paradevAddMcp, autobot:paradevTasks, autobot:paradevTranscribe, autobot:paradevWorkspaces, autobot:phoneInviteLink, autobot:pluginAuthStart, autobot:proactiveAction, autobot:projectMemoryRemoveLine, autobot:providerAddBearer, autobot:providerReconnectClaudeCode, autobot:providerSetActive, autobot:providerSignIn, autobot:providerSignInManual, autobot:providerSubmitCode, autobot:pushCommand, autobot:pushVerifyPairing, autobot:reaConnect, autobot:reaDoctor, autobot:reaInstall, autobot:reaStatus, autobot:relaunchApp, autobot:remoteRelayConfigure, autobot:replyRecap, autobot:repoPackAddWorkflow, autobot:repoPackInstall, autobot:repoPackSetOptional, autobot:runtimesRollback, autobot:runtimesUpdate, autobot:sessionResume, autobot:slackTest, autobot:slidesUpload, autobot:speak, autobot:sshListDir, autobot:sshTrustHostKey, autobot:statusPortStop, autobot:studioAction, autobot:swarmControl, autobot:testPlugin, autobot:tinySample, autobot:transcribeAudio, autobot:unfurl, autobot:updateApply, autobot:updateCuratedMemory, autobot:updateDownload, autobot:vmFrame, autobot:vmProbe, autobot:vmSnapshotBeforeRisky, bugbot:serverStatus, bugbot:setup, cloud:addSyncDevice, cloud:cancelTask, cloud:enableSync, cloud:joinSync, cloud:listSyncDevices, cloud:listTasks, cloud:pair, cloud:pushSchedules, cloud:revokeKey, cloud:revokeSyncDevice, cloud:sendKeys, cloud:submitTask, cloud:unpushSchedule, extension-host:agentic-call, extension-host:agentic-reply, extension-host:installed, extension-host:listen, extension-host:report-again, extension-host:serves-page, git:createPr, git:issues, git:mergePr, git:prFeedback, git:prStatus, git:publish, gitacct:add, gitacct:devicePoll, gitacct:deviceStart, gitacct:ghCli, gitacct:repos, ide:dapCommand, ide:dapInstallAdapter, ide:dapStart, ide:inlineComplete, ide:lspInstall, ide:notebookInterrupt, ide:ptySetMeta, ide:scmCommitMessage, ide:scmPrSummary, ide:terminalSuggest, ide:terminalSuggestCancel, ide:testCancel, ideext:iconTheme, ideext:icons, linear:test, oauth:submitCliLoginCode, orca:installRepo, orca:remove, pr:checkout, pr:files, pr:list, pr:postReview, projects:clone, reviews:list, reviews:remove, reviews:save, reviews:summary, settingsSync:changePassphrase, settingsSync:enable, settingsSync:syncNow, settingsSync:updatePassphrase, settingsSync:wipeRemote, teammates:answer, teammates:workerDone |

## Pages and views

How many of the channels that a file asks for were seen (macOS / Windows / Linux).

| File | channels seen | of |
|---|---|---|
| components/AboutSection.jsx | 17 / 17 / 17 | 20 |
| components/AgentCardStack.jsx | 1 / 1 / 1 | 1 |
| components/AutomationsView.jsx | 28 / 28 / 28 | 33 |
| components/CliLoginModal.jsx | 4 / 6 / 6 | 10 |
| components/CodeReviewPane.jsx | 17 / 17 / 17 | 22 |
| components/DuetReviewPanel.jsx | 0 / 0 / 0 | 1 |
| components/EventTriggerFields.jsx | 2 / 2 / 2 | 3 |
| components/InteractiveTutorialModal.jsx | 4 / 4 / 4 | 4 |
| components/LicenseGate.jsx | 11 / 11 / 11 | 14 |
| components/LightSetup.jsx | 11 / 11 / 11 | 14 |
| components/LiveProgress.jsx | 1 / 1 / 1 | 1 |
| components/MediaDocCard.jsx | 2 / 2 / 2 | 3 |
| components/MediaStudioView.jsx | 5 / 5 / 5 | 6 |
| components/MissionControlPane.jsx | 12 / 12 / 12 | 15 |
| components/ProactiveDashboard.jsx | 4 / 4 / 4 | 5 |
| components/ProjectTrustCard.jsx | 1 / 1 / 1 | 1 |
| components/QuestionDock.jsx | 11 / 11 / 11 | 14 |
| components/StatusBar.jsx | 23 / 23 / 23 | 29 |
| components/browser/BrowserPaneView.jsx (has guest pages) | 25 / 25 / 25 | 29 |
| components/chat/AddDocsDialog.jsx | 1 / 1 / 1 | 1 |
| components/chat/AgentTerminal.jsx | 26 / 26 / 26 | 35 |
| components/chat/AgentTerminals.jsx | 2 / 2 / 2 | 2 |
| components/chat/CacheTimerChip.jsx | 1 / 1 / 1 | 1 |
| components/chat/ClaudeImportBanner.jsx | 2 / 2 / 2 | 2 |
| components/chat/ComputerBar.jsx | 1 / 1 / 1 | 1 |
| components/chat/DocPreviewPane.jsx | 12 / 12 / 12 | 15 |
| components/chat/EnvExecRows.jsx | 3 / 3 / 3 | 4 |
| components/chat/EnvPanelRows.jsx | 2 / 2 / 2 | 3 |
| components/chat/EnvPanelView.jsx | 42 / 42 / 42 | 65 |
| components/chat/InputBarView.jsx | 231 / 235 / 235 | 297 |
| components/chat/IssuesPrCard.jsx | 20 / 20 / 20 | 33 |
| components/chat/LibraryViews.jsx | 26 / 26 / 26 | 33 |
| components/chat/ModelPickerPopover.jsx | 18 / 20 / 20 | 27 |
| components/chat/PaneControls.jsx | 12 / 12 / 12 | 15 |
| components/chat/PlanUsageCard.jsx | 1 / 1 / 1 | 1 |
| components/chat/PluginsMenu.jsx | 5 / 5 / 5 | 6 |
| components/chat/PrReviewList.jsx | 20 / 20 / 20 | 29 |
| components/chat/PromptSuggestions.jsx | 1 / 1 / 1 | 3 |
| components/chat/ReadAloudButton.jsx | 14 / 14 / 14 | 17 |
| components/chat/RemoteControlRow.jsx | 6 / 6 / 6 | 7 |
| components/chat/SideChatPane.jsx | 12 / 12 / 12 | 15 |
| components/chat/SpecsPane.jsx | 5 / 5 / 5 | 5 |
| components/chat/SshHostDialog.jsx | 2 / 2 / 2 | 5 |
| components/chat/StreamingMarkdown.jsx | 11 / 11 / 11 | 14 |
| components/chat/TokenUsageChip.jsx | 11 / 11 / 11 | 14 |
| components/chat/VmLiveView.jsx | 1 / 1 / 1 | 3 |
| components/chat/WorkspaceViews.jsx | 171 / 171 / 171 | 216 |
| components/chat/WorktreeChip.jsx | 16 / 16 / 16 | 19 |
| components/common/ErrorBoundary.jsx | 1 / 1 / 1 | 1 |
| components/customizations/ClaudeMarketplaces.jsx | 6 / 6 / 6 | 18 |
| components/customizations/CustomizationsHub.jsx | 24 / 24 / 24 | 42 |
| components/customizations/DesktopRecorderPanel.jsx | 1 / 1 / 1 | 1 |
| components/customizations/FeaturedPacks.jsx | 3 / 3 / 3 | 6 |
| components/customizations/OrcaPlugins.jsx | 7 / 7 / 7 | 21 |
| components/customizations/PluginReviews.jsx | 0 / 0 / 0 | 3 |
| components/firstrun/FirstRun.jsx | 60 / 64 / 64 | 85 |
| components/firstrun/FirstRunSettings.jsx | 25 / 25 / 25 | 31 |
| components/firstrun/LookPicker.jsx | 3 / 3 / 3 | 3 |
| components/inbox/ActivityInbox.jsx | 2 / 2 / 2 | 3 |
| components/inbox/AgentHub.jsx | 9 / 9 / 9 | 12 |
| components/notepads/NotepadsPage.jsx | 18 / 18 / 18 | 21 |
| components/palette/JumpPalette.jsx | 3 / 3 / 3 | 4 |
| components/projects/NewWorkspacePanel.jsx | 3 / 3 / 3 | 3 |
| components/projects/ProjectsPage.jsx | 13 / 13 / 13 | 14 |
| components/sidebar/AccountMenu.jsx | 15 / 15 / 15 | 18 |
| components/sidebar/ProjectsSidebar.jsx | 5 / 5 / 5 | 6 |
| components/sidebar/RecentlyDeleted.jsx | 2 / 2 / 2 | 2 |
| components/statusbar/Popover.jsx | 11 / 11 / 11 | 14 |
| components/statusbar/RightSegments.jsx | 11 / 11 / 11 | 14 |
| components/statusbar/SegmentMenu.jsx | 11 / 11 / 11 | 14 |
| components/statusbar/SidebarFoot.jsx | 12 / 12 / 12 | 16 |
| components/statusbar/UsageSegment.jsx | 11 / 11 / 11 | 14 |
| components/swarm/TeamRoutingBoard.jsx | 11 / 11 / 11 | 14 |
| components/swoopdive/SwoopDivePanel.jsx | 5 / 5 / 5 | 6 |
| components/teammates/TeammateHome.jsx | 5 / 5 / 5 | 5 |
| components/teammates/TeammatesPage.jsx | 9 / 9 / 9 | 9 |
| components/teammates/TeammatesSidebar.jsx | 5 / 5 / 5 | 5 |
| components/worktrees/WorktreeActions.jsx | 5 / 5 / 5 | 5 |
| features/AppModals.jsx | 2 / 2 / 2 | 5 |
| features/ProjectMemorySection.jsx | 2 / 2 / 2 | 3 |
| features/WorkspacePanels.jsx | 9 / 9 / 9 | 11 |
| ide/AgentChangesPanel.jsx | 4 / 4 / 4 | 4 |
| ide/CloneDialog.jsx | 2 / 2 / 2 | 3 |
| ide/EmbedModeButton.jsx | 1 / 1 / 1 | 1 |
| ide/FileTree.jsx | 17 / 17 / 17 | 21 |
| ide/FimSettingsButton.jsx | 12 / 12 / 12 | 15 |
| ide/GitPanel.jsx | 18 / 18 / 18 | 22 |
| ide/IdeStatusBar.jsx | 15 / 15 / 15 | 18 |
| ide/IdeWorkbench.jsx | 80 / 80 / 80 | 96 |
| ide/InlineEditWidget.jsx | 4 / 4 / 4 | 4 |
| ide/MindMapView.jsx | 1 / 1 / 1 | 1 |
| ide/MonacoPane.jsx | 18 / 18 / 18 | 22 |
| ide/NotebookPane.jsx | 3 / 3 / 3 | 4 |
| ide/QuickOpenModal.jsx | 2 / 2 / 2 | 2 |
| ide/SearchPanel.jsx | 2 / 2 / 2 | 2 |
| ide/TerminalCmdK.jsx | 0 / 0 / 0 | 2 |
| ide/TerminalPanel.jsx | 15 / 15 / 15 | 18 |
| ide/ThemesPanel.jsx | 12 / 12 / 12 | 16 |
| ide/debug/DebugView.jsx | 0 / 0 / 0 | 1 |
| ide/lazyViews.jsx | 81 / 81 / 81 | 97 |
| ide/preview/LivePreviewPane.jsx (has guest pages) | 3 / 3 / 3 | 4 |
| ide/scm/MergeEditor.jsx | 5 / 5 / 5 | 5 |
| ide/scm/ScmDiffView.jsx | 3 / 3 / 3 | 3 |
| ide/scm/ScmEditorHost.jsx | 5 / 5 / 5 | 5 |
| ide/scm/ScmPanelParts.jsx | 4 / 4 / 4 | 6 |
| components/settings/AgentsMdSection.jsx | 4 / 4 / 4 | 4 |
| components/settings/AutoPickCard.jsx | 1 / 1 / 1 | 1 |
| components/settings/BugBotRelayCard.jsx | 7 / 7 / 7 | 9 |
| components/settings/DocsIndexCard.jsx | 2 / 2 / 2 | 2 |
| components/settings/ExecEnvCards.jsx | 2 / 2 / 2 | 4 |
| components/settings/ExtendedSettingsPanels.jsx | 24 / 24 / 24 | 30 |
| components/settings/HealthResetPanel.jsx | 24 / 24 / 24 | 30 |
| components/settings/LinearAgentCard.jsx | 6 / 6 / 6 | 7 |
| components/settings/LinkOpenRow.jsx | 2 / 2 / 2 | 2 |
| components/settings/LookLayoutCard.jsx | 3 / 3 / 3 | 3 |
| components/settings/MigrationWizard.jsx | 5 / 5 / 5 | 5 |
| components/settings/NetworkPrivacyCard.jsx | 2 / 2 / 2 | 2 |
| components/settings/OrchPaidProvidersPanel.jsx | 10 / 12 / 12 | 16 |
| components/settings/OrgSection.jsx | 2 / 2 / 2 | 2 |
| components/settings/ParadevIntegrationCard.jsx | 2 / 2 / 2 | 5 |
| components/settings/PartsSection.jsx | 1 / 1 / 1 | 1 |
| components/settings/PhoneLinkCard.jsx | 5 / 5 / 5 | 6 |
| components/settings/PlanUsagePanel.jsx | 1 / 1 / 1 | 1 |
| components/settings/ProjectSettingsPanel.jsx | 1 / 1 / 1 | 1 |
| components/settings/RemotePairing.jsx | 1 / 1 / 1 | 2 |
| components/settings/SettingsModalBody.jsx | 276 / 280 / 280 | 360 |
| components/settings/SettingsSections.jsx | 58 / 62 / 62 | 83 |
| components/settings/SettingsSyncCard.jsx | 5 / 5 / 5 | 9 |
| components/settings/SettingsView.jsx | 276 / 280 / 280 | 360 |
| components/settings/ShortcutsEditor.jsx | 3 / 3 / 3 | 3 |
| components/settings/StorageSection.jsx | 1 / 1 / 1 | 1 |
| components/settings/UsageHistorySection.jsx | 11 / 11 / 11 | 14 |
| components/settings/VoiceSection.jsx | 6 / 6 / 6 | 7 |
| components/settings/YourServerSection.jsx | 1 / 1 / 1 | 1 |
| App.jsx (has guest pages) | 82 / 82 / 82 | 85 |
| main.jsx | 2 / 2 / 2 | 2 |
| hooks/slashCommands.jsx | 24 / 24 / 24 | 26 |
| hooks/useAppResilience.js | 9 / 9 / 9 | 9 |
| hooks/useAutobotEventStream.js | 3 / 3 / 3 | 3 |
| hooks/useComposerVoice.js | 1 / 1 / 1 | 1 |
| hooks/useContinueInChat.js | 2 / 2 / 2 | 2 |
| hooks/usePerConvSessionState.js | 6 / 6 / 6 | 6 |
| hooks/useRendererReady.js | 1 / 1 / 1 | 1 |
| hooks/useStoreProjects.js | 2 / 2 / 2 | 2 |
| hooks/useTeammateFeed.js | 3 / 3 / 3 | 3 |
| hooks/useVoiceConversation.js | 2 / 2 / 2 | 3 |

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
| Browser storage (localStorage) | works | works | works | 36 |  |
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
