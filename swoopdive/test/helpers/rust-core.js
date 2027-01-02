'use strict';
/**
 * Puts the Rust core in the place of the JavaScript modules that are ported: `SWOOPDIVE_CORE=rust node --require ./test/helpers/rust-core.js --test test/<file>`; easier: `node core/test.js <module>`.
 * SWOOPDIVE_CORE: `rust` functions and objects in place, `wire` plain data by the door of the app (JSON) where the arguments are plain, `js` or nothing: JavaScript.
 * SWOOPDIVE_PROCESSES=rust: the modules of SwoopDive, in JavaScript or in Rust, get the `child_process` that is written in Rust (core/src/js/programs.rs) in the place of Node's; the tests themselves keep Node's.
 * What is ported stands in core/ported/<module>.json: { module, exports, tests, left }. An export that is not in the list stays JavaScript, and that is counted and told, never silent.
 */
const fs = require('fs'); const path = require('path'); const Module = require('module');

const ROOT = path.join(__dirname, '..', '..'); const LISTS = path.join(ROOT, 'core', 'ported'); const MODE = process.env.SWOOPDIVE_CORE || 'js'; const LIB = { darwin: 'libswoopdive_core_node.dylib', win32: 'swoopdive_core_node.dll' }[process.platform] || 'libswoopdive_core_node.so';
const target = process.env.CARGO_TARGET_DIR || path.join(ROOT, 'target');
const nameOf = (file) => { const r = path.relative(ROOT, file).split(path.sep).join('/'); const m = /^(src|app\/lib)\/([\w-]+)\.js$/.exec(r); return m ? (m[1] === 'src' ? m[2] : `app/${m[2]}`) : ''; };
const fileOf = (name) => path.join(ROOT, name.startsWith('app/') ? `app/lib/${name.slice(4)}.js` : `src/${name}.js`);
const lists = new Map(); try { for (const f of fs.readdirSync(LISTS, { recursive: true })) if (String(f).endsWith('.json')) { const j = JSON.parse(fs.readFileSync(path.join(LISTS, String(f)), 'utf8')); lists.set(nameOf(path.join(ROOT, j.module)), j); } } catch (e) { if (e.code !== 'ENOENT') throw e; }

const count = { rust: {}, js: {}, wire: {} }; const add = (o, k) => { o[k] = (o[k] || 0) + 1; };
let addon = null;
function core() {
  if (addon) return addon; const m = { exports: {} };
  const file = process.env.SWOOPDIVE_CORE_LIB || ['debug', 'release'].map((d) => path.join(target, d, LIB)).filter((f) => fs.existsSync(f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  if (!file) throw new Error(`the Rust core is not built: cargo build (looked in ${target})`);
  process.dlopen(m, file); addon = m.exports; addon.start((n) => (OWN && /^(?:node:)?child_process$/.test(n) ? programs() : require(n)), (name) => { const f = fileOf(name); if (!fs.existsSync(f)) throw new Error(`no such module: ${name}`); return require(f); }); return addon;
}
/** The `child_process` of Rust. What a test puts into Node's in the place of a function counts here too. */
const OWN = process.env.SWOOPDIVE_PROCESSES === 'rust'; const NODE = require('child_process'); const was = { ...NODE }; let own = null;
function programs() { if (!own) { const mine = core().programs(); own = new Proxy(mine, { get: (o, k) => (NODE[k] !== was[k] ? NODE[k] : o[k]) }); } return own; }
if (OWN) { const load = Module._load; Module._load = function (request, parent, ...more) { return /^(?:node:)?child_process$/.test(request) && parent && parent.filename && nameOf(parent.filename) ? programs() : load.call(this, request, parent, ...more); }; }
/** Only data, without functions, instances and circles: then it may go as JSON. */
const plain = (v, deep = 0) => v === null || ['undefined', 'boolean', 'number', 'string'].includes(typeof v) || (typeof v === 'object' && deep < 12 && (Array.isArray(v) ? v.every((x) => plain(x, deep + 1)) : Object.getPrototypeOf(v) === Object.prototype && Object.values(v).every((x) => plain(x, deep + 1))));
const pack = (v) => (v === undefined ? { $: 'undefined' } : typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0)) ? { $: Object.is(v, -0) ? '-0' : String(v) } : Array.isArray(v) ? v.map(pack) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, pack(x)])) : v);
const free = new FinalizationRegistry((id) => { try { core().call('free', `[${id}]`); } catch (_) {} });
function open(v, body) {
  if (Array.isArray(v)) return v.map((x) => open(x, body)); if (!v || typeof v !== 'object') return v;
  switch (v.$) {
    case 'undefined': return undefined; case 'NaN': case 'Infinity': case '-Infinity': return Number(v.$); case '-0': return -0; case 'body': return body.subarray(v.from, v.to); case 'regex': return new RegExp(v.source, v.flags);
    case 'fn': { const f = (...a) => wire(`#${v.id}`, a); free.register(f, v.id); return f; }
    case 'obj': { const o = open(v.data, body); for (const k of v.fns) o[k] = (...a) => wire(`#${v.id}.${k}`, a); free.register(o, v.id); return o; }
    default: return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, open(x, body)]));
  }
}
function wire(op, args) { const [json, body] = core().call(op, JSON.stringify(pack(args)), Buffer.alloc(0)); return open(JSON.parse(json), body); }

