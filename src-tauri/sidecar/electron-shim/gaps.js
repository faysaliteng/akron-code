'use strict';
// What of Electron the Rust version does not do the same way, and why. scripts/tauri/parity.js reads this and refuses a
// placeholder that is not listed here (--check, and test/tauri-parity.test.js), so a gap cannot hide in the stand-ins.
// state: 'works' (nothing is lost) | 'worse' | 'missing', for all systems or per system { darwin, win32, linux }.
const none = (note) => ({ state: 'works', note }); // a placeholder, but nothing is lost by it
const worse = (note, state = 'worse') => ({ state, note });
const missing = (note, state = 'missing') => ({ state, note });
const guest = missing('needs guest pages (browser pane)');

const api = {
  'App.disableHardwareAcceleration': { state: { win32: 'worse' }, note: 'the system WebView has its own drawing process; on Windows the switch for bad graphics drivers is not passed on yet' },
  'App.requestSingleInstanceLock': none('the shell refuses a second copy of this version; sidecar/alone.js keeps this version and an Electron version apart (Windows: written, not tried)'),
  'App.setAppUserModelId': worse('toasts carry the id of the shell, not the app\'s own', { win32: 'worse' }),
  'App.setAsDefaultProtocolClient': missing('akron:// and helio:// are not registered'),
  'App.setLoginItemSettings': missing('start at login does nothing'),
  'App.isHidden': worse('always "no"', { darwin: 'worse' }),
  'App#child-process-gone': worse('a crash of the WebView\'s helper processes is not seen'),
  'App#render-process-gone': worse('a crash of the page is not seen and not repaired', { win32: 'worse', linux: 'worse' }),
  'BrowserWindow#query-session-end': missing('shutdown is not announced', { win32: 'missing' }),
  'BrowserWindow#session-end': missing('shutdown is not announced', { win32: 'missing' }),
  'BrowserWindow.getOpacity': worse('always 1'),
  'BrowserWindow.setOpacity': missing('SwoopDive: the window beneath does not fade'),
  'BrowserWindow.getParentWindow': worse('always none: child windows count as windows of their own'),
  'BrowserWindow.isContentProtected': worse('not answered'),
  'BrowserWindow.setShape': missing('SwoopDive: the hole in the window beneath', { win32: 'missing', linux: 'missing' }),
  'BrowserWindow.setFullScreenable': worse('ignored', { darwin: 'worse' }),
  'BrowserWindow.setHiddenInMissionControl': worse('ignored', { darwin: 'worse' }),
  'BrowserWindow.setIcon': worse('the icon of the program is shown', { linux: 'worse', win32: 'worse' }),
  'BrowserWindow.setMenuBarVisibility': worse('ignored', { win32: 'worse', linux: 'worse' }),
  'BrowserWindow.setTitleBarOverlay': worse('Windows shows its own title bar above the app\'s', { win32: 'worse' }),
  'CommandLine.appendSwitch': none('switches of Chromium; there is no Chromium'),
  'CommandLine.getSwitchValue': none('as above'), 'CommandLine.hasSwitch': none('as above'), 'CommandLine.removeSwitch': none('as above'),
  'ContentTracing.startRecording': none('only the developers\' speed probe uses it'), 'ContentTracing.stopRecording': none('as above'),
  'Debugger.attach': guest, 'Debugger.detach': guest, 'Debugger.isAttached': guest, 'Debugger.sendCommand': guest,
  'DesktopCapturer.getSources': worse('no picture through the app itself; the system\'s own tool is used instead'),
  'Dock.bounce': worse('ignored', { darwin: 'worse' }),
  'Notification.isSupported': none('always yes, as on every system the app runs on'),
  'PowerMonitor.getSystemIdleTime': worse('always 0 ("in use")', { linux: 'worse' }),
  'Protocol.registerSchemesAsPrivileged': none('the shell serves the app\'s own schemes'),
  'SafeStorage.isEncryptionAvailable': worse('written for Windows (area `secrets`), not tried there: it opens the key of all saved secrets', { win32: 'worse' }),
  'SafeStorage.encryptString': worse('as above', { win32: 'worse' }), 'SafeStorage.decryptString': worse('as above', { win32: 'worse' }),
  'Session.clearCache': worse('nothing is cleared'), 'Session.clearCodeCaches': worse('nothing is cleared'), 'Session.clearStorageData': worse('nothing is cleared'),
  'Session.closeAllConnections': none('Chromium\'s connections; requests go through Node'), 'Session.flushStorageData': none('the system WebView writes by itself'),
  'Session.getAllExtensions': worse('no extensions in the browser pane'), 'Session.getExtension': worse('as above'), 'Session.loadExtension': missing('Chrome extensions need Chromium'),
  'Session.setDevicePermissionHandler': guest, 'Session.setPermissionCheckHandler': worse('the WebView\'s own rules apply, not the app\'s'), 'Session.setPermissionRequestHandler': worse('as above'),
  'WebContents#before-input-event': worse('shortcuts that the back end watches for in a window do nothing'),
  'WebContents#console-message': worse('errors of the page are not written down'),
  'WebContents#context-menu': worse('the WebView\'s own right-click menu, without spelling, "copy image" and the like'),
  'WebContents#did-fail-load': worse('a page that cannot be opened is not reported'),
  'WebContents#input-event': worse('not reported'),
  'WebContents#will-attach-webview': guest, 'WebContents#will-redirect': guest,
  'WebContents.canGoBack': guest, 'WebContents.canGoForward': guest, 'WebContents.goBack': guest, 'WebContents.goForward': guest, 'WebContents.hostWebContents': guest,
  'WebContents.capturePage': missing('no picture of a page: no check of a made page by eye, no artifact picture'),
  'WebContents.printToPDF': missing('no PDF from a page'),
  'WebContents.copyImageAt': worse('missing in the right-click menu'), 'WebContents.downloadURL': worse('missing in the right-click menu'),
  'WebContents.enableDeviceEmulation': guest, 'WebContents.disableDeviceEmulation': guest,
  'WebContents.setVisualZoomLevelLimits': none('a guard against pinching; the shell allows no pinching'),
  'WebContents.getType': guest,
  'WebRequest.onBeforeRequest': worse('the check of a made page cannot count its requests'), 'WebRequest.onCompleted': worse('as above'), 'WebRequest.onErrorOccurred': worse('as above'),
};

