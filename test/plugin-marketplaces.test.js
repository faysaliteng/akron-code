'use strict';
require('./helpers/seal-home');
process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES = '1'; // test-only: local bare repos stand in for remotes
// Item 52: Claude Code plugin marketplaces. Local git repositories stand in for
// GitHub (file:// URLs), so the test needs no network and touches no real data.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mkt-'));
const home = path.join(base, 'home');
fs.mkdirSync(home, { recursive: true });
process.env.AUTOBOT_HOME = home;
process.env.AUTOBOT_PLUGINS_FILE = path.join(home, 'plugins.json');
process.env.AUTOBOT_GIT_PLUGINS_DIR = path.join(home, 'plugins-git');
process.env.AUTOBOT_SKILLS_DIR = path.join(home, 'skills');
process.env.AUTOBOT_MARKETPLACES_DIR = path.join(home, 'marketplaces');

const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const skill = (dir, name) => write(path.join(dir, 'skills', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill for the test\n---\n\nDo ${name}.\n`);
const repo = (dir) => { git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'one'); return `file://${dir}`; };

// A repository with a plugin in a sub-folder, and a whole-repo plugin.
const other = path.join(base, 'other'); skill(path.join(other, 'plugins', 'sub'), 'sub-skill');
write(path.join(other, 'plugins', 'sub', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'sub-demo', description: 'from a sub-folder' }));
const otherUrl = repo(other);
const whole = path.join(base, 'whole'); skill(whole, 'whole-skill');
write(path.join(whole, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'whole-demo' }));
const wholeUrl = repo(whole);
// The marketplace itself.
const mp = path.join(base, 'mp');
skill(path.join(mp, 'plugins', 'local-demo'), 'local-skill');
write(path.join(mp, 'plugins', 'local-demo', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'local-demo' }));
write(path.join(mp, '.claude-plugin', 'marketplace.json'), JSON.stringify({
  name: 'test-market', owner: { name: 'Tester' }, plugins: [
    { name: 'local-demo', description: 'A plugin in the marketplace folder', category: 'development', source: './plugins/local-demo' },
    { name: 'sub-demo', description: 'A folder of another repository', category: 'productivity', source: { source: 'git-subdir', url: otherUrl, path: 'plugins/sub' } },
    { name: 'whole-demo', description: 'A whole repository', category: 'development', source: { source: 'url', url: wholeUrl } },
    { name: 'npm-demo', description: 'An npm package', source: { source: 'npm', package: 'x' } },
    { name: 'escape', description: 'Reaches outside', source: '../outside' },
  ],
}));
const mpUrl = repo(mp);
const notMp = path.join(base, 'plain'); write(path.join(notMp, 'README.md'), 'hi'); const notMpUrl = repo(notMp);

test.after(() => { fs.rmSync(base, { recursive: true, force: true }); });

test('add a marketplace, list, search and filter its plugins', async () => {
  const m = require('../electron/plugin-marketplaces');
  assert.strictEqual(m.normalizeSpec('anthropics/claude-plugins-official').url, 'https://github.com/anthropics/claude-plugins-official.git');
  assert.strictEqual(m.normalizeSpec('https://github.com/a/b').url, 'https://github.com/a/b.git');
  assert.strictEqual(m.normalizeSpec('not a repo'), null);
  assert.strictEqual(m.OFFICIAL.spec, 'anthropics/claude-plugins-official');
  const bad = await m.addMarketplace(notMpUrl);
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /not a Claude Code marketplace/);
  const r = await m.addMarketplace(mpUrl);
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.marketplace.name, 'test-market');
  assert.strictEqual(r.marketplace.count, 5);
  assert.strictEqual(m.listMarketplaces().length, 1);
  const all = m.marketplacePlugins(r.marketplace.id);
  assert.strictEqual(all.total, 5);
  assert.deepStrictEqual(all.categories, ['development', 'productivity']);
  assert.deepStrictEqual(all.plugins.map((p) => p.kind), ['folder', 'git-subdir', 'url', 'npm', 'folder']);
  assert.deepStrictEqual(m.marketplacePlugins(r.marketplace.id, { query: 'whole' }).plugins.map((p) => p.name), ['whole-demo']);
  assert.deepStrictEqual(m.marketplacePlugins(r.marketplace.id, { category: 'productivity' }).plugins.map((p) => p.name), ['sub-demo']);
});

