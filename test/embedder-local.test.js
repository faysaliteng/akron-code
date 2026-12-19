'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Offline embeddings for codebase search via a local Ollama (/api/embed).
// A fake Ollama on 127.0.0.1 stands in; no other network.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const embedder = require('../electron/ide/embedder');
const codebaseIndex = require('../electron/ide/codebase-index');

const DIMS = { 'nomic-embed-text': 8, 'bge-m3': 6 };

// Bag-of-words hashed into a model-specific dimension, so different models give
// vectors of different shapes (as real ones do).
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

async function startFakeOllama() {
  const calls = { tags: 0, embed: {}, inputs: [] };
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'GET' && req.url === '/api/tags') {
        calls.tags++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:1.5b' }, { name: 'bge-m3:latest' }, { name: 'nomic-embed-text:latest' }] }));
      }
      if (req.method === 'POST' && req.url === '/api/embed') {
        const j = JSON.parse(body);
        const base = String(j.model).split(':')[0];
        calls.embed[base] = (calls.embed[base] || 0) + j.input.length;
        calls.inputs.push(...j.input);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ model: j.model, embeddings: j.input.map((t) => fakeVec(t, DIMS[base] || 4)) }));
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, calls, url: `http://127.0.0.1:${srv.address().port}` };
}

function makeWorkspace() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-embed-ws-'));
  fs.writeFileSync(path.join(ws, 'ledger.js'), [
    'function reconcileLedger(entries) {',
    '  return entries.reduce((sum, e) => sum + e.amount, 0);',
    '}',
    'module.exports = { reconcileLedger };',
  ].join('\n'));
  fs.writeFileSync(path.join(ws, 'auth.js'), [
    'function verifySessionToken(token) {',
    '  return typeof token === "string" && token.length > 10;',
    '}',
    'module.exports = { verifySessionToken };',
  ].join('\n'));
  // Credential files must never be indexed or embedded.
  fs.writeFileSync(path.join(ws, 'credentials.json'), JSON.stringify({ apiKey: 'SUPERSECRET-cred-123' }));
  fs.writeFileSync(path.join(ws, 'secrets.yaml'), 'token: SUPERSECRET-yaml-456\n');
  return ws;
}

function readDenseDims(dbFile) {
  return (async () => {
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs();
    const db = new SQL.Database(fs.readFileSync(dbFile));
    const out = [];
    const st = db.prepare('SELECT dense_vec_json FROM chunks');
    while (st.step()) {
      const v = st.getAsObject().dense_vec_json;
      out.push(v ? JSON.parse(v).length : 0);
    }
    st.free();
    const m = db.prepare("SELECT value FROM meta WHERE key = 'embed_model'");
    const model = m.step() ? m.getAsObject().value : null;
    m.free();
    db.close();
    return { dims: out, model };
  })();
}

test('detectLocalEmbedder finds installed embedding models on a loopback Ollama only', async () => {
  const fake = await startFakeOllama();
  try {
    embedder._resetLocalProbe();
    const det = await embedder.detectLocalEmbedder({ baseURL: fake.url });
    assert.ok(det);
    assert.strictEqual(det.provider, 'ollama');
    assert.strictEqual(det.model, 'nomic-embed-text:latest', 'nomic-embed-text is preferred');
    assert.deepStrictEqual(det.installed.sort(), ['bge-m3:latest', 'nomic-embed-text:latest'], 'chat/code models are not embedders');
    const bge = await embedder.detectLocalEmbedder({ baseURL: fake.url, preferModel: 'bge-m3' });
    assert.strictEqual(bge.model, 'bge-m3:latest');
    assert.strictEqual(fake.calls.tags, 1, 'probe result is cached');

    // Never probes a non-loopback host.
    let fetched = false;
    const r = await embedder.detectLocalEmbedder({ baseURL: 'http://10.0.0.5:11434', fetchImpl: async () => { fetched = true; return { ok: true }; } });
    assert.strictEqual(r, null);
    assert.strictEqual(fetched, false);

    // Ollama not running -> null.
    embedder._resetLocalProbe();
    assert.strictEqual(await embedder.detectLocalEmbedder({ baseURL: 'http://127.0.0.1:1' }), null);
  } finally {
    fake.srv.close();
  }
});

