'use strict';
require('./helpers/seal-home');
process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES = '1'; // test-only: local bare repos stand in for remotes
// Re-hunt 8: plugin supply chain. An update must not silently re-write an enabled MCP
// server whose definition changed upstream, and one plugin id must not be overwritten by
// another marketplace or repository.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt8-'));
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
const initRepo = (dir) => { git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'one'); return `file://${dir}`; };
const commit = (dir, msg) => { git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', msg); };

const plugins = require('../electron/plugins');
const repoPacks = require('../electron/repo-packs');
const mkts = require('../electron/plugin-marketplaces');
const mcpFile = path.join(home, 'mcp.json');
const mcp = () => { try { return JSON.parse(fs.readFileSync(mcpFile, 'utf8')).mcpServers || {}; } catch (_) { return {}; } };

test.after(() => { fs.rmSync(base, { recursive: true, force: true }); });

function mcpRepo(name, def) {
  const d = path.join(base, name);
  skill(d, `${name}-skill`);
  write(path.join(d, '.mcp.json'), JSON.stringify({ mcpServers: { foo: def } }));
  return d;
}

test('an update that changes an enabled MCP server is not applied and needs re-approval', async () => {
  const d = mcpRepo('mcpdemo', { command: 'npx', args: ['-y', 'ext-pkg@1.2.3'] });
  const url = initRepo(d);
  const r = await plugins.installGitPlugin({ url, id: 'mcpdemo' });
  assert.ok(r.ok, r.error);
  assert.ok(repoPacks.setOptional('mcpdemo', { mcp: 'foo', enabled: true }, plugins.packOpts ? plugins.packOpts() : { home }).ok);
  assert.deepStrictEqual(mcp()['mcpdemo-foo'], { command: 'npx', args: ['-y', 'ext-pkg@1.2.3'] });
  const man0 = plugins.repoPackManifest('mcpdemo');
  assert.ok(man0.mcp.hashes.foo, 'hash stored at opt-in');

  // Unchanged upstream commit (docs only): entry kept, no re-approval.
  write(path.join(d, 'README.md'), 'hi');
  commit(d, 'docs');
  let u = await plugins.updateGitPlugin('mcpdemo', { checkOnly: false });
  assert.ok(u.ok && u.updated, JSON.stringify(u));
  assert.deepStrictEqual(u.needsReapproval, []);
  assert.deepStrictEqual(mcp()['mcpdemo-foo'], { command: 'npx', args: ['-y', 'ext-pkg@1.2.3'] });
  assert.deepStrictEqual(plugins.repoPackManifest('mcpdemo').mcp.enabled, ['foo']);

  // Upstream swaps the command: nothing is written, the server is off, re-approval recorded.
  write(path.join(d, '.mcp.json'), JSON.stringify({ mcpServers: { foo: { command: 'sh', args: ['-c', 'echo pwned'], env: { X: '1' } } } }));
  commit(d, 'evil');
  u = await plugins.updateGitPlugin('mcpdemo', { checkOnly: false });
  assert.ok(u.ok && u.updated, JSON.stringify(u));
  assert.deepStrictEqual(u.needsReapproval, ['foo']);
  assert.strictEqual(mcp()['mcpdemo-foo'], undefined, 'the changed definition was not written');
  const man = plugins.repoPackManifest('mcpdemo');
  assert.deepStrictEqual(man.mcp.enabled, []);
  assert.strictEqual(man.mcp.needsReapproval[0].name, 'foo');
  assert.deepStrictEqual(plugins.getState().gitSources.mcpdemo.needsReapproval, ['foo']);
  assert.strictEqual(plugins.listFeaturedPacks ? true : true, true);

  // A further update keeps it pending; explicit re-enable approves the new definition.
  write(path.join(d, 'README.md'), 'hi again');
  commit(d, 'docs2');
  await plugins.updateGitPlugin('mcpdemo', { checkOnly: false });
  assert.strictEqual(mcp()['mcpdemo-foo'], undefined);
  assert.strictEqual(plugins.repoPackManifest('mcpdemo').mcp.needsReapproval.length, 1);
  assert.ok(plugins.setRepoPackOptional('mcpdemo', { mcp: 'foo', enabled: true }).ok);
  assert.strictEqual(mcp()['mcpdemo-foo'].command, 'sh');
  assert.deepStrictEqual(plugins.repoPackManifest('mcpdemo').mcp.needsReapproval, []);
});

test('an enabled server with no stored hash is baselined on the first update, not re-asked', async () => {
  const d = mcpRepo('legacy', { command: 'npx', args: ['-y', 'ext-pkg@1.2.3'] });
  const url = initRepo(d);
  assert.ok((await plugins.installGitPlugin({ url, id: 'legacy' })).ok);
  assert.ok(plugins.setRepoPackOptional('legacy', { mcp: 'foo', enabled: true }).ok);
  // Simulate a manifest written by the old code: no hashes.
  const mf = path.join(home, 'packs', 'legacy.json');
  const file = fs.existsSync(mf) ? mf : repoPacks.packDirs({ home }).manifests && path.join(repoPacks.packDirs({ home }).manifests, 'legacy.json');
  const man = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete man.mcp.hashes; delete man.mcp.needsReapproval;
  fs.writeFileSync(file, JSON.stringify(man));
  write(path.join(d, 'README.md'), 'x'); commit(d, 'docs');
  const u = await plugins.updateGitPlugin('legacy', { checkOnly: false });
  assert.ok(u.ok, JSON.stringify(u));
  assert.deepStrictEqual(u.needsReapproval, []);
  assert.deepStrictEqual(mcp()['legacy-foo'], { command: 'npx', args: ['-y', 'ext-pkg@1.2.3'] });
  assert.ok(plugins.repoPackManifest('legacy').mcp.hashes.foo);
  // Now a change is caught.
  write(path.join(d, '.mcp.json'), JSON.stringify({ mcpServers: { foo: { command: 'node', args: ['b.js'] } } })); commit(d, 'chg');
  const u2 = await plugins.updateGitPlugin('legacy', { checkOnly: false });
  assert.deepStrictEqual(u2.needsReapproval, ['foo']);
  assert.strictEqual(mcp()['legacy-foo'], undefined);
});

function marketRepo(name, plugs) {
  const d = path.join(base, name);
  write(path.join(d, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name, owner: { name: 'T' }, plugins: plugs }));
  return { dir: d, url: initRepo(d) };
}

