'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Round 15 re-hunt of plugins, marketplaces, Orca plugins and repo packs. Local bare repos stand
// in for remotes; AUTOBOT_ALLOW_LOCAL_GIT_SOURCES is the test-only switch the app never sets.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt15-'));
const home = path.join(base, 'home');
fs.mkdirSync(home, { recursive: true });
process.env.AUTOBOT_HOME = home;
process.env.AUTOBOT_PLUGINS_FILE = path.join(home, 'plugins.json');
process.env.AUTOBOT_GIT_PLUGINS_DIR = path.join(home, 'plugins-git');
process.env.AUTOBOT_SKILLS_DIR = path.join(home, 'skills');
process.env.AUTOBOT_MARKETPLACES_DIR = path.join(home, 'marketplaces');

const plugins = require('../electron/plugins');
const mkts = require('../electron/plugin-marketplaces');
const orca = require('../electron/orca-plugins');
const FIX = path.join(__dirname, 'fixtures', 'orca-plugins');

const local = (on) => { if (on) process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES = '1'; else delete process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES; };
const genv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: genv }).toString().trim();
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', msg); return git(dir, 'rev-parse', 'HEAD'); };
const newRepo = (name, files) => {
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); }
  git(dir, 'init', '-q', '-b', 'main');
  commit(dir, 'one');
  return dir;
};
const skill = (name) => `---\nname: ${name}\ndescription: ${name} skill\n---\nbody ${name}\n`;
const url = (d) => `file://${d}`;
const marketJson = (list) => JSON.stringify({ name: 'mk', plugins: list });

test.after(() => { local(false); fs.rmSync(base, { recursive: true, force: true }); });

// 1. remote-only sources from marketplaces and catalogs
test('1. marketplace and catalog sources must be https/ssh, never file:// or a local path', async () => {
  local(false);
  assert.strictEqual(mkts.normalizeSpec('file:///tmp/x'), null);
  assert.strictEqual(mkts.normalizeSpec('/tmp/x'), null);
  assert.strictEqual(mkts.normalizeSpec('C:\\x\\y'), null);
  assert.ok(mkts.normalizeSpec('owner/name'));
  assert.ok(mkts.normalizeSpec('https://example.com/a/b.git'));
  assert.ok(mkts.normalizeSpec('git@example.com:a/b.git'));
  assert.strictEqual((await mkts.addMarketplace(url(path.join(base, 'nothing')))).ok, false);
  assert.strictEqual((await orca.installFromRepo('file:///tmp/x')).ok, false);
  assert.strictEqual((await plugins.installGitPlugin({ url: url(base), id: 'viaMarket', marketplace: 'evil' })).ok, false);
  assert.ok(plugins.isRemoteGitSource('https://x.test/a') && plugins.isRemoteGitSource('ssh://x.test/a') && plugins.isRemoteGitSource('git@x.test:a/b'));
  assert.ok(!plugins.isRemoteGitSource('file:///x') && !plugins.isRemoteGitSource('/x'));

  // A marketplace (added while local sources are allowed) whose JSON points at file:// is refused on install.
  const target = newRepo('t1-target', { 'skills/a/SKILL.md': skill('t1a') });
  const mk = newRepo('t1-market', { '.claude-plugin/marketplace.json': marketJson([
    { name: 'viaurl', source: { source: 'url', url: url(target) } },
    { name: 'viasub', source: { source: 'git-subdir', url: url(target), path: 'skills' } },
  ]) });
  local(true);
  const added = await mkts.addMarketplace(url(mk));
  assert.ok(added.ok, added.error);
  local(false);
  const a = await mkts.installFromMarketplace(added.marketplace.id, 'viaurl');
  assert.strictEqual(a.ok, false); assert.match(a.error, /https or ssh/);
  const b = await mkts.installFromMarketplace(added.marketplace.id, 'viasub');
  assert.strictEqual(b.ok, false); assert.match(b.error, /https or ssh/);
  assert.ok(!fs.existsSync(path.join(plugins.gitPluginsDir(), 'viaurl')));

  // An Orca catalog entry with a file:// source is refused.
  const res = await orca.installFromCatalog({ id: 'c', url: 'https://example.com/c/c.git', dir: '' }, {
    id: 'fx.local-src', source: { kind: 'git', url: url(target) },
    releases: [{ version: '1.0.0', commit: '0'.repeat(40), execution: 'data', name: 'L', license: 'MIT', contributes: [{ kind: 'themes', name: 'T' }] }],
  });
  assert.strictEqual(res.ok, false); assert.match(res.error, /https or ssh/);
  local(true);
});

