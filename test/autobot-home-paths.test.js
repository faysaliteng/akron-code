'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('autobot-home-paths (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Swarm runs, workflows and PICKER.md built ~/.autobot from the OS home and ignored
// AUTOBOT_HOME, so a test or demo copy (or `akron -p` with its own home) wrote into the
// owner's real data folder (found 5 Dec 2026 checking the showcase runs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('every data path under electron/ that names .autobot honours AUTOBOT_HOME', () => {
  const dir = path.join(__dirname, '..', 'electron');
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
      if (!e.name.endsWith('.js')) continue;
      fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
        if (/homedir\(\)\s*,\s*['"]\.autobot['"]/.test(line) && !/AUTOBOT_HOME/.test(line)) {
          // allowed: the last fallback of a function that already returned AUTOBOT_HOME above
          const prev = fs.readFileSync(p, 'utf8').split('\n').slice(Math.max(0, i - 4), i).join('\n');
          if (!/AUTOBOT_HOME/.test(prev)) offenders.push(`${path.relative(dir, p)}:${i + 1}`);
        }
      });
    }
  };
  walk(dir);
  assert.deepEqual(offenders, []);
});

test('swarm runs and PICKER.md land under AUTOBOT_HOME', () => {
  const home = process.env.AUTOBOT_HOME;
  assert.ok(home);
  delete process.env.AKRON_SWARM_RUNS_DIR; delete process.env.AKRON_PICKER_MD;
  const src = fs.readFileSync(path.join(__dirname, '../electron/swarm-routing.js'), 'utf8');
  assert.match(src, /AUTOBOT_HOME[^\n]*'swarm-runs'/);
  const pick = fs.readFileSync(path.join(__dirname, '../electron/model-autopick.js'), 'utf8');
  assert.match(pick, /AUTOBOT_HOME[^\n]*'PICKER\.md'/);
});
