'use strict';
require('./helpers/seal');
/** What a hand can do besides a plain click: hold a key meanwhile, draw a line, and reach what is scrolled out of view. */
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path');
const { computer, button, tick } = require('./helpers/computer'); const { holdOf, lastOfWay } = require('../src/live-loop'); const { buildSnapshot } = require('../src/ax-snapshot');

test('hands: a click and a drag take keys that are held down meanwhile, by the names of each system', async () => {
  assert.deepStrictEqual([holdOf('primary', 'darwin'), holdOf('primary', 'win32'), holdOf('Cmd+Shift', 'win32'), holdOf('option', 'darwin'), holdOf('', 'darwin'), holdOf(undefined, 'win32'), holdOf('ctrl+ctrl', 'win32'), holdOf('fn', 'darwin')], ['cmd', 'ctrl', 'ctrl+shift', 'alt', '', '', 'ctrl', null]);
  const pc = computer({ controls: [button('b.txt', 100, 100)] }); await pc.begin('select a.txt and b.txt');
  assert.strictEqual((await pc.do('click', { x: 100, y: 100, target: 'b.txt', hold: 'primary' })).ok, true); assert.strictEqual(pc.calls[pc.calls.length - 1][1].hold, 'cmd');
  assert.ok(pc.events.some((e) => e.kind === 'action' && e.command === 'click 100 100 holding primary')); await pc.do('click', { x: 100, y: 100, target: 'b.txt' }); assert.strictEqual(pc.calls[pc.calls.length - 1][1].hold, undefined, 'the next click has none');
  const n = pc.calls.length; const r = await pc.do('click', { x: 100, y: 100, target: 'b.txt', hold: 'banana' }); assert.deepStrictEqual([r.ok, pc.calls.length], [false, n]); assert.match(r.reason, /hold takes primary, shift, alt or ctrl/); await pc.end();
});

test('hands: a drag follows its path in one stroke, and the pointer on the screen draws it too', async () => {
  const moves = []; const slow = async (o) => { pc.calls.push(['drag', o]); for (let i = 0; i < 60; i++) await tick(); return { ok: true }; }; // a real stroke takes its time
  const pc = computer({ controls: [button('Canvas', 100, 100, { big: true })], native: { drag: slow }, deps: { hud: { cursor: (c) => moves.push([c.x, c.y]) } } }); await pc.begin('draw a hill');
  const r = await pc.do('drag', { x: 100, y: 200, target: 'Canvas', path: [[150, 120], [200, 100], [250, 120], [300, 200]] }); assert.strictEqual(r.ok, true, r.reason);
  const d = pc.calls.find((c) => c[0] === 'drag')[1]; assert.deepStrictEqual([d.x, d.y, d.x2, d.y2, d.through], [100, 200, 300, 200, [[150, 120], [200, 100], [250, 120]]], 'it ends at the last point of the path');
  for (const p of [[150, 120], [200, 100], [250, 120], [300, 200]]) assert.ok(moves.some((m) => m[0] === p[0] && m[1] === p[1]), `the pointer was at ${p}`);
  assert.strictEqual((await pc.do('drag', { x: 100, y: 200, target: 'Canvas', path: [[150, 5000]], x2: 300, y2: 200 })).ok, false, 'a point outside the picture'); assert.strictEqual(pc.calls.filter((c) => c[0] === 'drag').length, 1); await pc.end();
  const a = { path: [{ x: 1, y: 2 }, { x: 3, y: 4 }] }; lastOfWay(a); assert.deepStrictEqual([a.x2, a.y2, a.path.length], [3, 4, 1]);
});