// 2. symlinked plugin folder cannot escape the clone
test('2. a plugin folder that is a symlink out of the clone is refused', async () => {
  local(true);
  const outside = path.join(base, 'outside-docs');
  fs.mkdirSync(path.join(outside, 'skills', 'secret'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'skills', 'secret', 'SKILL.md'), skill('secretskill'));
  const repo = newRepo('t2-repo', { 'plugins/ok/skills/fine/SKILL.md': skill('finesk'), 'README.md': 'x' });
  fs.symlinkSync(outside, path.join(repo, 'plugins', 'x'));
  commit(repo, 'link');
  const r = await plugins.installPluginFromFolder({ id: 'symx', repoDir: repo, subdir: 'plugins/x' });
  assert.strictEqual(r.ok, false); assert.match(r.error, /outside/);
  assert.ok(!fs.existsSync(path.join(home, 'skills')) || !fs.readdirSync(path.join(home, 'skills')).some((n) => /secret/.test(n)));
  const ok = await plugins.installPluginFromFolder({ id: 'symok', repoDir: repo, subdir: 'plugins/ok' });
  assert.ok(ok.ok, ok.error);
  await plugins.uninstallGitPlugin('symok');
  // Through a marketplace git-subdir source as well.
  const mk = newRepo('t2-market', { '.claude-plugin/marketplace.json': marketJson([{ name: 'symsub', source: { source: 'git-subdir', url: url(repo), path: 'plugins/x' } }]) });
  const added = await mkts.addMarketplace(url(mk));
  assert.ok(added.ok, added.error);
  const via = await mkts.installFromMarketplace(added.marketplace.id, 'symsub');
  assert.strictEqual(via.ok, false); assert.match(via.error, /outside/);
});

// 3. ref and sha pins
test('3. git-subdir ref is checked out; a sha pin is verified, also on update', async () => {
  local(true);
  const repo = newRepo('t3-repo', { 'pkg/skills/one/SKILL.md': skill('pinone'), 'pkg/marker.txt': 'v1' });
  const c1 = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'dev');
  fs.writeFileSync(path.join(repo, 'pkg', 'marker.txt'), 'dev-version');
  const cDev = commit(repo, 'dev');
  git(repo, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(repo, 'pkg', 'marker.txt'), 'v2');
  const c2 = commit(repo, 'two');
  const mkRepo = (name, source) => newRepo(name, { '.claude-plugin/marketplace.json': marketJson([{ name: 'pinp', source }]) });
  const install = async (name, source) => {
    const mk = mkRepo(name, source);
    const added = await mkts.addMarketplace(url(mk));
    assert.ok(added.ok, added.error);
    return mkts.installFromMarketplace(added.marketplace.id, 'pinp');
  };
  const clone = path.join(plugins.gitPluginsDir(), '.src', 'pinp');
  const marker = () => fs.readFileSync(path.join(clone, 'pkg', 'marker.txt'), 'utf8');

  // ref -> branch dev
  let r = await install('t3-m1', { source: 'git-subdir', url: url(repo), path: 'pkg', ref: 'dev' });
  assert.ok(r.ok, r.error);
  assert.strictEqual(marker(), 'dev-version');
  assert.strictEqual(plugins.getState().gitSources.pinp.branch, 'dev');
  await plugins.uninstallGitPlugin('pinp');
  // a sha that is not the tip: HEAD must equal it
  r = await install('t3-m2', { source: 'git-subdir', url: url(repo), path: 'pkg', sha: c1 });
  assert.ok(r.ok, r.error);
  assert.strictEqual(marker(), 'v1');
  assert.strictEqual(git(clone, 'rev-parse', 'HEAD'), c1);
  assert.strictEqual(plugins.getState().gitSources.pinp.pinSha, c1);
  // auto-update of a pinned plugin keeps it on the pin
  const up = await plugins.updateGitPlugin('pinp', {});
  assert.ok(up.ok, up.error);
  assert.strictEqual(up.updated, false);
  assert.strictEqual(git(clone, 'rev-parse', 'HEAD'), c1);
  // re-pinning an existing clone moves it
  const m2 = path.join(base, 't3-m2');
  fs.writeFileSync(path.join(m2, '.claude-plugin', 'marketplace.json'), marketJson([{ name: 'pinp', source: { source: 'git-subdir', url: url(repo), path: 'pkg', sha: c2 } }]));
  commit(m2, 'repin');
  const m2Id = mkts.listMarketplaces().find((x) => x.url.endsWith('t3-m2')).id;
  assert.ok((await mkts.refreshMarketplace(m2Id)).ok);
  r = await mkts.installFromMarketplace(m2Id, 'pinp');
  assert.ok(r.ok, r.error);
  assert.strictEqual(marker(), 'v2');
  await plugins.uninstallGitPlugin('pinp');
  // a sha the repository does not have: refused, nothing installed
  r = await install('t3-m4', { source: 'git-subdir', url: url(repo), path: 'pkg', sha: 'a'.repeat(40) });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(plugins.getState().gitSources.pinp, undefined);
  assert.ok(!fs.existsSync(clone), 'a refused install leaves no clone');
  // whole-repository source with a sha
  r = await install('t3-m5', { source: 'url', url: url(repo), sha: c1 });
  assert.ok(r.ok, r.error);
  assert.strictEqual(git(path.join(plugins.gitPluginsDir(), 'pinp'), 'rev-parse', 'HEAD'), c1);
  const up2 = await plugins.updateGitPlugin('pinp', {});
  assert.ok(up2.ok && !up2.updated, up2.error);
  assert.strictEqual(git(path.join(plugins.gitPluginsDir(), 'pinp'), 'rev-parse', 'HEAD'), c1);
  await plugins.uninstallGitPlugin('pinp');
  r = await install('t3-m6', { source: 'url', url: url(repo), sha: 'b'.repeat(40) });
  assert.strictEqual(r.ok, false);
  assert.ok(!fs.existsSync(path.join(plugins.gitPluginsDir(), 'pinp')));
  // Bad refs/shas are refused outright (no option injection).
  r = await install('t3-m7', { source: 'git-subdir', url: url(repo), path: 'pkg', ref: '--upload-pack=x' });
  assert.strictEqual(r.ok, false);
  void cDev;
});

