// Akron Tiny on the server (owner, 9 Dec 2026: "akron tiny will be always on server and the local
// app will be lighter"; one model that learns from every user's shared examples).
//
// Runs on its own machine, never on the website VPS (owner rule: no agent workloads or training
// there, and it stays under 70% use). Only akroncode.dev talks to it: every request carries the
// shared secret (x-tiny-secret); the website checks the user's sign-in first (routes/tiny.js).
//
//   GET  /health        { ok, model, ready, router }        (no secret; for the firewall's checks)
//   POST /v1/complete   { system, user, schema?, maxTokens? } -> { ok, text | json, ms }
//   GET  /v1/router     the routing model trained here (train.mjs), as JSON
//
// Environment: TINY_SECRET (required, 32+ chars), TINY_MODEL (the GGUF file), PORT (8790),
// HOST (127.0.0.1; put it on the private network or behind the firewall), TINY_PARALLEL (2),
// TINY_SITE (https://akroncode.dev, the training feed), TINY_DATA (./data).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { trainLoop, routerFile, restoreFromSite } from './train.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const config = {
  secret: process.env.TINY_SECRET || '',
  model: process.env.TINY_MODEL || path.join(here, 'models', 'MiniCPM5-2B-Q4_K_M.gguf'),
  port: Number(process.env.PORT) || 8790,
  host: process.env.HOST || '127.0.0.1',
  parallel: Math.max(1, Math.min(8, Number(process.env.TINY_PARALLEL) || 2)),
  site: (process.env.TINY_SITE || 'https://akroncode.dev').replace(/\/+$/, ''),
  data: process.env.TINY_DATA || path.join(here, 'data'),
  // A CPU-only VPS (owner, 9 Dec 2026): TINY_GPU=off skips the GPU probe; TINY_THREADS = the vCPUs.
  gpu: process.env.TINY_GPU === 'off' ? false : 'auto',
  // On a fresh volume (Railway) the model is fetched once and checked before use.
  modelUrl: process.env.TINY_MODEL_URL || 'https://huggingface.co/openbmb/MiniCPM5-2B-GGUF/resolve/main/MiniCPM5-2B-Q4_K_M.gguf',
  modelSha256: process.env.TINY_MODEL_SHA256 || 'ec2d5801640099e97d8d7e8003ad4d81f336e757811f03a26173dddf386602fd',
  threads: Number(process.env.TINY_THREADS) || 0,
};

// With thinking off this model drops the first character or two of a structured answer
// ("{" or '{"'), and a long one can be cut before the closing brace (same repair as the app had).
export function parseJson(t) {
  const raw = String(t).trim();
  for (const h of ['', '{', '{"']) for (const tl of ['', '}', '"}', '"]}', ']}']) { try { const v = JSON.parse(h + raw + tl); if (v && typeof v === 'object') return v; } catch {} }
  const a = raw.indexOf('{'); const b = raw.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(raw.slice(a, b + 1)); } catch {} }
  throw new Error('unreadable structured answer: ' + raw.slice(0, 80));
}

export function secretMatches(got, want) {
  got = String(got || ''); want = String(want || '');
  if (!want || got.length !== want.length) return false;
  let d = 0; for (let i = 0; i < got.length; i++) d |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return d === 0;
}

/** Download the model when the file is missing; a SHA-256 mismatch deletes it and fails. */
export async function ensureModel({ file, url, sha256, fetchImpl = fetch, log = console.log }) {
  if (fs.existsSync(file)) return { downloaded: false };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  log(`downloading the model to ${file}`);
  const res = await fetchImpl(url, { redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error('model download answered ' + res.status);
  const { createHash } = await import('node:crypto');
  const { Readable } = await import('node:stream');
  const { pipeline } = await import('node:stream/promises');
  const hash = createHash('sha256');
  const part = file + '.part';
  const src = Readable.fromWeb(res.body);
  src.on('data', (c) => hash.update(c));
  await pipeline(src, fs.createWriteStream(part));
  const got = hash.digest('hex');
  if (sha256 && got !== sha256) { fs.rmSync(part, { force: true }); throw new Error('model checksum did not match'); }
  fs.renameSync(part, file);
  return { downloaded: true };
}

/** The model: `parallel` sequences of one context, each request waits for a free one. */
export async function loadEngine({ modelPath, parallel, gpu = 'auto', threads = 0 }) {
  const { getLlama, LlamaChatSession } = await import('node-llama-cpp');
  const llama = await getLlama({ logLevel: 'error', gpu });
  const model = await llama.loadModel({ modelPath });
  const context = await model.createContext({ contextSize: 4096 * parallel, sequences: parallel, ...(threads ? { threads } : {}) });
  const free = Array.from({ length: parallel }, () => context.getSequence());
  const waiting = [];
  const take = () => (free.length ? Promise.resolve(free.pop()) : new Promise((r) => waiting.push(r)));
  const give = (seq) => { const w = waiting.shift(); if (w) w(seq); else free.push(seq); };
  return {
    gpu: String(llama.gpu || ''),
    queued: () => waiting.length,
    async complete({ system, user, schema, maxTokens }) {
      const seq = await take();
      const t = Date.now();
      let session = null;
      try {
        await seq.clearHistory();
        session = new LlamaChatSession({ contextSequence: seq, systemPrompt: String(system || ''), autoDisposeSequence: false });
        const grammar = schema ? await llama.createGrammarForJsonSchema(schema) : undefined;
        const text = await session.prompt(String(user || ''), { grammar, maxTokens: Math.min(Number(maxTokens) || 200, 800), temperature: 0, budgets: { thoughtTokens: 0 } });
        return grammar ? { ok: true, json: parseJson(text), ms: Date.now() - t } : { ok: true, text: String(text).trim(), ms: Date.now() - t };
      } finally {
        try { session && session.dispose({ disposeSequence: false }); } catch {}
        give(seq);
      }
    },
  };
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(Object.assign(new Error('bad json'), { status: 400 })); } });
    req.on('error', reject);
  });
}

