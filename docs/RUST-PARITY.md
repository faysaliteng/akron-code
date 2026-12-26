# Rust version: parity with the Electron version

Made by `node scripts/tauri/parity.js --write` from the code of version 1.8.71; do not edit by hand. The reasons come from `src-tauri/sidecar/electron-shim/gaps.js`.

"works" means: the code path is there and nothing it calls is a placeholder. What was really tried on a running app is in the column "tried" (from `docs/rust-parity-tried.json`). The Rust version replaces the old one when no line says "missing" or "worse" and every feature was tried on its system.

## Summary

|  | lines | macOS works / worse / missing | Windows | Linux |
|---|---|---|---|---|
| Features | 47 | 26 / 16 / 5 | 15 / 26 / 6 | 23 / 18 / 6 |
| Channels | 708 | 690 / 4 / 14 | 650 / 44 / 14 | 686 / 8 / 14 |
| Electron calls and events in use | 196 | 155 / 26 / 15 | 146 / 32 / 18 | 154 / 26 / 16 |
| Pages and views (files) | 189 | 147 / 39 / 3 | 125 / 61 / 3 | 143 / 43 / 3 |
| Browser abilities the window uses | 20 | 17 / 2 / 1 | 18 / 1 / 1 | 17 / 2 / 1 |

## Features

