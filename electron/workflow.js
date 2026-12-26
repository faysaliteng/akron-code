'use strict';
// Akron Bot — Workflow DSL (Claude Code `Workflow` parity).
//
// Claude Code's Workflow tool takes a self-contained JavaScript script that
// MUST begin with
//
//     export const meta = { name, description, phases }   // pure literal
//
// and then a body written against four globals:
//
//     agent(promptOrOpts, maybeOpts?) -> result
//     parallel([ () => agent(...), () => agent(...) ]) -> [results]
//     pipeline(items, fn, fn, ...) -> [results]     // each stage is a function
//     phase(name)                                   // progress marker
//
// Because the script is a real program, a workflow can express arbitrary
// control flow — fan-out, barriers, loops, conditional branches — instead of
// being limited to a fixed schema. That is the whole point of the tool.
//
// We evaluate the script in a fresh `vm` realm with exactly those globals (all built inside that
// realm), no filesystem/process access and no eval, and read the meta literal without running it.
// Every invocation persists its script + a per-call result cache; resuming a
// run (`resumeFromRunId`) replays cached `agent()` results whose (prompt, opts)
// are unchanged, so a failed tail does not re-spend the whole budget.
//
//   ~/.autobot/workflows/<runId>/script.js
//   ~/.autobot/workflows/<runId>/cache.json
//   ~/.autobot/workflows/<runId>/transcript.jsonl

const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const crypto = require('crypto');
const budgetPool = require('./budget');

// Test isolation: HELIO_WF_TEST_HOME redirects the whole workflow store so tests
// never touch the real ~/.autobot/workflows.
// AUTOBOT_HOME too: a test or demo copy with its own data folder wrote workflows into the real ~/.autobot.
const ROOT = process.env.HELIO_WF_TEST_HOME
  ? path.join(process.env.HELIO_WF_TEST_HOME, '.autobot', 'workflows')
  : path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'workflows');
const PHASES = ['Explore', 'Design', 'Review', 'Implement', 'Verify'];

function ensureDir(d) { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); }
function writeJSON(file, v) { ensureDir(path.dirname(file)); fs.writeFileSync(file, JSON.stringify(v, null, 2)); }
function readJSON(file, fb) { try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {} return fb; }

function newRunId() {
  return 'wf_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
}
// Exactly the shape newRunId() mints. A resume id from the agent's Workflow tool is joined into a folder
// path, so anything else (`..`, `../x`, an absolute path) is refused (5 Dec 2026 path-traversal audit).
const RUN_ID_RE = /^wf_[a-z0-9]{1,16}_[0-9a-f]{6}$/;
function isRunId(id) { return typeof id === 'string' && RUN_ID_RE.test(id); }

function hashCall(c) {
  return crypto.createHash('sha1').update(JSON.stringify(c)).digest('hex').slice(0, 16);
}

// A workflow script uses ESM `export const meta`. vm only runs scripts, so peel
// the export keyword off — nothing else about the script changes.
function normalizeScript(src) {
  let s = String(src || '');
  s = s.replace(/^([ \t]*(?:\/\*[\s\S]*?\*\/\s*)*)export\s+const\s+meta\s*=/m, '$1const meta =');
  s = s.replace(/^([ \t]*(?:\/\*[\s\S]*?\*\/\s*)*)export\s+default\s+/gm, '$1');
  s = s.replace(/^([ \t]*(?:\/\*[\s\S]*?\*\/\s*)*)export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '$1');
  return s;
}

