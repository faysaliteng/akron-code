'use strict';
/** What lies in a window behind, at the very same place, hides nothing in the window in front; and a page on Windows is a page. */
const test = require('node:test'); const assert = require('node:assert'); const { screenWords } = require('../src/screen-words'); const { wanted } = require('../src/icons'); const { normalizeTree, winRole } = require('../src/native');
const frame = { width: 1200, height: 800, scale: 1, originX: 0, originY: 0 }; const dark = { x: 540, y: 332, w: 46, h: 46, fill: 0.98, color: [28, 104, 45] }; const light = { x: 490, y: 332, w: 46, h: 46, fill: 0.98, color: [101, 150, 101] };
const el = (kind, label, x, y, w, h, windowIndex, more = {}) => ({ id: `${kind}${label}${x}`, kind, label, frame: { x, y, w, h }, center: { x: x + w / 2, y: y + h / 2 }, windowIndex, enabled: true, ...more });
const snap = (elements, windows = []) => ({ app: { name: 'Safari', pid: 1 }, focusedWindow: 'Test row', windowFrame: { x: 0, y: 30, w: 1200, h: 770 }, windows, elements });
const told = (s) => screenWords({ snapshot: s, shapes: [dark, light], frame, browser: true }).text;

test('in front: a button of a window behind hides no shape of the page', () => {
  const page = [el('web area', 'Test row', 0, 120, 1200, 680, 5), el('text', 'Task 22 of 30', 500, 130, 120, 20, 5)]; const behind = [el('button', 'Browse Extensions', 549, 344, 162, 30, 9), el('image', '', 495, 335, 30, 30, 9)];
  const t = told(snap([...page, ...behind])); assert.match(t, /dark green box 46x46 563,355/); assert.match(t, /\ngreen box 46x46 513,355/);
  assert.doesNotMatch(told(snap([...page, el('button', 'Go', 545, 340, 36, 30, 5)])), /dark green/, 'a button of the page itself is told as that button');
  assert.doesNotMatch(told(snap([...page, el('menu item', 'Copy', 520, 340, 90, 30, 7)], [{ n: 7, popup: true }])), /dark green/, 'an open menu belongs to the window in front');
});

test('in front: icons are looked for in the window in front only', () => {
  const page = [el('web area', 'Test row', 0, 120, 1200, 680, 5), el('button', '', 100, 200, 24, 24, 5)]; const behind = [el('button', '', 300, 400, 24, 24, 9)];
  assert.deepStrictEqual(wanted({ snapshot: snap([...page, ...behind]) }).map((b) => [b.x, b.y]), [[100, 200]]);
});

test('in front: the page of a browser on Windows is a page, the text of an editor is a text', () => {
  const roles = (n) => { const r = normalizeTree({ nodes: [{ i: 1, role: 'Document', focused: true, ...n }], focus: { role: 'Document' } }, winRole); return [r.nodes[0].role, r.nodes[0].nativeRole, r.focus.role]; };
  assert.deepStrictEqual(roles({ url: 'https://shop.example' }), ['AXWebArea', 'Document', 'AXWebArea']); assert.deepStrictEqual(roles({ value: 'http://127.0.0.1:80/x' }), ['AXWebArea', 'Document', 'AXWebArea']); assert.deepStrictEqual(roles({ value: 'edge://settings' }), ['AXWebArea', 'Document', 'AXWebArea']);
  assert.deepStrictEqual(roles({ value: 'Dear all,\nsee https://shop.example' }), ['AXTextArea', 'Document', 'AXTextArea']); assert.deepStrictEqual(roles({ title: 'Text editor' }), ['AXTextArea', 'Document', 'AXTextArea']);
  const t = told(snap([el('text area', 'Test row', 0, 120, 1200, 680, 5, { value: 'file:///C:/x.html' })])); assert.match(t, /dark green box/, 'also where only the address says so');
  assert.doesNotMatch(told(snap([el('text area', 'Text editor', 0, 120, 1200, 680, 5, { value: 'Dear all' })])), /green box/, 'letters in an editor are no shapes');
});
