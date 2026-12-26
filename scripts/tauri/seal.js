'use strict';
// The seal of the app part. Electron refuses an app.asar that was changed (its "asar integrity" fuse); the Tauri build
// has loose files, so the shell does that itself: `app.seal` lists every file of <Resources>/app with its SHA-256, the
// digest of that list is compiled into the shell (src-tauri/build.rs), and src-tauri/src/seal.rs checks list and files
// before the back end may begin. A file that was changed, taken away or added stops the start.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { walk } = require('./stage');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** The list as text: one line "<sha256>  <path>" per file, sorted by the bytes of the path. Pure but for reading. */
function list(app) {
  const names = [];
  walk(app, (rel, f, dir) => { if (!dir) names.push(rel); return true; });
  names.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  return names.map((n) => `${sha(fs.readFileSync(path.join(app, n)))}  ${n}\n`).join('');
}

function write(app, listFile, digestFile) {
  const text = list(app);
  const digest = sha(text);
  fs.mkdirSync(path.dirname(listFile), { recursive: true });
  fs.writeFileSync(listFile, text);
  fs.mkdirSync(path.dirname(digestFile), { recursive: true });
  fs.writeFileSync(digestFile, digest);
  return { digest, files: text.split('\n').length - 1 };
}

// ---- the packed Mac app, when its program files get another signature (scripts/mac-sign.js) ----

const inside = (bundle) => { const c = path.join(bundle, 'Contents'); return { app: path.join(c, 'Resources', 'app'), file: path.join(c, 'Resources', 'app.seal'), program: path.join(c, 'MacOS', 'Akron Code') }; };
const isProgram = (f) => { const b = fs.readFileSync(f).subarray(0, 4).toString('hex'); return b === 'cffaedfe' || b === 'cafebabe'; };
const lines = (text) => new Map(text.split('\n').filter(Boolean).map((l) => [l.slice(66), l.slice(0, 64)]));

/** What does not fit in a packed app: the list, the files, and the digest in the program. */
function faults(bundle) {
  const { app, file, program } = inside(bundle); if (!fs.existsSync(file)) return ['app.seal is missing'];
  const text = fs.readFileSync(file, 'utf8'); const out = [];
  if (!fs.readFileSync(program).includes(sha(text))) out.push('the program does not hold the digest of app.seal: the app would not start');
  const was = lines(text); const is = lines(list(app));
  for (const [n, h] of is) if (was.get(n) !== h) out.push(was.has(n) ? `${n} is not the file in app.seal: the app would not start` : `${n} does not stand in app.seal: the app would not start`);
  for (const n of was.keys()) if (!is.has(n)) out.push(`${n} stands in app.seal and is missing: the app would not start`);
  return out;
}

/**
 * The seal again after the program files in the app part were signed: a new list, and its digest over the old one in the
 * program (as long as before, so nothing in it moves). Only program files may differ: anything else that was changed since
 * the build is refused, never sealed. The program needs its own signature after this.
 */
function renew(bundle) {
  const { app, file, program } = inside(bundle); const old = fs.readFileSync(file, 'utf8'); const was = lines(old); const text = list(app); const is = lines(text);
  const other = [...new Set([...was.keys(), ...is.keys()])].filter((n) => was.get(n) !== is.get(n) && !(was.has(n) && is.has(n) && isProgram(path.join(app, n))));
  if (other.length) throw Object.assign(new Error(`The app was changed after it was built, so it is not signed: ${other.slice(0, 5).join(', ')}`), { said: true });
  const bytes = fs.readFileSync(program); const from = Buffer.from(sha(old)); const to = Buffer.from(sha(text)); let n = 0;
  for (let at = bytes.indexOf(from); at >= 0; at = bytes.indexOf(from, at + from.length)) { to.copy(bytes, at); n++; }
  if (!n) throw Object.assign(new Error('The program does not hold the digest of app.seal, so it is not the app of this build.'), { said: true });
  fs.writeFileSync(file, text); fs.writeFileSync(program, bytes);
  return { digest: to.toString(), places: n };
}

module.exports = { list, write, renew, faults };
