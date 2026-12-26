'use strict';
// The back end starts sooner when V8 finds its modules already compiled. scripts/tauri/code-cache.js makes one file of that
// (app/code.cache) at packing time, with the Node that ships. V8 runs what stands there without comparing it with the source,
// so it is part of what the seal covers (src/seal.rs), it is read only after that check, nothing is ever written to it (this is
// why Node's own compile cache is not used: it writes into its folder), and the licence files are always compiled anew.
// A file that is missing or of another Node changes nothing but the time.
const fs = require('fs');
const Module = require('module');
const path = require('path');
const vm = require('vm');

const NAME = 'code.cache';
const never = (rel) => /(^|\/)license[^/]*\.js$/.test(rel) || !/\.c?js$/.test(rel);
const relative = (root, file) => path.relative(root, file).split(path.sep).join('/');
const same = () => `${process.versions.v8} ${process.platform} ${process.arch}`;

/** A module as Node runs it, from a script that V8 may already know. */
function run(mod, script, filename) {
  const need = (id) => mod.require(id);
  need.resolve = (request, options) => Module._resolveFilename(request, mod, false, options);
  need.resolve.paths = (request) => Module._resolveLookupPaths(request, mod);
  need.main = process.mainModule; need.extensions = Module._extensions; need.cache = Module._cache;
  return Reflect.apply(script.runInThisContext({ displayErrors: true }), mod.exports, [mod.exports, need, mod, filename, path.dirname(filename)]);
}
const compile = (code, filename, cachedData) => new vm.Script(Module.wrap(code), { filename, cachedData, importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER });

/** From here on modules below `root` come from its cache. Gives what happens, for the tests. */
function use(root) {
  const seen = { used: 0, refused: 0 };
  let index; let bytes;
  try {
    const all = fs.readFileSync(path.join(root, NAME)); const n = all.readUInt32LE(0);
    const head = JSON.parse(all.toString('utf8', 4, 4 + n)); if (head.made !== same()) return seen;
    index = new Map(Object.entries(head.files)); bytes = all.subarray(4 + n);
  } catch (_) { return seen; }
  const real = Module.prototype._compile;
  Module.prototype._compile = function (code, filename, ...more) {
    const at = path.isAbsolute(filename) ? index.get(relative(root, filename)) : null;
    if (!at || code.length !== at[2]) return Reflect.apply(real, this, [code, filename, ...more]);
    const script = compile(code, filename, bytes.subarray(at[0], at[0] + at[1]));
    seen[script.cachedDataRejected ? 'refused' : 'used'] += 1;
    return run(this, script, filename);
  };
  return seen;
}

/** At packing time: remembers what is compiled below `root`; the function it gives writes the file and says what is in it. */
function record(root) {
  const made = new Map(); const real = Module.prototype._compile;
  Module.prototype._compile = function (code, filename, ...more) {
    const rel = relative(root, filename);
    if (rel.startsWith('..') || never(rel) || code.startsWith('#!')) return Reflect.apply(real, this, [code, filename, ...more]);
    let script; try { script = compile(code, filename); } catch (_) { return Reflect.apply(real, this, [code, filename, ...more]); } // an ES module: Node's own way
    made.set(rel, [script, code.length]);
    return run(this, script, filename);
  };
  return () => {
    const files = {}; const parts = []; let at = 0;
    for (const [rel, [script, length]] of [...made].sort(([a], [b]) => (a < b ? -1 : 1))) { const d = script.createCachedData(); files[rel] = [at, d.length, length]; parts.push(d); at += d.length; } // with the functions that have run
    const head = Buffer.from(JSON.stringify({ made: same(), files })); const n = Buffer.alloc(4); n.writeUInt32LE(head.length);
    fs.writeFileSync(path.join(root, NAME), Buffer.concat([n, head, ...parts]));
    return { files: made.size, bytes: at };
  };
}

module.exports = { use, record, NAME };
