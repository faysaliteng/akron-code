'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Re-hunt 41, code index: dense vectors kept when no embedder is named or a probe fails,
// symlinks never indexed, nested .gitignore and .git/info/exclude obeyed, build folder names
// skipped only at the root, a truncated walk deletes nothing, and a search never uses a closed
// database handle.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const idx = require('../electron/ide/codebase-index');
const embedder = require('../electron/ide/embedder');

function project(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h41-')));
  for (const [p, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), body);
  }
  return { root: dir, indexDir: fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h41-idx-'))) };
}
const cleanup = (...dirs) => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } };
const paths = async (root, indexDir) => (await idx.readIndex(root, { indexDir, refresh: false })).files.map((f) => f.path).sort();

function fakeVec(text, dim) {
  const v = new Array(dim).fill(0);
  for (const w of String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
    let h = 0;
    for (let i = 0; i < w.length; i++) h = (h * 31 + w.charCodeAt(i)) >>> 0;
    v[h % dim] += 1;
  }
  v[0] += 0.01;
  return v;
}

async function fakeOllama() {
  const calls = { embed: 0 };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/tags') return res.end(JSON.stringify({ models: [{ name: 'nomic-embed-text:latest' }] }));
      if (req.url === '/api/embed') {
        const j = JSON.parse(body);
        calls.embed += j.input.length;
        return res.end(JSON.stringify({ embeddings: j.input.map((t) => fakeVec(t, 8)) }));
      }
      res.end('{}');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, calls, url: `http://127.0.0.1:${srv.address().port}` };
}

function denseState(dbFile) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const model = (db.prepare("SELECT value FROM meta WHERE key = 'embed_model'").get() || {}).value;
    const withVec = db.prepare("SELECT COUNT(*) AS n FROM chunks WHERE dense_vec_json != ''").get().n;
    const all = db.prepare('SELECT COUNT(*) AS n FROM chunks').get().n;
    return { model, withVec, all };
  } finally { db.close(); }
}

const LEDGER = {
  'ledger.js': 'function reconcileLedger(entries) {\n  return entries.reduce((s, e) => s + e.amount, 0);\n}\nmodule.exports = { reconcileLedger };\n',
  'auth.js': 'function verifySessionToken(token) {\n  return typeof token === "string" && token.length > 10;\n}\nmodule.exports = { verifySessionToken };\n',
};

test('bug 1: a search that names no embedder, or whose auto probe fails, keeps the dense vectors', async () => {
  const fake = await fakeOllama();
  const { root, indexDir } = project(LEDGER);
  try {
    embedder._resetLocalProbe();
    const local = { mode: 'local', ollamaURL: fake.url };
    const st = await idx.indexWorkspace(root, { indexDir, embedConfig: 'auto', embedSettings: local });
    assert.equal(st.embedModel, 'ollama:nomic-embed-text:latest');
    const built = denseState(st.dbFile);
    assert.ok(built.withVec >= 2 && built.withVec === built.all);
    const embedCalls = fake.calls.embed;

    // Turn retrieval: searchCodebase with no embedder at all.
    const plain = await idx.searchCodebase(root, 'reconcile ledger entries', { indexDir });
    assert.equal(plain.ok, true);
    assert.equal(plain.hits[0].file, 'ledger.js');
    assert.deepEqual(denseState(st.dbFile), built, 'vectors and recorded model untouched');
    // An explicit null is the same as naming none.
    await idx.searchCodebase(root, 'verify session token', { indexDir, embedConfig: null });
    assert.deepEqual(denseState(st.dbFile), built);

    // 'auto' while the local embedder is down: the probe fails, nothing is wiped.
    embedder._resetLocalProbe();
    const down = await idx.searchCodebase(root, 'verify session token', { indexDir, embedConfig: 'auto', embedSettings: { mode: 'local', ollamaURL: 'http://127.0.0.1:9' } });
    assert.equal(down.ok, true);
    assert.equal(down.hits[0].file, 'auth.js');
    assert.deepEqual(denseState(st.dbFile), built);

    // Back up: nothing is re-embedded except the query.
    embedder._resetLocalProbe();
    const up = await idx.searchCodebase(root, 'reconcileLedger', { indexDir, embedConfig: 'auto', embedSettings: local });
    assert.equal(up.embedModel, 'ollama:nomic-embed-text:latest');
    assert.equal(fake.calls.embed, embedCalls + 1, 'only the query was embedded');

    // An explicit off still drops them.
    await idx.searchCodebase(root, 'reconcileLedger', { indexDir, embedConfig: 'auto', embedSettings: { mode: 'off' } });
    assert.equal(denseState(st.dbFile).withVec, 0);
  } finally { fake.srv.close(); await idx.closeAll(); cleanup(root, indexDir); }
});

