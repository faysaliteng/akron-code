'use strict';
require('./helpers/seal-home');
process.env.AUTOBOT_ALLOW_LOCAL_GIT_SOURCES = '1'; // test-only: local bare repos stand in for remotes
// Item 53: Orca plugins in Akron, from the fixture folders in test/fixtures/orca-plugins.
// No network: catalogs and repositories are local git repositories (file:// URLs).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const FIX = path.join(__dirname, 'fixtures', 'orca-plugins');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-orca-'));
const home = path.join(base, 'home');
fs.mkdirSync(home, { recursive: true });
process.env.AUTOBOT_HOME = home;
process.env.AUTOBOT_PLUGINS_FILE = path.join(home, 'plugins.json');
process.env.AUTOBOT_GIT_PLUGINS_DIR = path.join(home, 'plugins-git');
process.env.AUTOBOT_SKILLS_DIR = path.join(home, 'skills');
process.env.AUTOBOT_MARKETPLACES_DIR = path.join(home, 'marketplaces');

const orca = require('../electron/orca-plugins');
const ide = require('../electron/ide-extensions');
const pl = require('../electron/plugins');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test.after(() => { fs.rmSync(base, { recursive: true, force: true }); });

test('inspect: data plugins install; code plugins, missing licences and reserved publishers are refused with the reason', () => {
  const dusk = orca.inspect(path.join(FIX, 'dusk-theme'), { publisher: 'acme' });
  assert.ok(dusk.ok && dusk.installable, dusk.refusal);
  assert.strictEqual(dusk.key, 'acme.dusk-theme');
  assert.strictEqual(dusk.license, 'MIT');
  assert.deepStrictEqual(dusk.supported, [{ kind: 'themes', names: ['Dusk', 'Dawn'] }]);
  assert.strictEqual(dusk.manifest, undefined, 'the raw manifest is not handed out');

  const code = orca.inspect(path.join(FIX, 'panel-worker'), { publisher: 'acme' });
  assert.strictEqual(code.installable, false);
  assert.match(code.refusal, /trusted-worker plugin/);
  assert.deepStrictEqual(code.unsupported.map((u) => u.kind).sort(), ['commands', 'hooks', 'main', 'panels']);
  for (const u of code.unsupported) assert.ok(u.reason.length > 20, `${u.kind} has a reason`);
  assert.match(code.unsupported.find((u) => u.kind === 'main').reason, /never run/);

  const lic = orca.inspect(path.join(FIX, 'no-license'), { publisher: 'acme' });
  assert.strictEqual(lic.installable, false);
  assert.match(lic.refusal, /No licence/);
  assert.match(orca.inspect(path.join(FIX, 'solar-terminal')).license, /^See LICENSE$/, 'a LICENSE file counts');

  assert.match(orca.inspect(path.join(FIX, 'official-theme'), { publisher: 'stablyai' }).refusal, /reserved for Orca's official catalog/);
  assert.match(orca.inspect(path.join(FIX, 'official-theme'), { publisher: 'orca-fan' }).refusal, /reserved/);
  assert.ok(orca.inspect(path.join(FIX, 'official-theme'), { publisher: 'stablyai', official: true }).installable);
  assert.match(orca.inspect(FIX).error, /no orca-plugin\.json/);
});

test('colours: parsed and written back, never passed through as text', () => {
  assert.deepStrictEqual(orca.parseColor('#abc'), { r: 170, g: 187, b: 204, a: 1 });
  assert.deepStrictEqual(orca.parseColor('rgb(34 26 58)'), { r: 34, g: 26, b: 58, a: 1 });
  assert.strictEqual(orca.parseColor('rgba(1, 2, 3, 0.5)').a, 0.5);
  assert.ok(orca.parseColor('hsl(255, 30%, 70%)'));
  for (const bad of ['red; } body {', 'url(x)', 'var(--x)', 'calc(1px)', 'rgb()', 'rgb(1)', 'Canvas', 'light-dark(#fff, #000)', '']) assert.strictEqual(orca.parseColor(bad), null, bad);
  assert.throws(() => orca.themeToLook({ base: 'dark', tokens: { '--background': '#777', '--foreground': '#888' } }), /below 4\.5:1/);
  assert.throws(() => orca.themeToLook({ tokens: { '--background': '#000', '--foreground': '#fff' } }), /base/);
});

test('themes become a look (dark + light pair), an editor theme, and CSS with only parsed colours', () => {
  const r = orca.installFromDir(path.join(FIX, 'dusk-theme'), { publisher: 'acme', source: 'fixture' });
  assert.ok(r.ok, r.error);
  const p = r.plugin;
  assert.strictEqual(p.looks.length, 1, 'one dark + one light theme make one look');
  const look = p.looks[0];
  assert.strictEqual(look.id, 'orca-acme-dusk-theme');
  assert.strictEqual(look.label, 'Dusk');
  assert.strictEqual(look.accent, '#ff7ad9');
  assert.strictEqual(look.lightAccent, '#8a3ffc');
  assert.strictEqual(look.dark['--bg-000'], '#1b1430');
  assert.strictEqual(look.dark['--bg-100'], '#221a3a', 'rgb(34 26 58) -> hex');
  assert.strictEqual(look.dark['--text-000'], '#e8e0ff');
  assert.strictEqual(look.dark['--border'], 'rgba(232, 224, 255, 0.12)');
  assert.strictEqual(look.light['--bg-000'], '#fbf7ff');
  assert.strictEqual(look.only, undefined);
  for (const k of ['--bg-000', '--bg-100', '--bg-200', '--bg-300', '--bg-400', '--text-000', '--text-100', '--text-200', '--text-300', '--text-400', '--border', '--border-strong']) {
    assert.ok(look.dark[k] && look.light[k], `${k} in both modes`);
  }
  const ap = orca.appearance();
  assert.match(ap.css, /\.app\.app\[data-look="orca-acme-dusk-theme"\]:not\(\[data-theme="light"\]\) \{ --bg-000: #1b1430;/);
  assert.match(ap.css, /\.app\.app\[data-look="orca-acme-dusk-theme"\]\[data-theme="light"\] \{ --bg-000: #fbf7ff;/);
  assert.doesNotMatch(ap.css, /display|body|url\(|;\s*}\s*\w+\s*{/, 'the injected token is dropped');
  const al = ap.looks.find((l) => l.id === look.id);
  assert.deepStrictEqual(al.dark, ['#1b1430', '#221a3a', '#e8e0ff']);
  assert.strictEqual(al.plugin, 'Dusk');
  // The IDE gets the editor colour themes (tokens + tokenColors), via its own declarative loader.
  assert.ok(p.ideExtension);
  const loaded = ide.load();
  const dark = loaded.themes.find((t) => t.label === 'Dusk (Orca)');
  assert.ok(dark, 'editor theme registered');
  assert.strictEqual(dark.uiTheme, 'vs-dark');
  assert.strictEqual(dark.data.colors['editor.background'], '#1b1430');
  assert.deepStrictEqual(dark.data.tokenColors, [
    { scope: 'comment', settings: { foreground: '#8f84ad', fontStyle: 'italic' } },
    { scope: ['keyword', 'storage'], settings: { foreground: '#ff7ad9' } },
  ], 'a rule without a usable colour is dropped');
  assert.ok(loaded.themes.find((t) => t.label === 'Dawn (Orca)' && t.uiTheme === 'vs'));
  // Only what Akron uses is copied.
  const files = fs.readdirSync(p.dir, { recursive: true }).map(String).sort();
  assert.deepStrictEqual(files, ['orca-plugin.json', 'themes', 'themes/dawn.json', 'themes/dusk.json'].map((f) => f.split('/').join(path.sep)));
});

test('a terminal theme becomes an xterm palette (hex colours only)', () => {
  const r = orca.installFromDir(path.join(FIX, 'solar-terminal'), { publisher: 'acme' });
  assert.ok(r.ok, r.error);
  const t = r.plugin.terminalThemes[0];
  assert.strictEqual(t.id, 'orca-acme-solar-terminal-solar-dark');
  assert.strictEqual(t.mode, 'dark');
  assert.deepStrictEqual(t.colors, { foreground: '#839496', background: '#002b36', red: '#dc322f', green: '#859900' }, 'the bad cursor value is dropped');
  assert.ok(fs.existsSync(path.join(r.plugin.dir, 'LICENSE')), 'the licence file travels with it');
  assert.ok(orca.appearance().terminalThemes.some((x) => x.id === t.id && x.plugin === 'Solar Terminal'));
  assert.throws(() => orca.terminalPalette({ terminal: { background: '#000' } }), /needs background, foreground/);
});

test('a TextMate syntax and an icon theme reach the IDE editor', () => {
  const r = orca.installFromDir(path.join(FIX, 'gleamish'), { publisher: 'acme' });
  assert.ok(r.ok, r.error);
  assert.deepStrictEqual(r.plugin.syntaxes, [{ id: 'gleamish', title: 'Gleamish', scopeName: 'source.gleamish', extensions: ['.gleamish'] }]);
  const loaded = ide.load();
  const lang = loaded.languages.find((l) => l.id === 'gleamish');
  assert.ok(lang, 'language registered');
  assert.deepStrictEqual(lang.extensions, ['.gleamish']);
  assert.deepStrictEqual(lang.filenames, ['gleamish.toml']);
  assert.deepStrictEqual(lang.configuration.comments, { lineComment: '//' });
  const g = loaded.grammars.find((x) => x.scopeName === 'source.gleamish');
  assert.ok(g && g.language === 'gleamish');
  assert.match(g.content, /keyword\.control\.gleamish/);
  const it = loaded.iconThemes.find((x) => x.label === 'Tiny Icons (Orca)');
  assert.ok(it, 'icon theme registered');
  const theme = ide.iconTheme(it.id);
  assert.ok(theme.ok, theme.error);
  assert.ok(theme.theme.file && theme.theme.folder);
  assert.ok(theme.theme.fileExtensions.gleamish);
  assert.strictEqual(theme.theme.fileExtensions.evil, undefined, 'an icon outside the plugin is dropped');
  const icons = ide.iconImages(it.id, [theme.theme.fileExtensions.gleamish]);
  assert.match(icons.icons[theme.theme.fileExtensions.gleamish], /^data:image\/svg\+xml;base64,/);
});

test('fonts: WOFF/WOFF2 checked by their bytes, named with the plugin, served as @font-face', () => {
  const r = orca.installFromDir(path.join(FIX, 'mono-font'), { publisher: 'acme' });
  assert.ok(r.ok, r.error);
  const f = r.plugin.fonts[0];
  assert.strictEqual(f.family, 'Mono Fixture (acme.mono-font)', 'quotes removed; the plugin is named so no installed font is replaced');
  assert.deepStrictEqual(f.faces.map((x) => [x.format, x.weight, x.style]), [['woff2', '400', 'normal'], ['woff2', '100 900', 'italic']]);
  assert.strictEqual(r.plugin.warnings.length, 2);
  assert.match(r.plugin.warnings.join(' '), /MonoFixture\.ttf skipped: only WOFF and WOFF2/);
  assert.match(r.plugin.warnings.join(' '), /Fake\.woff skipped: its first bytes are not WOFF/);
  assert.ok(!fs.existsSync(path.join(r.plugin.dir, 'fonts', 'MonoFixture.ttf')));
  const ap = orca.appearance();
  assert.ok(ap.fonts.some((x) => x.family === f.family && x.original === 'Mono Fixture'));
  assert.match(ap.css, /@font-face \{ font-family: "Mono Fixture \(acme\.mono-font\)"; src: url\(data:font\/woff2;base64,[A-Za-z0-9+/=]+\) format\("woff2"\); font-weight: 400; font-style: normal; font-display: swap; \}/);
});

test('MCP servers are listed through repo-packs, off until enabled; commands are listed as not supported', () => {
  const mcpFile = path.join(home, 'mcp.json');
  const r = orca.installFromDir(path.join(FIX, 'mcp-tools'), { publisher: 'acme', source: 'fixture' });
  assert.ok(r.ok, r.error);
  assert.deepStrictEqual(r.plugin.mcp, ['docs', 'local-fs'], 'bad names and plain-http URLs are dropped');
  assert.strictEqual(r.plugin.pack, 'orca-acme-mcp-tools');
  assert.deepStrictEqual(r.plugin.unsupported.map((u) => u.kind), ['commands']);
  const man = pl.repoPackManifest(r.plugin.pack);
  assert.strictEqual(man.manifestKind, 'orca-plugin');
  assert.deepStrictEqual(man.mcp.available, {
    docs: { type: 'http', url: 'https://mcp.example.com/mcp' },
    'local-fs': { command: 'npx', args: ['-y', '@example/mcp-fs'], env: { FS_ROOT: '/tmp' } },
  });
  assert.deepStrictEqual(man.counts, { skills: 0, agents: 0, commands: 0, mcp: 2, rules: 0, hooks: 0 });
  assert.ok(!fs.existsSync(mcpFile) || !JSON.stringify(JSON.parse(fs.readFileSync(mcpFile, 'utf8'))).includes('orca-acme'), 'nothing enabled yet');
  assert.ok(pl.setRepoPackOptional(r.plugin.pack, { mcp: 'docs', enabled: true }).ok);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(mcpFile, 'utf8')).mcpServers['orca-acme-mcp-tools-docs'], { type: 'http', url: 'https://mcp.example.com/mcp' });
  const listed = orca.list().find((x) => x.key === 'acme.mcp-tools');
  assert.deepStrictEqual(listed.mcp.map((s) => [s.name, s.enabled]), [['docs', true], ['local-fs', false]]);
  assert.ok(orca.remove('acme.mcp-tools').ok);
  assert.strictEqual(JSON.parse(fs.readFileSync(mcpFile, 'utf8')).mcpServers['orca-acme-mcp-tools-docs'], undefined, 'removing the plugin removes its MCP entry');
  assert.strictEqual(pl.repoPackManifest('orca-acme-mcp-tools'), null);
});

test('code plugins are never installed; partial plugins install their data parts only; unusable data fails cleanly', () => {
  const code = orca.installFromDir(path.join(FIX, 'panel-worker'), { publisher: 'acme' });
  assert.strictEqual(code.ok, false);
  assert.match(code.error, /not supported yet/);
  assert.ok(!fs.existsSync(path.join(orca.root(), 'acme.panel-worker')), 'nothing copied');

  const mixed = orca.installFromDir(path.join(FIX, 'mixed-ui'), { publisher: 'acme' });
  assert.ok(mixed.ok, mixed.error);
  assert.strictEqual(mixed.plugin.looks[0].only, 'dark');
  assert.strictEqual(mixed.plugin.looks[0].id, 'orca-acme-mixed-ui-ink');
  assert.deepStrictEqual(mixed.plugin.unsupported.map((u) => u.kind), ['panels']);
  assert.ok(!fs.existsSync(path.join(mixed.plugin.dir, 'panel')), 'the panel page is not copied');

  const bad = orca.installFromDir(path.join(FIX, 'bad-theme'), { publisher: 'acme' });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /below 4\.5:1/);
  assert.match(bad.error, /missing or outside the plugin/);
  assert.ok(!fs.existsSync(path.join(orca.root(), 'acme.bad-theme')));
  assert.strictEqual(orca.isInstalled('acme.bad-theme'), false);

  const nolic = orca.installFromDir(path.join(FIX, 'no-license'), { publisher: 'acme' });
  assert.strictEqual(nolic.ok, false);
  assert.match(nolic.error, /No licence/);
});

test('remove deletes the copy, the IDE extension and the look', () => {
  const p = orca.list().find((x) => x.key === 'acme.dusk-theme');
  assert.ok(p);
  assert.ok(orca.remove('acme.dusk-theme').ok);
  assert.ok(!fs.existsSync(p.dir));
  assert.ok(!ide.load().themes.some((t) => t.label === 'Dusk (Orca)'));
  assert.ok(!orca.appearance().looks.some((l) => l.id === 'orca-acme-dusk-theme'));
  assert.strictEqual(orca.remove('acme.dusk-theme').ok, false);
});

// ── catalogs and repositories (local git repositories stand in for GitHub) ──
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } }).toString().trim();
const repo = (dir) => { git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', 'one'); return { url: `file://${dir}`, sha: git(dir, 'rev-parse', 'HEAD') }; };
const copy = (name, to) => fs.cpSync(path.join(FIX, name), to, { recursive: true });

test('an Orca catalog is a marketplace: browse with support info, install from it, refuse code plugins', async () => {
  const m = require('../electron/plugin-marketplaces');
  const ext = path.join(base, 'ext-terminal'); copy('solar-terminal', ext);
  const extRepo = repo(ext);
  const cat = path.join(base, 'catalog');
  copy('gleamish', path.join(cat, 'plugins', 'gleamish'));
  copy('panel-worker', path.join(cat, 'plugins', 'panel-worker'));
  const catUrl = `file://${cat}`;
  fs.writeFileSync(path.join(cat, 'orca-catalog.json'), JSON.stringify({
    catalogVersion: 2, name: 'Fixture Catalog', owner: 'fixture', plugins: [
      { id: 'fixture.gleamish', source: { kind: 'git', url: catUrl, ref: 'main', path: 'plugins/gleamish' }, description: 'A syntax', categories: ['languages'],
        releases: [{ version: '1.0.0', commit: '0'.repeat(40), contentHash: 'x', execution: 'data', minimumOrca: '1.4.245', name: 'Gleamish', license: 'MIT AND Apache-2.0', contributes: [{ kind: 'syntaxes', name: 'Gleamish' }, { kind: 'iconThemes', name: 'Tiny Icons' }] }] },
      { id: 'fixture.panel-worker', source: { kind: 'git', url: catUrl, ref: 'main', path: 'plugins/panel-worker' }, categories: ['panels'],
        releases: [{ version: '1.0.0', commit: '0'.repeat(40), contentHash: 'x', execution: 'trusted-worker', minimumOrca: '1.4.245', name: 'Panel Worker', license: 'MIT', contributes: [{ kind: 'panels', name: 'Dashboard' }, { kind: 'commands', name: 'Refresh' }] }] },
      { id: 'fixture.solar-terminal', source: { kind: 'git', url: extRepo.url, ref: 'main' }, categories: ['terminal-themes'],
        releases: [{ version: '1.0.0', commit: extRepo.sha, contentHash: 'x', execution: 'data', minimumOrca: '1.4.245', name: 'Solar Terminal', types: ['terminal-theme'] }] },
      { id: 'fixture.pinned-gone', source: { kind: 'git', url: extRepo.url, ref: 'main' },
        releases: [{ version: '1.0.0', commit: 'f'.repeat(40), contentHash: 'x', execution: 'data', minimumOrca: '1.4.245', name: 'Pinned' }] },
      { id: 'broken-entry' },
    ],
  }));
  repo(cat);

  const added = await m.addMarketplace(catUrl);
  assert.ok(added.ok, added.error);
  assert.strictEqual(added.marketplace.format, 'orca');
  assert.strictEqual(added.marketplace.count, 4, 'an entry Akron cannot read is skipped');
  const list = m.marketplacePlugins(added.marketplace.id);
  assert.strictEqual(list.format, 'orca');
  const by = Object.fromEntries(list.plugins.map((p) => [p.name, p]));
  assert.strictEqual(by['fixture.gleamish'].title, 'Gleamish');
  assert.strictEqual(by['fixture.gleamish'].kind, 'orca');
  assert.strictEqual(by['fixture.gleamish'].installable, true);
  assert.deepStrictEqual(by['fixture.gleamish'].supported.map((s) => s.kind), ['syntaxes', 'iconThemes']);
  assert.strictEqual(by['fixture.panel-worker'].installable, false);
  assert.match(by['fixture.panel-worker'].refusal, /trusted-worker/);
  assert.deepStrictEqual(by['fixture.solar-terminal'].supported.map((s) => s.kind), ['terminalThemes'], 'types stand in when contributes is absent');
  assert.ok(list.categories.includes('languages'));

  const refused = await m.installFromMarketplace(added.marketplace.id, 'fixture.panel-worker');
  assert.strictEqual(refused.ok, false);
  assert.match(refused.error, /Not supported yet/);
  const g = await m.installFromMarketplace(added.marketplace.id, 'fixture.gleamish');
  assert.ok(g.ok, g.error);
  assert.strictEqual(g.key, 'fixture.gleamish');
  assert.strictEqual(g.plugin.catalog, added.marketplace.id);
  assert.strictEqual(m.marketplacePlugins(added.marketplace.id).plugins.find((p) => p.name === 'fixture.gleamish').installed, true);
  const t = await m.installFromMarketplace(added.marketplace.id, 'fixture.solar-terminal');
  assert.ok(t.ok, t.error);
  const pinned = await m.installFromMarketplace(added.marketplace.id, 'fixture.pinned-gone');
  assert.strictEqual(pinned.ok, false);
  assert.match(pinned.error, /pins commit ffffffffffff/);
  assert.deepStrictEqual(fs.readdirSync(path.join(process.env.AUTOBOT_GIT_PLUGINS_DIR, '.orca-tmp')), [], 'temporary clones are removed');
});

test('install straight from a repository; a catalog repository is pointed to the marketplaces', async () => {
  const one = path.join(base, 'one-plugin'); copy('official-theme', one);
  const r1 = repo(one);
  const r = await orca.installFromRepo(r1.url);
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.plugin.publisher, 'local', 'a non-GitHub source installs as local');
  assert.strictEqual(r.plugin.key, 'local.night-sky');
  assert.strictEqual(r.plugin.looks[0].only, 'dark');
  const sub = await orca.installFromRepo(`file://${path.join(base, 'catalog')}`, { subdir: 'plugins/gleamish' });
  assert.ok(sub.ok, sub.error);
  assert.strictEqual(sub.plugin.key, 'local.gleamish');
  const cat = await orca.installFromRepo(`file://${path.join(base, 'catalog')}`);
  assert.strictEqual(cat.ok, false);
  assert.match(cat.error, /is an Orca catalog/);
  assert.strictEqual((await orca.installFromRepo(`file://${path.join(base, 'catalog')}`, { subdir: '../x' })).ok, false);
  assert.strictEqual((await orca.installFromRepo('not a repo')).ok, false);
});

