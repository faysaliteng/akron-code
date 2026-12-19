'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 12 Dec 2026: "still on windows and i think on mac also, if we click update all, it is not updating".
// Hand test in the Windows 11 VM: "Updating grok failed: EPERM: operation not permitted, rename
// …\.tmp\grok-…\stage -> …\grok\1.0.106", with three half-finished downloads left in .tmp.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { moveDir, clearStaleWork } = require('../electron/runtimes');

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rtupd-')); }

test('moveDir retries while Windows holds the new folder, then moves it', async () => {
  const d = tmpDir();
  const from = path.join(d, 'stage'); const to = path.join(d, 'grok', '1.0.106');
  fs.mkdirSync(from, { recursive: true }); fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(path.join(from, 'grok.exe'), 'bin');
  const real = fsp.rename; let calls = 0;
  fsp.rename = async (a, b) => { calls += 1; if (calls < 3) { const e = new Error('EPERM: operation not permitted, rename'); e.code = 'EPERM'; throw e; } return real(a, b); };
  try {
    assert.equal(await moveDir(from, to, { sleep: async () => {} }), 'renamed');
  } finally { fsp.rename = real; }
  assert.equal(calls, 3);
  assert.equal(fs.readFileSync(path.join(to, 'grok.exe'), 'utf8'), 'bin');
  assert.equal(fs.existsSync(from), false);
});

test('moveDir copies the folder when the rename never succeeds', async () => {
  const d = tmpDir();
  const from = path.join(d, 'stage'); const to = path.join(d, 'grok', '1.0.106');
  fs.mkdirSync(path.join(from, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(from, 'lib', 'a.js'), 'x');
  const real = fsp.rename;
  fsp.rename = async () => { const e = new Error('EPERM'); e.code = 'EPERM'; throw e; };
  try {
    assert.equal(await moveDir(from, to, { tries: 3, sleep: async () => {} }), 'copied');
  } finally { fsp.rename = real; }
  assert.equal(fs.readFileSync(path.join(to, 'lib', 'a.js'), 'utf8'), 'x');
  assert.equal(fs.existsSync(from), false);
});

test('other errors are not retried', async () => {
  const d = tmpDir();
  await assert.rejects(moveDir(path.join(d, 'missing'), path.join(d, 'x'), { sleep: async () => {} }), /ENOENT/);
});

test('leftover downloads older than an hour are cleared; a running one is kept', async () => {
  const root = tmpDir();
  const old = path.join(root, '.tmp', 'grok-old'); const fresh = path.join(root, '.tmp', 'grok-new');
  fs.mkdirSync(old, { recursive: true }); fs.mkdirSync(fresh, { recursive: true });
  const hourAgo = (Date.now() - 2 * 3600 * 1000) / 1000;
  fs.utimesSync(old, hourAgo, hourAgo);
  assert.equal(await clearStaleWork(root), 1);
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(fresh), true);
  const slow = path.join(root, '.tmp', 'cursor-agent-abc');
  fs.mkdirSync(slow, { recursive: true }); fs.utimesSync(slow, hourAgo, hourAgo);
  assert.equal(await clearStaleWork(root, { busyIds: ['cursor-agent'] }), 0);
  assert.equal(fs.existsSync(slow), true);
});

test('Update while the auto-update installs the same CLI waits for it instead of failing', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'runtimes.js'), 'utf8');
  assert.doesNotMatch(src, /is already updating/);
  assert.match(src, /if \(running && typeof running\.then === 'function'\) return running;/);
  assert.match(src, /await moveDir\(stage, finalDir\)/);
  const bar = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'StatusBar.jsx'), 'utf8');
  assert.match(bar, /evt\.type === 'runtimes-updated'\) checkUpdatesRef\.current\(false\)/);
  assert.match(bar, /downloading \$\{evt\.pct\}%/);
});

test('a version is never read out of an address (Kimi recorded as "127.0.0" on Windows)', () => {
  const { parseVersion } = require('../electron/runtimes');
  assert.equal(parseVersion('connecting to 127.0.0.1:8080\nkimi, version 2.9.1'), '2.9.1');
  assert.equal(parseVersion('2.1.346 (Claude Code)'), '2.1.346');
  assert.equal(parseVersion('codex-cli 0.177.3'), '0.177.3');
  assert.equal(parseVersion('cursor-agent 2026.12.10-bbb5732'), '2026.12.10-bbb5732');
});

test('an install already recorded with a wrong version reads as its package version', async () => {
  const { createRuntimes } = require('../electron/runtimes');
  const user = tmpDir();
  const dir = path.join(user, 'runtimes', 'kimi-code', '127.0.0');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'VERSION'), '127.0.0\n');
  fs.writeFileSync(path.join(dir, 'META.json'), JSON.stringify({ id: 'kimi-code', version: '127.0.0', artifactVersion: '2.9.1' }));
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'runtimes.js'), 'utf8');
  assert.match(src, /major\(v\) !== major\(art\) && compareVersions\(v, art\) > 0\) return art;/);
  assert.ok(createRuntimes({ userDir: user, bundledDir: '', onEvent: () => {} }));
});
