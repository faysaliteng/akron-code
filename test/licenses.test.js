'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Every package of the app holds a folder "licenses" with the licence of each open-source part (scripts/licenses.js). These
// tests make the folder for this computer and read it again: each crate and each npm package has an entry and a text, each
// fixed text belongs to something that is packed, and what has no licence stops the build.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const licenses = require('../scripts/licenses');

const ROOT = path.join(__dirname, '..');
const read = (...f) => fs.readFileSync(path.join(ROOT, ...f), 'utf8');
const temp = (t) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-licenses-'))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const put = (root, files) => { for (const [f, text] of Object.entries(files)) { const at = path.join(root, f); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); } };
const json = (f) => JSON.parse(read(f));
const quiet = () => {};

/** The crates of both lock files, read here on our own. */
const LOCKED = [...new Set(['src-tauri/Cargo.lock', 'src-tauri/native/Cargo.lock'].flatMap((f) => [...read(f).matchAll(/name = "([^"]+)"\r?\nversion = "([^"]+)"\r?\nsource = /g)].map((m) => `${m[1]} ${m[2]}`)))].sort();

/** The folder of cargo on this computer when it has the source of every crate; else a made-up one, so that the rest can be tested. */
function cargoHome(t) {
  const real = process.env.CARGO_HOME || path.join(process.env.AKRON_REAL_HOME || os.homedir(), '.cargo');
  const src = path.join(real, 'registry', 'src'); const there = new Set(fs.existsSync(src) ? fs.readdirSync(src).flatMap((d) => fs.readdirSync(path.join(src, d))) : []);
  if (LOCKED.every((c) => there.has(c.replace(' ', '-')))) return real;
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-crates-'))); process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true })); // every test below uses it
  t.diagnostic('cargo has not all sources here: made-up crates');
  put(dir, Object.fromEntries(LOCKED.flatMap((c) => { const [name, version] = c.split(' '); const at = `registry/src/index/${name}-${version}`; return [[`${at}/Cargo.toml`, `[package]\nname = "${name}"\nversion = "${version}"\nlicense = "MIT"\n`], [`${at}/LICENSE`, `Copyright (c) the makers of ${name}\n\nPermission is hereby granted, free of charge.`]]; })));
  return dir;
}

/** One page with entries: Map "name version" -> the files and texts that its "Text:" line names. */
function entries(text) {
  const head = text.split(/^={100}$/m)[0]; const out = new Map();
  for (const m of head.matchAll(/^(\S.* \S+)\n {2}Licence: (.*)\n(?: {2,}\S.*\n)*? {2}Text: {4}(.*(?:\n {11}.*)*)/gm)) out.set(m[1], { licence: m[2], texts: m[3].split(/,\s*/) });
  return out;
}

process.setMaxListeners(30);
let made; // the folder for this computer, made once
function folder(t) {
  if (made) return made;
  const to = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-licenses-')));
  process.on('exit', () => fs.rmSync(to, { recursive: true, force: true }));
  const home = cargoHome(t); const began = Date.now();
  made = { to, home, ...licenses.write({ to, cargoHome: home, list: path.join(to, 'none.json'), log: quiet }), ms: Date.now() - began };
  made.text = (f) => fs.readFileSync(path.join(to, f), 'utf8');
  return made;
}

test('every crate of both lock files has an entry and a text', (t) => {
  const { text } = folder(t); const got = entries(text('rust.txt'));
  assert.ok(LOCKED.length > 400, String(LOCKED.length));
  assert.deepEqual(LOCKED.filter((c) => !got.has(c)), []);
  // The MPL wants to be told where the source is.
  for (const [name, e] of got) if (e.licence === 'MPL-2.0') assert.match(text('rust.txt'), new RegExp(`^${name.replace(/[.*+?^$()|[\]\\]/g, '\\$&')}\\n(?: .*\\n)*? {2}Source: {2}https://static\\.crates\\.io/`, 'm'), name);
});