test('install each kind of source; refuse unsupported and escaping ones; remove cleanly', async () => {
  const m = require('../electron/plugin-marketplaces');
  const pl = require('../electron/plugins');
  const id = m.listMarketplaces()[0].id;
  for (const name of ['local-demo', 'sub-demo', 'whole-demo']) {
    const r = await m.installFromMarketplace(id, name);
    assert.ok(r && r.ok, `${name}: ${r && r.error}`);
    assert.ok(r.pack && r.pack.counts && r.pack.counts.skills >= 1, `${name} brought its skill`);
  }
  const npm = await m.installFromMarketplace(id, 'npm-demo');
  assert.strictEqual(npm.ok, false); assert.match(npm.error, /not supported yet/);
  const esc = await m.installFromMarketplace(id, 'escape');
  assert.strictEqual(esc.ok, false); assert.match(esc.error, /outside the marketplace/);
  assert.deepStrictEqual(m.marketplacePlugins(id).plugins.filter((p) => p.installed).map((p) => p.name).sort(), ['local-demo', 'sub-demo', 'whole-demo']);
  const st = pl.getState().gitSources;
  assert.strictEqual(st['local-demo'].marketplace, id);
  assert.strictEqual(st['sub-demo'].ownsClone, true);
  assert.strictEqual(st['whole-demo'].marketplace, id);
  // Removing a plugin from the marketplace folder keeps the marketplace clone.
  const mpDir = m.listMarketplaces()[0].dir;
  pl.uninstallGitPlugin('local-demo');
  assert.ok(fs.existsSync(path.join(mpDir, '.claude-plugin', 'marketplace.json')), 'the marketplace clone stays');
  // Removing a git-subdir plugin removes the clone made for it.
  const subClone = st['sub-demo'].dir;
  pl.uninstallGitPlugin('sub-demo');
  assert.strictEqual(fs.existsSync(subClone), false);
  // Removing the marketplace removes its clone; plugins installed from it stay.
  assert.ok(m.removeMarketplace(id).ok);
  assert.strictEqual(fs.existsSync(mpDir), false);
  assert.ok(pl.getState().gitSources['whole-demo'], 'installed plugins stay');
  assert.strictEqual(m.listMarketplaces().length, 0);
});

