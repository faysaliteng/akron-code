'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawn } = require('child_process');
const { createRequire } = require('module');

// Every reply line starts with this marker, so output a cell's child process writes straight to fd 1
// (os.system("printf x"), a C extension) cannot glue itself onto the reply and hide it.
const REPLY_MARK = '\u001eAKNB1:';
const REPLY_MARK_PY = '\\x1eAKNB1:'; // the same marker, written as a Python string escape
const STDERR_TAIL_MAX = 8192;
const IDLE_REAP_MS = 30 * 60 * 1000;
const IDLE_SWEEP_MS = 60 * 1000;
// Hunt 52: bounds for the kernel's unfinished stdout line. A partial line that is not a reply (a
// child process printing progress bars with \r and no newline, or binary) is never shown, so only a
// short tail is kept once it passes PARTIAL_JUNK_MAX (enough to catch a marker split across chunks).
// A reply line (marker + JSON) is kept whole up to REPLY_LINE_MAX, because it carries the cell's
// full stdout and base64 images; a reply past that is dropped and its cell gets a clear error
// instead of the main process running out of string length.
const PARTIAL_JUNK_MAX = 4 * 1024 * 1024;
const REPLY_LINE_MAX = 64 * 1024 * 1024;

const PYTHON_DRIVER = [
  'import sys, json, io, traceback, base64, ast, contextlib, signal',
  'signal.signal(signal.SIGINT, signal.SIG_IGN)',
  'try:',
  '    import matplotlib',
  '    matplotlib.use("Agg")',
  '    import matplotlib.pyplot as _ak_plt',
  'except Exception:',
  '    _ak_plt = None',
  '_ak_ns = {"__name__": "__main__"}',
  `_AK_MARK = "${REPLY_MARK_PY}"`,
  'while True:',
  '    line = sys.stdin.readline()',
  '    if not line:',
  '        break',
  '    line = line.strip()',
  '    if not line:',
  '        continue',
  '    try:',
  '        req = json.loads(line)',
  '    except Exception as e:',
  '        sys.stdout.write("\\n" + _AK_MARK + json.dumps({"id": None, "ok": False, "error": str(e)}) + "\\n")',
  '        sys.stdout.flush()',
  '        continue',
  '    rid = req.get("id")',
  '    code = req.get("code", "")',
  '    out_buf, err_buf = io.StringIO(), io.StringIO()',
  '    result_text = None',
  '    error_obj = None',
  '    images = []',
  '    try:',
  '        tree = ast.parse(code, mode="exec")',
  '        last_expr = None',
  '        if tree.body and isinstance(tree.body[-1], ast.Expr):',
  '            last_expr = ast.Expression(body=tree.body.pop().value)',
  '            ast.fix_missing_locations(last_expr)',
  '        signal.signal(signal.SIGINT, signal.default_int_handler)',
  '        try:',
  '            with contextlib.redirect_stdout(out_buf), contextlib.redirect_stderr(err_buf):',
  '                if tree.body:',
  '                    exec(compile(tree, "<notebook>", "exec"), _ak_ns)',
  '                if last_expr is not None:',
  '                    val = eval(compile(last_expr, "<notebook>", "eval"), _ak_ns)',
  '                    if val is not None:',
  '                        result_text = repr(val)',
  '        finally:',
  '            signal.signal(signal.SIGINT, signal.SIG_IGN)',
  '        if _ak_plt is not None:',
  '            for fnum in list(_ak_plt.get_fignums()):',
  '                fig = _ak_plt.figure(fnum)',
  '                bio = io.BytesIO()',
  '                fig.savefig(bio, format="png", bbox_inches="tight")',
  '                images.append(base64.b64encode(bio.getvalue()).decode("ascii"))',
  '            _ak_plt.close("all")',
  '    except (Exception, KeyboardInterrupt) as ex:',
  '        error_obj = {"ename": type(ex).__name__, "evalue": str(ex), "traceback": traceback.format_exc().splitlines()}',
  '    signal.signal(signal.SIGINT, signal.SIG_IGN)',
  '    sys.stdout.write("\\n" + _AK_MARK + json.dumps({"id": rid, "ok": error_obj is None, "stdout": out_buf.getvalue(), "stderr": err_buf.getvalue(), "result": result_text, "images": images, "error": error_obj}) + "\\n")',
  '    sys.stdout.flush()',
].join('\n');

