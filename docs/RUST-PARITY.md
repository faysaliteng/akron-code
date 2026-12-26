# Rust version: parity with the Electron version

Made by `node scripts/tauri/parity.js --write` from the code of version 1.8.71; do not edit by hand. The reasons come from `src-tauri/sidecar/electron-shim/gaps.js`.

"works" means: the code path is there and nothing it calls is a placeholder. What was really tried on a running app is in the column "tried" (from `docs/rust-parity-tried.json`). The Rust version replaces the old one when no line says "missing" or "worse" and every feature was tried on its system.

## Summary

|  | lines | macOS works / worse / missing | Windows | Linux |
|---|---|---|---|---|
| Features | 47 | 16 / 23 / 8 | 15 / 23 / 9 | 15 / 23 / 9 |
| Channels | 706 | 650 / 4 / 52 | 648 / 6 / 52 | 648 / 6 / 52 |
| Electron calls and events in use | 195 | 146 / 29 / 20 | 144 / 28 / 23 | 149 / 25 / 21 |
| Pages and views (files) | 188 | 125 / 58 / 5 | 124 / 59 / 5 | 124 / 59 / 5 |
| Browser abilities the window uses | 20 | 16 / 2 / 2 | 17 / 1 / 2 | 16 / 2 / 2 |

## Features

| Feature | macOS | Windows | Linux | tried (macOS / Windows / Linux) | what is left |
|---|---|---|---|---|---|
| Chat with every AI (API keys, sign-ins, own servers, free router) (48) | worse | worse | worse | - / - / - | 7 of 48 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Command line agents (Claude Code, Codex, Gemini, Copilot, Kimi, Cursor, OpenCode …) (19) | worse | worse | worse | - / - / - | 4 of 19 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Sub-agents, swarm, teammates (20) | worse | worse | worse | - / - / - | 1 of 20 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| SwoopDive with its button, bar and pointer (12) | worse | worse | worse | - / - / - | fading and the hole in the window beneath, idle time and permission answers are missing; 2 of 12 channels: WebContents#will-redirect, SystemPreferences.isTrustedAccessibilityClient, DesktopCapturer.getSources, SafeStorage.decryptString |
| Voice: typing, reading aloud, talking (3) | worse | worse | worse | - / - / - | 1 of 3 channels: App#render-process-gone |
| Browser pane with the agent's own tools (30) | missing | missing | missing | - / - / - | needs guest pages (browser pane); 4 of 30 channels: WebContents.capturePage, Session.clearStorageData, WebContents.goBack, WebContents.goForward |
| Live preview of the user's own app (1) | missing | missing | missing | - / - / - | needs guest pages (browser pane); 1 of 1 channels: WebContents.hostWebContents, Debugger.sendCommand, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler |
| Browser extension in the user's Chrome (4) | works | works | works | - / - / - |  |
| VS Code extensions (views, icons, themes) (10) | worse | worse | worse | - / - / - | their windows open without their connection script; 1 of 10 channels: WebContents#did-fail-load, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler, Session.setDevicePermissionHandler |
| Terminals (13) | worse | worse | worse | - / - / - | 2 of 13 channels: App#render-process-gone, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Editor, files, search, language servers (35) | worse | worse | worse | - / - / - | 9 of 35 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Debugger and notebooks (11) | works | works | works | - / - / - |  |
| Git, pull requests, git accounts (41) | worse | worse | worse | - / - / - | 9 of 41 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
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
| Settings, backup, repair (13) | worse | worse | worse | - / - / - | 4 of 13 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, SystemPreferences.getMediaAccessStatus |
| Keyboard shortcuts (3) | worse | worse | worse | - / - / - | shortcuts watched by the back end while the page has the keys |
| Quick Entry (shortcut from anywhere) (2) | worse | worse | worse | - / - / - | 1 of 2 channels: WebContents#will-redirect |
| Several windows, split view (5) | worse | worse | worse | - / - / - | 1 of 5 channels: WebContents#input-event, WebContents#before-input-event, WebContents#will-redirect |
| Clipboard with pictures (4) | works | worse | worse | - / - / - | pictures only on macOS |
| Files dropped on the window | worse | worse | worse | - / - / - | not tried; paths come from the shell and are matched by name |
| Notifications, with a click that opens the chat (3) | worse | worse | worse | - / - / - | shown, but a click does nothing |
| Tray, menus, dock (1) | worse | works | works | - / - / - | there; the menu of the dock icon and its bounce are missing |
| Links akron:// and helio:// | missing | missing | missing | - / - / - | not registered |
| Start at login, keep awake (1) | missing | missing | missing | - / - / - | start at login does nothing |
| Updates of the app (10) | missing | missing | missing | - / - / - | switched off: every release is an Electron app; 1 of 10 channels: SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| Languages of the window | works | works | works | - / - / - |  |
| Right-click menus | worse | worse | worse | - / - / - | the WebView's own |
| Secrets of an Electron user are taken over | missing | missing | missing | - / - / - | sealed keys cannot be opened |
| Settings, chats and projects of an Electron user are taken over | worse | worse | worse | - / - / - | the same folder is used; what the window kept in browser storage is lost |
| Sign-ins of the browser pane are taken over | missing | missing | missing | - / - / - | cookies lie in Chromium's file |
| Crash reports and stall watch (6) | worse | worse | worse | - / - / - | crashes and errors of the page are not seen |
| Download and installation for this system | worse | missing | missing | - / - / - | macOS: a test build; Windows and Linux were never built |
| Everything else (channels in none of the lines above) (190) | worse | worse | worse | - / - / - | 190 channels |

