'use strict';
require('./helpers/seal-home');
process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES = '1'; // test-only: local bare repos stand in for remotes
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-prh-'));
process.env.AUTOBOT_PLUGINS_FILE = path.join(tmp, 'plugins.json');
process.env.AUTOBOT_GIT_PLUGINS_DIR = path.join(tmp, 'plugins-git');
process.env.AUTOBOT_SKILLS_DIR = path.join(tmp, 'skills');
const plugins = require('../electron/plugins');
const { createRuntimes } = require('../electron/runtimes');

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.email=t@t.t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
}
function makeRepo(name) {
  const dir = path.join(tmp, 'src-' + name);
  fs.mkdirSync(path.join(dir, 'skills', 's1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills', 's1', 'SKILL.md'), '---\nname: s1\ndescription: x\n---\nbody\n');
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

test('sanitizeRendererInstall drops dirs, filters config, rejects local sources', () => {
  const s = plugins.sanitizeRendererInstall({
    url: 'https://example.com/a/b.git', id: 'b', gitDir: '/x', skillsDir: '/y',
    config: { customCommand: 'rm -rf', customEndpoint: 'http://e', connected: true, command: 'x', args: ['y'], env: {}, note: 'hi', disabled: true },
  });
  assert.equal(s.ok, undefined);
  assert.equal(s.gitDir, undefined);
  assert.equal(s.skillsDir, undefined);
  assert.deepEqual(s.config, { note: 'hi', disabled: true });
  for (const u of ['file:///tmp/x', '/tmp/x', 'C:\\x', '~/x', '../x', 'FILE:///x']) {
    const r = plugins.sanitizeRendererInstall({ url: u });
    assert.equal(r.ok, false, u);
  }
  assert.equal(plugins.sanitizeRendererInstall(null).ok, false);
});

test('installGitPlugin refuses to rm a non-git folder outside the plugins dir', async () => {
  const gitDir = path.join(tmp, 'elsewhere');
  fs.mkdirSync(path.join(gitDir, 'victim'), { recursive: true });
  fs.writeFileSync(path.join(gitDir, 'victim', 'keep.txt'), 'x');
  const repo = makeRepo('victim');
  const r = await plugins.installGitPlugin({ url: repo, id: 'victim', gitDir, skillsDir: path.join(tmp, 'sk') });
  assert.equal(r.ok, false);
  assert.ok(fs.existsSync(path.join(gitDir, 'victim', 'keep.txt')));
});

test('a different repo with the same last segment is not silently reused', async () => {
  const a = path.join(tmp, 'ra'); const b = path.join(tmp, 'rb');
  fs.mkdirSync(a); fs.mkdirSync(b);
  const ra = makeRepo('x'); const rb = makeRepo('y');
  fs.renameSync(ra, path.join(a, 'tool')); fs.renameSync(rb, path.join(b, 'tool'));
  const r1 = await plugins.installGitPlugin({ url: path.join(a, 'tool'), id: 'tool' });
  assert.equal(r1.ok, true, r1.error);
  const r2 = await plugins.installGitPlugin({ url: path.join(b, 'tool'), id: 'tool' });
  assert.equal(r2.ok, false);
  assert.match(r2.error, /different plugin named tool/);
  const r3 = await plugins.installGitPlugin({ url: path.join(a, 'tool'), id: 'tool' });
  assert.equal(r3.ok, true, r3.error);
});

test('update does not resurrect an uninstalled plugin; config edits survive', async () => {
  const repo = makeRepo('upd');
  const r = await plugins.installGitPlugin({ url: repo, id: 'upd' });
  assert.equal(r.ok, true, r.error);
  fs.writeFileSync(path.join(repo, 'new.txt'), 'n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'two');
  const p = plugins.updateGitPlugin('upd', {});
  // change config + uninstall while the update's git calls are in flight
  const st = plugins.getState();
  st.config.other = { note: 'kept' };
  plugins.saveState(st);
  const un = plugins.uninstallGitPlugin('upd'); // now waits for the update (same id lock)
  await p;
  await un;
  const after = plugins.getState();
  assert.equal(after.gitSources.upd, undefined, 'not resurrected');
  assert.deepEqual(after.config.other, { note: 'kept' });
});

test('a corrupt plugins.json is not overwritten', () => {
  const f = process.env.AUTOBOT_PLUGINS_FILE;
  fs.writeFileSync(f, '{ not json');
  const r = plugins.saveState({ installed: {}, config: {}, gitSources: {} });
  assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(f, 'utf8'), '{ not json');
  assert.ok(fs.existsSync(f + '.bak'));
  fs.rmSync(f);
  assert.equal(plugins.saveState({ installed: {}, config: {}, gitSources: {} }).ok, true);
  assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.endsWith('.tmp')), []);
});

function fakeRuntime(versions, current) {
  const userDir = fs.mkdtempSync(path.join(tmp, 'rt-'));
  const dir = path.join(userDir, 'runtimes', 'grok');
  for (const v of versions) fs.mkdirSync(path.join(dir, v), { recursive: true });
  fs.writeFileSync(path.join(dir, 'current.ptr'), current + '\n');
  return { userDir, dir };
}

test('rollback picks the highest version below current, not the newest folder', async () => {
  const { userDir, dir } = fakeRuntime(['1.0.0', '1.5.0', '2.0.0'], '2.0.0');
  const mgr = createRuntimes({ userDir, bundledDir: '', fetchImpl: async () => { throw new Error('offline'); } });
  // 1.0.0 is the newest folder by mtime
  const now = Date.now() / 1000;
  fs.utimesSync(path.join(dir, '1.0.0'), now + 100, now + 100);
  const r = await mgr.rollback('grok');
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(path.join(dir, 'current.ptr'), 'utf8').trim(), '1.5.0');
  assert.equal((await mgr.loadState()).pinned.grok, '2.0.0');
  // rolling back again goes further down, not back up
  await mgr.rollback('grok');
  assert.equal(fs.readFileSync(path.join(dir, 'current.ptr'), 'utf8').trim(), '1.0.0');
  const none = await mgr.rollback('grok');
  assert.equal(none.ok, false);
});

test('rollback refuses while an install is running', async () => {
  const { userDir } = fakeRuntime(['1.0.0', '2.0.0'], '2.0.0');
  let release;
  const gate = new Promise((_r, rej) => { release = () => rej(new Error('stop')); });
  const mgr = createRuntimes({ userDir, bundledDir: '', fetchImpl: () => gate });
  const p = mgr.install('grok').catch(() => {});
  const r = await mgr.rollback('grok');
  assert.equal(r.ok, false);
  assert.match(r.error, /busy/);
  release();
  await p;
});

test('the installGitPlugin IPC handler passes the payload through sanitizeRendererInstall', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  assert.match(src, /sanitizeRendererInstall\(payload \|\| \{\}\)[\s\S]{0,200}installGitPlugin\(safe\)/);
});
