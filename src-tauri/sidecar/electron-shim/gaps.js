'use strict';
// What of Electron the Rust version does not do the same way, and why. scripts/tauri/parity.js reads this and refuses a
// placeholder that is not listed here (--check, and test/tauri-parity.test.js), so a gap cannot hide in the stand-ins.
// state: 'works' (nothing is lost) | 'worse' | 'missing', for all systems or per system { darwin, win32, linux }.
const none = (note) => ({ state: 'works', note }); // a placeholder, but nothing is lost by it
const worse = (note, state = 'worse') => ({ state, note });
const missing = (note, state = 'missing') => ({ state, note });
const written = (note = '', state = 'worse') => worse(`written, not yet seen in the running app${note ? `: ${note}` : ''}`, state);
const guest = written();

const api = {
  'App.disableHardwareAcceleration': written('Windows: --disable-gpu for the app\'s pages and the browser pane', { win32: 'worse' }),
  'App.requestSingleInstanceLock': none('the shell refuses a second copy of this version; sidecar/alone.js keeps this version and an Electron version apart (Windows: written, not tried)'),
  'App.setAppUserModelId': written('', { win32: 'worse' }),
  'App.setAsDefaultProtocolClient': written(),
  'App.setLoginItemSettings': written('start at login'),
  'App.isHidden': written('', { darwin: 'worse' }),
  'App#child-process-gone': written('Windows tells of the drawing and helper processes; WebKit repairs its own by itself and says nothing', { win32: 'worse' }),
  'App#render-process-gone': written('all three systems', { win32: 'worse', darwin: 'worse', linux: 'worse' }),
  'BrowserWindow#query-session-end': written('', { win32: 'worse' }),
  'BrowserWindow#session-end': written('', { win32: 'worse' }),
  'BrowserWindow.getOpacity': written('', { darwin: 'worse', win32: 'worse', linux: 'worse' }),
  'BrowserWindow.setOpacity': written('', { darwin: 'worse', win32: 'worse', linux: 'worse' }),
  'BrowserWindow.getParentWindow': written(),
  'BrowserWindow.isContentProtected': written(),
  'BrowserWindow.setShape': { state: { win32: 'worse' }, note: 'SwoopDive, the hole in the window beneath: Windows written, not yet seen; macOS and Linux never ask for it (swoopdive-underneath.js)' },
  'BrowserWindow.setFullScreenable': written('', { darwin: 'worse' }),
  'BrowserWindow.setHiddenInMissionControl': written('', { darwin: 'worse' }),
  'BrowserWindow.setIcon': none('the program and its packages carry the same picture'),
  'BrowserWindow.setMenuBarVisibility': none('Windows and Linux: the shell gets no menu bar at all, and the app never showed it there; its shortcuts go through menu-keys.js'),
  'BrowserWindow.setTitleBarOverlay': written('the window\'s own strip with its buttons', { win32: 'worse' }),
  'Clipboard.read': none('swoopdive/src/own/hands.js reads the clipboard that it is given, not the one of Electron'),
  'CommandLine.appendSwitch': none('switches of Chromium; there is no Chromium'),
  'CommandLine.getSwitchValue': none('as above'), 'CommandLine.hasSwitch': none('as above'), 'CommandLine.removeSwitch': none('as above'),
  'ContentTracing.startRecording': none('only the developers\' speed probe uses it'), 'ContentTracing.stopRecording': none('as above'),
  'Debugger.attach': guest, 'Debugger.detach': guest, 'Debugger.isAttached': guest, 'Debugger.sendCommand': guest,
  'DesktopCapturer.getSources': written('the screens; macOS asks for the permission with it and makes the picture with its own tool, Windows and Linux in the shell (none on Wayland, where the desktop keeps it). Single windows are not in the list: computer.js takes those with the system\'s tools'),
  'Dock.bounce': written('', { darwin: 'worse' }),
  'Notification.isSupported': none('always yes, as on every system the app runs on'),
  'PowerMonitor.getSystemIdleTime': worse('always 0 ("in use")', { linux: 'worse' }),
  'Protocol.registerSchemesAsPrivileged': none('the shell serves the app\'s own schemes'),
  'SafeStorage.isEncryptionAvailable': worse('written for Windows (area `secrets`), not tried there: it opens the key of all saved secrets', { win32: 'worse' }),
  'SafeStorage.encryptString': written('with the key above', { win32: 'worse' }), 'SafeStorage.decryptString': written('with the key above', { win32: 'worse' }),
  'Session.clearCache': written(), 'Session.clearCodeCaches': none('the system\'s web view keeps them with the cache'), 'Session.clearStorageData': written(),
  'Session.closeAllConnections': none('Chromium\'s connections; requests go through Node'), 'Session.flushStorageData': none('the system WebView writes by itself, sometimes too late for a program that ends: what the page kept last goes along to the next start (leaving.js)'),
  'Session.getAllExtensions': none('nothing is loaded into the web view; the app shows an extension\'s pages itself'), 'Session.getExtension': none('as above'), 'Session.loadExtension': none('the app shows an extension\'s pages itself and runs its background script in a page nobody sees (scripts/tauri/extension-proof.js); chrome.extension.getBackgroundPage answers nothing'),
  'Session.setDevicePermissionHandler': none('it refuses USB, HID and serial devices; the web views have none to give'), 'Session.setPermissionCheckHandler': written('the shell keeps the same rule: only the app\'s own page; the browser pane asks its session'), 'Session.setPermissionRequestHandler': written('the shell keeps the same rule: only the app\'s own page; the browser pane asks its session'),
  'WebContents#before-input-event': written(),
  'WebContents#console-message': written(),
  'WebContents#context-menu': written(),
  'WebContents#did-fail-load': written(),
  'WebContents#input-event': written(),
  'WebContents#will-attach-webview': guest, 'WebContents#will-redirect': guest,
  'WebContents.canGoBack': guest, 'WebContents.canGoForward': guest, 'WebContents.goBack': guest, 'WebContents.goForward': guest, 'WebContents.hostWebContents': guest,
  'WebContents.capturePage': written(),
  'WebContents.printToPDF': written(),
  'WebContents.copyImageAt': written(), 'WebContents.downloadURL': written(),
  'WebContents.enableDeviceEmulation': guest, 'WebContents.disableDeviceEmulation': guest,
  'WebContents.setVisualZoomLevelLimits': none('a guard against pinching; the shell allows no pinching'),
  'WebContents.getType': guest,
  'WebRequest.onBeforeRequest': written(), 'WebRequest.onCompleted': written(), 'WebRequest.onErrorOccurred': written(),
};