const kernels = new Map(); // key (notebookPath::lang) -> kernel state

function kernelKey(notebookPath, kernel = 'python') {
  return `${path.resolve(String(notebookPath || 'untitled.ipynb'))}::${kernel}`;
}

function emptyNotebook() {
  return {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: { name: 'python3', display_name: 'Python 3', language: 'python' },
      language_info: { name: 'python' },
    },
    cells: [
      { id: 'cell_1', cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source: '' },
    ],
  };
}

function normalizeSource(src) {
  if (Array.isArray(src)) return src.join('');
  return String(src == null ? '' : src);
}

function parseNotebook(rawJson) {
  let nb;
  try { nb = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson; } catch (_) { nb = null; }
  if (!nb || !Array.isArray(nb.cells)) return emptyNotebook();
  return {
    ...nb,
    nbformat: Number(nb.nbformat) || 4,
    nbformat_minor: nb.nbformat_minor != null && Number.isFinite(Number(nb.nbformat_minor)) ? Number(nb.nbformat_minor) : 5,
    metadata: nb.metadata && typeof nb.metadata === 'object' ? nb.metadata : emptyNotebook().metadata,
    cells: nb.cells.map((c, idx) => {
      c = c && typeof c === 'object' ? c : {};
      const type = c.cell_type === 'markdown' ? 'markdown' : c.cell_type === 'raw' ? 'raw' : 'code';
      const out = { ...c, id: c.id || `cell_${idx + 1}`, cell_type: type, metadata: c.metadata || {}, source: normalizeSource(c.source) };
      if (type === 'code') {
        out.execution_count = c.execution_count != null ? c.execution_count : null;
        out.outputs = Array.isArray(c.outputs) ? c.outputs : [];
      } else {
        delete out.execution_count;
        delete out.outputs;
      }
      return out;
    }),
  };
}

function serializeNotebook(nb) {
  const clean = parseNotebook(nb);
  return JSON.stringify({
    ...clean,
    cells: clean.cells.map((c) => ({ ...c, source: String(c.source).split(/(?<=\n)/) })),
  }, null, 2) + '\n';
}

const { resolvePythonBin } = require('../python-bin');
const lifecycle = require('../lifecycle');
const { StringDecoder } = require('string_decoder');

let interruptGraceMs = 2000;
let spawnImpl = spawn;
let idleReapMs = IDLE_REAP_MS;
let reaperTimer = null;

/** Parse one stdout line into a kernel reply, or null. Tolerates child output glued in front of it. */
function parseReplyLine(line) {
  const text = String(line || '');
  const at = text.lastIndexOf(REPLY_MARK);
  if (at >= 0) {
    try { return JSON.parse(text.slice(at + REPLY_MARK.length)); } catch (_) { return null; }
  }
  // Older drivers / stubs: a bare JSON line, possibly with stray output glued in front.
  const trimmed = text.trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch (_) {}
  const j = trimmed.indexOf('{"id"');
  if (j > 0) { try { return JSON.parse(trimmed.slice(j)); } catch (_) {} }
  return null;
}

/**
 * Split the kernel's stdout into lines for `onLine`, with bounded memory (hunt 52). Each chunk is
 * searched for '\n' on its own, so a long line arriving in many chunks costs linear time instead of
 * re-splitting the whole buffer every chunk. An unfinished line that is not a reply (no marker) is cut
 * to a short tail once it passes `junkMax`: such output is never shown, and the tail still catches a
 * marker split across chunks. A reply line (marker + JSON, which carries the cell's whole stdout and
 * base64 images) is kept whole up to `replyMax`; past that it is discarded up to its newline and
 * `onOversize(id)` fails that cell instead of growing a string until the main process runs out.
 */
