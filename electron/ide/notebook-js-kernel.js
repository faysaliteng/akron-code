'use strict';
// The JavaScript kernel of a notebook: a process of its own, one for each notebook, started by notebook-runner.js. It used to
// run inside the app: a cell that never ended held the whole app for up to 30 seconds, and "Interrupt" could not reach it.
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');

// Cells do not get the real `process`: process.exit() in a cell would end the kernel and its variables.
// This proxy keeps the read-only parts.
// Hunt 51: process.stdout / process.stderr are thin writers into the cell's output (libraries such as
// debug or progress bars write there), and env is the real process.env (write-through), so a cell
// that sets process.env.FOO and then spawns a child passes it on (cells can already spawn processes).
const BLOCKED_PROCESS_METHODS = ['exit', 'kill', 'abort', 'reallyExit', 'chdir', 'dlopen', 'binding', '_linkedBinding', 'setuid', 'setgid', 'seteuid', 'setegid', 'setgroups', 'initgroups', 'disconnect', 'send'];
function makeSafeProcess(cwd, sink = {}) {
  const blocked = (name) => function notAvailable() {
    const e = new Error(`process.${name}() is not available in notebooks`);
    e.name = 'NotAvailableError';
    throw e;
  };
  const writer = (fn) => {
    const w = {
      write(s, enc, cb) {
        try { if (typeof fn === 'function') fn(Buffer.isBuffer(s) || s instanceof Uint8Array ? Buffer.from(s).toString('utf8') : String(s)); } catch (_) {}
        const done = typeof enc === 'function' ? enc : cb;
        if (typeof done === 'function') { try { done(); } catch (_) {} }
        return true;
      },
      isTTY: false,
      columns: 80,
      rows: 24,
      writable: true,
      on() { return w; },
      once() { return w; },
      off() { return w; },
      removeListener() { return w; },
      end() {},
    };
    return Object.freeze(w);
  };
  const versions = { ...process.versions };
  const safe = {
    env: process.env,
    argv: [...process.argv],
    execArgv: [],
    platform: process.platform,
    arch: process.arch,
    version: process.version,
    versions,
    release: { ...(process.release || {}) },
    cwd: () => cwd,
    hrtime: Object.assign((t) => process.hrtime(t), { bigint: () => process.hrtime.bigint() }),
    nextTick: (fn, ...args) => process.nextTick(fn, ...args),
    memoryUsage: Object.assign(() => process.memoryUsage(), { rss: () => process.memoryUsage.rss() }),
    uptime: () => process.uptime(),
    cpuUsage: (prev) => process.cpuUsage(prev),
    // Read only: umask(mask) would change the whole app's file mode mask.
    umask(mask) {
      if (mask !== undefined) blocked('umask')();
      return process.umask();
    },
    emitWarning: () => {},
    on() { return safe; },
    once() { return safe; },
    off() { return safe; },
    removeListener() { return safe; },
    exitCode: undefined,
    stdout: writer(sink.stdout),
    stderr: writer(sink.stderr),
  };
  for (const name of ['getuid', 'getgid', 'geteuid', 'getegid']) {
    if (typeof process[name] === 'function') safe[name] = () => process[name]();
  }
  for (const name of BLOCKED_PROCESS_METHODS) safe[name] = blocked(name);
  for (const name of ['title', 'argv0', 'pid', 'ppid', 'execPath']) {
    Object.defineProperty(safe, name, { get: () => process[name], enumerable: true });
  }
  Object.defineProperty(safe, 'mainModule', { value: undefined });
  return Object.freeze(safe);
}

/** The variables of one notebook, and how a cell is run with them. */
function kernel(workCwd) {
  let reqObj = require;
  try { reqObj = createRequire(path.join(workCwd, 'notebook.js')); } catch (_) {}
  let stdout = '';
  let stderr = '';
  const stops = new Set(); // what ends the cells that wait for something
  const interrupted = () => Object.assign(new Error('The cell was interrupted.'), { name: 'KeyboardInterrupt', stack: 'KeyboardInterrupt: The cell was interrupted.' });

  const customConsole = {
    log: (...a) => { stdout += a.map((x) => (typeof x === 'string' ? x : require('util').inspect(x))).join(' ') + '\n'; },
    info: (...a) => { stdout += a.map((x) => (typeof x === 'string' ? x : require('util').inspect(x))).join(' ') + '\n'; },
    warn: (...a) => { stderr += a.map((x) => (typeof x === 'string' ? x : require('util').inspect(x))).join(' ') + '\n'; },
    error: (...a) => { stderr += a.map((x) => (typeof x === 'string' ? x : require('util').inspect(x))).join(' ') + '\n'; },
  };
  const safeProcess = makeSafeProcess(workCwd, {
    stdout: (t) => { stdout += t; },
    stderr: (t) => { stderr += t; },
  });
  // require('process') must hand back the same safe proxy, not the real object.
  const baseReq = reqObj;
  const cellRequire = Object.assign(
    (id) => (id === 'process' || id === 'node:process' ? safeProcess : baseReq(id)),
    { resolve: baseReq.resolve, cache: baseReq.cache },
  );
  const ctx = vm.createContext({
    console: customConsole,
    require: cellRequire,
    process: safeProcess,
    Buffer,
    setTimeout,
    clearTimeout,
    URL,
    TextEncoder,
    TextDecoder,
  });

  return {
    stop() { for (const s of [...stops]) s(); },
    async run(code, timeoutMs = 30000) {
      stdout = '';
      stderr = '';
      try {
        let tmr; let stop;
        const val = await Promise.race([
          Promise.resolve(vm.runInContext(String(code || ''), ctx, { timeout: timeoutMs, breakOnSigint: true })),
          new Promise((_, rej) => { stops.add(stop = () => rej(interrupted())); }),
          new Promise((_, rej) => {
            tmr = setTimeout(() => {
              const e = new Error(`Cell execution timed out after ${timeoutMs}ms.`);
              e.name = 'TimeoutError';
              rej(e);
            }, timeoutMs);
            if (tmr.unref) tmr.unref();
          }),
        ]).finally(() => { clearTimeout(tmr); stops.delete(stop); });
        return {
          ok: true,
          stdout,
          stderr,
          result: val !== undefined ? (typeof val === 'string' ? val : require('util').inspect(val)) : null,
          images: [],
          error: null,
        };
      } catch (e0) {
        const err = e0 && e0.code === 'ERR_SCRIPT_EXECUTION_INTERRUPTED' ? interrupted() : e0;
        return {
          ok: false,
          stdout,
          stderr,
          result: null,
          images: [],
          error: { ename: (err && err.name) || 'Error', evalue: (err && err.message) || String(err), traceback: String((err && err.stack) || err).split('\n') },
        };
      }
    },
  };
}

if (require.main === module && process.send) {
  delete process.env.ELECTRON_RUN_AS_NODE; // only for this start, not for what a cell starts
  const k = kernel(process.cwd());
  process.on('SIGINT', () => k.stop()); // a cell that computes is broken off by `breakOnSigint`, one that waits by this
  process.on('uncaughtException', () => {}); // a timer of an earlier cell that fails takes no variables with it
  process.on('unhandledRejection', () => {});
  process.on('disconnect', () => process.exit(0)); // the app is gone
  process.on('message', async (m) => {
    if (m && m.stop) { k.stop(); return; }
    const res = await k.run(m.code, m.timeoutMs);
    if (process.connected) process.send({ id: m.id, res });
  });
}

module.exports = { makeSafeProcess, BLOCKED_PROCESS_METHODS, kernel };
