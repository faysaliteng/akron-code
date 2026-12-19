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
 *
 * Consent stays what Computer Use already asks: every look needs the *access* grant and every
 * action the *full control* grant (bridge-approval.ensureComputerGrant), then Deepdive adds a
 * per-app grant card and the safety gate's approval card (ipc-confirm). Registered from
 * ipc/ipc-desktop-skills.js (no change to electron/main.js).
 */
const { createDeepdive } = require('../deepdive/grounding');
const { createJournal } = require('../deepdive/journal');
const { createPerceiver } = require('../deepdive/perceive');
const { createGrants } = require('../deepdive/grants');
const gate = require('../deepdive/gate');
const { createLoop } = require('../deepdive/loop');
const { createModel } = require('../deepdive/model');
const { createVoice } = require('../deepdive/voice');

function register({ ipcMain, electron = null, computer, computeruse, pendingComputerUseRef, broadcast, store, createNative, journalDir, grantsFile, platform = process.platform,
  hud = null, confirm = null, audit = null, listAudit = null, model = null, capture = undefined, openApp = undefined, speaker = null } = {}) {
  const send = (evt) => { try { broadcast && broadcast(evt); } catch (_) {} };
  const flagOn = () => { try { return !!store.getFeatures().deepdive; } catch (_) { return false; } };
  const autoApprove = () => { try { return !!store.getFeatures().autoApproveAgentTools; } catch (_) { return false; } };
  const journal = createJournal(journalDir ? { dir: journalDir } : {});
  const grants = createGrants(grantsFile ? { file: grantsFile } : {});
  const theHud = hud || (() => { try { return require('../computer-hud'); } catch (_) { return null; } })();
  const theConfirm = confirm || (async ({ lines }) => { try { return await require('../ipc-confirm').confirm(null, { kind: 'deepdive', lines }); } catch (_) { return false; } });
  const theAudit = audit || ((event) => { try { require('../audit-ledger').appendAuditEntry(event); } catch (_) {} });
  const theListAudit = listAudit || ((limit) => { try { return require('../audit-ledger').listAuditEntries({ limit }); } catch (_) { return []; } });
  const voice = createVoice({ globalShortcut: electron && electron.globalShortcut ? electron.globalShortcut : null, broadcast: send, speaker });

  let dd = null;
  let native = null;
  let loop = null;
  function engine() {
    if (dd) return dd;
    native = typeof createNative === 'function' ? createNative() : require('../deepdive/native-mac').createMacNative();
    dd = createDeepdive({ native, journal });
    return dd;
  }
  // The same provider a chat turn, the CLI and the daemon use (saved provider, else the first
  // signed-in account or local model), with its keys resolved. Nothing Deepdive-specific to set up.
  async function getProvider() {
    try {
      const rt = await require('../provider-hydrate').resolveRuntimeForTurn({});
      return rt && rt.provider && require('../provider-hydrate').isUsableProviderNode(rt.provider) ? rt.provider : null;
    } catch (_) { return null; }
  }
  function theCapture() {
    if (capture === null) return null;
    if (typeof capture === 'function') return capture;
    if (!computer || typeof computer.screenshot !== 'function') return null;
    return async () => {
      const shot = await computer.screenshot({});
      return { png: Buffer.from(shot.b64, 'base64'), width: shot.width, height: shot.height, originX: shot.originX, originY: shot.originY, nativeScale: shot.nativeScale || 1 };
    };
  }
  function theOpenApp() {
    if (openApp === null) return null;
    if (typeof openApp === 'function') return openApp;
    return computer && typeof computer.openApp === 'function' ? (name) => computer.openApp(name) : null;
  }
  function getLoop() {
    if (loop) return loop;
    const eng = engine();
    const perceiver = createPerceiver({ engine: eng, capture: theCapture() });
    const mdl = model || createModel({ getProvider });
    loop = createLoop({
      engine: eng, perceiver, native, plan: mdl.plan, gate, grants,
      confirm: (o) => theConfirm({ ...o, title: 'Deepdive asks' }),
      requestGrant: ({ app, tier }) => theConfirm({ title: 'Deepdive', lines: [`Let Deepdive work in ${app.name || app.bundleId || 'this app'}?`, `It will click and type in that app only (${tier === 'full' ? 'full control' : 'read only'}), with the pointer left to you in background mode.`, 'This grant lasts for this session.'] }),
      hud: {
        label: (t) => { if (theHud && theHud.showAction) theHud.showAction({ label: String(t || 'Deepdive').slice(0, 60) }).catch(() => {}); },
        marks: (m, hit) => { if (theHud && theHud.showMarks) theHud.showMarks({ marks: m, hitId: hit }).catch(() => {}); },
        clear: () => { if (theHud && theHud.clearMarks) theHud.clearMarks(); },
      },
      audit: theAudit, journal, openApp: theOpenApp(), emit: send,
    });
    if (theHud && typeof theHud.onStop === 'function') theHud.onStop(() => { try { loop.stop('hud'); } catch (_) {} });
    return loop;
  }
  const grant = (tool, args) => {
    if (!computeruse || !computer) return Promise.resolve(true); // a test harness without the consent state machine
    return require('../bridge-approval').ensureComputerGrant({ computeruse, computer, pendingComputerUseRef, send, autoApprove }, tool, args || {});
  };
  const err = (e) => ({ ok: false, code: (e && e.code) || 'error', error: String((e && e.message) || e) });

  ipcMain.handle('autobot:deepdive', async (_e, op, payload) => {
    const p = payload && typeof payload === 'object' ? payload : {};
    try {
      if (op === 'status') {
        let helper = null;
        try { helper = dd && native && native.status ? native.status() : null; } catch (_) {}
        return { ok: true, enabled: flagOn(), platform, supported: platform === 'darwin', helper, engine: dd ? dd.status() : null, loop: loop ? loop.status() : { running: false }, voice: voice.status(), grants: grants.list(), journal: journal.file };
      }
      if (!flagOn()) return { ok: false, code: 'off', error: 'Deepdive is switched off (Settings → Features → Deepdive).' };
      if (op === 'voice') {
        if (p.action === 'ptt-on') return { ok: true, ...voice.enablePtt(p.accelerator) };
        if (p.action === 'ptt-off') { voice.disablePtt(); return { ok: true, ...voice.status() }; }
        if (p.action === 'listening') { voice.setListening(!!p.on); return { ok: true, ...voice.status() }; }
        if (p.action === 'speak') return { ok: true, ...(await voice.speak(p.text)) };
        return { ok: false, code: 'unknown_op', error: `Unknown voice action "${p.action}".` };
      }
      if (op === 'grants') {
        if (!p.action || p.action === 'list') return { ok: true, grants: grants.list() };
        if (p.action === 'grant') return { ok: true, grant: grants.grant(p.app, p.tier || 'full', { remember: !!p.remember }) };
        if (p.action === 'revoke') { grants.revoke(p.app); theAudit({ actor: 'deepdive', action: 'grant', decision: 'revoked', detail: { app: String(typeof p.app === 'string' ? p.app : (p.app && p.app.name) || '') } }); return { ok: true, grants: grants.list() }; }
        if (p.action === 'clearSession') { grants.clearSession(); return { ok: true, grants: grants.list() }; }
        return { ok: false, code: 'unknown_op', error: `Unknown grants action "${p.action}".` };
      }
      if (op === 'audit') {
        const limit = Math.min(500, Number(p.limit) || 50);
        const all = theListAudit(Math.max(limit * 4, 200));
        return { ok: true, entries: all.filter((r) => r && r.event && r.event.actor === 'deepdive').slice(-limit) };
      }
      if (platform !== 'darwin') return { ok: false, code: 'platform', error: 'Deepdive runs on macOS in this phase (Windows UIA and Linux AT-SPI are the next phase).' };
      if (op === 'see') {
        if (!(await grant('computer_ax_find', p))) return { ok: false, code: 'denied', error: 'Deepdive needs Computer Use access. You did not allow it.' };
        const r = await engine().see(p);
        const s = r.snapshot;
        if (p.marks !== false && theHud && theHud.showMarks) theHud.showMarks({ marks: r.marks, label: 'Deepdive view' }).catch(() => {});
        return { ok: true, snap: s.snap, app: s.app, focusedWindow: s.focusedWindow, windows: s.windows, text: r.text, marks: r.marks, stats: s.stats,
          elements: s.elements.map((e) => ({ id: e.id, kind: e.kind, label: e.label, value: e.value, frame: e.frame, enabled: e.enabled, focused: e.focused, secure: e.secure })),
          changed: r.diff ? { any: r.diff.any, added: r.diff.added.length, removed: r.diff.removed.length, changed: r.diff.changed.length, focusMoved: r.diff.focusMoved } : null };
      }
      if (op === 'act') {
        const tool = p.button === 'right' ? 'computer_click' : 'computer_ax_click';
        if (!(await grant(tool, { button: p.button }))) return { ok: false, code: 'denied', error: 'Deepdive needs Computer Use full control. You did not allow it.' };
        return await engine().act(p.id, p);
      }
      if (op === 'journal') return { ok: true, file: journal.file, entries: journal.tail(Math.min(500, Number(p.limit) || 100)) };
      if (op === 'run') {
        if (!(await grant('computer_ax_click', {}))) return { ok: false, code: 'denied', error: 'Deepdive needs Computer Use full control. You did not allow it.' };
        const lp = getLoop();
        if (lp.status().running) return { ok: false, code: 'busy', error: 'Deepdive is already running. Stop it first.' };
        // The run outlives this IPC call: the renderer follows `deepdive` events and `status`.
        const started = lp.run({ task: p.task, app: p.app || '', mode: p.mode || 'background', maxTurns: Math.min(60, Number(p.maxTurns) || 20), withImage: !!p.withImage });
        started.catch(() => {});
        await new Promise((r) => setTimeout(r, 30));
        return { ok: true, ...lp.status() };
      }
      if (op === 'stop') { const lp = getLoop(); return { ok: true, stopped: lp.stop(p.reason || 'user'), ...lp.status() }; }
      if (op === 'resume') { const lp = getLoop(); return { ok: true, resumed: lp.resume(), ...lp.status() }; }
      return { ok: false, code: 'unknown_op', error: `Unknown Deepdive action "${op}".` };
    } catch (e) { return err(e); }
  });

  return { engine, journal, grants, voice, getLoop };
}

module.exports = { register };
