'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Its own data folder: crash-report.test.js runs at the same time in the suite and shares the sealed home's
// crash outbox and state file, which beforeEach below clears.
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-crash-rej-'));
process.on('exit', () => { try { require('fs').rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }); } catch (_) {} });
// Unhandled promise rejections become opt-in crash reports (electron/crash-report.js, 1.8.0): benign ones
// (aborts, cancellations, closed sockets or windows, network down) are ignored; the rest are scrubbed like
// a crash (type and Akron's own frames only, never the message), grouped by a signature of the type, the
// normalised message and the first frames, queued once per run and once a day, and at most 3 an hour.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');

const dl = require('../electron/debug-logger');
const cr = require('../electron/crash-report');
const np = require('../electron/net-policy');

const ROOT = path.join(__dirname, '..');
let posted = [];
beforeEach(() => {
  posted = [];
  np._setFeaturesSource(null);
  fs.rmSync(path.join(dl.getBaseDir(), 'debug-config.json'), { force: true });
  fs.rmSync(path.join(dl.logsDir(), 'crash-state.json'), { force: true });
  fs.rmSync(dl.outboxDir(), { recursive: true, force: true });
  cr._reset({ post: async (p) => { posted.push(p); return { ok: true, status: 200 }; } });
});
const outbox = () => { try { return fs.readdirSync(dl.outboxDir()).filter((n) => n.startsWith('crash-')); } catch (_) { return []; } };

function rejection(message, { name = 'TypeError', fn = 'loadThing', file = 'electron/agent-loop.js', line = 10 } = {}) {
  const e = name === 'TypeError' ? new TypeError(message) : new Error(message);
  if (name !== 'TypeError') e.name = name;
  e.stack = [
    `${name}: ${message}`,
    `    at ${fn} (${ROOT}/${file}:${line}:7)`,
    `    at async run (${ROOT}/electron/llm.js:${line + 5}:3)`,
  ].join('\n');
  return e;
}

test('benign rejections are recognised: aborts, cancellations, closed sockets and windows, network down, empty reasons', () => {
  const abort = new Error('This operation was aborted'); abort.name = 'AbortError';
  const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
  const fetchFailed = new TypeError('fetch failed'); fetchFailed.cause = Object.assign(new Error('x'), { code: 'UND_ERR_SOCKET' });
  for (const r of [
    abort, reset, fetchFailed, undefined, null,
    Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }),
    Object.assign(new Error('getaddrinfo ENOTFOUND akroncode.dev'), { code: 'ENOTFOUND' }),
    new Error('Object has been destroyed'),
    new Error('Render frame was disposed before WebFrameMain could be accessed'),
    new Error('ResizeObserver loop limit exceeded'),
    new Error('Request cancelled by the user'),
    new Error('socket hang up'),
    'The operation was aborted',
  ]) assert.equal(cr.isBenignRejection(r), true, String(r && r.message || r));
  for (const r of [new TypeError("Cannot read properties of undefined (reading 'x')"), new RangeError('Invalid array length'), 'something broke', 42]) {
    assert.equal(cr.isBenignRejection(r), false, String(r && r.message || r));
  }
});

test('a rejection report is scrubbed like a crash: typed unhandledRejection:<type>, own frames, never the message', () => {
  const secret = `Bad JSON in "my secret prompt" at ${os.homedir()}/clients/acme/plan.md sk-ant-${'A'.repeat(30)} ada@example.com`;
  const p = cr.fromRejection(rejection(secret));
  assert.deepEqual(Object.keys(p).sort(), ['appVersion', 'kind', 'os', 'signature', 'source', 'stack', 'type']);
  assert.equal(p.kind, 'crash');
  assert.equal(p.source, 'main');
  assert.equal(p.type, 'unhandledRejection:TypeError');
  assert.deepEqual(p.stack.split('\n'), ['at loadThing (electron/agent-loop.js:10:7)', 'at async run (electron/llm.js:15:3)']);
  const all = JSON.stringify(p);
  for (const bad of ['secret prompt', 'acme', 'plan.md', os.homedir(), 'AAAAAAAAAA', 'ada@example.com', 'Bad JSON']) assert.ok(!all.includes(bad), bad);
  // a non-Error rejection: its text is never sent
  const s = cr.fromRejection('token sk-ant-abc leaked');
  assert.equal(s.type, 'unhandledRejection:NonError');
  assert.ok(!JSON.stringify(s).includes('sk-ant'));
});

test('signature: same bug with other numbers, paths, quotes or lines → same; another message or place → another', () => {
  const a = cr.fromRejection(rejection('Timed out after 1200 ms reading "/srv/app/x.json" id 3f2a9c1b-1111-2222-3333-444455556666', { line: 10 }));
  const b = cr.fromRejection(rejection('Timed out after 90 ms reading "C:\\\\data\\\\y.json" id 9e2a9c1b-aaaa-bbbb-cccc-444455556666', { line: 99 }));
  const c = cr.fromRejection(rejection('Cannot parse the plan'));
  const d = cr.fromRejection(rejection('Timed out after 1200 ms reading "/srv/app/x.json"', { fn: 'otherPlace' }));
  assert.equal(a.signature, b.signature);
  assert.notEqual(a.signature, c.signature);
  assert.notEqual(a.signature, d.signature);
  assert.notEqual(a.signature, cr.fromError(rejection('Timed out after 1200 ms')).signature, 'a rejection does not group with the same thrown crash');
  assert.equal(cr.normalizeMessage('at 12 of "x" in /a/b/c.js, https://e.x/y 0123456789abcdef12'), 'at <n> of <q> in <path>, <url> <hex>');
});

