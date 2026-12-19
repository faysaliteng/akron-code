'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// See → act → check in the runtime (electron/computer-verify.js): every acting
// Computer Use call is compared before/after, retried once when nothing changed,
// and the tool result says "no visible change". All samples here are fakes.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../electron/computer-verify');

const thumb = (fill = 0, edits = []) => {
  const width = 40, height = 24;
  const gray = new Uint8Array(width * height).fill(fill);
  for (const [x, y, w, h, v] of edits) for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) gray[yy * width + xx] = v;
  return { width, height, gray, originX: 0, originY: 0, ptsPerPx: 10 }; // 400 × 240 pt screen
};
const ax = (o = {}) => ({ front: { bundleId: 'com.apple.TextEdit' }, window: 'Untitled', windows: 1, focused: { role: 'AXTextArea', title: '', valueHash: 'a1', valueLen: 3 }, ...o });

test('accessibility reasons: focus, window, field value, selection', () => {
  assert.deepStrictEqual(V.axReasons(ax(), ax()), []);
  assert.deepStrictEqual(V.axReasons(ax(), ax({ window: 'Saved' })), ['window title']);
  assert.deepStrictEqual(V.axReasons(ax(), ax({ focused: { role: 'AXTextArea', title: '', valueHash: 'b2', valueLen: 4 } })), ['field value']);
  assert.deepStrictEqual(V.axReasons(ax(), ax({ front: { bundleId: 'com.apple.finder' } })), ['front app']);
  assert.deepStrictEqual(V.axReasons(ax(), ax({ selection: [0, 3] })), ['selection']);
  assert.strictEqual(V.axReasons(null, ax()), null, 'no signal: not comparable');
});

test('thumbnail diff: a caret blink is not a change, a redrawn area near the target is', () => {
  const base = thumb(200);
  const caret = thumb(200, [[10, 10, 1, 3, 0]]); // one thin dark line
  const redraw = thumb(200, [[8, 8, 10, 6, 40]]);
  assert.strictEqual(V.thumbDiff(base, caret, { point: { x: 100, y: 100 } }).regionChanged, false);
  assert.strictEqual(V.thumbDiff(base, redraw, { point: { x: 100, y: 100 } }).regionChanged, true);
  assert.ok(V.thumbDiff(base, redraw).globalFraction > 0.015, 'no point: the whole-screen fraction decides');
  assert.deepStrictEqual(V.thumbDiff(base, thumb(200), { point: { x: 100, y: 100 } }), { regionChanged: false, globalFraction: 0 }, 'identical frames: no change');
  assert.strictEqual(V.thumbDiff(base, { ...base, width: 41 }), null, 'different sizes are not comparable');
});

test("Akron's own windows are masked: its streaming chat never counts as the screen changing", () => {
  const before = { thumb: thumb(200), masks: [{ x: 0, y: 0, width: 200, height: 240 }] };
  const chatMoved = { thumb: thumb(200, [[0, 0, 18, 24, 30]]), masks: before.masks };
  assert.deepStrictEqual(V.diffSamples(before, chatMoved, { point: { x: 350, y: 120 } }), { comparable: true, changed: false, reasons: [] });
  assert.strictEqual(V.diffSamples(before, chatMoved, { point: { x: 60, y: 60 } }).changed, true, 'unless the action was aimed inside Akron');
});

test('typing is retried only when the focused field provably did not change', () => {
  assert.strictEqual(V.canRetry('click', null, null), true);
  assert.strictEqual(V.canRetry('type', { ax: ax() }, { ax: ax() }), true);
  assert.strictEqual(V.canRetry('type', { thumb: thumb() }, { thumb: thumb() }), false, 'no field value to compare: typing twice could double the text');
});

function scripted(samples) {
  let i = 0;
  return async () => samples[Math.min(i++, samples.length - 1)];
}
const noWait = async () => {};

test('a change right after the action is reported, with no retry', async () => {
  let acts = 0;
  const r = await V.actAndCheck({ kind: 'click', act: async () => { acts++; return { x: 1, y: 1 }; }, sample: scripted([{ ax: ax() }, { ax: ax({ window: 'Other' }) }]), wait: noWait });
  assert.strictEqual(acts, 1);
  assert.deepStrictEqual(r.check, { status: 'changed', reasons: ['window title'] });
  assert.match(V.formatCheck(r.check), /^Check: the screen changed \(window title\)\.$/);
});

test('a slow app gets a second look before anything is retried', async () => {
  let acts = 0;
  const r = await V.actAndCheck({ kind: 'key', act: async () => { acts++; }, sample: scripted([{ ax: ax() }, { ax: ax() }, { ax: ax({ windows: 2 }) }]), wait: noWait });
  assert.strictEqual(acts, 1);
  assert.strictEqual(r.check.status, 'changed');
});

test('nothing changed: the action is retried once, then the result says NO visible change', async () => {
  let acts = 0;
  const r = await V.actAndCheck({ kind: 'ax_click', act: async () => { acts++; return { n: acts }; }, sample: scripted([{ ax: ax() }]), wait: noWait });
  assert.strictEqual(acts, 2, 'exactly one retry');
  assert.deepStrictEqual(r.check, { status: 'unchanged', retried: true });
  assert.strictEqual(r.result.n, 2);
  assert.match(V.formatCheck(r.check), /NO visible change after this action \(retried once\)/);

  let acts2 = 0;
  const fixed = await V.actAndCheck({ kind: 'click', act: async () => { acts2++; }, sample: scripted([{ ax: ax() }, { ax: ax() }, { ax: ax() }, { ax: ax({ window: 'Done' }) }]), wait: noWait });
  assert.strictEqual(acts2, 2);
  assert.deepStrictEqual(fixed.check, { status: 'changed', reasons: ['window title'], retried: true });
});

