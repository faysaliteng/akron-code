'use strict';
require('./helpers/seal');
// SwoopDive phase 1: the accessibility snapshot (swoopdive/src/ax-snapshot.js) is pure
// JavaScript over a fixture tree; nothing here touches the screen or the native helper.
const test = require('node:test');
const assert = require('node:assert');
const S = require('../src/ax-snapshot');

// A small Finder-like window: toolbar button, search field (focused), a list with a row whose
// text repeats the row's own title, a disabled button, a password field, a hidden button, text.
function fixture() {
  return {
    snap: 's1', inspected: 12, elapsedMs: 41, app: { name: 'Finder', bundleId: 'com.apple.finder', pid: 321 }, focusedWindow: 'Documents',
    nodes: [
      { i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Documents', x: 100, y: 100, w: 800, h: 600 },
      { i: 1, p: 0, d: 1, role: 'AXGroup', x: 100, y: 100, w: 800, h: 40 },
      { i: 2, p: 1, d: 2, role: 'AXButton', title: 'Back', x: 110, y: 108, w: 28, h: 28, actions: ['Press'] },
      { i: 3, p: 1, d: 2, role: 'AXTextField', subrole: 'AXSearchField', placeholder: 'Search', x: 600, y: 108, w: 200, h: 24, focused: true, actions: ['Confirm'] },
      { i: 4, p: 0, d: 1, role: 'AXStaticText', value: 'Documents · 3 items', x: 110, y: 150, w: 200, h: 16 },
      { i: 5, p: 0, d: 1, role: 'AXRow', title: 'Budget.xlsx', x: 110, y: 180, w: 780, h: 20, actions: ['Open', 'ShowMenu'] },
      { i: 6, p: 5, d: 2, role: 'AXStaticText', value: 'Budget.xlsx', x: 110, y: 180, w: 200, h: 20 },
      { i: 7, p: 0, d: 1, role: 'AXButton', title: 'Share', x: 700, y: 650, w: 80, h: 30, enabled: false, actions: ['Press'] },
      { i: 8, p: 0, d: 1, role: 'AXSecureTextField', title: 'Password', x: 110, y: 600, w: 300, h: 24, actions: ['Confirm'] },
      { i: 9, p: 0, d: 1, role: 'AXButton', title: 'Hidden', x: 0, y: 0, w: 0, h: 0, actions: ['Press'] },
      { i: 10, p: 0, d: 1, role: 'AXGroup', x: 100, y: 200, w: 800, h: 300 },
      { i: 11, p: 10, d: 2, role: 'AXImage', desc: 'Preview', x: 400, y: 300, w: 200, h: 200 },
    ],
  };
}

test('markable elements get short ids in reading order; containers, hidden and duplicate nodes are left out', () => {
  const s = S.buildSnapshot(fixture(), { now: 1000 });
  assert.strictEqual(s.snap, 's1');
  assert.strictEqual(s.app.name, 'Finder');
  assert.strictEqual(s.focusedWindow, 'Documents');
  const ids = s.elements.map((e) => `${e.id}:${e.kind}:${e.label || e.value}`);
  assert.deepStrictEqual(ids, [
    'e1:button:Back',
    'e2:search field:Search',
    'e3:text:Documents · 3 items',
    'e4:row:Budget.xlsx',
    'e5:password field:Password',
    'e6:button:Share',
  ], 'top-to-bottom bands then left-to-right; the window, groups, the image without a press action, the 0×0 button and the row\'s duplicate text are out');
  assert.strictEqual(s.resolve('E2').focused, true, 'ids resolve case-insensitively and carry focus');
  assert.strictEqual(s.resolve('e6').enabled, false);
  assert.strictEqual(s.resolve('e5').secure, true, 'a secure field is marked so grounding never fills it');
  assert.strictEqual(s.resolve('e9'), null);
  assert.deepStrictEqual(s.resolve('e1').center, { x: 124, y: 122 });
  assert.strictEqual(s.windows.length, 1);
  assert.strictEqual(s.elements[3].windowIndex, 1, 'elements know their window');
});

test('render: one compact line per element with id, kind, words, frame and state', () => {
  const s = S.buildSnapshot(fixture());
  const text = s.render();
  const lines = text.split('\n');
  assert.strictEqual(lines[0], 'Finder · window "Documents"');
  assert.strictEqual(lines[1], '[e1] button "Back" (110,108 28×28)');
  assert.match(lines[2], /^\[e2\] search field "Search" \(600,108 200×24\) focused$/);
  assert.match(lines[6], /\[e6\] button "Share" .* disabled$/);
  assert.match(lines[5], /\[e5\] password field "Password" .* secure$/);
  assert.ok(!/Hidden/.test(text), 'hidden controls are not shown');
  const noCoords = s.render({ coordinates: false });
  assert.ok(!/\(\d+,\d+ /.test(noCoords), 'coordinates can be left out for a small model');
  const capped = s.render({ maxLines: 2 });
  assert.match(capped, /… 4 more elements/);
});

test('marks: the set-of-marks overlay gets every element\'s id and frame', () => {
  const s = S.buildSnapshot(fixture());
  const marks = s.marks();
  assert.strictEqual(marks.length, 6);
  // Round 21 (hunt 59): marks carry focus and secure, so the HUD's focus and password styles show.
  assert.deepStrictEqual(marks[0], { id: 'e1', x: 110, y: 108, w: 28, h: 28, label: 'Back', focused: false, secure: false });
});

test('maxElements caps the view and says so; a timed-out read is reported', () => {
  const raw = fixture();
  raw.timedOut = true;
  const s = S.buildSnapshot(raw, { maxElements: 10 });
  assert.strictEqual(s.elements.length, 6, 'the floor is 10 so nothing is dropped here');
  assert.match(s.render(), /time budget/);
  const many = { snap: 's2', app: { name: 'X' }, nodes: Array.from({ length: 40 }, (_, i) => ({ i, p: -1, d: 0, role: 'AXButton', title: `B${i}`, x: 10, y: 10 + i * 30, w: 50, h: 20, actions: ['Press'] })) };
  const s2 = S.buildSnapshot(many, { maxElements: 10 });
  assert.strictEqual(s2.elements.length, 10);
  assert.strictEqual(s2.stats.truncated, true);
  assert.match(s2.render(), /more elements exist/);
});

test('fingerprint ignores position; rematch picks the nearest twin; diff reports added, removed and changed', () => {
  const a = S.buildSnapshot(fixture(), { now: 1 });
  const moved = fixture();
  moved.snap = 's2';
  moved.nodes[2].x = 130; // Back moved 20 px
  moved.nodes[3].focused = false; moved.nodes[3].value = 'bud'; // typed into search, focus elsewhere
  moved.nodes.splice(7, 1); // Share gone
  moved.nodes.push({ i: 12, p: 0, d: 1, role: 'AXButton', title: 'Back', x: 500, y: 108, w: 28, h: 28, actions: ['Press'] }); // a second Back, far away
  moved.nodes.push({ i: 13, p: 0, d: 1, role: 'AXButton', title: 'Done', x: 700, y: 650, w: 80, h: 30, actions: ['Press'] });
  const b = S.buildSnapshot(moved, { now: 2 });
  const back = a.resolve('e1');
  const m = S.rematch(back, b);
  assert.strictEqual(m.frame.x, 130, 'the nearer of two "Back" buttons is the same control');
  assert.strictEqual(S.rematch(a.resolve('e6'), b), null, 'a control that is gone has no match');
  const d = S.diffSnapshots(a, b);
  assert.deepStrictEqual(d.added.map((e) => e.label).sort(), ['Back', 'Done']);
  assert.deepStrictEqual(d.removed.map((e) => e.label), ['Share']);
  assert.strictEqual(d.changed.length, 1);
  assert.strictEqual(d.changed[0].after.value, 'bud');
  assert.strictEqual(d.any, true);
  assert.strictEqual(S.diffSnapshots(a, a).any, false);
});

test('two windows: the focused window\'s elements come first; auto identifiers are not labels', () => {
  const raw = fixture();
  raw.focusedWindow = 'Second';
  raw.nodes.push({ i: 20, p: -1, d: 0, role: 'AXWindow', title: 'Second', x: 50, y: 50, w: 300, h: 300 });
  raw.nodes.push({ i: 21, p: 20, d: 1, role: 'AXButton', title: 'OK', x: 60, y: 60, w: 40, h: 20, actions: ['Press'] });
  raw.nodes.push({ i: 22, p: 20, d: 1, role: 'AXTextField', subrole: 'AXSearchField', ident: '_NS:122', x: 60, y: 90, w: 140, h: 20, actions: ['Confirm'] });
  const s = S.buildSnapshot(raw);
  assert.strictEqual(s.windows.length, 2);
  assert.deepStrictEqual(s.elements.slice(0, 2).map((e) => `${e.id}:${e.label}:w${e.windowIndex}`), ['e1:OK:w2', 'e2::w2'], 'the focused (second) window leads even though the first window\'s "Back" is higher on screen');
  assert.strictEqual(s.elements[2].label, 'Back');
  assert.match(s.render(), /\[e2\] search field \(60,90 140×20\) w2/, 'no "_NS:122" label');
  assert.strictEqual(S.fingerprint(raw.nodes[14]).includes('_ns:122'), true, 'the identifier still counts for identity across views');
});

test('roleWord turns AX roles into plain words', () => {
  assert.strictEqual(S.roleWord('AXPopUpButton'), 'pop-up');
  assert.strictEqual(S.roleWord('AXTextField', 'AXSearchField'), 'search field');
  assert.strictEqual(S.roleWord('AXDisclosureTriangle'), 'disclosure');
  assert.strictEqual(S.roleWord('AXSomethingNew'), 'something new');
  assert.strictEqual(S.roleWord(''), 'element');
});

test('a program that hangs is named as such to the AI, with its window and nothing invented in it', () => {
  const { screenWords } = require('../src/screen-words'); const raw = { snap: 'w1', silent: true, focusKnown: false, focusedWindow: 'Books', app: { name: 'Books', pid: 7 }, nodes: [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Books', x: 10, y: 10, w: 400, h: 300 }] };
  const s = S.buildSnapshot(raw, {}); assert.equal(s.silent, true); assert.match(S.renderSnapshot(s), /Books.*it does not answer: it hangs/);
  assert.match(screenWords({ snapshot: s, frame: { width: 800, height: 600, scale: 1 } }).text, /In front: Books, window "Books", from 10,10 to 410,310\. It does not answer: this program hangs\./);
  const well = S.buildSnapshot({ ...raw, silent: undefined }, {}); assert.ok(!('silent' in well)); assert.doesNotMatch(S.renderSnapshot(well), /hangs/);
});

test('snapshot: a password field that is scrolled out of view is known by its name, and nothing of what is in it is told', () => {
  const raw = { snap: 's2', app: { name: 'Fake', pid: 7 }, focusedWindow: 'Checkout', nodes: [
    { i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Checkout', x: 0, y: 0, w: 800, h: 600 },
    { i: 1, p: 0, d: 1, role: 'AXScrollArea', x: 0, y: 80, w: 800, h: 520 },
    { i: 2, p: 1, d: 2, role: 'AXTextField', title: 'Name', x: 20, y: 100, w: 300, h: 30 },
    { i: 3, p: 1, d: 2, role: 'AXTextField', subrole: 'AXSecureTextField', title: 'Security code', value: '739', x: 20, y: 900, w: 300, h: 30 },
    { i: 4, p: 1, d: 2, role: 'AXTextField', subrole: 'AXSecureTextField', value: '8264', x: 20, y: 950, w: 300, h: 30 },
  ] };
  raw.nodes.push({ i: 5, p: 1, d: 2, role: 'AXStaticText', value: 'Expiry date', title: 'Expiry date', x: 20, y: 800, w: 90, h: 20 }, { i: 6, p: 1, d: 2, role: 'AXTextField', title: 'Expiry date', x: 20, y: 830, w: 300, h: 30 });
  const snap = S.buildSnapshot(raw, { now: 1000 }); assert.deepStrictEqual(snap.away.map((e) => `${e.kind}: ${e.label}`), ['password field: Security code', 'text: Expiry date', 'field: Expiry date'], 'a field is told apart from its caption'); assert.ok(!/739|8264/.test(JSON.stringify(snap)));
});

test('snapshot: a text that is being written is told whole, of a very long one the beginning and the end; an address, a password and a card never', () => {
  const draft = `${'Today we walked around the lake and back again. '.repeat(6)}The last words.`; const long = `First words. ${'And so it goes on and on. '.repeat(80)}The very last words.`; const at = (i, role, title, value, more = {}) => ({ i, p: 0, d: 1, role, title, value, x: 20, y: 20 + i * 60, w: 400, h: 50, ...more });
  const snap = S.buildSnapshot({ snap: 's3', app: { name: 'Fake', pid: 7 }, focusedWindow: 'Post', nodes: [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Post', x: 0, y: 0, w: 800, h: 700 }, at(1, 'AXTextArea', 'Post text', draft), at(2, 'AXTextField', 'Title', long), at(3, 'AXTextField', 'Address', `https://example.org/${'a'.repeat(200)}`), at(4, 'AXTextField', 'Password', `${'my secret words '.repeat(9)}`, { subrole: 'AXSecureTextField' }), at(5, 'AXTextField', 'Name', 'Ada')] }, { now: 1000 });
  const by = (l) => snap.elements.find((e) => e.label === l); assert.strictEqual(by('Post text').written, draft); assert.match(by('Title').written, /^First words\. .* \[…\] .*The very last words\.$/); assert.ok(by('Title').written.length < 920); assert.strictEqual(by('Address').written, undefined); assert.strictEqual(by('Name').written, undefined); assert.ok(!/secret/.test(JSON.stringify(snap)));
});