test('bug 3: a symlinked file or folder is never indexed by the live re-index', async () => {
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h41-out-')));
  fs.writeFileSync(path.join(outside, 'creds.js'), 'const OUTSIDE_TOKEN_123 = "aws_secret";\n');
  fs.mkdirSync(path.join(outside, 'dir'));
  fs.writeFileSync(path.join(outside, 'dir', 'inner.js'), 'const OUTSIDE_INNER_456 = 1;\n');
  const { root, indexDir } = project({ 'src/app.js': 'function app() { return 1; }\n' });
  try {
    fs.symlinkSync(path.join(outside, 'creds.js'), path.join(root, 'leak.js'));
    fs.symlinkSync(path.join(outside, 'dir'), path.join(root, 'linked'));
    const full = await idx.indexWorkspace(root, { indexDir });
    assert.equal(full.totalFiles, 1);
    const r = await idx.indexFiles(root, ['leak.js', 'linked/inner.js', 'src/app.js'], { indexDir });
    assert.equal(r.ok, true);
    assert.equal(r.indexed, 0);
    assert.deepEqual(await paths(root, indexDir), ['src/app.js']);
    const s = await idx.searchCodebase(root, 'OUTSIDE_TOKEN_123', { indexDir });
    assert.ok(!s.hits.some((h) => /leak|linked/.test(h.file)), JSON.stringify(s.hits));
  } finally { await idx.closeAll(); cleanup(root, indexDir, outside); }
});

test('bug 4: nested .gitignore files and .git/info/exclude are obeyed (full walk and live re-index)', async () => {
  const { root, indexDir } = project({
    '.git/info/exclude': '# local\nlocal-notes.md\n',
    '.git/HEAD': 'ref: refs/heads/main\n',
    'local-notes.md': '# private notes\n',
    'pkg/.gitignore': 'generated.js\n/only-here.js\n',
    'pkg/generated.js': 'const gen = 1;\n',
    'pkg/only-here.js': 'const a = 1;\n',
    'pkg/sub/only-here.js': 'const b = 2;\n',
    'pkg/keep.js': 'const keep = 1;\n',
    'other/generated.js': 'const notIgnoredHere = 1;\n',
  });
  try {
    await idx.indexWorkspace(root, { indexDir });
    assert.deepEqual(await paths(root, indexDir), ['other/generated.js', 'pkg/keep.js', 'pkg/sub/only-here.js']);
    fs.writeFileSync(path.join(root, 'pkg', 'generated.js'), 'const gen = 2;\n');
    fs.writeFileSync(path.join(root, 'local-notes.md'), '# changed\n');
    const r = await idx.indexFiles(root, ['pkg/generated.js', 'local-notes.md', 'pkg/only-here.js'], { indexDir });
    assert.equal(r.indexed, 0);
    assert.deepEqual(await paths(root, indexDir), ['other/generated.js', 'pkg/keep.js', 'pkg/sub/only-here.js']);
  } finally { await idx.closeAll(); cleanup(root, indexDir); }
});

