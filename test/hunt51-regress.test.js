'use strict';
require('./helpers/seal-home');
// Hunt 51: regressions from hunt 50 (commit ac3ac507).
//  1. The JS notebook kernel's safe process: process.stdout/stderr write into the cell output, env is write-through
//     (a spawned child sees it), read-only getters are forwarded, exit/kill/chdir/... stay blocked.
//  2. The idle reaper says so: the next run of a reaped notebook starts with a short note; busy kernels are kept.
//  5. NumberDraftInput live={false}: a valid draft is saved when the field unmounts (modal closed with Escape).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const runner = require('../electron/ide/notebook-runner');

const R = path.join(__dirname, '..');
const src = (...p) => fs.readFileSync(path.join(R, ...p), 'utf8');
const js = (notebookPath, code, extra = {}) => runner.executeCell({ notebookPath, kernel: 'javascript', code, ...extra });

// ---------------------------------------------------------------- 1. safe process
test('1a. process.stdout / process.stderr write into the cell output', async () => {
  const nb = 'h51-stdio.ipynb';
  try {
    const r = await js(nb, 'const a = process.stdout.write("out-1\\n"); process.stderr.write(Buffer.from("err-1\\n")); process.stdout.write("x", () => {}); [a, process.stdout.isTTY, process.stdout.columns, process.stderr.rows, typeof process.stdout.on("drain", () => {}), typeof process.stdout.end].join(",")');
    assert.equal(r.error, null, JSON.stringify(r.error));
    assert.equal(r.result, 'true,false,80,24,object,function');
    assert.equal(r.stdout, 'out-1\nx');
    assert.equal(r.stderr, 'err-1\n');
    // console and process.stdout share the same buffer, in order.
    const mixed = await js(nb, 'console.log("a"); process.stdout.write("b\\n"); console.log("c")');
    assert.equal(mixed.stdout, 'a\nb\nc\n');
    // The next cell starts clean.
    const next = await js(nb, '1');
    assert.equal(next.stdout, '');
  } finally { runner.shutdownAllKernels(); }
});

test('1b. env is write-through: a child process spawned from a cell sees a value the cell set', async () => {
  const nb = 'h51-env.ipynb';
  try {
    const r = await js(nb, 'process.env.H51_ENV = "seen"; require("child_process").execFileSync(process.execPath, ["-e", "process.stdout.write(process.env.H51_ENV || \\"missing\\")"], { env: process.env, encoding: "utf8" })');
    assert.equal(r.error, null, JSON.stringify(r.error));
    assert.equal(r.result, 'seen');
    assert.equal(process.env.H51_ENV, 'seen');
    // Without passing env explicitly too (child_process reads the real process.env).
    const r2 = await js(nb, 'require("child_process").execFileSync(process.execPath, ["-e", "process.stdout.write(process.env.H51_ENV || \\"missing\\")"], { encoding: "utf8" })');
    assert.equal(r2.result, 'seen');
  } finally { delete process.env.H51_ENV; runner.shutdownAllKernels(); }
});

test('1c. read-only getters are forwarded; the dangerous parts stay blocked', async () => {
  const nb = 'h51-getters.ipynb';
  try {
    const r = await js(nb, 'JSON.stringify({ title: process.title, argv0: process.argv0, pid: process.pid, ppid: process.ppid, execPath: process.execPath, up: typeof process.uptime(), umask: process.umask(), uid: typeof process.getuid === "function" ? process.getuid() : null, gid: typeof process.getgid === "function" ? process.getgid() : null, euid: typeof process.geteuid === "function" ? process.geteuid() : null })');
    assert.equal(r.error, null, JSON.stringify(r.error));
    const o = JSON.parse(r.result);
    assert.equal(o.title, process.title);
    assert.equal(o.argv0, process.argv0);
    assert.equal(o.pid, process.pid);
    assert.equal(o.ppid, process.ppid);
    assert.equal(o.execPath, process.execPath);
    assert.equal(o.up, 'number');
    assert.equal(o.umask, process.umask());
    if (typeof process.getuid === 'function') {
      assert.equal(o.uid, process.getuid());
      assert.equal(o.gid, process.getgid());
      assert.equal(o.euid, process.geteuid());
    }
    const before = process.umask();
    for (const code of ['process.umask(0)', 'process.exit(0)', 'process.kill(process.pid)', 'process.abort()', 'process.reallyExit(1)', 'process.chdir("/")', 'process.dlopen({}, "x")', 'process.binding("fs")', 'require("process").exit(1)']) {
      const b = await js(nb, code);
      assert.equal(b.ok, false, code);
      assert.match(b.error.evalue, /not available in notebooks/, code);
    }
    assert.equal(process.umask(), before, 'umask unchanged');
    // The proxy itself cannot be rewired.
    const w = await js(nb, '"use strict"; try { process.exit = () => 1; "assigned" } catch (e) { "frozen" }');
    assert.equal(w.result, 'frozen');
    const s = await js(nb, '"use strict"; try { process.stdout = null; "assigned" } catch (e) { "frozen" }');
    assert.equal(s.result, 'frozen');
  } finally { runner.shutdownAllKernels(); }
});