| Feature | macOS | Windows | Linux | tried (macOS / Windows / Linux) | what is left |
|---|---|---|---|---|---|
| Chat with every AI (API keys, sign-ins, own servers, free router) (48) | works | worse | works | - / - / - | 7 of 48 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Command line agents (Claude Code, Codex, Gemini, Copilot, Kimi, Cursor, OpenCode …) (19) | works | worse | works | - / - / - | 4 of 19 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Sub-agents, swarm, teammates (20) | works | worse | works | - / - / - | 1 of 20 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| SwoopDive with its button, bar and pointer (12) | worse | worse | worse | - / - / - | fading and the hole in the window beneath, idle time and permission answers are missing; 2 of 12 channels: WebContents#will-redirect, DesktopCapturer.getSources, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable |
| Voice: typing, reading aloud, talking (3) | works | worse | worse | - / - / - | 1 of 3 channels: App#render-process-gone |
| Browser pane with the agent's own tools (30) | missing | missing | missing | - / - / - | needs guest pages (browser pane); 4 of 30 channels: WebContents.capturePage, Session.clearStorageData, WebContents.goBack, WebContents.goForward |
| Live preview of the user's own app (1) | missing | missing | missing | - / - / - | needs guest pages (browser pane); 1 of 1 channels: WebContents.hostWebContents, Debugger.sendCommand, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler |
| Browser extension in the user's Chrome (4) | works | works | works | - / - / - |  |
| VS Code extensions (views, icons, themes) (10) | worse | worse | worse | - / - / - | their windows open without their connection script; 1 of 10 channels: WebContents#did-fail-load, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler, Session.setDevicePermissionHandler |
| Terminals (14) | works | worse | worse | - / - / - | 2 of 14 channels: App#render-process-gone, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Editor, files, search, language servers (35) | works | worse | works | - / - / - | 9 of 35 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Debugger and notebooks (11) | works | works | works | - / - / - |  |
| Git, pull requests, git accounts (41) | works | worse | works | - / - / - | 9 of 41 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Worktrees (10) | works | works | works | - / - / - |  |
| SSH, remote computers, containers, virtual machines (24) | works | works | works | - / - / - |  |
| Cloud tasks and sync (30) | works | works | works | - / - / - |  |
| MCP servers and connectors (15) | works | worse | worse | - / - / - | 1 of 15 channels: BrowserWindow.setMenuBarVisibility |
| Skills, plugins, agents, hooks (34) | works | works | works | - / - / - |  |
| Memory, notebooks, documents, notepads (32) | works | works | works | - / - / - |  |
| Automations and schedules (6) | works | works | works | - / - / - |  |
| Phone link (7) | works | works | works | - / - / - |  |
| Linear, BugBot, Slack relays (12) | works | works | works | - / - / - |  |
| Pictures, films, documents, PDF (26) | worse | worse | worse | - / - / - | 11 of 26 channels: WebContents.printToPDF, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Check of made pages by eye (1) | missing | missing | missing | - / - / - | no picture of a page |
| Chats kept on this computer (database, search, trash, archive) (18) | works | works | works | - / - / - |  |
| Usage, plans, storage page (4) | worse | worse | worse | - / - / - | 2 of 4 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, Session.clearCodeCaches |
| Licence and sign-in to Akron (11) | works | works | works | - / - / - |  |
| Permission questions and safety rules (18) | works | works | works | - / - / - |  |
| Settings, backup, repair (13) | works | worse | works | - / - / - | 4 of 13 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Keyboard shortcuts (3) | worse | worse | worse | - / - / - | shortcuts watched by the back end while the page has the keys |
| Quick Entry (shortcut from anywhere) (2) | worse | worse | worse | - / - / - | 1 of 2 channels: WebContents#will-redirect |
| Several windows, split view (5) | worse | worse | worse | - / - / - | 1 of 5 channels: WebContents#input-event, WebContents#before-input-event, WebContents#will-redirect |
| Clipboard with pictures (4) | works | worse | worse | - / - / - | text, HTML and pictures: written, not tried in the app yet |
| Files dropped on the window | worse | worse | worse | - / - / - | the page sees drags again, and the real paths come along: written, its parts tested; not tried in the app yet |
| Notifications, with a click that opens the chat (3) | worse | worse | worse | - / - / - | a click opens the chat: tested from the shell's message to the page; not yet seen with a real notification |
| Tray, menus, dock (1) | works | works | works | - / - / - |  |
| Links akron:// and helio:// | worse | worse | worse | - / - / - | a link opens in the running app and one that starts the app is not lost: tested in the back end; the entry in the system: written, not tried; the schemes must stand in the packages |
| Start at login, keep awake (1) | worse | worse | works | - / - / - | start at login: written for macOS 13 and Windows, not tried; Linux as before |
| Updates of the app (10) | missing | missing | missing | - / - / - | switched off: every release is an Electron app; 1 of 10 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Languages of the window | works | works | works | - / - / - |  |
| Right-click menus | worse | worse | worse | - / - / - | the WebView's own |
| Secrets of an Electron user are taken over | works | worse | works | - / - / - | macOS: opened, tried with records of Electron 43; Windows: written, not tried |
| Settings, chats and projects of an Electron user are taken over | worse | worse | worse | - / - / - | written (same folder, the page's settings come along once), not yet seen in the running app |
| Sign-ins of the browser pane are taken over | missing | missing | missing | - / - / - | cookies lie in Chromium's file |
| Crash reports and stall watch (6) | worse | worse | worse | - / - / - | crashes and errors of the page are not seen |
| Download and installation for this system | worse | missing | missing | - / - / - | macOS: a test build; Windows and Linux were never built |
| Everything else (channels in none of the lines above) (191) | worse | worse | worse | - / - / - | 191 channels |

## Electron calls and events that do not yet work the same

| Call or #event | macOS | Windows | Linux | stand-in | used in | note |
|---|---|---|---|---|---|---|
| `App#child-process-gone` | worse | worse | worse | none | crash-report.js, gpu-safe.js | a crash of the WebView's helper processes is not seen |
| `App#render-process-gone` | works | worse | worse | there | crash-report.js, ide/ipc.js, ipc/ipc-voice.js, renderer-recovery.js | a crash of the page is not seen and not repaired |
| `App.disableHardwareAcceleration` | works | worse | works | hollow | gpu-safe.js | the system WebView has its own drawing process; on Windows the switch for bad graphics drivers is not passed on yet |
| `App.isHidden` | worse | works | works | hollow | swoopdive-underneath.js | always "no" |
| `App.setAppUserModelId` | works | worse | works | hollow | main.js | toasts carry the app's own id: written, not tried in the app yet |
| `App.setAsDefaultProtocolClient` | worse | worse | worse | hollow | main.js | written, not tried in the app yet; the schemes must also stand in the packages |
| `App.setLoginItemSettings` | worse | worse | works | hollow | app-system.js | macOS 13 and newer, and Windows: written, not tried (a test build must not enter itself) |
| `BrowserWindow#query-session-end` | works | missing | works | there | last-window-guard.js | shutdown is not announced |
| `BrowserWindow#session-end` | works | missing | works | there | last-window-guard.js, quit-guard.js | shutdown is not announced |
| `BrowserWindow.getOpacity` | worse | worse | worse | hollow | swoopdive-underneath.js | always 1 |
| `BrowserWindow.getParentWindow` | worse | worse | worse | hollow | ipc/ipc-swoopdive.js | always none: child windows count as windows of their own |
| `BrowserWindow.isContentProtected` | worse | worse | worse | none | swoopdive-underneath.js | not answered |
| `BrowserWindow.setFullScreenable` | worse | works | works | hollow | computer-hud.js | ignored |
| `BrowserWindow.setHiddenInMissionControl` | worse | works | works | none | computer-hud.js | ignored |
| `BrowserWindow.setIcon` | works | worse | worse | hollow | main.js | the icon of the program is shown |
| `BrowserWindow.setMenuBarVisibility` | works | worse | worse | hollow | ipc/ipc-features.js, ipc/ipc-windows-extensions.js, main.js | ignored |
| `BrowserWindow.setOpacity` | missing | missing | missing | hollow | swoopdive-underneath.js | SwoopDive: the window beneath does not fade |
| `BrowserWindow.setShape` | works | missing | missing | hollow | swoopdive-underneath.js | SwoopDive: the hole in the window beneath |
| `BrowserWindow.setTitleBarOverlay` | works | worse | works | hollow | ipc/ipc-features.js, main.js | Windows shows its own title bar above the app's |
| `Debugger.sendCommand` | missing | missing | missing | hollow | ide/preview-net.js, perf-probe.js | needs guest pages (browser pane) |
| `DesktopCapturer.getSources` | worse | worse | worse | hollow | computer.js, computeruse.js, ipc/ipc-swoopdive.js | no picture through the app itself; the system's own tool is used instead |
| `PowerMonitor.getSystemIdleTime` | works | works | worse | there | swoopdive-underneath.js | X11 and GNOME: written, not tried; other Wayland desktops do not say it ("in use") |
| `SafeStorage.decryptString` | works | worse | works | there | secretstore.js, swoopdive-host.js | as above |
| `SafeStorage.encryptString` | works | worse | works | there | secretstore.js, swoopdive-host.js | as above |
| `SafeStorage.isEncryptionAvailable` | works | worse | works | there | secretstore.js, swoopdive-host.js | written for Windows (area `secrets`), not tried there: it opens the key of all saved secrets |
| `Session.clearCodeCaches` | worse | worse | worse | none | storage-usage.js | nothing is cleared |
| `Session.clearStorageData` | worse | worse | worse | hollow | ipc/ipc-features-2.js, verify-ui.js | nothing is cleared |
| `Session.getAllExtensions` | worse | worse | worse | hollow | ipc/ipc-windows-extensions.js | no extensions in the browser pane |
| `Session.getExtension` | worse | worse | worse | hollow | extensionhost.js | as above |
| `Session.loadExtension` | missing | missing | missing | hollow | ipc/ipc-windows-extensions.js | Chrome extensions need Chromium |
| `Session.setDevicePermissionHandler` | missing | missing | missing | hollow | window-security.js | needs guest pages (browser pane) |
| `Session.setPermissionCheckHandler` | worse | worse | worse | hollow | ide/preview-net.js, main.js, window-security.js | the WebView's own rules apply, not the app's |
| `Session.setPermissionRequestHandler` | worse | worse | worse | hollow | ide/preview-net.js, main.js, window-security.js | as above |
| `WebContents#before-input-event` | worse | worse | worse | there | ipc/ipc-windows-extensions.js, main.js, swoopdive-underneath.js | shortcuts that the back end watches for in a window do nothing |
| `WebContents#console-message` | worse | worse | worse | there | main.js, verify-ui.js | errors of the page are not written down |
| `WebContents#context-menu` | worse | worse | worse | there | main.js | the WebView's own right-click menu, without spelling, "copy image" and the like |
| `WebContents#did-fail-load` | worse | worse | worse | there | browser.js, ipc/ipc-windows-extensions.js, verify-ui.js | a page that cannot be opened is not reported |
| `WebContents#input-event` | worse | worse | worse | there | ipc/ipc-windows-extensions.js | not reported |
| `WebContents#will-attach-webview` | missing | missing | missing | there | media-gen.js, window-security.js | needs guest pages (browser pane) |
| `WebContents#will-redirect` | missing | missing | missing | there | browser.js, extensionhost.js, main.js, media-gen.js +1 | needs guest pages (browser pane) |
| `WebContents.canGoBack` | missing | missing | missing | hollow | browser.js | needs guest pages (browser pane) |
| `WebContents.canGoForward` | missing | missing | missing | hollow | browser.js | needs guest pages (browser pane) |
| `WebContents.capturePage` | missing | missing | missing | hollow | browser.js, media-gen.js, verify-ui.js | no picture of a page: no check of a made page by eye, no artifact picture |
| `WebContents.copyImageAt` | worse | worse | worse | none | ctx-image-items.js | missing in the right-click menu |
| `WebContents.disableDeviceEmulation` | missing | missing | missing | none | browser.js | needs guest pages (browser pane) |
| `WebContents.downloadURL` | worse | worse | worse | none | ctx-image-items.js | missing in the right-click menu |
| `WebContents.enableDeviceEmulation` | missing | missing | missing | none | browser.js | needs guest pages (browser pane) |
| `WebContents.goBack` | missing | missing | missing | hollow | browser.js, extensionhost.js, ipc/ipc-features-2.js, tools/browser-executors.js | needs guest pages (browser pane) |
| `WebContents.goForward` | missing | missing | missing | hollow | browser.js, extensionhost.js, ipc/ipc-features-2.js, tools/browser-executors.js | needs guest pages (browser pane) |
| `WebContents.hostWebContents` | missing | missing | missing | none | browser.js, ide/preview-net.js | needs guest pages (browser pane) |
| `WebContents.printToPDF` | missing | missing | missing | hollow | doc-studio.js, ipc/ipc-windows-extensions.js | no PDF from a page |
| `WebRequest.onBeforeRequest` | worse | worse | worse | hollow | verify-ui.js | the check of a made page cannot count its requests |
| `WebRequest.onCompleted` | worse | worse | worse | hollow | verify-ui.js | as above |
| `WebRequest.onErrorOccurred` | worse | worse | worse | hollow | verify-ui.js | as above |

## Channels that reach one of them

All other channels of the 708 have their handler and reach no gap.

| Channel | macOS | Windows | Linux | through |
|---|---|---|---|---|
| `autobot:artifactPrint` | missing | missing | missing | WebContents.printToPDF |
| `autobot:browserCaptureElement` | missing | missing | missing | WebContents.capturePage |
| `autobot:browserClearData` | worse | worse | worse | Session.clearStorageData |
| `autobot:browserGoBack` | missing | missing | missing | WebContents.goBack |
| `autobot:browserGoForward` | missing | missing | missing | WebContents.goForward |
| `autobot:chatOnce` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:compact` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:doctorList` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:doctorOnError` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:doctorRun` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:doctorStatus` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:extensionOpen` | missing | missing | missing | WebContents#did-fail-load, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler, Session.setDevicePermissionHandler, Session.loadExtension, Session.getAllExtensions, WebContents#will-redirect |
| `autobot:gdriveConnect` | works | worse | worse | BrowserWindow.setMenuBarVisibility |
| `autobot:mediaKeysSave` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:mediaStudioCatalog` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:mediaStudioGenerate` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, WebContents#will-redirect, WebContents#will-attach-webview, WebContents.capturePage |
| `autobot:mediaVerifyModels` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:openAbout` | missing | missing | missing | BrowserWindow.setMenuBarVisibility, WebContents#will-redirect |
| `autobot:openArtifactWindow` | missing | missing | missing | WebContents#input-event, WebContents#before-input-event, WebContents#will-redirect |
| `autobot:openComputerPanel` | missing | missing | missing | WebContents#will-redirect |
| `autobot:openQuickEntry` | missing | missing | missing | WebContents#will-redirect |
| `autobot:planUsage` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:pluginAuthStart` | works | worse | worse | BrowserWindow.setMenuBarVisibility |
| `autobot:printToPdf` | missing | missing | missing | WebContents.printToPDF, WebContents#will-redirect |
| `autobot:run` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimes` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimesCheck` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimesRollback` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimesUpdate` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:setSettings` | worse | worse | works | BrowserWindow.setTitleBarOverlay, App.setLoginItemSettings |
| `autobot:slidesExportPptx` | missing | missing | missing | WebContents.printToPDF |
| `autobot:storage` | worse | worse | worse | Session.clearCodeCaches |
| `autobot:studioAction` | missing | missing | missing | WebContents#will-redirect, WebContents#will-attach-webview, WebContents.capturePage, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, WebContents.printToPDF |
| `autobot:swarmControl` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:swoopdive` | worse | worse | worse | DesktopCapturer.getSources, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:testProvider` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:voice` | works | worse | worse | App#render-process-gone |
| `ide:createEntry` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:deleteEntry` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:duplicateEntry` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitBranches` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitCheckout` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitCommit` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitDiscard` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitFileAtHead` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitStage` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitStagePatch` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitStatus` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitUnstage` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:livePreviewNetWatch` | missing | missing | missing | WebContents.hostWebContents, Debugger.sendCommand, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler |
| `ide:ptyCreate` | works | worse | worse | App#render-process-gone, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:ptyRestore` | works | worse | worse | App#render-process-gone |
| `ide:readFile` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:readTree` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:renameEntry` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:replace` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:search` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:writeFile` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |

## Pages and views that reach one of them

| File | macOS | Windows | Linux | channels |
|---|---|---|---|---|
| components/AboutSection.jsx | worse | worse | worse | autobot:openAbout |
| components/CodeReviewPane.jsx | works | worse | worse | autobot:voice |
| components/MediaDocCard.jsx | worse | worse | worse | autobot:mediaStudioCatalog, autobot:studioAction |
| components/MediaStudioView.jsx | worse | worse | worse | autobot:mediaStudioCatalog, autobot:mediaVerifyModels, autobot:mediaStudioGenerate, autobot:studioAction |
| components/StatusBar.jsx | works | worse | works | autobot:planUsage, autobot:runtimes, autobot:runtimesUpdate |
| components/browser/BrowserPaneView.jsx (has guest pages) | missing | missing | missing | autobot:browserCaptureElement, autobot:browserClearData |
| components/chat/AgentTerminal.jsx | works | worse | worse | autobot:runtimes, autobot:runtimesUpdate, ide:ptyCreate, ide:ptyRestore |
| components/chat/CacheTimerChip.jsx | worse | worse | worse | autobot:browserClearData |
| components/chat/ComputerBar.jsx | worse | worse | worse | autobot:swoopdive |
| components/chat/DocPreviewPane.jsx | works | worse | works | ide:readFile |
| components/chat/EnvExecRows.jsx | worse | worse | worse | autobot:browserClearData |
| components/chat/EnvPanelView.jsx | worse | worse | worse | autobot:voice, autobot:browserClearData, autobot:planUsage |
| components/chat/InputBarView.jsx | worse | worse | worse | ide:readFile, autobot:pluginAuthStart, autobot:browserClearData, autobot:voice, autobot:runtimes, autobot:runtimesCheck +30 |
| components/chat/IssuesPrCard.jsx | worse | worse | worse | autobot:voice, autobot:browserClearData |
| components/chat/LibraryViews.jsx | worse | worse | worse | autobot:pluginAuthStart, autobot:extensionOpen |
| components/chat/ModelPickerPopover.jsx | worse | worse | works | autobot:setSettings |
| components/chat/PlanUsageCard.jsx | works | worse | works | autobot:planUsage |
| components/chat/PluginsMenu.jsx | worse | worse | worse | autobot:pluginAuthStart, autobot:browserClearData |
| components/chat/PrReviewList.jsx | worse | worse | worse | autobot:voice, autobot:browserClearData |
| components/chat/PromptSuggestions.jsx | works | worse | works | autobot:chatOnce |
| components/chat/ReadAloudButton.jsx | works | worse | worse | autobot:voice |
| components/chat/SideChatPane.jsx | works | worse | works | autobot:chatOnce |
| components/chat/WorkspaceViews.jsx | worse | worse | worse | autobot:openArtifactWindow, autobot:printToPdf, autobot:chatOnce, autobot:voice, autobot:mediaStudioCatalog, autobot:studioAction +25 |
| components/chat/WorktreeChip.jsx | worse | worse | worse | autobot:browserClearData |
| components/customizations/ClaudeMarketplaces.jsx | worse | worse | worse | autobot:browserClearData |
| components/customizations/CustomizationsHub.jsx | worse | worse | worse | autobot:browserClearData |
| components/customizations/OrcaPlugins.jsx | worse | worse | worse | autobot:browserClearData |
| components/firstrun/FirstRun.jsx | worse | worse | worse | autobot:runtimes, autobot:runtimesCheck, autobot:runtimesUpdate, autobot:runtimesRollback, autobot:planUsage, autobot:browserClearData |
| components/firstrun/FirstRunSettings.jsx | worse | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData |
| components/inbox/AgentHub.jsx | worse | worse | worse | autobot:browserClearData |
| components/notepads/NotepadsPage.jsx | worse | worse | worse | autobot:browserClearData |
| components/projects/NewWorkspacePanel.jsx | worse | worse | worse | autobot:browserClearData |
| components/projects/ProjectsPage.jsx | worse | worse | worse | autobot:browserClearData |
| components/swoopdive/SwoopDivePanel.jsx | worse | worse | worse | autobot:swoopdive, autobot:setSettings, autobot:voice |
| features/AppModals.jsx | works | worse | worse | autobot:gdriveConnect |
| ide/AgentChangesPanel.jsx | works | worse | works | ide:gitStage, ide:deleteEntry, ide:gitDiscard, ide:gitUnstage |
| ide/FileTree.jsx | works | worse | works | ide:createEntry, ide:renameEntry, ide:duplicateEntry, ide:deleteEntry |
| ide/GitPanel.jsx | works | worse | works | ide:gitBranches, ide:gitStage, ide:gitUnstage, ide:gitDiscard, ide:gitCommit, ide:gitCheckout |
| ide/IdeStatusBar.jsx | works | worse | works | ide:gitBranches, ide:gitCheckout |
| ide/IdeWorkbench.jsx | worse | worse | worse | ide:readTree, ide:gitStatus, ide:readFile, ide:gitFileAtHead, ide:writeFile, ide:gitDiscard +15 |
| ide/MonacoPane.jsx | works | worse | works | ide:gitStagePatch |
| ide/SearchPanel.jsx | works | worse | works | ide:search, ide:replace |
| ide/TerminalPanel.jsx | works | worse | worse | ide:ptyCreate, ide:ptyRestore |
| ide/lazyViews.jsx | worse | worse | worse | ide:readTree, ide:gitStatus, ide:readFile, ide:gitFileAtHead, ide:writeFile, ide:gitDiscard +15 |
| ide/preview/LivePreviewPane.jsx (has guest pages) | missing | missing | missing | ide:readFile, ide:livePreviewNetWatch |
| ide/scm/MergeEditor.jsx | works | worse | works | ide:gitUnstage, ide:gitStage |
| ide/scm/ScmDiffView.jsx | works | worse | works | ide:gitUnstage, ide:gitStage |
| ide/scm/ScmEditorHost.jsx | works | worse | works | ide:gitUnstage, ide:gitStage |
| components/settings/AgentsMdSection.jsx | worse | worse | worse | autobot:browserClearData |
| components/settings/BugBotRelayCard.jsx | worse | worse | worse | autobot:browserClearData |
| components/settings/ExecEnvCards.jsx | worse | worse | worse | autobot:browserClearData |
| components/settings/ExtendedSettingsPanels.jsx | worse | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData |
| components/settings/HealthResetPanel.jsx | worse | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData |
| components/settings/PlanUsagePanel.jsx | works | worse | works | autobot:planUsage |
| components/settings/SettingsModalBody.jsx | worse | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData, autobot:voice, autobot:swoopdive, autobot:setSettings +33 |
| components/settings/SettingsSections.jsx | worse | worse | worse | autobot:runtimes, autobot:runtimesCheck, autobot:runtimesUpdate, autobot:runtimesRollback, autobot:planUsage, autobot:browserClearData |
| components/settings/SettingsView.jsx | worse | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData, autobot:voice, autobot:swoopdive, autobot:setSettings +33 |
| components/settings/StorageSection.jsx | worse | worse | worse | autobot:storage |
| components/settings/VoiceSection.jsx | works | worse | worse | autobot:voice |
| components/settings/YourServerSection.jsx | worse | worse | worse | autobot:browserClearData |
| App.jsx (has guest pages) | missing | missing | missing | autobot:setSettings, autobot:compact, autobot:run, autobot:testProvider, ide:readFile, autobot:openQuickEntry +1 |
| hooks/slashCommands.jsx | worse | worse | worse | autobot:chatOnce, autobot:doctorRun, autobot:swoopdive |
| hooks/useAutobotEventStream.js | works | worse | works | autobot:doctorOnError, ide:readTree |
| hooks/usePerConvSessionState.js | worse | worse | works | autobot:setSettings |

## Browser abilities the window uses

| Ability | macOS | Windows | Linux | files | note |
|---|---|---|---|---|---|
| &lt;webview> guest pages | missing | missing | missing | 5 | browser pane and live preview show a message instead |
| Paths of dropped files (webUtils.getPathForFile) | works | works | works | 1 |  |
| Drag and drop inside the window | works | works | works | 5 |  |
| Microphone (getUserMedia) | worse | worse | worse | 4 | not tried; needs the usage text in the bundle and the permission answer |
| Audio worklet | works | works | works | 1 |  |
| Speech recognition of the browser | works | works | works | 1 | only a last resort; the app has its own |
| Speech output of the browser | works | works | works | 1 |  |
| Workers | works | works | works | 2 |  |
| Clipboard: read by script | works | works | works | 1 |  |
| Clipboard: write by script | works | works | works | 9 |  |
| Window dragging by CSS (-webkit-app-region) | works | works | works | 5 |  |
| Browser storage (localStorage) | works | works | works | 36 | what an Electron copy kept there comes along once (area `takeover`) |
| requestIdleCallback | worse | works | worse | 1 | not in WebKit; the code goes on without it |
| OffscreenCanvas | works | works | works | 1 |  |
| Notifications of the browser | works | works | works | 1 |  |
| Pop-up windows (window.open) | works | works | works | 6 |  |
| Right-click menu of the page | works | works | works | 4 |  |
| Scroll bars drawn by CSS (::-webkit-scrollbar) | works | works | works | 3 |  |
| Blurred backgrounds (backdrop-filter) | works | works | works | 9 |  |
| Custom elements zoom (CSS zoom) | works | works | works | 1 |  |

## Settings pages

General, Appearance, Notifications, Shortcuts, Models & Accounts, Orchestrator & Swarm, Images & Video APIs, Usage history, Memory & Notebooks, AGENTS.md, Capabilities & Tools, Skills & Plugins, MCP Connectors, Project & Budget, Worktrees, Environments, Import & Migrate, Git accounts, Browser Extension, Server & Pairing, Voice & Dictation, Reverse Engineering, Permissions & Privacy, Storage, Runtimes & Updates, About & License, Give Feedback
