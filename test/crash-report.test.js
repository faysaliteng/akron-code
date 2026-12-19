'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Opt-in crash reports (roadmap Phase 0.2): electron/crash-report.js. Off by default; when on, a crash
// sends only the error type, the stack cut to Akron's own files, the app version and the OS, at most
// once a day per crash and a few an hour in all, to akroncode.dev/api/crash (here a loopback collector).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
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
  cr._reset({ post: async (p) => { posted.push(p); return { ok: true, status: 200, ref: 'AKR-TEST0001' }; } });
});
const outbox = () => { try { return fs.readdirSync(dl.outboxDir()).filter((n) => n.startsWith('crash-')); } catch (_) { return []; } };

function secretError() {
  const e = new TypeError(`Unexpected token in "my secret prompt" from ${os.homedir()}/clients/acme/plan.md with sk-ant-${'A'.repeat(30)} mail ada@example.com`);
  e.stack = [
    `TypeError: ${e.message}`,
    `    at runAgent (${ROOT}/electron/agent-loop.js:120:7)`,
    `    at async Object.handle (${ROOT}/node_modules/ws/lib/websocket.js:33:1)`,
    `    at userPlugin (${os.homedir()}/clients/acme/plugin/index.js:5:3)`,
    '    at /Applications/Akron Code.app/Contents/Resources/app.asar/electron/main.js:900:3',
    '    at node:internal/process/task_queues:95:5',
  ].join('\n');
  return e;
}

test('a crash report holds the type, Akron\'s own frames, the version and the OS — never the message, paths, keys or emails', () => {
  const p = cr.fromError(secretError(), 'main');
  assert.deepEqual(Object.keys(p).sort(), ['appVersion', 'kind', 'os', 'signature', 'source', 'stack', 'type']);
  assert.equal(p.kind, 'crash');
  assert.equal(p.type, 'TypeError');
  assert.equal(p.os.platform, process.platform);
  assert.match(p.appVersion, /^\d+\.\d+\.\d+/);
  assert.deepEqual(p.stack.split('\n'), [
    'at runAgent (electron/agent-loop.js:120:7)',
    'at async Object.handle (node_modules/ws/…/websocket.js:33:1)',
    'at userPlugin ([path]:5:3)',
    'at electron/main.js:900:3',
    'at node:internal/process/task_queues:95:5',
  ]);
  const all = JSON.stringify(p);
  for (const bad of ['secret prompt', 'acme', 'plan.md', os.homedir(), 'AAAAAAAAAA', 'ada@example.com', 'Unexpected token']) assert.ok(!all.includes(bad), bad);
});

test('error codes are part of the type; odd names and non-errors are safe', () => {
  const e = new Error('open /Users/x/secret'); e.code = 'ENOENT';
  assert.equal(cr.errorType(e), 'Error[ENOENT]');
  const odd = new Error('x'); odd.name = '<img src=x> my secret';
  assert.equal(cr.errorType(odd), 'Error');
  assert.equal(cr.errorType('a thrown string with a secret'), 'NonError');
  assert.equal(cr.fromError('a thrown string').stack, '');
});

test('the same crash on another line or version keeps its signature; another crash gets another', () => {
  const a = cr.signatureOf('TypeError', ['at f (electron/a.js:1:2)', 'at g (electron/b.js:3:4)']);
  const b = cr.signatureOf('TypeError', ['at f (electron/a.js:9:9)', 'at g (electron/b.js:7:1)']);
  const c = cr.signatureOf('RangeError', ['at f (electron/a.js:1:2)', 'at g (electron/b.js:3:4)']);
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^[0-9a-f]{16}$/);
});

test('renderer and helper-process crashes: reason and exit code, no stack', () => {
  const r = cr.fromGone('renderer', { reason: 'crashed', exitCode: 11 });
  assert.equal(r.type, 'render-process-gone:crashed');
  assert.equal(r.source, 'renderer');
  assert.equal(r.exitCode, 11);
  assert.equal(r.stack, '');
  assert.equal(cr.fromGone('child', { type: 'GPU', reason: 'oom', name: '/Users/x' }).type, 'child-process-gone:GPU:oom');
});

test('off by default: a crash is only logged on this computer, nothing is queued or sent', async () => {
  assert.equal(dl.getConfig().autoSend, false);
  assert.equal(cr.enabled(), false);
  const r = cr.captureError(secretError());
  assert.equal(r.queued, false);
  assert.deepEqual(outbox(), []);
  await cr.flush();
  assert.equal(posted.length, 0);
  assert.ok(dl.tail(5).some((e) => e.category === 'crash' && e.event === 'TypeError'), 'still in the local debug log');
});

