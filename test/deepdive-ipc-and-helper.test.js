'use strict';
require('./helpers/seal-home');
// Deepdive phase 1 wiring: the Swift helper gained ax_tree / ax_node, the JSON-lines client
// knows their timeouts and that ax_node moves things, the macOS adapter speaks to a fake
// helper process, and the IPC sits behind the `deepdive` feature flag. No real screen.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const H = require('../electron/computer-helper');
const { createMacNative } = require('../electron/deepdive/native-mac');

const FAKE = `
const rl = require('readline').createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const held = new Set();
rl.on('line', (line) => {
  const req = JSON.parse(line);
  if (req.cmd === 'ping') return out({ id: req.id, ok: true, version: '1.1.0', trusted: true, layout: 'test' });
  if (req.cmd === 'ax_tree') { held.add('s1'); return out({ id: req.id, ok: true, snap: 's1', app: { name: req.app || 'Front', pid: 9 }, focusedWindow: 'Main', inspected: 2, elapsedMs: 3,
    nodes: [ { i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Main', x: 0, y: 0, w: 500, h: 500 }, { i: 1, p: 0, d: 1, role: 'AXButton', title: 'OK', x: 10, y: 10, w: 60, h: 24, actions: ['Press'] } ] }); }
  if (req.cmd === 'ax_node') { if (!held.has(req.snap)) return out({ id: req.id, ok: false, code: 'snap_gone', error: 'gone' }); return out({ id: req.id, ok: true, via: 'ax-action', action: 'AXPress', node: { i: 1, role: 'AXButton', title: 'OK', x: 10, y: 10, w: 60, h: 24, actions: ['Press'] } }); }
  if (req.cmd === 'click') return out({ id: req.id, ok: true, echo: req });
  out({ id: req.id, ok: false, code: 'unknown_cmd', error: req.cmd });
});
`;