function createReplyLineReader(onLine, onOversize, { junkMax = PARTIAL_JUNK_MAX, replyMax = REPLY_LINE_MAX } = {}) {
  let partial = '';
  let partialIsReply = false; // partial starts with REPLY_MARK
  let discarding = false; // inside an oversize reply: drop text until its newline
  let oversizeId = null;
  return {
    push(text) {
      text = String(text || '');
      let start = 0;
      let nl;
      while ((nl = text.indexOf('\n', start)) >= 0) {
        const seg = text.slice(start, nl);
        start = nl + 1;
        if (discarding) {
          discarding = false;
          const id = oversizeId;
          oversizeId = null;
          if (id && typeof onOversize === 'function') onOversize(id);
          continue;
        }
        const line = partial + seg;
        partial = '';
        partialIsReply = false;
        onLine(line);
      }
      if (start >= text.length || discarding) return;
      partial += text.slice(start);
      if (!partialIsReply && partial.length > junkMax) {
        const at = partial.lastIndexOf(REPLY_MARK);
        if (at >= 0) {
          // Child output glued in front of a reply is ignored by parseReplyLine anyway.
          partial = partial.slice(at);
          partialIsReply = true;
        } else {
          partial = partial.slice(-(REPLY_MARK.length - 1));
        }
      }
      if (partialIsReply && partial.length > replyMax) {
        const m = /^\{"id":\s*"([^"\\]{1,200})"/.exec(partial.slice(REPLY_MARK.length, REPLY_MARK.length + 260));
        oversizeId = m ? m[1] : null;
        discarding = true;
        partial = '';
        partialIsReply = false;
      }
    },
    pendingLength: () => partial.length,
  };
}

/** End a kernel process and anything its cells started (subprocess, multiprocessing workers). */
function killKernelProc(proc) {
  if (!proc) return;
  if (Number(proc.pid) > 0 && proc.exitCode == null && proc.signalCode == null) {
    try { lifecycle.killTree(proc, { signal: 'SIGKILL' }); return; } catch (_) {}
  }
  try { proc.kill('SIGKILL'); } catch (_) {}
}

function pythonMissingMessage(pyBin, err) {
  const code = err && err.code ? err.code : '';
  if (code === 'ENOENT') {
    return `Python was not found (${pyBin}). Install Python 3 and make sure python3 is on your PATH, then run the cell again.`;
  }
  return `The Python kernel could not start (${pyBin}: ${(err && err.message) || code || 'unknown error'}).`;
}