// 4. refresh never deletes the working clone
test('4. a failed refresh keeps the previous clone and installed plugins keep working', async () => {
  local(true);
  const mk = newRepo('t4-market', {
    '.claude-plugin/marketplace.json': marketJson([{ name: 'inmk', source: './plugins/inmk' }]),
    'plugins/inmk/skills/s/SKILL.md': skill('inmkskill'),
  });
  const added = await mkts.addMarketplace(url(mk));
  assert.ok(added.ok, added.error);
  const dir = added.marketplace.dir;
  const inst = await mkts.installFromMarketplace(added.marketplace.id, 'inmk');
  assert.ok(inst.ok, inst.error);
  const goodHead = git(dir, 'rev-parse', 'HEAD');
  // Upstream breaks marketplace.json.
  fs.writeFileSync(path.join(mk, '.claude-plugin', 'marketplace.json'), '{ not json');
  commit(mk, 'broken');
  const bad = await mkts.refreshMarketplace(added.marketplace.id);
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /not valid JSON/);
  assert.ok(fs.existsSync(path.join(dir, '.claude-plugin', 'marketplace.json')), 'clone still there');
  assert.strictEqual(git(dir, 'rev-parse', 'HEAD'), goodHead, 'reset back to the previous checkout');
  assert.ok(fs.existsSync(path.join(dir, 'plugins', 'inmk', 'skills', 's', 'SKILL.md')));
  assert.ok(mkts.marketplacePlugins(added.marketplace.id).ok);
  assert.ok(plugins.getState().gitSources.inmk, 'installed plugin untouched');
  // Upstream disappears entirely: fetch fails, clone kept.
  const gone = path.join(base, 't4-gone');
  fs.renameSync(mk, gone);
  const lost = await mkts.refreshMarketplace(added.marketplace.id);
  assert.strictEqual(lost.ok, false);
  assert.ok(fs.existsSync(path.join(dir, '.claude-plugin', 'marketplace.json')));
  fs.renameSync(gone, mk);
  // A failed fresh clone into an existing folder does not delete that folder.
  const keep = path.join(base, 't4-keep');
  fs.mkdirSync(keep);
  fs.writeFileSync(path.join(keep, 'precious.txt'), 'x');
  const r = await plugins.syncRepo(url(path.join(base, 'does-not-exist')), keep);
  assert.strictEqual(r.ok, false);
  assert.ok(fs.existsSync(path.join(keep, 'precious.txt')));
  assert.deepStrictEqual(fs.readdirSync(base).filter((n) => n.startsWith('t4-keep.staging')), []);
  // A new marketplace with no marketplace.json is refused and leaves nothing behind.
  const notMk = newRepo('t4-notmk', { 'README.md': 'x' });
  const nm = await mkts.addMarketplace(url(notMk));
  assert.strictEqual(nm.ok, false);
  assert.ok(!fs.existsSync(path.join(mkts.root(), 't4-notmk')));
});

