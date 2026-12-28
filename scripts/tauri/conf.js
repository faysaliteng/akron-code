'use strict';
// Tauri's configuration as `tauri build` and `tauri bundle` see it: src-tauri/tauri.conf.json with what every --config
// lays over it (a file or JSON, as a merge patch, RFC 7396). The scripts that pack by themselves (appimage.js, msix.js,
// release.js) need the same names as Tauri: the released app is "Akron Code", a test build has a name of its own.
const fs = require('fs');
const path = require('path');

const TAURI = path.join(__dirname, '..', '..', 'src-tauri');
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** RFC 7396: null takes away, objects are merged, everything else replaces. */
function patch(to, by) {
  if (!plain(by)) return by;
  const out = plain(to) ? { ...to } : {};
  for (const [k, v] of Object.entries(by)) if (v === null) delete out[k]; else out[k] = patch(out[k], v);
  return out;
}

/** The values of every --config (-c) among the arguments of the command line, in their order. */
function overlays(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^(?:--config|-c)(?:=(.*))?$/s.exec(args[i]);
    if (m) out.push(m[1] !== undefined ? m[1] : args[++i]);
  }
  return out;
}

/** `cwd`: where Tauri is called, from which the paths of the files count. */
function read(args = [], { cwd = process.cwd(), base = path.join(TAURI, 'tauri.conf.json') } = {}) {
  const all = overlays(args).map((c) => JSON.parse(/^\s*\{/.test(c) ? c : fs.readFileSync(path.resolve(cwd, c), 'utf8')));
  return all.reduce(patch, JSON.parse(fs.readFileSync(base, 'utf8')));
}

/** The name of the program file, without .exe: Cargo's, unless the configuration gives another. */
const program = (conf) => conf.mainBinaryName || 'akron-code';

module.exports = { patch, overlays, read, program };