function startPythonKernel(key, cwd) {
  const pyBin = resolvePythonBin();
  let proc;
  try {
    proc = spawnImpl(pyBin, ['-u', '-c', PYTHON_DRIVER], {
      cwd: cwd && fs.existsSync(cwd) ? cwd : process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
  } catch (err) {
    // spawn can throw synchronously (bad cwd/argument): report it like a missing interpreter.
    const failMsg = pythonMissingMessage(pyBin, err);
    const failed = {
      type: 'python', proc: null, cwd, dead: true, lastUsed: Date.now(), busy: () => false,
      nextCount: () => 0,
      run: async () => ({ ok: false, stdout: '', stderr: '', images: [], result: null, error: { ename: 'KernelError', evalue: failMsg, traceback: [] } }),
      interrupt: () => false,
      dispose: () => {},
    };
    return failed;
  }
  try { lifecycle.track(proc, 'notebook:python'); } catch (_) {}
  const decoder = new StringDecoder('utf8');
  let stderrTail = '';
  let reqSeq = 0;
  let execCount = 0;
  let spawnError = null;
  let ended = false;
  const pending = new Map();
  const timedOut = new Map();

  const onReply = (msg) => {
    if (!msg || typeof msg !== 'object' || !msg.id) return;
    // A run that just settled counts as use, so a cell that ran past the idle limit is not reaped
    // a minute after it finishes.
    kObj.lastUsed = Math.max(kObj.lastUsed || 0, Date.now());
    if (timedOut.has(msg.id)) {
      const done = timedOut.get(msg.id);
      timedOut.delete(msg.id);
      done(false, msg);
    } else if (pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      entry.resolve(msg);
    }
  };

  const reader = createReplyLineReader((line) => onReply(parseReplyLine(line)), (id) => onReply({
    id, ok: false, stdout: '', stderr: '', images: [], result: null, error: {
      ename: 'OutputTooLarge',
      evalue: `The cell's output was larger than ${Math.round(REPLY_LINE_MAX / (1024 * 1024))} MB and was dropped. Print less (or write it to a file) and run the cell again; the kernel and its variables are kept.`,
      traceback: [],
    },
  }));
  if (proc.stdout) {
    proc.stdout.on('data', (chunk) => {
      reader.push(typeof chunk === 'string' ? chunk : decoder.write(chunk));
    });
    proc.stdout.on('error', () => {});
  }
  // Drain stderr: an undrained pipe fills at ~64 KB and blocks the kernel mid-cell. Keep a tail
  // for the "kernel stopped" message.
  if (proc.stderr) {
    proc.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + String(chunk)).slice(-STDERR_TAIL_MAX);
    });
    proc.stderr.on('error', () => {});
  }
  // EPIPE on a dead kernel's stdin is an 'error' event: without a listener it would crash main.
  if (proc.stdin && typeof proc.stdin.on === 'function') proc.stdin.on('error', () => {});

  const tailNote = () => {
    const t = stderrTail.trim().split('\n').slice(-6).join('\n').trim();
    return t ? `\n${t.slice(-1500)}` : '';
  };

  // Settle every waiting cell and forget the kernel. Runs once, on 'error', 'exit' or 'close'.
  const teardown = (evalue, ename) => {
    if (ended) return;
    ended = true;
    kObj.dead = true;
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      entry.resolve({ ok: false, stdout: '', stderr: '', images: [], result: null, error: { ename, evalue, traceback: [] } });
    }
    pending.clear();
    for (const [, done] of timedOut) done(true);
    timedOut.clear();
    if (kernels.get(key) === kObj) kernels.delete(key);
  };

  proc.on('error', (err) => {
    spawnError = err;
    teardown(pythonMissingMessage(pyBin, err), err && err.code === 'ENOENT' ? 'PythonNotFound' : 'KernelError');
  });
  proc.on('exit', (code, signal) => {
    if (spawnError) return;
    const how = signal ? `signal ${signal}` : `code ${code}`;
    teardown(`The kernel stopped (Python exited with ${how}); it will restart on the next run and variables from earlier cells are lost.${tailNote()}`, 'KernelExited');
  });
  proc.on('close', (code, signal) => {
    if (spawnError) return;
    const how = signal ? `signal ${signal}` : `code ${code}`;
    teardown(`The kernel stopped (Python exited with ${how}); it will restart on the next run and variables from earlier cells are lost.${tailNote()}`, 'KernelExited');
  });

  const kObj = {
    type: 'python',
    proc,
    cwd,
    lastUsed: Date.now(),
    busy: () => pending.size > 0 || timedOut.size > 0,
    nextCount: () => ++execCount,
    run(code, timeoutMs = 30000) {
      kObj.lastUsed = Date.now();
      const id = `py_${++reqSeq}_${Date.now().toString(36)}`;
      return new Promise((resolve) => {
        if (ended) {
          resolve({ ok: false, stdout: '', stderr: '', images: [], result: null, error: { ename: 'KernelExited', evalue: spawnError ? pythonMissingMessage(pyBin, spawnError) : 'The kernel stopped; run the cell again to start a new one.', traceback: [] } });
          return;
        }
        const timer = setTimeout(() => {
          pending.delete(id);
          const finish = (note, reply) => {
            const r = reply && typeof reply === 'object' ? reply : {};
            const re = r.error && typeof r.error === 'object' ? r.error : null;
            resolve({
              ...r,
              ok: false,
              stdout: r.stdout || '',
              stderr: r.stderr || '',
              images: r.images || [],
              result: null,
              error: {
                ename: 'TimeoutError',
                evalue: `Cell execution timed out after ${timeoutMs}ms. ${note}`,
                traceback: re && Array.isArray(re.traceback) ? re.traceback : [],
              },
            });
          };
          // Interrupt the stuck cell so the single-threaded kernel is usable again.
          let settled = false;
          const killTimer = setTimeout(() => {
            if (settled) return;
            settled = true;
            timedOut.delete(id);
            try { kObj.dispose(); } catch (_) {}
            finish('The kernel did not respond to the interrupt and was restarted; variables from earlier cells are lost.');
          }, interruptGraceMs);
          if (killTimer.unref) killTimer.unref();
          timedOut.set(id, (exited, reply) => {
            if (settled) return;
            settled = true;
            clearTimeout(killTimer);
            finish(exited
              ? 'The kernel exited and was restarted; variables from earlier cells are lost.'
              : 'The cell was interrupted.', reply);
          });
          try { proc.kill('SIGINT'); } catch (_) {}
        }, timeoutMs);
        if (timer.unref) timer.unref();
        pending.set(id, { resolve, timer });
        const fail = (err) => {
          if (!pending.has(id)) return;
          clearTimeout(timer);
          pending.delete(id);
          resolve({ ok: false, stdout: '', stderr: '', images: [], result: null, error: { ename: 'WriteError', evalue: `Could not send the cell to the kernel: ${(err && err.message) || err}`, traceback: [] } });
        };
        try {
          if (!proc.stdin || proc.stdin.destroyed || proc.stdin.writable === false) throw new Error('the kernel input is closed');
          proc.stdin.write(JSON.stringify({ id, code }) + '\n', (err) => { if (err) fail(err); });
        } catch (err) {
          fail(err);
        }
      });
    },
    interrupt() {
      if (kObj.dead) return false;
      try { proc.kill('SIGINT'); return true; } catch (_) { return false; }
    },
    dispose() {
      killKernelProc(proc);
      if (kernels.get(key) === kObj) kernels.delete(key);
    },
  };
  kernels.set(key, kObj);
  ensureReaper();
  return kObj;
}

