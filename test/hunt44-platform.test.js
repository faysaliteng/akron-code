'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dm = require('../electron/dep-manager');

test('buildSpawn routes .cmd shims through cmd.exe with verbatim args on win32', () => {
  const sp = dm.buildSpawn('npx.cmd', ['--no-install', 'vitest', 'run', 'a b.js'], { platform: 'win32', env: { ComSpec: 'cmd.exe' } });
  assert.equal(sp.cmd, 'cmd.exe');
  assert.equal(sp.verbatim, true);
  assert.deepEqual(sp.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.match(sp.args[3], /"npx\.cmd" "--no-install" "vitest" "run" "a b\.js"/);
});

test('rea winSpawn / preview-deploy / swarm-verify use the cmd.exe plan on win32 (source wiring)', () => {
  for (const f of ['rea.js', 'preview-deploy.js', 'swarm-verify.js', 'blind-tester.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8');
    assert.match(src, /buildSpawn/, f);
    assert.match(src, /windowsVerbatimArguments/, f);
  }
});

test('blind-tester runTests: Windows npm.cmd is wrapped, and a spawn error is "could not run"', () => {
  const bt = require('../electron/blind-tester');
  let seen;
  const r = bt.runTests(os.tmpdir(), { cmd: 'npm.cmd', args: ['test', '--silent'] }, 1000, {
    platform: 'win32',
    spawnSync: (cmd, args, o) => { seen = { cmd, args, o }; return { status: null, error: Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL' }) }; },
  });
  assert.equal(r.spawnError, true);
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, false);
  assert.equal(seen.o.windowsVerbatimArguments, true);
  assert.match(seen.cmd, /cmd(\.exe)?$/i);
  const t = bt.runTests(os.tmpdir(), { cmd: 'x', args: [] }, 1000, { platform: 'linux', spawnSync: () => ({ status: null, error: Object.assign(new Error('x'), { code: 'ETIMEDOUT' }) }) });
  assert.equal(t.timedOut, true);
  assert.equal(t.spawnError, false);
});

test('blind-tester mutationScore: spawn error on the baseline is skipped, not a killed mutant', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'blind-tester.js'), 'utf8');
  assert.match(src, /if \(base\.spawnError\) return \{ skipped/);
  assert.match(src, /if \(r\.spawnError\) continue;/);
});

test('os-sandbox bwrapUsable: binary present but unusable (AppArmor) is not available', () => {
  const sb = require('../electron/os-sandbox');
  const calls = [];
  const failing = (file, args) => { calls.push([file, args]); if (file === 'which') return '/usr/bin/bwrap\n'; throw new Error('bwrap: setting up uid map: Permission denied'); };
  assert.equal(sb.bwrapUsable({ exec: failing, fresh: true }), false);
  assert.equal(calls[1][0], 'bwrap');
  assert.ok(calls[1][1].includes('--ro-bind') && calls[1][1].includes('true'));
  const ok = (file) => (file === 'which' ? '/usr/bin/bwrap\n' : '');
  assert.equal(sb.bwrapUsable({ exec: ok, fresh: true }), true);
  const missing = () => { throw new Error('not found'); };
  assert.equal(sb.bwrapUsable({ exec: missing, fresh: true }), false);
});

test('media-gen file URL comes from pathToFileURL (Windows drive letters)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'media-gen.js'), 'utf8');
  assert.match(src, /pathToFileURL\(resolvedFile\)\.href/);
  assert.doesNotMatch(src, /'file:\/\/' \+ encodeURI/);
  const { pathToFileURL } = require('url');
  assert.equal(pathToFileURL('/tmp/a b#c.png').href, 'file:///tmp/a%20b%23c.png');
});

test('resolveAgainstCwd strips the leading slash of a file:///C:/ URL', async () => {
  const { resolveAgainstCwd } = await import('../src/utils/linkAndFileHelpers.js');
  assert.equal(resolveAgainstCwd('file:///C:/Users/x/a%20b.png', ''), 'C:/Users/x/a b.png');
  assert.equal(resolveAgainstCwd('file:///tmp/a.png', ''), '/tmp/a.png');
});

test('auto-review: os.tmpdir() through a symlink or short name counts as scratch', () => {
  const real = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'h44-'));
  const link = real + '-link';
  fs.symlinkSync(real, link);
  const prev = process.env.TMPDIR;
  process.env.TMPDIR = link;
  try {
    const ar = require('../electron/auto-review');
    assert.ok(ar.tempDirs().includes(fs.realpathSync(link)));
    assert.equal(ar.insideWork(path.join(real, 'scratch.txt'), '/nonexistent/project'), true);
  } finally {
    if (prev === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prev;
    fs.unlinkSync(link); fs.rmSync(real, { recursive: true, force: true });
  }
});

test('memory posixHome ignores Git Bash HOME on win32, honours it on posix', () => {
  const m = require('../electron/memory');
  assert.equal(m.posixHome('win32', { HOME: '/c/Users/x' }), '');
  assert.equal(m.posixHome('linux', { HOME: '/home/x' }), '/home/x');
  assert.equal(m.posixHome('darwin', {}), '');
});