test('every packed npm package has an entry and a text, and so has what Vite can compile into the window', (t) => {
  const { text } = folder(t); const got = entries(text('javascript.txt'));
  const packed = require('../scripts/tauri/stage').prodModules(ROOT).map((d) => JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8'))).filter((p) => p.version);
  assert.ok(packed.length > 80, String(packed.length));
  const other = (name) => /^(?:nan|undici)$/.test(name); // package.json leaves these two out of the package
  assert.deepEqual(packed.filter((p) => !other(p.name) && !got.has(`${p.name} ${p.version}`)).map((p) => p.name), []);
  const of = (name) => [...got.keys()].filter((k) => k.slice(0, k.lastIndexOf(' ')) === name);
  for (const name of ['react', 'react-dom', 'monaco-editor', 'mermaid', 'elkjs', '@xterm/xterm', 'highlight.js', 'dompurify', 'katex', 'd3', 'lodash-es', 'vite', 'markmap-common']) assert.equal(of(name).length > 0, true, name);
  for (const d of fs.readdirSync(path.join(ROOT, 'resources/ide-extensions'))) { const f = path.join(ROOT, 'resources/ide-extensions', d, 'package.json'); if (fs.existsSync(f)) assert.ok(of(JSON.parse(fs.readFileSync(f, 'utf8')).name).length, d); }
  // Their texts stand only in their READMEs, and the README is not packed.
  for (const name of ['isarray', 'pg-types', 'pgpass']) {
    const n = got.get(of(name)[0]).texts.find((x) => x.startsWith('text ')); assert.ok(n, name);
    const at = text('javascript.txt').indexOf(`\nT${n.slice(1)}, of\n`); assert.match(text('javascript.txt').slice(at, at + 2500), /Permission is hereby granted/, name);
  }
  assert.ok(got.get(of('elkjs')[0]).texts.length); assert.match(text('javascript.txt'), /^elkjs [^]*?Source: {2}https:\/\/github\.com\/kieler\/elkjs/m);
  assert.match(text('javascript.txt'), /THIRD-PARTY SOFTWARE NOTICES AND INFORMATION/i, "Monaco's ThirdPartyNotices.txt");
});

test('each entry names texts that are there', (t) => {
  const { text, files } = folder(t);
  for (const f of ['rust.txt', 'javascript.txt', 'language-servers.txt', 'python-packages.txt'].filter((x) => files.includes(x))) {
    const all = text(f); const list = entries(all); const count = (all.split(/^={100}$/m)[0].match(/^ {2}Licence: /gm) || []).length;
    assert.equal(list.size, count, `${f}: every entry could be read`);
    for (const [name, { texts }] of list) {
      assert.ok(texts.length, name);
      for (const x of texts) assert.ok(/^text \d+$/.test(x) ? all.includes(`\nT${x.slice(1)}, of\n`) : files.includes(x), `${f}: ${name} points at ${x}`);
    }
  }
});

test('the folder is small, quick to make, without a path of this computer, and the same the second time', (t) => {
  const first = folder(t); const to = path.join(temp(t), 'again');
  const second = licenses.write({ to, cargoHome: first.home, list: path.join(to, 'none.json'), log: quiet });
  assert.deepEqual(second.files, first.files);
  for (const f of first.files) assert.ok(fs.readFileSync(path.join(to, f)).equals(fs.readFileSync(path.join(first.to, f))), f);
  assert.ok(first.bytes < 3.2e6, `${first.bytes} bytes`);
  assert.ok(first.ms < 20000 * Math.max(1, Number(process.env.AKRON_SLOW) || 1), `${first.ms} ms`);
  const home = process.env.AKRON_REAL_HOME || os.homedir();
  for (const f of first.files) for (const own of [ROOT, home, first.home]) assert.ok(!first.text(f).includes(own), `${f} names a folder of this computer`);
  assert.throws(() => { put(to, { 'strange.txt': 'x' }); licenses.write({ to, cargoHome: first.home, log: quiet }); }, /already holds something else: strange\.txt/);
});

test('the index names every file of each system', (t) => {
  const { home } = folder(t); const dir = temp(t);
  for (const platform of ['darwin', 'linux', 'win32']) {
    const to = path.join(dir, platform); const r = licenses.write({ to, platform, cargoHome: home, list: path.join(to, 'none.json'), log: quiet });
    const index = fs.readFileSync(path.join(to, 'README.txt'), 'utf8');
    for (const f of r.files.filter((x) => x !== 'README.txt')) assert.match(index, new RegExp(`^ {2}${f.replace(/\./g, '\\.')} +\\S`, 'm'), `${platform}: ${f}`);
    assert.deepEqual(fs.readdirSync(to).sort(), [...r.files].sort());
    assert.equal(r.files.includes('linux.txt'), platform === 'linux'); assert.equal(r.files.includes('windows.txt'), platform === 'win32');
    assert.deepEqual(licenses.faults(to, platform).sort(), [...r.missing].sort());
    assert.ok(r.missing.every((f) => /^(?:python-packages|language-servers)\.txt$/.test(f)), String(r.missing)); // only what is read from vendor/
  }
});

test('each fixed text says where it is from, and is used', () => {
  const origins = [...read('licenses/ORIGINS.txt').matchAll(/^((?:full|short|texts)\/\S+) +(\S.*)$/gm)];
  const there = ['full', 'short', 'texts'].flatMap((d) => fs.readdirSync(path.join(ROOT, 'licenses', d)).filter((f) => !f.startsWith('.')).map((f) => `${d}/${f}`)).sort();
  assert.deepEqual(origins.map((m) => m[1]).sort(), there);
  for (const [, file, from] of origins) { assert.match(from, /https:\/\/|npm package/, file); assert.ok(read('licenses', file).trim().length > 200 || /short|palette|go|sqlite/.test(file), file); }
  const script = read('scripts/licenses.js'); const pages = fs.readdirSync(path.join(ROOT, 'licenses/pages')).map((f) => read('licenses/pages', f)).join('\n');
  const asked = new Set([...pages.matchAll(/^@@ (?!file:|folder:)(\S+)/gm)].map((m) => m[1]).filter((n) => !['node', 'ffmpeg-sources'].includes(n)));
  const names = there.filter((f) => f.startsWith('texts/')).map((f) => f.slice(6, -4));
  assert.deepEqual([...asked].filter((n) => !names.includes(n)), [], 'a page asks for a text that is not there');
  assert.deepEqual(names.filter((n) => !asked.has(n) && !script.includes(`'${n}'`) && !script.includes(`lib.texts.${n}`)), [], 'a text that nothing uses');
});

test('the pages are about what is packed', (t) => {
  const { text } = folder(t); const lock = json('package-lock.json').packages;
  assert.deepEqual(Object.keys(lock).filter((k) => /@ff(?:mpeg|probe)-installer/.test(k)), [], 'ffmpeg.txt speaks of our own builds only');
  for (const l of read('scripts/ffmpeg/sources.txt').split('\n').filter((x) => x && !x.startsWith('#'))) { const [name, version] = l.split('|').map((x) => x.trim()); assert.match(text('ffmpeg.txt'), new RegExp(`^ {2}${name.replace(/[.*+?^$()|[\]\\]/g, '\\$&')} +${version.replace(/[.*+?^$()|[\]\\]/g, '\\$&')} `, 'm'), name); }
  for (const [file, words] of Object.entries({ 'git.txt': [/GPL-2\.0/, /Git LFS/, /Git Credential Manager/, /sources-1/], 'python.txt': [/OpenSSL/, /Tcl/, /bzip2/, /zlib/, /SQLite/i, /libffi/, /xz/i, /ncurses/, /mpdecimal/], 'speech.txt': [/sherpa-onnx/, /ONNX Runtime/, /Transformers\.js/], 'design.txt': [/Lucide/, /Cole Bemis/, /LobeHub/, /Codicons/, /Inter/, /JetBrains Mono/, /KaTeX/, /Nord/, /Catppuccin/, /Solarized/, /Gruvbox/i, /Dracula/, /Tokyo Night/], 'prompts.txt': [/Copyright \(c\) 2026 morluto/, /Copyright \(c\) 2026 DietrichGebert/, /Cloudflare, Inc\./], 'ffmpeg.txt': [/only starts them/, /sources-1/, /gpl-3\.0\.txt/, /lgpl-2\.1\.txt/] })) for (const w of words) assert.match(text(file), w, file);
  // What lies beside the app part, and which page speaks of it. Something new there needs a page of its own, or a word here.
  const PAGE = {
    'lsp-servers': 'language-servers.txt', 'lsp-servers/node_modules': 'language-servers.txt', 'akron-browser-bot': 'speech.txt', 'ide-extensions': 'javascript.txt', skills: 'prompts.txt', runtimes: 'node.txt, git.txt, python.txt, python-packages.txt, ffmpeg.txt',
    'computer-helper-linux': 'linux.txt', 'icon.png': 'our own', 'icon.ico': 'our own', 'runtimes/ON_DEMAND.json': 'our own', 'computer-helper': 'our own', 'native/computer-helper-win': 'our own', 'native/computer-helper-linux': 'our own',
  };
  const b = json('package.json').build; const beside = [b, b.mac, b.win, b.linux].flatMap((x) => [].concat((x && x.extraResources) || []).map((r) => (typeof r === 'string' ? r : r.to)));
  assert.deepEqual([...new Set(beside)].filter((to) => !PAGE[to]), [], 'who made this, and which page of licenses/ says so?');
  const pages = fs.readdirSync(path.join(ROOT, 'licenses/pages'));
  assert.deepEqual(pages.filter((f) => !licenses.PAGES.some(([n]) => n === f)), [], 'a page that goes into no package');
  for (const p of Object.values(PAGE)) for (const f of p === 'our own' ? [] : p.split(', ')) assert.ok(licenses.PAGES.some(([n]) => n === f), f);
});

test('a page written for another version stops the build', (t) => {
  const root = temp(t); put(root, { 'package-lock.json': JSON.stringify({ packages: { 'node_modules/node-pty': { version: '9.9.9' } } }) });
  assert.throws(() => licenses.page('windows', { root, texts: {}, long: [] }), /licenses\/pages\/windows\.txt was written for npm node-pty [\d.]+, and 9\.9\.9 goes into the package\. Read whether its licence/);
});

test('FFmpeg: the page lists what is in our builds, with the licences beside the programs', (t) => {
  const root = temp(t); const long = licenses.longOnes(licenses.own('full'));
  assert.throws(() => licenses.page('ffmpeg', { root, texts: {}, long }), /ffmpeg\.txt asks for ffmpeg-sources, and it is not there/);
  put(root, { 'scripts/ffmpeg/sources.txt': '# name | version | file | address | SHA-256 | licence\nx264|r1|x264.tar.bz2|https://example.org/x264.tar.bz2|00ff|GPL-2.0-or-later\n' });
  const words = licenses.page('ffmpeg', { root, texts: {}, long });
  assert.match(words, /^ {2}x264 +r1 +GPL-2\.0-or-later +https:\/\/example\.org\/x264\.tar\.bz2$/m); assert.match(words, /They lie beside the two programs/); assert.doesNotMatch(words, /00ff/);
  put(root, { 'vendor/runtimes/ffmpeg/licenses/opus.txt': 'Copyright Xiph.Org\nRedistribution and use', 'vendor/runtimes/ffmpeg/licenses/x264.txt': `x264 r1\n\n${licenses.own('full')['gpl-2.0']}` });
  const all = licenses.page('ffmpeg', { root, texts: {}, long });
  assert.match(all, /Copyright Xiph\.Org/); assert.match(all, /x264 r1[^]*Text: gpl-2\.0\.txt/); assert.doesNotMatch(all, /They lie beside|TERMS AND CONDITIONS FOR COPYING/);
});

test("Python's own licence is the one that is packed", (t) => {
  const packed = ['lib/python3.12/LICENSE.txt', 'LICENSE.txt'].map((f) => path.join(ROOT, 'vendor/runtimes/python', f)).find((f) => fs.existsSync(f));
  if (!packed) return t.skip('no Python in vendor/ here');
  const plain = (s) => s.replace(/\r\n/g, '\n').trim();
  return assert.equal(plain(read('licenses/texts/python.txt')), plain(fs.readFileSync(packed, 'utf8')));
});

test('a package without a licence stops the build; one that names its licence gets the standard text', (t) => {
  const { home } = folder(t); const dir = temp(t); let n = 0;
  const run = (p, files = {}) => { const stage = path.join(dir, `s${++n}`); const at = 'app/node_modules/made-up-package'; put(stage, { [`${at}/package.json`]: JSON.stringify({ name: 'made-up-package', version: '1.2.3', ...p }), ...Object.fromEntries(Object.entries(files).map(([f, x]) => [`${at}/${f}`, x])) }); const to = path.join(dir, `o${n}`); licenses.write({ stage, to, cargoHome: home, list: path.join(dir, 'none.json'), log: quiet }); return fs.readFileSync(path.join(to, 'javascript.txt'), 'utf8'); };
  assert.throws(() => run({}), /made-up-package 1\.2\.3 brings no licence text/);
  assert.throws(() => run({ license: 'Made-Up-1.0' }), /made-up-package 1\.2\.3 brings no licence text, and "Made-Up-1\.0"/);
  assert.throws(() => run({ license: 'UNLICENSED' }, { LICENSE: 'All rights reserved to the maker of this package, and to nobody else in the world.' }), /nobody may pass it on/);
  assert.throws(() => run({ license: 'SEE LICENSE IN LICENSE.txt' }), /nobody may pass it on/);
  assert.match(run({ license: 'MIT', author: 'Ann Maker <ann@example.com>' }), /Copyright \(c\) Ann Maker\n\nPermission is hereby granted/);
  const own = run({ license: 'MIT' }, { 'LICENSE.md': 'Copyright (c) 2026 Somebody\n\nPermission is hereby granted to everybody.' });
  assert.match(own, /^made-up-package 1\.2\.3\n {2}Licence: MIT\n/m); assert.match(own, /Permission is hereby granted to everybody\./);
});

test('an FFmpeg that is not ours, or that nobody may pass on, stops the build', (t) => {
  const made = (files) => { const root = temp(t); put(root, { 'scripts/ffmpeg/builds.json': '{"version":"9.1"}', 'electron/parts.json': '{"parts":{"ffmpeg":{"darwin-arm64":{"version":"9.1-00ff00ff"}}}}', ...files }); return () => licenses.onlyOurFfmpeg(root, path.join(root, 'stage')); };
  const ours = 'ffmpeg version 9.1 configuration: --enable-gpl --enable-version3';
  assert.doesNotThrow(made({ 'vendor/runtimes/ffmpeg/ffmpeg': ours, 'stage/res/runtimes/ffmpeg/ffprobe.exe': ours }));
  assert.throws(made({ 'electron/parts.json': '{"parts":{"ffmpeg":{"darwin-arm64":{"version":"1.1.0-bfa4cdf0"}}}}' }), /electron\/parts\.json has FFmpeg 1\.1\.0-bfa4cdf0 for darwin-arm64/);
  for (const at of ['vendor/runtimes/ffmpeg/ffmpeg', 'stage/res/runtimes/ffmpeg/ffmpeg.exe', 'stage/app/node_modules/made-up/ffprobe']) {
    const pack = at.includes('node_modules') ? { 'stage/app/node_modules/made-up/package.json': '{"name":"made-up","version":"1.0.0"}' } : {};
    assert.throws(made({ ...pack, [at]: `${ours} --enable-nonfree` }), /was built with --enable-nonfree: nobody may pass it on/, at);
    assert.throws(made({ ...pack, [at]: 'ffmpeg version 4.4 --enable-gpl' }), /is not our FFmpeg 9\.1/, at);
  }
  assert.doesNotThrow(() => licenses.onlyOurFfmpeg(ROOT, ''), 'the one of this project');
});

test('a package under two licences at once has the text of both', () => {
  const lib = { root: ROOT, full: licenses.own('full'), short: licenses.own('short'), texts: licenses.own('texts') };
  const mit = 'MIT License\n\nCopyright (c) 2020 Somebody\n\nPermission is hereby granted, free of charge, to any person';
  const got = (licence, texts) => licenses.entryOf({ name: 'made-up', version: '1.0.0', licence, source: 'x', texts: [...texts] }, lib).texts;
  assert.equal(got('MIT AND Zlib', [mit]).length, 2); assert.match(got('(MIT AND Zlib)', [mit])[1], /provided 'as-is'/);
  assert.equal(got('MIT OR Zlib', [mit]).length, 1); assert.equal(got('MIT AND Zlib', [mit, lib.short.Zlib]).length, 2); assert.equal(got('MIT', [mit]).length, 1);
});

test('an AppImage has the licence of the libraries it took from this computer, or it is not made', (t) => {
  const { libraryLicences } = require('../scripts/tauri/appimage'); const was = console.log; t.after(() => { console.log = was; }); const said = []; console.log = (x) => said.push(x);
  const dir = temp(t); const app = path.join(dir, 'A.AppDir'); const docs = path.join(dir, 'docs'); const owner = (n) => ({ 'libone.so.1': 'one', 'libtwo.so': 'two' })[n] || '';
  put(app, { 'usr/lib/libone.so.1': 'x', 'usr/lib/x86_64-linux-gnu/libtwo.so': 'x', 'usr/lib/libthree.so.3': 'x', 'usr/share/doc/one/copyright': 'one, from linuxdeploy' }); put(docs, { 'one/copyright': 'one', 'two/copyright': 'two' });
  assert.deepEqual(libraryLicences(app, { docs, owner }), { told: 2, added: 1, unknown: ['libthree.so.3'] });
  assert.equal(fs.readFileSync(path.join(app, 'usr/share/doc/one/copyright'), 'utf8'), 'one, from linuxdeploy'); assert.equal(fs.readFileSync(path.join(app, 'usr/share/doc/two/copyright'), 'utf8'), 'two');
  assert.match(said.join('\n'), /::warning::AppImage: no licence found here for libthree\.so\.3/);
  const bare = path.join(dir, 'B.AppDir'); put(bare, { 'usr/lib/libthree.so.3': 'x' }); assert.throws(() => libraryLicences(bare, { docs, owner }), /no licence of any library/);
});

test('a language server whose licence forbids it does not get into a package', (t) => {
  const { home } = folder(t); const dir = temp(t); const [name] = require('../scripts/vendor-lsp').NOT_OURS;
  put(dir, { [`stage/res/lsp-servers/node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0' }) });
  assert.throws(() => licenses.write({ stage: path.join(dir, 'stage'), to: path.join(dir, 'out'), cargoHome: home, list: path.join(dir, 'none.json'), log: quiet }), /must not be packed/);
});

test('crates without a source here are fetched by cargo, and one that stays away stops the build', (t) => {
  const dir = temp(t); const calls = [];
  assert.throws(() => licenses.write({ to: path.join(dir, 'out'), cargoHome: path.join(dir, 'cargo'), log: quiet, run: (cmd, args) => calls.push(args) }), /no source, so no licence text, of these crates: /);
  assert.deepEqual(calls.map((a) => [...a.slice(0, 3), path.relative(ROOT, a[3]).replace(/\\/g, '/')]), [['fetch', '--locked', '--manifest-path', 'src-tauri/Cargo.toml'], ['fetch', '--locked', '--manifest-path', 'src-tauri/native/Cargo.toml']]);
  assert.equal(fs.existsSync(path.join(dir, 'out')), false, 'nothing half done is left');
});

test('the window: the list of the build counts, and it has to fit node_modules', (t) => {
  const dir = temp(t); const version = json('node_modules/react/package.json').version;
  put(dir, { 'good.json': JSON.stringify([{ name: 'react', version }]), 'old.json': JSON.stringify([{ name: 'react', version: '0.0.1' }]) });
  const w = licenses.inWindow(ROOT, path.join(dir, 'good.json')); assert.deepEqual(w.packages.map((p) => p.name), ['react']);
  assert.throws(() => licenses.inWindow(ROOT, path.join(dir, 'old.json')), /react 0\.0\.1 is in dist\/ and not in node_modules/);
  assert.match(read('vite.config.mjs'), /build', 'bundled-packages\.json'/); assert.match(read('.gitignore'), /^build\/bundled-packages\.json$/m);
});

test('licence names and long texts', () => {
  const known = (id) => ['MIT', 'Apache-2.0', 'Zlib', 'LLVM-exception', 'Unicode-3.0'].includes(id);
  assert.deepEqual(licenses.wanted('MIT OR Apache-2.0', known), ['MIT']);
  assert.deepEqual(licenses.wanted('(Strange-1.0 OR Apache-2.0) AND Unicode-3.0', known), ['Apache-2.0', 'Unicode-3.0']);
  assert.deepEqual(licenses.wanted('Apache-2.0 WITH LLVM-exception', known), ['Apache-2.0', 'LLVM-exception']);
  assert.deepEqual(licenses.wanted('Zlib/MIT', known), ['Zlib']);
  const full = licenses.own('full'); const long = licenses.longOnes(full);
  for (const [name, text] of Object.entries(full)) {
    const once = licenses.shorten(text, long); assert.ok(once.pages.includes(`${name}.txt`), name); assert.ok(once.rest.length < 400, `${name}: ${once.rest.length}`);
  }
  assert.deepEqual(licenses.shorten(`Copyright 2026 Somebody\n\n${full['apache-2.0']}`, long), { pages: ['apache-2.0.txt'], rest: 'Copyright 2026 Somebody' });
  const other = full['apache-2.0'].replace('irrevocable', 'revocable'); assert.notEqual(other, full['apache-2.0']);
  assert.deepEqual(licenses.shorten(other, long), { pages: [], rest: other }, 'a changed text stays whole');
});

test('the release is not built, and no package passes, without the folder', (t) => {
  const { home } = folder(t); const dir = temp(t); const to = path.join(dir, 'stage/res/licenses');
  const { licences } = require('../scripts/tauri/release');
  assert.throws(() => licences(path.join(dir, 'stage')), /licence pages are missing in the package: README\.txt/);
  const r = licenses.write({ to, cargoHome: home, list: path.join(dir, 'none.json'), log: quiet });
  for (const f of r.missing) put(to, { [f]: 'x'.repeat(200) }); // what is not in vendor/ on this computer
  licences(path.join(dir, 'stage'));
  fs.writeFileSync(path.join(to, 'git.txt'), ''); assert.throws(() => licences(path.join(dir, 'stage')), /missing in the package: git\.txt\./);
  // self-check.js looks beside the program: here the layout of Windows.
  const beside = require('../scripts/tauri/self-check').licences; put(dir, { 'stage/res/app.seal': 'x' });
  assert.deepEqual(beside(path.join(dir, 'stage/res/akron-code.exe')), ['git.txt']);
  assert.equal(beside(path.join(dir, 'one.AppImage')), null, 'an AppImage holds its files inside');
  const prep = read('scripts/tauri/prep.js'); const at = prep.indexOf("require('../licenses').write(");
  assert.ok(at > prep.indexOf('speech.put(') && at < prep.indexOf("require('./seal').write("), 'prep.js writes it when everything else lies there, before the seal');
});
