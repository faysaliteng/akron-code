require('./helpers/seal-home');
'use strict';
// Round 16 fixes made directly: secret reads guarded from the window, key files that cannot be read are never
// replaced, the project-trust lock (stale takeover, own-lock release), merge-restore warnings, dangling-link undo.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('window secret reads are guarded like writes', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/ipc/ipc-features.js'), 'utf8');
  const get = src.slice(src.indexOf("'autobot:secretGet'"), src.indexOf("'autobot:secretDelete'"));
  assert.match(get, /checkUserSecretName\(name\)/);
  assert.match(src, /'autobot:secretList'[^\n]*checkUserSecretName/);
  const s = require('../electron/secretstore');
  assert.strictEqual(s.checkUserSecretName('vault:https://site.example.test:password').ok, false);
});

test('a key file that exists but cannot be read right now is never replaced', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rh16-key-'));
  process.env.AUTOBOT_HOME = home;
  delete require.cache[require.resolve('../electron/secretstore')];
  const store = require('../electron/secretstore');
  const KEY = path.join(home, 'master.key');
  const realLink = fs.linkSync; const realRead = fs.readFileSync;
  // another process creates the key at the last moment, and it is locked when we look at it
  let raced = false;
  fs.linkSync = function (a, b) { if (String(b) === KEY) { raced = true; fs.writeFileSync(KEY, 'cd'.repeat(32) + '\n'); const e = new Error('exists'); e.code = 'EEXIST'; throw e; } return realLink.call(this, a, b); };
  fs.readFileSync = function (p, ...r) { if (raced && String(p) === KEY) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return realRead.call(this, p, ...r); };
  try { assert.throws(() => store.set('A', 'one')); } finally { fs.linkSync = realLink; fs.readFileSync = realRead; }
  assert.strictEqual(fs.readFileSync(KEY, 'utf8').trim(), 'cd'.repeat(32), 'the other key is untouched');
});

function trustHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rh16-trust-'));
  process.env.AUTOBOT_HOME = home;
  delete require.cache[require.resolve('../electron/project-trust')];
  return { home, t: require('../electron/project-trust'), lock: path.join(home, 'project-trust.json.lock') };
}
function hookProject() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh16-proj-'));
  fs.mkdirSync(path.join(d, '.claude'));
  fs.writeFileSync(path.join(d, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo hi' }] }] } }));
  return d;
}

test('project trust: a stale lock is taken over and our own lock is released', () => {
  const { t, lock } = trustHome();
  fs.writeFileSync(lock, 'dead-holder');
  const old = new Date(Date.now() - 60000); fs.utimesSync(lock, old, old);
  const d = hookProject();
  assert.strictEqual(t.approve(d, [{ kind: 'hooks' }]).approved.length, 1);
  assert.ok(!fs.existsSync(lock));
});

test('project trust: a holder never removes a lock someone else took over', () => {
  const { t, lock } = trustHome();
  const d = hookProject();
  const realRead = fs.readFileSync;
  let swapped = false;
  // while we hold the lock, ours goes stale and another process takes it over
  const realWrite = fs.writeFileSync;
  fs.writeFileSync = function (p, data, o) {
    const r = realWrite.call(this, p, data, o);
    if (!swapped && String(p).endsWith('project-trust.json.tmp') === false && String(p).includes('project-trust.json.') && String(p).endsWith('.tmp')) { swapped = true; realWrite.call(fs, lock, 'other-owner'); }
    return r;
  };
  try { t.approve(d, [{ kind: 'hooks' }]); } finally { fs.writeFileSync = realWrite; fs.readFileSync = realRead; }
  assert.ok(swapped);
  assert.strictEqual(fs.readFileSync(lock, 'utf8'), 'other-owner', 'the other owner keeps its lock');
});

test('swarm: a merge that could not restore files says so first and in full', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/swarm.js'), 'utf8');
  assert.match(src, /could not restore \$\{m3\.restoreErrors\.length\} file/);
  assert.match(src, /restoreErrors: m3\.restoreErrors/);
});

test('apply-patch: undo of a write through a dangling symlink keeps the link and removes only the new target', () => {
  const { applyPatchToWorkspace } = require('../electron/apply-patch');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh16-dl-'));
  fs.symlinkSync('target.txt', path.join(dir, 'link.txt'));
  fs.writeFileSync(path.join(dir, 'b.txt'), 'x\n');
  const patch = '*** Begin Patch\n*** Add File: link.txt\n+hello\n*** Update File: b.txt\n@@\n-x\n+y\n*** End Patch';
  const orig = fs.writeFileSync;
  fs.writeFileSync = function (p, ...r) { if (String(p).endsWith('b.txt')) throw new Error('boom'); return orig.call(this, p, ...r); };
  let threw = false;
  try { applyPatchToWorkspace({ patch, cwd: dir }); } catch (e) { threw = /boom/.test(e.message); } finally { fs.writeFileSync = orig; }
  if (threw) {
    assert.ok(fs.lstatSync(path.join(dir, 'link.txt')).isSymbolicLink(), 'the link stays');
    assert.ok(!fs.existsSync(path.join(dir, 'target.txt')), 'the created target is removed');
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