test('renderer: plugin looks join the picker; a one-mode look switches the mode; terminal palettes by id', async () => {
  const fr = await import(path.join(__dirname, '..', 'src', 'components', 'firstrun', 'firstRun.js'));
  const looks = fr.registerPluginLooks([
    { id: 'orca-acme-dusk-theme', label: 'Dusk', accent: '#ff7ad9', lightAccent: '#8a3ffc', dark: ['#1b1430', '#221a3a', '#e8e0ff'], light: ['#fbf7ff', '#f0eaf8', '#2a2140'] },
    { id: 'orca-acme-day', label: 'Day', only: 'light', accent: '#2255aa', dark: ['#fff', '#eee', '#111'], light: ['#fff', '#eee', '#111'] },
    { id: 'graphite', label: 'not a plugin id', dark: [], light: [] },
    { id: 'orca-bad"]{}', label: 'x', dark: [], light: [] },
  ]);
  assert.deepStrictEqual(looks.map((l) => l.id), ['orca-acme-dusk-theme', 'orca-acme-day']);
  assert.strictEqual(fr.allLooks().length, fr.LOOKS.length + 2);
  assert.deepStrictEqual(fr.LOOK_ACCENTS['orca-acme-dusk-theme'], { dark: '#ff7ad9', light: '#8a3ffc' });
  const s = fr.lookSettings('orca-acme-dusk-theme');
  assert.strictEqual(s.look, 'orca-acme-dusk-theme');
  assert.strictEqual(s.accentColor, '#ff7ad9');
  assert.strictEqual(s.surfaceFinish, 'clean');
  assert.strictEqual(s.theme, undefined);
  assert.strictEqual(fr.lookSettings('orca-acme-day').theme, 'light');
  assert.strictEqual(fr.lookSettings('nord').theme, undefined, 'Akron looks keep the mode');
  fr.registerPluginLooks([]);
  assert.strictEqual(fr.LOOK_ACCENTS['orca-acme-dusk-theme'], undefined);
  assert.strictEqual(fr.lookSettings('orca-acme-dusk-theme').look, 'akron', 'a removed plugin look falls back');

  const op = await import(path.join(__dirname, '..', 'src', 'orcaPlugins.js'));
  const themes = [{ id: 'orca-a-x', colors: { background: '#002b36', foreground: '#839496' } }];
  assert.deepStrictEqual(op.terminalPalette(themes, 'orca-a-x'), { background: '#002b36', foreground: '#839496' });
  assert.strictEqual(op.terminalPalette(themes, ''), null);
  assert.strictEqual(op.terminalPalette(themes, 'gone'), null);
});

