'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// app.asar had 200 MB: every build of docx, sql.js, pdf-lib and pdf.js though one of each is loaded, the window's
// libraries beside the bundle that already holds them, and the skills and the browser extension twice. What the main
// process can load by name must stay in the package, and the rest must not come back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.join(__dirname, '..');
const NM = fs.realpathSync(path.join(ROOT, 'node_modules')) + path.sep;
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')).packages;

/** Every file under node_modules the main process reaches through literal require() and import, from electron/ and swoopdive/. */
function reached() {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (/^(node_modules|test|native)$/.test(e.name) ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
  const queue = [...walk(path.join(ROOT, 'electron')), ...walk(path.join(ROOT, 'swoopdive'))].filter((f) => /\.[cm]?js$/.test(f));
  const seen = new Set();
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    if (!/\.[cm]?js$/.test(f)) continue;
    const text = fs.readFileSync(f, 'utf8');
    const req = Module.createRequire(f);
    for (const m of text.matchAll(/(?:\brequire(?:\.resolve)?|\bimport)\s*\(\s*(['"`])([^'"`$]+)\1/g)) {
      if (Module.isBuiltin(m[2])) continue;
      try { queue.push(fs.realpathSync(req.resolve(m[2]))); } catch (_) {}
    }
  }
  return [...seen].filter((f) => f.startsWith(NM)).map((f) => f.slice(NM.length).split(path.sep).join('/'));
}

const files = reached();
files.push('pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js', 'pdf-parse/lib/pdf.js/v1.10.100/build/pdf.worker.js'); // loaded by a name put together at run time
const owner = (f) => (/^(?:.*\/node_modules\/)?(@[^/]+\/[^/]+|[^/]+)/.exec(f) || [])[1];

test('what the main process loads is in the package', () => {
  assert.ok(files.length > 400 && files.includes('docx/dist/index.cjs') && files.includes('sql.js/dist/sql-wasm.js') && files.includes('xlsx/dist/cpexcel.js'), `${files.length} files found`);
  const { Minimatch } = require('minimatch');
  const out = pkg.build.files.filter((p) => typeof p === 'string' && p.startsWith('!')).map((p) => new Minimatch(p.slice(1), { dot: true }));
  const left = new Set(['undici', 'electron']); // undici 6 only fits Node 22 (the server in Docker): electron/providertransport.js does without it here
  const missing = files.filter((f) => !left.has(owner(f)) && out.some((m) => m.match(`node_modules/${f}`)));
  assert.deepEqual(missing, []);
});

test('what the main process loads is a dependency of the app, not only of its build', () => {
  const dev = files.filter((f) => owner(f) !== 'electron').map((f) => { const parts = `node_modules/${f}`.split('/node_modules/'); const last = owner(parts.pop()); return [...parts, last].join('/node_modules/').replace(/^(?!node_modules)/, 'node_modules/'); }).filter((k) => lock[k] && lock[k].dev);
  assert.deepEqual([...new Set(dev)], []);
  assert.ok(pkg.dependencies.undici, 'the server in Docker (Node 22) uses it');
});

test('the window\'s libraries come with its bundle and not a second time', () => {
  for (const n of ['@xterm/xterm', '@fontsource/jetbrains-mono', 'markmap-lib', 'markmap-view', 'vscode-textmate', 'highlight.js']) {
    assert.ok(!pkg.dependencies[n] && pkg.devDependencies[n], n);
    assert.equal(lock[`node_modules/${n}`].dev, true, n);
  }
  assert.ok(!Object.keys(lock).some((k) => /\/(cheerio|prismjs|d3)$/.test(k) && !lock[k].dev));
});

test('skills, extension and IDE looks are in the package once, and are found there', () => {
  assert.ok(!pkg.build.files.some((p) => typeof p === 'string' && /^resources\//.test(p)));
  for (const d of ['akron-browser-bot', 'ide-extensions', 'skills']) assert.ok(pkg.build.extraResources.some((r) => r.from === `resources/${d}` && r.to === d), d);
  const { verifyBrandIntegrity } = require('../electron/brand-guard');
  const app = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'akron-pack-'));
  try {
    for (const d of ['build', 'electron']) fs.mkdirSync(path.join(app, d));
    for (const f of ['package.json', 'LICENSE.md', 'TRADEMARKS.md', 'build/icon.svg', 'build/logo-mark.svg', 'build/icon.png', 'electron/brand-seal.json', 'electron/trayTemplate.png', 'electron/trayTemplate@2x.png']) fs.copyFileSync(path.join(ROOT, f), path.join(app, f));
    const whole = verifyBrandIntegrity({ appRoot: app, resourcesPath: path.join(ROOT, 'resources') });
    assert.deepEqual([whole.ok, whole.problems], [true, []]);
    assert.ok(whole.checkedFiles >= 10);
    const none = verifyBrandIntegrity({ appRoot: app, resourcesPath: path.join(app, 'none') });
    assert.ok(!none.ok && none.problems.some((p) => /icon16\.png/.test(p)), 'an extension without its icons is still noticed');
  } finally { fs.rmSync(app, { recursive: true, force: true }); }
  const light = require('../build/light/electron-builder.light.cjs');
  assert.ok(light.files.includes('resources/{skills,ide-extensions}/**/*'), 'the light build has no folder of them outside');
});

test('the speech engine is packed once, where the window looks for it', async () => {
  const beforePack = require('../scripts/parts/before-pack');
  const { FILES } = require('../scripts/sync-ext-wasm');
  const packed = async (placed) => {
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'akron-speech-'));
    if (placed) for (const [, to] of FILES) { const f = path.join(root, 'resources/akron-browser-bot/offscreen', to); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); }
    const config = { files: [{ filter: ['dist/**/*', 'electron/**/*'] }] };
    await beforePack({ electronPlatformName: 'linux', arch: 1, packager: { config } }, { list: { parts: {} }, root, env: {} });
    fs.rmSync(root, { recursive: true, force: true });
    return config.files[0].filter.includes('!dist/whisper/**');
  };
  assert.equal(await packed(true), true);
  assert.equal(await packed(false), false, 'without the extension\'s copy the window keeps its own');
  const { whisperWorkerUrl } = await import('../src/voice.js');
  const inside = 'file:///Applications/Akron%20Code.app/Contents/Resources/app.asar/dist/index.html';
  const at = new URL(whisperWorkerUrl(`${inside}#/chat`), inside).pathname;
  assert.equal(at, '/Applications/Akron%20Code.app/Contents/Resources/akron-browser-bot/offscreen/whisper-worker.js');
  assert.deepEqual(pkg.build.extraResources.filter((r) => r.from === 'resources/akron-browser-bot').map((r) => r.to), ['akron-browser-bot']);
  assert.ok(fs.existsSync(path.join(ROOT, 'resources/akron-browser-bot/offscreen/whisper-worker.js')));
  assert.equal(whisperWorkerUrl('file:///C:/Users/bob/AppData/Local/Programs/Akron%20Code/resources/app.asar/dist/index.html'), '../../akron-browser-bot/offscreen/whisper-worker.js');
  for (const other of ['http://localhost:5173/', 'tauri://localhost/index.html', 'file:///Users/alice/akron-code/dist/index.html', '']) assert.equal(whisperWorkerUrl(other), './whisper/whisper-worker.js', other);
});

test('the Browser Bot is packed without what only its makers need, and the copy beside the app is the same set', () => {
  const { folder } = require('../scripts/tauri/stage');
  const entry = pkg.build.extraResources.find((r) => r.from === 'resources/akron-browser-bot');
  const packed = folder(ROOT, entry).map((x) => x.to.replace(/^akron-browser-bot\//, '')).sort();
  assert.ok(!packed.some((f) => /^(docs|tests|screenshots|\.github)\//.test(f) || /PARITY|REVERSE_ENGINEERING/.test(f)), 'no papers, tests or pictures');
  assert.deepEqual(packed.filter((f) => f.startsWith('tools/')), ['tools/update.mjs'], 'native/host.mjs loads tools/update.mjs');
  for (const f of ['manifest.json', 'background/service-worker.js', 'sidepanel/sidepanel.html', 'native/host.mjs', 'offscreen/whisper-worker.js', '_locales/en/messages.json', 'LICENSE']) assert.ok(packed.includes(f), f);
  const { collectExtensionFiles } = require('../electron/browser-ext-installer');
  assert.deepEqual(collectExtensionFiles(path.join(ROOT, entry.from)).map((x) => x.rel).sort(), packed);
});

test('both speech workers do the same work: the window can use either', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/^\s*\/\/.*$/gm, '').replace(/^import .*$/gm, '').replace(/const NON_SPEECH_NOTE[^]*?\n}\n/, '').replace(/new URL\("[^"]*", self/, 'new URL("", self').replace(/\n\s*\n+/g, '\n').trim();
  assert.equal(read('public/whisper/whisper-worker.js'), read('resources/akron-browser-bot/offscreen/whisper-worker.js'));
});