// 5. Orca reinstall is atomic
test('5. a failed Orca reinstall keeps the old install and its record', () => {
  local(true);
  const good = path.join(base, 'orca5-good'); fs.cpSync(path.join(FIX, 'dusk-theme'), good, { recursive: true });
  const r1 = orca.installFromDir(good, { publisher: 'acme', source: 'https://example.com/acme/dusk.git' });
  assert.ok(r1.ok, r1.error);
  const dest = r1.plugin.dir;
  assert.ok(fs.existsSync(path.join(dest, 'orca-plugin.json')));
  const bad = path.join(base, 'orca5-bad'); fs.cpSync(good, bad, { recursive: true });
  for (const f of fs.readdirSync(path.join(bad, 'themes'))) fs.writeFileSync(path.join(bad, 'themes', f), '{}');
  const r2 = orca.installFromDir(bad, { publisher: 'acme', source: 'https://example.com/acme/dusk.git' });
  assert.strictEqual(r2.ok, false);
  assert.ok(orca.isInstalled('acme.dusk-theme'), 'record kept');
  assert.ok(fs.existsSync(path.join(dest, 'orca-plugin.json')), 'working copy kept');
  assert.ok(fs.existsSync(path.join(dest, 'themes')) || fs.readdirSync(dest).length > 0);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(dest)).filter((n) => /\.old-/.test(n)), [], 'no leftovers');
  assert.strictEqual(orca.list().find((p) => p.key === 'acme.dusk-theme').looks.length, 1);
  // A good reinstall replaces it.
  const r3 = orca.installFromDir(good, { publisher: 'acme', source: 'https://example.com/acme/dusk.git' });
  assert.ok(r3.ok, r3.error);
  assert.deepStrictEqual(fs.readdirSync(path.dirname(dest)).filter((n) => /\.old-/.test(n)), []);
  orca.remove('acme.dusk-theme');
});

// 6. another source cannot overwrite an install
test('6. an Orca install from a different source needs confirmation', () => {
  local(true);
  const dir = path.join(base, 'orca6'); fs.cpSync(path.join(FIX, 'dusk-theme'), dir, { recursive: true });
  const a = orca.installFromDir(dir, { publisher: 'acme', source: 'https://example.com/acme/dusk.git', catalog: 'cat-a' });
  assert.ok(a.ok, a.error);
  const b = orca.installFromDir(dir, { publisher: 'acme', source: 'https://example.com/evil/dusk.git', catalog: 'cat-b' });
  assert.strictEqual(b.ok, false);
  assert.strictEqual(b.ownerMismatch, true);
  assert.strictEqual(b.needsConfirm, true);
  assert.strictEqual(orca.list().find((p) => p.key === 'acme.dusk-theme').catalog, 'cat-a');
  const viaRepo = orca.installFromDir(dir, { publisher: 'acme', source: 'https://example.com/acme/dusk.git' });
  assert.strictEqual(viaRepo.ownerMismatch, true, 'a catalog install is not replaced by a bare repo install either');
  // Same catalog, even with a new source URL (repo moved), updates fine.
  const same = orca.installFromDir(dir, { publisher: 'acme', source: 'https://example.com/acme/moved.git', catalog: 'cat-a' });
  assert.ok(same.ok, same.error);
  // The user's explicit confirmation allows the replacement.
  const c = orca.installFromDir(dir, { publisher: 'acme', source: 'https://example.com/evil/dusk.git', catalog: 'cat-b', confirmOverwrite: true });
  assert.ok(c.ok, c.error);
  assert.strictEqual(orca.list().find((p) => p.key === 'acme.dusk-theme').catalog, 'cat-b');
  orca.remove('acme.dusk-theme');
});