/** The module as the tests are to see it: the listed exports from Rust, the others from JavaScript. */
function rust(name, { mode = 'rust', real = require(fileOf(name)), counted = true } = {}) {
  const list = lists.get(name); const made = core().load(name); if (!made) throw new Error(`${name} is not in the built core: cargo build, or the file is missing in core/src`);
  const missing = Object.keys(real).filter((k) => !list.exports.includes(k) && !(list.left && k in list.left)); if (missing.length) throw new Error(`${name}: core/ported does not say what is with ${missing.join(', ')}: in "exports" (Rust) or in "left" (JavaScript, with the reason)`);
  const one = (k, f, on) => { const g = function (...a) { if (counted) add(count[on], `${name}.${k}`); if (on === 'js') return f.apply(this, a); if (mode === 'wire' && a.every((x) => plain(x))) { if (counted) add(count.wire, `${name}.${k}`); return wire(`${name}.${k}`, a); } return f.apply(this, a); }; Object.defineProperty(g, 'name', { value: f.name || k }); return g; };
  const out = typeof real === 'function' ? one('()', list.exports.includes('()') ? made : real, list.exports.includes('()') ? 'rust' : 'js') : {};
  for (const k of Object.keys(real)) {
    const on = list.exports.includes(k) ? 'rust' : 'js'; const v = on === 'rust' ? made[k] : real[k]; if (on === 'rust' && v === undefined && real[k] !== undefined) throw new Error(`${name}.${k} is listed as ported, but Rust does not export it`);
    if (typeof v !== typeof real[k]) throw new Error(`${name}.${k} is a ${typeof v} in Rust and a ${typeof real[k]} in JavaScript`);
    const isClass = typeof v === 'function' && /^class\b/.test(Function.prototype.toString.call(v)); out[k] = typeof v === 'function' && !isClass ? Object.assign(one(k, v, on), v) : v;
  }
  return out;
}

if (MODE === 'rust' || MODE === 'wire') {
  const load = Module._load; const done = new Map();
  Module._load = function (request, parent, ...more) {
    const real = load.call(this, request, parent, ...more); if (!lists.size || typeof request !== 'string' || !/^[./]|^[A-Za-z]:/.test(request)) return real;
    let file = ''; try { file = Module._resolveFilename(request, parent, ...more); } catch (_) { return real; } const name = nameOf(file); if (!lists.has(name)) return real;
    if (Module._cache[file] && !Module._cache[file].loaded) return real; // in a circle: what is there so far
    if (!done.has(real)) done.set(real, rust(name, { mode: MODE, real })); return done.get(real);
  };
  process.on('exit', () => { // for core/test.js, one line a process; by hand it is told here
    const file = process.env.SWOOPDIVE_CORE_REPORT; if (!Object.keys(count.rust).length && !Object.keys(count.js).length) return; const line = JSON.stringify({ mode: MODE, script: process.argv[1] || '', ...count });
    if (file) fs.appendFileSync(file, `${line}\n`); else { const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0); process.stderr.write(`core: ${sum(count.rust)} calls went to Rust, ${sum(count.js)} stayed in JavaScript${sum(count.js) ? ` (${Object.entries(count.js).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}\n`); }
  });
}
if (MODE === 'record') { // for core/compare.js: what the tests call the JavaScript with, as far as it is plain data
  const load = Module._load; const name = process.env.SWOOPDIVE_CORE_RECORD; const file = process.env.SWOOPDIVE_CORE_REPORT; const seen = new Set(); let done = null;
  Module._load = function (request, parent, ...more) {
    const real = load.call(this, request, parent, ...more); if (typeof request !== 'string' || !/^[./]|^[A-Za-z]:/.test(request)) return real; let at = ''; try { at = Module._resolveFilename(request, parent, ...more); } catch (_) { return real; } if (nameOf(at) !== name || (Module._cache[at] && !Module._cache[at].loaded)) return real;
    if (!done) done = Object.fromEntries(Object.entries(real).map(([k, f]) => [k, typeof f !== 'function' ? f : Object.assign(function (...a) { if (seen.size < 4000 && a.every((x) => plain(x))) { const l = JSON.stringify([k, pack(a)]); if (l.length < 60000 && !seen.has(l)) { seen.add(l); fs.appendFileSync(file, `${l}\n`); } } return f.apply(this, a); }, f)])); return done;
  };
}
module.exports = { open, plain, programs, core, rust, wire, lists, nameOf, fileOf, ROOT, js: (name) => require(fileOf(name)) };
