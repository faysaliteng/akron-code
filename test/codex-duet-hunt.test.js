'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-duet-hunt-'));
process.env.AUTOBOT_HOME = home;
const cas = require('../electron/codex-app-server');
test.after(() => { cas.disposeAll('test'); fs.rmSync(home, { recursive: true, force: true }); });

// A fake codex child: `script(method, params, send)` answers each request.
function fakeChild(script) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  const send = (o) => child.stdout.write(JSON.stringify(o) + '\n');
  child.stdin = new PassThrough();
  let buf = '';
  child.stdin.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const m = JSON.parse(line);
      if (m.id != null && m.method) setImmediate(() => script(m.method, m.params || {}, send, m.id));
    }
  });
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('exit', null, 'SIGTERM')); return true; };
  return child;
}
const run = (convId, spawnImpl, extra = {}) => cas.runTurn({ bin: '/fake/codex', env: process.env, cwd: home, provider: { model: 'm' }, permissions: 'auto', convId, messages: [{ role: 'user', content: 'hi' }], prompt: 'hi', spawnImpl, ...extra });

test('a compaction turn\'s late turn/completed does not end the next user turn', async () => {
  const spawnImpl = () => fakeChild((method, p, send, id) => {
    if (method === 'initialize') send({ id, result: {} });
    else if (method === 'thread/start') send({ id, result: { thread: { id: 'thr-1' } } });
    else if (method === 'account/rateLimits/read') send({ id, result: {} });
    else if (method === 'turn/start') {
      // The stale compaction completion arrives before our turn id is known, and again after.
      send({ method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 'turn-compact', status: 'completed' } } });
      send({ id, result: { turn: { id: 'turn-user', status: 'inProgress' } } });
      send({ method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 'turn-compact', status: 'completed' } } });
      setTimeout(() => {
        send({ method: 'item/agentMessage/delta', params: { threadId: 'thr-1', turnId: 'turn-compact', delta: 'STALE' } });
        send({ method: 'item/agentMessage/delta', params: { threadId: 'thr-1', turnId: 'turn-user', delta: 'real answer' } });
        send({ method: 'turn/completed', params: { threadId: 'thr-1', turn: { id: 'turn-user', status: 'completed' } } });
      }, 60);
    }
  });
  const r = await run('hunt-stale', spawnImpl);
  assert.equal(r.content, 'real answer');
});

test('our own turn/completed that arrives before the turn id is known is held, then applied', async () => {
  const spawnImpl = () => fakeChild((method, p, send, id) => {
    if (method === 'initialize') send({ id, result: {} });
    else if (method === 'thread/start') send({ id, result: { thread: { id: 'thr-2' } } });
    else if (method === 'account/rateLimits/read') send({ id, result: {} });
    else if (method === 'turn/start') {
      send({ method: 'item/agentMessage/delta', params: { threadId: 'thr-2', turnId: 'T9', delta: 'early' } });
      send({ method: 'turn/completed', params: { threadId: 'thr-2', turn: { id: 'T9', status: 'completed' } } });
      setTimeout(() => send({ id, result: { turn: { id: 'T9', status: 'inProgress' } } }), 40);
    }
  });
  const r = await run('hunt-held', spawnImpl);
  assert.equal(r.content, 'early');
});

test('a failed initialize kills the spawned child (no orphan per model-list refresh)', async () => {
  let child = null;
  const spawnImpl = () => { child = fakeChild((method, p, send, id) => { if (method === 'initialize') send({ id, error: { code: -1, message: 'nope' } }); }); return child; };
  const list = await cas.listModels({ bin: '/fake/codex', spawnImpl, timeoutMs: 500 });
  assert.deepEqual(list, []);
  assert.equal(child.killed, true);
});

// ---- Duet review ----
const duet = require('../electron/duet-review');
const privatePart = require('./helpers/private-part').core('duet-review');
const diffFiles = [{ path: '/repo/a.js', relPath: 'a.js', status: 'modified', added: 1, removed: 0, lines: [{ type: 'add', oldLine: null, newLine: 1, text: 'x = 1' }] }];
const candidatesOf = (prompt) => JSON.parse(prompt.split('CANDIDATE FINDINGS:\n')[1].split('\n\nDIFF BUNDLE:')[0]);
const review = (verifyAnswer, { adversarial = true, p1, p2 } = {}) => {
  let n = 0;
  const chatFn = async ({ messages }) => {
    n++;
    const prompt = messages[0].content;
    if (n === 1) return { content: JSON.stringify({ findings: p1 }) };
    if (adversarial && n === 2) return { content: JSON.stringify({ findings: p2 }) };
    return { content: JSON.stringify({ verified: verifyAnswer(candidatesOf(prompt)) }) };
  };
  return duet.runDuetReview({ cwd: '/repo', primaryProvider: { id: 'a', model: 'claude-x' }, secondProvider: { id: 'b', model: 'gpt-x' }, adversarial, diffFiles, chatFn });
};
const f = (id, title, over = {}) => ({ id, severity: 'high', category: 'bug', file: 'a.js', line: 1, title, detail: 'd', fix: 'reviewer fix', evidence: 'e', confidence: 90, ...over });

test('duet: ids colliding across passes get our own ids, so verdicts hit the right finding', { skip: privatePart }, async () => {
  const res = await review((cands) => {
    assert.deepEqual(cands.map((c) => c.id), ['p1_1', 'adv_1']);
    return [{ id: 'p1_1', verified: false, confidence: 95 }, { id: 'adv_1', verified: true, confidence: 90 }];
  }, { p1: [f('f1', 'first thing', { line: 1 })], p2: [f('f1', 'second thing', { line: 2 })] });
  assert.deepEqual(res.findings.map((x) => x.title), ['second thing']);
  assert.equal(res.openQuestions.length, 0);
});

test('duet: rejected findings are dropped, unchecked ones become open questions, confirmed >=70 are findings', { skip: privatePart }, async () => {
  const res = await review(() => [{ id: 'p1_1', verified: true, confidence: 90 }, { id: 'p1_2', verified: false, confidence: 99 }], {
    adversarial: false,
    p1: [f('a', 'confirmed'), f('b', 'rejected', { line: 2 }), f('c', 'never checked', { line: 3, confidence: 99 })],
  });
  assert.deepEqual(res.findings.map((x) => x.title), ['confirmed']);
  assert.deepEqual(res.openQuestions.map((x) => x.title), ['never checked']);
});

test('duet: the reviewer\'s own fix survives when the verifier gives none', { skip: privatePart }, async () => {
  const res = await review(() => [{ id: 'p1_1', verified: true, confidence: 90 }], { adversarial: false, p1: [f('a', 'one', { fix: 'use timingSafeEqual' })] });
  assert.equal(res.findings[0].fix, 'use timingSafeEqual');
  assert.equal(res.findings[0].fixPrompt, 'use timingSafeEqual');
});
