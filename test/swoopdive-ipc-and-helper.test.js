'use strict';
require('./helpers/seal-home');
// SwoopDive phase 1 wiring: the Swift helper gained ax_tree / ax_node, the JSON-lines client
// knows their timeouts and that ax_node moves things, the macOS adapter speaks to a fake
// helper process, and the IPC sits behind the `swoopdive` feature flag. No real screen.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { fakeLive, fakeWatcher } = require('./helpers/fake-live');
const ROOT = path.join(__dirname, '..');
const H = require('../electron/computer-helper');
const { createMacNative } = require('../swoopdive/src/native-mac');

const FAKE = `
const rl = require('readline').createInterface({ input: process.stdin });
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const held = new Set();
rl.on('line', (line) => {
  const req = JSON.parse(line);
  if (req.cmd === 'ping') return out({ id: req.id, ok: true, version: '1.2.0', trusted: true, layout: 'test' });
  if (req.cmd === 'ax_tree') { held.add('s1'); return out({ id: req.id, ok: true, snap: 's1', app: { name: req.app || 'Front', pid: 9 }, focusedWindow: 'Main', inspected: 2, elapsedMs: 3,
    nodes: [ { i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Main', x: 0, y: 0, w: 500, h: 500 }, { i: 1, p: 0, d: 1, role: 'AXButton', title: 'OK', x: 10, y: 10, w: 60, h: 24, actions: ['Press'] } ] }); }
  if (req.cmd === 'ax_node') { if (!held.has(req.snap)) return out({ id: req.id, ok: false, code: 'snap_gone', error: 'gone' }); return out({ id: req.id, ok: true, via: 'ax-action', action: 'AXPress', node: { i: 1, role: 'AXButton', title: 'OK', x: 10, y: 10, w: 60, h: 24, actions: ['Press'] } }); }
  if (req.cmd === 'click') return out({ id: req.id, ok: true, echo: req });
  out({ id: req.id, ok: false, code: 'unknown_cmd', error: req.cmd });
});
`;

