'use strict';

const { Worker } = require('worker_threads');

const MAX_OUTPUT_BYTES = 32 * 1024;
const DEFAULT_TIMEOUT_MS = 15000;

const ALLOWED_BRIDGES = new Set(['read', 'glob', 'grep', 'codebaseSearch', 'write', 'edit', 'multiEdit']);

const WORKER_BOOTSTRAP = `
'use strict';
const { parentPort, workerData } = require('worker_threads');
const vm = require('vm');

const logs = [];
let logBytes = 0;
const maxBytes = workerData.maxOutputBytes || 32768;
const pushLog = (prefix, args) => {
  const line = (prefix ? prefix + ' ' : '') + args.map((a) => {
    if (typeof a === 'string') return a;
    try { return JSON.stringify(a); } catch { return String(a); }
  }).join(' ');
  const b = Buffer.byteLength(line + '\\n', 'utf8');
  if (logBytes + b <= maxBytes) {
    logs.push(line);
    logBytes += b;
  } else if (logBytes < maxBytes) {
    // Say so and keep the start: a line that did not fit vanished without a word (hunt 61).
    logs.push(line.slice(0, Math.max(0, Math.floor((maxBytes - logBytes) / 4))) + '\\n...[output cut: more than ' + Math.round(maxBytes / 1024) + ' KB]');
    logBytes = maxBytes;
  }
};

let nextId = 1;
const pending = new Map();
parentPort.on('message', (msg) => {
  if (!msg || msg.id == null || !pending.has(msg.id)) return;
  const p = pending.get(msg.id);
  pending.delete(msg.id);
  if (msg.error) p.reject(new Error(msg.error));
  else p.resolve(msg.result);
});

const callBridge = (method, args) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject });
  parentPort.postMessage({ type: 'call', id, method, args: args || {} });
});

// The script runs in a fresh vm context that holds no object from the
// worker's own realm. Every builtin it sees (Array, Function, Promise...) is
// the context's own, so codeGeneration.strings=false really blocks
// Array.constructor('return process')(). The host functions below never reach
// script code: the setup function (compiled inside the context) captures them
// in closures and they only ever exchange primitive strings, so no worker
// realm object (and no worker realm Function constructor) leaks in.
const hostBridge = (method, argsJson, onOk, onErr) => {
  try {
    if (typeof method !== 'string' || typeof onOk !== 'function' || typeof onErr !== 'function') return;
    let args = {};
    try { args = typeof argsJson === 'string' ? JSON.parse(argsJson) : {}; } catch { args = {}; }
    callBridge(method, args).then((result) => {
      let txt = null;
      try { txt = result === undefined ? null : JSON.stringify(result); } catch { txt = null; }
      try { onOk(typeof txt === 'string' ? txt : null); } catch {}
    }, (err) => {
      try { onErr(String((err && err.message) || err)); } catch {}
    });
  } catch {}
};
const hostLog = (prefix, line) => {
  try { pushLog(typeof prefix === 'string' ? prefix : '', [typeof line === 'string' ? line : '']); } catch {}
};
let finished = false;
const hostDone = (text) => {
  if (finished) return;
  finished = true;
  parentPort.postMessage({ type: 'done', result: typeof text === 'string' ? text : null, logs: logs.join('\\n') });
};
const hostFail = (text) => {
  if (finished) return;
  finished = true;
  parentPort.postMessage({ type: 'error', error: typeof text === 'string' ? text : 'Script failed.', logs: logs.join('\\n') });
};

function contextSetup(bridge, log, done, fail) {
  'use strict';
  const P = Promise;
  const then = Promise.prototype.then;
  const apply = Reflect.apply;
  const parse = JSON.parse;
  const stringify = JSON.stringify;
  const Str = String;
  const Err = Error;
  const map = Array.prototype.map;
  const join = Array.prototype.join;
  const callBridge = (method, a) => {
    let s = '{}';
    try { s = stringify(a === undefined ? {} : a); } catch (e) { return P.reject(new Err('tool arguments must be JSON')); }
    return new P((res, rej) => {
      bridge(method, typeof s === 'string' ? s : '{}', (txt) => {
        try { res(txt == null ? undefined : parse(txt)); } catch (e) { rej(e); }
      }, (msg) => rej(new Err(Str(msg))));
    });
  };
  const fmt = (args) => apply(join, apply(map, args, [(a) => {
    if (typeof a === 'string') return a;
    try { const j = stringify(a); return j === undefined ? Str(a) : j; } catch (e) { try { return Str(a); } catch (e2) { return '[unprintable]'; } }
  }]), [' ']);
  globalThis.tools = {
    read: (a) => callBridge('read', a),
    glob: (a) => callBridge('glob', a),
    grep: (a) => callBridge('grep', a),
    codebaseSearch: (a) => callBridge('codebaseSearch', a),
    write: (a) => callBridge('write', a),
    edit: (a) => callBridge('edit', a),
    multiEdit: (a) => callBridge('multiEdit', a),
  };
  globalThis.console = {
    log: (...a) => log('', fmt(a)),
    warn: (...a) => log('[warn]', fmt(a)),
    error: (...a) => log('[err]', fmt(a)),
  };
  return (p) => {
    apply(then, p, [(v) => {
      let out = null;
      try {
        if (v === undefined || v === null) out = null;
        else if (typeof v === 'string') out = v;
        else { const j = stringify(v, null, 2); out = typeof j === 'string' ? j : Str(v); }
      } catch (e) { try { out = Str(v); } catch (e2) { out = '[unprintable result]'; } }
      done(out);
    }, (err) => {
      let text = 'Script failed.';
      try { text = Str((err && err.stack) ? err.stack : err); } catch (e) {}
      fail(text);
    }]);
  };
}

(async () => {
  try {
    const wrapped = '(async () => {\\n' + workerData.code + '\\n})()';
    const ctx = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
    const setup = vm.runInContext('(' + contextSetup.toString() + ')', ctx);
    const attach = setup(hostBridge, hostLog, hostDone, hostFail);
    const ret = vm.runInContext(wrapped, ctx, { timeout: workerData.timeoutMs || 15000 });
    attach(ret);
  } catch (err) {
    hostFail((err && err.stack) ? String(err.stack) : String(err));
  }
})();
`;