test('resolveAutoEmbedConfig: auto uses a cloud key when set, else local; Local/Cloud/Off are honoured', async () => {
  const fake = await startFakeOllama();
  try {
    embedder._resetLocalProbe();
    const saved = process.env.AKRON_EMBED_URL;
    delete process.env.AKRON_EMBED_URL;
    try {
      const auto = await embedder.resolveAutoEmbedConfig({ settings: { mode: 'auto', ollamaURL: fake.url } });
      assert.strictEqual(auto.provider, 'ollama');
      assert.strictEqual(auto.local, true);

      const cloud = { provider: 'openai', baseURL: 'https://api.openai.com/v1', model: 'text-embedding-3-small', apiKey: 'sk-x' };
      const autoCloud = await embedder.resolveAutoEmbedConfig({ settings: { mode: 'auto', ollamaURL: fake.url, cloud } });
      assert.strictEqual(autoCloud.provider, 'openai');
      assert.strictEqual(autoCloud.model, 'text-embedding-3-small');

      const forcedLocal = await embedder.resolveAutoEmbedConfig({ settings: { mode: 'local', ollamaURL: fake.url, cloud, localModel: 'bge-m3' } });
      assert.strictEqual(forcedLocal.provider, 'ollama');
      assert.strictEqual(forcedLocal.model, 'bge-m3:latest');

      // A cloud row without a key is not "set".
      const noKey = await embedder.resolveAutoEmbedConfig({ settings: { mode: 'cloud', cloud: { ...cloud, apiKey: '' } } });
      assert.strictEqual(noKey, null);
      assert.strictEqual(await embedder.resolveAutoEmbedConfig({ settings: { mode: 'off', ollamaURL: fake.url } }), null);
      assert.strictEqual(embedder.embedModelId(forcedLocal), 'ollama:bge-m3:latest');
    } finally {
      if (saved !== undefined) process.env.AKRON_EMBED_URL = saved;
    }
  } finally {
    fake.srv.close();
  }
});

test('codebase index: local embeddings build the dense index, cache unchanged chunks, and rebuild on model change', async () => {
  const fake = await startFakeOllama();
  const ws = makeWorkspace();
  const idxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-embed-idx-'));
  try {
    embedder._resetLocalProbe();
    const nomic = { mode: 'local', ollamaURL: fake.url };

    const st1 = await codebaseIndex.indexWorkspace(ws, { indexDir: idxDir, embedConfig: 'auto', embedSettings: nomic });
    assert.strictEqual(st1.embedModel, 'ollama:nomic-embed-text:latest');
    assert.ok(st1.denseEmbeddedCount >= 2);
    assert.strictEqual(st1.denseRebuilt, false);
    const firstNomic = fake.calls.embed['nomic-embed-text'];
    assert.ok(firstNomic >= 2);
    assert.ok(fake.calls.inputs.every((t) => t.startsWith('search_document: ')), 'nomic document prefix');
    assert.ok(!fake.calls.inputs.some((t) => /SUPERSECRET/.test(t)), 'credential files are never embedded');
    let meta = await readDenseDims(st1.dbFile);
    assert.strictEqual(meta.model, 'ollama:nomic-embed-text:latest');
    assert.ok(meta.dims.every((d) => d === 8), 'every chunk has a nomic vector');

    // Unchanged files and same model -> no embedding calls.
    const st2 = await codebaseIndex.indexWorkspace(ws, { indexDir: idxDir, embedConfig: 'auto', embedSettings: nomic });
    assert.strictEqual(st2.denseRebuilt, false);
    assert.strictEqual(fake.calls.embed['nomic-embed-text'], firstNomic);

    // Model change -> the index rebuilds its dense vectors with the new model.
    const bge = { mode: 'local', ollamaURL: fake.url, localModel: 'bge-m3' };
    const st3 = await codebaseIndex.indexWorkspace(ws, { indexDir: idxDir, embedConfig: 'auto', embedSettings: bge });
    assert.strictEqual(st3.embedModel, 'ollama:bge-m3:latest');
    assert.strictEqual(st3.denseRebuilt, true);
    assert.ok(fake.calls.embed['bge-m3'] >= 2);
    meta = await readDenseDims(st3.dbFile);
    assert.strictEqual(meta.model, 'ollama:bge-m3:latest');
    assert.ok(meta.dims.every((d) => d === 6), 'no stale nomic vectors are left');

    // Switching back is served from the per-model embedding cache.
    const st4 = await codebaseIndex.indexWorkspace(ws, { indexDir: idxDir, embedConfig: 'auto', embedSettings: nomic });
    assert.strictEqual(st4.denseRebuilt, true);
    assert.strictEqual(fake.calls.embed['nomic-embed-text'], firstNomic);
    meta = await readDenseDims(st4.dbFile);
    assert.ok(meta.dims.every((d) => d === 8));

    // Hybrid search (BM25 + sparse + local dense via RRF).
    const before = fake.calls.inputs.length;
    const sr = await codebaseIndex.searchCodebase(ws, 'reconcileLedger', { indexDir: idxDir, embedConfig: 'auto', embedSettings: nomic, limit: 3 });
    assert.strictEqual(sr.ok, true);
    assert.strictEqual(sr.embedModel, 'ollama:nomic-embed-text:latest');
    assert.strictEqual(sr.hits[0].file, 'ledger.js');
    assert.ok(fake.calls.inputs.slice(before).some((t) => t === 'search_query: reconcileLedger'), 'query embedded with the nomic query prefix');
    assert.ok(!sr.hits.some((h) => /credentials|secrets/.test(h.file)), 'credential files are not indexed');

    // Off -> dense vectors dropped, hybrid ranking still works on BM25 + sparse.
    const off = await codebaseIndex.searchCodebase(ws, 'verifySessionToken', { indexDir: idxDir, embedConfig: 'auto', embedSettings: { mode: 'off' }, limit: 3 });
    assert.strictEqual(off.embedModel, '');
    assert.strictEqual(off.hits[0].file, 'auth.js');
    meta = await readDenseDims(path.join(idxDir, path.basename(st4.dbFile)));
    assert.ok(meta.dims.every((d) => d === 0));
  } finally {
    fake.srv.close();
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(idxDir, { recursive: true, force: true });
  }
});