/** The HTTP server; getEngine() returns loadEngine()'s result once loaded (a stand-in in tests). */
export function createServer({ getEngine, secret, dataDir, maxQueue = 32 }) {
  const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
  return http.createServer(async (req, res) => {
    try {
      const engine = getEngine();
      const url = new URL(req.url, 'http://tiny');
      if (req.method === 'GET' && url.pathname === '/health') {
        return send(res, 200, { ok: true, ready: Boolean(engine), router: fs.existsSync(routerFile(dataDir)) });
      }
      if (!secretMatches(req.headers['x-tiny-secret'], secret)) return send(res, 404, { error: 'not_found' });
      // The website copies this once a day (owner, 9 Dec 2026: a lost subscription must lose nothing).
      if (req.method === 'GET' && url.pathname === '/v1/backup') {
        let router = null; try { router = JSON.parse(fs.readFileSync(routerFile(dataDir), 'utf8')); } catch { router = null; }
        if (!router) return send(res, 404, { error: 'nothing_trained_yet' });
        return send(res, 200, { format: 'akron-tiny-backup/1', createdAt: new Date().toISOString(), router, adapters: [] });
      }
      if (req.method === 'GET' && url.pathname === '/v1/router') {
        try { return send(res, 200, JSON.parse(fs.readFileSync(routerFile(dataDir), 'utf8'))); } catch { return send(res, 404, { error: 'no_router_yet' }); }
      }
      if (req.method === 'POST' && url.pathname === '/v1/complete') {
        if (!engine) return send(res, 503, { ok: false, error: 'model loading' });
        if (engine.queued() >= maxQueue) return send(res, 429, { ok: false, error: 'busy' });
        const b = await readBody(req);
        const user = String(b.user || '').slice(0, 8000);
        if (!user.trim()) return send(res, 400, { ok: false, error: 'nothing to answer' });
        const schema = b.schema && typeof b.schema === 'object' && !Array.isArray(b.schema) ? b.schema : null;
        const r = await engine.complete({ system: String(b.system || '').slice(0, 8000), user, schema, maxTokens: b.maxTokens });
        return send(res, 200, r);
      }
      return send(res, 404, { error: 'not_found' });
    } catch (e) {
      return send(res, e && e.status ? e.status : 500, { ok: false, error: String((e && e.message) || e).slice(0, 200) });
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!config.secret || config.secret.length < 32) { console.error('TINY_SECRET (32+ characters) is required'); process.exit(1); }
  fs.mkdirSync(config.data, { recursive: true });
  let engine = null;
  const server = createServer({ getEngine: () => engine, secret: config.secret, dataDir: config.data });
  server.listen(config.port, config.host, () => console.log(`akron-tiny server on ${config.host}:${config.port} (parallel ${config.parallel})`));
  ensureModel({ file: config.model, url: config.modelUrl, sha256: config.modelSha256 })
    .then(() => loadEngine({ modelPath: config.model, parallel: config.parallel, gpu: config.gpu, threads: config.threads }))
    .then((e) => { engine = e; console.log(`model ready (${e.gpu || 'cpu'})`); })
    .catch((e) => { console.error('model failed to load:', e && e.message); process.exit(1); });
  // A fresh machine (new account, lost volume) starts from the website's newest backup.
  restoreFromSite({ site: config.site, secret: config.secret, dataDir: config.data })
    .then((r) => { if (r.restored) console.log(`restored router ${r.version} from the website backup`); })
    .catch(() => {})
    .finally(() => trainLoop({ site: config.site, secret: config.secret, dataDir: config.data }));
}