test('wiring: IPC, preload, settings, terminal, look picker and Customizations', () => {
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  for (const ch of ['orca:list', 'orca:installRepo', 'orca:remove', 'orca:appearance']) assert.ok(ipc.includes(`'${ch}'`), ch);
  const pre = read('electron', 'preload.js');
  for (const fn of ['orcaPlugins', 'orcaInstallRepo', 'orcaRemove', 'orcaAppearance']) assert.match(pre, new RegExp(`${fn}: `), fn);
  assert.match(read('src', 'orcaPlugins.js'), /if \(typeof window !== 'undefined' && window\.autobot && window\.autobot\.orcaAppearance\) loadOrcaAppearance\(\);/);
  assert.match(read('src', 'App.jsx'), /import\('\.\/orcaPlugins\.js'\)\.then\(\(m\) => m\.setTerminalThemeId\(settings\.terminalTheme \|\| ''\)\)/);
  const term = read('src', 'ide', 'TerminalPanel.jsx');
  assert.match(term, /const palette = useTerminalPalette\(\);/);
  assert.match(term, /term\.options\.theme = palette \|\| \(isLight/);
  assert.match(read('src', 'utils', 'settingsPersistence.js'), /'terminalTheme',/);
  const card = read('src', 'components', 'firstrun', 'FirstRunSettings.jsx');
  // Item 65 moved the look tiles into the shared picker (first run and Settings).
  assert.match(read('src', 'components', 'firstrun', 'LookPicker.jsx'), /\{allLooks\(\)\.map\(\(l\) => \{/);
  assert.match(card, /export function PluginAppearanceCard/);
  assert.match(read('src', 'components', 'settings', 'SettingsModalBody.jsx'), /<PluginAppearanceCard settings=\{settings\} setSettings=\{setSettings\} \/>/);
  assert.match(read('src', 'components', 'customizations', 'CustomizationsHub.jsx'), /<OrcaPlugins query=\{qLower\}/);
  const mk = read('src', 'components', 'customizations', 'ClaudeMarketplaces.jsx');
  assert.match(mk, /p\.format === 'orca' \? await api\.orcaRemove\(p\.id\) : await api\.uninstallGitPlugin\(p\.id\)/);
  assert.match(mk, /'Not supported yet'/);
  assert.match(read('electron', 'plugin-marketplaces.js'), /spec: 'stablyai\/orca-plugins'/);
});