test('hands: a name that is scrolled out of view is brought into view and then clicked, once, and only when it is the only one', async () => {
  const asked = []; const pc = computer({ controls: [button('Top', 100, 100)], native: { node: async (o) => { asked.push([o.index, o.action]); pc.away = []; pc.controls = [...pc.controls, button('Privacy', 300, 300)]; return { ok: true }; } } });
  pc.away = [{ index: 44, kind: 'button', label: 'Privacy', windowIndex: 1 }, { index: 45, kind: 'text', label: 'Privacy', windowIndex: 1 }]; await pc.begin('open Privacy'); const r = await pc.do('click', { name: 'Privacy' });
  assert.deepStrictEqual([r.ok, asked, pc.clicks()], [true, [[44, 'show']], 1]); const c = pc.calls.find((x) => x[0] === 'click')[1]; assert.deepStrictEqual([c.x, c.y], [300, 300]); await pc.end();
  const two = computer({ controls: [button('Top', 100, 100)], native: { node: async () => assert.fail('which one?') } }); two.away = [{ index: 4, kind: 'button', label: 'Delete', windowIndex: 1 }, { index: 5, kind: 'button', label: 'Delete', windowIndex: 1 }]; await two.begin('click Delete'); assert.strictEqual((await two.do('click', { name: 'Delete' })).ok, false); await two.end();
  const not = computer({ controls: [button('Top', 100, 100)], native: { node: async () => { asked.push('again'); throw new Error('no_action'); } } }); not.away = [{ index: 4, kind: 'button', label: 'Privacy', windowIndex: 1 }]; await not.begin('click Privacy'); assert.strictEqual((await not.do('click', { name: 'Privacy' })).ok, false); assert.strictEqual(asked.filter((x) => x === 'again').length, 1, 'asked once, not over and over'); await not.end();
});

test('hands: the snapshot tells what is there but out of view, never a password field', () => {
  const n = (i, role, title, x, y, o = {}) => ({ i, p: 0, d: 1, role, title, x, y, w: 80, h: 20, actions: ['Press'], ...o }); const v = buildSnapshot({ snap: 's', app: {}, nodes: [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'W', x: 0, y: 0, w: 400, h: 300 }, n(1, 'AXButton', 'Here', 20, 20), n(2, 'AXButton', 'Below', 20, 900), n(3, 'AXLink', 'Scrolled', 20, 40, { off: true }), { i: 4, p: 0, d: 1, role: 'AXButton', title: 'No place', actions: ['Press'] }, n(5, 'AXSecureTextField', 'Password', 20, 900), { i: 6, p: 0, d: 1, role: 'AXStaticText', value: 'Row 90', x: 20, y: 1200, w: 80, h: 20 }] });
  assert.deepStrictEqual(v.away.map((e) => [e.index, e.kind, e.label, e.windowIndex]), [[2, 'button', 'Below', 1], [3, 'link', 'Scrolled', 1], [4, 'button', 'No place', 1], [6, 'text', 'Row 90', 1]]);
});

test('hands: both helpers know the new words, hold no key longer than the click, and the person\'s mouse is not frozen', () => {
  const mac = fs.readFileSync(['../native/computer-helper-mac', '../../native/computer-helper'].map((d) => path.join(__dirname, d, 'AkronComputerHelper.swift')).find((f) => fs.existsSync(f)), 'utf8'); const win = fs.readFileSync(path.join(__dirname, '../native/computer-helper-win/AkronWinHelper.cs'), 'utf8');
  assert.match(mac, /localEventsSuppressionInterval = 0/); assert.strictEqual((mac.match(/held = holdKeys\(text\(req\["hold"\]\)\); defer \{ held = \[\] \}/g) || []).length, 2); assert.match(mac, /case "show":/); assert.match(win, /case "show":/); assert.strictEqual((win.match(/finally \{ Hold\(keys, true\);/g) || []).length, 2);
  for (const f of ['native-mac.js', 'native.js']) { const s = fs.readFileSync(path.join(__dirname, '../src', f), 'utf8'); assert.match(s, /clickAt: \(\{[^)]*hold \}\)/, f); assert.match(s, /through: through && through\.length \? through : undefined/, f); }
});
