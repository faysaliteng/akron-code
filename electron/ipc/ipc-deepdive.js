'use strict';
/**
 * Deepdive IPC: Akron's own computer-use agent, behind the `deepdive` feature flag
 * (features.json, off by default); macOS in this phase (Windows UIA / Linux AT-SPI documented
 * as the next phase in docs/DEEPDIVE.md).
 *
 * Channel `autobot:deepdive`, ops:
 *   status                       flag, platform, helper, engine, loop, voice, journal path
 *   see / act / journal          phase-1 primitives (a view with element ids; one action on an id)
 *   run { task, app, mode }      the agent loop (electron/deepdive/loop.js); events `{type:'deepdive',…}`
 *   stop / resume                user control; Esc and the HUD Stop pill stop a run too
 *   grants { action }            list | grant { app, tier, remember } | revoke { app } | clearSession
 *   voice { action }             ptt-on { accelerator } | ptt-off | listening { on } | speak { text }
 *   audit { limit }              Deepdive's entries in the hash-chained audit ledger
 *   steer { text }               what the user says while a run is live (voice or the steer box): stop / hold / note
 *   interrupt { why }            barge-in: pause before the next action (the renderer's voice detector calls it)
 *   live { action: status }      whether a realtime stream (OpenAI Realtime / Gemini Live) is available
 *   run also takes { speed: deliberate|balanced|fast, surface: native|web, speak: bool, live: bool }
 *
 * Consent stays what Computer Use already asks: every look needs the *access* grant and every
 * action the *full control* grant (bridge-approval.ensureComputerGrant: `computer_deepdive_run` /
 * `computer_deepdive_act` are full-control tools), then Deepdive adds a per-app grant card and the safety
 * gate's approval card (ipc-confirm). Registered from ipc/ipc-desktop-skills.js (no change to electron/main.js).
 *
 * Round 21: every op checks its sender (the app's own top-level page only); a grant is only ever made
 * through the native card and is audited; `act` goes through the gate, the per-app grant and the ledger
 * like a run's actions do; `see` / `act` wait while a run is live (they would replace the view its ids
 * resolve against); `stop` works with the flag off, and switching the flag off stops a run and the
 * push-to-talk key. The ledger write is fail-closed: an action whose entry cannot be written does not run.
 */
const { createDeepdive } = require('../deepdive/grounding');
const { createJournal } = require('../deepdive/journal');
const { createPerceiver } = require('../deepdive/perceive');
const { createGrants } = require('../deepdive/grants');
const gate = require('../deepdive/gate');
const { createLoop } = require('../deepdive/loop');
const { createModel } = require('../deepdive/model');
const { createVoice } = require('../deepdive/voice');
const { createMonitor } = require('../deepdive/monitor');
const { createWatcher } = require('../deepdive/watch');
const { createWebSurface } = require('../deepdive/web');
const { createJudge } = require('../deepdive/judge');
const { createLive } = require('../deepdive/live');
const { NAMES: SPEEDS, normalizeSpeed } = require('../deepdive/speed');

// Where a native layer exists: macOS (AX), Windows (UIA) and Linux (AT-SPI), electron/deepdive/native.js.
const SUPPORTED_PLATFORMS = new Set(require('../deepdive/native').SUPPORTED);

/**
 * Keys for a realtime stream, read from the saved providers (never logged, never stored elsewhere): an OpenAI
 * key for api.openai.com, a Gemini key for generativelanguage.googleapis.com. Nothing else qualifies.
 */
function liveKeysFromSettings(settings) {
  const out = {};
  const seen = [];
  const push = (p) => { if (p && typeof p === 'object') seen.push(p); };
  push(settings && settings.provider);
  const list = settings && settings.providers;
  if (Array.isArray(list)) list.forEach(push); else if (list && typeof list === 'object') Object.values(list).forEach(push);
  for (const p of seen) {
    const base = String(p.baseURL || p.baseUrl || '').toLowerCase();
    const key = String(p.apiKey || '').trim();
    if (!key) continue;
    if (/api\.openai\.com/.test(base) && !out.openai) out.openai = key;
    if (/generativelanguage\.googleapis\.com/.test(base) && !out.gemini) out.gemini = key;
  }
  return out;
}