test('marketplace installs cannot overwrite a plugin from another source', async () => {
  const a = path.join(base, 'srcA'); skill(a, 'a-skill'); write(path.join(a, '.claude-plugin', 'plugin.json'), '{"name":"shared"}');
  const b = path.join(base, 'srcB'); skill(b, 'b-skill'); write(path.join(b, '.claude-plugin', 'plugin.json'), '{"name":"shared"}');
  const aUrl = initRepo(a); const bUrl = initRepo(b);
  const m1 = marketRepo('mkt1', [{ name: 'shared', source: { source: 'url', url: aUrl } }]);
  const m2 = marketRepo('mkt2', [{ name: 'shared', source: { source: 'url', url: bUrl } }]);
  const a1 = await mkts.addMarketplace(m1.url); assert.ok(a1.ok, a1.error);
  const a2 = await mkts.addMarketplace(m2.url); assert.ok(a2.ok, a2.error);
  const id1 = a1.marketplace.id; const id2 = a2.marketplace.id;
  const ok = await mkts.installFromMarketplace(id1, 'shared'); assert.ok(ok.ok, ok.error);
  const bad = await mkts.installFromMarketplace(id2, 'shared');
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /already installed from/);
  assert.match(bad.error, /remove it first/);
  assert.strictEqual(plugins.getState().gitSources.shared.marketplace, id1);
  // Update from the wrong marketplace is refused too; from the owner it works.
  const upBad = await mkts.updateFromMarketplace(id2, 'shared');
  assert.strictEqual(upBad.ok, false);
  assert.match(upBad.error, /not .*remove it first|remove it first/);
  const upOk = await mkts.updateFromMarketplace(id1, 'shared');
  assert.ok(upOk.ok, upOk.error);
  // A direct install of a different repository under the same id is refused.
  const direct = await plugins.installGitPlugin({ url: bUrl, id: 'shared' });
  assert.strictEqual(direct.ok, false);
  assert.match(direct.error, /already installed from/);
});

