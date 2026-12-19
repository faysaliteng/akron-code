'use strict';
/**
 * Deepdive (phase 1 prototype) IPC: accessibility-tree views with element ids, and
 * actions on those ids. Behind the `deepdive` feature flag (features.json, off by
 * default); macOS only in this phase. Every look needs the Computer Use *access* grant
 * and every action the *full control* grant, through the same "Allow Computer Use?"
 * card as the rest of Computer Use (bridge-approval.ensureComputerGrant), so Deepdive
 * never widens what the owner already allowed. Looks and actions go to the Deepdive
 * journal (electron/deepdive/journal.js).
 *
 * Registered from ipc/ipc-desktop-skills.js (no change to electron/main.js).
 */
const { createDeepdive } = require('../deepdive/grounding');
const { createJournal } = require('../deepdive/journal');

function register({ ipcMain, computer, computeruse, pendingComputerUseRef, broadcast, store, createNative, journalDir, platform = process.platform } = {}) {
  const send = (evt) => { try { broadcast && broadcast(evt); } catch (_) {} };
  const flagOn = () => { try { return !!store.getFeatures().deepdive; } catch (_) { return false; } };
  const autoApprove = () => { try { return !!store.getFeatures().autoApproveAgentTools; } catch (_) { return false; } };
  const journal = createJournal(journalDir ? { dir: journalDir } : {});
  let dd = null;
  let native = null;
  function engine() {
    if (dd) return dd;
    native = typeof createNative === 'function' ? createNative() : require('../deepdive/native-mac').createMacNative();
    dd = createDeepdive({ native, journal });
    return dd;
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
        return { ok: true, enabled: flagOn(), platform, supported: platform === 'darwin', helper, engine: dd ? dd.status() : null, journal: journal.file };
      }
      if (!flagOn()) return { ok: false, code: 'off', error: 'Deepdive is switched off (features.json: "deepdive": true).' };
      if (platform !== 'darwin') return { ok: false, code: 'platform', error: 'Deepdive phase 1 runs on macOS only (Windows UIA and Linux AT-SPI are phase 3).' };
      if (op === 'see') {
        if (!(await grant('computer_ax_find', p))) return { ok: false, code: 'denied', error: 'Deepdive needs Computer Use access. You did not allow it.' };
        const r = await engine().see(p);
        const s = r.snapshot;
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
      return { ok: false, code: 'unknown_op', error: `Unknown Deepdive action "${op}".` };
    } catch (e) { return err(e); }
  });

  return { engine, journal };
}

module.exports = { register };
