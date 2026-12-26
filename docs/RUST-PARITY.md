# Rust version: parity with the Electron version

Made by `node scripts/tauri/parity.js --write` from the code of version 1.9.0; do not edit by hand. The reasons come from `src-tauri/sidecar/electron-shim/gaps.js`.

"works" means: the code path is there and nothing it calls is a placeholder. What was really tried on a running app is in the column "tried" (from `docs/rust-parity-tried.json`). The Rust version replaces the old one when no line says "missing" or "worse" and every feature was tried on its system.

## Summary

|  | lines | macOS works / worse / missing | Windows | Linux |
|---|---|---|---|---|
| Features | 47 | 25 / 22 / 0 | 16 / 31 / 0 | 25 / 22 / 0 |
| Channels | 708 | 694 / 14 / 0 | 653 / 55 / 0 | 690 / 18 / 0 |
| Electron calls and events in use | 196 | 180 / 16 / 0 | 153 / 43 / 0 | 165 / 31 / 0 |
| Pages and views (files) | 189 | 164 / 25 / 0 | 127 / 62 / 0 | 147 / 42 / 0 |
| Browser abilities the window uses | 20 | 18 / 2 / 0 | 18 / 2 / 0 | 17 / 3 / 0 |

## Features

| Feature | macOS | Windows | Linux | tried (macOS / Windows / Linux) | what is left |
|---|---|---|---|---|---|
| Chat with every AI (API keys, sign-ins, own servers, free router) (48) | works | worse | works | - / - / - | 7 of 48 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Command line agents (Claude Code, Codex, Gemini, Copilot, Kimi, Cursor, OpenCode …) (19) | works | worse | works | - / - / - | 4 of 19 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Sub-agents, swarm, teammates (20) | works | worse | works | - / - / - | 1 of 20 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| SwoopDive with its button, bar and pointer (12) | worse | worse | worse | - / - / - | written, not yet seen in the running app; 2 of 12 channels: WebContents#will-redirect, DesktopCapturer.getSources, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable |
| Voice: typing, reading aloud, talking (3) | worse | worse | worse | - / - / - | 1 of 3 channels: App#render-process-gone |
| Browser pane with the agent's own tools (30) | worse | worse | worse | - / - / - | written, not yet seen in the running app; 4 of 30 channels: WebContents.capturePage, Session.clearStorageData, WebContents.goBack, WebContents.goForward |
| Live preview of the user's own app (1) | worse | worse | worse | - / - / - | written, not yet seen in the running app; 1 of 1 channels: WebContents.hostWebContents, Debugger.sendCommand, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler |
| Browser extension in the user's Chrome (4) | works | works | works | - / - / - |  |
| VS Code extensions (views, icons, themes) (10) | worse | worse | worse | - / - / - | written, not yet seen in the running app: their windows have their connection script; 1 of 10 channels: WebContents#did-fail-load, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler, Session.loadExtension |
| Terminals (14) | worse | worse | worse | - / - / - | 2 of 14 channels: App#render-process-gone, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Editor, files, search, language servers (35) | works | worse | works | - / - / - | 9 of 35 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Debugger and notebooks (11) | works | works | works | - / - / - |  |
| Git, pull requests, git accounts (41) | works | worse | works | - / - / - | 9 of 41 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Worktrees (10) | works | works | works | - / - / - |  |
| SSH, remote computers, containers, virtual machines (24) | works | works | works | - / - / - |  |
| Cloud tasks and sync (30) | works | works | works | - / - / - |  |
| MCP servers and connectors (15) | works | works | works | - / - / - |  |
| Skills, plugins, agents, hooks (34) | works | works | works | - / - / - |  |
| Memory, notebooks, documents, notepads (32) | works | works | works | - / - / - |  |
| Automations and schedules (6) | works | works | works | - / - / - |  |
| Phone link (7) | works | works | works | - / - / - |  |
| Linear, BugBot, Slack relays (12) | works | works | works | - / - / - |  |
| Pictures, films, documents, PDF (26) | worse | worse | worse | - / - / - | 11 of 26 channels: WebContents.printToPDF, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Check of made pages by eye (1) | worse | worse | worse | - / - / - | written, not yet seen in the running app |
| Chats kept on this computer (database, search, trash, archive) (18) | works | works | works | - / - / - |  |
| Usage, plans, storage page (4) | works | worse | works | - / - / - | 1 of 4 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Licence and sign-in to Akron (11) | works | works | works | - / - / - |  |
| Permission questions and safety rules (18) | works | works | works | - / - / - |  |
| Settings, backup, repair (13) | works | worse | works | - / - / - | 4 of 13 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Keyboard shortcuts (3) | worse | worse | worse | - / - / - | written, not yet seen in the running app: shortcuts watched by the back end while the page has the keys |
| Quick Entry (shortcut from anywhere) (2) | worse | worse | worse | - / - / - | 1 of 2 channels: WebContents#will-redirect |
| Several windows, split view (5) | worse | worse | worse | - / - / - | 1 of 5 channels: WebContents#input-event, WebContents#before-input-event, WebContents#will-redirect |
| Clipboard with pictures (4) | works | worse | worse | - / - / - | text, HTML and pictures: written, not tried in the app yet |
| Files dropped on the window | worse | worse | worse | - / - / - | the page sees drags again, and the real paths come along: written, its parts tested; not tried in the app yet |
| Notifications, with a click that opens the chat (3) | worse | worse | worse | - / - / - | a click opens the chat: tested from the shell's message to the page; not yet seen with a real notification |
| Tray, menus, dock (1) | works | works | works | - / - / - |  |
| Links akron:// and helio:// | worse | worse | worse | - / - / - | a link opens in the running app and one that starts the app is not lost: tested in the back end; the entry in the system: written, not tried; the schemes must stand in the packages |
| Start at login, keep awake (1) | worse | worse | works | - / - / - | start at login: written for macOS 13 and Windows, not tried; Linux as before |
| Updates of the app (10) | worse | worse | worse | - / - / - | written, not yet seen in the running app: the updater takes the files of a release of the Rust version; 1 of 10 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Languages of the window | works | works | works | - / - / - |  |
| Right-click menus | worse | worse | worse | - / - / - | written, not yet seen in the running app |
| Secrets of an Electron user are taken over | works | worse | works | - / - / - | macOS: opened, tried with records of Electron 43; Windows: written, not tried |
| Settings, chats and projects of an Electron user are taken over | worse | worse | worse | - / - / - | written (same folder, the page's settings come along once), not yet seen in the running app |
| Sign-ins of the browser pane are taken over | worse | worse | worse | - / - / - | written, not yet seen in the running app: tested with a made-up store of the old version |
| Crash reports and stall watch (6) | worse | worse | worse | - / - / - | written, not yet seen in the running app |
| Download and installation for this system | worse | worse | worse | - / - / - | written, not yet seen in the running app: the packages of all systems are built, installed and started on GitHub (rust-release.yml) |
| Everything else (channels in none of the lines above) (191) | worse | worse | worse | - / - / - | 191 channels |

## Electron calls and events that do not yet work the same

| Call or #event | macOS | Windows | Linux | stand-in | used in | note |
|---|---|---|---|---|---|---|
| `App#child-process-gone` | works | worse | works | there | crash-report.js, gpu-safe.js | written, not yet seen in the running app: Windows tells of the drawing and helper processes; WebKit repairs its own by itself and says nothing |
| `App#render-process-gone` | worse | worse | worse | there | crash-report.js, ide/ipc.js, ipc/ipc-voice.js, renderer-recovery.js | written, not yet seen in the running app: all three systems |
| `App.disableHardwareAcceleration` | works | worse | works | there | gpu-safe.js | written, not yet seen in the running app: Windows: --disable-gpu for the app's pages and the browser pane |
| `App.setAppUserModelId` | works | worse | works | hollow | main.js | toasts carry the app's own id: written, not tried in the app yet |
| `App.setAsDefaultProtocolClient` | worse | worse | worse | hollow | main.js | written, not tried in the app yet; the schemes must also stand in the packages |
| `App.setLoginItemSettings` | worse | worse | works | hollow | app-system.js | macOS 13 and newer, and Windows: written, not tried (a test build must not enter itself) |
| `BrowserWindow#query-session-end` | works | worse | works | there | last-window-guard.js | written, not yet seen in the running app |
| `BrowserWindow#session-end` | works | worse | works | there | last-window-guard.js, quit-guard.js | written, not yet seen in the running app |
| `BrowserWindow.getOpacity` | works | worse | works | hollow | swoopdive-underneath.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `BrowserWindow.getParentWindow` | worse | worse | worse | hollow | ipc/ipc-swoopdive.js | written, not yet seen in the running app |
| `BrowserWindow.isContentProtected` | works | worse | worse | none | swoopdive-underneath.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `BrowserWindow.setOpacity` | works | worse | works | hollow | swoopdive-underneath.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `BrowserWindow.setShape` | works | worse | works | hollow | swoopdive-underneath.js | SwoopDive, the hole in the window beneath: Windows written, not yet seen; macOS and Linux never ask for it (swoopdive-underneath.js) |
| `BrowserWindow.setTitleBarOverlay` | works | worse | works | hollow | ipc/ipc-features.js, main.js | written, not yet seen in the running app: the window's own strip with its buttons |
| `Debugger.sendCommand` | works | worse | worse | hollow | ide/preview-net.js, perf-probe.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `DesktopCapturer.getSources` | worse | works | works | there | computer.js, computeruse.js, ipc/ipc-swoopdive.js | written, not yet seen in the running app: macOS asks for the permission with it and makes the picture with its own tool; Windows and Linux never need it, computer.js has its own way there |
| `PowerMonitor.getSystemIdleTime` | works | works | worse | there | swoopdive-underneath.js | X11 and GNOME: written, not tried; other Wayland desktops do not say it ("in use") |
| `SafeStorage.decryptString` | works | worse | works | there | secretstore.js, swoopdive-host.js | as above |
| `SafeStorage.encryptString` | works | worse | works | there | secretstore.js, swoopdive-host.js | as above |
| `SafeStorage.isEncryptionAvailable` | works | worse | works | there | secretstore.js, swoopdive-host.js | written for Windows (area `secrets`), not tried there: it opens the key of all saved secrets |
| `Session.clearStorageData` | works | worse | worse | hollow | ipc/ipc-features-2.js, verify-ui.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `Session.loadExtension` | worse | worse | worse | hollow | ipc/ipc-windows-extensions.js | written, not yet seen in the running app: the app shows an extension's pages itself and runs its background script in a page nobody sees; chrome.extension.getBackgroundPage answers nothing |
| `Session.setPermissionCheckHandler` | worse | worse | worse | hollow | ide/preview-net.js, main.js, window-security.js | written, not yet seen in the running app: the shell keeps the same rule: only the app's own page; the browser pane asks its session |
| `Session.setPermissionRequestHandler` | worse | worse | worse | hollow | ide/preview-net.js, main.js, window-security.js | written, not yet seen in the running app: the shell keeps the same rule: only the app's own page; the browser pane asks its session |
| `WebContents#before-input-event` | works | worse | worse | there | ipc/ipc-windows-extensions.js, main.js, swoopdive-underneath.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebContents#console-message` | works | worse | worse | there | main.js, verify-ui.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebContents#context-menu` | works | worse | worse | there | main.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebContents#did-fail-load` | works | worse | worse | there | browser.js, ipc/ipc-windows-extensions.js, verify-ui.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebContents#input-event` | worse | worse | worse | there | ipc/ipc-windows-extensions.js | written, not yet seen in the running app |
| `WebContents#will-attach-webview` | worse | worse | worse | there | media-gen.js, window-security.js | written, not yet seen in the running app |
| `WebContents#will-redirect` | worse | worse | worse | there | browser.js, extensionhost.js, main.js, media-gen.js +1 | written, not yet seen in the running app |
| `WebContents.canGoBack` | works | worse | worse | hollow | browser.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebContents.canGoForward` | works | worse | worse | hollow | browser.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebContents.capturePage` | works | worse | worse | hollow | browser.js, media-gen.js, verify-ui.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebContents.copyImageAt` | works | worse | worse | none | ctx-image-items.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebContents.disableDeviceEmulation` | worse | worse | worse | none | browser.js | written, not yet seen in the running app |
| `WebContents.downloadURL` | works | worse | worse | none | ctx-image-items.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebContents.enableDeviceEmulation` | worse | worse | worse | none | browser.js | written, not yet seen in the running app |
| `WebContents.goBack` | works | worse | worse | hollow | browser.js, extensionhost.js, ipc/ipc-features-2.js, tools/browser-executors.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebContents.goForward` | works | worse | worse | hollow | browser.js, extensionhost.js, ipc/ipc-features-2.js, tools/browser-executors.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebContents.hostWebContents` | worse | worse | worse | none | browser.js, ide/preview-net.js | written, not yet seen in the running app |
| `WebContents.printToPDF` | works | worse | worse | hollow | doc-studio.js, ipc/ipc-windows-extensions.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebRequest.onBeforeRequest` | worse | worse | worse | hollow | verify-ui.js | written, not yet seen in the running app |
| `WebRequest.onCompleted` | works | worse | worse | hollow | verify-ui.js | macOS: seen in the running app; elsewhere written, not yet seen |
| `WebRequest.onErrorOccurred` | worse | worse | worse | hollow | verify-ui.js | written, not yet seen in the running app |

## Channels that reach one of them

All other channels of the 708 have their handler and reach no gap.

| Channel | macOS | Windows | Linux | through |
|---|---|---|---|---|
| `autobot:artifactPrint` | works | worse | worse | WebContents.printToPDF |
| `autobot:browserCaptureElement` | works | worse | worse | WebContents.capturePage |
| `autobot:browserClearData` | works | worse | worse | Session.clearStorageData |
| `autobot:browserGoBack` | works | worse | worse | WebContents.goBack |
| `autobot:browserGoForward` | works | worse | worse | WebContents.goForward |
| `autobot:chatOnce` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:compact` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:doctorList` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:doctorOnError` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:doctorRun` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:doctorStatus` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:extensionOpen` | worse | worse | worse | WebContents#did-fail-load, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler, Session.loadExtension, WebContents#will-redirect |
| `autobot:mediaKeysSave` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:mediaStudioCatalog` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:mediaStudioGenerate` | worse | worse | worse | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, WebContents#will-redirect, WebContents#will-attach-webview, WebContents.capturePage |
| `autobot:mediaVerifyModels` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:openAbout` | worse | worse | worse | WebContents#will-redirect |
| `autobot:openArtifactWindow` | worse | worse | worse | WebContents#input-event, WebContents#before-input-event, WebContents#will-redirect |
| `autobot:openComputerPanel` | worse | worse | worse | WebContents#will-redirect |
| `autobot:openQuickEntry` | worse | worse | worse | WebContents#will-redirect |
| `autobot:planUsage` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:printToPdf` | worse | worse | worse | WebContents.printToPDF, WebContents#will-redirect |
| `autobot:run` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimes` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimesCheck` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimesRollback` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimesUpdate` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:setSettings` | worse | worse | works | BrowserWindow.setTitleBarOverlay, App.setLoginItemSettings |
| `autobot:slidesExportPptx` | works | worse | worse | WebContents.printToPDF |
| `autobot:studioAction` | worse | worse | worse | WebContents#will-redirect, WebContents#will-attach-webview, WebContents.capturePage, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, WebContents.printToPDF |
| `autobot:swarmControl` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:swoopdive` | worse | worse | works | DesktopCapturer.getSources, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:testProvider` | works | worse | works | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:voice` | worse | worse | worse | App#render-process-gone |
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
| `ide:livePreviewNetWatch` | worse | worse | worse | WebContents.hostWebContents, Debugger.sendCommand, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler |
| `ide:ptyCreate` | worse | worse | worse | App#render-process-gone, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:ptyRestore` | worse | worse | worse | App#render-process-gone |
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
| components/CodeReviewPane.jsx | worse | worse | worse | autobot:voice |
| components/MediaDocCard.jsx | worse | worse | worse | autobot:mediaStudioCatalog, autobot:studioAction |
| components/MediaStudioView.jsx | worse | worse | worse | autobot:mediaStudioCatalog, autobot:mediaVerifyModels, autobot:mediaStudioGenerate, autobot:studioAction |
| components/StatusBar.jsx | works | worse | works | autobot:planUsage, autobot:runtimes, autobot:runtimesUpdate |
| components/browser/BrowserPaneView.jsx (has guest pages) | works | worse | worse | autobot:browserCaptureElement, autobot:browserClearData |
| components/chat/AgentTerminal.jsx | worse | worse | worse | autobot:runtimes, autobot:runtimesUpdate, ide:ptyCreate, ide:ptyRestore |
| components/chat/CacheTimerChip.jsx | works | worse | worse | autobot:browserClearData |
| components/chat/ComputerBar.jsx | worse | worse | works | autobot:swoopdive |
| components/chat/DocPreviewPane.jsx | works | worse | works | ide:readFile |
| components/chat/EnvExecRows.jsx | works | worse | worse | autobot:browserClearData |
| components/chat/EnvPanelView.jsx | worse | worse | worse | autobot:voice, autobot:browserClearData, autobot:planUsage |
| components/chat/InputBarView.jsx | worse | worse | worse | ide:readFile, autobot:browserClearData, autobot:voice, autobot:runtimes, autobot:runtimesCheck, autobot:runtimesUpdate +29 |
| components/chat/IssuesPrCard.jsx | worse | worse | worse | autobot:voice, autobot:browserClearData |
| components/chat/LibraryViews.jsx | worse | worse | worse | autobot:extensionOpen |
| components/chat/ModelPickerPopover.jsx | worse | worse | works | autobot:setSettings |
| components/chat/PlanUsageCard.jsx | works | worse | works | autobot:planUsage |
| components/chat/PluginsMenu.jsx | works | worse | worse | autobot:browserClearData |
| components/chat/PrReviewList.jsx | worse | worse | worse | autobot:voice, autobot:browserClearData |
| components/chat/PromptSuggestions.jsx | works | worse | works | autobot:chatOnce |
| components/chat/ReadAloudButton.jsx | worse | worse | worse | autobot:voice |
| components/chat/SideChatPane.jsx | works | worse | works | autobot:chatOnce |
| components/chat/WorkspaceViews.jsx | worse | worse | worse | autobot:openArtifactWindow, autobot:printToPdf, autobot:chatOnce, autobot:voice, autobot:mediaStudioCatalog, autobot:studioAction +24 |
| components/chat/WorktreeChip.jsx | works | worse | worse | autobot:browserClearData |
| components/customizations/ClaudeMarketplaces.jsx | works | worse | worse | autobot:browserClearData |
| components/customizations/CustomizationsHub.jsx | works | worse | worse | autobot:browserClearData |
| components/customizations/OrcaPlugins.jsx | works | worse | worse | autobot:browserClearData |
| components/firstrun/FirstRun.jsx | works | worse | worse | autobot:runtimes, autobot:runtimesCheck, autobot:runtimesUpdate, autobot:runtimesRollback, autobot:planUsage, autobot:browserClearData |
| components/firstrun/FirstRunSettings.jsx | works | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData |
| components/inbox/AgentHub.jsx | works | worse | worse | autobot:browserClearData |
| components/notepads/NotepadsPage.jsx | works | worse | worse | autobot:browserClearData |
| components/projects/NewWorkspacePanel.jsx | works | worse | worse | autobot:browserClearData |
| components/projects/ProjectsPage.jsx | works | worse | worse | autobot:browserClearData |
| components/swoopdive/SwoopDivePanel.jsx | worse | worse | worse | autobot:swoopdive, autobot:setSettings, autobot:voice |
| ide/AgentChangesPanel.jsx | works | worse | works | ide:gitStage, ide:deleteEntry, ide:gitDiscard, ide:gitUnstage |
| ide/FileTree.jsx | works | worse | works | ide:createEntry, ide:renameEntry, ide:duplicateEntry, ide:deleteEntry |
| ide/GitPanel.jsx | works | worse | works | ide:gitBranches, ide:gitStage, ide:gitUnstage, ide:gitDiscard, ide:gitCommit, ide:gitCheckout |
| ide/IdeStatusBar.jsx | works | worse | works | ide:gitBranches, ide:gitCheckout |
| ide/IdeWorkbench.jsx | worse | worse | worse | ide:readTree, ide:gitStatus, ide:readFile, ide:gitFileAtHead, ide:writeFile, ide:gitDiscard +15 |
| ide/MonacoPane.jsx | works | worse | works | ide:gitStagePatch |
| ide/SearchPanel.jsx | works | worse | works | ide:search, ide:replace |
| ide/TerminalPanel.jsx | worse | worse | worse | ide:ptyCreate, ide:ptyRestore |
| ide/lazyViews.jsx | worse | worse | worse | ide:readTree, ide:gitStatus, ide:readFile, ide:gitFileAtHead, ide:writeFile, ide:gitDiscard +15 |
| ide/preview/LivePreviewPane.jsx (has guest pages) | worse | worse | worse | ide:readFile, ide:livePreviewNetWatch |
| ide/scm/MergeEditor.jsx | works | worse | works | ide:gitUnstage, ide:gitStage |
| ide/scm/ScmDiffView.jsx | works | worse | works | ide:gitUnstage, ide:gitStage |
| ide/scm/ScmEditorHost.jsx | works | worse | works | ide:gitUnstage, ide:gitStage |
| components/settings/AgentsMdSection.jsx | works | worse | worse | autobot:browserClearData |
| components/settings/BugBotRelayCard.jsx | works | worse | worse | autobot:browserClearData |
| components/settings/ExecEnvCards.jsx | works | worse | worse | autobot:browserClearData |
| components/settings/ExtendedSettingsPanels.jsx | works | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData |
| components/settings/HealthResetPanel.jsx | works | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData |
| components/settings/PlanUsagePanel.jsx | works | worse | works | autobot:planUsage |
| components/settings/SettingsModalBody.jsx | worse | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData, autobot:voice, autobot:swoopdive, autobot:setSettings +31 |
| components/settings/SettingsSections.jsx | works | worse | worse | autobot:runtimes, autobot:runtimesCheck, autobot:runtimesUpdate, autobot:runtimesRollback, autobot:planUsage, autobot:browserClearData |
| components/settings/SettingsView.jsx | worse | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData, autobot:voice, autobot:swoopdive, autobot:setSettings +31 |
| components/settings/VoiceSection.jsx | worse | worse | worse | autobot:voice |
| components/settings/YourServerSection.jsx | works | worse | worse | autobot:browserClearData |
| App.jsx (has guest pages) | worse | worse | worse | autobot:setSettings, autobot:compact, autobot:run, autobot:testProvider, ide:readFile, autobot:openQuickEntry +1 |
| hooks/slashCommands.jsx | worse | worse | works | autobot:chatOnce, autobot:doctorRun, autobot:swoopdive |
| hooks/useAutobotEventStream.js | works | worse | works | autobot:doctorOnError, ide:readTree |
| hooks/usePerConvSessionState.js | worse | worse | works | autobot:setSettings |

## Browser abilities the window uses

| Ability | macOS | Windows | Linux | files | note |
|---|---|---|---|---|---|
| &lt;webview> guest pages | works | worse | worse | 5 | macOS: seen in the running app; elsewhere written, not yet seen |
| Paths of dropped files (webUtils.getPathForFile) | works | works | works | 1 |  |
| Drag and drop inside the window | works | works | works | 5 |  |
| Microphone (getUserMedia) | worse | worse | worse | 4 | written, not yet seen in the running app: the usage text and the answer of the shell are there |
| Audio worklet | works | works | works | 1 |  |
| Speech recognition of the browser | works | works | works | 1 | only a last resort; the app has its own |
| Speech output of the browser | works | works | works | 1 |  |
| Workers | works | works | works | 2 |  |
| Clipboard: read by script | works | works | works | 1 |  |
| Clipboard: write by script | works | works | works | 9 |  |
| Window dragging by CSS (-webkit-app-region) | works | works | works | 5 |  |
| Browser storage (localStorage) | works | works | works | 36 | what an Electron copy kept there comes along once (area `takeover`) |
| requestIdleCallback | worse | works | worse | 1 | written, not yet seen in the running app: the shell gives the page one |
| OffscreenCanvas | works | works | works | 1 |  |
| Notifications of the browser | works | works | works | 1 |  |
| Pop-up windows (window.open) | works | works | works | 6 |  |
| Right-click menu of the page | works | works | works | 4 |  |
| Scroll bars drawn by CSS (::-webkit-scrollbar) | works | works | works | 3 |  |
| Blurred backgrounds (backdrop-filter) | works | works | works | 9 |  |
| Custom elements zoom (CSS zoom) | works | works | works | 1 |  |

## Settings pages

General, Appearance, Notifications, Shortcuts, Models & Accounts, Orchestrator & Swarm, Images & Video APIs, Usage history, Memory & Notebooks, AGENTS.md, Capabilities & Tools, Skills & Plugins, MCP Connectors, Project & Budget, Worktrees, Environments, Import & Migrate, Git accounts, Browser Extension, Server & Pairing, Voice & Dictation, Reverse Engineering, Permissions & Privacy, Storage, Runtimes & Updates, About & License, Give Feedback
