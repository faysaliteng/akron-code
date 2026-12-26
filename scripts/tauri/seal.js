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

module.exports = { list, write };
