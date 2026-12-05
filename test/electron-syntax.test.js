'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Every main-process file must parse. The renderer is compiled by the build, but electron/ is
// copied as it is, so a syntax error there passed the build and the app opened no window
// (3 Dec 08:29: an unescaped apostrophe in a tool description in tools.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', 'electron');

function jsFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...jsFiles(p));
    else if (e.isFile() && /\.(c?js)$/.test(e.name)) out.push(p);
  }
  return out;
}

test('every electron/ file parses as a CommonJS module', () => {
  const files = jsFiles(ROOT);
  assert.ok(files.length > 100, `found ${files.length} files`);
  const bad = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8').replace(/^#!.*\n/, '\n');
    try {
      // The same wrapper Node puts around a CommonJS module; compiled, never run.
      new vm.Script(`(function (exports, require, module, __filename, __dirname) {${src}\n})`, { filename: f });
    } catch (e) {
      bad.push(`${path.relative(ROOT, f)}: ${e.message}`);
    }
  }
  assert.deepEqual(bad, []);
});