function fakeHelper() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepdive-fake-helper-'));
  const bin = path.join(dir, 'fake-helper.js');
  fs.writeFileSync(bin, FAKE);
  const client = H.createHelperClient({ platform: 'darwin', binPath: bin, spawnFn: (b, args, opts) => spawn(process.execPath, [b, ...args], opts) });
  return { client, cleanup: () => { client.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('the Swift helper source has the Deepdive commands and a bumped version', () => {
  const src = fs.readFileSync(path.join(ROOT, 'native/computer-helper/AkronComputerHelper.swift'), 'utf8');
  assert.match(src, /case "ax_tree":\s*return try axTree\(req\)/);
  assert.match(src, /case "ax_node":\s*return try axNode\(req\)/);
  assert.match(src, /let HELPER_VERSION = "1\.1\.0"/);
  assert.match(src, /let MAX_SNAPSHOTS = 4/, 'only a few snapshots are held');
  assert.match(src, /throw bad\("snap_gone"/, 'an evicted snapshot answers snap_gone so the app re-reads');
  assert.match(src, /AXUIElementSetMessagingTimeout/, 'a hung app cannot hang the helper');
});

test('the helper client treats ax_node as input and gives ax_tree a budget-scaled timeout', () => {
  assert.ok(H.INPUT_CMDS.has('ax_node'));
  assert.ok(!H.INPUT_CMDS.has('ax_tree'), 'a tree read falls back silently when the helper dies');
  assert.strictEqual(H.timeoutFor('ax_tree', { budgetMs: 4000 }), 9000);
  assert.strictEqual(H.timeoutFor('ax_tree'), 7500);
  assert.strictEqual(H.timeoutFor('ax_node'), 6000);
});

test('the macOS adapter drives ax_tree / ax_node / click through the JSON-lines client', async () => {
  const { client, cleanup } = fakeHelper();
  try {
    const native = createMacNative({ helper: client });
    const { createDeepdive } = require('../electron/deepdive/grounding');
    const dd = createDeepdive({ native, now: () => 1 });
    const v = await dd.see({ app: 'Notes' });
    assert.match(v.text, /^Notes · window "Main"\n\[e1\] button "OK" \(10,10 60×24\)$/);
    const r = await dd.act('e1');
    assert.strictEqual(r.via, 'ax-action');
    const c = await native.clickAt({ x: 5, y: 6 });
    assert.deepStrictEqual([c.echo.x, c.echo.y, c.echo.button, c.echo.clicks], [5, 6, 'left', 1]);
    await assert.rejects(native.node({ snap: 's9', index: 1, action: 'refresh' }), (e) => e.code === 'snap_gone');
  } finally { cleanup(); }
});

test('store: the deepdive flag exists and is off by default; preload and desktop-skills IPC carry the channel', () => {
  const store = require('../electron/store');
  assert.strictEqual(store.DEFAULT_FEATURES.deepdive, false);
  assert.strictEqual(store.getFeatures().deepdive, false);
  const preload = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
  assert.match(preload, /deepdive: \(op, payload\) => ipcRenderer\.invoke\('autobot:deepdive', op, payload \|\| \{\}\)/);
  const ds = fs.readFileSync(path.join(ROOT, 'electron/ipc/ipc-desktop-skills.js'), 'utf8');
  assert.match(ds, /require\('\.\/ipc-deepdive'\)\.register\(/);
  const main = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');
  assert.ok(!/deepdive/i.test(main), 'main.js is untouched');
});

test('IPC: off by default, macOS only, see/act/journal when on, grants asked per op', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  let flag = false;
  const store = { getFeatures: () => ({ deepdive: flag, autoApproveAgentTools: false }) };
  const native = {
    status: () => ({ available: true }),
    tree: async (a) => ({ snap: 's1', app: { name: a.app || 'Front' }, focusedWindow: 'W', nodes: [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'W', x: 0, y: 0, w: 100, h: 100 }, { i: 1, p: 0, d: 1, role: 'AXButton', title: 'Go', x: 1, y: 1, w: 10, h: 10, actions: ['Press'] }] }),
    node: async () => ({ ok: true, via: 'ax-action', action: 'AXPress' }),
    clickAt: async () => ({ ok: true }),
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepdive-ipc-'));
  const { register } = require('../electron/ipc/ipc-deepdive');
  register({ ipcMain, store, broadcast: () => {}, createNative: () => native, journalDir: dir, platform: 'darwin' });
  const call = (op, p) => handlers.get('autobot:deepdive')({}, op, p);
  let s = await call('status');
  assert.deepStrictEqual([s.ok, s.enabled, s.supported, s.engine], [true, false, true, null]);
  let r = await call('see', {});
  assert.deepStrictEqual([r.ok, r.code], [false, 'off']);
  flag = true;
  r = await call('see', { app: 'Mail' });
  assert.strictEqual(r.ok, true);
  assert.match(r.text, /\[e1\] button "Go"/);
  assert.strictEqual(r.elements[0].id, 'e1');
  assert.strictEqual(r.marks.length, 1);
  assert.ok(typeof r.snapshot === 'undefined', 'the snapshot object with functions never crosses IPC');
  const a = await call('act', { id: 'e1' });
  assert.deepStrictEqual([a.ok, a.via], [true, 'ax-action']);
  const bad = await call('act', { id: 'e7' });
  assert.deepStrictEqual([bad.ok, bad.code], [false, 'unknown_id']);
  const j = await call('journal', { limit: 10 });
  assert.strictEqual(j.entries.length, 2);
  assert.ok(j.file.startsWith(dir));
  const other = new Map();
  register({ ipcMain: { handle: (ch, fn) => other.set(ch, fn) }, store, broadcast: () => {}, createNative: () => native, journalDir: dir, platform: 'win32' });
  const w = await other.get('autobot:deepdive')({}, 'see', {});
  assert.deepStrictEqual([w.ok, w.code], [false, 'platform']);
  fs.rmSync(dir, { recursive: true, force: true });
});