const channels = {};

// Abilities of Chromium that the window's own code uses (the names are those of scripts/tauri/parity.js).
const window = {
  '<webview> guest pages': written(),
  'Speech recognition of the browser': none('only a last resort; the app has its own'),
  'EyeDropper': none('the app does not use it'),
  'requestIdleCallback': written('the shell gives the page one', { darwin: 'worse', linux: 'worse' }),
  'Browser storage (localStorage)': written('what an Electron copy kept there comes along once (area `takeover`); the last writes before an end are put back at the next start (leaving.js)'),
  'Printing (window.print)': none('the system\'s own dialog'),
  'Microphone (getUserMedia)': written('the usage text and the answer of the shell are there'),
};

// The features, each with the channels it stands on (its state is never better than theirs) and what else limits it.
const f = (name, ch, limit) => ({ name, channels: ch, ...(limit || {}) });
const features = [
  f('Chat with every AI (API keys, sign-ins, own servers, free router)', /^autobot:(run|chatOnce|cancel|pause|resume|provider|testProvider|probeProviders|ollama|freellm|autoRouter|primaryProvider|refreshModel)/),
  f('Command line agents (Claude Code, Codex, Gemini, Copilot, Kimi, Cursor, OpenCode …)', /^(oauth:|autobot:(cli|runtimes|runtimeResolve|prewarmCli|closeCliSession))/),
  f('Sub-agents, swarm, teammates', /^autobot:(swarm|steerAgent|busyNote|activeRuns|teammate|orch|duet|jumpPorts|specs)/),
  f('SwoopDive with its button, bar and pointer', /^autobot:(swoopdive|cu$|computerUse|openComputerPanel|desktopSkills|desktopRec)/, written()),
  f('Voice: typing, reading aloud, talking', /^autobot:voice/),
  f('Browser pane with the agent\'s own tools', /^autobot:browser/, written()),
  f('Live preview of the user\'s own app', /^ide:livePreview/, guest),
  f('Browser extension in the user\'s Chrome', /^autobot:extBridge/),
  f('VS Code extensions (views, icons, themes)', /^(ideext:|autobot:extension)/, written('their windows have their connection script')),
  f('Terminals', /^ide:(pty|terminal)/),
  f('Editor, files, search, language servers', /^ide:(?!pty|terminal|scm|git|dap|debug|notebook|livePreview)/),
  f('Debugger and notebooks', /^ide:(dap|debug|notebook)/),
  f('Git, pull requests, git accounts', /^(git:|pr:|gitacct:|ide:git|ide:scm)/),
  f('Worktrees', /^autobot:worktree/),
  f('SSH, remote computers, containers, virtual machines', /^autobot:(env|ssh|vm|devcontainer|wsl|remote)/),
  f('Cloud tasks and sync', /^(cloud:|settingsSync:)/),
  f('MCP servers and connectors', /^autobot:(mcp|gdrive|connector|expandMcp)/),
  f('Skills, plugins, agents, hooks', /^autobot:(.*Skill|.*Plugin|.*AgentDef|customTool|eventHook|.*CustomRule|.*OutputStyle)/),
  f('Memory, notebooks, documents, notepads', /^(notepads:|autobot:(.*Memory|curate|docs|deleteNotebook|.*Notebook|mention))/),
  f('Automations and schedules', /^autobot:.*Schedul/),
  f('Phone link', /^autobot:phone/),
  f('Linear, BugBot, Slack relays', /^(linear:|bugbot:)/),
  f('Pictures, films, documents, PDF', /^autobot:(media|printToPdf|artifact|slides|doc)/),
  f('Check of made pages by eye', /^autobot:verify/, written()),
  f('Chats kept on this computer (database, search, trash, archive)', /^autobot:(db|archive|session|askHistory)/),
  f('Usage, plans, storage page', /^autobot:(usage|plan|storage|allSessions)/),
  f('Licence and sign-in to Akron', /^autobot:(license|account|signIn|protected|lightSetup)/),
  f('Permission questions and safety rules', /^autobot:(.*[pP]ermission|answer|compliance|audit|projectTrust|security)/),
  f('Settings, backup, repair', /^autobot:(settings|doctor|getSettings|saveSettings|agentsMd)/),
  f('Keyboard shortcuts', /^keybindings:/, written('shortcuts watched by the back end while the page has the keys')),
  f('Quick Entry (shortcut from anywhere)', /^autobot:(openQuickEntry|quickSubmit)/),
  f('Several windows, split view', /^autobot:(open.*Window|openSplit|closeSplit)/),
  f('Clipboard with pictures', /^autobot:clipboard/, worse('pictures only on macOS', { win32: 'worse', linux: 'worse' })),
  f('Files dropped on the window', /^$/, worse('not tried; paths come from the shell and are matched by name')),
  f('Notifications, with a click that opens the chat', /^autobot:(notify|finishAlert)/, worse('shown, but a click does nothing')),
  f('Tray, menus, dock', /^autobot:brandStatus$/, worse('there; the menu of the dock icon and its bounce are missing', { darwin: 'worse' })),
  f('Links akron:// and helio://', /^$/, written()),
  f('Start at login, keep awake', /^autobot:keepAwakeFor/, written()),
  f('Updates of the app', /^autobot:.*[uU]pdate/, written('the updater takes the files of a release of the Rust version')),
  f('Languages of the window', /^autobot:.*(Locale|Lang)/),
  f('Right-click menus', /^$/, written()),
  f('Questions of a page wait for their answer', /^$/, written()),
  f('Unsaved work: asked before a window closes, reloads or the app quits', /^$/, written()),
  f('Every setting stays after a new start', /^$/, written()),
  f('Secrets of an Electron user are taken over', /^$/, worse('macOS: opened, tried with records of Electron 43; Windows: written, not tried', { win32: 'worse' })),
  f('Settings, chats and projects of an Electron user are taken over', /^$/, worse('written (same folder, the page\'s settings come along once), not yet seen in the running app')),
  f('Sign-ins of the browser pane are taken over', /^$/, written('tested with a made-up store of the old version')),
  f('Crash reports and stall watch', /^(perf:|autobot:(rendererError|debugLog))/, written()),
  f('Download and installation for this system', /^$/, written('the packages of all systems are built, installed and started on GitHub (rust-release.yml)')),
];

// An area that closes a gap says so in its own file (`parity` in ./areas/<area>.js), not here: null takes the entry away,
// anything else replaces it. Features go by their name.
for (const name of require('./areas')) {
  const p = require(`./areas/${name}`).parity || {};
  for (const [own, base] of [[p.api, api], [p.channels, channels], [p.window, window]]) for (const [k, v] of Object.entries(own || {})) base[k] = v || none('');
  for (const [k, v] of Object.entries(p.features || {})) {
    const i = features.findIndex((x) => x.name === k);
    if (i < 0) throw new Error(`no feature '${k}' in gaps.js (areas/${name}.js)`);
    features[i] = f(k, features[i].channels, v || {});
  }
}

module.exports = { api, channels, window, features };