test('bug 5: build/dist/vendor are skipped only at the root, dot folders like .github are indexed', async () => {
  const { root, indexDir } = project({
    'src/build/tool.js': 'function buildTool() { return 1; }\n',
    'src/vendor/lib.js': 'function vendored() {}\n',
    '.github/workflows/ci.yml': 'name: ci\n',
    'build/out.js': 'var compiled = 1;\n',
    'dist/bundle.js': 'var bundle = 1;\n',
    'lib/node_modules/x/index.js': 'module.exports = 1;\n',
    'lib/__pycache__/m.py': 'x = 1\n',
    '.gitignore': 'out/\n',
    'pkg/out/gen.js': 'var gen = 1;\n',
  });
  try {
    await idx.indexWorkspace(root, { indexDir });
    assert.deepEqual(await paths(root, indexDir), ['.github/workflows/ci.yml', 'src/build/tool.js', 'src/vendor/lib.js']);
    fs.writeFileSync(path.join(root, 'src/build/tool.js'), 'function buildTool2() { return 2; }\n');
    fs.writeFileSync(path.join(root, 'build/new.js'), 'var x = 1;\n');
    const r = await idx.indexFiles(root, ['src/build/tool.js', 'build/new.js'], { indexDir });
    assert.equal(r.indexed, 1);
    assert.ok(!(await paths(root, indexDir)).includes('build/new.js'));
  } finally { await idx.closeAll(); cleanup(root, indexDir); }
});

test('bug 6: a walk cut off at maxFiles removes nothing and says it was truncated', async () => {
  const files = {};
  for (let i = 0; i < 6; i++) files[`src/f${i}.js`] = `function f${i}() { return ${i}; }\n`;
  const { root, indexDir } = project(files);
  try {
    const full = await idx.indexWorkspace(root, { indexDir });
    assert.equal(full.totalFiles, 6);
    assert.equal(full.truncated, false);
    const cut = await idx.indexWorkspace(root, { indexDir, maxFiles: 2 });
    assert.equal(cut.truncated, true);
    assert.equal(cut.removed, 0);
    assert.equal((await paths(root, indexDir)).length, 6);
    fs.rmSync(path.join(root, 'src/f5.js'));
    const again = await idx.indexWorkspace(root, { indexDir });
    assert.equal(again.removed, 1, 'a complete walk still drops removed files');
  } finally { await idx.closeAll(); cleanup(root, indexDir); }
});

test('bug 7: a search whose query embedding is slow survives other projects opening their indexes', async () => {
  const main = project(LEDGER);
  const others = [0, 1, 2, 3, 4].map((i) => project({ [`o${i}.js`]: `function other${i}() {}\n` }));
  let releaseQuery;
  const queryGate = new Promise((r) => { releaseQuery = r; });
  let querySeen;
  const querySeenP = new Promise((r) => { querySeen = r; });
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    if (body.input.length === 1 && body.input[0] === 'reconcileLedger') { querySeen(); await queryGate; }
    return { ok: true, json: async () => ({ data: body.input.map((t, index) => ({ index, embedding: fakeVec(t, 8) })) }) };
  };
  const embedConfig = { provider: 'openai', baseURL: 'http://127.0.0.1:9/v1', model: 'fake-embed' };
  try {
    await idx.indexWorkspace(main.root, { indexDir: main.indexDir, embedConfig, fetchImpl });
    const search = idx.searchCodebase(main.root, 'reconcileLedger', { indexDir: main.indexDir, embedConfig, fetchImpl });
    await querySeenP;
    // While the query is being embedded, more projects than the open-index cap are opened.
    for (const o of others) await idx.indexWorkspace(o.root, { indexDir: o.indexDir });
    releaseQuery();
    const r = await search;
    assert.equal(r.ok, true);
    assert.equal(r.hits[0].file, 'ledger.js');
  } finally { releaseQuery(); await idx.closeAll(); cleanup(main.root, main.indexDir, ...others.flatMap((o) => [o.root, o.indexDir])); }
});