// A strict reader for the meta literal: objects, arrays, strings (no `${}`), numbers, true/false/
// null/undefined/NaN/Infinity, comments and trailing commas. Nothing is evaluated, so an identifier,
// a call, a getter, a method or a computed key is an error instead of code run in the host.
const LIT_IDENT = /^[A-Za-z_$][\w$]*/;
const LIT_NUM = /^(?:0[xX][0-9a-fA-F_]+|0[oO][0-7_]+|0[bB][01_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?)/;
const LIT_WORDS = { true: true, false: false, null: null, undefined: undefined, NaN: NaN, Infinity: Infinity };
function readLiteral(src, start) {
  let i = start;
  const fail = (msg) => { throw new Error(`${msg} (at character ${i - start} of the meta literal)`); };
  const ws = () => {
    for (;;) {
      const c = src[i];
      if (c === undefined) return;
      if (/\s/.test(c) || c === '\ufeff') { i++; continue; }
      if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); if (e < 0) { i = src.length; fail('unclosed comment'); } i = e + 2; continue; }
      return;
    }
  };
  const hex = (n) => { const h = src.slice(i, i + n); if (h.length !== n || !/^[0-9a-fA-F]+$/.test(h)) fail('bad escape'); i += n; return parseInt(h, 16); };
  const str = (q) => {
    i++;
    let out = '';
    for (;;) {
      if (i >= src.length) fail('meta literal is not closed — a string never ends');
      const c = src[i];
      if (c === q) { i++; return out; }
      if (q === '`' && c === '$' && src[i + 1] === '{') fail('template substitutions are not allowed in meta');
      if (q !== '`' && (c === '\n' || c === '\r')) fail('line break inside a string');
      if (c !== '\\') { out += c; i++; continue; }
      const n = src[i + 1];
      i += 2;
      if (n === undefined) fail('meta literal is not closed — a string never ends');
      else if (n === 'n') out += '\n';
      else if (n === 't') out += '\t';
      else if (n === 'r') out += '\r';
      else if (n === 'b') out += '\b';
      else if (n === 'f') out += '\f';
      else if (n === 'v') out += '\v';
      else if (n === '0' && !/[0-9]/.test(src[i] || '')) out += '\0';
      else if (n === 'x') out += String.fromCharCode(hex(2));
      else if (n === 'u' && src[i] === '{') {
        const e = src.indexOf('}', i);
        const h = e > i ? src.slice(i + 1, e) : '';
        if (!/^[0-9a-fA-F]{1,6}$/.test(h) || parseInt(h, 16) > 0x10ffff) fail('bad \\u{} escape');
        out += String.fromCodePoint(parseInt(h, 16));
        i = e + 1;
      } else if (n === 'u') out += String.fromCharCode(hex(4));
      else if (n === '\r') { if (src[i] === '\n') i++; } else if (n === '\n' || n === '\u2028' || n === '\u2029') { /* line continuation */ } else if (/[0-9]/.test(n)) fail('octal escapes are not allowed');
      else out += n;
    }
  };
  const key = () => {
    const c = src[i];
    if (c === '"' || c === "'") return str(c);
    const m = LIT_IDENT.exec(src.slice(i, i + 256)) || /^\d+/.exec(src.slice(i, i + 64));
    if (!m) fail(c === '[' ? 'computed keys are not allowed' : c === '.' ? 'spread is not allowed' : 'expected a property name');
    i += m[0].length;
    return m[0];
  };
  const value = (depth) => {
    if (depth > 64) fail('meta is nested too deeply');
    ws();
    const c = src[i];
    if (c === undefined) fail('meta literal is not closed — check the braces');
    if (c === '{') {
      i++;
      const o = {};
      for (;;) {
        ws();
        if (src[i] === '}') { i++; return o; }
        if (src[i] === undefined) fail('meta literal is not closed — check the braces');
        const k = key();
        ws();
        if (src[i] !== ':') fail(`"${k}" must be followed by ":" and a literal value (shorthand, methods and getters are not allowed)`);
        i++;
        const v = value(depth + 1);
        // defineProperty, so a "__proto__" key is a plain own key, never a prototype swap.
        Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
        ws();
        if (src[i] === ',') { i++; continue; }
        if (src[i] === '}') { i++; return o; }
        fail(src[i] === undefined ? 'meta literal is not closed — check the braces' : 'expected "," or "}"');
      }
    }
    if (c === '[') {
      i++;
      const a = [];
      for (;;) {
        ws();
        if (src[i] === ']') { i++; return a; }
        if (src[i] === ',') fail('array holes are not allowed');
        if (src[i] === undefined) fail('meta literal is not closed — check the brackets');
        a.push(value(depth + 1));
        ws();
        if (src[i] === ',') { i++; continue; }
        if (src[i] === ']') { i++; return a; }
        fail(src[i] === undefined ? 'meta literal is not closed — check the brackets' : 'expected "," or "]"');
      }
    }
    if (c === '"' || c === "'" || c === '`') return str(c);
    let sign = 1;
    if (c === '-' || c === '+') { if (c === '-') sign = -1; i++; ws(); }
    const rest = src.slice(i, i + 400);
    const id = LIT_IDENT.exec(rest);
    if (id) {
      if (!Object.prototype.hasOwnProperty.call(LIT_WORDS, id[0]) || (sign === -1 && typeof LIT_WORDS[id[0]] !== 'number')) {
        fail(`\`${id[0]}\` is not a literal value — meta may not reference variables or call anything`);
      }
      i += id[0].length;
      const w = LIT_WORDS[id[0]];
      return typeof w === 'number' ? sign * w : w;
    }
    const m = LIT_NUM.exec(rest);
    if (!m) fail(`unexpected "${c}" — meta must be a pure literal`);
    i += m[0].length;
    if (/[\w$]/.test(src[i] || '')) fail('malformed number');
    return sign * Number(m[0].replace(/_/g, ''));
  };
  const v = value(0);
  return { value: v, end: i };
}

