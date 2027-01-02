'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 53: Akron Tiny (router sync order, the 400-turn tail, local-model chats stay local) and the
// media studio (library previews, per-provider verdicts, SVG rendering, the download guard, the
// artifact edit store, file locks). Every path is under a fresh temp AUTOBOT_HOME (nothing here ever
// deletes outside it) and every server is a stand-in on 127.0.0.1.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFile } = require('node:child_process');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt53-tiny-media-'));
process.env.AUTOBOT_HOME = HOME;
process.env.AKRON_TINY_DATA = 'on';
process.env.AKRON_MEDIA_QUOTA_FILE = path.join(HOME, 'media-quota.json');
const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const ds = require('../electron/tiny-dataset');
const router = require('../electron/tiny-router');
const share = require('../electron/tiny-share');
const mv = require('../electron/media-verify');
const mg = require('../electron/media-gen');
const store = require('../electron/artifactstore');
const mq = require('../electron/model-quality');

const under = (p) => path.resolve(String(p)).startsWith(HOME + path.sep);
assert.ok(under(ds.dir()), 'the dataset lives in the test home only: ' + ds.dir());
assert.ok(under(mg.resolveLibraryDir()), 'the media library lives in the test home only');
function clearDataset() { assert.ok(under(ds.dir())); ds.clear(); }
const CACHE_DIR = path.join(HOME, 'media-cache');
fs.mkdirSync(CACHE_DIR, { recursive: true });

// ---------------------------------------------------------------- 1 router sync
test('1 router sync: an older or empty server router never replaces the one on this computer', async () => {
  router._resetServerRouter();
  const mem = require('../electron/tiny-memory');
  const model = router.train(mem.seedCases().map((c) => ({ text: c.text, plan: c.plan })), { epochs: 3 });
  const newer = router.serialize(model, { version: '20261210T120000Z-300', trainedAt: '2026-12-10T12:00:00Z' });
  const older = router.serialize(model, { version: '20261209T050000Z-202', trainedAt: '2026-12-09T05:00:00Z' });
  let r = await router.syncFromServer({ call: async () => newer });
  assert.equal(r.updated, true);
  r = await router.syncFromServer({ call: async () => older });
  assert.equal(r.updated, false);
  assert.match(r.reason, /older/);
  assert.equal(router.serverRouter().version, '20261210T120000Z-300');
  const routerFile = path.join(HOME, 'akron-tiny', 'router.json');
  assert.equal(JSON.parse(fs.readFileSync(routerFile, 'utf8')).version, '20261210T120000Z-300', 'the file was not overwritten');
  // a router trained on nothing is refused
  const empty = { ...newer, version: 'v-empty', trainedAt: '2026-12-11T00:00:00Z', examples: 0 };
  r = await router.syncFromServer({ call: async () => empty });
  assert.deepEqual([r.ok, r.error], [false, 'empty router']);
  assert.equal(router.serverRouter().version, '20261210T120000Z-300');
  // an empty router already on disk is ignored: the model trained here answers
  fs.writeFileSync(routerFile, JSON.stringify(empty));
  router._resetServerRouter();
  assert.equal(router.serverRouter(), null);
  const m = await router.ready();
  assert.ok(m && !m.server && m.examples > 0, 'the local seed model');
  assert.ok(router.predictNow('fix the failing test in src/app.js'), 'a guess, not null');
  // ordering: by trainedAt first, else by version (numeric-aware)
  assert.equal(router.isNewerRouter({ trainedAt: '2026-12-10T00:00:00Z', version: 'a' }, { trainedAt: '2026-12-09T00:00:00Z', version: 'b' }), true);
  assert.equal(router.isNewerRouter({ trainedAt: '2026-12-09T00:00:00Z' }, { trainedAt: '2026-12-10T00:00:00Z' }), false);
  assert.equal(router.isNewerRouter({ version: 'v-test-2' }, { version: 'v-test-10' }), false);
  assert.equal(router.isNewerRouter({ version: 'v-test-10' }, { version: 'v-test-2' }), true);
  assert.ok(under(routerFile)); fs.rmSync(routerFile, { force: true });
  router._resetServerRouter();
});

