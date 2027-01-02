'use strict';
/**
 * SwoopDive IPC: Akron's own computer-use agent, behind the `swoopdive` feature flag
 * (features.json, on by default; idle until a key for the live model is saved); macOS and Windows,
 * Linux without the screen stream. SwoopDive has one mode: the screen streamed as pictures
 * to a realtime model (OpenAI Realtime by default, Gemini Live by setting), its commands run as they
 * arrive with real clicks and keystrokes. Without a realtime key a run says it needs a live-video model.
 * The helper starts with Akron when the flag is on and stays resident; it exits with the app.
 *
 * The chat agent starts it with its own tool (swoopdive-tool.js, `mcp__computer__swoopdive`).
 *
 * Channel `autobot:swoopdive`, ops:
 *   status                       flag, platform, helper, engine, loop, voice, journal path, live backend
 *   see / act / journal          the panel's overlay primitives (a view with element ids; one action on an id)
 *   run { task, app, mode }      the live loop (swoopdive/src/live-loop.js); events `{type:'swoopdive',…}`
 *   stop / resume                user control; Esc and the HUD Stop pill stop a run too
 *   grants { action }            list | grant { app, tier, remember } | revoke { app } | clearSession
 *   voice { action }             ptt-on { accelerator } | ptt-off | listening { on } | speak { text }
 *   audit { limit }              SwoopDive's entries in the hash-chained audit ledger
 *   steer { text }               what the user says while a run is live (voice or the steer box): stop / hold / note
 *   interrupt { why }            barge-in: pause before the next action (the renderer's voice detector calls it)
 *   live                         which realtime backend is available, and whether one is streaming
 *   warm { app }                 pre-warm while the user types: the helper, the first view and the live session (no picture sent)
 *   audio { pcm16 }              microphone audio for a live run
 *   run also takes { mode: drive|background, speed, speak: bool }
 *
 * Consent stays what Computer Use already asks: every look needs the *access* grant and every
 * action the *full control* grant (bridge-approval.ensureComputerGrant: `computer_swoopdive_run` /
 * `computer_swoopdive_act` are full-control tools), then SwoopDive adds a per-app grant card and the safety
 * gate's approval card (ipc-confirm). Registered from ipc/ipc-desktop-skills.js (no change to electron/main.js).
 *
 * Round 21: every op checks its sender (the app's own top-level page only); a grant is only ever made
 * through the native card and is audited; `act` goes through the gate, the per-app grant and the ledger
 * like a run's actions do; `see` / `act` wait while a run is live (they would replace the view its ids
 * resolve against); `stop` works with the flag off, and switching the flag off stops a run and the
 * push-to-talk key. The ledger write is fail-closed: an action whose entry cannot be written does not run.
 */
const swoopdive = require('../../swoopdive');
const { createVoice } = require('../../swoopdive/src/voice');
const { createBadge, createSign } = require('../../swoopdive/src/badge');
const { NAMES: SPEEDS, normalizeSpeed } = require('../../swoopdive/src/speed');
const host = require('../swoopdive-host');
const { createUnderneath } = require('../swoopdive-underneath');
const { gate } = swoopdive;

// Where a native layer exists: macOS (AX), Windows (UIA) and Linux (AT-SPI), swoopdive/src/native.js.
const SUPPORTED_PLATFORMS = new Set(swoopdive.SUPPORTED_PLATFORMS);
const { liveKeysFromSettings } = host;

/** A test's old-shape live stub (`available() → { any }`, `open()`) as a realtime factory. */
function adaptLive(dep) {
  if (!dep) return null;
  if (typeof dep.available === 'function' && typeof dep.open === 'function') {
    return { backend: dep.backend || '', available: () => { const a = dep.available(); return typeof a === 'object' && a ? !!a.any : !!a; }, open: (o) => dep.open(o) };
  }
  return null;
}

/** Akron's own window (the small one while SwoopDive works, always on top), as the card's parent: a box without one can open behind the app being driven. */
function cardWindow() {
  try {
    const wins = require('electron').BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.isVisible() && w.isFocusable() && !w.getParentWindow());
    const w = wins.find((x) => x.isAlwaysOnTop()) || wins[0];
    return w ? { sender: w.webContents } : null;
  } catch (_) { return null; }
}