function register({ ipcMain, electron = null, computer, computeruse, pendingComputerUseRef, broadcast, store, createNative, journalDir, grantsFile, platform = process.platform,
  hud = null, confirm = null, audit = null, listAudit = null, model = null, capture = undefined, openApp = undefined, speaker = null,
  monitor: monitorDep = undefined, watcher: watcherDep = undefined, web: webDep = undefined, judge: judgeDep = undefined, live: liveDep = undefined, tiny = undefined } = {}) {
  const send = (evt) => { try { broadcast && broadcast(evt); } catch (_) {} };
  const flagOn = () => { try { return !!store.getFeatures().deepdive; } catch (_) { return false; } };
  const autoApprove = () => { try { return !!store.getFeatures().autoApproveAgentTools; } catch (_) { return false; } };
  const journal = createJournal(journalDir ? { dir: journalDir } : {});
  const grants = createGrants(grantsFile ? { file: grantsFile } : {});
  const theHud = hud || (() => { try { return require('../computer-hud'); } catch (_) { return null; } })();
  // The signal closes the card when the run stops (a late answer from a stopped run is ignored by the loop).
  const theConfirm = confirm || (async ({ lines, signal }) => { try { return await require('../ipc-confirm').confirm(null, { kind: 'deepdive', lines, signal: signal || null }); } catch (_) { return false; } });
  // Throws when the ledger cannot be written: the loop then refuses the action (fail closed).
  const theAudit = audit || ((event) => require('../audit-ledger').appendAuditEntry(event));
  const auditSoft = (event) => { try { theAudit(event); } catch (_) {} };
  const trustedSender = (e) => { try { const ws = require('../window-security'); return ws.isTrustedRendererEvent(e) && ws.isAllowedIpcSender(e); } catch (_) { return false; } };
  const theListAudit = listAudit || ((limit) => { try { return require('../audit-ledger').listAuditEntries({ limit }); } catch (_) { return []; } });
  const voice = createVoice({ globalShortcut: electron && electron.globalShortcut ? electron.globalShortcut : null, broadcast: send, speaker });

  let dd = null;
  let native = null;
  let loop = null;
  let monitor = null;
  let watcher = null;
  let webSurface = null;
  /** The web surface (Akron's Browser pane through its DOM), shared by the loop and the `see` op. */
  function theWebSurface() { if (!webSurface) webSurface = webDep !== undefined ? webDep : createWebSurface({}); return webSurface; }
  let judge = null;
  let liveSession = null;
  let speakReplies = false;
  const theLive = liveDep !== undefined ? liveDep : createLive({ getKeys: () => { try { return liveKeysFromSettings(store && typeof store.getSettings === 'function' ? store.getSettings() : {}); } catch (_) { return {}; } }, instructions: require('../deepdive/planner').SYSTEM });
  function engine() {
    if (dd) return dd;
    native = typeof createNative === 'function' ? createNative() : require('../deepdive/native').createNativeFor({ platform });
    dd = createDeepdive({ native, journal });
    return dd;
  }
  // The same provider a chat turn, the CLI and the daemon use (saved provider, else the first
  // signed-in account or local model), with its keys resolved. Nothing Deepdive-specific to set up.
  async function getProvider() {
    try {
      const rt = await require('../provider-hydrate').resolveRuntimeForTurn({});
      if (!(rt && rt.provider && require('../provider-hydrate').isUsableProviderNode(rt.provider))) return null;
      // Hunt 61: the chat path normalises its provider before the request (trailing slash on the base URL, model and
      // temperature defaults); a saved base URL without the slash made Deepdive's request `…/v1chat/completions` (404).
      const llm = require('../llm');
      return typeof llm.normalizeProvider === 'function' ? { ...rt.provider, ...llm.normalizeProvider(rt.provider) } : rt.provider;
    } catch (_) { return null; }
  }
  function theCapture() {
    if (capture === null) return null;
    if (typeof capture === 'function') return capture;
    if (!computer || typeof computer.screenshot !== 'function') return null;
    return async () => {
      const shot = await computer.screenshot({});
      // width/height are the display in points; the PNG is normalized to points (`scale` 1). The display's
      // `nativeScale` is NOT the PNG's scale: passing it put every password mask at twice its coordinates.
      return { png: Buffer.from(shot.b64, 'base64'), width: shot.width, height: shot.height, originX: shot.originX, originY: shot.originY, scale: shot.scale || 1 };
    };
  }
  function theOpenApp() {
    if (openApp === null) return null;
    const inner = typeof openApp === 'function' ? openApp : (computer && typeof computer.openApp === 'function' ? (name) => computer.openApp(name) : null);
    if (!inner) return null;
    // Only an app name or bundle id ever reaches /usr/bin/open (never a path, file URL or scheme).
    return async (name) => {
      if (!gate.isSafeAppTarget(name)) throw Object.assign(new Error('Deepdive opens apps by name only.'), { code: 'bad_target' });
      return inner(String(name).trim());
    };
  }
  function getLoop() {
    if (loop) return loop;
    const eng = engine();
    // Phase 4 pieces: the frame watcher and the input monitor (both the helper), the web surface (the Browser
    // pane), the two-tier judge behind the gate (Tiny for the fast tier, the main model for the reasoning tier).
    watcher = watcherDep !== undefined ? watcherDep : (native && typeof native.watchStart === 'function' ? createWatcher({ native }) : null);
    monitor = monitorDep !== undefined ? monitorDep : (platform === 'darwin' ? createMonitor({ binPath: native && native.monitorBin ? native.monitorBin() : null }) : null);
    webSurface = theWebSurface();
    const mdl = model || createModel({ getProvider, tiny: tiny === undefined ? null : tiny });
    const tn = tiny !== undefined ? tiny : (() => { try { return require('../akron-tiny'); } catch (_) { return null; } })();
    judge = judgeDep !== undefined ? judgeDep : createJudge({
      gate,
      fast: tn && typeof tn.complete === 'function' ? (q) => (typeof tn.isReady !== 'function' || tn.isReady() ? tn.complete({ ...q, maxTokens: 80, timeoutMs: 1500 }) : Promise.reject(Object.assign(new Error('Tiny is not ready'), { code: 'tiny_off' }))) : null,
      reason: (q) => mdl.decide({ ...q, maxTokens: 160, tier: 'main' }),
    });
    const perceiver = createPerceiver({ engine: eng, capture: theCapture(), watcher, web: webSurface });
    loop = createLoop({
      engine: eng, perceiver, native, plan: mdl.plan, gate, grants, enabled: flagOn, judge, monitor, web: webSurface, watcher,
      speak: (t) => { if (speakReplies) voice.speak(t).catch(() => {}); },
      confirm: (o) => theConfirm({ ...o, title: 'Deepdive asks' }),
      requestGrant: ({ app, tier, signal }) => theConfirm({ title: 'Deepdive', signal, lines: grantLines(app, tier) }),
      hud: {
        label: (t) => { if (theHud && theHud.showAction) theHud.showAction({ label: String(t || 'Deepdive').slice(0, 60) }).catch(() => {}); },
        marks: (m, hit) => { if (theHud && theHud.showMarks) theHud.showMarks({ marks: m, hitId: hit }).catch(() => {}); },
        cursor: ({ x, y, label, ripple }) => { if (theHud && theHud.showAction) theHud.showAction({ x, y, label: String(label || 'Deepdive').slice(0, 60), ripple: !!ripple }).catch(() => {}); },
        guide: (g) => { if (theHud && theHud.showGuide) theHud.showGuide(g || {}).catch(() => {}); },
        clear: () => { if (theHud && theHud.clearMarks) theHud.clearMarks(); if (theHud && theHud.clearGuide) theHud.clearGuide(); },
      },
      audit: theAudit, journal, openApp: theOpenApp(), emit: send,
    });
    loop._model = mdl;
    if (theHud && typeof theHud.onStop === 'function') theHud.onStop(() => { try { loop.stop('hud'); } catch (_) {} });
    return loop;
  }
  function grantLines(app, tier, remember = false) {
    const name = (app && (app.name || app.bundleId)) || (typeof app === 'string' ? app : '') || 'this app';
    return [`Let Deepdive work in ${name}?`, `It will click and type in that app only (${tier === 'full' ? 'full control' : 'read only'}), with the pointer left to you in background mode.`, remember ? 'This grant is remembered on this computer until you revoke it.' : 'This grant lasts for this session.'];
  }
  const appName = (a) => String(typeof a === 'string' ? a : (a && (a.name || a.bundleId)) || '').slice(0, 120);
  /** Flag off: nothing may keep running in the background, and the push-to-talk key is let go. */
  function windDown(reason) {
    let stopped = false;
    try { if (loop && loop.status().running) stopped = loop.stop(reason); } catch (_) {}
    try { if (voice.status().ptt) voice.disablePtt(); } catch (_) {}
    try { if (monitor) monitor.stop(); } catch (_) {}
    try { if (liveSession) { liveSession.close(); liveSession = null; } } catch (_) {}
    return stopped;
  }
  const grant = (tool, args) => {
    if (!computeruse || !computer) return Promise.resolve(true); // a test harness without the consent state machine
    return require('../bridge-approval').ensureComputerGrant({ computeruse, computer, pendingComputerUseRef, send, autoApprove }, tool, args || {});
  };
  const err = (e) => ({ ok: false, code: (e && e.code) || 'error', error: String((e && e.message) || e) });

  ipcMain.handle('autobot:deepdive', async (e, op, payload) => {
    const p = payload && typeof payload === 'object' ? payload : {};
    if (!trustedSender(e)) return { ok: false, code: 'untrusted', error: 'Deepdive answers only Akron Code\'s own window.' };
    try {
      if (op === 'status') {
        if (!flagOn()) windDown('switched off');
        let helper = null;
        try { helper = dd && native && native.status ? native.status() : null; } catch (_) {}
        let liveAvail = { any: false };
        try { liveAvail = theLive ? theLive.available() : { any: false }; } catch (_) {}
        return { ok: true, enabled: flagOn(), platform, supported: SUPPORTED_PLATFORMS.has(platform), helper, engine: dd ? dd.status() : null, loop: loop ? loop.status() : { running: false }, voice: voice.status(), grants: grants.list(), journal: journal.file,
          speeds: SPEEDS, monitor: monitor ? monitor.status() : null, watcher: watcher ? { on: watcher.isOn(), info: watcher.info() } : null, web: webSurface ? { available: webSurface.available(), page: webSurface.page() } : null,
          fastTier: !!(loop && loop._model && loop._model.hasFast && loop._model.hasFast()), live: { ...liveAvail, open: !!liveSession, provider: liveSession ? liveSession.provider : '' }, judge: judge ? judge.stats() : null };
      }
      // Stop always works, also after the flag was switched off mid-run.
      if (op === 'stop') {
        const wound = !flagOn() && windDown('switched off');
        const lp = loop;
        return lp ? { ok: true, stopped: wound || lp.stop(p.reason || 'user'), ...lp.status() } : { ok: true, stopped: false, running: false };
      }
      if (!flagOn()) { windDown('switched off'); return { ok: false, code: 'off', error: 'Deepdive is switched off (Settings → Features → Deepdive).' }; }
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
          const ok = await theConfirm({ title: 'Deepdive', lines: grantLines(app, tier, !!p.remember) });
          if (!ok) { auditSoft({ actor: 'deepdive', action: 'grant', decision: 'denied', detail: { app: appName(app), via: 'panel' } }); return { ok: false, code: 'denied', error: 'You did not allow it.' }; }
          try { theAudit({ actor: 'deepdive', action: 'grant', decision: 'granted', detail: { app: appName(app), tier, remembered: !!p.remember, via: 'panel' } }); } catch (_) { return { ok: false, code: 'audit', error: 'The audit ledger could not be written, so nothing was granted.' }; }
          return { ok: true, grant: grants.grant(app, tier, { remember: !!p.remember }) };
        }
        if (p.action === 'revoke') { grants.revoke(p.app); auditSoft({ actor: 'deepdive', action: 'grant', decision: 'revoked', detail: { app: appName(p.app) } }); return { ok: true, grants: grants.list() }; }
        if (p.action === 'clearSession') { grants.clearSession(); auditSoft({ actor: 'deepdive', action: 'grant', decision: 'cleared', detail: { scope: 'session' } }); return { ok: true, grants: grants.list() }; }
        return { ok: false, code: 'unknown_op', error: `Unknown grants action "${p.action}".` };
      }
      if (op === 'steer') {
        const lp = loop;
        if (!lp || !lp.status().running) return { ok: false, code: 'no_run', error: 'Deepdive is not running.' };
        return { ok: true, ...lp.steer(String(p.text || '')) };
      }
      if (op === 'interrupt') {
        const lp = loop;
        if (!lp || !lp.status().running) return { ok: false, code: 'no_run', error: 'Deepdive is not running.' };
        return { ok: true, interrupted: lp.interrupt(String(p.why || 'you spoke')) };
      }
      if (op === 'live') {
        let avail = { any: false };
        try { avail = theLive ? theLive.available() : { any: false }; } catch (_) {}
        return { ok: true, ...avail, open: !!liveSession, provider: liveSession ? liveSession.provider : '' };
      }
      if (op === 'audit') {
        const limit = Math.min(500, Number(p.limit) || 50);
        const all = theListAudit(Math.max(limit * 40, 2000));
        return { ok: true, entries: all.filter((r) => r && r.event && r.event.actor === 'deepdive').slice(-limit) };
      }
      if (!SUPPORTED_PLATFORMS.has(platform)) return { ok: false, code: 'platform', error: 'Deepdive runs on macOS, Windows and Linux; this platform has no native layer.' };
      const busy = () => !!(loop && loop.status().running);
      if (op === 'see') {
        if (busy()) return { ok: false, code: 'busy', error: 'Deepdive is running. Stop it first.' };
        if (!(await grant('computer_ax_find', p))) return { ok: false, code: 'denied', error: 'Deepdive needs Computer Use access. You did not allow it.' };
        // `surface: 'web'`: the page in Akron's Browser pane through its DOM (no accessibility read of the front app).
        const r = p.surface === 'web' ? await theWebSurface().see() : await engine().see(p);
        const s = r.snapshot;
        if (p.marks !== false && theHud && theHud.showMarks) theHud.showMarks({ marks: r.marks, label: 'Deepdive view' }).catch(() => {});
        return { ok: true, snap: s.snap, app: s.app, focusedWindow: s.focusedWindow, windows: s.windows, text: r.text, marks: r.marks, stats: s.stats,
          elements: s.elements.map((e) => ({ id: e.id, kind: e.kind, label: e.label, value: e.value, frame: e.frame, enabled: e.enabled, focused: e.focused, secure: e.secure })),
          changed: r.diff ? { any: r.diff.any, added: r.diff.added.length, removed: r.diff.removed.length, changed: r.diff.changed.length, focusMoved: r.diff.focusMoved } : null };
      }
      if (op === 'act') {
        // One action on an id from the last view: judged by the same gate, per-app grant and ledger as a run.
        if (busy()) return { ok: false, code: 'busy', error: 'Deepdive is running. Stop it first.' };
        if (!(await grant('computer_deepdive_act', { button: p.button }))) return { ok: false, code: 'denied', error: 'Deepdive needs Computer Use full control. You did not allow it.' };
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
        if (verdict.verdict === 'deny' || verdict.verdict === 'handover') { auditSoft({ actor: 'deepdive', action: what, decision: verdict.verdict === 'deny' ? 'denied' : 'handover', detail: { rule: verdict.rule, via: 'panel' } }); return { ok: false, code: verdict.verdict, error: verdict.reason }; }
        if (!grants.allows(snap.app, 'full')) {
          if (!(await theConfirm({ title: 'Deepdive', lines: grantLines(snap.app, 'full') }))) return { ok: false, code: 'denied', error: 'No grant for this app.' };
          try { theAudit({ actor: 'deepdive', action: 'grant', decision: 'granted', detail: { app: appName(snap.app), via: 'panel' } }); } catch (_) { return { ok: false, code: 'audit', error: 'The audit ledger could not be written.' }; }
          grants.grant(snap.app, 'full', { remember: false });
        }
        if (verdict.verdict === 'confirm' && !(await theConfirm({ title: 'Deepdive asks', lines: [`Deepdive wants to: ${what} (${el.kind} "${el.label}")`, verdict.reason, `App: ${appName(snap.app)}`] }))) {
          auditSoft({ actor: 'deepdive', action: what, decision: 'declined', detail: { rule: verdict.rule, via: 'panel' } });
          return { ok: false, code: 'declined', error: 'You declined.' };
        }
        try { theAudit({ actor: 'deepdive', action: what, decision: 'allowed', detail: { rule: verdict.rule, category: verdict.category, app: appName(snap.app), via: 'panel' } }); } catch (_) { return { ok: false, code: 'audit', error: 'The audit ledger could not be written, so nothing was done.' }; }
        return await eng.act(el.id, { action, double: !!p.double, button: p.button === 'right' ? 'right' : 'left', allowPixel: true, pid: snap.app && snap.app.pid > 0 ? snap.app.pid : undefined });
      }
      if (op === 'journal') return { ok: true, file: journal.file, entries: journal.tail(Math.min(500, Number(p.limit) || 100)) };
      if (op === 'run') {
        const task = typeof p.task === 'string' ? p.task.trim() : '';
        if (!task) return { ok: false, code: 'no_task', error: 'Tell Deepdive what to do first.' };
        if (loop && loop.status().running) return { ok: false, code: 'busy', error: 'Deepdive is already running. Stop it first.' };
        if (!(await grant('computer_deepdive_run', {}))) return { ok: false, code: 'denied', error: 'Deepdive needs Computer Use full control. You did not allow it.' };
        const lp = getLoop();
        if (lp.status().running) return { ok: false, code: 'busy', error: 'Deepdive is already running. Stop it first.' };
        // One agent on the mouse and keyboard at a time: Computer Use in a chat turn waits while this runs.
        const claim = computer && typeof computer.claimInput === 'function' ? computer.claimInput('deepdive') : { ok: true };
        if (!claim.ok) return { ok: false, code: 'busy', error: claim.error || 'Computer Use is busy.' };
        const mode = p.mode === 'drive' ? 'drive' : 'background';
        const saved = store && typeof store.getSettings === 'function' ? (store.getSettings() || {}) : {};
        const speed = normalizeSpeed(p.speed || saved.deepdiveSpeed);
        speakReplies = !!p.speak;
        // The HUD (and its Stop) stays up for the whole run; in Background mode bare Escape stays the user's
        // (Escape twice within a second stops in both modes, through the input monitor).
        try { if (theHud && typeof theHud.setSession === 'function') theHud.setSession({ active: true, bareEscape: mode === 'drive' }); } catch (_) {}
        // The live stream, when asked for and available: the run's planner is the realtime session.
        let planOverride = null;
        if (p.live && theLive) {
          try { liveSession = await theLive.open({}); planOverride = liveSession.plan; } catch (e) { liveSession = null; send({ type: 'deepdive', kind: 'live', ok: false, error: String(e && e.message || e) }); }
        }
        // The run outlives this IPC call: the renderer follows `deepdive` events and `status`.
        const started = lp.run({ task, app: typeof p.app === 'string' ? p.app : '', mode, maxTurns: Math.min(60, Number(p.maxTurns) || 20), withImage: p.withImage === true ? true : (p.withImage === false ? false : null), speed, surface: p.surface === 'web' ? 'web' : 'native', plan: planOverride });
        started.catch(() => {}).finally(() => {
          try { if (computer && typeof computer.releaseInput === 'function') computer.releaseInput('deepdive'); } catch (_) {}
          try { if (theHud && typeof theHud.setSession === 'function') theHud.setSession({ active: false }); } catch (_) {}
          try { if (monitor) monitor.stop(); } catch (_) {}
          try { if (liveSession) { liveSession.close(); liveSession = null; } } catch (_) {}
        });
        await new Promise((r) => setTimeout(r, 30));
        return { ok: true, ...lp.status() };
      }
      if (op === 'resume') { const lp = getLoop(); return { ok: true, resumed: lp.resume(), ...lp.status() }; }
      return { ok: false, code: 'unknown_op', error: `Unknown Deepdive action "${op}".` };
    } catch (e) { return err(e); }
  });

  return { engine, journal, grants, voice, getLoop, _monitor: () => monitor, _watcher: () => watcher, _judge: () => judge };
}

module.exports = { register, liveKeysFromSettings };