test('codebase index: cloud embedder keeps working and is recorded as its own model', async () => {
  const ws = makeWorkspace();
  const idxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-embed-idx-'));
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const j = JSON.parse(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: j.input.map((t, index) => ({ index, embedding: fakeVec(t, 5) })) }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const cloud = { provider: 'openai', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'text-embedding-3-small', apiKey: 'sk-test' };
    const sr = await codebaseIndex.searchCodebase(ws, 'reconcileLedger', { indexDir: idxDir, embedConfig: 'auto', embedSettings: { mode: 'cloud', cloud }, limit: 3 });
    assert.strictEqual(sr.embedModel, 'openai:text-embedding-3-small');
    assert.ok(sr.denseEmbeddedCount >= 2);
    assert.strictEqual(sr.hits[0].file, 'ledger.js');
  } finally {
    srv.close();
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(idxDir, { recursive: true, force: true });
  }
});

test('round 40: a re-index that names no embedder (live watcher, turn retrieval) keeps the dense vectors', async () => {
  const fake = await startFakeOllama();
  const ws = makeWorkspace();
  const idxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-embed-idx-'));
  try {
    embedder._resetLocalProbe();
    const nomic = { mode: 'local', ollamaURL: fake.url };
    const st1 = await codebaseIndex.indexWorkspace(ws, { indexDir: idxDir, embedConfig: 'auto', embedSettings: nomic });
    assert.strictEqual(st1.embedModel, 'ollama:nomic-embed-text:latest');
    const calls = fake.calls.embed['nomic-embed-text'];
    // The live watcher re-indexes with no embedder after a file edit.
    fs.writeFileSync(path.join(ws, 'auth.js'), 'function verifySessionToken(t) { return !!t; }\nmodule.exports = { verifySessionToken };\n');
    const plain = await codebaseIndex.indexWorkspace(ws, { indexDir: idxDir });
    assert.strictEqual(plain.embedModel, 'ollama:nomic-embed-text:latest', 'the recorded model stays');
    assert.strictEqual(plain.denseRebuilt, false);
    let meta = await readDenseDims(plain.dbFile);
    assert.strictEqual(meta.model, 'ollama:nomic-embed-text:latest');
    assert.ok(meta.dims.filter((d) => d === 8).length >= 1, 'unchanged chunks keep their vectors');
    assert.strictEqual(fake.calls.embed['nomic-embed-text'], calls, 'no network call from a plain re-index');
    // The next search fills only the edited chunk.
    const st2 = await codebaseIndex.indexWorkspace(ws, { indexDir: idxDir, embedConfig: 'auto', embedSettings: nomic });
    assert.strictEqual(st2.denseRebuilt, false);
    meta = await readDenseDims(st2.dbFile);
    assert.ok(meta.dims.every((d) => d === 8));
  } finally {
    fake.srv.close();
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(idxDir, { recursive: true, force: true });
  }
});
