'use strict';
/**
 * Voice IPC: live voice typing, answers read aloud, the talk and the standby (electron/voice/service.js).
 *
 *   autobot:voice { op, ... }     a window asks; ops below
 *   autobot:voiceSound <samples>  16 kHz microphone samples from the window that was told to open its microphone
 *   autobot:event { type:'voice', kind, ... }  what the window is told: mic, text, final, said, heard, sound, speak, hush, state, get
 *
 * Nothing of it is loaded at the start of the app: the first op that needs it builds the service, and the speech engine
 * (a process of its own) starts only when something is to be written down or read. The microphone is opened by the window,
 * and only when the service says so, which it does after the user has pressed the button or turned the standby on.
 */
const path = require('path');

const err = (e) => ({ ok: false, error: String((e && e.message) || e).split('\n')[0].slice(0, 200) });
const isWindow = (wc) => !!wc && typeof wc.send === 'function' && !(typeof wc.isDestroyed === 'function' && wc.isDestroyed());

/** @param {object} deps { ipcMain, electron, broadcast, note, create: a stand-in for the service (tests) } */
function register({ ipcMain, electron = {}, broadcast = () => {}, note, create = null }) {
  const { app, utilityProcess, net, powerMonitor } = electron;
  const trusted = (e) => { try { const ws = require('../window-security'); return ws.isTrustedRendererEvent(e) && ws.isAllowedIpcSender(e); } catch (_) { return false; } };
  const log = note || ((t) => { try { console.log(`[voice] ${t}`); } catch (_) {} });
  let service = null; let wanted = null; const windows = new Set(); const closing = new Map(); // wanted: the settings, kept for when the service is needed

  const emit = (e, to) => { const m = { type: 'voice', ...e }; if (to === undefined) { try { broadcast(m); } catch (_) {} } else if (isWindow(to)) { try { to.send('autobot:event', m); } catch (_) {} } };
  /** The window opens or closes its microphone; that it is closed is told back, so that the next one opens only then. */
  function mic(on, to) {
    if (!isWindow(to)) { if (on && service) setImmediate(() => service && service.micFailed('There is no window that could open the microphone.', to)); return undefined; }
    emit({ kind: 'mic', on: !!on }, to); if (on) return undefined;
    return new Promise((done) => { const was = closing.get(to); if (was) was(); closing.set(to, done); });
  }
  const closed = (wc) => { const f = closing.get(wc); if (f) { closing.delete(wc); f(); } };

  function build() {
    if (create) return create({ emit, mic, note: log });
    const { createShelf } = require('../voice/shelf'); const { engineDir, fetcher } = require('../voice/engine'); const { createMouth } = require('../voice/lib/mouth'); const { createVoiceService } = require('../voice/service');
    const packaged = !!(app && app.isPackaged); const test = packaged ? '' : process.env.AKRON_VOICE_MODELS || '';
    const own = test || path.join(app.getPath('userData'), 'voice'); const also = test ? [] : ['SwoopDive App', 'SwoopDive'].map((d) => path.join(app.getPath('appData'), d, 'voice'));
    const shelf = createShelf({ dir: own, also, fetch: (url, o) => (net && net.fetch ? net.fetch(url, o) : fetch(url, o)) });
    const engine = () => engineDir({ packaged });
    const child = (file, serviceName) => { const p = utilityProcess.fork(path.join(__dirname, '..', 'voice', file), [], { serviceName, stdio: 'ignore' }); return { postMessage: (m) => p.postMessage(m), on: (what, f) => p.on(what, f), kill: () => p.kill() }; };
    return createVoiceService({
      shelf, engine, fetcher: fetcher(), emit, mic, note: log, tmp: app.getPath('temp'), spawn: () => child('voice-worker.js', 'Akron Code listens'),
      mouth: ({ settings, emit: tell }) => createMouth({ store: { settings }, models: shelf, emit: tell, spawn: () => { const p = child('talk-worker.js', 'Akron Code reads aloud'); return { ...p, postMessage: (m) => p.postMessage(m.op === 'load' ? { ...m, dir: engine() } : m) }; } }),
    });
  }
  function the() {
    if (service) return service; service = build(); if (wanted) service.use(wanted.settings, wanted.at);
    if (powerMonitor && powerMonitor.on) for (const w of ['resume', 'unlock-screen']) powerMonitor.on(w, () => { const t = setTimeout(() => service && service.reopen(), 1500); if (t.unref) t.unref(); });
    return service;
  }
  /** A window that is closed, breaks or loads its page anew takes what it was doing with it; the standby goes on in another one. */
  function watch(wc) {
    if (!wc || windows.has(wc) || typeof wc.on !== 'function') return; windows.add(wc);
    const gone = (forGood) => { closed(wc); if (forGood) windows.delete(wc); const next = [...windows].find((w) => w !== wc && w.usesVoice && isWindow(w)) || null; if (service) service.gone(wc, next); };
    wc.on('destroyed', () => gone(true)); wc.on('render-process-gone', () => gone(false)); wc.on('did-start-navigation', (e, _url, inPage, main) => { const d = e && typeof e.isMainFrame === 'boolean' ? { inPage: e.isSameDocument, main: e.isMainFrame } : { inPage, main }; if (d.main && !d.inPage) gone(false); });
  }

  const ops = {
    /** What the window does with its settings: `wake` keeps a microphone open, so only the app's own page may ask. */
    use: (p, wc) => { if (wc) wc.usesVoice = true; wanted = { settings: p, at: wc }; if (!service && !p.wake) return { ok: true, idle: true }; return the().use(p, wc); },
    info: () => ({ ok: true, ...the().info() }),
    dictate: (p, wc) => the().dictate(p, wc), finish: (p) => (service ? service.finish(p) : { ok: false }),
    talk: (p, wc) => the().talk(wc), endTalk: () => (service ? service.endTalk() : { ok: true }), next: () => (service ? service.next() : { ok: true }),
    warm: () => the().warm(), say: (p, wc) => the().say(p, wc), over: (p) => { if (!service) return { ok: true, reading: '' }; service.over(p); return { ok: true, ...service.now() }; }, hush: () => (service ? service.hush() : { ok: true, stopped: false }), spoken: (p) => (service ? service.spoken({ n: p.n }) : { ok: true }),
    micClosed: (p, wc) => { closed(wc); return { ok: true }; }, micFailed: (p, wc) => { if (service) service.micFailed(p.error, wc); return { ok: true }; }, devices: () => { if (service) service.reopen(); return { ok: true }; },
    ear: (p, wc) => the().ear(!!p.on, wc),
    once: async (p) => { const s = p.samples; if (!(s instanceof Float32Array) || s.length < 1600 || s.length > 16000 * 300) return { ok: false }; const v = the(); return await v.here() ? { ok: true, text: await v.once(s, p.lang) } : { ok: false, none: true }; },
    get: async (p, wc) => { const id = String(p.id || ''); const r = await the().get(id, (part) => emit({ kind: 'get', id, part }, wc)); return r; }, stopGet: () => (service ? service.stopGet() : { ok: true }),
    drop: (p) => the().drop(String(p.id || '')),
  };
  ipcMain.handle('autobot:voice', async (e, payload) => {
    if (!trusted(e)) return { ok: false, error: 'Voice is for Akron\'s own window.' };
    const p = payload && typeof payload === 'object' ? payload : {}; const wc = (e && e.sender) || null;
    try { if (!Object.prototype.hasOwnProperty.call(ops, p.op)) return { ok: false, error: `Unknown voice action "${p.op}".` }; watch(wc); return (await ops[p.op](p, wc)) || { ok: true }; } catch (x) { return err(x); }
  });
  if (typeof ipcMain.on === 'function') ipcMain.on('autobot:voiceSound', (e, samples) => { if (service && trusted(e)) service.hear(samples, e.sender); });
  if (app && typeof app.on === 'function') app.on('will-quit', () => { if (service) service.close(); });

  return {
    /** SwoopDive's own words, said with the same voice, one after the other with everything else. */
    speaker: { speak: (text) => { const wc = [...windows].find(isWindow); return wc ? the().readOut(text, { to: wc }) : Promise.resolve({ ok: false }); }, stop: () => { if (service) service.hush(); } },
    service: () => service,
  };
}
module.exports = { register };