// ---------------------------------------------------------------- 2 the 400-turn tail
test('2 the router\'s 400-turn tail reads only the newest sample files', async (t) => {
  clearDataset();
  for (let m = 0; m < 10; m++) {
    for (let i = 0; i < 100; i++) {
      assert.ok(ds.add({ kind: 'turn', prompt: `task ${m}-${i}`, labels: { needs_tools: true, toolCalls: 2, tools: ['Read'] }, outcome: { ok: true } }, { now: Date.UTC(2026, m, 2, 10, 0, i) }));
    }
  }
  assert.equal(fs.readdirSync(ds.dir()).filter((f) => /^samples-/.test(f)).length, 10, 'ten month files');
  const real = fs.readFileSync;
  let sampleReads = 0;
  t.mock.method(fs, 'readFileSync', (...a) => { if (/samples-\d{4}-\d{2}\.jsonl$/.test(String(a[0]))) sampleReads += 1; return real.apply(fs, a); });
  const tail = ds.readAll({ limit: 400, filter: (s) => s.kind === 'turn' && s.outcome && s.outcome.ok });
  assert.equal(tail.length, 400);
  assert.equal(tail[0].prompt, 'task 6-0', 'oldest of the tail first');
  assert.equal(tail[399].prompt, 'task 9-99');
  assert.equal(sampleReads, 4, 'the four newest files were read, not all ten');
  sampleReads = 0;
  assert.equal(ds.readAll().length, 1000, 'without a limit everything is still read, in order');
  assert.equal(sampleReads, 10);
  fs.readFileSync.mock.restore();
  // the router asks for exactly that tail
  const spy = t.mock.method(ds, 'readAll');
  router._resetServerRouter();
  await router.ready();
  assert.ok(spy.mock.callCount() >= 1, 'retrained on the new data');
  const args = spy.mock.calls[spy.mock.calls.length - 1].arguments[0];
  assert.equal(args.limit, 400);
  assert.equal(typeof args.filter, 'function');
  assert.equal(args.filter({ kind: 'turn', prompt: 'x', outcome: { ok: true } }), true);
  assert.equal(args.filter({ kind: 'turn', prompt: 'x', outcome: { ok: true, stopped: true } }), false);
  assert.equal(args.filter({ kind: 'recap' }), false);
});

// ---------------------------------------------------------------- 3 local chats stay local
test('3 a chat on a local model is never recorded, imported or shared', async (t) => {
  clearDataset();
  const local = { baseURL: 'http://127.0.0.1:11434/v1', model: 'llama3.1' };
  const cloud = { baseURL: 'https://api.cloud.example/v1', model: 'gpt-x', apiKey: 'k' };
  // the recorder marks a local turn, and the uploader never sends it
  const rec = ds.turnRecorder({ messages: [{ role: 'user', content: 'write a haiku about my secret project' }], words: 'write a haiku about my secret project', local: true });
  rec.see({ type: 'done', usage: {} });
  const rec2 = ds.turnRecorder({ messages: [{ role: 'user', content: 'refactor the parser' }], words: 'refactor the parser' });
  rec2.see({ type: 'done', usage: {} });
  const all = ds.readAll();
  assert.equal(all.length, 2);
  assert.equal(all[0].local, true);
  assert.equal(all[1].local, undefined);
  share.setSharing(true);
  assert.equal(share.status().pending, 1, 'the local sample is not pending');
  const sent = [];
  const r = await share.uploadNow({ call: async (m, p, body) => { sent.push(...body.samples); return { accepted: body.samples.length, stored: 1 }; }, signedIn: () => true });
  assert.equal(r.sent, 1);
  assert.deepEqual(sent.map((s) => s.prompt), ['refactor the parser']);
  assert.equal(share.status().pending, 0, 'the cursor moved past the local sample too');
  share.setSharing(false);
  assert.equal(share.isLocalSample({ local: true }), true);
  // importHistory skips a chat whose provider (or whose reply's provider) is local
  const conv = (id, provider) => ({ id, provider, messages: [{ role: 'user', content: 'add a dark mode toggle ' + id }, { role: 'assistant', content: 'done', model: provider.model, tools: [] }] });
  const imp = ds.importHistory([
    conv('c-local', local),
    conv('c-cloud', cloud),
    { id: 'c-msg', provider: cloud, messages: [{ role: 'user', content: 'hello local reply' }, { role: 'assistant', content: 'hi', provider: { providerId: 'ollama' } }] },
  ]);
  assert.equal(imp.added, 1);
  assert.equal(imp.skipped, 2);
  assert.ok(ds.readAll().every((s) => !/c-local|hello local reply/.test(s.prompt || '')));
  assert.ok(ds.readAll().some((s) => /c-cloud/.test(s.prompt || '')));
  // the window's recap or queued message from a local chat is refused
  const recap = { kind: 'recap', recent: 'USER: x\nASSISTANT: y', summary: 'did y', prompts: ['one', 'two', 'three'] };
  assert.deepEqual(ds.sampleFromWindow(recap, new Map(), { provider: local }), { ok: false, local: true });
  assert.equal(ds.sampleFromWindow(recap, new Map(), { provider: cloud }).ok, true);
  assert.equal(ds.sampleFromWindow({ ...recap, provider: local }, new Map()).ok, false, 'the payload may name the provider');
  assert.equal(ds.isLocalChat(local), true);
  assert.equal(ds.isLocalChat(cloud), false);
  // runAgent: the recording wrapper steps aside for a local provider before any recorder exists
  const llm = require('../electron/llm');
  const loop = require('../electron/agent-loop');
  t.mock.method(loop, 'runAgentInner', async () => [{ role: 'assistant', content: 'ok' }]);
  const recSpy = t.mock.method(ds, 'turnRecorder');
  await llm.runAgent({ tinyRecord: 'chat', provider: local, messages: [{ role: 'user', content: 'hello from a local chat' }], emit: () => {} });
  assert.equal(recSpy.mock.callCount(), 0, 'no recorder for a local chat');
  await llm.runAgent({ tinyRecord: 'chat', provider: cloud, messages: [{ role: 'user', content: 'hello from a cloud chat' }], emit: () => {} });
  assert.equal(recSpy.mock.callCount(), 1, 'a cloud chat is recorded as before');
  assert.match(read('electron', 'llm.js'), /if \(tinyData\.isLocalChat\(opts\.provider\)\) return runAgentInner\(opts\);/);
});

