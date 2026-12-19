'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Round 16 re-hunt of plugins, org-sync and Orca plugins. Local bare repos stand in for remotes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt16-'));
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
const orgSync = require('../electron/org-sync');
const FIX = path.join(__dirname, 'fixtures', 'orca-plugins');

const genv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: genv }).toString().trim();
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', msg); return git(dir, 'rev-parse', 'HEAD'); };
const skill = (name) => `---\nname: ${name}\ndescription: ${name} skill\n---\nbody ${name}\n`;
const newRepo = (name, extra = {}) => {
  const dir = path.join(base, name);
  fs.mkdirSync(path.join(dir, 'skills', name), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills', name, 'SKILL.md'), skill(name));
  for (const [f, t] of Object.entries(extra)) fs.writeFileSync(path.join(dir, f), t);
  git(dir, 'init', '-q', '-b', 'main');
  commit(dir, 'one');
  return dir;
};
const url = (d) => `file://${d}`;
const gitDir = () => process.env.AUTOBOT_GIT_PLUGINS_DIR;
const ago = (p, ms) => { const t = new Date(Date.now() - ms); fs.utimesSync(p, t, t); };

test('1. an annotated tag is not an update, and pins by tag or short sha hold', async () => {
  const repo = newRepo('tagged');
  git(repo, 'tag', '-a', 'v1', '-m', 'release one');
  const sha = git(repo, 'rev-parse', 'HEAD');
  assert.notStrictEqual(git(repo, 'rev-parse', 'v1'), sha, 'annotated tag object differs from the commit');
  const r = await plugins.installGitPlugin({ url: url(repo), id: 'tagged', branch: 'v1' });
  assert.ok(r.ok, r.error);
  const u = await plugins.updateGitPlugin('tagged', { checkOnly: true });
  assert.ok(u.ok, u.error);
  assert.strictEqual(u.updateAvailable, false);
  assert.strictEqual(u.remoteSha, sha);
  const state = plugins.listGitPlugins().find((p) => p.id === 'tagged');
  assert.strictEqual(state.updateAvailable, false);
});

test('1b. a short pin sha installs, updates and survives syncRepo', async () => {
  const repo = newRepo('shortpin');
  const sha = git(repo, 'rev-parse', 'HEAD');
  const short = sha.slice(0, 8);
  const r = await plugins.installGitPlugin({ url: url(repo), id: 'shortpin', sha: short });
  assert.ok(r.ok, r.error);
  assert.ok(git(path.join(gitDir(), 'shortpin'), 'rev-parse', 'HEAD').startsWith(short));
  // a new commit upstream; the pinned plugin must not move
  fs.writeFileSync(path.join(repo, 'x.txt'), '2'); commit(repo, 'two');
  const again = await plugins.installGitPlugin({ url: url(repo), id: 'shortpin', sha: short });
  assert.ok(again.ok, again.error);
  assert.strictEqual(git(path.join(gitDir(), 'shortpin'), 'rev-parse', 'HEAD'), sha);
  // fresh clone via syncRepo with an annotated tag ref and a short pin
  git(repo, 'tag', '-a', 'v2', '-m', 'two');
  const head = git(repo, 'rev-parse', 'HEAD');
  const dir = path.join(base, 'sync-out');
  const s = await plugins.syncRepo(url(repo), dir, { ref: 'v2', sha: head.slice(0, 7) });
  assert.ok(s.ok, s.error);
  assert.strictEqual(git(dir, 'rev-parse', 'HEAD'), head);
  const s2 = await plugins.syncRepo(url(repo), dir, { ref: 'v2', sha: head.slice(0, 7) });
  assert.ok(s2.ok, s2.error);
  const s3 = await plugins.syncRepo(url(repo), path.join(base, 'sync-out2'), { sha: sha.slice(0, 7) });
  assert.ok(s3.ok, s3.error);
  assert.strictEqual(git(path.join(base, 'sync-out2'), 'rev-parse', 'HEAD'), sha);
});

test('2. org-sync installs remote-only', async () => {
  const seen = [];
  const item = { id: 1, kind: 'plugin', slug: 'rem', name: 'Rem', version: 1, repo_url: 'https://github.com/acme/rem' };
  const deps = {
    fetchShared: async () => ({ org: { id: 7, name: 'Acme' }, items: [item] }),
    plugins: { installGitPlugin: async (o) => { seen.push(o); return { ok: true, id: o.id }; } },
  };
  const r = await orgSync.sync(deps, { force: true });
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(seen[0].remoteOnly, true);
  // the real installer refuses a local source when remoteOnly is set
  const repo = newRepo('orglocal');
  process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES = '';
  const r2 = await plugins.installGitPlugin({ url: url(repo), id: 'org-local2', remoteOnly: true });
  process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES = '1';
  assert.strictEqual(r2.ok, false);
  assert.match(r2.error, /https or ssh/);
});

test('3. org-sync awaits a Promise-returning uninstall (no unhandled rejection)', async () => {
  const unhandled = [];
  const h = (e) => unhandled.push(e);
  process.on('unhandledRejection', h);
  const mk = (items) => ({
    fetchShared: async () => ({ org: { id: 7, name: 'Acme' }, items }),
    plugins: {
      installGitPlugin: async (o) => ({ ok: true, id: o.id }),
      uninstallGitPlugin: () => Promise.reject(new Error('busy uninstall failed')),
    },
  });
  const item = { id: 2, kind: 'plugin', slug: 'gone', name: 'Gone', version: 1, repo_url: 'https://github.com/acme/gone' };
  await orgSync.sync(mk([item]), { force: true });
  const r = await orgSync.sync(mk([]), { force: true }); // removal -> rejected uninstall
  await new Promise((res) => setTimeout(res, 30));
  process.off('unhandledRejection', h);
  assert.deepStrictEqual(unhandled, []);
  assert.ok(r.errors.some((e) => /busy uninstall failed/.test(e)), 'the failure is reported');
});

test('4. crash leftovers are restored or swept', async () => {
  const repo = newRepo('crashy');
  const r = await plugins.installGitPlugin({ url: url(repo), id: 'crashy' });
  assert.ok(r.ok, r.error);
  const dir = path.join(gitDir(), 'crashy');
  // crash between the two renames: main dir gone, .old-* holds the good copy, a half staging sits beside it
  const old = `${dir}.old-${process.pid}-aaa`;
  fs.renameSync(dir, old);
  const stage = `${dir}.staging-${process.pid}-bbb`;
  fs.mkdirSync(stage); fs.writeFileSync(path.join(stage, 'junk'), 'x');
  ago(stage, 2 * 3600 * 1000);
  const u = await plugins.updateGitPlugin('crashy', { checkOnly: true });
  assert.ok(u.ok, u.error);
  assert.ok(fs.existsSync(path.join(dir, '.git')), 'previous copy restored');
  assert.ok(!fs.existsSync(old));
  assert.ok(!fs.existsSync(stage), 'stale staging removed');
  // a healthy main dir: stale .old-* removed, fresh one kept
  const stale = `${dir}.old-${process.pid}-ccc`; fs.mkdirSync(stale); ago(stale, 2 * 3600 * 1000);
  const fresh = `${dir}.old-${process.pid}-ddd`; fs.mkdirSync(fresh);
  plugins.sweepLeftovers(dir);
  assert.ok(!fs.existsSync(stale));
  assert.ok(fs.existsSync(fresh));
  assert.ok(fs.existsSync(path.join(dir, '.git')));
  fs.rmSync(fresh, { recursive: true, force: true });
  // startup sweep through listGitPlugins on a fresh root
  const root2 = path.join(base, 'root2'); fs.mkdirSync(root2);
  const d2 = path.join(root2, 'p'); fs.mkdirSync(`${d2}.old-${process.pid}-x`); fs.mkdirSync(path.join(`${d2}.old-${process.pid}-x`, '.git'));
  plugins.sweepAllLeftovers(root2);
  assert.ok(fs.existsSync(path.join(d2, '.git')));
});

test('4b. Orca: a crashed reinstall is restored and the record stays consistent', () => {
  const good = path.join(base, 'orca-good'); fs.cpSync(path.join(FIX, 'dusk-theme'), good, { recursive: true });
  const r1 = orca.installFromDir(good, { publisher: 'acme', source: 'https://example.com/acme/dusk.git' });
  assert.ok(r1.ok, r1.error);
  const dest = r1.plugin.dir;
  const old = `${dest}.old-${process.pid}-zzz`;
  fs.renameSync(dest, old); fs.mkdirSync(dest); fs.writeFileSync(path.join(dest, 'partial.txt'), 'x'); // half-written reinstall
  const r2 = orca.installFromDir(good, { publisher: 'acme', source: 'https://example.com/acme/dusk.git' });
  assert.ok(r2.ok, r2.error);
  assert.ok(fs.existsSync(path.join(dest, 'orca-plugin.json')));
  assert.ok(!fs.existsSync(old));
  assert.ok(orca.isInstalled(r1.key));
  // a leftover with the main folder missing is restored by list()
  const d3 = r2.plugin.dir; const o3 = `${d3}.old-${process.pid}-yyy`;
  fs.renameSync(d3, o3);
  const { sweepLeftovers } = plugins;
  const rr = sweepLeftovers(d3, { isGood: (d) => fs.existsSync(path.join(d, 'orca-plugin.json')) });
  assert.ok(rr.restored);
  assert.ok(fs.existsSync(path.join(d3, 'orca-plugin.json')));
});

test('5. a non-git folder at the destination survives a failed clone', async () => {
  const dest = path.join(gitDir(), 'keepme');
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, 'mine.txt'), 'precious');
  const r = await plugins.installGitPlugin({ url: url(path.join(base, 'does-not-exist')), id: 'keepme' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(fs.readFileSync(path.join(dest, 'mine.txt'), 'utf8'), 'precious');
});

test('6. normGitUrl treats ssh and https as one source', () => {
  const n = plugins.normGitUrl;
  assert.strictEqual(n('git@GitHub.com:a/b.git'), 'github.com/a/b');
  assert.strictEqual(n('https://github.com/a/b'), 'github.com/a/b');
  assert.strictEqual(n('ssh://git@github.com/a/b.git/'), 'github.com/a/b');
  assert.strictEqual(n('https://github.com/a/b.git#sub'), 'github.com/a/b#sub');
  assert.strictEqual(n('git@github.com:a/b.git#sub'), n('https://github.com/a/b#sub'));
  assert.strictEqual(n('https://user:pw@github.com:443/a/b/'), 'github.com/a/b');
  assert.notStrictEqual(n('https://github.com/a/b'), n('https://github.com/a/c'));
  assert.strictEqual(n('file:///tmp/x/repo.git'), 'file:///tmp/x/repo');
});

test('6b. a plugin saved over https can be updated from the ssh form of the same repo', async () => {
  const repo = newRepo('same-src');
  const r = await plugins.installGitPlugin({ url: url(repo), id: 'same-src' });
  assert.ok(r.ok, r.error);
  // pretend it was saved under an https record
  const st = JSON.parse(fs.readFileSync(process.env.AUTOBOT_PLUGINS_FILE, 'utf8'));
  st.gitSources['same-src'].url = 'https://github.com/o/r.git';
  fs.writeFileSync(process.env.AUTOBOT_PLUGINS_FILE, JSON.stringify(st));
  assert.strictEqual(plugins.sourceOwnerError('same-src', { url: 'git@github.com:o/r' }), null);
  assert.ok(plugins.sourceOwnerError('same-src', { url: 'git@github.com:o/other' }));
});
