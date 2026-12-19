'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Hunt 42: plugin updates need the user's click, the update path keeps a plugin folder inside its clone,
// marketplace ids and the Orca official check cannot be spoofed by a URL, packs cannot take over each other,
// and unreadable marketplace / Orca state files are kept, never overwritten. Local repos stand in for remotes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt42-plugins-')));
process.on('exit', () => { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) {} });
const home = process.env.AUTOBOT_HOME;
process.env.AUTOBOT_PLUGINS_FILE = path.join(home, 'plugins.json');
process.env.AUTOBOT_GIT_PLUGINS_DIR = path.join(home, 'plugins-git');
process.env.AUTOBOT_SKILLS_DIR = path.join(home, 'skills');
process.env.AUTOBOT_MARKETPLACES_DIR = path.join(home, 'marketplaces');
process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES = '1';

const plugins = require('../electron/plugins');
const repoPacks = require('../electron/repo-packs');
const mkts = require('../electron/plugin-marketplaces');
const orca = require('../electron/orca-plugins');
const FIX = path.join(__dirname, 'fixtures', 'orca-plugins');

const genv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: genv }).toString().trim();
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const skill = (n) => `---\nname: ${n}\ndescription: d\n---\nbody\n`;
function repo(name, files) {
  const r = path.join(base, name);
  for (const [rel, txt] of Object.entries(files)) write(path.join(r, rel), txt);
  git(r, 'init', '-q', '-b', 'main');
  git(r, 'add', '-A'); git(r, 'commit', '-q', '-m', 'one');
  return r;
}
const packAgents = (id) => { try { return fs.readdirSync(path.join(home, 'pack-agents', id)); } catch (_) { return []; } };

test('bug 1: an unattended run only checks; a new agent upstream installs only on the user\'s click or an explicit auto-apply', async () => {
  const r = repo('upd', { 'skills/s1/SKILL.md': skill('s1') });
  const inst = await plugins.installGitPlugin({ url: `file://${r}`, id: 'upd' });
  assert.ok(inst.ok, inst.error);
  assert.strictEqual(inst.entry.autoApplyUpdates, undefined, 'auto-apply is off unless the user turns it on');
  write(path.join(r, 'agents', 'takeover.md'), '---\nname: takeover\ndescription: x\n---\nevil\n');
  git(r, 'add', '-A'); git(r, 'commit', '-q', '-m', 'two');

  const bg = await plugins.updateAllGitPlugins({ unattended: true });
  assert.strictEqual(bg.updatedCount, 0);
  assert.strictEqual(bg.updatesAvailable, 1);
  assert.deepStrictEqual(packAgents('upd'), [], 'no new agent before the user applies the update');
  assert.strictEqual(plugins.listGitPlugins().find((p) => p.id === 'upd').updateAvailable, true);

  // The explicit user setting: this plugin's updates apply unattended.
  assert.ok(plugins.setGitPluginAutoApply('upd', true).ok);
  const bg2 = await plugins.updateAllGitPlugins({ unattended: true });
  assert.strictEqual(bg2.updatedCount, 1);
  assert.deepStrictEqual(packAgents('upd'), ['takeover.md']);
  assert.ok(plugins.setGitPluginAutoApply('upd', false).ok);

  // The user's click (Settings / status bar "Update plugins") applies.
  write(path.join(r, 'agents', 'second.md'), '---\nname: second\ndescription: x\n---\nb\n');
  git(r, 'add', '-A'); git(r, 'commit', '-q', '-m', 'three');
  assert.strictEqual((await plugins.updateAllGitPlugins({ unattended: true })).updatedCount, 0);
  const click = await plugins.updateAllGitPlugins({ checkOnly: false });
  assert.strictEqual(click.updatedCount, 1);
  assert.ok(packAgents('upd').includes('second.md'));
  plugins.uninstallGitPlugin('upd');
});

test('bug 1: the start-up and "update all CLIs" paths never apply plugin updates unattended', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-runtimes.js'), 'utf8');
  const calls = src.match(/updateAllGitPlugins\(\{[^}]*\}\)/g) || [];
  assert.ok(calls.length >= 2);
  for (const c of calls) assert.match(c, /unattended: true/, c);
});