// ---------------------------------------------------------------- 4 library previews
test('4 library previews are small thumbnails, cached on disk, never the whole image', () => {
  const lib = mg.resolveLibraryDir();
  const small = path.join(CACHE_DIR, 'small.png'); fs.writeFileSync(small, Buffer.alloc(10 * 1024, 1));
  const big = path.join(CACHE_DIR, 'big.png'); fs.writeFileSync(big, Buffer.alloc(3 * 1024 * 1024, 2));
  const bigSvg = path.join(CACHE_DIR, 'big.svg'); fs.writeFileSync(bigSvg, '<svg xmlns="http://www.w3.org/2000/svg">' + '<rect/>'.repeat(20000) + '</svg>');
  fs.writeFileSync(path.join(lib, 'index.json'), JSON.stringify([
    { id: 's', kind: 'image', path: '/akron-nowhere/small.png', cachePath: small },
    { id: 'b', kind: 'image', path: '/akron-nowhere/big.png', cachePath: big },
    { id: 'v', kind: 'image', path: '/akron-nowhere/big.svg', cachePath: bigSvg },
  ]));
  // without nativeImage (no Electron here): only a file already under the cap is inlined
  mg._setNativeImage(null);
  let out = mg.listMediaLibrary({ limit: 10 });
  const byId = Object.fromEntries(out.map((x) => [x.id, x]));
  assert.match(byId.s.previewDataUrl, /^data:image\/png;base64,/);
  assert.equal(byId.b.previewDataUrl, '', 'a 3 MB image is not inlined');
  assert.equal(byId.v.previewDataUrl, '', 'a large SVG is not inlined');
  assert.ok(byId.b.fileUrl.startsWith('file://'), 'the renderer loads the full image from its file URL');
  const total = out.reduce((n, x) => n + x.previewDataUrl.length, 0);
  assert.ok(total < 20 * 1024, 'no multi-megabyte payload: ' + total);
  // with nativeImage: a 256 px thumbnail still over 64 KB is shrunk until it fits, then cached on disk
  let made = 0; let sizes = [];
  const fakeImg = (w, h) => ({
    isEmpty: () => false,
    getSize: () => ({ width: w, height: h }),
    resize: ({ width, height }) => { sizes.push(width); return fakeImg(width, height); },
    toPNG: () => Buffer.alloc(Math.max(w, h) >= 256 ? 100 * 1024 : 20 * 1024, 7),
  });
  mg._setNativeImage({ createFromPath: () => { made += 1; return fakeImg(2048, 1024); } });
  out = mg.listMediaLibrary({ limit: 10 });
  const b = out.find((x) => x.id === 'b');
  assert.match(b.previewDataUrl, /^data:image\/png;base64,/);
  assert.ok(b.previewDataUrl.length <= Math.ceil(mg.THUMB_MAX_BYTES * 4 / 3) + 40, 'under the 64 KB cap');
  assert.deepEqual(sizes, [256, 128], 'tried 256 px, then 128 px');
  assert.equal(made, 1);
  assert.equal(fs.readdirSync(path.join(lib, 'thumbs')).length, 1);
  mg.listMediaLibrary({ limit: 10 });
  assert.equal(made, 1, 'the cached thumbnail is reused, the image is not decoded again');
  // nothing fits: remembered (a 0-byte marker), nothing inlined, decoded once
  made = 0;
  const bigger = path.join(CACHE_DIR, 'bigger.png'); fs.writeFileSync(bigger, Buffer.alloc(2 * 1024 * 1024, 3));
  fs.writeFileSync(path.join(lib, 'index.json'), JSON.stringify([{ id: 'x', kind: 'image', path: '/akron-nowhere/bigger.png', cachePath: bigger }]));
  mg._setNativeImage({ createFromPath: () => { made += 1; const img = fakeImg(4000, 4000); img.resize = ({ width, height }) => ({ ...fakeImg(width, height), toPNG: () => Buffer.alloc(90 * 1024) }); return img; } });
  assert.equal(mg.listMediaLibrary({ limit: 10 })[0].previewDataUrl, '');
  assert.equal(mg.listMediaLibrary({ limit: 10 })[0].previewDataUrl, '');
  assert.equal(made, 1);
  mg._setNativeImage(null);
  assert.equal(mg.libraryPreview(path.join(CACHE_DIR, 'missing.png')), '');
  assert.match(read('electron', 'media-gen.js'), /pathToFileURL\(resolvedFile\)\.href/);
});