const REAPED_NOTE = 'The kernel was stopped after 30 minutes idle; earlier variables are gone — run the earlier cells again.\n';
const reaped = new Set(); // kernel keys the idle reaper stopped; cleared by the next run or a restart

/** Stop kernels nobody has used for `idleReapMs` (a closed notebook tab must not keep Python alive forever). */
function reapIdleKernels(now = Date.now()) {
  let n = 0;
  for (const [key, k] of [...kernels.entries()]) {
    const busy = typeof k.busy === 'function' && k.busy();
    // A busy kernel is in use right now: refresh it, so a cell that ran longer than the idle limit
    // gets the full idle window after it finishes instead of being reaped at the next sweep.
    if (busy) { k.lastUsed = now; continue; }
    if (now - (k.lastUsed || 0) > idleReapMs) {
      try { k.dispose(); } catch (_) {}
      if (kernels.get(key) === k) kernels.delete(key);
      // Hunt 51: remember it, so the next run says why earlier variables are gone.
      reaped.add(key);
      n++;
    }
  }
  if (!kernels.size && reaperTimer) { clearInterval(reaperTimer); reaperTimer = null; }
  return n;
}

function ensureReaper() {
  if (reaperTimer) return;
  reaperTimer = setInterval(() => { try { reapIdleKernels(); } catch (_) {} }, IDLE_SWEEP_MS);
  if (reaperTimer.unref) reaperTimer.unref();
}

// The JS kernel runs inside Akron's main process, so cells must not get the real `process`:
// process.exit() in a cell would quit the whole app. This proxy keeps the read-only parts.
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

function startJsKernel(key, cwd) {
  const workCwd = cwd && fs.existsSync(cwd) ? cwd : process.cwd();
  let reqObj = require;
  try { reqObj = createRequire(path.join(workCwd, 'notebook.js')); } catch (_) {}
  let stdout = '';
  let stderr = '';
  let execCount = 0;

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

  let running = 0;
  const kObj = {
    type: 'javascript',
    cwd: workCwd,
    lastUsed: Date.now(),
    busy: () => running > 0,
    nextCount: () => ++execCount,
    async run(code, timeoutMs = 30000) {
      kObj.lastUsed = Date.now();
      running++;
      stdout = '';
      stderr = '';
      try {
        let tmr;
        const val = await Promise.race([
          Promise.resolve(vm.runInContext(String(code || ''), ctx, { timeout: timeoutMs })),
          new Promise((_, rej) => {
            tmr = setTimeout(() => {
              const e = new Error(`Cell execution timed out after ${timeoutMs}ms.`);
              e.name = 'TimeoutError';
              rej(e);
            }, timeoutMs);
            if (tmr.unref) tmr.unref();
          }),
        ]).finally(() => clearTimeout(tmr));
        return {
          ok: true,
          stdout,
          stderr,
          result: val !== undefined ? (typeof val === 'string' ? val : require('util').inspect(val)) : null,
          images: [],
          error: null,
        };
      } catch (err) {
        return {
          ok: false,
          stdout,
          stderr,
          result: null,
          images: [],
          error: { ename: (err && err.name) || 'Error', evalue: (err && err.message) || String(err), traceback: String((err && err.stack) || err).split('\n') },
        };
      } finally {
        running = Math.max(0, running - 1);
        kObj.lastUsed = Date.now();
      }
    },
    interrupt() { return false; },
    dispose() { if (kernels.get(key) === kObj) kernels.delete(key); },
  };
  kernels.set(key, kObj);
  ensureReaper();
  return kObj;
}

