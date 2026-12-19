'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A chat hung on "Thinking…" forever: ~/Akron Bot was a symlink to an external
// drive that was unplugged, mkdir failed, and the send path had no catch.
// A project folder that cannot be created must fall back locally, with a reason.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ws-'));
process.env.AUTOBOT_HOME = path.join(tmp, 'home');
const workspace = require('../electron/workspace');
const file = path.join(tmp, 'workspaces.json');
const fallbackRoot = path.join(tmp, 'fallback');

test('a root on an unplugged drive (dangling symlink) falls back to a local folder', () => {
  const root = path.join(tmp, 'Akron Bot');
  fs.symlinkSync(path.join(tmp, 'no-such-volume', 'Akron Bot'), root);
  const ws = workspace.ensure('conv1', 'hi', { root, file, fallbackRoot });
  assert.strictEqual(ws.fallback, true);
  assert.ok(ws.dir.startsWith(fallbackRoot), ws.dir);
  assert.ok(fs.statSync(ws.dir).isDirectory());
  assert.match(ws.reason, /not available \(is its drive unplugged\?\)/);
});

test('a normal root is used as before, with no fallback', () => {
  const root = path.join(tmp, 'ok-root');
  const ws = workspace.ensure('conv2', 'My Site', { root, file, fallbackRoot });
  assert.strictEqual(ws.fallback, false);
  assert.strictEqual(ws.dir, path.join(root, 'my-site'));
});

test('a conversation whose drive vanished keeps its pointer and works locally until the drive is back', () => {
  const vol = path.join(tmp, 'vol');
  const root = path.join(vol, 'Akron Bot');
  const first = workspace.ensure('conv3', 'Report', { root, file, fallbackRoot });
  assert.strictEqual(first.dir, path.join(root, 'report'));
  fs.renameSync(vol, path.join(tmp, 'vol-unplugged'));
  const offline = workspace.ensure('conv3', 'Report', { root, file, fallbackRoot });
  assert.strictEqual(offline.fallback, true);
  assert.ok(fs.statSync(offline.dir).isDirectory());
  assert.strictEqual(workspace.read(file).conv3.dir, first.dir, 'the real folder is not forgotten');
  assert.strictEqual(workspace.ensure('conv3', 'Report', { root, file, fallbackRoot }).dir, offline.dir, 'same offline folder each time');
  fs.renameSync(path.join(tmp, 'vol-unplugged'), vol);
  assert.strictEqual(workspace.ensure('conv3', 'Report', { root, file, fallbackRoot }).dir, first.dir, 'back to the real folder');
});

test('usable(): an existing or creatable folder is kept; an impossible one falls back; never throws', () => {
  const good = path.join(tmp, 'good', 'nested');
  assert.deepStrictEqual(workspace.usable(good, 'x', { fallbackRoot }), { dir: good, fallback: false });
  const blocker = path.join(tmp, 'a-file');
  fs.writeFileSync(blocker, 'x');
  const bad = workspace.usable(path.join(blocker, 'child'), 'child', { fallbackRoot });
  assert.strictEqual(bad.fallback, true);
  assert.ok(fs.statSync(bad.dir).isDirectory());
  assert.ok(workspace.usable('', '', { fallbackRoot }).dir);
});

test('the send path ends a turn that fails before it starts (no endless spinner)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  const send = src.slice(src.indexOf('let failRunId = null'), src.indexOf('setQueueWakeTick((t) => t + 1);', src.indexOf('let failRunId = null')));
  assert.match(send, /catch \(e\) \{[\s\S]*commitSessionLive\(convId, failRunId/);
  const ipc = require('./helpers/split-src').readSplit('electron/ipc/ipc-features.js');
  const h = ipc.slice(ipc.indexOf("'autobot:getDefaultCwd'"), ipc.indexOf("'autobot:getWorkspace'"));
  assert.match(h, /try \{ ws = workspace\.ensure/);
});

test('folders made while the drive was away move home when it is back (shared ones too)', () => {
  const file = path.join(tmp, 'rehome.json');
  const root = path.join(tmp, 'home-root');
  const fb = path.join(fallbackRoot, 'my-site');
  fs.mkdirSync(fb, { recursive: true });
  fs.writeFileSync(path.join(fb, 'index.html'), '<h1>hi</h1>');
  fs.writeFileSync(file, JSON.stringify({ a: { dir: fb, title: 'my-site' }, b: { dir: fb, title: 'my-site' } }));
  const r = workspace.ensure('a', 'my-site', { file, root, fallbackRoot });
  assert.strictEqual(r.rehomed, true);
  assert.strictEqual(r.dir, path.join(root, 'my-site'));
  assert.ok(fs.existsSync(path.join(r.dir, 'index.html')));
  assert.ok(!fs.existsSync(fb));
  assert.strictEqual(workspace.ensure('b', 'my-site', { file, root, fallbackRoot }).dir, r.dir);
  assert.strictEqual(workspace.isFallbackDir(r.dir, { fallbackRoot }), false);
});

test('usable(): a folder typed with ~ is the home folder, not a fallback (item 40 hand test)', () => {
  const os = require('os');
  const rel = path.relative(os.homedir(), fs.mkdtempSync(path.join(os.homedir(), '.akron-tilde-test-')));
  try {
    const u = workspace.usable('~/' + rel, 'x');
    assert.deepStrictEqual(u, { dir: path.join(os.homedir(), rel), fallback: false });
  } finally { fs.rmSync(path.join(os.homedir(), rel), { recursive: true, force: true }); }
});