function fakeHelper() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swoopdive-fake-helper-'));
  const bin = path.join(dir, 'fake-helper.js');
  fs.writeFileSync(bin, FAKE);
  const client = H.createHelperClient({ platform: 'darwin', binPath: bin, spawnFn: (b, args, opts) => spawn(process.execPath, [b, ...args], opts) });
  return { client, cleanup: () => { client.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('the Swift helper source has the SwoopDive commands and a bumped version', () => {
  const src = fs.readFileSync(path.join(ROOT, 'native/computer-helper/AkronComputerHelper.swift'), 'utf8');
  assert.match(src, /case "ax_tree":\s*return try axTree\(req\)/);
  assert.match(src, /case "ax_node":\s*return try axNode\(req\)/);
  assert.match(src, /let HELPER_VERSION = "1\.33\.1"/);
  // Phase 4: the live stream, the masked frame, the input monitor and the mark on the event source.
  for (const cmd of ['watch_start', 'watch_stop', 'watch_status', 'frame']) assert.match(src, new RegExp(`case "${cmd}":`), cmd);
  assert.match(src, /contains\("--monitor"\) \{ runMonitor\(\) \}/);
  assert.match(src, /src\?\.userData = AKRON_MARK/, 'the mark is set on the event source (a field on the event is dropped by the taps)');
  assert.match(src, /getIntegerValueField\(\.eventSourceUserData\) == AKRON_MARK/, 'the monitor ignores the helper\'s own events');
  assert.match(src, /options: \.listenOnly/, 'the monitor tap is listen-only');
  assert.match(src, /weak_framework -Xlinker ScreenCaptureKit/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'build-computer-helper.sh'), 'utf8')) ? /./ : /NEVER/, 'ScreenCaptureKit is weak-linked');
  // 1.2.0: Background mode (per-process posting) and the user-activity probe for the interrupt.
  assert.match(src, /case "activity"/);
  assert.match(src, /postToPid\(pid\)/);
  // Drive mode still reaches the HID tap: 1.2.0's first build had postEvent call itself (stack overflow,
  // SIGSEGV on every move / click / scroll / key; hand test 19 Dec 09:33).
  assert.match(src, /else \{ e\.post\(tap: \.cghidEventTap\) \}/);
  assert.strictEqual((src.match(/e\.post\(tap: \.cghidEventTap\)/g) || []).length, 3, 'three HID posts: inside postEvent, the Control key alone that hushes a screen reader, and the keys for sound and music');
  assert.match(src, /func pressMedia\(_ key: Int\) throws \{\s*if kept != nil \{ throw bad\(/, 'with one window only, sound and music stay with the person');
  assert.match(src, /secondsSinceLastEventType/);
  assert.match(src, /req\["pid"\]/);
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
    const { createSwoopDive } = require('../swoopdive/src/grounding');
    const dd = createSwoopDive({ native, now: () => 1 });
    const v = await dd.see({ app: 'Notes' });
    assert.match(v.text, /^Notes · window "Main"\n\[e1\] button "OK" \(10,10 60×24\)$/);
    const r = await dd.act('e1');
    assert.strictEqual(r.via, 'ax-action');
    const c = await native.clickAt({ x: 5, y: 6 });
    assert.deepStrictEqual([c.echo.x, c.echo.y, c.echo.button, c.echo.clicks], [5, 6, 'left', 1]);
    await assert.rejects(native.node({ snap: 's9', index: 1, action: 'refresh' }), (e) => e.code === 'snap_gone');
  } finally { cleanup(); }
});

test('store: the swoopdive flag exists and is on by default; preload and desktop-skills IPC carry the channel', () => {
  const store = require('../electron/store');
  assert.strictEqual(store.DEFAULT_FEATURES.deepdive, true);
  assert.strictEqual(store.getFeatures().deepdive, true);
  const preload = fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8');
  assert.match(preload, /swoopdive: \(op, payload\) => ipcRenderer\.invoke\('autobot:swoopdive', op, payload \|\| \{\}\)/);
  const ds = fs.readFileSync(path.join(ROOT, 'electron/ipc/ipc-desktop-skills.js'), 'utf8');
  assert.match(ds, /require\('\.\/ipc-swoopdive'\)\.register\(/);
  const main = fs.readFileSync(path.join(ROOT, 'electron/main.js'), 'utf8');
  assert.ok(!/swoopdive/i.test(main), 'main.js is untouched');
});

test('IPC: nothing while it is off, no native layer on other platforms, see/act/journal when on, grants asked per op', async () => {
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swoopdive-ipc-'));
  const { register } = require('../electron/ipc/ipc-swoopdive');
  // Round 21 (hunt 59): `act` asks for the app's grant on the card like a run does (it acted with none).
  const cards = [];
  register({ ipcMain, store, broadcast: () => {}, createNative: () => native, journalDir: dir, platform: 'darwin', confirm: async (o) => { cards.push(o); return true; }, audit: () => {} });
  const call = (op, p) => handlers.get('autobot:swoopdive')({}, op, p);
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
  assert.match(cards[0].lines[0], /Let SwoopDive work in Mail/);
  const bad = await call('act', { id: 'e7' });
  assert.deepStrictEqual([bad.ok, bad.code], [false, 'unknown_id']);
  const j = await call('journal', { limit: 10 });
  assert.strictEqual(j.entries.length, 2);
  assert.ok(j.file.startsWith(dir));
  const other = new Map();
  register({ ipcMain: { handle: (ch, fn) => other.set(ch, fn) }, store, broadcast: () => {}, createNative: () => native, journalDir: dir, platform: 'sunos' });
  const w = await other.get('autobot:swoopdive')({}, 'see', {});
  assert.deepStrictEqual([w.ok, w.code], [false, 'platform']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('IPC: run / stop / grants / voice / audit ops drive the loop with injected model, card and ledger', async () => {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const store = { getFeatures: () => ({ deepdive: true, autoApproveAgentTools: false }), getSettings: () => ({}) };
  const native = {
    status: () => ({ available: true }),
    tree: async () => ({ snap: 's1', app: { name: 'Front', bundleId: 'com.x.front', pid: 7 }, focusedWindow: 'W', nodes: [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'W', x: 0, y: 0, w: 100, h: 100 }, { i: 1, p: 0, d: 1, role: 'AXButton', title: 'Delete', x: 1, y: 1, w: 10, h: 10, actions: ['Press'], enabled: true }] }),
    node: async () => ({ ok: true, via: 'ax-action', action: 'AXPress' }),
    clickAt: async () => ({ ok: true }), type: async () => ({ ok: true }), key: async () => ({ ok: true }), scroll: async () => ({ ok: true }),
    activity: async () => ({ userInput: false, mouseIdleMs: 9999, keyIdleMs: 9999, clickIdleMs: 9999 }),
    hit: async () => ({ ok: true, hit: true, pid: 7, app: { name: 'Front', bundleId: 'com.x.front', pid: 7 }, node: { role: 'AXButton', title: 'Delete', x: 10, y: 10, w: 20, h: 10 } }),
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swoopdive-ipc2-'));
  const ledger = [];
  const cards = [];
  const events = [];
  const shortcuts = new Map();
  const { register } = require('../electron/ipc/ipc-swoopdive');
  register({
    ipcMain, store, broadcast: (e) => events.push(e), createNative: () => native, journalDir: dir, grantsFile: path.join(dir, 'grants.json'), platform: 'darwin',
    electron: { globalShortcut: { register: (acc, cb) => { shortcuts.set(acc, cb); return true; }, unregister: (acc) => shortcuts.delete(acc) } },
    hud: { showAction: async () => {}, showMarks: async () => {}, clearMarks: () => {}, onStop: () => {} },
    confirm: async (o) => { cards.push(o); return true; },
    audit: (e) => ledger.push({ seq: ledger.length + 1, ts: new Date().toISOString(), event: e }),
    listAudit: () => ledger.slice(),
    model: {}, judge: null, monitor: null, watcher: fakeWatcher(), openApp: null,
    live: fakeLive([['click', { x: 12, y: 12 }], ['done', { text: 'cleared' }], ['done', { text: 'cleared' }], /* not on the screen: asked once more */ ['done', { text: 'cleared' }]]),
  });
  const call = (op, p) => handlers.get('autobot:swoopdive')({}, op, p);
  const started = await call('run', { task: 'clear the list', mode: 'background' });
  assert.strictEqual(started.ok, true);
  assert.ok(started.runId);
  for (let i = 0; i < 1000 && (await call('status')).loop.running; i++) await new Promise((r) => setTimeout(r, 10));
  const st = await call('status');
  assert.strictEqual(st.loop.running, false);
  assert.strictEqual(st.loop.status, 'done');
  // The prompt is the permission: no card, neither for the app nor for "Delete"; the run says what comes and stands still first.
  assert.strictEqual(cards.length, 0);
  const pill = events.find((e) => e.type === 'swoopdive' && e.kind === 'confirm_pill');
  assert.ok(pill && /delete/.test(pill.reason) && pill.ms === 3000, JSON.stringify(pill));
  assert.strictEqual((await call('grants', { action: 'list' })).grants.length, 0);
  const audit = await call('audit', { limit: 10 });
  assert.deepStrictEqual(audit.entries.map((r) => r.event.action + ':' + r.event.decision), ['run:started', 'click 12 12:allowed', 'run:done']);
  assert.ok(events.some((e) => e.type === 'swoopdive' && e.kind === 'ended' && e.status === 'done'));
  await call('grants', { action: 'grant', app: 'com.x.front', tier: 'full' });
  const rv = await call('grants', { action: 'revoke', app: 'com.x.front' });
  assert.strictEqual(rv.grants.length, 0);
  const v = await call('voice', { action: 'ptt-on' });
  assert.deepStrictEqual([v.ok, v.accelerator], [true, 'Control+Space']);
  shortcuts.get('Control+Space')();
  assert.ok(events.some((e) => e.type === 'swoopdive-ptt' && e.listening === true));
  const off = await call('voice', { action: 'ptt-off' });
  assert.strictEqual(off.ptt, false);
  assert.strictEqual(shortcuts.size, 0);
  const stop = await call('stop', {});
  assert.strictEqual(stop.stopped, false, 'nothing was running');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the engine\'s tests that ask the built macOS helper look where Akron Code builds it, and the one that starts it for real only runs when told to', () => {
  const root = path.join(__dirname, '..'); const dir = path.join(root, 'swoopdive', 'test'); const build = fs.readFileSync(path.join(root, 'scripts', 'build-computer-helper.sh'), 'utf8'); assert.match(build, /OUT_DIR="\$ROOT\/build\/computer-helper"/); let n = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.test.js'))) for (const [, up] of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/path\.join\(__dirname, ((?:'\.\.', )+)'build', 'computer-helper', 'akron-computer-helper'\)/g)) { n++; assert.equal(path.join(dir, ...up.match(/\.\./g), 'build'), path.join(root, 'build'), f); }
  assert.ok(n >= 3, `${n} of them name it`); const ready = fs.readFileSync(path.join(dir, 'swoopdive-ready.test.js'), 'utf8'); assert.equal((ready.match(/spawnSync\(HELPER, \[\]/g) || []).length, 1); assert.match(ready, /refused both\)', \{ skip: !built \|\| !process\.env\.AKRON_HELPER_FOR_REAL \}/);
});
