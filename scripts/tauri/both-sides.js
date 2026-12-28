#!/usr/bin/env node
'use strict';
// Runs test files twice, with the JavaScript parts and with the Rust ones, and compares: a part may move to Rust only
// when its existing tests pass on both sides (docs/RUST-PORT.md).
//   node scripts/tauri/both-sides.js test/a.test.js test/b.test.js
const { spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const files = process.argv.slice(2);
if (!files.length) { console.error('which test files?'); process.exit(2); }
const side = (AKRON_NATIVE) => {
  const t = Date.now();
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], { cwd: ROOT, env: { ...process.env, AKRON_NATIVE }, encoding: 'utf8', maxBuffer: 1 << 28 });
  const n = (k) => Number((r.stdout.match(new RegExp(`^# ${k} (\\d+)`, 'm')) || [])[1] || 0);
  return { ms: Date.now() - t, tests: n('tests'), pass: n('pass'), skipped: n('skipped'), failed: [...new Set([...r.stdout.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1]))], out: r.stdout + r.stderr, code: r.status };
};
const js = side('0'); const rust = side('1');
for (const [name, x] of [['JavaScript', js], ['Rust', rust]]) console.log(`${name.padEnd(11)} ${x.pass}/${x.tests} pass, ${x.skipped} skipped, ${x.failed.length} fail, ${(x.ms / 1000).toFixed(1)} s`);
const worse = rust.failed.filter((f) => !js.failed.includes(f));
for (const f of js.failed) console.log(`fails in JavaScript${rust.failed.includes(f) ? ' too' : ' only'}: ${f}`);
for (const f of worse) console.log(`FAILS IN RUST: ${f}`);
if (worse.length) console.log(rust.out.split('\n').filter((l) => /not ok|error:|expected|actual|\.js:\d+/.test(l)).slice(0, 60).join('\n'));
process.exit(worse.length || rust.pass < js.pass || (rust.code && !js.code) ? 1 : 0);
