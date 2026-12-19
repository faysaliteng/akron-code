// The Tiny server with a stand-in model (the real one is checked by hand on the Tiny machine).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, parseJson, secretMatches } from './server.mjs';
import { trainOnce, examplesFrom, routerFile, pullSamples } from './train.mjs';

const SECRET = 'k'.repeat(40);
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${srv.address().port}`)));

test('answers with the secret only; structured answers repaired; busy and loading are said plainly', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-srv-'));
  let engine = null;
  const srv = createServer({ getEngine: () => engine, secret: SECRET, dataDir, maxQueue: 1 });
  const base = await listen(srv);
  const post = (body, secret = SECRET) => fetch(base + '/v1/complete', { method: 'POST', headers: { 'content-type': 'application/json', 'x-tiny-secret': secret }, body: JSON.stringify(body) });
  try {
    assert.equal((await fetch(base + '/health')).status, 200);
    assert.equal((await post({ user: 'hi' }, 'wrong')).status, 404);
    assert.equal((await post({ user: 'hi' })).status, 503, 'model still loading');
    let queued = 0;
    engine = { queued: () => queued, complete: async (r) => ({ ok: true, text: `echo ${r.user} ${r.maxTokens}`, ms: 3 }) };
    assert.equal((await post({ user: '' })).status, 400);
    assert.deepEqual(await (await post({ user: 'hi', maxTokens: 20 })).json(), { ok: true, text: 'echo hi 20', ms: 3 });
    queued = 1;
    assert.equal((await post({ user: 'hi' })).status, 429);
    assert.equal((await fetch(base + '/v1/router', { headers: { 'x-tiny-secret': SECRET } })).status, 404, 'no router trained yet');
    await trainOnce({ dataDir });
    const rj = await (await fetch(base + '/v1/router', { headers: { 'x-tiny-secret': SECRET } })).json();
    assert.equal(rj.format, 'akron-tiny-router/1');
    assert.equal(rj.seedAccuracy, 1);
  } finally { srv.close(); fs.rmSync(dataDir, { recursive: true, force: true }); }
  assert.deepEqual(parseJson('"summary":"x","prompts":["a"]'), { summary: 'x', prompts: ['a'] });
  assert.equal(secretMatches('a', 'ab'), false);
  assert.equal(secretMatches(SECRET, SECRET), true);
});

test('training: pulls shared examples page by page, learns from good turns only, keeps the hand-checked cases right', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-train-'));
  const turn = (id, prompt, ok = true, extra = {}) => ({ id, kind: 'turn', sample: { kind: 'turn', prompt, outcome: { ok }, labels: { needs_tools: true, toolCalls: 2 }, ...extra } });
  const pages = { 0: [turn(1, 'rename the button in header.jsx'), turn(2, 'this failed', false)], 2: [turn(3, 'fix the typo in README.md')], 3: [] };
  const fetchImpl = async (url, opts) => {
    assert.equal(opts.headers['x-tiny-secret'], SECRET);
    const after = Number(new URL(url).searchParams.get('after'));
    const list = pages[after] || [];
    return { ok: true, json: async () => ({ samples: list, next: list.length ? list[list.length - 1].id : after }) };
  };
  try {
    const p = await pullSamples({ site: 'https://site.test', secret: SECRET, dataDir, fetchImpl, rebuild: true });
    assert.deepEqual(p, { got: 3, after: 3 });
    const lines = fs.readFileSync(path.join(dataDir, 'samples.jsonl'), 'utf8').split('\n').filter(Boolean);
    const ex = examplesFrom(lines);
    assert.equal(ex.shared, 2, 'the failed turn teaches nothing');
    const r = await trainOnce({ dataDir, now: () => new Date('2026-12-09T05:00:00Z') });
    assert.equal(r.published, true);
    assert.equal(r.shared, 2);
    assert.match(r.version, /^20261209T050000Z-202$/);
    assert.ok(fs.existsSync(routerFile(dataDir)));
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('backup: the website copies what was trained; a fresh machine restores it', async () => {
  const { restoreFromSite } = await import('./train.mjs');
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-bk-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-bk-b-'));
  const srv = createServer({ getEngine: () => null, secret: SECRET, dataDir: a });
  const base = await listen(srv);
  try {
    assert.equal((await fetch(base + '/v1/backup', { headers: { 'x-tiny-secret': SECRET } })).status, 404, 'nothing trained yet');
    await trainOnce({ dataDir: a });
    const bk = await (await fetch(base + '/v1/backup', { headers: { 'x-tiny-secret': SECRET } })).json();
    assert.equal(bk.format, 'akron-tiny-backup/1');
    const fetchImpl = async (url, opts) => { assert.match(url, /\/internal\/tiny\/backup\/latest$/); assert.equal(opts.headers['x-tiny-secret'], SECRET); return { ok: true, json: async () => bk }; };
    const r = await restoreFromSite({ site: 'https://site.test', secret: SECRET, dataDir: b, fetchImpl });
    assert.equal(r.restored, true);
    assert.equal(r.version, bk.router.version);
    assert.equal((await restoreFromSite({ site: 'https://site.test', secret: SECRET, dataDir: b, fetchImpl })).restored, false, 'never overwrites');
  } finally { srv.close(); fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true }); }
});
