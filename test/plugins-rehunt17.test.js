'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Round 17 re-hunt of plugins and Orca plugins. Local bare repos stand in for remotes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt17-'));
const home = path.join(base, 'home');
fs.mkdirSync(home, { recursive: true });
process.env.AUTOBOT_HOME = home;
process.env.AUTOBOT_PLUGINS_FILE = path.join(home, 'plugins.json');
process.env.AUTOBOT_GIT_PLUGINS_DIR = path.join(home, 'plugins-git');
process.env.AUTOBOT_SKILLS_DIR = path.join(home, 'skills');
process.env.AUTOBOT_MARKETPLACES_DIR = path.join(home, 'marketplaces');
process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES = '1';

const plugins = require('../electron/plugins');
const orca = require('../electron/orca-plugins');
const ide = require('../electron/ide-extensions');
const FIX = path.join(__dirname, 'fixtures', 'orca-plugins');

const genv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: genv }).toString().trim();

test('failed Orca reinstall keeps the old version\'s IDE extension', () => {
  const dir = path.join(base, 'gleam');
  fs.cpSync(path.join(FIX, 'gleamish'), dir, { recursive: true });
  const r1 = orca.installFromDir(dir, { publisher: 'acme', source: 'fixture' });
  assert.ok(r1.ok, r1.error);
  const id = r1.plugin.ideExtension;
  assert.ok(id);
  const extPkg = path.join(ide.extDir(), id, 'package.json');
  assert.ok(fs.existsSync(extPkg));
  const before = fs.readFileSync(extPkg, 'utf8');

  const mf = path.join(dir, 'orca-plugin.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  m.version = '9.9.9';
  m.contributes.mcpServers = [{ name: 'docs', url: 'https://mcp.example.com/mcp' }];
  fs.writeFileSync(mf, JSON.stringify(m));
  const orig = plugins.installPack;
  plugins.installPack = () => { throw new Error('boom'); };
  let r2;
  try { r2 = orca.installFromDir(dir, { publisher: 'acme', source: 'fixture' }); } finally { plugins.installPack = orig; }
  assert.strictEqual(r2.ok, false);
  assert.ok(fs.existsSync(extPkg), 'old IDE extension folder is back');
  assert.ok(ide.list().extensions.some((e) => e.id === id), 'still registered');
  assert.strictEqual(JSON.parse(fs.readFileSync(extPkg, 'utf8')).version, JSON.parse(before).version);
});

test('normGitUrl keeps ports and local path case, lowercases only case-insensitive hosts', () => {
  const n = plugins.normGitUrl;
  assert.notStrictEqual(n('https://h.example:3000/a/b'), n('https://h.example:4000/a/b'));
  assert.strictEqual(n('https://h.example:443/a/b'), n('https://h.example/a/b'));
  assert.strictEqual(n('ssh://git@h.example:22/a/b.git'), n('https://h.example/a/b'));
  assert.notStrictEqual(n('/srv/Repo'), n('/srv/repo'));
  assert.notStrictEqual(n('file:///srv/Repo'), n('file:///srv/repo'));
  assert.strictEqual(n('/srv/Repo'), '/srv/Repo');
  assert.strictEqual(n('https://GitHub.com/Foo/Bar.git'), n('git@github.com:foo/bar'));
  assert.strictEqual(n('https://Host.Example/A/b'), 'host.example/A/b');
  assert.strictEqual(n('https://h.example/a/b#Sub/'), 'h.example/a/b#Sub');
});

test('syncRepo rebuilds a corrupt or origin-less clone', async () => {
  const remote = path.join(base, 'remote');
  fs.mkdirSync(path.join(remote, 'skills', 's1'), { recursive: true });
  fs.writeFileSync(path.join(remote, 'skills', 's1', 'SKILL.md'), '---\nname: s1\ndescription: d\n---\nbody\n');
  git(remote, 'init', '-q', '-b', 'main');
  git(remote, 'add', '-A'); git(remote, 'commit', '-q', '-m', 'one');
  const url = `file://${remote}`;
  for (const mode of ['corrupt', 'no-origin']) {
    const dir = path.join(base, 'clone-' + mode);
    assert.ok((await plugins.syncRepo(url, dir)).ok);
    if (mode === 'corrupt') fs.writeFileSync(path.join(dir, '.git', 'HEAD'), 'garbage\n');
    else git(dir, 'remote', 'remove', 'origin');
    const r = await plugins.syncRepo(url, dir);
    assert.ok(r.ok, r.error);
    assert.strictEqual(git(dir, 'remote', 'get-url', 'origin'), url);
    assert.ok(fs.existsSync(path.join(dir, 'skills', 's1', 'SKILL.md')));
    assert.deepStrictEqual(fs.readdirSync(base).filter((n) => n.startsWith(`clone-${mode}.`)), []);
  }
});