test('off by default: nothing queued or sent, and a rejection in a loop is logged locally once', async () => {
  assert.equal(cr.enabled(), false);
  const before = dl.tail(200).filter((e) => e.category === 'crash' && e.event === 'unhandledRejection:TypeError').length;
  for (let i = 0; i < 5; i++) assert.equal(cr.captureRejection(rejection('boom')).queued, false);
  assert.deepEqual(outbox(), []);
  await cr.flush();
  assert.equal(posted.length, 0);
  const after = dl.tail(200).filter((e) => e.category === 'crash' && e.event === 'unhandledRejection:TypeError').length;
  assert.equal(after - before, 1);
});

test('on: benign ones are ignored; a real one is queued once per run, sent, and not again within a day', async () => {
  dl.setConfig({ autoSend: true });
  const abort = new Error('aborted'); abort.name = 'AbortError';
  assert.deepEqual(cr.captureRejection(abort), { queued: false, reason: 'benign' });
  assert.deepEqual(outbox(), []);
  assert.equal(cr.captureRejection(rejection('boom 1')).queued, true);
  assert.equal(cr.captureRejection(rejection('boom 2')).reason, 'duplicate', 'same bug, other number');
  assert.equal(outbox().length, 1);
  const out = await cr.flush();
  assert.equal(out.sent, 1);
  assert.equal(posted[0].type, 'unhandledRejection:TypeError');
  // next run, same day: not even queued
  cr._reset({ post: async (p) => { posted.push(p); return { ok: true, status: 200 }; } });
  assert.equal(cr.captureRejection(rejection('boom 3')).reason, 'duplicate');
  assert.deepEqual(outbox(), []);
  // a day later it may go again
  cr._reset({ post: async (p) => { posted.push(p); return { ok: true, status: 200 }; } });
  assert.equal(cr.captureRejection(rejection('boom 4'), { now: () => Date.now() + 25 * 3600 * 1000 }).queued, true);
});

test('the hourly cap holds across a restart (1.8.1 round: a restart sent 2 more in the same hour)', async () => {
  dl.setConfig({ autoSend: true });
  for (let i = 0; i < 3; i++) assert.equal(cr.captureRejection(rejection('x', { fn: `before${i}` }), { flushDelayMs: 60000 }).queued, true);
  await cr.flush();
  assert.equal(posted.length, 3);
  // A new process: this run's memory is gone, crash-state.json is not.
  cr._reset({ post: async (p) => { posted.push(p); return { ok: true, status: 200 }; } });
  assert.equal(cr.captureRejection(rejection('x', { fn: 'afterRestart' }), { flushDelayMs: 60000 }).reason, 'rate-limited');
  await cr.flush();
  assert.equal(posted.length, 3, 'nothing more within the hour');
  cr._reset({ post: async (p) => { posted.push(p); return { ok: true, status: 200 }; } });
  const later = () => Date.now() + 61 * 60 * 1000;
  assert.equal(cr.captureRejection(rejection('x', { fn: 'nextHour' }), { now: later, flushDelayMs: 60000 }).queued, true, 'an hour later there is room');
});

test('a flood of different rejections: at most 3 queued an hour, the rest only counted locally', async () => {
  dl.setConfig({ autoSend: true });
  const res = [];
  for (let i = 0; i < 10; i++) res.push(cr.captureRejection(rejection('x', { fn: `place${i}` }), { flushDelayMs: 60000 }));
  assert.equal(res.filter((r) => r.queued).length, cr.LIMITS.rejectionsPerHour);
  assert.equal(res.filter((r) => r.reason === 'rate-limited').length, 10 - cr.LIMITS.rejectionsPerHour);
  assert.equal(outbox().length, 3);
  // an hour later there is room again
  const later = () => Date.now() + 61 * 60 * 1000;
  assert.equal(cr.captureRejection(rejection('x', { fn: 'placeNew' }), { now: later, flushDelayMs: 60000 }).queued, true);
  await cr.flush();
  assert.equal(posted.length, 4);
  assert.ok(posted.every((p) => p.type === 'unhandledRejection:TypeError'));
});

test('installRejectionHandler / install({ proc }): the process event reaches the report path, once', async () => {
  dl.setConfig({ autoSend: true });
  const proc = new EventEmitter();
  cr.install(new EventEmitter(), { startupFlushMs: 60000, proc });
  assert.equal(cr.installRejectionHandler(proc), false, 'not installed twice');
  assert.equal(proc.listenerCount('unhandledRejection'), 1);
  proc.emit('unhandledRejection', Object.assign(new Error('x'), { code: 'ECONNRESET' }), Promise.resolve());
  assert.deepEqual(outbox(), []);
  proc.emit('unhandledRejection', rejection('real bug'), Promise.resolve());
  assert.equal(outbox().length, 1);
  await cr.flush();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, 'unhandledRejection:TypeError');
  // outside Electron's main process (this test process) install() leaves `process` alone by default
  const before = process.listenerCount('unhandledRejection');
  cr.install(new EventEmitter(), { startupFlushMs: 60000 });
  assert.equal(process.listenerCount('unhandledRejection'), before);
});

test('a hostile reason (throwing getters) never throws out of the handler', () => {
  dl.setConfig({ autoSend: true });
  const evil = {};
  Object.defineProperty(evil, 'message', { get() { throw new Error('nope'); } });
  Object.defineProperty(evil, 'name', { get() { throw new Error('nope'); } });
  assert.doesNotThrow(() => cr.captureRejection(evil));
});