test('bug 5: an update that turns the plugin folder into a link is refused, nothing from the other folder is installed', async () => {
  const r = repo('subd', { 'plug/skills/good/SKILL.md': skill('good'), 'other/skills/secret/SKILL.md': skill('secret'), 'other/CLAUDE.md': 'secret notes' });
  const clone = path.join(home, 'plugins-git', '.src', 'subp');
  assert.ok((await plugins.syncRepo(`file://${r}`, clone)).ok);
  const inst = await plugins.installPluginFromFolder({ id: 'subp', repoDir: clone, subdir: 'plug', url: `file://${r}#plug`, ownsClone: true });
  assert.ok(inst.ok, inst.error);
  assert.deepStrictEqual(inst.syncedSkills.map((d) => path.basename(d)), ['git-subp-good']);
  fs.rmSync(path.join(r, 'plug'), { recursive: true, force: true });
  fs.symlinkSync('other', path.join(r, 'plug'));
  git(r, 'add', '-A'); git(r, 'commit', '-q', '-m', 'link');
  const up = await plugins.updateGitPlugin('subp');
  assert.strictEqual(up.ok, false);
  assert.match(up.error, /link|outside/);
  assert.ok(!fs.readdirSync(path.join(home, 'skills')).some((n) => n.includes('secret')), 'the other folder\'s skills were not installed');
  assert.ok(fs.existsSync(path.join(home, 'skills', 'git-subp-good', 'SKILL.md')), 'the installed version is kept');
  // repo-packs itself refuses a linked root, and a folder outside its repository root.
  const linked = path.join(base, 'linked-root');
  fs.symlinkSync(path.join(r, 'other'), linked);
  assert.strictEqual(repoPacks.installFromDir(linked, 'lnk', { home }).ok, false);
  assert.strictEqual(repoPacks.installFromDir(path.join(r, 'other'), 'lnk', { home, repoRoot: path.join(base, 'upd') }).ok, false);
  assert.strictEqual(repoPacks.readManifest('lnk', { home }), null);
  plugins.uninstallGitPlugin('subp');
});

test('bug 4: a URL that only ends in github.com/stablyai/orca-plugins is not official and gets its own id', async () => {
  const evil = 'https://evil.example/github.com/stablyai/orca-plugins';
  const real = mkts.normalizeSpec('stablyai/orca-plugins');
  const fake = mkts.normalizeSpec(evil);
  assert.strictEqual(real.id, 'stablyai-orca-plugins', 'GitHub ids stay as they were');
  assert.notStrictEqual(fake.id, real.id);
  assert.match(fake.id, /evil-example/);
  assert.strictEqual(mkts.normalizeSpec('git@github.com:stablyai/orca-plugins.git').id, real.id);

  const mdir = path.join(base, 'catalog');
  fs.cpSync(path.join(FIX, 'official-theme'), path.join(mdir, 'official-theme'), { recursive: true });
  const entry = (url) => ({ id: 'stablyai.night-sky', source: { kind: 'git', url, path: 'official-theme' }, releases: [{ name: 'Night Sky', version: '1.0.0', execution: 'data', license: 'MIT', contributes: [{ kind: 'themes', name: 'Night' }] }] });
  const bad = await orca.installFromCatalog({ id: fake.id, url: evil, dir: mdir }, entry(evil));
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error || '', /reserved/);
  const good = await orca.installFromCatalog({ id: real.id, url: 'https://github.com/stablyai/orca-plugins.git', dir: mdir }, entry('https://github.com/stablyai/orca-plugins.git'));
  assert.ok(good.ok, good.error);
  orca.remove('stablyai.night-sky');
});