// ---------------------------------------------------------------- 2. idle reaper
test('2a. a reaped kernel is recorded; the next run starts with the note, once', async () => {
  const nb = 'h51-reap.ipynb';
  try {
    let r = await js(nb, 'globalThis.keep = 41; keep + 1');
    assert.equal(r.result, '42');
    // Not idle long enough: kept.
    const k0 = Date.now();
    runner._test.setIdleReapMs(30 * 60 * 1000);
    assert.equal(runner._test.reapIdleKernels(k0 - 1000), 0);
    assert.equal(runner._test.reapIdleKernels(Date.now() + 31 * 60 * 1000), 1);
    assert.equal(runner.kernelStatus(nb).javascript, 'stopped');
    assert.equal(runner._test.wasReaped(nb, 'javascript'), true);

    r = await js(nb, 'typeof keep');
    assert.equal(r.result, 'undefined', 'state is gone');
    assert.equal(r.outputs[0].output_type, 'stream');
    assert.equal(r.outputs[0].name, 'stderr');
    assert.match(r.outputs[0].text, /^The kernel was stopped after 30 minutes idle; earlier variables are gone — run the earlier cells again\./);
    assert.ok(r.stderr.startsWith(runner._test.REAPED_NOTE));
    assert.ok(r.outputs[0].text.length < 120, 'short');
    assert.equal(runner._test.wasReaped(nb, 'javascript'), false);

    r = await js(nb, 'console.error("e"); 2');
    assert.equal(r.stderr, 'e\n', 'only the first run gets the note');
  } finally { runner._test.setIdleReapMs(null); runner.shutdownAllKernels(); }
});

test('2b. a restart or a never-reaped notebook gets no note; a kernel with a cell in flight is never reaped', async () => {
  const nb = 'h51-busy.ipynb';
  try {
    await js(nb, '1');
    runner._test.setIdleReapMs(0);
    const keep = setInterval(() => {}, 1000);
    const p = js(nb, 'new Promise(() => {})', { timeoutMs: 200 });
    await new Promise((r) => setImmediate(r));
    assert.equal(runner._test.reapIdleKernels(Date.now() + 60 * 60 * 1000), 0, 'in flight: kept even an hour later');
    await p;
    clearInterval(keep);
    assert.equal(runner._test.reapIdleKernels(Date.now() + 5), 1);
    runner.restartKernel(nb, 'javascript');
    const r = await js(nb, '3');
    assert.equal(r.stderr, '', 'a deliberate restart clears the note');
    assert.equal(r.outputs.length, 1);
    const other = await js('h51-fresh.ipynb', '4');
    assert.equal(other.stderr, '');
  } finally { runner._test.setIdleReapMs(null); runner.shutdownAllKernels(); }
});

test('2c. the Python kernel also gets the note (stubbed process)', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const nb = 'h51-py.ipynb';
  runner._test.setSpawn(() => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough(); proc.stderr = new PassThrough(); proc.stdin = new PassThrough();
    proc.pid = 0; proc.exitCode = null; proc.signalCode = null;
    proc.kill = () => { setImmediate(() => proc.emit('exit', null, 'SIGKILL')); return true; };
    proc.stdin.on('data', (d) => {
      for (const line of String(d).split('\n').filter(Boolean)) {
        const req = JSON.parse(line);
        proc.stdout.write(`${runner._test.REPLY_MARK}${JSON.stringify({ id: req.id, ok: true, stdout: '', stderr: 'py-err\n', result: '1', images: [], error: null })}\n`);
      }
    });
    return proc;
  });
  try {
    await runner.executeCell({ notebookPath: nb, code: '1' });
    assert.equal(runner._test.reapIdleKernels(Date.now() + 31 * 60 * 1000), 1);
    const r = await runner.executeCell({ notebookPath: nb, code: '1' });
    assert.equal(r.outputs[0].text, runner._test.REAPED_NOTE);
    assert.equal(r.outputs[1].text, 'py-err\n');
    assert.equal(r.stderr, runner._test.REAPED_NOTE + 'py-err\n');
  } finally { runner._test.setSpawn(null); runner.shutdownAllKernels(); }
});

