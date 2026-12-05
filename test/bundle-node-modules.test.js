'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// v1.7.44's macOS package failed its check on the release runner: the bundled language servers
// (pyright, typescript-language-server) were missing. electron-builder 26 always skips a
// node_modules folder at the root of an extraResources "from" folder (app-builder-lib
// out/util/filter.js: `if (relative === "node_modules") return false`), so vendor/lsp-servers
// arrived with only its package.json. Every bundled folder whose root holds node_modules needs its
// own entry for it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));

test('every bundled folder keeps its root node_modules', () => {
  const extra = pkg.build.extraResources.filter((e) => e && typeof e === 'object');
  for (const e of extra) {
    if (/node_modules$/.test(e.from)) continue;
    const src = path.join(ROOT, e.from);
    const needs = e.from === 'vendor/lsp-servers' || (fs.existsSync(src) && fs.statSync(src).isDirectory() && fs.existsSync(path.join(src, 'node_modules')));
    if (!needs) continue;
    const own = extra.find((x) => x.from === `${e.from}/node_modules`);
    assert.ok(own, `${e.from} needs its own entry for node_modules`);
    assert.strictEqual(own.to, `${e.to}/node_modules`);
  }
});

test('electron-builder still skips a root node_modules (the reason for the entry above)', () => {
  const f = path.join(ROOT, 'node_modules', 'app-builder-lib', 'out', 'util', 'filter.js');
  if (!fs.existsSync(f)) return;
  const { createFilter } = require(f);
  const filter = createFilter('/x/from', [], null);
  const dir = { isDirectory: () => true };
  assert.strictEqual(filter('/x/from/node_modules', dir), false);
});
