'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Regression: two clones racing into one folder failed with "could not lock config file
// …/.git/config: No such file or directory". Clones now reserve their folder atomically,
// share a run when asked twice, and never leave a half-made folder.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ga = require('../electron/git-accounts');

function makeOrigin(dir, name) {
  const work = path.join(dir, name + '-work');
  fs.mkdirSync(work, { recursive: true });
  const g = (...a) => execFileSync('git', ['-C', work, ...a], { stdio: 'ignore' });
  execFileSync('git', ['init', '-q', '-b', 'main', work]);
  fs.writeFileSync(path.join(work, 'README'), 'hello\n');
  g('add', '.'); g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init');
  const bare = path.join(dir, name + '.git');
  execFileSync('git', ['clone', '-q', '--bare', work, bare]);
  return bare;
}

test('double-clicking Clone runs one clone and returns the same folder', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-race-'));
  const origin = makeOrigin(tmp, 'Hello-World');
  const parent = path.join(tmp, 'dest');
  fs.mkdirSync(parent);
  const [a, b, c] = await Promise.all([ga.clone(origin, parent), ga.clone(origin, parent), ga.clone(origin, parent)]);
  assert.ok(a.ok && b.ok && c.ok, JSON.stringify([a, b, c]));
  assert.strictEqual(a.path, b.path); assert.strictEqual(b.path, c.path);
  assert.deepStrictEqual(fs.readdirSync(parent), ['Hello-World']);
  assert.ok(fs.existsSync(path.join(a.path, '.git', 'config')) && fs.existsSync(path.join(a.path, 'README')));
  // a later, separate clone of the same repo gets its own folder
  const d = await ga.clone(origin, parent);
  assert.ok(d.ok); assert.strictEqual(path.basename(d.path), 'Hello-World-2');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('different repos with the same name, cloned at once, get separate folders', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-race-'));
  const o1 = makeOrigin(path.join(tmp, 'one'), 'app');
  const o2 = makeOrigin(path.join(tmp, 'two'), 'app');
  const parent = path.join(tmp, 'dest'); fs.mkdirSync(parent);
  const rs = await Promise.all([ga.clone(o1, parent), ga.clone(o2, parent)]);
  assert.ok(rs.every((r) => r.ok), JSON.stringify(rs));
  assert.notStrictEqual(rs[0].path, rs[1].path);
  for (const r of rs) assert.ok(fs.existsSync(path.join(r.path, 'README')));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a failed clone leaves no half-made folder and says why', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clone-race-'));
  const parent = path.join(tmp, 'dest'); fs.mkdirSync(parent);
  const missing = path.join(tmp, 'nope.git');
  fs.mkdirSync(missing); // exists (so it is accepted as a local path) but is not a repository
  const r = await ga.clone(missing, parent);
  assert.strictEqual(r.ok, false);
  assert.ok(r.error && r.error.length > 3);
  assert.deepStrictEqual(fs.readdirSync(parent), [], 'no leftover folder');
  fs.rmSync(tmp, { recursive: true, force: true });
});