// ---------------------------------------------------------------- 5 verdicts per provider + key
test('5 media verdicts belong to one provider + key + model; a model picked by name is always tried', () => {
  mv._verdicts.clear();
  mv._resetQuota();
  const a = { backend: 'openai-compat', baseURL: 'https://a.example/v1', apiKey: 'key-a', model: 'flux-1' };
  const b = { backend: 'together-images', baseURL: 'https://b.example/v1', apiKey: 'key-b', model: 'flux-1' };
  const a2 = { ...a, apiKey: 'key-a-rotated' };
  mv.noteVerdict(a.model, { status: 'rejected', detail: 'HTTP 401', scope: a });
  assert.equal(mv.knownBad(a.model, a.apiKey, a).status, 'rejected');
  assert.equal(mv.knownBad(b.model, b.apiKey, b), null, 'the same model on another provider is not blocked');
  assert.equal(mv.knownBad(a2.model, a2.apiKey, a2), null, 'the same provider with a new key is not blocked');
  assert.notEqual(mv.verdictKey('flux-1', a), mv.verdictKey('flux-1', b));
  // "Check all models": one verdict per candidate, none overwrites another
  mv.noteVerdict(b.model, { status: 'ok', scope: b });
  assert.equal(mv.knownBad(a.model, a.apiKey, a).status, 'rejected');
  assert.equal(mv.knownBad(b.model, b.apiKey, b), null);
  // a verdict noted without a scope (older callers) still applies everywhere
  mv.noteVerdict('veo-3', { status: 'unavailable', detail: 'x' });
  assert.ok(mv.knownBad('veo-3', 'k', { backend: 'google-veo', apiKey: 'k' }));
  assert.ok(mv.knownBad('veo-3', 'k'));
  // clearQuota clears this scope's quota verdict
  mv.noteVerdict('q', { status: 'noquota', scope: a });
  mv.clearQuota('q', a);
  assert.equal(mv._verdicts.has(mv.verdictKey('q', a)), false);
  // generation: Auto honours a verdict, a model picked by name never skips (image and video)
  const src = read('electron', 'media-gen.js');
  assert.equal((src.match(/mv\.knownBad\(cand\.model, cand\.apiKey, cand\)/g) || []).length, 2);
  assert.equal((src.match(/if \(bad && !explicitCloud\)/g) || []).length, 2);
  assert.doesNotMatch(src, /explicitCloud && bad\.status === 'noquota'/);
  assert.equal((src.match(/noteVerdict\((?:cand|candidate)\.model, \{[^}]*scope: (?:cand|candidate) \}/g) || []).length, 4, 'every verdict a generation notes carries its candidate');
  assert.match(src, /mv\.clearQuota\(cand\.model, cand\)/);
  mv._verdicts.clear();
});