const channels = {};

// Abilities of Chromium that the window's own code uses (the names are those of scripts/tauri/parity.js).
const window = {
  '<webview> guest pages': missing('browser pane and live preview show a message instead'),
  'Speech recognition of the browser': none('only a last resort; the app has its own'),
  'EyeDropper': worse('the system WebView has none', { darwin: 'worse', linux: 'worse' }),
  'requestIdleCallback': worse('not in WebKit; the code goes on without it', { darwin: 'worse', linux: 'worse' }),
  'Browser storage (localStorage)': none('what an Electron copy kept there comes along once (area `takeover`)'),
  'Printing (window.print)': none('the system\'s own dialog'),
  'Microphone (getUserMedia)': worse('not tried; needs the usage text in the bundle and the permission answer'),
};

// The features, each with the channels it stands on (its state is never better than theirs) and what else limits it.
const f = (name, ch, limit) => ({ name, channels: ch, ...(limit || {}) });
const features = [
  f('Chat with every AI (API keys, sign-ins, own servers, free router)', /^autobot:(run|chatOnce|cancel|pause|resume|provider|testProvider|probeProviders|ollama|freellm|autoRouter|primaryProvider|refreshModel)/),
  f('Command line agents (Claude Code, Codex, Gemini, Copilot, Kimi, Cursor, OpenCode …)', /^(oauth:|autobot:(cli|runtimes|runtimeResolve|prewarmCli|closeCliSession))/),
  f('Sub-agents, swarm, teammates', /^autobot:(swarm|steerAgent|busyNote|activeRuns|teammate|orch|duet|jumpPorts|specs)/),
  f('SwoopDive with its button, bar and pointer', /^autobot:(swoopdive|cu$|computerUse|openComputerPanel|desktopSkills|desktopRec)/, worse('fading and the hole in the window beneath, idle time and permission answers are missing')),
  f('Voice: typing, reading aloud, talking', /^autobot:voice/),
  f('Browser pane with the agent\'s own tools', /^autobot:browser/, guest),
  f('Live preview of the user\'s own app', /^ide:livePreview/, guest),
  f('Browser extension in the user\'s Chrome', /^autobot:extBridge/),
  f('VS Code extensions (views, icons, themes)', /^(ideext:|autobot:extension)/, worse('their windows open without their connection script')),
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
  f('Check of made pages by eye', /^autobot:verify/, missing('no picture of a page')),
  f('Chats kept on this computer (database, search, trash, archive)', /^autobot:(db|archive|session|askHistory)/),
  f('Usage, plans, storage page', /^autobot:(usage|plan|storage|allSessions)/),
  f('Licence and sign-in to Akron', /^autobot:(license|account|signIn|protected|lightSetup)/),
  f('Permission questions and safety rules', /^autobot:(.*[pP]ermission|answer|compliance|audit|projectTrust|security)/),
  f('Settings, backup, repair', /^autobot:(settings|doctor|getSettings|saveSettings|agentsMd)/),
  f('Keyboard shortcuts', /^keybindings:/, worse('shortcuts watched by the back end while the page has the keys')),
  f('Quick Entry (shortcut from anywhere)', /^autobot:(openQuickEntry|quickSubmit)/),
  f('Several windows, split view', /^autobot:(open.*Window|openSplit|closeSplit)/),
  f('Clipboard with pictures', /^autobot:clipboard/, worse('pictures only on macOS', { win32: 'worse', linux: 'worse' })),
  f('Files dropped on the window', /^$/, worse('not tried; paths come from the shell and are matched by name')),
  f('Notifications, with a click that opens the chat', /^autobot:(notify|finishAlert)/, worse('shown, but a click does nothing')),
  f('Tray, menus, dock', /^autobot:brandStatus$/, worse('there; the menu of the dock icon and its bounce are missing', { darwin: 'worse' })),
  f('Links akron:// and helio://', /^$/, missing('not registered')),
  f('Start at login, keep awake', /^autobot:keepAwakeFor/, missing('start at login does nothing')),
  f('Updates of the app', /^autobot:.*[uU]pdate/, missing('switched off: every release is an Electron app')),
  f('Languages of the window', /^autobot:.*(Locale|Lang)/),
  f('Right-click menus', /^$/, worse('the WebView\'s own')),
  f('Secrets of an Electron user are taken over', /^$/, worse('macOS: opened, tried with records of Electron 43; Windows: written, not tried', { win32: 'worse' })),
  f('Settings, chats and projects of an Electron user are taken over', /^$/, worse('written (same folder, the page\'s settings come along once), not yet seen in the running app')),
  f('Sign-ins of the browser pane are taken over', /^$/, missing('cookies lie in Chromium\'s file')),
  f('Crash reports and stall watch', /^(perf:|autobot:(rendererError|debugLog))/, worse('crashes and errors of the page are not seen')),
  f('Download and installation for this system', /^$/, { state: { darwin: 'worse', win32: 'missing', linux: 'missing' }, note: 'macOS: a test build; Windows and Linux were never built' }),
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