test('on: queued synchronously, sent once; the same crash is not sent again within a day', async () => {
  dl.setConfig({ autoSend: true });
  assert.equal(cr.captureError(secretError()).queued, true);
  assert.equal(outbox().length, 1, 'written before any network call (the process may be ending)');
  assert.equal(cr.captureError(secretError()).queued, false, 'the same crash in a loop is queued once');
  let out = await cr.flush();
  assert.equal(out.sent, 1);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, 'TypeError');
  assert.deepEqual(outbox(), []);
  // a later run hits the same crash: queued (new process), but not sent again today
  cr._reset({ post: async (p) => { posted.push(p); return { ok: true, status: 200 }; } });
  cr.captureError(secretError());
  out = await cr.flush();
  assert.equal(out.sent, 0);
  assert.equal(posted.length, 1);
  // a day later it is sent again
  const later = () => Date.now() + 25 * 3600 * 1000;
  cr._reset({ post: async (p) => { posted.push(p); return { ok: true, status: 200 }; } });
  cr.captureError(secretError());
  out = await cr.flush({ now: later });
  assert.equal(out.sent, 1);
});

test('at most 6 an hour in all; the rest wait for the next hour', async () => {
  dl.setConfig({ autoSend: true });
  for (let i = 0; i < 9; i++) cr.capture(cr.fromGone('child', { type: 'Utility', reason: `r${i}` }), { flushDelayMs: 60000 });
  const out = await cr.flush();
  assert.equal(out.sent, cr.LIMITS.perHour);
  assert.equal(posted.length, 6);
  assert.equal(outbox().length, 3);
  const next = await cr.flush({ now: () => Date.now() + 61 * 60 * 1000 });
  assert.equal(next.sent, 3);
});

test('offline keeps the report for the next start; a refusal (4xx) drops it', async () => {
  dl.setConfig({ autoSend: true });
  cr._reset({ post: async () => ({ ok: false, status: 0, error: 'offline' }) });
  cr.capture(cr.fromGone('renderer', { reason: 'oom' }), { flushDelayMs: 60000 });
  let out = await cr.flush();
  assert.equal(out.sent, 0);
  assert.equal(outbox().length, 1);
  cr._reset({ post: async () => ({ ok: false, status: 400 }) });
  out = await cr.flush();
  assert.equal(out.skipped, 1);
  assert.deepEqual(outbox(), []);
});

test('turned off while a report waited: it is dropped, never sent later; Network & Privacy blocks it too', async () => {
  dl.setConfig({ autoSend: true });
  cr.capture(cr.fromGone('renderer', { reason: 'crashed' }), { flushDelayMs: 60000 });
  dl.setConfig({ autoSend: false });
  await cr.flush();
  assert.equal(posted.length, 0);
  assert.deepEqual(outbox(), []);
  dl.setConfig({ autoSend: true });
  np._setFeaturesSource(() => ({ localOnly: true }));
  assert.equal(cr.enabled(), false);
  assert.equal(cr.captureError(new Error('x')).queued, false);
});

test('install(): renderer and helper crashes are captured; clean exits and kills are not', async () => {
  dl.setConfig({ autoSend: true });
  const app = new EventEmitter();
  cr.install(app, { startupFlushMs: 60000 });
  app.emit('render-process-gone', {}, {}, { reason: 'clean-exit', exitCode: 0 });
  app.emit('child-process-gone', {}, { type: 'Utility', reason: 'killed' });
  assert.deepEqual(outbox(), []);
  app.emit('render-process-gone', {}, {}, { reason: 'crashed', exitCode: 5 });
  app.emit('child-process-gone', {}, { type: 'GPU', reason: 'launch-failed', exitCode: 1 });
  assert.equal(outbox().length, 2);
  await cr.flush();
  assert.deepEqual(posted.map((p) => p.type).sort(), ['child-process-gone:GPU:launch-failed', 'render-process-gone:crashed']);
});

test('end to end: the default collector is akroncode.dev/api/crash, and a loopback collector receives the scrubbed report', async () => {
  assert.equal(dl.DEFAULT_COLLECTOR, 'https://akroncode.dev/api/crash');
  assert.equal(dl.collectorUrl({ endpointUrl: '' }), process.env.AKRON_CRASH_URL || 'https://akroncode.dev/api/crash');
  assert.equal(dl.collectorUrl({ endpointUrl: 'https://own.example/c' }), 'https://own.example/c');
  const got = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => { got.push({ ua: req.headers['user-agent'], body: JSON.parse(b) }); res.setHeader('content-type', 'application/json'); res.end('{"ok":true,"ref":"AKR-ABCD2345"}'); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    dl.setConfig({ autoSend: true, endpointUrl: `http://127.0.0.1:${srv.address().port}/api/crash` });
    cr._reset();
    cr.captureError(secretError());
    const out = await cr.flush();
    assert.equal(out.sent, 1);
    assert.equal(got.length, 1);
    assert.match(got[0].ua, /^AkronCode\//);
    assert.equal(got[0].body.kind, 'crash');
    assert.ok(!JSON.stringify(got[0].body).includes('secret prompt'));
    assert.equal(dl.isAllowedEndpoint('http://collector.example/x'), false, 'plain http only to loopback');
  } finally { srv.close(); }
});

test('main.js routes uncaught exceptions here and installs the process-gone handlers, within its line budget', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.match(src, /require\('\.\/crash-report'\)\.captureError\(err, 'main'\)/);
  assert.match(src, /require\('\.\/crash-report'\)\.install\(app\)/);
  assert.ok(src.split('\n').length - 1 <= 1598, 'electron/main.js stays at most 1598 lines');
});