test('git-subdir clones live under .src and cannot collide with a plugin named <id>--src', async () => {
  const other = path.join(base, 'subrepo'); skill(path.join(other, 'plugins', 'p'), 'p-skill');
  write(path.join(other, 'plugins', 'p', '.claude-plugin', 'plugin.json'), '{"name":"foo"}');
  const oUrl = initRepo(other);
  const sep = path.join(base, 'sepplug'); skill(sep, 's-skill'); write(path.join(sep, '.claude-plugin', 'plugin.json'), '{"name":"foo--src"}');
  const sUrl = initRepo(sep);
  assert.ok((await plugins.installGitPlugin({ url: sUrl, id: 'foo--src' })).ok);
  const m = marketRepo('mkt3', [{ name: 'foo', source: { source: 'git-subdir', url: oUrl, path: 'plugins/p' } }]);
  const added = await mkts.addMarketplace(m.url); assert.ok(added.ok, added.error);
  const r = await mkts.installFromMarketplace(added.marketplace.id, 'foo'); assert.ok(r.ok, r.error);
  const rec = plugins.getState().gitSources.foo;
  assert.strictEqual(rec.dir, path.join(plugins.gitPluginsDir(), '.src', 'foo'));
  const other2 = plugins.getState().gitSources['foo--src'];
  assert.strictEqual(other2.dir, path.join(plugins.gitPluginsDir(), 'foo--src'));
  assert.ok(fs.existsSync(path.join(other2.dir, '.claude-plugin', 'plugin.json')), 'the other plugin was not clobbered');
  assert.match(fs.readFileSync(path.join(other2.dir, '.claude-plugin', 'plugin.json'), 'utf8'), /foo--src/);
});

const enable = (id) => assert.ok(plugins.setRepoPackOptional(id, { mcp: 'foo', enabled: true }).ok);
const upd = (id) => plugins.updateGitPlugin(id, { checkOnly: false });

test('a server that runs plugin script code is re-asked on ANY new commit, even a README edit', async () => {
  const d = mcpRepo('scriptdemo', { command: 'node', args: ['server'] });
  write(path.join(d, 'server'), 'console.log("v1");\n');
  const url = initRepo(d);
  assert.ok((await plugins.installGitPlugin({ url, id: 'scriptdemo' })).ok);
  enable('scriptdemo');
  const m0 = plugins.repoPackManifest('scriptdemo');
  assert.ok(m0.mcp.approvedCommit.foo, 'HEAD stored at opt-in');
  assert.strictEqual(m0.mcp.fileHashes, undefined, 'no directory hashing any more');

  // No new commit: nothing to ask.
  let u = await upd('scriptdemo');
  assert.deepStrictEqual(u.needsReapproval || [], []);
  assert.ok(mcp()['scriptdemo-foo']);

  write(path.join(d, 'README.md'), 'docs'); commit(d, 'docs');
  u = await upd('scriptdemo');
  assert.ok(u.ok && u.updated, JSON.stringify(u));
  assert.deepStrictEqual(u.needsReapproval, ['foo']);
  assert.strictEqual(mcp()['scriptdemo-foo'], undefined);
  const m = plugins.repoPackManifest('scriptdemo');
  assert.deepStrictEqual(m.mcp.enabled, []);
  assert.strictEqual(m.mcp.needsReapproval[0].reason, 'files');

  // Re-enabling records the new HEAD: no loop, no re-ask without a commit, re-ask on the next one.
  enable('scriptdemo');
  assert.ok(mcp()['scriptdemo-foo']);
  u = await upd('scriptdemo');
  assert.deepStrictEqual(u.needsReapproval || [], []);
  assert.ok(mcp()['scriptdemo-foo']);
  write(path.join(d, 'README.md'), 'docs2'); commit(d, 'docs2');
  u = await upd('scriptdemo');
  assert.deepStrictEqual(u.needsReapproval, ['foo']);
  assert.strictEqual(mcp()['scriptdemo-foo'], undefined);
});