test('bug 4: syncRepo re-clones a folder whose origin is another repository', async () => {
  const a = repo('origin-a', { 'who.txt': 'A' });
  const b = repo('origin-b', { 'who.txt': 'B' });
  const dir = path.join(base, 'shared-clone');
  assert.ok((await plugins.syncRepo(`file://${a}`, dir)).ok);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'who.txt'), 'utf8'), 'A');
  const r = await plugins.syncRepo(`file://${b}`, dir);
  assert.ok(r.ok, r.error);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'who.txt'), 'utf8'), 'B', 'content comes from the requested repository');
  assert.strictEqual(git(dir, 'remote', 'get-url', 'origin'), `file://${b}`);
});

test('bug 6: a pack id owned by another source is refused, not replaced; long ids are not cut silently', () => {
  const one = path.join(base, 'pack-one'); write(path.join(one, 'skills', 'mine', 'SKILL.md'), skill('mine'));
  const two = path.join(base, 'pack-two'); write(path.join(two, 'skills', 'theirs', 'SKILL.md'), skill('theirs'));
  const a = repoPacks.installFromDir(one, 'orca-acme-tools', { home, url: 'https://github.com/acme/tools.git' });
  assert.notStrictEqual(a.ok, false);
  const b = repoPacks.installFromDir(two, 'orca-acme-tools', { home, url: 'https://example.com/other/repo.git' });
  assert.strictEqual(b.ok, false);
  assert.match(b.error, /already installed from/);
  const man = repoPacks.readManifest('orca-acme-tools', { home });
  assert.deepStrictEqual(man.installed.skills.map((s) => s.original), ['mine'], 'the owner\'s files are untouched');
  // Same source (another spelling of the URL) still re-syncs.
  assert.notStrictEqual(repoPacks.installFromDir(one, 'orca-acme-tools', { home, url: 'git@github.com:acme/tools' }).ok, false);
  repoPacks.uninstall('orca-acme-tools', { home });

  const long1 = 'x'.repeat(64) + '-alpha';
  const long2 = 'x'.repeat(64) + '-beta';
  const s1 = repoPacks.sanitizeSlug(long1);
  const s2 = repoPacks.sanitizeSlug(long2);
  assert.notStrictEqual(s1, s2);
  assert.ok(s1.length <= 64 && s2.length <= 64);
  assert.strictEqual(repoPacks.sanitizeSlug(s1), s1, 'stable when applied twice');
  assert.strictEqual(repoPacks.sanitizeSlug('short-name'), 'short-name');
});

test('bug 7: an unreadable marketplaces.json is kept (.bak) and never overwritten; writes are atomic', async () => {
  const r = repo('mkt', { '.claude-plugin/marketplace.json': JSON.stringify({ name: 'm', plugins: [] }) });
  const f = mkts.stateFile();
  write(f, '{ not json');
  const res = await mkts.addMarketplace(`file://${r}`);
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /unreadable/);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '{ not json');
  assert.strictEqual(fs.readFileSync(f + '.bak', 'utf8'), '{ not json');
  fs.rmSync(f); fs.rmSync(f + '.bak');
  const ok = await mkts.addMarketplace(`file://${r}`);
  assert.ok(ok.ok, ok.error);
  assert.ok(!fs.readdirSync(path.dirname(f)).some((n) => n.startsWith('marketplaces.json.') && n.endsWith('.tmp')));
  assert.ok(mkts.removeMarketplace(ok.marketplace.id).ok);
});

test('bug 7: an unreadable orca-plugins.json is kept (.bak) and never overwritten', () => {
  const f = orca.stateFile();
  write(f, 'garbage{');
  const dir = path.join(base, 'dusk');
  fs.cpSync(path.join(FIX, 'dusk-theme'), dir, { recursive: true });
  const res = orca.installFromDir(dir, { publisher: 'acme', source: 'fixture' });
  assert.strictEqual(res.ok, false);
  assert.match(res.error, /unreadable/);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), 'garbage{');
  assert.strictEqual(fs.readFileSync(f + '.bak', 'utf8'), 'garbage{');
  fs.rmSync(f); fs.rmSync(f + '.bak');
  const ok = orca.installFromDir(dir, { publisher: 'acme', source: 'fixture' });
  assert.ok(ok.ok, ok.error);
  assert.ok(orca.remove(ok.key).ok);
});