function runToolScript({
  code,
  cwd,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxOutputBytes = MAX_OUTPUT_BYTES,
  callHostTool,
} = {}) {
  const src = String(code || '').trim();
  if (!src) return Promise.resolve({ ok: false, error: 'RunToolScript requires a non-empty "code" script.' });
  if (typeof callHostTool !== 'function') {
    return Promise.resolve({ ok: false, error: 'Host tool bridge unavailable.' });
  }

  return new Promise((resolve) => {
    const limitMs = Math.min(Math.max(500, Number(timeoutMs) || DEFAULT_TIMEOUT_MS), 60000);
    let settled = false;
    const worker = new Worker(WORKER_BOOTSTRAP, {
      eval: true,
      workerData: { code: src, timeoutMs: limitMs, maxOutputBytes, cwd },
      resourceLimits: {
        maxOldGenerationSizeMb: 128,
        maxYoungGenerationSizeMb: 32,
      },
    });

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { worker.terminate(); } catch (_) {}
      resolve(payload);
    };

    // Hunt 61: the clock stands still while a tool call is open. A Write that waits for the user's yes used to run
    // the script into its time limit; the model was told it failed and the approved write still happened.
    let timer = null;
    let left = limitMs;
    let since = 0;
    let openCalls = 0;
    const startClock = () => {
      since = Date.now();
      timer = setTimeout(() => {
        finish({ ok: false, error: `RunToolScript timed out after ${limitMs}ms.` });
      }, left);
      if (timer && typeof timer.unref === 'function') timer.unref();
    };
    const stopClock = () => { clearTimeout(timer); left = Math.max(1, left - (Date.now() - since)); };
    startClock();

    worker.on('message', async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'call') {
        if (!ALLOWED_BRIDGES.has(msg.method)) {
          worker.postMessage({ id: msg.id, error: `Disallowed tool bridge method: ${msg.method}` });
          return;
        }
        if (openCalls++ === 0) stopClock();
        try {
          const out = await callHostTool(msg.method, msg.args || {});
          worker.postMessage({ id: msg.id, result: out });
        } catch (err) {
          worker.postMessage({ id: msg.id, error: err && err.message ? err.message : String(err) });
        } finally {
          if (--openCalls === 0 && !settled) startClock();
        }
        return;
      }
      if (msg.type === 'done') {
        const retText = msg.result == null ? '' : (typeof msg.result === 'string' ? msg.result : JSON.stringify(msg.result, null, 2));
        const combined = [msg.logs, retText].filter(Boolean).join('\n').trim().slice(0, maxOutputBytes);
        finish({ ok: true, output: combined || '(script completed with no output)' });
        return;
      }
      if (msg.type === 'error') {
        const combined = [msg.logs, `Script error: ${msg.error}`].filter(Boolean).join('\n').slice(0, maxOutputBytes);
        finish({ ok: false, error: combined });
      }
    });

    worker.on('error', (err) => {
      finish({ ok: false, error: `Worker error: ${err && err.message ? err.message : String(err)}` });
    });
    worker.on('exit', (exitCode) => {
      if (!settled) {
        finish({ ok: false, error: `RunToolScript worker exited unexpectedly (code ${exitCode}).` });
      }
    });
  });
}

module.exports = {
  MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
  runToolScript,
};