// ---------------------------------------------------------------- 6 SVG is drawn, never run
test('6 SVG rendering: sanitizer, CSP page and a locked-down hidden window', () => {
  const dirty = '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">'
    + '<script>fetch("http://evil.example")</script><defs><linearGradient id="g"/></defs><rect fill="url(#g)" width="1"/>'
    + '<rect style="fill:url(http://evil.example/x)"/><image href="http://evil.example/a.png"/><image xlink:href="data:image/png;base64,AAAA"/>'
    + '<use href="#g"/><a href="javascript:alert(1)"><text>Hi</text></a><foreignObject><body>x</body></foreignObject>'
    + '<style>@import url(http://evil.example/c.css); .a{fill:red}</style><set attributeName="x" onbegin="alert(2)"/></svg>';
  const clean = mg.sanitizeSvgForRender(dirty);
  assert.doesNotMatch(clean, /<script|onload|onbegin|javascript:|evil\.example|<foreignObject|@import|<!DOCTYPE|<!ENTITY|<body/i);
  assert.match(clean, /fill="url\(#g\)"/, 'local references stay');
  assert.match(clean, /xlink:href="data:image\/png;base64,AAAA"/, 'inline raster data stays');
  assert.match(clean, /<use href="#g"\/>/);
  assert.match(clean, /<text>Hi<\/text>/);
  assert.match(clean, /\.a\{fill:red\}/);
  assert.doesNotMatch(mg.sanitizeSvgForRender('<svg><image href="data:image/svg+xml;base64,PHN2Zz4="/></svg>'), /href=/, 'a nested SVG data URL is out too');
  assert.doesNotMatch(mg.sanitizeSvgForRender('<svg><a href="java\tscript:alert(1)">x</a><image href = \'//evil.example/x.png\'/></svg>'), /href/);
  const html = mg.wrapRenderHtml(clean);
  assert.match(html, /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'/);
  assert.ok(html.endsWith('</body></html>'));
  const opts = mg.renderWindowOptions(640, 480);
  assert.deepEqual([opts.width, opts.height, opts.show], [640, 480, false]);
  const wp = opts.webPreferences;
  assert.equal(wp.sandbox, true);
  assert.equal(wp.contextIsolation, true);
  assert.equal(wp.nodeIntegration, false);
  assert.equal(wp.javascript, false);
  assert.equal(wp.webSecurity, true);
  assert.equal(wp.webviewTag, false);
  assert.equal(wp.offscreen, true);
  const src = read('electron', 'media-gen.js');
  const fn = src.slice(src.indexOf('async function renderHtmlWithElectron'), src.indexOf('function encodeLosslessWebpVP8L'));
  assert.match(fn, /new electron\.BrowserWindow\(renderWindowOptions\(width, height\)\)/);
  assert.match(fn, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
  assert.match(fn, /wc\.on\('will-navigate', \(e\) => e\.preventDefault\(\)\)/);
  assert.match(fn, /wc\.on\('will-redirect', \(e\) => e\.preventDefault\(\)\)/);
  assert.match(src, /renderHtmlWithElectron\(wrapRenderHtml\(sanitizeSvgForRender\(svgText\), 'margin:0'\), 1024, 1024\)/, 'an input SVG is sanitized');
  assert.match(src, /renderHtmlWithElectron\(wrapRenderHtml\(svg, 'margin:0;overflow:hidden'\), dims\.width, dims\.height\)/);
  assert.doesNotMatch(src, /renderHtmlWithElectron\(`<!doctype/, 'no raw page without the CSP');
});

// ---------------------------------------------------------------- 7 artifact edit store
test('7 artifact edits: a 1 MB slot cap, the store never passes 4 MB, atomic writes, one parse until the file changes', (t) => {
  store.setDataDir(path.join(HOME, 'artifacts'));
  store.reset();
  const dir = path.dirname(store.file());
  const key = store.keyFor('design', 'content');
  assert.deepEqual(store.patch(key, { title: 'A' }), { title: 'A' });
  assert.equal(store.patch(key, { blob: 'x'.repeat(store.MAX_ENTRY_BYTES + 10) }), null, 'over 1 MB: refused');
  assert.deepEqual(store.get(key), { title: 'A' }, 'nothing changed');
  assert.deepEqual(JSON.parse(fs.readFileSync(store.file(), 'utf8')).entries[key].edits, { title: 'A' }, 'nothing changed on disk');
  // many near-cap slots: the file never passes MAX_BYTES, the newest slot always survives
  for (let i = 0; i < 8; i++) {
    const k = store.keyFor('slides', 'deck' + i);
    assert.ok(store.patch(k, { body: 'y'.repeat(900 * 1024) }), 'patch ' + i);
    assert.ok(fs.statSync(store.file()).size <= store.MAX_BYTES, 'under the cap after patch ' + i);
    assert.ok(store.get(k), 'the slot just written is there');
  }
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('artifact-edits')), ['artifact-edits.json'], 'no temp files left behind');
  // the parsed store is cached: repeated reads do not re-parse the file
  const real = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, 'readFileSync', (...a) => { if (String(a[0]) === store.file()) reads += 1; return real.apply(fs, a); });
  for (let i = 0; i < 5; i++) store.get(key);
  assert.equal(reads, 0, 'served from the cache');
  // another process changed the file: it is read again
  const other = { version: 1, entries: { [key]: { at: 1, edits: { title: 'from another window' } } } };
  fs.writeFileSync(store.file(), JSON.stringify(other));
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(store.file(), future, future);
  assert.deepEqual(store.get(key), { title: 'from another window' });
  assert.equal(reads, 1);
  store.get(key);
  assert.equal(reads, 1);
  fs.readFileSync.mock.restore();
  // remove and patch see the new content and keep the file valid JSON
  assert.equal(store.remove(key), true);
  assert.equal(store.get(key), null);
  assert.deepEqual(store.patch(key, { a: 1 }), { a: 1 });
  assert.equal(store.size(), Object.keys(JSON.parse(fs.readFileSync(store.file(), 'utf8')).entries).length);
  store.reset();
  store.setDataDir(null);
});

// ---------------------------------------------------------------- 8 download guard
function startServer() {
  const srv = http.createServer((req, res) => {
    res.on('error', () => {});
    const port = srv.address().port;
    if (req.url === '/img') { res.writeHead(200, { 'content-type': 'image/png', 'content-length': '5' }); res.end('12345'); return; }
    if (req.url === '/big-declared') { res.writeHead(200, { 'content-length': String(10 * 1024 * 1024) }); res.write(Buffer.alloc(10)); return; }
    if (req.url === '/big-stream') {
      res.writeHead(200, { 'transfer-encoding': 'chunked' });
      let n = 0;
      const iv = setInterval(() => { try { res.write(Buffer.alloc(64 * 1024)); } catch (_) {} if (++n >= 48) { clearInterval(iv); res.end(); } }, 1);
      res.on('close', () => clearInterval(iv));
      return;
    }
    if (req.url === '/redir-same') { res.writeHead(302, { location: '/img' }); res.end(); return; }
    if (req.url === '/redir-localhost') { res.writeHead(302, { location: `http://localhost:${port}/img` }); res.end(); return; }
    if (req.url === '/redir-none') { res.writeHead(302, {}); res.end(); return; }
    if (req.url === '/loop') { res.writeHead(302, { location: '/loop' }); res.end(); return; }
    res.writeHead(404); res.end('no');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, base: `http://127.0.0.1:${srv.address().port}` })));
}

test('8 provider URLs go through one guard: http(s) only, no private hosts unless the provider\'s own, 3 redirects, a byte cap', async () => {
  const { srv, base } = await startServer();
  let hits = 0;
  srv.on('request', () => { hits += 1; });
  try {
    // loopback is refused unless the provider's configured endpoint is that host (a ComfyUI or proxy on this computer)
    await assert.rejects(mg.fetchMediaUrl(`${base}/img`), /local or private address/);
    assert.equal(hits, 0, 'refused before any request');
    const buf = await mg.fetchMediaUrl(`${base}/img`, { baseURL: `${base}/v1` });
    assert.equal(buf.toString(), '12345');
    await assert.rejects(mg.fetchMediaUrl(`http://localhost:${srv.address().port}/img`, { baseURL: `${base}/v1` }), /local or private/, 'localhost is not 127.0.0.1');
    // byte caps: declared and streamed
    await assert.rejects(mg.fetchMediaUrl(`${base}/big-declared`, { baseURL: base, maxBytes: 1024 * 1024 }), /over the 1 MB limit/);
    await assert.rejects(mg.fetchMediaUrl(`${base}/big-stream`, { baseURL: base, maxBytes: 1024 * 1024 }), /over the 1 MB limit/);
    // redirects: followed on the same host, re-checked on another, capped at 3
    assert.equal((await mg.fetchMediaUrl(`${base}/redir-same`, { baseURL: base })).toString(), '12345');
    await assert.rejects(mg.fetchMediaUrl(`${base}/redir-localhost`, { baseURL: base }), /local or private/);
    await assert.rejects(mg.fetchMediaUrl(`${base}/redir-none`, { baseURL: base }), /redirect without a location/);
    await assert.rejects(mg.fetchMediaUrl(`${base}/loop`, { baseURL: base }), /too many redirects/);
    await assert.rejects(mg.fetchMediaUrl(`${base}/missing`, { baseURL: base }), /404|no/);
    // schemes and names
    await assert.rejects(mg.fetchMediaUrl('ftp://cdn.example/a.png'), /only http\(s\)/);
    await assert.rejects(mg.fetchMediaUrl('file:///etc/hosts'), /only http\(s\)/);
    await assert.rejects(mg.fetchMediaUrl('not a url'), /not a valid URL/);
    await assert.rejects(mg.fetchMediaUrl('http://metadata.google.internal/computeMetadata/v1/'), /local or private/);
    await assert.rejects(mg.fetchMediaUrl('http://[::1]:8080/x'), /local or private/);
    await assert.rejects(mg.fetchMediaUrl('http://10.0.0.5/x'), /local or private/);
    await assert.rejects(mg.fetchMediaUrl('http://169.254.169.254/latest/meta-data/'), /local or private/);
    // a public name that resolves to a private address is refused; a public one is fetched
    let fetched = 0;
    const fakeFetch = async () => { fetched += 1; return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }; };
    await assert.rejects(mg.fetchMediaUrl('https://cdn.example/a.png', { fetchImpl: fakeFetch, lookup: async () => [{ address: '127.0.0.1', family: 4 }] }), /resolves to a local or private address/);
    assert.equal(fetched, 0);
    const ok = await mg.fetchMediaUrl('https://cdn.example/a.png', { fetchImpl: fakeFetch, lookup: async () => [{ address: '203.0.113.9', family: 4 }] });
    assert.deepEqual([...ok], [1, 2, 3]);
    assert.equal(fetched, 1);
    // readBodyCapped on a plain arrayBuffer response
    await assert.rejects(mg.readBodyCapped({ arrayBuffer: async () => new ArrayBuffer(2048) }, 1024, 'x'), /over the 0 MB limit/);
  } finally {
    srv.closeAllConnections();
    await new Promise((r) => srv.close(r));
  }
  for (const [ip, want] of [['127.0.0.1', true], ['10.1.2.3', true], ['172.16.0.1', true], ['172.32.0.1', false], ['192.168.1.1', true], ['169.254.1.1', true], ['100.64.0.1', true], ['0.0.0.0', true], ['224.0.0.1', true], ['203.0.113.9', false], ['198.51.100.7', false], ['::1', true], ['::ffff:127.0.0.1', true], ['fd00::1', true], ['fe80::1', true], ['2001:db8::1', false]]) {
    assert.equal(mg.isPrivateAddress(ip), want, ip);
  }
  assert.equal(mg.isBlockedMediaHost('a.localhost'), true);
  assert.equal(mg.isBlockedMediaHost('printer.local'), true);
  assert.equal(mg.isBlockedMediaHost('cdn.example'), false);
  // every provider download in media-gen goes through the guard
  const src = read('electron', 'media-gen.js');
  assert.equal((src.match(/const dl = await fetch\(/g) || []).length, 0, 'no bare download fetch left');
  assert.equal((src.match(/fetchMediaUrl\(/g) || []).length >= 8, true);
  assert.match(src, /readBodyCapped\(vidRes, MEDIA_DOWNLOAD_MAX_BYTES/, 'the Veo download is capped too');
  assert.equal(mg.MEDIA_DOWNLOAD_MAX_BYTES, 200 * 1024 * 1024);
});

// ---------------------------------------------------------------- 9 locks and leaked copies
test('9 model-quality: concurrent writers from several processes lose nothing', async () => {
  const file = path.join(HOME, 'quality', 'model-quality.json');
  const child = `const mq = require(${JSON.stringify(path.join(ROOT, 'electron', 'model-quality.js'))}); for (let i = 0; i < 40; i++) if (!mq.record('m-lock', 'coder', 'verifyPass', 1, { file: process.argv[1] })) process.exit(3);`;
  const run = () => new Promise((resolve, reject) => execFile(process.execPath, ['-e', child, file], { env: process.env }, (e, so, se) => (e ? reject(new Error(se || e.message)) : resolve())));
  await Promise.all([run(), run(), run()]);
  assert.equal(Math.round(mq.stats('m-lock', 'coder', { file }).verifyPass), 120, 'all 120 events counted');
  assert.equal(fs.existsSync(file + '.lock'), false, 'the lock is released');
  assert.ok(mq.noteTurn('c1', 't1', 'm-lock', 'coder', { file }));
  assert.equal(mq.recordRewind('c1', 'cp1', [{ id: 'cp1', turn: 't1', files: ['a.js'] }], { file }), 1);
  // a stale lock (its owner is gone) is taken over, not waited on for ever
  fs.writeFileSync(file + '.lock', '999999');
  const t0 = Date.now();
  assert.ok(mq.record('m-lock', 'coder', 'verifyFail', 1, { file }));
  assert.ok(Date.now() - t0 < 2500, 'took over the dead lock quickly');
  assert.equal(fs.existsSync(file + '.lock'), false);
  // the helper is shared and generic
  assert.equal(mq.withFileLock(path.join(HOME, 'quality', 'other.json'), () => 42), 42);
});

test('9 media library: a replaced row\'s stored copy is removed; the index is written under a lock, atomically', () => {
  const lib = mg.resolveLibraryDir();
  const c1 = path.join(CACHE_DIR, 'v1.png'); fs.writeFileSync(c1, 'a');
  const c2 = path.join(CACHE_DIR, 'v2.png'); fs.writeFileSync(c2, 'b');
  fs.writeFileSync(path.join(lib, 'index.json'), '[]');
  assert.ok(mg.recordMediaLibraryItem({ id: 'r1', path: '/akron-nowhere/same.png', cachePath: c1 }));
  assert.ok(mg.recordMediaLibraryItem({ id: 'r2', path: '/akron-nowhere/same.png', cachePath: c2 }));
  const idx = JSON.parse(fs.readFileSync(path.join(lib, 'index.json'), 'utf8'));
  assert.deepEqual(idx.map((x) => x.id), ['r2']);
  assert.equal(fs.existsSync(c1), false, 'the replaced row\'s copy is gone');
  assert.equal(fs.existsSync(c2), true);
  assert.ok(mg.recordMediaLibraryItem({ id: 'r3', path: '/akron-nowhere/same.png', cachePath: c2 }));
  assert.equal(fs.existsSync(c2), true, 'the same copy, re-recorded, stays');
  assert.deepEqual(fs.readdirSync(lib).filter((f) => f.startsWith('index.json')), ['index.json'], 'no lock or temp file left behind');
  const src = read('electron', 'media-gen.js');
  assert.match(src, /function withLibraryLock\(fn\)/);
  assert.match(src, /require\('\.\/model-quality'\)\.withFileLock\(indexPath, fn\)/);
  assert.match(src, /fs\.renameSync\(tmp, indexPath\)/, 'atomic index write');
});
