'use strict';
require('./helpers/seal-home');
// Deepdive phase 1: grounding (electron/deepdive/grounding.js) against a fake native layer.
// Stale ids are re-checked, rebuilt controls re-matched by fingerprint, and a control
// with no accessibility action gets a pixel click at its centre. No real screen here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDeepdive } = require('../electron/deepdive/grounding');
const { createJournal } = require('../electron/deepdive/journal');

function nodes(over = {}) {
  return [
    { i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Untitled', x: 0, y: 0, w: 600, h: 400 },
    { i: 1, p: 0, d: 1, role: 'AXButton', title: 'Save', x: 400, y: 300, w: 120, h: 30, actions: ['Press'], ...(over.save || {}) },
    { i: 2, p: 0, d: 1, role: 'AXTextField', title: 'Name', x: 20, y: 20, w: 300, h: 24, actions: ['Confirm'], ...(over.name || {}) },
    { i: 3, p: 0, d: 1, role: 'AXImage', desc: 'Logo', x: 20, y: 60, w: 64, h: 64, actions: ['Press'] },
    { i: 4, p: 0, d: 1, role: 'AXButton', title: 'Delete', x: 20, y: 300, w: 120, h: 30, enabled: false, actions: ['Press'] },
    { i: 5, p: 0, d: 1, role: 'AXSecureTextField', title: 'Password', x: 20, y: 100, w: 300, h: 24, actions: ['Confirm'] },
    { i: 6, p: 0, d: 1, role: 'AXCell', title: 'Row A', x: 20, y: 140, w: 300, h: 24 }, // no press action at all
  ];
}

/** A fake native layer whose answers a test scripts; it logs every call. */
function fakeNative(script = {}) {
  const calls = [];
  let snapN = 0;
  const trees = script.trees || [nodes()];
  return {
    calls,
    tree: async (args) => { calls.push(['tree', args]); const n = trees[Math.min(snapN, trees.length - 1)]; snapN++; return { snap: `s${snapN}`, nodes: n, app: { name: args.app || 'TextEdit', pid: 7 }, focusedWindow: 'Untitled', inspected: n.length, elapsedMs: 5 }; },
    node: async (args) => { calls.push(['node', args]); if (script.node) return script.node(args); return { ok: true, via: args.action === 'refresh' ? undefined : 'ax-action', action: args.action === 'press' ? 'AXPress' : args.action, node: nodes()[args.index] }; },
    clickAt: async (args) => { calls.push(['click', args]); if (script.click) return script.click(args); return { ok: true }; },
  };
}

test('see returns the rendered view, marks and ids; act presses through accessibility', async () => {
  const native = fakeNative();
  let t = 1000;
  const dd = createDeepdive({ native, now: () => t });
  assert.strictEqual(dd.status().hasSnapshot, false);
  const v = await dd.see({ app: 'TextEdit' });
  assert.match(v.text, /^TextEdit · window "Untitled"\n\[e1\] field "Name"/);
  assert.strictEqual(v.marks.length, 6);
  assert.strictEqual(v.diff, null, 'the first look has nothing to compare with');
  const save = v.snapshot.elements.find((e) => e.label === 'Save');
  const r = await dd.act(save.id);
  assert.strictEqual(r.via, 'ax-action');
  assert.strictEqual(r.action, 'AXPress');
  assert.strictEqual(r.refreshed, false, 'a fresh view is not re-read');
  assert.deepStrictEqual(native.calls.at(-1), ['node', { snap: 's1', index: 1, action: 'press', value: undefined }]);
  assert.strictEqual(dd.status().elements, 6);
});

test('a control with no press action is clicked at its centre; double-click is always pixels; allowPixel false refuses', async () => {
  const native = fakeNative({ node: (a) => { if (a.index === 6) { const e = new Error('no press'); e.code = 'no_action'; throw e; } return { ok: true, via: 'ax-action', action: 'AXPress', node: nodes()[a.index] }; } });
  const dd = createDeepdive({ native, now: () => 1 });
  const v = await dd.see();
  const row = v.snapshot.elements.find((e) => e.label === 'Row A');
  const r = await dd.act(row.id);
  assert.strictEqual(r.via, 'pixel');
  assert.deepStrictEqual(native.calls.at(-1), ['click', { x: 170, y: 152, button: 'left', clicks: 1 }]);
  const save = v.snapshot.elements.find((e) => e.label === 'Save');
  const d = await dd.act(save.id, { double: true });
  assert.strictEqual(d.action, 'double-click');
  assert.strictEqual(native.calls.at(-1)[1].clicks, 2);
  const rc = await dd.act(save.id, { action: 'click', button: 'right' });
  assert.strictEqual(rc.action, 'right-click');
  await assert.rejects(dd.act(row.id, { allowPixel: false }), (e) => e.code === 'no_action');
  // Round 21 (hunt 59): a context menu the element does not offer through AX is a right-click at its centre
  // (it was refused, and the loop's `right` sent a left press instead).
  const menu = await dd.act(row.id, { action: 'showMenu' });
  assert.strictEqual(menu.action, 'right-click');
  assert.strictEqual(native.calls.at(-1)[1].button, 'right');
  await assert.rejects(dd.act(row.id, { action: 'increment' }), (e) => e.code === 'no_action', 'only press and showMenu fall back to pixels');
});

test('a stale id is re-read first: same control → act with its new frame; rebuilt → new view and fingerprint re-match; gone → error', async () => {
  // Save moved 50 px right after the view was taken.
  const movedSave = { ...nodes()[1], x: 450 };
  let gone = false;
  const native = fakeNative({
    trees: [nodes(), nodes({ save: { x: 450 } }), nodes().filter((n) => n.title !== 'Save')],
    node: (a) => {
      if (a.action === 'refresh') { if (gone) { const e = new Error('gone'); e.code = 'snap_gone'; throw e; } return { ok: true, node: a.index === 1 ? movedSave : nodes()[a.index] }; }
      return { ok: true, via: 'ax-action', action: 'AXPress', node: nodes()[a.index] };
    },
  });
  let t = 0;
  const dd = createDeepdive({ native, now: () => t, staleMs: 1000 });
  const v = await dd.see();
  const save = v.snapshot.elements.find((e) => e.label === 'Save');
  t = 5000;
  const r = await dd.act(save.id);
  assert.strictEqual(r.refreshed, true);
  assert.strictEqual(r.rematched, false);
  assert.deepStrictEqual(r.point, { x: 510, y: 315 }, 'the refreshed frame is used');
  // Now the helper dropped the snapshot: a new view is taken and Save is matched again by its words.
  gone = true;
  t = 10000;
  const r2 = await dd.act(save.id);
  assert.strictEqual(r2.rematched, true);
  assert.strictEqual(r2.snap, 's2');
  assert.strictEqual(r2.point.x, 510);
  // The third tree has no Save at all.
  t = 20000;
  const e3 = v.snapshot.resolve(save.id); // the old element id is still what the model would say
  assert.ok(e3);
  await assert.rejects(dd.act('e' + dd.last().elements.find((e) => e.label === 'Save').id.slice(1)), (e) => e.code === 'gone' && /no longer on screen/.test(e.message));
});

test('guards: unknown id, nothing seen, disabled control, secret field', async () => {
  const native = fakeNative();
  const dd = createDeepdive({ native, now: () => 1 });
  await assert.rejects(dd.act('e1'), (e) => e.code === 'no_snapshot');
  const v = await dd.see();
  await assert.rejects(dd.act('e99'), (e) => e.code === 'unknown_id' && /e1…e6/.test(e.message));
  const del = v.snapshot.elements.find((e) => e.label === 'Delete');
  await assert.rejects(dd.act(del.id), (e) => e.code === 'disabled');
  const pw = v.snapshot.elements.find((e) => e.label === 'Password');
  await assert.rejects(dd.act(pw.id, { action: 'setValue', value: 'hunter2' }), (e) => e.code === 'secure_field');
  const ok = await dd.act(pw.id, { action: 'focus' });
  assert.strictEqual(ok.via, 'ax-action', 'focusing a password field for the user is fine');
  assert.ok(!native.calls.some((c) => JSON.stringify(c).includes('hunter2')), 'the secret never reached the native layer');
});

test('the journal records looks and actions under AUTOBOT_HOME, never typed text', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepdive-journal-'));
  const journal = createJournal({ dir });
  const native = fakeNative();
  const dd = createDeepdive({ native, now: () => 42, journal });
  const v = await dd.see({ app: 'TextEdit' });
  const name = v.snapshot.elements.find((e) => e.label === 'Name');
  await dd.act(name.id, { action: 'setValue', value: 'Quarterly report' });
  const entries = journal.tail();
  assert.strictEqual(entries.length, 2);
  assert.strictEqual(entries[0].kind, 'see');
  assert.strictEqual(entries[0].app, 'TextEdit');
  assert.strictEqual(entries[1].kind, 'act');
  assert.strictEqual(entries[1].valueLen, 16);
  assert.ok(!fs.readFileSync(journal.file, 'utf8').includes('Quarterly'), 'typed text is not journaled');
  assert.strictEqual((fs.statSync(journal.file).mode & 0o777), 0o600);
  const { defaultDir } = require('../electron/deepdive/journal');
  assert.ok(defaultDir().startsWith(process.env.AUTOBOT_HOME), 'the default journal lives in the sealed AUTOBOT_HOME under tests');
  fs.rmSync(dir, { recursive: true, force: true });
});
