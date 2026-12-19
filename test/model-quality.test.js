'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Roadmap Phase 4: per-model quality (verify passes/fails, reviewer findings, user reverts), stored
// under the Akron home with atomic writes, decayed over weeks, and fed into model-autopick's ranking.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mq = require('../electron/model-quality');
const ap = require('../electron/model-autopick');

const DAY = 86400000;
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mq-')), 'model-quality.json');

test('the store lives in the (sealed) Akron home, never the real one', () => {
  assert.ok(mq.storeFile().startsWith(process.env.AUTOBOT_HOME), mq.storeFile());
});

test('events are counted per model × role; model ids are normalised', () => {
  const file = tmpFile();
  const now = Date.now();
  assert.equal(mq.record('anthropic/Claude-Opus-5-5-high', 'coder', 'verifyPass', 1, { now, file }), true);
  mq.record('claude-opus-5-5', 'coder', 'verifyFail', 1, { now, file });
  mq.record('claude-opus-5-5', 'reviewer', 'reviewClean', 1, { now, file });
  mq.record('claude-opus-5-5', 'coder', 'reviewHigh', 3, { now, file });
  assert.equal(mq.record('x', 'coder', 'notAnEvent', 1, { now, file }), false);
  const coder = mq.stats('claude-opus-5-5', 'coder', { now, file });
  assert.deepEqual(coder, { verifyPass: 1, verifyFail: 1, reviewHigh: 3, reviewClean: 0, revert: 0 });
  assert.equal(mq.stats('claude-opus-5-5', null, { now, file }).reviewClean, 1, 'all roles summed');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(raw.models), ['claude-opus-5-5']);
  assert.ok(!fs.readdirSync(path.dirname(file)).some((f) => f.includes('.tmp.')), 'atomic write leaves no temp file');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('counts decay with the half-life', () => {
  const file = tmpFile();
  const t0 = Date.now() - mq.HALF_LIFE_DAYS * DAY;
  mq.record('m', 'coder', 'verifyFail', 4, { now: t0, file });
  const s = mq.stats('m', 'coder', { now: t0 + mq.HALF_LIFE_DAYS * DAY, file });
  assert.ok(Math.abs(s.verifyFail - 2) < 1e-6, String(s.verifyFail));
});

test('the score needs evidence; bad results lower it, good ones raise it, within ±WEIGHT', () => {
  assert.equal(mq.score({}), 0.5);
  const file = tmpFile();
  const now = Date.now();
  assert.equal(mq.adjustment('nobody', null, { now, file }), 0, 'no evidence: no change');
  mq.record('weak', 'coder', 'verifyFail', 1, { now, file });
  const one = mq.adjustment('weak', null, { now, file });
  assert.ok(one < 0 && one > -3, `one failure moves it a little (${one})`);
  for (let i = 0; i < 30; i++) mq.record('weak', 'coder', 'verifyFail', 1, { now, file });
  mq.record('weak', 'coder', 'revert', 5, { now, file });
  const many = mq.adjustment('weak', null, { now, file });
  assert.ok(many < -9 && many >= -mq.WEIGHT, String(many));
  for (let i = 0; i < 30; i++) mq.record('strong', 'coder', 'verifyPass', 1, { now, file });
  const good = mq.adjustment('strong', null, { now, file });
  assert.ok(good > 9 && good <= mq.WEIGHT, String(good));
});

test('a rewind counts one revert for each undone turn, against the model that wrote it, once', () => {
  const file = tmpFile();
  const now = Date.now();
  mq.noteTurn('c1', 't1', 'gpt-6', 'coder', { now, file });
  mq.noteTurn('c1', 't2', 'claude-opus-5-5', 'coder', { now, file });
  const cps = [
    { id: 't1', turn: 't1', files: [{ path: '/p/a' }] },
    { id: 't2', turn: 't2', files: [{ path: '/p/b' }] },
    { id: 't3', turn: 't3', files: [] },
  ];
  assert.equal(mq.recordRewind('c1', 't2', cps, { now, file }), 1, 'only t2 (and later) are undone');
  assert.equal(mq.stats('claude-opus-5-5', null, { now, file }).revert, 1);
  assert.equal(mq.stats('gpt-6', null, { now, file }).revert, 0);
  assert.equal(mq.recordRewind('c1', 't1', cps, { now, file }), 1, 't2 was already counted');
  assert.equal(mq.stats('gpt-6', null, { now, file }).revert, 1);
  assert.equal(mq.recordRewind('c1', 'nope', cps, { now, file }), 0);
});

test('model-autopick ranks peers by measured quality, without crossing tiers on luck', () => {
  const quality = { adjustment: (m) => ({ 'gpt-5.5': -12, 'claude-sonnet-5': 6 }[m] || 0) };
  assert.equal(ap.rankedCapability('claude-sonnet-5', quality), ap.capability('claude-sonnet-5') + 6);
  assert.equal(ap.rankedCapability('gpt-5.5', quality), ap.capability('gpt-5.5') - 12);
  assert.ok(ap.rankedCapability('claude-haiku-5', { adjustment: () => 12 }) < ap.capability('claude-opus-5-5'), 'a small model stays below a frontier one');
  // Same account: gpt-5.5 (92) measured badly drops behind claude-sonnet-5 (80) measured well.
  const rows = [
    { model: 'gpt-5.5', baseURL: 'https://api.x', apiKey: 'k1' },
    { model: 'claude-sonnet-5', baseURL: 'https://api.x', apiKey: 'k1' },
  ];
  const order = ap.candidates(rows, 'balanced', 1, quality).map((r) => r.model);
  assert.deepEqual(order, ['claude-sonnet-5']);
  assert.deepEqual(ap.candidates(rows, 'balanced', 1, false).map((r) => r.model), ['gpt-5.5'], 'false switches it off');
});

test('autopick reports each model\'s quality adjustment and uses it in assignment', async () => {
  const rows = [
    { model: 'gpt-5.5', baseURL: 'https://a', apiKey: 'k1' },
    { model: 'claude-sonnet-5', baseURL: 'https://b', apiKey: 'k2' },
  ];
  const quality = { adjustment: (m) => (m === 'gpt-5.5' ? -12 : 12) };
  const out = await ap.autopick({ rows, preset: 'quality', ping: async () => ({ ok: true }), quality });
  const sup = out.results.find((x) => x.supervisor);
  assert.equal(sup.model, 'claude-sonnet-5');
  assert.equal(out.results.find((x) => x.model === 'gpt-5.5').quality, -12);
});

test('the gates record quality: verify, reviewer findings, the turn\'s writer, and rewinds', () => {
  const loop = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(loop, /record\(activeServedModel \|\| provider\.model, 'coder', high\.length \? 'reviewHigh' : 'reviewClean'/);
  assert.match(loop, /model-quality'\)\.noteTurn\(opts\.convId, opts\.turnId/);
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features.js'), 'utf8');
  assert.match(ipc, /recordRewind\(convId, checkpointId, before\)/);
});