// ---------------------------------------------------------------- 5. NumberDraftInput unmount
// A tiny hook runtime (state, refs, effects with cleanups) so the real component can be mounted, typed into and unmounted.
function loadDraftInput() {
  let hooks = [];
  let idx = 0;
  let effects = [];
  const reactStub = {
    default: { createElement: () => null },
    useState(init) {
      const i = idx++;
      if (!(i in hooks)) hooks[i] = typeof init === 'function' ? init() : init;
      return [hooks[i], (v) => { hooks[i] = typeof v === 'function' ? v(hooks[i]) : v; }];
    },
    useRef(init) { const i = idx++; if (!(i in hooks)) hooks[i] = { current: init }; return hooks[i]; },
    useEffect(fn, deps) {
      const i = idx++;
      const prev = hooks[i];
      const changed = !prev || !deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) { hooks[i] = { deps: deps || [], cleanup: prev && prev.cleanup }; effects.push(() => { if (prev && prev.cleanup) prev.cleanup(); hooks[i].cleanup = fn(); }); }
    },
    useCallback: (fn) => fn, useMemo: (fn) => fn(),
  };
  const out = esbuild.transformSync(src('src/components/settings/EditorBehaviourCard.jsx'), { loader: 'jsx', format: 'cjs', target: 'node20', jsx: 'automatic' });
  const mod = { exports: {} };
  const req = (id) => {
    if (id === 'react') return reactStub;
    if (id === 'react/jsx-runtime') return { jsx: (type, props) => props, jsxs: (type, props) => props, Fragment: 'f' };
    if (id.startsWith('.')) return new Proxy({}, { get: () => () => null });
    return require(id);
  };
  new Function('require', 'module', 'exports', out.code)(req, mod, mod.exports);
  const mount = (props) => {
    hooks = []; effects = [];
    let el;
    const render = (p) => { idx = 0; el = mod.exports.NumberDraftInput(p); const run = effects; effects = []; run.forEach((f) => f()); return el; };
    render(props);
    return {
      get el() { return el; },
      rerender: render,
      unmount() { for (const h of hooks) if (h && typeof h.cleanup === 'function') h.cleanup(); },
    };
  };
  return { mod: mod.exports, mount };
}

test('5. NumberDraftInput live={false} saves a valid draft when it unmounts (Escape closes the modal)', () => {
  const { mod, mount } = loadDraftInput();
  const port = { min: 1, max: 65535, integer: true, clamp: false, live: false };
  const type = (m, v, props) => { m.el.onChange({ target: { value: v }, nativeEvent: { inputType: 'insertText' } }); m.rerender(props); };

  // Typed a valid port, closed without blur/Enter: saved once.
  let saved = [];
  let props = { ...port, value: 9222, onCommit: (n) => saved.push(n) };
  let m = mount(props);
  type(m, '9333', props);
  assert.deepEqual(saved, [], 'live={false}: nothing saved while typing');
  m.unmount();
  assert.deepEqual(saved, [9333]);

  // An invalid draft (out of range, clamp off) is not saved.
  saved = [];
  m = mount(props);
  type(m, '70000', props);
  m.unmount();
  assert.deepEqual(saved, []);

  // No edit -> nothing saved; an edit already committed by Enter is not saved twice.
  saved = [];
  m = mount(props);
  m.unmount();
  assert.deepEqual(saved, []);
  m = mount(props);
  type(m, '9444', props);
  m.el.onKeyDown({ key: 'Enter', currentTarget: { value: '9444' } });
  assert.deepEqual(saved, [9444]);
  props = { ...props, value: 9444 };
  m.rerender(props);
  m.unmount();
  assert.deepEqual(saved, [9444]);

  // A live field is unchanged (it already saves valid values while typing).
  saved = [];
  const live = { min: 8, max: 32, value: 14, onCommit: (n) => saved.push(n) };
  m = mount(live);
  type(m, '1', live);
  m.unmount();
  assert.deepEqual(saved, []);

  // The pure rule.
  assert.equal(mod.numberDraftUnmountCommit('9333', 9222, port, true), 9333);
  assert.equal(mod.numberDraftUnmountCommit('9333', 9222, port, false), null);
  assert.equal(mod.numberDraftUnmountCommit('9222', 9222, port, true), null);
  assert.equal(mod.numberDraftUnmountCommit('', 9222, port, true), null);
  assert.equal(mod.numberDraftUnmountCommit('9333', 9222, { ...port, live: true }, true), null);
});