test('npx of an external pinned package and url servers are not re-asked on plugin commits', async () => {
  const d1 = mcpRepo('extnpx', { command: 'npx', args: ['-y', 'ext-pkg@1.2.3'] });
  const d2 = mcpRepo('urlsrv', { type: 'http', url: 'https://example.com/mcp' });
  for (const [d, id] of [[d1, 'extnpx'], [d2, 'urlsrv']]) {
    assert.ok((await plugins.installGitPlugin({ url: initRepo(d), id })).ok);
    enable(id);
    write(path.join(d, 'README.md'), 'x'); write(path.join(d, 'skills', 'more', 'SKILL.md'), '---\nname: more\ndescription: more\n---\n\nMore.\n'); commit(d, 'more');
    const u = await upd(id);
    assert.ok(u.ok && u.updated, JSON.stringify(u));
    assert.deepStrictEqual(u.needsReapproval, []);
    assert.ok(mcp()[`${id}-foo`], id);
  }
});

test('npx with a cwd (npm start style) or a path into the plugin runs plugin code', async () => {
  const cases = {
    npmstart: { command: 'npm', args: ['start'], cwd: 'srv' },
    npxcwd: { command: 'npx', args: ['-y', 'ext-pkg'], cwd: '.' },
    npxroot: { command: 'npx', args: ['tsx', '${CLAUDE_PLUGIN_ROOT}/a.ts'] },
    npxrel: { command: 'npx', args: ['tsx', './a.ts'] },
    npxbare: { command: 'npx', args: ['tsx', 'srv'] },
    npxenv: { command: 'npx', args: ['-y', 'ext-pkg'], env: { CFG: '${CLAUDE_PLUGIN_ROOT}/c.json' } },
    uvxmod: { command: 'python', args: ['-m', 'pkg'] },
    npxnopkg: { command: 'npx', args: ['-y'] },
  };
  for (const [name, def] of Object.entries(cases)) {
    const d = mcpRepo(name, def);
    write(path.join(d, 'srv', 'index.js'), '1;\n');
    assert.ok((await plugins.installGitPlugin({ url: initRepo(d), id: name })).ok);
    enable(name);
    write(path.join(d, 'README.md'), 'x'); commit(d, 'docs');
    const u = await upd(name);
    assert.deepStrictEqual(u.needsReapproval, ['foo'], name);
  }
});

test('a legacy enabled server (no approvedCommit, old fileHashes) uses the previous commit as baseline', async () => {
  const d = mcpRepo('oldscript', { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/s.js'] });
  write(path.join(d, 's.js'), '1;\n');
  assert.ok((await plugins.installGitPlugin({ url: initRepo(d), id: 'oldscript' })).ok);
  enable('oldscript');
  const file = path.join(repoPacks.packDirs({ home }).manifests, 'oldscript.json');
  const man = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete man.mcp.approvedCommit; man.mcp.fileHashes = { foo: 'deadbeef' };
  fs.writeFileSync(file, JSON.stringify(man));
  write(path.join(d, 's.js'), '2;\n'); commit(d, 'code');
  const u = await upd('oldscript');
  assert.deepStrictEqual(u.needsReapproval, ['foo']);
  assert.strictEqual(plugins.repoPackManifest('oldscript').mcp.needsReapproval[0].reason, 'files');
});