function buildNbOutputs(res, count) {
  const outputs = [];
  if (res.stdout) outputs.push({ output_type: 'stream', name: 'stdout', text: res.stdout });
  if (res.stderr) outputs.push({ output_type: 'stream', name: 'stderr', text: res.stderr });
  for (const imgB64 of (res.images || [])) {
    outputs.push({ output_type: 'display_data', data: { 'image/png': imgB64 }, metadata: {} });
  }
  if (res.result != null) {
    outputs.push({
      output_type: 'execute_result',
      execution_count: count,
      data: { 'text/plain': String(res.result) },
      metadata: {},
    });
  }
  if (res.error) {
    outputs.push({
      output_type: 'error',
      ename: res.error.ename || 'Error',
      evalue: res.error.evalue || 'Execution failed',
      traceback: res.error.traceback || [],
    });
  }
  return outputs;
}

async function executeCell({ notebookPath = 'untitled.ipynb', cwd = process.cwd(), kernel = 'python', code = '', timeoutMs = 30000 } = {}) {
  const lang = kernel === 'javascript' || kernel === 'node' ? 'javascript' : 'python';
  const key = kernelKey(notebookPath, lang);
  let k = kernels.get(key);
  let reapedNote = '';
  if (!k) {
    if (reaped.has(key)) { reaped.delete(key); reapedNote = REAPED_NOTE; }
    k = lang === 'javascript' ? startJsKernel(key, cwd) : startPythonKernel(key, cwd);
  }
  const executionCount = k.nextCount();
  const res = await k.run(String(code || ''), timeoutMs);
  const outputs = buildNbOutputs(res, executionCount);
  // The idle note goes first in this cell's output, ahead of whatever the cell printed.
  if (reapedNote) outputs.unshift({ output_type: 'stream', name: 'stderr', text: reapedNote });
  return {
    ok: res.ok !== false && !res.error,
    kernel: lang,
    executionCount,
    outputs,
    stdout: res.stdout || '',
    stderr: reapedNote + (res.stderr || ''),
    result: res.result != null ? res.result : null,
    images: res.images || [],
    error: res.error || null,
  };
}

function interruptKernel(notebookPath, kernel = 'python') {
  const key = kernelKey(notebookPath, kernel === 'javascript' || kernel === 'node' ? 'javascript' : 'python');
  const k = kernels.get(key);
  if (!k) return { ok: false, error: 'Kernel not running' };
  return { ok: k.interrupt() };
}

function restartKernel(notebookPath, kernel = 'python') {
  const lang = kernel === 'javascript' || kernel === 'node' ? 'javascript' : 'python';
  const key = kernelKey(notebookPath, lang);
  const k = kernels.get(key);
  if (k) k.dispose();
  reaped.delete(key); // a deliberate restart needs no idle note
  return { ok: true, restarted: lang };
}

function kernelStatus(notebookPath) {
  const py = kernels.has(kernelKey(notebookPath, 'python'));
  const js = kernels.has(kernelKey(notebookPath, 'javascript'));
  return { python: py ? 'idle' : 'stopped', javascript: js ? 'idle' : 'stopped' };
}

function shutdownAllKernels() {
  for (const k of [...kernels.values()]) {
    try { k.dispose(); } catch (_) {}
  }
  kernels.clear();
  reaped.clear();
}

module.exports = {
  _test: {
    setSpawn(f) { spawnImpl = f || spawn; },
    setGrace(ms) { interruptGraceMs = ms; },
    setIdleReapMs(ms) { idleReapMs = ms == null ? IDLE_REAP_MS : ms; },
    reapIdleKernels,
    parseReplyLine,
    createReplyLineReader,
    makeSafeProcess,
    kernelCount: () => kernels.size,
    wasReaped: (notebookPath, kernel = 'python') => reaped.has(kernelKey(notebookPath, kernel === 'javascript' || kernel === 'node' ? 'javascript' : 'python')),
    REAPED_NOTE,
    REPLY_MARK,
  },
  parseNotebook,
  serializeNotebook,
  executeCell,
  interruptKernel,
  restartKernel,
  kernelStatus,
  shutdownAllKernels,
};