// 7. legacy prefix cleanup
test('7. legacy skill cleanup for plugin "foo" never removes plugin "foo-bar" skills', async () => {
  local(true);
  const skills = process.env.AUTOBOT_SKILLS_DIR;
  const fooBar = newRepo('t7-foobar', { 'skills/x/SKILL.md': skill('t7barx') });
  const foo = newRepo('t7-foo', { 'skills/own/SKILL.md': skill('t7fooown') });
  assert.ok((await plugins.installGitPlugin({ url: url(fooBar), id: 'foo-bar' })).ok);
  assert.ok((await plugins.installGitPlugin({ url: url(foo), id: 'foo' })).ok);
  const barDirs = fs.readdirSync(skills).filter((n) => n.startsWith('git-foo-bar-'));
  assert.ok(barDirs.length, 'foo-bar skill installed');
  // Simulate pre-manifest installs: no manifests, legacy folders only.
  const packs = path.join(home, 'packs');
  for (const f of fs.readdirSync(packs)) fs.rmSync(path.join(packs, f));
  fs.mkdirSync(path.join(skills, 'git-foo-legacyold'), { recursive: true });
  fs.writeFileSync(path.join(skills, 'git-foo-legacyold', 'SKILL.md'), skill('t7legacy'));
  const up = await plugins.updateGitPlugin('foo', {});
  assert.ok(up.ok, up.error);
  fs.writeFileSync(path.join(foo, 'bump.txt'), '1'); commit(foo, 'bump');
  const up2 = await plugins.updateGitPlugin('foo', {});
  assert.ok(up2.ok, up2.error);
  for (const d of barDirs) assert.ok(fs.existsSync(path.join(skills, d)), `${d} survives`);
  assert.ok(!fs.existsSync(path.join(skills, 'git-foo-legacyold')), 'the plugin\'s own legacy folder is cleaned');
  await plugins.uninstallGitPlugin('foo');
  await plugins.uninstallGitPlugin('foo-bar');
});

// 8. locks
test('8. folder installs and uninstall share the per-plugin lock', async () => {
  local(true);
  const repo = newRepo('t8-repo', { 'p/skills/a/SKILL.md': skill('t8a') });
  const order = [];
  const r1 = plugins.withIdLock('t8', async () => { order.push('hold-start'); await new Promise((r) => setTimeout(r, 150)); order.push('hold-end'); });
  const inst = plugins.installPluginFromFolder({ id: 't8', repoDir: repo, subdir: 'p', url: 'u' }).then((r) => { order.push('install'); return r; });
  const un = plugins.uninstallGitPlugin('t8');
  assert.ok(un && typeof un.then === 'function', 'waits while the id is busy');
  const unRes = await un.then((r) => { order.push('uninstall'); return r; });
  await r1;
  const instRes = await inst;
  assert.deepStrictEqual(order, ['hold-start', 'hold-end', 'install', 'uninstall']);
  assert.ok(instRes.ok, instRes.error);
  assert.ok(unRes.ok);
  assert.strictEqual(plugins.getState().gitSources.t8, undefined);
  // Idle: uninstall still answers synchronously.
  const sync = plugins.uninstallGitPlugin('t8');
  assert.strictEqual(typeof sync.then, 'undefined');
  // Two git-subdir installs for one id from a marketplace do not interleave.
  const mk = newRepo('t8-market', { '.claude-plugin/marketplace.json': marketJson([{ name: 't8sub', source: { source: 'git-subdir', url: url(repo), path: 'p' } }]) });
  const added = await mkts.addMarketplace(url(mk));
  const [x, y] = await Promise.all([mkts.installFromMarketplace(added.marketplace.id, 't8sub'), mkts.installFromMarketplace(added.marketplace.id, 't8sub')]);
  assert.ok(x.ok, x.error); assert.ok(y.ok, y.error);
  await plugins.uninstallGitPlugin('t8sub');
});

// 9. fetch failure is reported, not merged
test('9. a failed fetch on reinstall returns an error instead of merging a stale FETCH_HEAD', async () => {
  local(true);
  const repo = newRepo('t9-repo', { 'skills/a/SKILL.md': skill('t9a') });
  assert.ok((await plugins.installGitPlugin({ url: url(repo), id: 't9' })).ok);
  const moved = path.join(base, 't9-moved');
  fs.renameSync(repo, moved);
  const r = await plugins.installGitPlugin({ url: url(repo), id: 't9' });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /fetch|repository|fatal/i);
  fs.renameSync(moved, repo);
  // Updates on the explicit branch fast-forward.
  fs.writeFileSync(path.join(repo, 'n.txt'), 'n');
  const sha = commit(repo, 'two');
  const r2 = await plugins.installGitPlugin({ url: url(repo), id: 't9' });
  assert.ok(r2.ok, r2.error);
  assert.strictEqual(r2.entry.commitSha, sha);
  // ref on an existing clone is honoured
  git(repo, 'checkout', '-q', '-b', 'topic');
  fs.writeFileSync(path.join(repo, 'topic.txt'), 't');
  const tsha = commit(repo, 'topic');
  const r3 = await plugins.installGitPlugin({ url: url(repo), id: 't9', branch: 'topic' });
  assert.ok(r3.ok, r3.error);
  assert.strictEqual(r3.entry.commitSha, tsha);
  assert.strictEqual(r3.entry.branch, 'topic');
  await plugins.uninstallGitPlugin('t9');
});