function register({ ipcMain, electron = null, computer, computeruse, pendingComputerUseRef, broadcast, store, createNative, journalDir, grantsFile, platform = process.platform,
  hud = null, confirm = null, audit = null, listAudit = null, model = null, openApp = undefined, speaker = null,
  monitor: monitorDep = undefined, watcher: watcherDep = undefined, web: webDep = undefined, judge: judgeDep = undefined, live: liveDep = undefined, helperDir = '', warmOnStart = undefined, createStepAgent = null, execFile = null, badge: badgeDep = undefined } = {}) {
  const keysHeld = () => { try { const rt = realtime(); return (rt && rt.has) || {}; } catch (_) { return {}; } };
  const send = (evt) => { try { broadcast && broadcast(evt && evt.kind === 'ended' && evt.type === 'swoopdive' ? host.withKeyHint(evt, keysHeld()) : evt); } catch (_) {} };
  // One switch in Settings; whoever had turned the older Computer Use off keeps it off.
  const flagOn = () => { try { const f = store.getFeatures(); return !!f.deepdive && f.computerUse !== false; } catch (_) { return false; } };
  const autoApprove = () => { try { return !!store.getFeatures().autoApproveAgentTools; } catch (_) { return false; } };
  const settings = () => { try { return (store && typeof store.getSettings === 'function' && store.getSettings()) || {}; } catch (_) { return {}; } };
  // What the computer itself asks (a permission, its password): SwoopDive answers there, unless the user has taken that back in the settings.
  const answersSystem = () => settings().deepdiveSystemQuestions !== false;
  // The journal rests under the data folder, its lines encrypted with the OS keychain where Electron offers it, expiring after 7 days.
  const journal = swoopdive.createJournal({ ...(journalDir ? { dir: journalDir } : {}), cipher: journalDir ? null : host.journalCipher() });
  const grants = swoopdive.createGrants(grantsFile ? { file: grantsFile } : {});
  const theHud = hud || (() => { try { return require('../computer-hud'); } catch (_) { return null; } })();
  // The signal closes the card when the run stops (a late answer from a stopped run is ignored by the loop).
  const theConfirm = confirm || (async ({ lines, signal }) => { try { return await require('../ipc-confirm').confirm(cardWindow(), { kind: 'swoopdive', lines, signal: signal || null }); } catch (_) { return false; } });
  // Throws when the ledger cannot be written: the loop then refuses the action (fail closed).
  const theAudit = audit || ((event) => require('../audit-ledger').appendAuditEntry(event));
  const auditSoft = (event) => { try { theAudit(event); } catch (_) {} };
  const trustedSender = (e) => { try { const ws = require('../window-security'); return ws.isTrustedRendererEvent(e) && ws.isAllowedIpcSender(e); } catch (_) { return false; } };
  const theListAudit = listAudit || ((limit) => { try { return require('../audit-ledger').listAuditEntries({ limit }); } catch (_) { return []; } });
  const voice = createVoice({ globalShortcut: electron && electron.globalShortcut ? electron.globalShortcut : null, broadcast: send, speaker });

  let agent = null;    // the package's agent (swoopdive/index.js createAgent), built on first use
  let native = null;
  let dd = null;       // its perception engine (also used by `see` / `act` before a run)
  let speakReplies = false;
  // The realtime session factory: a test's stub, else a Gemini / OpenAI key from the saved providers or the Keychain, read per run.
  const realtime = liveDep !== undefined ? () => adaptLive(liveDep) : () => { try { return host.realtimeFor({ settings: settings() }); } catch (_) { return null; } };
  const liveInfo = () => { const rt = realtime(); let any = false; try { any = !!(rt && rt.available()); } catch (_) {} return { any, has: (rt && rt.has) || {}, backend: any ? rt.backend || '' : '', model: any ? rt.model || '' : '', streaming: !!(agent && agent.status().live), warm: !!(agent && agent.status().warmSession), hint: any ? '' : host.NO_LIVE_HINT }; };

  /** Switched on, on a platform with a helper, with a key for the live model: else nothing starts and no chat is offered the tool. */
  const canRun = () => flagOn() && SUPPORTED_PLATFORMS.has(platform) && !!liveInfo().any;

  function theNative() {
    if (native) return native;
    const n = typeof createNative === 'function' ? createNative() : swoopdive.createNativeFor({ platform, helperDir, leaveAsks: () => !answersSystem() });
    // Escape is also the user's stop key while SwoopDive works. An Escape that SwoopDive presses itself has to reach the
    // app and must not stop the run, so that shortcut is set aside for the moment of the press.
    const own = {};
    if (n && typeof n.key === 'function' && theHud && typeof theHud.withSuspendedShortcut === 'function') own.key = (a) => (/(^|\+)(escape|esc)$/i.test(String((a && a.combo) || '')) ? theHud.withSuspendedShortcut(() => n.key(a)) : n.key(a));
    // What it looks at, clicks, drags or scrolls may lie under a window of Akron's: that one makes way for just as long.
    for (const k of ['hit', 'clickAt', 'drag', 'scroll', 'move']) if (n && typeof n[k] === 'function') own[k] = (a, ...more) => underneath.through(k, a, () => n[k](a, ...more));
    native = n && Object.keys(own).length ? Object.assign(Object.create(n), own) : n;
    return native;
  }
  // Warm start: with the flag on, the helper is up as soon as Akron is (a ping spawns it); it stays resident and exits
  // with the app (its stdin closes). Nothing is captured and nothing leaves the machine until a run starts.
  let helperWarmedAt = 0;
  function warmHelper(wanted = false) {
    if (!(wanted || canRun()) || Date.now() - helperWarmedAt < 30000) return;
    helperWarmedAt = Date.now();
    try { const n = theNative(); if (n && typeof n.ping === 'function') Promise.resolve(n.ping()).catch(() => {}); } catch (_) {}
  }
  if (warmOnStart !== false) { const t = setTimeout(warmHelper, 1500); if (t.unref) t.unref(); }
  /** Perception before a run (`see` / `act`): the agent's engine when it exists, else a bare one on the same journal. */
  function engine() {
    if (agent) return agent.engine;
    if (dd) return dd;
    dd = swoopdive.createSwoopDive({ native: theNative(), journal });
    return dd;
  }
  function theOpenApp() {
    if (openApp === null) return null;
    // The engine's own way: on Windows the helper looks the name up in the Start menu, on a Mac the app opens behind the person's window.
    const inner = typeof openApp === 'function' ? openApp : swoopdive.defaultOpenApp(platform, theNative());
    if (!inner) return null;
    // Only an app name or bundle id ever reaches /usr/bin/open (never a path, file URL or scheme).
    return async (name) => {
      if (!gate.isSafeAppTarget(name)) throw Object.assign(new Error('SwoopDive opens apps by name only.'), { code: 'bad_target' });
      if (typeof openApp !== 'function' && process.env.NODE_TEST_CONTEXT && process.env.AKRON_TEST_REAL_INPUT !== '1') throw new Error('Real apps are not opened under tests.');
      return inner(String(name).trim());
    };
  }
  /** The model layer: an injected one (tests), else Akron's provider adapter, with a saved fast model as the fast tier. */
  let fastProviderPromise = null;
  function theModel() {
    if (model) return model;
    const main = host.createAkronProvider();
    // The fast tier is resolved once, lazily (the saved fast model can change between runs).
    let fast = null;
    const fastProxy = {
      get isReady() { return () => !!fast && (typeof fast.isReady !== 'function' || fast.isReady()); },
      complete: (o) => (fast ? fast.complete(o) : Promise.reject(Object.assign(new Error('no fast model'), { code: 'no_fast' }))),
      decide: undefined,
      warm: () => (fast && typeof fast.warm === 'function' ? fast.warm() : Promise.resolve(null)),
    };
    fastProviderPromise = host.fastProviderFor({ settings: settings(), mainProvider: main }).then((f) => { fast = f; if (f && typeof f.decide === 'function') fastProxy.decide = (q) => f.decide(q); return f; }).catch(() => null);
    return swoopdive.createModel({ provider: main, fastProvider: fastProxy });
  }
  // What the person sees while either agent works: the sign, the pointer, and a Stop that reaches both.
  // On macOS and Windows that is SwoopDive's own sign ("SwoopDive is using this Mac") and its wave pointer, as in the
  // SwoopDive package; Linux has no such helper and keeps Akron's overlay.
  const ownSign = platform !== 'linux';
  const theBadge = badgeDep !== undefined ? badgeDep : ownSign ? createBadge({ platform, binPath: platform === 'darwin' ? require('../../swoopdive/src/helper-client').locateHelper({ helperDir }) : null }) : null;
  const sign = theBadge ? createSign(theBadge, send) : { hud: null, emit: send };
  const hudHooks = {
    ...(sign.hud || {}),
    label: (t) => { if (sign.hud) sign.hud.label(String(t || '')); if (theHud && theHud.showAction) theHud.showAction({ label: String(t || 'SwoopDive').slice(0, 60) }).catch(() => {}); },
    marks: (m, hit) => { if (theHud && theHud.showMarks) theHud.showMarks({ marks: m, hitId: hit }).catch(() => {}); },
    cursor: ({ x: px, y: py, label, ripple, ms }) => { if (sign.hud) sign.hud.cursor({ x: px, y: py, label, ripple, ms }); const { x, y } = overlayPoint(px, py); if (theHud && theHud.showAction) theHud.showAction({ x, y, label: String(label || 'SwoopDive').slice(0, 60), ripple: !!ripple }).catch(() => {}); },
    guide: (g) => { if (theHud && theHud.showGuide) theHud.showGuide(g || {}).catch(() => {}); },
    makeWay: (points) => underneath.makeWay(points),
    clear: () => { if (sign.hud) sign.hud.clear(); if (theHud && theHud.clearMarks) theHud.clearMarks(); if (theHud && theHud.clearGuide) theHud.clearGuide(); },
  };
  if (theHud && typeof theHud.onStop === 'function') theHud.onStop(() => { if (starting) starting.why = 'hud'; try { if (agent) agent.stop('hud'); } catch (_) {} stopSteps('hud'); });
  // Akron's windows stay where they are, and SwoopDive sees and works underneath them (swoopdive-underneath.js).
  const underneath = createUnderneath({ platform, electron, rest: (on) => resting(on, 'you are writing'), paused: () => abilities.resting() });
  // The name and number the system knows Akron's windows by: they are left out of the picture, and never worked in. In the Rust version another program than this one has them.
  const shellProcess = () => (electron && electron.app && electron.app.shellProcess) || {};
  const ownBundle = () => shellProcess().bundle || (electron && electron.app && electron.app.isPackaged === false ? 'com.github.Electron' : 'com.akronbot.app');
  const ownPid = () => shellProcess().pid || process.pid;
  /** The window makes itself narrow while it is still the one in front; then the app underneath has the front again. */
  async function goUnder() { try { if (ownSign && theHud && typeof theHud.showAction === 'function') await Promise.race([theHud.showAction({ label: 'SwoopDive' }), new Promise((r) => setTimeout(r, 1000))]); } catch (_) {} await underneath.begin(); }
  const givesWay = () => true; // whoever clicks, types or scrolls has the computer; it goes on by itself the moment they let go
  function getAgent() {
    if (agent) return agent;
    const eng = engine();
    const nat = theNative();
    agent = swoopdive.createAgent({
      platform, native: nat, engine: eng, model: theModel(), journal, grants, enabled: flagOn, systemQuestions: answersSystem, givesWay,
      monitor: monitorDep !== undefined ? monitorDep : (nat && nat.monitorBin ? swoopdive.createMonitor({ binPath: nat.monitorBin(), ...(nat.monitorSpawn ? { spawnFn: nat.monitorSpawn } : {}) }) : null),
      watcher: watcherDep, judge: judgeDep, realtime,
      web: webDep !== undefined ? webDep : swoopdive.createWebSurface({ browser: (() => { try { return require('../browser'); } catch (_) { return null; } })() }),
      openApp: theOpenApp(), excludeBundle: ownBundle(), ownPid: ownPid(), ownName: 'Akron',
      speak: (t) => { if (speakReplies) voice.speak(t).catch(() => {}); },
      confirm: (o) => theConfirm({ ...o, title: 'SwoopDive asks' }),
      requestGrant: ({ app, tier, signal }) => theConfirm({ title: 'SwoopDive', signal, lines: grantLines(app, tier) }),
      hud: hudHooks,
      handoverMs: 180000, // a password, a code, "I'm not a robot": the person does it, then the run goes on by itself
      audit: theAudit, emit: (e) => { minded(e); sign.emit(e); }, mail: theMail(),
      asksFirst: abilities.asksFirst, saidBefore: abilities.saidBefore, saidNow: abilities.saidNow, unsent: abilities.unsent,
    });
    return agent;
  }
  /** Windows: the helper counts real pixels, the overlay window counts scaled ones. */
  function overlayPoint(x, y) {
    if (platform === 'win32' && Number.isFinite(x) && Number.isFinite(y)) { try { return require('electron').screen.screenToDipPoint({ x: Math.round(x), y: Math.round(y) }); } catch (_) {} }
    return { x, y };
  }
  const loopStatus = () => (agent ? agent.status() : { running: false });
  function grantLines(app, tier, remember = false) {
    const name = (app && (app.name || app.bundleId)) || (typeof app === 'string' ? app : '') || 'this app';
    return [`Let SwoopDive work in ${name}?`, `It will click and type in that app only (${tier === 'full' ? 'full control' : 'read only'}), with the pointer left to you in background mode.`, remember ? 'This grant is remembered on this computer until you revoke it.' : 'This grant lasts for this session.'];
  }
  const appName = (a) => String(typeof a === 'string' ? a : (a && (a.name || a.bundleId)) || '').slice(0, 120);
  /** Flag off: nothing may keep running in the background, and the push-to-talk key is let go. */
  function windDown(reason) {
    let stopped = false; if (starting) { starting.why = reason || 'user'; stopped = true; }
    try { if (agent && agent.status().running) stopped = agent.stop(reason); } catch (_) {}
    if (stepping) { stopSteps(reason); stopped = true; }
    try { require('../swoopdive-drive').close(); } catch (_) {}
    try { if (voice.status().ptt) voice.disablePtt(); } catch (_) {}
    try { if (agent && agent.monitor) agent.monitor.stop(); } catch (_) {}
    return stopped;
  }
  const grant = (tool, args) => {
    if (!computeruse || !computer) return Promise.resolve(true); // a test harness without the consent state machine
    return require('../bridge-approval').ensureComputerGrant({ computeruse, computer, pendingComputerUseRef, send, autoApprove }, tool, args || {});
  };
  const err = (e) => ({ ok: false, code: (e && e.code) || 'error', error: String((e && e.message) || e) });

  let starting = null; // a run whose window makes room: { why } once it is stopped
  const busy = () => !!(agent && agent.status().running) || stepping || !!starting;
  /**
   * What macOS still withholds from Akron Code, in words, or '' when nothing. Asked before a run starts: without Screen
   * Recording there is no picture and without Accessibility every click is dropped, and the run would only end in
   * macOS's own error text. The first time, macOS is made to ask (only the user can answer that).
   */
  let askedMacos = false; let withheldPane = '';
  /** The macOS switches that are not on for this build of Akron Code: 'screen', 'accessibility'. */
  function withheld() {
    if (platform !== 'darwin' || !computeruse || typeof computeruse.probePermissions !== 'function') return [];
    try {
      const deps = { platform }; const out = [];
      if (!computeruse.accessibilityTrusted(deps)) out.push('accessibility');
      const screen = computeruse.screenRecordingStatus(deps);
      if (screen !== 'granted' && screen !== 'unknown') out.push('screen');
      return out;
    } catch (_) { return []; }
  }
  // macOS 26 gave Accessibility a new name in System Settings.
  const PANE_NAME = { screen: 'Screen & System Audio Recording', accessibility: osMajor() >= 26 ? 'Device Control and Data Access' : 'Accessibility' };
  function osMajor() { try { return Number(String(process.getSystemVersion ? process.getSystemVersion() : '').split('.')[0]) || 0; } catch (_) { return 0; } }
  /** Make macOS ask, so that Akron Code stands in its list. Only the user can answer. */
  function askMacos(which) {
    if (!electron) return;
    try { if (which === 'accessibility') electron.systemPreferences.isTrustedAccessibilityClient(true); } catch (_) {}
    try { if (which === 'screen') Promise.resolve(electron.desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } })).catch(() => {}); } catch (_) {}
  }
  const run1 = (file, args) => new Promise((res) => (execFile || require('child_process').execFile)(file, args, { timeout: 8000 }, () => res()));
  /** Taking a picture alone does not always put an app in the list "Screen & System Audio Recording"; this call of macOS is made for it. A tool that Akron Code starts asks in Akron Code's name. */
  const enlist = () => run1('/usr/bin/osascript', ['-l', 'JavaScript', '-e', "ObjC.import('CoreGraphics');ObjC.bindFunction('CGRequestScreenCaptureAccess',['bool',[]]);$.CGRequestScreenCaptureAccess();"]);
  function missingMacPermissions() {
    const missing = withheld();
    if (!missing.length) return '';
    withheldPane = missing[0];
    send({ type: 'swoopdive', kind: 'needs_permission', missing }); // the message box opens its two-switch card
    if (!askedMacos) { askedMacos = true; missing.forEach(askMacos); }
    return `SwoopDive needs ${missing.length > 1 ? 'two switches' : 'one switch'} in macOS for Akron Code: ${missing.map((m) => `**${PANE_NAME[m]}**`).join(' and ')}. macOS ties a switch to the exact version of the app, so after an update it can look on and still not count. Press the **SwoopDive** button at the message box: its card clears the old entry and opens the right page, and you turn the switch on.`;
  }
  /**
   * The card's button for one switch. The entry of an older build stays in macOS's list, looks on and does nothing;
   * macOS's own tool removes it (for Akron Code only, never for another app), macOS asks again, and the page opens.
   * Once per switch while Akron runs: a second press must not take away what the user has just turned on.
   */
  const cleared = new Set();
  async function allowOne(which) {
    if (platform !== 'darwin' || !['screen', 'accessibility'].includes(which)) return { ok: false, code: 'bad_pane', error: 'There is no such page in System Settings.' };
    if (!withheld().includes(which)) return { ok: true, missing: withheld() };
    const app = electron && electron.app;
    if (!cleared.has(which) && app && app.isPackaged) {
      cleared.add(which);
      await run1('/usr/bin/tccutil', ['reset', which === 'screen' ? 'ScreenCapture' : 'Accessibility', ownBundle()]);
      auditSoft({ actor: 'user', action: 'macos-permission', decision: 'cleared', detail: { which } });
    }
    askMacos(which);
    if (which === 'screen' && app && app.isPackaged) await enlist(); // before its page opens, so that Akron Code already stands there
    if (electron && electron.shell) await electron.shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${which === 'screen' ? 'Privacy_ScreenCapture' : 'Privacy_Accessibility'}`);
    return { ok: true, missing: withheld(), cleared: cleared.has(which) };
  }

  // ---- The SwoopDive button: the chat's own model drives, step by step (swoopdive-chat.js). No key for a live model. ----
  let steps = null; let stepping = false; let stepWords = ''; let begun = false;
  let quick = null; // the same tools for the package's own drivers (swoopdive-drive.js): the screen comes as words
  const { createSwoopDiveTools, createMarks } = require('../../swoopdive/src/mcp');
  // What is dealt with already in jobs over many things: every chat's jobs share it, so none of them does a thing twice. It rests encrypted where the keychain is there.
  const marks = createMarks({ file: require('path').join(journalDir || require('../../swoopdive/src/home').folder(), 'marks.json'), cipher: journalDir ? null : host.journalCipher() });
  /** A temporary address for a sign-up, unless the user (or Local-only mode) has switched that connection off. */
  let mail = null;
  function theMail() {
    if (mail) return mail;
    const box = require('../../swoopdive/src/tempmail').createTempMail(); const net = require('../net-policy');
    const open = (f) => async (...a) => { if (!net.allowed('tempMail')) throw new Error(net.offMessage('tempMail')); return f(...a); };
    return (mail = { address: () => box.address(), create: open(box.create), ensure: open(box.ensure), inbox: open(box.inbox), read: open(box.read), wait: open(box.wait) });
  }
  // The memory rests beside the marks, sealed the same way. Whether SwoopDive asks before something goes out is the user's setting (`deepdiveSends`).
  const memoryFile = require('path').join(journalDir || require('../../swoopdive/src/home').folder(), 'memory.json');
  const resting = (on, why = 'you paused it') => Promise.all([steps, quick, agent].map((t) => (t && typeof t.hold === 'function' ? Promise.resolve(t.hold(!!on, why)).catch(() => false) : false))).then((l) => l.some(Boolean));
  /** What a correction says for later jobs is asked of the small model of the chat's own account (docs/SIDE-CALLS.md). */
  const askSmall = async ({ rules, question, rows }) => (await require('../helper-lane').run({ feature: 'swoopdive-note', provider: rows[0], orchestrator: rows.length > 1 ? { enabled: true, activeIndex: 0, providers: rows } : null, cwd: require('os').tmpdir(), timeoutMs: 30000, signal: AbortSignal.timeout(30000), messages: [{ role: 'system', content: rules }, { role: 'user', content: question }] })).content;
  const told = (e) => { send({ type: 'swoopdive', ...e }); if (e.kind === 'noted') send({ type: 'notice', convId: e.convId, kind: 'info', text: `SwoopDive remembers for later jobs: ${e.text}`, action: { label: 'Show', section: 'security', focus: 'swoopdive' } }); }; // there it can be deleted
  const abilities = require('../swoopdive-abilities').use(require('../swoopdive-abilities').createAbilities({ settings, file: memoryFile, cipher: journalDir ? null : host.journalCipher(), onScreen: () => require('../swoopdive-tool').onScreen(), tell: told, ask: askSmall, hold: resting }));
  /** A button that lets something go out was held back; a job that the user paused before it began rests from its first step on. */
  const minded = (e) => { if (!e) return; if (e.kind === 'asks_first') abilities.held(e.goes); if (e.kind === 'started' && abilities.resting()) resting(true); };
  const noSign = { show() {}, hide() {}, click() {}, pid: async () => 0 }; // the sign is wired above, for both agents
  const stopSteps = (why) => { for (const t of [steps, quick]) { try { if (t) t.stop(why); } catch (_) {} } try { require('../swoopdive-drive').stop(); } catch (_) {} };
  const stepTools = () => steps || (steps = makeTools());
  const quickTools = () => quick || (quick = makeTools({ inWords: true }));
  let handMs = 0; let handAt = 0; // the time a job waited because the user had the mouse or keyboard
  const hand = (e) => { if (!e) return; if (e.kind === 'paused') { if (!handAt) handAt = Date.now(); } else if (handAt && ['resumed', 'ended', 'started'].includes(e.kind)) { handMs += Date.now() - handAt; handAt = 0; } };
  function makeTools(more = {}) {
    return createSwoopDiveTools({
      ...more, marks, unsent: abilities.unsent, idleMs: 4 * 3600000, badge: noSign, confirm: (o) => theConfirm({ ...o, title: 'SwoopDive asks' }),
      createAgent: (o) => {
        const nat = theNative();
        const a = (createStepAgent || swoopdive.createAgent)({
          ...o, platform, native: nat, enabled: flagOn, systemQuestions: answersSystem, givesWay, openApp: theOpenApp(), excludeBundle: ownBundle(), ownPid: ownPid(), ownName: 'Akron', hud: hudHooks, audit: theAudit, mail: theMail(),
          asksFirst: abilities.asksFirst, saidBefore: abilities.saidBefore, saidNow: abilities.saidNow,
          emit: (e) => { hand(e); minded(e); sign.emit(e); if (e && e.kind === 'ended' && e.status === 'stopped') { try { require('../swoopdive-drive').stop(); } catch (_) {} } }, // Esc twice: the AI is not waited for
          ...(monitorDep !== undefined ? { monitor: monitorDep } : {}), ...(watcherDep !== undefined ? { watcher: watcherDep } : {}),
        });
        let halted = null; // a Stop while the window makes room: the job has not begun yet and does not begin
        return { ...a, stop: (why) => (halted === '' ? !!(halted = why || 'user') : a.stop(why)), run: (r) => {
          const claim = computer && typeof computer.claimInput === 'function' ? computer.claimInput('swoopdive') : { ok: true }; // a job that goes on after its proof begins here too
          if (!claim.ok) return Promise.resolve({ status: 'failed', message: claim.error || 'Computer Use is busy.', actions: 0, ms: 0 });
          stepping = true; begun = true; abilities.unsent.begin({ order: stepWords || (r && r.task) || '' }); // a job of a chat has begun its own
          const look = setInterval(() => { if (!flagOn()) { windDown('switched off'); stopSteps('switched off'); } }, 250); if (look.unref) look.unref();
          try { if (theHud && typeof theHud.setSession === 'function') theHud.setSession({ active: true, bareEscape: !ownSign, ownSign }); } catch (_) {}
          halted = '';
          return goUnder().then(() => { const why = halted; halted = null; return why ? { status: 'stopped', message: `Stopped (${why}).`, actions: 0, ms: 0 } : a.run({ ...r, words: stepWords }); }).finally(() => {
            stepping = false; clearInterval(look); underneath.end();
            try { if (a.monitor) a.monitor.stop(); } catch (_) {} // nothing listens to the keyboard after a job
            try { if (computer && typeof computer.releaseInput === 'function') computer.releaseInput('swoopdive'); } catch (_) {}
            try { if (theHud && typeof theHud.setSession === 'function') theHud.setSession({ active: false }); } catch (_) {}
          });
        } };
      },
    });
  }
  /** The mouse is SwoopDive's from the start of a job on; the job itself gives it back when it ends. '' or why not. */
  function takeMouse(words) {
    const claim = computer && typeof computer.claimInput === 'function' ? computer.claimInput('swoopdive') : { ok: true };
    if (!claim.ok) return claim.error || 'Computer Use is busy.';
    stepWords = String(words || ''); begun = false; return '';
  }
  const giveBack = () => { if (!begun && !stepping && computer && typeof computer.releaseInput === 'function') computer.releaseInput('swoopdive'); }; // nothing began
  /**
   * The tools for a driver of the package: whoever starts a job through them has the mouse claimed first, and while the
   * chat is paused no step goes to the screen.
   */
  function hands({ words = '', pause = null, signal = null } = {}) {
    const t = quickTools();
    const held = () => (pause && pause.isPaused && pause.isPaused() ? Promise.resolve(pause.waitIfPaused(signal)).catch(() => {}) : null);
    const no = (text) => ({ content: [{ type: 'text', text }], isError: true });
    return { ...t,
      call: async (name, args) => {
        if (/_steps?$|_start$/.test(name)) await held();
        if (name !== 'swoopdive_start' || stepping) return t.call(name, args);
        const why = stepsUnavailable() || (busy() ? 'SwoopDive is already working on another job. Stop that one first.' : '') || takeMouse(words); if (why) return no(why);
        try { return await t.call(name, args); } finally { giveBack(); }
      },
      begin: (name, args) => {
        if (name === 'swoopdive_start') throw new Error('a job begins with call(): the mouse is claimed there');
        const run = t.begin(name, args); let wait = held(); // paused: what is written from here on waits, in its order
        const push = (s) => { const h = held(); if (h || wait) wait = Promise.all([wait, h]).then(() => run.push(s)); else run.push(s); };
        return { ...run, push, end: async (a) => { if (wait) await wait; return run.end(a); } };
      },
    };
  }
  // `quiet`: only asked (which tools a chat gets, also while a person types); nobody wants SwoopDive yet, so neither the card opens nor macOS asks.
  function stepsUnavailable({ quiet = false } = {}) {
    const off = require('../org-policy').blockedTool('mcp__computer__swoopdive'); if (off) return off;
    if (!flagOn()) return 'SwoopDive is switched off (Settings → Permissions & Privacy → SwoopDive).';
    if (!SUPPORTED_PLATFORMS.has(platform)) return 'SwoopDive runs on macOS, Windows and Linux; this platform has no native layer.';
    return withheld().length ? (quiet ? 'macOS does not let SwoopDive work yet.' : missingMacPermissions()) : '';
  }
  async function step(name, args, { signal = null, words = '' } = {}) {
    const no = (text) => ({ content: [{ type: 'text', text }], isError: true });
    if (signal && signal.aborted) return no('Stopped.');
    if (name === 'swoopdive_start' && !stepping) {
      const why = stepsUnavailable();
      if (why) return no(why);
      if (busy()) return no('SwoopDive is already working on another job. Ask the user to stop that one first.');
      const taken = takeMouse(words); if (taken) return no(taken);
    }
    const tools = stepTools();
    const stop = () => tools.stop('user');
    if (signal) signal.addEventListener('abort', stop, { once: true });
    try {
      const r = await tools.call(name, args);
      if (name === 'swoopdive_start') giveBack();
      if (r && r.isError && /Job ended \(stopped\)(?!: Stopped \(no step came\))/.test(r.content[0].text)) r.content[0].text += ' The user stopped it: do not start it again unless they ask.';
      return r || no(`Unknown step "${name}".`);
    } finally { if (signal) signal.removeEventListener('abort', stop); }
  }
  /** The turn is over: a job the model left open ends, and the sign goes. */
  async function endSteps() { try { require('../swoopdive-drive').stop(); } catch (_) {} for (const t of [steps, quick]) if (t) await t.call('swoopdive_stop').catch(() => {}); }

  /** Start a run (the panel, `/swoopdive`, or the chat agent's tool). `granted`: the tool's own gate has asked already. `ended` resolves with how it ended. */
  async function startRun(p) {
    if (!SUPPORTED_PLATFORMS.has(platform)) return { ok: false, code: 'platform', error: 'SwoopDive runs on macOS, Windows and Linux; this platform has no native layer.' };
    const task = typeof p.task === 'string' ? p.task.trim() : '';
    if (!task) return { ok: false, code: 'no_task', error: 'Tell SwoopDive what to do first.' };
    if (busy()) return { ok: false, code: 'busy', error: 'SwoopDive is already running. Stop it first.' };
    if (!p.granted && !(await grant('computer_swoopdive_run', {}))) return { ok: false, code: 'denied', error: 'SwoopDive needs Computer Use full control. You did not allow it.' };
    const why = missingMacPermissions();
    if (why) return { ok: false, code: 'no_permission', pane: withheldPane, error: why };
    const a = getAgent();
    if (busy()) return { ok: false, code: 'busy', error: 'SwoopDive is already running. Stop it first.' };
    // One agent on the mouse and keyboard at a time: Computer Use in a chat turn waits while this runs.
    const claim = computer && typeof computer.claimInput === 'function' ? computer.claimInput('swoopdive') : { ok: true };
    if (!claim.ok) return { ok: false, code: 'busy', error: claim.error || 'Computer Use is busy.' };
    // Drive (real HID input, the pointer moves) is how SwoopDive works; Background keeps the pointer with the user.
    const mode = p.mode === 'background' ? 'background' : 'drive';
    const saved = settings();
    const speed = normalizeSpeed(p.speed || saved.deepdiveSpeed);
    speakReplies = !!p.speak;
    // No realtime key: say what is needed instead of running anything else.
    if (!a.liveAvailable()) { try { if (computer && typeof computer.releaseInput === 'function') computer.releaseInput('swoopdive'); } catch (_) {} return { ok: false, code: 'no_live', error: a.liveInfo().reason === swoopdive.NO_LIVE ? host.NO_LIVE_HINT : a.liveInfo().reason }; }
    // The sign stays up for the whole run. Escape twice within a second stops it, through the input monitor.
    try { if (theHud && typeof theHud.setSession === 'function') theHud.setSession({ active: true, bareEscape: !ownSign && mode === 'drive', ownSign }); } catch (_) {}
    // The run outlives this IPC call: the renderer follows `swoopdive` events and `status`.
    const said = typeof p.words === 'string' ? p.words : task; if (!p.granted) abilities.turn('live'); // from the panel each run is a message of the user; a chat's agent may start several for one
    const first = starting = { why: '' }; try { await goUnder(); } finally { starting = null; }
    const over = () => {
      try { if (computer && typeof computer.releaseInput === 'function') computer.releaseInput('swoopdive'); } catch (_) {}
      try { if (theHud && typeof theHud.setSession === 'function') theHud.setSession({ active: false }); } catch (_) {}
      underneath.end();
    };
    if (first.why) { over(); return { ok: false, code: 'stopped', error: 'Stopped.' }; }
    let mine; let started;
    try {
      mine = abilities.begin({ id: 'live', task, words: said, agent: !!p.granted }); const extra = abilities.asking() ? abilities.context(mine, { lines: false }) : abilities.endless(mine);
      started = a.run({ task: extra ? `${task}\n\n(${extra})` : task, app: typeof p.app === 'string' ? p.app : '', mode, maxMs: Math.min(600000, Math.max(30000, Number(p.maxMs) || 300000)), speed, ...(typeof p.words === 'string' || extra ? { words: said } : {}) });
    } catch (e) { over(); throw e; } // nothing began: the window is as it was
    started.then((x) => abilities.finish(mine, x), () => abilities.finish(mine, { status: 'failed' }));
    const look = setInterval(() => { if (!flagOn()) windDown('switched off'); }, 250); if (look.unref) look.unref();
    started.catch(() => {}).finally(() => {
      clearInterval(look); over();
      try { if (a.monitor) a.monitor.stop(); } catch (_) {}
    });
    await new Promise((r) => setTimeout(r, 30));
    return { ok: true, ended: started, ...a.status() };
  }
  // The chat agent's tool (swoopdive-tool.js): offered while the flag is on. Its Stop button (signal) stops the run.
  require('../swoopdive-tool').setService({
    ready: () => flagOn() && SUPPORTED_PLATFORMS.has(platform), live: canRun, busy, stepsUnavailable, step, endSteps, hands, handTime: () => handMs + (handAt ? Date.now() - handAt : 0),
    announce: (e) => send({ type: 'swoopdive', ...e }),
    start: async ({ task, app, words, maxMs, signal }) => {
      try {
        if (!flagOn()) return { ok: false, code: 'off', error: 'SwoopDive is switched off (Settings → Permissions & Privacy → SwoopDive).' };
        if (signal && signal.aborted) return { ok: false, code: 'stopped', error: 'Stopped.' };
        const r = await startRun({ task, app, words, maxMs, granted: true });
        if (!r.ok) return r;
        const stop = () => { try { agent.stop('user'); } catch (_) {} };
        if (signal) { if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true }); }
        return { ok: true, ended: r.ended.then((x) => host.withKeyHint(x, keysHeld())).catch((e) => ({ status: 'failed', message: String((e && e.message) || e) })).finally(() => { if (signal) signal.removeEventListener('abort', stop); }) };
      } catch (e) { return err(e); }
    },
  });

  ipcMain.handle('autobot:swoopdive', async (e, op, payload) => {
    const p = payload && typeof payload === 'object' ? payload : {};
    if (!trustedSender(e)) return { ok: false, code: 'untrusted', error: 'SwoopDive answers only Akron Code\'s own window.' };
    try {
      if (op === 'status') {
        if (!flagOn()) windDown('switched off'); else warmHelper();
        let helper = null;
        try { helper = native && native.status ? native.status() : null; } catch (_) {}
        const a = agent;
        return { ok: true, enabled: flagOn(), platform, supported: SUPPORTED_PLATFORMS.has(platform), helper, engine: dd ? dd.status() : null, loop: loopStatus(), voice: voice.status(), grants: grants.list(), journal: journal.file,
          speeds: SPEEDS, monitor: a && a.monitor ? a.monitor.status() : null, watcher: a && a.watcher ? { on: a.watcher.isOn(), info: a.watcher.info() } : null, web: a && a.web ? { available: a.web.available(), page: a.web.page() } : null,
          fastTier: !!(a && a.model && a.model.hasFast && a.model.hasFast()), live: liveInfo(), judge: a && a.judge ? a.judge.stats() : null, answersComputer: answersSystem(), speak: settings().deepdiveSpeak === true, warmed: !!(a && a.status().warmed) };
      }
      // The button at the message box. `only`: this chat works through SwoopDive and nothing else, or not any more.
      if (op === 'only') {
        const chat = require('../swoopdive-chat');
        if (typeof p.on === 'boolean' && p.convId) { chat.set(p.convId, p.on); if (p.on && flagOn() && SUPPORTED_PLATFORMS.has(platform) && !withheld().length) warmHelper(true); if (p.on === false) await require('../swoopdive-tool').endSteps(p.convId); }
        return { ok: true, on: chat.isOn(p.convId), sends: abilities.mode(), ...abilities.chat(p.convId), enabled: flagOn(), supported: SUPPORTED_PLATFORMS.has(platform), missing: flagOn() ? withheld() : [] };
      }
      if (op === 'allow') return await allowOne(p.which);
      // "Before something goes out or costs money": ask first, or do it in one go.
      if (op === 'sends') {
        if (p.value === 'ask' || p.value === 'auto') {
          const was = abilities.mode(); store.setSettings({ deepdiveSends: p.value });
          if (abilities.mode() !== was) { auditSoft({ actor: 'user', action: 'swoopdive-sends', decision: p.value }); require('../swoopdive-drive').steer(abilities.TOLD[p.value]); send({ type: 'swoopdive', kind: 'sends', sends: abilities.mode() }); }
        }
        return { ok: true, sends: abilities.mode() };
      }
      if (op === 'rest') return { ok: abilities.rests(p.on !== false) }; // the job waits, or goes on
      // Stop always works, also after the flag was switched off mid-run.
      if (op === 'stop') {
        const wound = !flagOn() && windDown('switched off');
        const held = require('../swoopdive-chat').stopJobs(); // an agent's own job, also before its first step
        if (stepping) { stopSteps(p.reason || 'user'); return { ok: true, stopped: true, running: false }; }
        if (held) return { ok: true, stopped: true, running: false };
        if (starting) { starting.why = p.reason || 'user'; return { ok: true, stopped: true, running: false }; }
        return agent ? { ok: true, stopped: wound || agent.stop(p.reason || 'user'), ...agent.status() } : { ok: true, stopped: false, running: false };
      }
      if (!flagOn()) { windDown('switched off'); return { ok: false, code: 'off', error: 'SwoopDive is switched off (Settings → Permissions & Privacy → SwoopDive).' }; }
      if (op === 'voice') {
        if (p.action === 'ptt-on') return { ok: true, ...voice.enablePtt(p.accelerator) };
        if (p.action === 'ptt-off') { voice.disablePtt(); return { ok: true, ...voice.status() }; }
        if (p.action === 'listening') { voice.setListening(!!p.on); return { ok: true, ...voice.status() }; }
        if (p.action === 'speak') return { ok: true, ...(await voice.speak(p.text)) };
        return { ok: false, code: 'unknown_op', error: `Unknown voice action "${p.action}".` };
      }
      if (op === 'grants') {
        if (!p.action || p.action === 'list') return { ok: true, grants: grants.list() };
        if (p.action === 'grant') {
          // A grant loosens: only the owner's answer on the native card makes one, and the ledger records it first.
          const app = typeof p.app === 'string' ? p.app.trim() : (p.app && typeof p.app === 'object' ? { name: String(p.app.name || ''), bundleId: String(p.app.bundleId || '') } : '');
          if (!appName(app)) return { ok: false, code: 'bad_app', error: 'Name the app to grant.' };
          const tier = p.tier === 'read' ? 'read' : 'full';
          const ok = await theConfirm({ title: 'SwoopDive', lines: grantLines(app, tier, !!p.remember) });
          if (!ok) { auditSoft({ actor: 'swoopdive', action: 'grant', decision: 'denied', detail: { app: appName(app), via: 'panel' } }); return { ok: false, code: 'denied', error: 'You did not allow it.' }; }
          try { theAudit({ actor: 'swoopdive', action: 'grant', decision: 'granted', detail: { app: appName(app), tier, remembered: !!p.remember, via: 'panel' } }); } catch (_) { return { ok: false, code: 'audit', error: 'The audit ledger could not be written, so nothing was granted.' }; }
          return { ok: true, grant: grants.grant(app, tier, { remember: !!p.remember }) };
        }
        if (p.action === 'revoke') { grants.revoke(p.app); auditSoft({ actor: 'swoopdive', action: 'grant', decision: 'revoked', detail: { app: appName(p.app) } }); return { ok: true, grants: grants.list() }; }
        if (p.action === 'clearSession') { grants.clearSession(); auditSoft({ actor: 'swoopdive', action: 'grant', decision: 'cleared', detail: { scope: 'session' } }); return { ok: true, grants: grants.list() }; }
        return { ok: false, code: 'unknown_op', error: `Unknown grants action "${p.action}".` };
      }
      if (op === 'steer') {
        if (!agent || !agent.status().running) return { ok: false, code: 'no_run', error: 'SwoopDive is not running.' };
        return { ok: true, ...agent.steer(String(p.text || '')) };
      }
      if (op === 'interrupt') {
        if (!agent || !agent.status().running) return { ok: false, code: 'no_run', error: 'SwoopDive is not running.' };
        return { ok: true, interrupted: agent.interrupt(String(p.why || 'you spoke')) };
      }
      if (op === 'live') return { ok: true, ...liveInfo() };
      // Microphone audio for a live run (PCM16 base64 chunks from the renderer).
      if (op === 'audio') return { ok: true, sent: !!(agent && agent.audio(p.pcm16)) };
      // Pre-warm while the user types: the helper, the first view of the target app and the live session (no picture is sent).
      if (op === 'warm') {
        if (!SUPPORTED_PLATFORMS.has(platform)) return { ok: false, code: 'platform', error: 'No native layer on this platform.' };
        if (agent && agent.status().running) return { ok: true, skipped: 'running' };
        const a = getAgent();
        return { ok: true, ...(await a.warm({ app: typeof p.app === 'string' ? p.app : '' })) };
      }
      if (op === 'audit') {
        const limit = Math.min(500, Number(p.limit) || 50);
        const all = theListAudit(Math.max(limit * 40, 2000));
        return { ok: true, entries: all.filter((r) => r && r.event && (r.event.actor === 'swoopdive' || r.event.actor === 'deepdive')).slice(-limit) };
      }
      if (!SUPPORTED_PLATFORMS.has(platform)) return { ok: false, code: 'platform', error: 'SwoopDive runs on macOS, Windows and Linux; this platform has no native layer.' };
      if (op === 'see') {
        if (busy()) return { ok: false, code: 'busy', error: 'SwoopDive is running. Stop it first.' };
        if (!(await grant('computer_ax_find', p))) return { ok: false, code: 'denied', error: 'SwoopDive needs Computer Use access. You did not allow it.' };
        // `surface: 'web'`: the page in Akron's Browser pane through its DOM (no accessibility read of the front app).
        const r = p.surface === 'web' ? await getAgent().see({ surface: 'web' }) : await engine().see(p);
        const s = r.snapshot;
        if (p.marks !== false && theHud && theHud.showMarks) theHud.showMarks({ marks: r.marks, label: 'SwoopDive view' }).catch(() => {});
        return { ok: true, snap: s.snap, app: s.app, focusedWindow: s.focusedWindow, windows: s.windows, text: r.text, marks: r.marks, stats: s.stats,
          elements: s.elements.map((e) => ({ id: e.id, kind: e.kind, label: e.label, value: e.value, frame: e.frame, enabled: e.enabled, focused: e.focused, secure: e.secure })),
          changed: r.diff ? { any: r.diff.any, added: r.diff.added.length, removed: r.diff.removed.length, changed: r.diff.changed.length, focusMoved: r.diff.focusMoved } : null };
      }
      if (op === 'act') {
        // One action on an id from the last view: judged by the same gate, per-app grant and ledger as a run.
        if (busy()) return { ok: false, code: 'busy', error: 'SwoopDive is running. Stop it first.' };
        if (!(await grant('computer_swoopdive_act', { button: p.button }))) return { ok: false, code: 'denied', error: 'SwoopDive needs Computer Use full control. You did not allow it.' };
        const eng = engine();
        const snap = eng.last();
        if (!snap) return { ok: false, code: 'no_snapshot', error: 'Nothing has been seen yet: call see first.' };
        const el = snap.resolve(p.id);
        if (!el) return { ok: false, code: 'unknown_id', error: `No element "${String(p.id || '').slice(0, 20)}" in the last view (ids run e1…e${snap.elements.length}).` };
        const ACTS = new Set(['press', 'confirm', 'pick', 'open', 'showMenu', 'increment', 'decrement', 'cancel', 'focus', 'raise']);
        const action = p.button === 'right' ? 'showMenu' : (ACTS.has(String(p.action || 'press')) ? String(p.action || 'press') : '');
        if (!action) return { ok: false, code: 'bad_action', error: 'That action is not available here.' };
        const command = { cmd: p.button === 'right' ? 'right' : p.double ? 'double' : 'press', id: el.id };
        const verdict = gate.decide({ command, element: el, app: snap.app, focused: snap.focus || null, elements: snap.elements, focusKnown: snap.focusKnown });
        const what = `${command.cmd} ${el.id}`;
        if (verdict.verdict === 'deny' || verdict.verdict === 'handover') { auditSoft({ actor: 'swoopdive', action: what, decision: verdict.verdict === 'deny' ? 'denied' : 'handover', detail: { rule: verdict.rule, via: 'panel' } }); return { ok: false, code: verdict.verdict, error: verdict.reason }; }
        if (!grants.allows(snap.app, 'full')) {
          if (!(await theConfirm({ title: 'SwoopDive', lines: grantLines(snap.app, 'full') }))) return { ok: false, code: 'denied', error: 'No grant for this app.' };
          try { theAudit({ actor: 'swoopdive', action: 'grant', decision: 'granted', detail: { app: appName(snap.app), via: 'panel' } }); } catch (_) { return { ok: false, code: 'audit', error: 'The audit ledger could not be written.' }; }
          grants.grant(snap.app, 'full', { remember: false });
        }
        if (verdict.verdict === 'confirm' && !(await theConfirm({ title: 'SwoopDive asks', lines: [`SwoopDive wants to: ${what} (${el.kind} "${el.label}")`, verdict.reason, `App: ${appName(snap.app)}`] }))) {
          auditSoft({ actor: 'swoopdive', action: what, decision: 'declined', detail: { rule: verdict.rule, via: 'panel' } });
          return { ok: false, code: 'declined', error: 'You declined.' };
        }
        try { theAudit({ actor: 'swoopdive', action: what, decision: 'allowed', detail: { rule: verdict.rule, category: verdict.category, app: appName(snap.app), via: 'panel' } }); } catch (_) { return { ok: false, code: 'audit', error: 'The audit ledger could not be written, so nothing was done.' }; }
        await underneath.begin({ front: false }); // the one action too may lie under this very window
        try { return await eng.act(el.id, { action, double: !!p.double, button: p.button === 'right' ? 'right' : 'left', allowPixel: true, pid: snap.app && snap.app.pid > 0 ? snap.app.pid : undefined }); } finally { underneath.end(); }
      }
      // The two switches only the user can turn: the page they are on is one click away. Fixed addresses, macOS only.
      if (op === 'privacy') {
        const pane = p.pane === 'screen' ? 'Privacy_ScreenCapture' : p.pane === 'accessibility' ? 'Privacy_Accessibility' : '';
        if (platform !== 'darwin' || !pane || !electron || !electron.shell) return { ok: false, code: 'bad_pane', error: 'There is no such page in System Settings.' };
        await electron.shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
        return { ok: true };
      }
      if (op === 'marks') { if (p.action === 'clear') { marks.clear(); auditSoft({ actor: 'user', action: 'swoopdive-marks', decision: 'cleared' }); } return { ok: true, list: marks.list() }; }
      if (op === 'memory') {
        if (p.action === 'drop') { const ok = abilities.memory.drop(p.id); if (ok) auditSoft({ actor: 'user', action: 'swoopdive-memory', decision: 'dropped' }); }
        if (p.action === 'clear') { abilities.memory.clear(); auditSoft({ actor: 'user', action: 'swoopdive-memory', decision: 'cleared' }); }
        return { ok: true, off: settings().useMemory === false, ...abilities.memory.list() };
      }
      if (op === 'journal') return { ok: true, file: journal.file, entries: journal.tail(Math.min(500, Number(p.limit) || 100)) };
      if (op === 'run') { const { ended: _wait, ...r } = await startRun({ ...p, granted: false, words: undefined }); return r; }
      if (op === 'resume') { const a = getAgent(); return { ok: true, resumed: a.resume(), ...a.status() }; }
      return { ok: false, code: 'unknown_op', error: `Unknown SwoopDive action "${op}".` };
    } catch (e) { return err(e); }
  });

  return { engine, journal, grants, marks, abilities, voice, getAgent, underneath, getLoop: () => getAgent().loop, _monitor: () => (agent ? agent.monitor : null), _watcher: () => (agent ? agent.watcher : null), _judge: () => (agent ? agent.judge : null) };
}

module.exports = { register, liveKeysFromSettings };