## Electron calls and events that do not yet work the same

| Call or #event | macOS | Windows | Linux | stand-in | used in | note |
|---|---|---|---|---|---|---|
| `App#child-process-gone` | worse | worse | worse | none | crash-report.js, gpu-safe.js | a crash of the WebView's helper processes is not seen |
| `App#render-process-gone` | worse | worse | worse | none | crash-report.js, ide/ipc.js, ipc/ipc-voice.js, renderer-recovery.js | a crash of the page is not seen and not repaired |
| `App.disableHardwareAcceleration` | works | worse | works | hollow | gpu-safe.js | the system WebView has its own drawing process; on Windows the switch for bad graphics drivers is not passed on yet |
| `App.isHidden` | worse | works | works | hollow | swoopdive-underneath.js | always "no" |
| `App.setAppUserModelId` | works | worse | works | hollow | main.js | toasts carry the id of the shell, not the app's own |
| `App.setAsDefaultProtocolClient` | missing | missing | missing | hollow | main.js | akron:// and helio:// are not registered |
| `App.setLoginItemSettings` | missing | missing | missing | hollow | app-system.js | start at login does nothing |
| `BrowserWindow#query-session-end` | works | missing | works | none | last-window-guard.js | shutdown is not announced |
| `BrowserWindow#session-end` | works | missing | works | none | last-window-guard.js, quit-guard.js | shutdown is not announced |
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
| `Dock.bounce` | worse | works | works | hollow | ipc/ipc-phone.js, notifications.js | ignored |
| `PowerMonitor.getSystemIdleTime` | worse | worse | worse | hollow | swoopdive-underneath.js | always 0: standby and "is the user away" cannot tell |
| `SafeStorage.decryptString` | missing | missing | missing | hollow | secretstore.js, swoopdive-host.js | as above |
| `SafeStorage.encryptString` | missing | missing | missing | hollow | secretstore.js, swoopdive-host.js | as above |
| `SafeStorage.isEncryptionAvailable` | missing | missing | missing | hollow | secretstore.js, swoopdive-host.js | secrets sealed by Electron cannot be opened: on Windows this is the key of all saved secrets |
| `Session.clearCodeCaches` | worse | worse | worse | none | storage-usage.js | nothing is cleared |
| `Session.clearStorageData` | worse | worse | worse | hollow | ipc/ipc-features-2.js, verify-ui.js | nothing is cleared |
| `Session.getAllExtensions` | worse | worse | worse | hollow | ipc/ipc-windows-extensions.js | no extensions in the browser pane |
| `Session.getExtension` | worse | worse | worse | hollow | extensionhost.js | as above |
| `Session.loadExtension` | missing | missing | missing | hollow | ipc/ipc-windows-extensions.js | Chrome extensions need Chromium |
| `Session.setDevicePermissionHandler` | missing | missing | missing | hollow | window-security.js | needs guest pages (browser pane) |
| `Session.setPermissionCheckHandler` | worse | worse | worse | hollow | ide/preview-net.js, main.js, window-security.js | the WebView's own rules apply, not the app's |
| `Session.setPermissionRequestHandler` | worse | worse | worse | hollow | ide/preview-net.js, main.js, window-security.js | as above |
| `SystemPreferences.getMediaAccessStatus` | worse | works | works | hollow | computeruse.js, ipc/ipc-self-heal.js | always "not decided" |
| `SystemPreferences.isTrustedAccessibilityClient` | worse | works | works | hollow | computer.js, computeruse.js, ipc/ipc-self-heal.js, ipc/ipc-swoopdive.js | always "no" |
| `WebContents#before-input-event` | worse | worse | worse | none | ipc/ipc-windows-extensions.js, main.js, swoopdive-underneath.js | shortcuts that the back end watches for in a window do nothing |
| `WebContents#console-message` | worse | worse | worse | none | main.js, verify-ui.js | errors of the page are not written down |
| `WebContents#context-menu` | worse | worse | worse | none | main.js | the WebView's own right-click menu, without spelling, "copy image" and the like |
| `WebContents#did-fail-load` | worse | worse | worse | none | browser.js, ipc/ipc-windows-extensions.js, verify-ui.js | a page that cannot be opened is not reported |
| `WebContents#input-event` | worse | worse | worse | none | ipc/ipc-windows-extensions.js | not reported |
| `WebContents#will-attach-webview` | missing | missing | missing | none | media-gen.js, window-security.js | needs guest pages (browser pane) |
| `WebContents#will-redirect` | missing | missing | missing | none | browser.js, extensionhost.js, main.js, media-gen.js +1 | needs guest pages (browser pane) |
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

