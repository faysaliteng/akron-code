'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 13d (audit claim 10): the speech-model runtime is stored once in the repository
// (public/whisper); the Browser Bot extension's copy is placed by the build.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { sync, FILES } = require('../scripts/sync-ext-wasm');

const ROOT = path.join(__dirname, '..');

test('git tracks one copy: public/whisper, not the extension folder', () => {
  const tracked = execFileSync('git', ['ls-files', 'public/whisper', 'resources/akron-browser-bot/offscreen'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const [from, to] of FILES) {
    assert.ok(tracked.includes(`public/whisper/${from}`), `public/whisper/${from} is the tracked copy`);
    assert.ok(!tracked.includes(`resources/akron-browser-bot/offscreen/${to}`), `resources/akron-browser-bot/offscreen/${to} is not tracked`);
  }
  const ignored = execFileSync('git', ['check-ignore', 'resources/akron-browser-bot/offscreen/ort/ort-wasm.wasm', 'resources/akron-browser-bot/offscreen/transformers.min.js'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(ignored.trim().split('\n').length, 2);
});

test('the build places identical copies, and only when they are missing or different', () => {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-wasm-'));
  assert.deepEqual(sync({ dest, check: true }), FILES.map(([, to]) => to), '--check reports missing files without copying');
  assert.equal(fs.existsSync(path.join(dest, 'ort')), false);
  assert.deepEqual(sync({ dest }), FILES.map(([, to]) => to));
  for (const [from, to] of FILES) assert.ok(fs.readFileSync(path.join(ROOT, 'public', 'whisper', from)).equals(fs.readFileSync(path.join(dest, to))), to);
  assert.deepEqual(sync({ dest }), [], 'nothing to do the second time');
  fs.writeFileSync(path.join(dest, 'transformers.min.js'), 'stale');
  assert.deepEqual(sync({ dest }), ['transformers.min.js']);
  fs.rmSync(dest, { recursive: true, force: true });
});

test('every build path runs it, and the extension still looks in ./ort/', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.build, /^node scripts\/sync-ext-wasm\.js && /);
  assert.match(pkg.scripts.prestart, /sync-ext-wasm/);
  assert.match(pkg.scripts.postinstall || '', /sync-ext-wasm/);
  const worker = fs.readFileSync(path.join(ROOT, 'resources', 'akron-browser-bot', 'offscreen', 'whisper-worker.js'), 'utf8');
  assert.match(worker, /wasmPaths = new URL\("\.\/ort\/"/);
  assert.match(worker, /from "\.\/transformers\.min\.js"/);
});