test('update: Refresh finds newer versions of installed plugins; Update installs them; nothing changes before', async () => {
  const m = require('../electron/plugin-marketplaces');
  const pl = require('../electron/plugins');
  const r = await m.addMarketplace(mpUrl);
  assert.ok(r.ok, r.error);
  const id = r.marketplace.id;
  for (const name of ['local-demo', 'sub-demo', 'whole-demo']) {
    const x = await m.installFromMarketplace(id, name);
    assert.ok(x && x.ok, `${name}: ${x && x.error}`);
    assert.strictEqual(x.pack.counts.skills, 1, `${name} has one skill`);
  }
  assert.strictEqual(pl.getState().gitSources['local-demo'].mpPrint.length, 32, 'a fingerprint is kept at install');
  // Nothing new yet.
  let c = await m.checkMarketplaceUpdates(id);
  assert.deepStrictEqual(c.updates, []);
  assert.deepStrictEqual(m.marketplacePlugins(id).plugins.filter((p) => p.update).map((p) => p.name), []);
  // New versions land: a second skill in the marketplace folder, in the whole repository and in the other repository.
  skill(path.join(mp, 'plugins', 'local-demo'), 'local-skill-two'); git(mp, 'add', '.'); git(mp, 'commit', '-q', '-m', 'two');
  skill(whole, 'whole-skill-two'); git(whole, 'add', '.'); git(whole, 'commit', '-q', '-m', 'two');
  skill(path.join(other, 'plugins', 'sub'), 'sub-skill-two'); git(other, 'add', '.'); git(other, 'commit', '-q', '-m', 'two');
  // Before Refresh the marketplace's own copy is old; the plugins in their own repositories are already newer.
  c = await m.checkMarketplaceUpdates(id);
  assert.deepStrictEqual(c.updates.sort(), ['sub-demo', 'whole-demo']);
  assert.ok((await m.refreshMarketplace(id)).ok);
  c = await m.checkMarketplaceUpdates(id);
  assert.deepStrictEqual(c.updates.sort(), ['local-demo', 'sub-demo', 'whole-demo']);
  assert.deepStrictEqual(m.marketplacePlugins(id).plugins.filter((p) => p.update).map((p) => p.name).sort(), ['local-demo', 'sub-demo', 'whole-demo']);
  // Nothing was installed by checking: still one skill each.
  assert.strictEqual(pl.getState().gitSources['local-demo'].packCounts.skills, 1);
  // Update each one.
  for (const name of ['local-demo', 'sub-demo', 'whole-demo']) {
    const u = await m.updateFromMarketplace(id, name);
    assert.ok(u && u.ok && u.updated, `${name}: ${u && u.error}`);
    assert.strictEqual(u.pack.counts.skills, 2, `${name} now has its second skill`);
  }
  assert.deepStrictEqual(m.marketplacePlugins(id).plugins.filter((p) => p.update).map((p) => p.name), [], 'all up to date');
  assert.deepStrictEqual((await m.checkMarketplaceUpdates(id)).updates, []);
  // Only installed plugins can be updated.
  const no = await m.updateFromMarketplace(id, 'npm-demo');
  assert.strictEqual(no.ok, false); assert.match(no.error, /not installed/);
});

test('the panel: Refresh reports updates in plain words; Update and Update all buttons', async () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const src = read('src', 'components', 'customizations', 'ClaudeMarketplaces.jsx');
  assert.match(src, /api\.marketplaceCheckUpdates\(m\.id\)/);
  assert.match(src, /data-testid="mkt-update"/);
  assert.match(src, /data-testid="mkt-update-all"/);
  assert.match(src, /Update ready/);
  assert.match(src, /import \{ updatesLine \} from '\.\/marketplaceText\.js';/);
  const { updatesLine } = await import(path.join(__dirname, '..', 'src', 'components', 'customizations', 'marketplaceText.js'));
  assert.strictEqual(updatesLine(null), '');
  assert.strictEqual(updatesLine({ ok: true, updates: [] }), ' Installed plugins are up to date.');
  assert.strictEqual(updatesLine({ ok: true, updates: ['a'] }), ' 1 update ready: a.');
  assert.strictEqual(updatesLine({ ok: true, updates: ['a', 'b', 'c', 'd', 'e'], errors: ['x'] }), ' 5 updates ready: a, b, c, d…. Could not check 1.');
});

test('wired: IPC, preload and the Customizations panel', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  for (const ch of ['marketplaces', 'marketplaceAdd', 'marketplaceRefresh', 'marketplaceRemove', 'marketplacePlugins', 'marketplaceInstall', 'marketplaceCheckUpdates', 'marketplaceUpdate']) {
    assert.match(ipc, new RegExp(`ipcMain\\.handle\\('autobot:${ch}'`));
    assert.match(read('electron', 'preload.js'), new RegExp(`  ${ch}: `));
  }
  assert.match(read('src', 'components', 'customizations', 'CustomizationsHub.jsx'), /<ClaudeMarketplaces /);
});