test('typing with no readable field is not retried (it could double the text)', async () => {
  let acts = 0;
  const r = await V.actAndCheck({ kind: 'type', act: async () => { acts++; }, sample: scripted([{ thumb: thumb() }]), wait: noWait });
  assert.strictEqual(acts, 1);
  assert.deepStrictEqual(r.check, { status: 'unchanged', retried: false });
});

test('reads, a switched-off check, and failed samples never touch the action', async () => {
  let acts = 0;
  const act = async () => { acts++; return 'ok'; };
  assert.deepStrictEqual(await V.actAndCheck({ kind: 'screenshot', act, sample: scripted([{ ax: ax() }]), wait: noWait }), { result: 'ok', check: { status: 'skipped' } });
  assert.deepStrictEqual(await V.actAndCheck({ kind: 'click', act, enabled: false, sample: scripted([{ ax: ax() }]), wait: noWait }), { result: 'ok', check: { status: 'skipped' } });
  assert.deepStrictEqual(await V.actAndCheck({ kind: 'click', act, sample: async () => { throw new Error('no screen'); }, wait: noWait }), { result: 'ok', check: { status: 'unknown' } });
  assert.deepStrictEqual(await V.actAndCheck({ kind: 'click', act, sample: scripted([{}, {}]), wait: noWait }), { result: 'ok', check: { status: 'unknown' } }, 'nothing comparable');
  assert.strictEqual(acts, 4);
  assert.strictEqual(V.formatCheck({ status: 'unknown' }), '');
  await assert.rejects(V.actAndCheck({ kind: 'click', act: async () => { throw new Error('Accessibility permission missing'); }, sample: scripted([{ ax: ax() }]), wait: noWait }), /Accessibility permission missing/, "the action's own error is unchanged");
});

test('on by default; the feature switch or AKRON_CU_VERIFY=0 turns it off', () => {
  assert.strictEqual(V.verifyEnabled({ features: {}, env: {} }), true);
  assert.strictEqual(V.verifyEnabled({ features: { computerUseVerify: false }, env: {} }), false);
  assert.strictEqual(V.verifyEnabled({ features: { computerUseVerify: true }, env: { AKRON_CU_VERIFY: '0' } }), false);
  assert.strictEqual(require('../electron/store').DEFAULT_FEATURES.computerUseVerify, true);
});

test('under node --test the real sampler is never used (no screen reads)', async () => {
  let acts = 0;
  const r = await V.checked({ helperSignal: async () => { throw new Error('must not read'); } }, 'click', async () => { acts++; return {}; });
  assert.strictEqual(acts, 1);
  assert.deepStrictEqual(r.check, { status: 'skipped' });
  assert.strictEqual(r.note, '');
  const withFake = await V.checked({}, 'click', async () => ({ x: 1, y: 1 }), { sample: scripted([{ ax: ax() }, { ax: ax({ window: 'B' }) }]), features: {} });
  assert.match(withFake.note, /Check: the screen changed/);
});

test('the executors report the press path, the check line and ax_find paging', async () => {
  const computer = require('../electron/computer');
  const saved = { axClick: computer.axClick, axFindPage: computer.axFindPage };
  computer.axClick = async () => ({ ok: true, via: 'ax-press', action: 'AXPress', pressed: { role: 'AXButton', title: 'Equals', x: 5, y: 6 }, matches: 1 });
  computer.axFindPage = async () => ({ items: [{ role: 'AXRow', title: 'Row 1' }], truncated: true, nextOffset: 40, timedOut: true });
  try {
    const ex = require('../electron/tools/browser-executors')({ truncate: (s) => s });
    const pressed = await ex.computer_ax_click({ app: 'Calculator', query: 'Equals' });
    assert.match(pressed, /^Pressed AXButton "Equals" through Accessibility \(AXPress\), no pixel click\./);
    computer.axClick = async () => ({ ok: true, via: 'pixel', pressed: { role: 'AXTextField', title: 'Name', x: 5, y: 6 }, matches: 2 });
    assert.match(await ex.computer_ax_click({ app: 'Safari', query: 'Name' }), /Clicked AXTextField "Name" at \(5, 6\) — it offers no press action, so a pixel click — 2 candidates/);
    computer.axClick = async () => ({ ok: true, via: 'uia-invoke', action: 'Invoke', pressed: { role: 'Button', title: 'Save', x: 1, y: 1 }, matches: 1 });
    assert.match(await ex.computer_ax_click({ app: 'notepad', query: 'Save' }), /through UI Automation \(Invoke\)/);
    const found = await ex.computer_ax_find({ app: 'Finder', query: 'row' });
    assert.deepStrictEqual(JSON.parse(found.split('\n(')[0]), [{ role: 'AXRow', title: 'Row 1' }]);
    assert.match(found, /call ax_find again with offset: 40 or a larger budgetMs/);
  } finally { Object.assign(computer, saved); }
});