All other channels of the 706 have their handler and reach no gap.

| Channel | macOS | Windows | Linux | through |
|---|---|---|---|---|
| `autobot:artifactPrint` | missing | missing | missing | WebContents.printToPDF |
| `autobot:browserCaptureElement` | missing | missing | missing | WebContents.capturePage |
| `autobot:browserClearData` | worse | worse | worse | Session.clearStorageData |
| `autobot:browserGoBack` | missing | missing | missing | WebContents.goBack |
| `autobot:browserGoForward` | missing | missing | missing | WebContents.goForward |
| `autobot:chatOnce` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:compact` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:doctorList` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, SystemPreferences.getMediaAccessStatus, SystemPreferences.isTrustedAccessibilityClient |
| `autobot:doctorOnError` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, SystemPreferences.getMediaAccessStatus, SystemPreferences.isTrustedAccessibilityClient |
| `autobot:doctorRun` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, SystemPreferences.getMediaAccessStatus, SystemPreferences.isTrustedAccessibilityClient |
| `autobot:doctorStatus` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, SystemPreferences.getMediaAccessStatus, SystemPreferences.isTrustedAccessibilityClient |
| `autobot:extensionOpen` | missing | missing | missing | WebContents#did-fail-load, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler, Session.setDevicePermissionHandler, Session.loadExtension, Session.getAllExtensions, WebContents#will-redirect |
| `autobot:gdriveConnect` | works | worse | worse | BrowserWindow.setMenuBarVisibility |
| `autobot:mediaKeysSave` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:mediaStudioCatalog` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:mediaStudioGenerate` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, WebContents#will-redirect, WebContents#will-attach-webview, WebContents.capturePage |
| `autobot:mediaVerifyModels` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:openAbout` | missing | missing | missing | BrowserWindow.setMenuBarVisibility, WebContents#will-redirect |
| `autobot:openArtifactWindow` | missing | missing | missing | WebContents#input-event, WebContents#before-input-event, WebContents#will-redirect |
| `autobot:openComputerPanel` | missing | missing | missing | WebContents#will-redirect |
| `autobot:openQuickEntry` | missing | missing | missing | WebContents#will-redirect |
| `autobot:planUsage` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:pluginAuthStart` | works | worse | worse | BrowserWindow.setMenuBarVisibility |
| `autobot:printToPdf` | missing | missing | missing | WebContents.printToPDF, WebContents#will-redirect |
| `autobot:run` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimes` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimesCheck` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimesRollback` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:runtimesUpdate` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:setSettings` | missing | missing | missing | BrowserWindow.setTitleBarOverlay, App.setLoginItemSettings |
| `autobot:slidesExportPptx` | missing | missing | missing | WebContents.printToPDF |
| `autobot:storage` | worse | worse | worse | Session.clearCodeCaches |
| `autobot:studioAction` | missing | missing | missing | WebContents#will-redirect, WebContents#will-attach-webview, WebContents.capturePage, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString, WebContents.printToPDF |
| `autobot:swarmControl` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:swoopdive` | missing | missing | missing | SystemPreferences.isTrustedAccessibilityClient, DesktopCapturer.getSources, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:testProvider` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `autobot:voice` | worse | worse | worse | App#render-process-gone |
| `ide:createEntry` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:deleteEntry` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:duplicateEntry` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitBranches` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitCheckout` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitCommit` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitDiscard` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitFileAtHead` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitStage` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitStagePatch` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitStatus` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:gitUnstage` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:livePreviewNetWatch` | missing | missing | missing | WebContents.hostWebContents, Debugger.sendCommand, Session.setPermissionRequestHandler, Session.setPermissionCheckHandler |
| `ide:ptyCreate` | missing | missing | missing | App#render-process-gone, SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:ptyRestore` | worse | worse | worse | App#render-process-gone |
| `ide:readFile` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:readTree` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:renameEntry` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:replace` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:search` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |
| `ide:writeFile` | missing | missing | missing | SafeStorage.decryptString, SafeStorage.isEncryptionAvailable, SafeStorage.encryptString |

