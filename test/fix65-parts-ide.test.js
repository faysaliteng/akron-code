'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 1.8.65, window side (IDE): the freeze at the first switch between the chat and the IDE. Monaco's language workers
// are files of their own, the editor is loaded ahead at an idle moment, and the hidden IDE does no work.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const load = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);
const tick = () => new Promise((r) => setImmediate(r));

/** A Worker that records what it gets. `refuse(url)`: the constructor throws. */
function workers({ refuse = () => false } = {}) {
  const made = [];
  class WorkerCtor {
    constructor(url, options) {
      if (refuse(url)) throw new Error('SecurityError');
      Object.assign(this, { url, options, got: [], ended: false });
      made.push(this);
    }
    postMessage(m) { this.got.push(m); }
    terminate() { this.ended = true; }
  }
  const URLApi = { createObjectURL: () => 'blob:1', revokeObjectURL() {} };
  return { made, env: { WorkerCtor, URLApi, BlobCtor: class {}, load: async () => 'code', setTimer() {} } };
}

test('freeze 1: Monaco\'s workers are files, not text inside the editor\'s chunk', () => {
  const src = read('src', 'ide', 'monacoSetup.js');
  assert.strictEqual((src.match(/\?worker&url'/g) || []).length, 5);
  assert.doesNotMatch(src, /\?worker&inline'/);
  assert.match(src, /startWorker\(/);
});

test('freeze 1: a worker file that starts is used as it is', async () => {
  const { startWorker } = await load('src', 'ide', 'workerStart.js');
  const { made, env } = workers();
  const w = startWorker('file:///C:/app/ts.worker.js', { name: 'ts' }, env);
  const answers = []; w.onmessage = (e) => answers.push(e.data);
  w.postMessage('init');
  made[0].onmessage({ data: 'ready' });
  const errors = []; w.onerror = (e) => errors.push(e);
  made[0].onerror({ message: 'later' });
  await tick();
  assert.strictEqual(made.length, 1, 'an error after the first answer is the worker\'s own, no second start');
  assert.deepStrictEqual([made[0].got, answers, errors.length], [['init'], ['ready'], 1]);
  w.terminate();
  assert.strictEqual(made[0].ended, true);
});

test('freeze 1: a refused worker file is started from its text, and gets every message again', async () => {
  const { startWorker } = await load('src', 'ide', 'workerStart.js');
  for (const throws of [true, false]) {
    const { made, env } = workers({ refuse: (u) => throws && u.startsWith('file:') });
    const w = startWorker('file:///x/css.worker.js', { name: 'css' }, env);
    const answers = []; w.onmessage = (e) => answers.push(e.data);
    w.onerror = () => assert.fail('Monaco hears nothing of it');
    w.postMessage('one');
    if (!throws) made[0].onerror({ preventDefault() {} });
    w.postMessage('two');
    await tick();
    const last = made.at(-1);
    assert.strictEqual(last.url, 'blob:1');
    assert.deepStrictEqual(last.got, ['one', 'two']);
    w.postMessage('three');
    last.onmessage({ data: 'ok' });
    assert.deepStrictEqual([last.got, answers], [['one', 'two', 'three'], ['ok']]);
    if (!throws) assert.strictEqual(made[0].ended, true);
  }
});

test('freeze 1: when both ways fail Monaco is told, and an ended worker is not started late', async () => {
  const { startWorker } = await load('src', 'ide', 'workerStart.js');
  const bad = workers({ refuse: () => true });
  const w = startWorker('file:///x', {}, bad.env);
  let errors = 0; w.addEventListener('error', () => errors++);
  await tick(); await tick();
  assert.strictEqual(errors, 1);
  const late = workers({ refuse: (u) => u.startsWith('file:') });
  startWorker('file:///x', {}, late.env).terminate();
  await tick();
  assert.strictEqual(late.made.length, 0);
});

/** A window with a clock and idle callbacks run by hand. */
function fakeWin({ idle = 40, focus = true } = {}) {
  const w = { t: 0, idle, focus, timers: [], on: {}, document: { hidden: false, hasFocus: () => w.focus } };
  w.setTimeout = (fn, ms) => { w.timers.push({ fn, at: w.t + ms }); return w.timers.length; };
  w.clearTimeout = () => {};
  w.requestIdleCallback = (fn) => fn({ timeRemaining: () => w.idle });
  w.addEventListener = (n, fn) => { w.on[n] = fn; };
  w.removeEventListener = (n) => { delete w.on[n]; };
  w.go = (ms) => { const end = w.t + ms; for (;;) { const i = w.timers.findIndex((x) => x.at <= end); if (i < 0) break; const [x] = w.timers.splice(i, 1); w.t = x.at; x.fn(); } w.t = end; };
  return w;
}
const used = { getItem: () => '1' };

test('freeze 4: the editor is loaded ahead only when nobody can notice', async () => {
  const { scheduleIdlePreload } = await load('src', 'ide', 'idlePreload.js');
  const start = (win, storage = used) => { const s = { n: 0 }; scheduleIdlePreload(() => { s.n++; }, { win, storage, now: () => win.t }); return s; };
  const fresh = fakeWin({ focus: false });
  const never = start(fresh, { getItem: () => null }); fresh.go(1e6);
  assert.strictEqual(never.n, 0, 'a profile that never opened the IDE pays nothing');
  const away = fakeWin({ focus: false }); const a = start(away);
  away.go(7000); assert.strictEqual(a.n, 0);
  away.go(2000); assert.strictEqual(a.n, 1);
  away.go(1e5); assert.strictEqual(a.n, 1, 'once');
  assert.deepStrictEqual(away.on, {}, 'and it stops listening');
  const typing = fakeWin(); const t = start(typing);
  for (let i = 0; i < 60; i++) { typing.go(1000); typing.on.keydown(); }
  assert.strictEqual(t.n, 0, 'never while somebody types');
  typing.go(23000); assert.strictEqual(t.n, 1);
  const busy = fakeWin({ focus: false, idle: 2 }); const b = start(busy);
  busy.go(60000); assert.strictEqual(b.n, 0, 'not while a reply is being drawn');
  const lazy = read('src', 'ide', 'lazyViews.jsx');
  assert.match(lazy, /scheduleIdlePreload\(preloadIde\)/);
  assert.match(lazy, /export (?:const|function) preloadIde/);
});

test('freeze notes: a burst of file changes is one refresh, none while the IDE is hidden, one when it is shown', async () => {
  const { createRefreshGate } = await load('src', 'ide', 'refreshGate.js');
  let hidden = false; let runs = 0; let timer = null; let finish = null;
  const gate = createRefreshGate({ run: () => { runs++; return new Promise((r) => { finish = r; }); }, isHidden: () => hidden, setTimer: (fn) => { timer = fn; return 1; }, clearTimer: () => { timer = null; } });
  const fire = () => { const f = timer; timer = null; if (f) f(); };
  for (let i = 0; i < 50; i++) gate.changed();
  fire();
  assert.strictEqual(runs, 1);
  gate.changed(); assert.strictEqual(timer, null, 'never two at once');
  finish(); await tick(); fire();
  assert.strictEqual(runs, 2);
  finish(); await tick();
  hidden = true;
  for (let i = 0; i < 50; i++) gate.changed();
  fire(); assert.strictEqual(runs, 2);
  hidden = false; gate.shown();
  assert.strictEqual(runs, 3);
  finish(); await tick();
  gate.shown(); assert.strictEqual(runs, 3, 'nothing changed: nothing to do');
  gate.stop(); gate.changed(); fire(); assert.strictEqual(runs, 3);
});

test('freeze notes: the first terminal starts after the IDE is on screen; language servers are looked up for the Output tab only', async () => {
  const { afterPaint } = await load('src', 'ide', 'refreshGate.js');
  const timers = []; const env = (raf) => ({ raf, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimer: () => {} });
  let n = 0; let frame = null;
  afterPaint(() => n++, env((fn) => { frame = fn; }));
  assert.strictEqual(n, 0);
  frame(); timers.at(-1).fn(); timers[0].fn();
  assert.strictEqual(n, 1, 'once, also when the time limit comes later');
  timers.length = 0;
  afterPaint(() => n++, env(() => {})); timers[0].fn();
  assert.strictEqual(n, 2, 'a hidden window draws no frame');
  timers.length = 0;
  afterPaint(() => n++, env(() => {}))(); timers[0].fn();
  assert.strictEqual(n, 2, 'given up');
  assert.match(read('src', 'ide', 'TerminalPanel.jsx'), /afterPaint\(/);
  const ide = read('src', 'ide', 'IdeWorkbench.jsx');
  assert.match(ide, /const outputShown = bottomTab === 'output' && !wbHidden;/);
  assert.strictEqual((ide.match(/\.ideLspStatus\(/g) || []).length, 1);
});

test('right to left: the dividers of the IDE and of the side pane follow the pointer', () => {
  const ide = read('src', 'ide', 'IdeWorkbench.jsx');
  const a = ide.indexOf('  const startDrag ='); const b = ide.indexOf('  // IDE shortcuts (Ctrl/Cmd');
  assert.ok(a > 0 && b > a);
  const drag = (direction, axis, invert, from, to) => {
    const on = {}; let w = null;
    const doc = { body: { classList: { add() {}, remove() {} } } };
    // eslint-disable-next-line no-new-func
    const startDrag = new Function('window', 'document', 'getComputedStyle', `${ide.slice(a, b)}\nreturn startDrag;`)({ addEventListener: (n, f) => { on[n] = f; }, removeEventListener() {} }, doc, () => ({ direction }));
    startDrag(axis, 300, (v) => { w = v; }, 100, 900, invert)({ preventDefault() {}, clientX: from, clientY: from, currentTarget: { parentElement: {} } });
    on.mousemove({ clientX: to, clientY: to });
    return w;
  };
  assert.deepStrictEqual([drag('ltr', 'x', false, 0, 50), drag('ltr', 'x', true, 0, 50)], [350, 250]);
  assert.deepStrictEqual([drag('rtl', 'x', false, 0, 50), drag('rtl', 'x', true, 0, 50)], [250, 350]);
  assert.strictEqual(drag('rtl', 'y', true, 0, 50), 250, 'up and down stay as they are');
  assert.match(read('src', 'components', 'chat', 'WorkspaceViews.jsx'), /const mirrored = \(layout\.dock === 'left'\) !== \(getComputedStyle\(e\.currentTarget\)\.direction === 'rtl'\);/);
});

test('a project\'s gear shows that project; the folder question is held once for both views', () => {
  const body = read('src', 'components', 'settings', 'SettingsModalBody.jsx');
  const panel = body.slice(body.indexOf('<ProjectSettingsPanel'), body.indexOf('/>', body.indexOf('<ProjectSettingsPanel')));
  assert.match(panel, /cwd=\{projectCwd \|\| cwd\}/);
  assert.match(panel, /activeProject=\{projects\.some\(\(p\) => p\.id === projectId\) \? projectId : activeProject\}/);
  assert.doesNotMatch(panel, /setCwd/, 'it cannot move the open chat to that folder');
  const card = read('src', 'components', 'ProjectTrustCard.jsx');
  assert.match(card, /\} = trust;/);
  assert.doesNotMatch(card, /useState|useEffect/);
});

test('an editor hint is not counted as a problem (a plain require() showed "1 problem")', () => {
  const src = (f) => require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'ide', f), 'utf8');
  assert.match(src('MonacoPane.jsx'), /getModelMarkers\(\{\}\)\.filter\(\(m\) => m\.severity !== monaco\.MarkerSeverity\.Hint\)/);
  assert.match(src('IdeWorkbench.jsx'), /\(evt\.diagnostics \|\| \[\]\)\.filter\(\(d\) => d && d\.severity !== 4\)/);
});