// Validate the required meta literal before spending any model tokens.
function parseMeta(src) {
  const norm = normalizeScript(src);
  // Find `const meta = {` then scan to the matching brace so single-line and
  // multi-line literals both work (Example's examples are multi-line, but a
  // one-liner is the same thing).
  const startM = /const\s+meta\s*=\s*\{/.exec(norm);
  if (!startM) return { ok: false, error: 'Workflow script must begin with `export const meta = { name, description, phases }` (pure literal, no computed values) followed by the script body using agent()/parallel()/pipeline()/phase().' };
  const open = norm.indexOf('{', startM.index);
  let meta;
  try {
    // Read the literal WITHOUT running it (hunt 58): the old `new Function('return (' + literal + ')')()`
    // ran whatever the meta block held (a call, a getter, an IIFE) in the Electron main process.
    meta = readLiteral(norm, open).value;
  } catch (e) {
    return { ok: false, error: 'meta must be a pure literal: ' + e.message };
  }
  if (!meta || typeof meta !== 'object') return { ok: false, error: 'meta must be an object' };
  if (!meta.name) return { ok: false, error: 'meta.name is required' };
  // Example's contract: `name` and `description` are required; `whenToUse` and
  // `phases` are optional. A phase entry is either a plain string or
  // { title, detail, model }. Normalize both shapes so the rest of the engine
  // never has to care which the author wrote.
  if (!meta.description) return { ok: false, error: 'meta.description is required' };
  const phases = Array.isArray(meta.phases) ? meta.phases : [];
  meta.phases = phases.map((p) => (typeof p === 'string' ? { title: p } : { ...(p || {}) }))
    .filter((p) => p && p.title)
    .map((p) => ({ title: String(p.title), detail: p.detail ? String(p.detail) : '', ...(p.model ? { model: String(p.model) } : {}) }));
  meta.phaseTitles = meta.phases.map((p) => p.title);
  return { ok: true, meta };
}

// ---- sandbox runtime ---------------------------------------------------------
// The script runs in a worker thread (with an empty environment and a heap cap), inside a fresh vm realm
// whose global is a null-prototype object, with string code generation off (no eval / Function).
// Everything the script can touch is built HERE, inside that realm; the bridge to the worker is only
// reachable through this closure and only exchanges strings and numbers (hunt 58). The worker sends a
// heartbeat; when it falls silent for SLICE_MS (a `while (true) { await null }` loop, a CPU loop) or
// the run is stopped, the worker is terminated, so a script can no longer starve the main process.
// (A vm `timeout` alone covers only the synchronous start, and V8 cannot safely interrupt a microtask
// loop in the main process: with async hooks on, that aborts the whole process.)
const SLICE_MS = 60 * 1000;
const WF_RUNTIME = `(function (host, initJson) {
  'use strict';
  const G = globalThis;
  const P = Promise;
  const E = Error;
  const parse = JSON.parse;
  const stringify = JSON.stringify;
  const isArray = Array.isArray;
  const allSettled = P.allSettled.bind(P);
  const pAll = P.all.bind(P);
  const pResolve = P.resolve.bind(P);
  // A script-set Error.prepareStackTrace could read call sites of host frames; pin it.
  try { Object.defineProperty(E, 'prepareStackTrace', { value: undefined, writable: false, configurable: false }); } catch (_) {}
  const init = parse(initJson);
  const ask = (name, payload) => new P((res, rej) => {
    host.call(name, payload, (s) => res(s === undefined ? undefined : parse(s)), (m) => rej(new E(m)));
  });
  const say = (m) => { host.log(m == null ? '' : String(m)); };
  const define = (k, v) => Object.defineProperty(G, k, { value: v, writable: true, configurable: true, enumerable: false });

  define('meta', init.meta);
  define('args', init.args);
  define('phases', init.phases);
  define('agent', async function agent(promptOrOpts, maybeOpts) {
    return ask('agent', stringify({ a: promptOrOpts, b: maybeOpts }));
  });
  define('workflow', async function workflow(ref, childArgs) {
    return ask('workflow', stringify({ ref, args: childArgs }));
  });
  // parallel(): a BARRIER. A thunk that throws resolves to null (the call itself never rejects),
  // so scripts can .filter(Boolean) the results.
  define('parallel', async function parallel(fns) {
    if (!isArray(fns)) throw new E('parallel() requires an array of functions');
    for (const f of fns) if (typeof f !== 'function') throw new E('each parallel() item must be a function, e.g. () => agent(...)');
    const settled = await allSettled(fns.map((f) => pResolve().then(f)));
    return settled.map((x) => (x.status === 'fulfilled' ? x.value : null));
  });
  // pipeline(): NO barrier between stages. Items advance independently, so a stage gets
  // (prevResult, originalItem, index). A stage that throws drops that item to null.
  define('pipeline', async function pipeline(items, ...stages) {
    if (!isArray(items)) throw new E('pipeline() requires an array of items');
    for (const st of stages) if (typeof st !== 'function') throw new E('each pipeline() stage must be a function');
    const runItem = async (item, index) => {
      let v = item;
      for (const stage of stages) {
        try { v = await stage(v, item, index); } catch (_) { return null; }
      }
      return v;
    };
    return pAll(items.map((item, i) => runItem(item, i)));
  });
  define('phase', function phase(name) { return String(host.phase(name ? String(name) : '')); });
  define('log', function log(msg) { say(msg); });
  define('console', { log: (...a) => say(a.map((x) => (typeof x === 'string' ? x : stringify(x))).join(' ')) });
  define('budget', {
    get total() { return host.budgetTotal(); },
    spent() { return host.budgetSpent(); },
    remaining() { return host.budgetRemaining(); },
  });
  // Determinism guards: a resumed run must replay cached results exactly, so a workflow may not
  // read wall-clock time or entropy (Example's runtime throws on these too).
  const WMath = Object.create(Math);
  Object.defineProperty(WMath, 'random', {
    value: function random() { throw new E('Math.random() is not available in a workflow — entropy breaks resume. Vary the agent prompt or label by index instead.'); },
    writable: true, configurable: true,
  });
  define('Math', WMath);
  const RealDate = Date;
  function WorkflowDate(...a) {
    if (!a.length) throw new E('new Date() with no arguments is not available in a workflow — wall-clock time breaks resume. Pass a timestamp in via args.');
    return new RealDate(...a);
  }
  WorkflowDate.prototype = RealDate.prototype;
  WorkflowDate.parse = RealDate.parse;
  WorkflowDate.UTC = RealDate.UTC;
  Object.defineProperty(WorkflowDate, 'now', {
    value: function now() { throw new E('Date.now() is not available in a workflow — wall-clock time breaks resume. Pass a timestamp in via args.'); },
    writable: true, configurable: true,
  });
  define('Date', WorkflowDate);

  const message = (e) => {
    try { return String(e && typeof e === 'object' && 'message' in e ? e.message : e); } catch (_) { return 'workflow script threw'; }
  };
  define('__wfStart', function (fn) {
    delete G.__wfStart;
    (async () => {
      let out;
      try {
        const v = await fn();
        let s;
        try { s = stringify(v); } catch (e) { out = [false, undefined, 'the workflow result is not JSON-serializable: ' + message(e)]; }
        if (!out) out = [true, s, ''];
      } catch (e) {
        out = [false, undefined, message(e)];
      }
      host.done(out[0], out[1], out[2]);
    })();
  });
})`;
// The worker: builds the realm, runs the script, and relays calls to the host. `budget` reads are
// synchronous in the script API, so they block on a SharedArrayBuffer the host answers (Atomics).
const WF_WORKER = `'use strict';
const { parentPort, workerData } = require('worker_threads');
const vm = require('vm');
const d = workerData;
const i32 = new Int32Array(d.sab, 0, 1);
const f64 = new Float64Array(d.sab, 8, 1);
let seen = 0;
let nextId = 1;
let current = d.firstPhase;
const waiting = new Map();
const post = (m) => { try { parentPort.postMessage(m); } catch (_) {} };
parentPort.on('message', (m) => {
  if (!m || m.t !== 'res') return;
  seen += 1;
  const w = waiting.get(m.id);
  waiting.delete(m.id);
  if (w) { try { if (m.ok) w.res(m.s); else w.rej(m.m); } catch (_) {} }
  beatSoon();
});
// A beat is sent from a macrotask, after every microtask the last answer unblocked has run, so it reports
// a settled state (the host reads "all answers seen, nothing pending, not done" as stuck).
function beatSoon() { setImmediate(() => post({ t: 'hb', seen })); }
setInterval(() => post({ t: 'hb', seen }), d.beatMs);
const askBudget = (which) => {
  Atomics.store(i32, 0, 0);
  post({ t: 'budget', which });
  Atomics.wait(i32, 0, 0, 10000);
  return Atomics.load(i32, 0) === 1 ? f64[0] : null;
};
const host = {
  call(name, payload, res, rej) {
    const id = nextId++;
    waiting.set(id, { res, rej });
    post({ t: 'call', id, name: String(name), payload: String(payload) });
  },
  phase(n) { if (n) current = String(n); post({ t: 'phase', n: String(n || '') }); return current; },
  log(m) { post({ t: 'log', m: String(m) }); },
  budgetTotal: () => askBudget(0),
  budgetSpent: () => askBudget(1),
  budgetRemaining: () => askBudget(2),
  done(ok, s, m) { post({ t: 'done', ok: Boolean(ok), s: s === undefined ? undefined : String(s), m: String(m || '') }); },
};
try {
  const ctx = vm.createContext(Object.create(null), { name: 'workflow', codeGeneration: { strings: false, wasm: false } });
  const boot = new vm.Script(d.runtime, { filename: 'workflow-runtime.js' }).runInContext(ctx, { timeout: d.sliceMs });
  boot(host, d.init);
  new vm.Script('__wfStart(async () => {\\n' + d.body + '\\n});', { filename: d.filename }).runInContext(ctx, { timeout: d.sliceMs });
} catch (e) {
  post({ t: 'done', ok: false, m: String((e && e.message) || e) });
}
beatSoon();
`;

function runSandboxed(body, init, bridge, o) {
  const { Worker } = require('worker_threads');
  return new Promise((resolve, reject) => {
    const sliceMs = o.sliceMs;
    const beatMs = Math.max(20, Math.min(250, Math.floor(sliceMs / 4)));
    const sab = new SharedArrayBuffer(16);
    const i32 = new Int32Array(sab, 0, 1);
    const f64 = new Float64Array(sab, 8, 1);
    let finished = false;
    let pending = 0; // calls the script is waiting on
    let sent = 0; // answers sent to the worker
    let lastBeat = Date.now();
    let worker = null;
    let watch = null;
    const tooLong = () => new Error(`Workflow script ran for more than ${sliceMs < 1000 ? sliceMs + ' ms' : Math.round(sliceMs / 1000) + ' s'} without waiting on an agent and was stopped (a busy loop blocks the app).`);
    const onAbort = () => finish(new Error('Workflow stopped.'));
    function finish(err, value) {
      if (finished) return;
      finished = true;
      if (watch) clearInterval(watch);
      if (o.signal && typeof o.signal.removeEventListener === 'function') o.signal.removeEventListener('abort', onAbort);
      if (worker) { try { worker.terminate(); } catch (_) {} }
      if (err) reject(err); else resolve(value);
    }
    if (o.signal && o.signal.aborted) { finish(new Error('Workflow stopped.')); return; }
    const answer = (id, ok, payload) => {
      pending -= 1;
      if (finished) return;
      sent += 1;
      try { worker.postMessage(ok ? { t: 'res', id, ok: true, s: payload } : { t: 'res', id, ok: false, m: payload }); } catch (_) {}
    };
    const num = (fn) => { try { const v = fn(); return v == null ? null : Number(v); } catch (_) { return null; } };
    try {
      worker = new Worker(WF_WORKER, {
        eval: true,
        env: {}, // no API keys or tokens inside the worker
        resourceLimits: { maxOldGenerationSizeMb: 1024 },
        workerData: { sab, runtime: WF_RUNTIME, body, init: JSON.stringify(init), filename: o.filename, sliceMs, beatMs, firstPhase: o.firstPhase || 'Workflow' },
      });
    } catch (e) { finish(e); return; }
    worker.on('message', (m) => {
      if (!m || finished) return;
      if (m.t === 'hb') {
        lastBeat = Date.now();
        // Every answer was read, nothing is outstanding and the script has not finished: it awaits
        // something that can never settle (there are no timers in the sandbox).
        if (m.seen === sent && pending === 0) finish(new Error('Workflow script is waiting on something that can never finish (no agent() call is pending).'));
      } else if (m.t === 'call') {
        pending += 1;
        Promise.resolve()
          .then(() => bridge.call(String(m.name), String(m.payload)))
          .then((v) => {
            let s;
            try { s = v === undefined ? undefined : JSON.stringify(v); } catch (e) {
              answer(m.id, false, 'the result could not be passed to the script: ' + String((e && e.message) || e));
              return;
            }
            answer(m.id, true, s);
          }, (e) => {
            let msg;
            try { msg = String(e && e.message ? e.message : e); } catch (_) { msg = 'workflow call failed'; }
            answer(m.id, false, msg);
          });
      } else if (m.t === 'phase') {
        try { bridge.phase(String(m.n || '')); } catch (_) {}
      } else if (m.t === 'log') {
        try { bridge.log(String(m.m)); } catch (_) {}
      } else if (m.t === 'budget') {
        const v = num([bridge.budgetTotal, bridge.budgetSpent, bridge.budgetRemaining][m.which] || (() => null));
        if (v == null || Number.isNaN(v)) Atomics.store(i32, 0, 2);
        else { f64[0] = v; Atomics.store(i32, 0, 1); }
        Atomics.notify(i32, 0);
      } else if (m.t === 'done') {
        if (!m.ok) { finish(new Error(m.m || 'workflow failed')); return; }
        let v;
        try { v = m.s === undefined ? undefined : JSON.parse(m.s); } catch (e) { finish(e); return; }
        finish(null, v);
      }
    });
    worker.on('error', (e) => finish(e && e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? new Error('Workflow script ran out of memory.') : e));
    worker.on('exit', () => finish(new Error('The workflow worker stopped unexpectedly.')));
    watch = setInterval(() => { if (Date.now() - lastBeat > sliceMs) finish(tooLong()); }, beatMs);
    if (watch.unref) watch.unref();
    if (o.signal && typeof o.signal.addEventListener === 'function') o.signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Run a workflow.
 *
 * @param {object} opts
 * @param {string} [opts.script]     workflow source
 * @param {string} [opts.scriptPath] takes precedence over script/name
 * @param {string} [opts.name]       named workflow in ~/.autobot/workflows/named/
 * @param {string} [opts.args]       task string handed to the script as `args`
 * @param {string} [opts.resumeFromRunId]
 * @param {Function} opts.runAgent   ({prompt, model, tier, schema, cwd}) -> string
 * @param {Function} [opts.emit]     progress sink
 */
async function runWorkflow(opts = {}) {
  const emit = opts.emit || (() => {});
  const runAgent = opts.runAgent;
  if (typeof runAgent !== 'function') {
    return { status: 'error', error: 'Workflow requires an agent runner.' };
  }

  // ---- resolve the script -------------------------------------------------
  let script = opts.script || '';
  let source = 'inline';
  if (opts.scriptPath) {
    const sp = String(opts.scriptPath).replace(/^~(?=$|\/)/, os.homedir());
    if (!fs.existsSync(sp)) return { status: 'error', error: `scriptPath not found: ${sp}` };
    script = fs.readFileSync(sp, 'utf8');
    source = sp;
  } else if (!script && opts.name) {
    const np = path.join(ROOT, 'named', String(opts.name).replace(/[^A-Za-z0-9._-]/g, '') + '.js');
    if (!fs.existsSync(np)) return { status: 'error', error: `No saved workflow named "${opts.name}".` };
    script = fs.readFileSync(np, 'utf8');
    source = np;
  }
  if (!String(script).trim()) {
    return { status: 'error', error: 'No workflow script provided (pass `script`, `scriptPath`, or `name`).' };
  }

  const metaCheck = parseMeta(script);
  if (!metaCheck.ok) return { status: 'error', error: metaCheck.error };
  const meta = metaCheck.meta;

  // ---- run identity + persistence ----------------------------------------
  const resume = opts.resumeFromRunId ? String(opts.resumeFromRunId) : null;
  if (resume && !isRunId(resume)) {
    return { status: 'error', error: `resumeFromRunId "${resume.slice(0, 80)}" is not a workflow run id (expected the runId an earlier Workflow call returned, like wf_<time>_<6 hex>).` };
  }
  const runId = resume || newRunId();
  const dir = path.join(ROOT, runId);
  if (path.dirname(dir) !== ROOT) return { status: 'error', error: 'Workflow run folder must stay inside the workflows folder.' };
  ensureDir(dir);
  fs.writeFileSync(path.join(dir, 'script.js'), script, 'utf8');
  const cacheFile = path.join(dir, 'cache.json');
  const cache = resume ? readJSON(cacheFile, {}) : {};
  const transcriptFile = path.join(dir, 'transcript.jsonl');
  const log = (rec) => {
    try { fs.appendFileSync(transcriptFile, JSON.stringify({ ts: Date.now(), ...rec }) + '\n'); } catch (_) {}
  };
  log({ type: 'start', meta, args: opts.args === undefined ? null : opts.args, resumed: Boolean(resume) });

  // ---- runtime globals ----------------------------------------------------
  // Example caps concurrent agent() calls at min(16, cores-2) per workflow and
  // caps total agents at 1000 as a runaway-loop backstop. Both exist so a
  // 100-item fan-out queues instead of forking 100 subprocesses at once.
  //
  // `shared` is inherited across a nested workflow() call so the child shares the
  // parent's concurrency cap, agent counter and token budget — exactly Example's
  // contract — instead of opening a second independent pool.
  const cores = (os.cpus() || []).length || 4;
  const MAX_CONCURRENT = Math.max(1, Math.min(16, cores - 2));
  const MAX_AGENTS = 1000;
  const shared = opts._shared || {
    maxConcurrent: MAX_CONCURRENT,
    inFlight: 0,
    waiters: [],
    agentCalls: 0,
    depth: 0,
    budget: opts.budget || budgetPool.view(),
  };
  shared.acquire = shared.acquire || (() => new Promise((resolve) => {
    if (shared.inFlight < shared.maxConcurrent) { shared.inFlight++; resolve(); }
    else shared.waiters.push(resolve);
  }));
  shared.release = shared.release || (() => {
    const next = shared.waiters.shift();
    if (next) next(); else shared.inFlight--;
  });
  const acquire = shared.acquire;
  const release = shared.release;

  let currentPhase = meta.phases[0] ? meta.phases[0].title : 'Workflow';
  let agentCalls = 0; // per-workflow count, for the run report
  let cacheHits = 0;
  const callCounts = new Map(); // call hash -> how often this run made that call
  const output = [];

  const runState = { done: false };
  const stopped = () => runState.done || Boolean(opts.signal && opts.signal.aborted);
  const agent = async (promptOrOpts, maybeOpts) => {
    let o;
    if (typeof promptOrOpts === 'string') o = { prompt: promptOrOpts, ...(maybeOpts || {}) };
    else o = { ...(promptOrOpts || {}) };
    const prompt = String(o.prompt || o.task || o.description || '');
    if (!prompt) throw new Error('agent() requires a prompt');
    // A stopped run (Stop button, abort signal, a script that was killed) starts no more agents (hunt 58).
    if (stopped()) throw new Error('Workflow stopped — no further agents are started.');
    // opts.phase pins the progress group explicitly (used inside parallel()/
    // pipeline() stages so concurrent work does not race on global phase()).
    const callPhase = o.phase ? String(o.phase) : currentPhase;
    const call = {
      prompt,
      model: o.model || null,
      tier: o.tier || o.complexity || null,
      schema: o.schema || null,
      cwd: o.cwd || opts.cwd || process.cwd(),
      phase: callPhase,
    };
    // Hunt 61: the cache is for a resumed run. The second identical call of ONE run (a loop: "run the tests and fix
    // what fails" until it passes) got the first answer back without an agent running, forever. The nth call of a
    // kind has its own entry, so a resume still replays them in order.
    const base = hashCall({ prompt: call.prompt, model: call.model, tier: call.tier, schema: call.schema, cwd: call.cwd, ...(o.isolation ? { isolation: o.isolation } : {}), ...(o.agentType ? { agentType: o.agentType } : {}) });
    const nth = (callCounts.get(base) || 0) + 1;
    callCounts.set(base, nth);
    const key = nth === 1 ? base : `${base}#${nth}`;
    if (cache[key] !== undefined) {
      cacheHits++;
      emit({ type: 'workflow', phase: callPhase, status: 'cached', index: agentCalls });
      log({ type: 'agent', phase: callPhase, cached: true, key });
      return cache[key];
    }
    // The token target is a HARD ceiling, not advice: once the shared pool is
    // spent, further agent() calls throw (Example's contract).
    if (shared.budget && shared.budget.total != null) {
      const used = Number(shared.budget.spent()) || 0;
      if (used >= Number(shared.budget.total)) {
        throw new Error(`Token budget exhausted (${used} / ${shared.budget.total} output tokens). The budget is a hard ceiling — return what you have or stop the run.`);
      }
    }
    if (shared.agentCalls >= MAX_AGENTS) {
      throw new Error(`Workflow agent limit reached (${MAX_AGENTS}). This is the runaway-loop backstop — split the workflow up.`);
    }
    shared.agentCalls++;
    agentCalls++;
    const index = agentCalls;
    emit({ type: 'workflow', phase: callPhase, status: 'agent', index, prompt: prompt.slice(0, 160), label: o.label || null, model: call.model, tier: call.tier });
    log({ type: 'agent', phase: callPhase, index, prompt: prompt.slice(0, 400), model: call.model, tier: call.tier });
    await acquire();
    if (stopped()) { release(); throw new Error('Workflow stopped — no further agents are started.'); }
    let res;
    try {
      res = await runAgent({
        prompt,
        model: call.model,
        tier: call.tier,
        schema: call.schema,
        cwd: call.cwd,
        phase: callPhase,
        label: o.label || null,
        isolation: o.isolation || null,
        agentType: o.agentType || null,
      });
    } finally {
      release();
    }
    // A user may skip an agent mid-run; that surfaces as null so the script can
    // `.filter(Boolean)` it, exactly like Example.
    if (res === undefined) res = null;
    cache[key] = res;
    writeJSON(cacheFile, cache); // write-through: a crash keeps finished work
    output.push({ phase: callPhase, index, result: res });
    return res;
  };

  // parallel() and pipeline() are pure orchestration, so they live in the sandbox realm (WF_RUNTIME):
  // a host function handed into the vm would let `.constructor.constructor` reach the host Function.

  const phase = (name) => {
    currentPhase = String(name || currentPhase);
    emit({ type: 'workflow', phase: currentPhase, status: 'phase' });
    log({ type: 'phase', phase: currentPhase });
    return currentPhase;
  };

  // log(): a narrator line above the progress tree.
  const logLine = (msg) => {
    const text = String(msg == null ? '' : msg);
    emit({ type: 'workflow', phase: currentPhase, status: 'log', message: text });
    log({ type: 'log', phase: currentPhase, message: text });
  };

  // The determinism guards (Math.random / Date.now / argless new Date) are built inside the sandbox
  // realm too (WF_RUNTIME), for the same reason.

  // ---- nested workflow() --------------------------------------------------
  // Example allows ONE level of nesting; the child shares this run's concurrency
  // cap, agent counter and token budget, and returns whatever it returns.
  const childWorkflow = async (ref, childArgs) => {
    if (shared.depth >= 1) {
      throw new Error('workflow() cannot be nested more than one level deep.');
    }
    let o;
    if (typeof ref === 'string') o = { name: ref };
    else if (ref && typeof ref === 'object') o = { name: ref.name, scriptPath: ref.scriptPath || ref.script_path };
    else throw new Error('workflow() expects a saved workflow name or { scriptPath }.');
    if (!o.name && !o.scriptPath) throw new Error('workflow() expects a saved workflow name or { scriptPath }.');
    emit({ type: 'workflow', phase: currentPhase, status: 'workflow-start', name: o.name || o.scriptPath, runId });
    shared.depth++;
    try {
      const out = await runWorkflow({
        name: o.name,
        scriptPath: o.scriptPath,
        args: childArgs,
        cwd: opts.cwd,
        runAgent,
        emit: (e) => emit({ ...e, parentRunId: runId }),
        signal: opts.signal,
        sliceTimeoutMs: opts.sliceTimeoutMs,
        budget: shared.budget,
        _shared: shared,
      });
      if (out.status !== 'completed') {
        throw new Error(`workflow(${o.name || o.scriptPath}) failed: ${out.error || out.status}`);
      }
      return out.result;
    } finally {
      shared.depth--;
    }
  };

  // ---- the sandbox --------------------------------------------------------
  // Only primitives cross into the vm (hunt 58). The script sees context-realm wrappers built by
  // WF_RUNTIME; they hand JSON strings to `bridge` and get JSON strings back, so no host object,
  // function or promise is ever reachable from the script (no `agent.constructor.constructor`).
  const num = (v) => (v == null ? null : Number(v));
  const bridge = {
    call(name, payload) {
      const p = JSON.parse(payload);
      if (name === 'agent') return agent(p.a, p.b);
      if (name === 'workflow') return childWorkflow(p.ref, p.args);
      throw new Error('unknown workflow call');
    },
    phase: (n) => phase(n),
    log: (m) => { logLine(m); },
    budgetTotal: () => num(shared.budget && shared.budget.total),
    budgetSpent: () => num(shared.budget && typeof shared.budget.spent === 'function' ? shared.budget.spent() : null),
    budgetRemaining: () => num(shared.budget && typeof shared.budget.remaining === 'function' ? shared.budget.remaining() : null),
  };

  const strippedComments = String(script || '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const hadExportDefault = /(?:^|\n)\s*export\s+default\s+/.test(strippedComments);
  let body = hadExportDefault
    ? String(script || '')
        .replace(/\bexport\s+const\s+meta\s*=/, 'const meta =')
        .replace(/\bexport\s+default\s+/g, 'const __wfDefault = ')
        .replace(/\bexport\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/g, '')
    : normalizeScript(script);
  if (hadExportDefault) {
    body += '\n; if (typeof __wfDefault === "function") return await __wfDefault(args); if (typeof __wfDefault !== "undefined") return __wfDefault;';
  }

  let result;
  let error = null;
  const startedAt = Date.now();
  try {
    result = await runSandboxed(body, {
      // `args` is passed as data — arrays/objects stay arrays/objects, exactly like Example (a
      // JSON-encoded string would reach the script as one string and `args.map` would throw).
      meta,
      args: opts.args,
      phases: PHASES.slice(),
    }, bridge, {
      filename: `${runId}/script.js`,
      signal: opts.signal,
      sliceMs: Number(opts.sliceTimeoutMs) > 0 ? Number(opts.sliceTimeoutMs) : SLICE_MS,
      firstPhase: currentPhase,
    });
  } catch (e) {
    error = e && e.message ? e.message : String(e);
  }
  runState.done = true;
  const durationMs = Date.now() - startedAt;

  if (!error && agentCalls === 0 && cacheHits === 0 && result === undefined) {
    error = 'Workflow script completed without calling agent() or returning a value. Invoke agent()/parallel()/pipeline() or return a result.';
  }

  log({ type: error ? 'error' : 'done', error, durationMs, agentCalls, cacheHits });
  emit({ type: 'workflow', phase: currentPhase, status: error ? 'error' : 'done', error, agentCalls, cacheHits });

  if (error) {
    return { status: 'error', error, runId, scriptPath: path.join(dir, 'script.js'), transcriptDir: dir, agentCalls, cacheHits };
  }

  // A workflow may return a string (the answer) or an object (a report).
  let summary;
  if (typeof result === 'string') summary = result;
  else if (result && typeof result === 'object') summary = JSON.stringify(result, null, 2);
  else summary = output.length ? String(output[output.length - 1].result) : '(workflow completed)';

  return {
    status: 'completed',
    runId,
    summary,
    scriptPath: path.join(dir, 'script.js'),
    transcriptDir: dir,
    agentCalls,
    cacheHits,
    durationMs,
    phases: meta.phases,
    result,
    output,
  };
}

// Save a script under a name so `Workflow({name})` can replay it later.
function saveNamedWorkflow(name, script) {
  const n = String(name || '').replace(/[^A-Za-z0-9._-]/g, '');
  if (!n) return { ok: false, error: 'name required' };
  const file = path.join(ROOT, 'named', n + '.js');
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, String(script || ''), 'utf8');
  return { ok: true, path: file };
}

function listNamedWorkflows() {
  const dir = path.join(ROOT, 'named');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const m = parseMeta(src);
    return { name: f.replace(/\.js$/, ''), description: m.ok ? m.meta.description : '', phases: m.ok ? m.meta.phases : [] };
  });
}

module.exports = { runWorkflow, parseMeta, normalizeScript, saveNamedWorkflow, listNamedWorkflows, isRunId, ROOT };