## Pages and views that reach one of them

| File | macOS | Windows | Linux | channels |
|---|---|---|---|---|
| components/AboutSection.jsx | worse | worse | worse | autobot:openAbout |
| components/CodeReviewPane.jsx | worse | worse | worse | autobot:voice |
| components/MediaDocCard.jsx | worse | worse | worse | autobot:mediaStudioCatalog, autobot:studioAction |
| components/MediaStudioView.jsx | worse | worse | worse | autobot:mediaStudioCatalog, autobot:mediaVerifyModels, autobot:mediaStudioGenerate, autobot:studioAction |
| components/StatusBar.jsx | worse | worse | worse | autobot:planUsage, autobot:runtimes, autobot:runtimesUpdate |
| components/browser/BrowserPaneView.jsx (has guest pages) | missing | missing | missing | autobot:browserCaptureElement, autobot:browserClearData |
| components/chat/AgentTerminal.jsx | worse | worse | worse | autobot:runtimes, autobot:runtimesUpdate, ide:ptyCreate, ide:ptyRestore |
| components/chat/CacheTimerChip.jsx | worse | worse | worse | autobot:browserClearData |
| components/chat/ComputerBar.jsx | worse | worse | worse | autobot:swoopdive |
| components/chat/DocPreviewPane.jsx | worse | worse | worse | ide:readFile |
| components/chat/EnvExecRows.jsx | worse | worse | worse | autobot:browserClearData |
| components/chat/EnvPanelView.jsx | worse | worse | worse | autobot:voice, autobot:browserClearData, autobot:planUsage |
| components/chat/InputBarView.jsx | worse | worse | worse | ide:readFile, autobot:pluginAuthStart, autobot:browserClearData, autobot:voice, autobot:runtimes, autobot:runtimesCheck +30 |
| components/chat/IssuesPrCard.jsx | worse | worse | worse | autobot:voice, autobot:browserClearData |
| components/chat/LibraryViews.jsx | worse | worse | worse | autobot:pluginAuthStart, autobot:extensionOpen |
| components/chat/ModelPickerPopover.jsx | worse | worse | worse | autobot:setSettings |
| components/chat/PlanUsageCard.jsx | worse | worse | worse | autobot:planUsage |
| components/chat/PluginsMenu.jsx | worse | worse | worse | autobot:pluginAuthStart, autobot:browserClearData |
| components/chat/PrReviewList.jsx | worse | worse | worse | autobot:voice, autobot:browserClearData |
| components/chat/PromptSuggestions.jsx | worse | worse | worse | autobot:chatOnce |
| components/chat/ReadAloudButton.jsx | worse | worse | worse | autobot:voice |
| components/chat/SideChatPane.jsx | worse | worse | worse | autobot:chatOnce |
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
| ide/AgentChangesPanel.jsx | missing | missing | missing | ide:gitStage, ide:deleteEntry, ide:gitDiscard, ide:gitUnstage |
| ide/FileTree.jsx | worse | worse | worse | ide:createEntry, ide:renameEntry, ide:duplicateEntry, ide:deleteEntry |
| ide/GitPanel.jsx | worse | worse | worse | ide:gitBranches, ide:gitStage, ide:gitUnstage, ide:gitDiscard, ide:gitCommit, ide:gitCheckout |
| ide/IdeStatusBar.jsx | worse | worse | worse | ide:gitBranches, ide:gitCheckout |
| ide/IdeWorkbench.jsx | worse | worse | worse | ide:readTree, ide:gitStatus, ide:readFile, ide:gitFileAtHead, ide:writeFile, ide:gitDiscard +15 |
| ide/MonacoPane.jsx | worse | worse | worse | ide:gitStagePatch |
| ide/SearchPanel.jsx | missing | missing | missing | ide:search, ide:replace |
| ide/TerminalPanel.jsx | worse | worse | worse | ide:ptyCreate, ide:ptyRestore |
| ide/lazyViews.jsx | worse | worse | worse | ide:readTree, ide:gitStatus, ide:readFile, ide:gitFileAtHead, ide:writeFile, ide:gitDiscard +15 |
| ide/preview/LivePreviewPane.jsx (has guest pages) | missing | missing | missing | ide:readFile, ide:livePreviewNetWatch |
| ide/scm/MergeEditor.jsx | worse | worse | worse | ide:gitUnstage, ide:gitStage |
| ide/scm/ScmDiffView.jsx | worse | worse | worse | ide:gitUnstage, ide:gitStage |
| ide/scm/ScmEditorHost.jsx | worse | worse | worse | ide:gitUnstage, ide:gitStage |
| components/settings/AgentsMdSection.jsx | worse | worse | worse | autobot:browserClearData |
| components/settings/BugBotRelayCard.jsx | worse | worse | worse | autobot:browserClearData |
| components/settings/ExecEnvCards.jsx | worse | worse | worse | autobot:browserClearData |
| components/settings/ExtendedSettingsPanels.jsx | worse | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData |
| components/settings/HealthResetPanel.jsx | worse | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData |
| components/settings/PlanUsagePanel.jsx | worse | worse | worse | autobot:planUsage |
| components/settings/SettingsModalBody.jsx | worse | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData, autobot:voice, autobot:swoopdive, autobot:setSettings +33 |
| components/settings/SettingsSections.jsx | worse | worse | worse | autobot:runtimes, autobot:runtimesCheck, autobot:runtimesUpdate, autobot:runtimesRollback, autobot:planUsage, autobot:browserClearData |
| components/settings/SettingsView.jsx | worse | worse | worse | autobot:mediaKeysSave, autobot:planUsage, autobot:browserClearData, autobot:voice, autobot:swoopdive, autobot:setSettings +33 |
| components/settings/StorageSection.jsx | worse | worse | worse | autobot:storage |
| components/settings/VoiceSection.jsx | worse | worse | worse | autobot:voice |
| components/settings/YourServerSection.jsx | worse | worse | worse | autobot:browserClearData |
| App.jsx (has guest pages) | missing | missing | missing | autobot:setSettings, autobot:compact, autobot:run, autobot:testProvider, ide:readFile, autobot:openQuickEntry +1 |
| hooks/slashCommands.jsx | worse | worse | worse | autobot:chatOnce, autobot:doctorRun, autobot:swoopdive |
| hooks/useAutobotEventStream.js | worse | worse | worse | autobot:doctorOnError, ide:readTree |
| hooks/usePerConvSessionState.js | worse | worse | worse | autobot:setSettings |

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
| Browser storage (localStorage) | missing | missing | missing | 36 | works, but what an Electron copy kept there is not taken over |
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
