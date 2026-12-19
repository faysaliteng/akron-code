'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Its own data folder: other crash-report tests run at the same time and share the sealed home's outbox.
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-crash-win-'));
process.on('exit', () => { try { require('fs').rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }); } catch (_) {} });
// Window (renderer) errors → opt-in crash reports (1.8.1): the window-side serializer and limits
// (src/utils/rendererErrorReport.js), the error boundary, the narrow preload call, main's validation,
// sender check and rate limit (electron/renderer-errors.js), and crash-report.js with source 'renderer':
// off by default, scrubbed (type and Akron's own frames, never the message), benign ones dropped,
// once per signature, at most 3 an hour.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const EventEmitter = require('events');

const dl = require('../electron/debug-logger');
const cr = require('../electron/crash-report');
const np = require('../electron/net-policy');
const re = require('../electron/renderer-errors');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const esm = () => import(path.join(ROOT, 'src', 'utils', 'rendererErrorReport.js'));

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
const readOutbox = () => outbox().map((n) => JSON.parse(fs.readFileSync(path.join(dl.outboxDir(), n), 'utf8')));

/** A window report as the preload sends it: a production frame inside app.asar and a dev-server frame. */
function winReport({ kind = 'error', name = 'TypeError', message = "Cannot read properties of undefined (reading 'title') in /Users/me/secret-project", fn = 'renderChat', line = 12 } = {}) {
  return {
    kind,
    name,
    message,
    stack: [
      `${name}: ${message}`,
      `    at ${fn} (file:///Applications/Akron%20Code.app/Contents/Resources/app.asar/dist/assets/index-abc123.js:${line}:345)`,
      `    at http://localhost:5173/src/components/chat/ChatView.jsx?t=1712:40:7`,
      '    at https://evil.example/x.js:1:1',
    ].join('\n'),
    componentStack: '',
  };
}

// ---------------------------------------------------------------- main: validation

test('validateReport: only a plain object of short strings with a known kind', () => {
  assert.equal(re.validateReport(null), null);
  assert.equal(re.validateReport('boom'), null);
  assert.equal(re.validateReport([1]), null);
  assert.equal(re.validateReport({ kind: 'weird', name: 'X' }), null, 'unknown kind');
  assert.equal(re.validateReport({ kind: 'error', stack: 42 }), null, 'a non-string field');
  assert.equal(re.validateReport({ kind: 'error', message: { toString() { return 'x'; } } }), null);
  assert.equal(re.validateReport(Object.assign(Object.create({ evil: 1 }), { kind: 'error' })), null, 'not a plain object');
  const many = { kind: 'error' }; for (let i = 0; i < 9; i++) many['k' + i] = 'v';
  assert.equal(re.validateReport(many), null, 'too many keys');
  assert.equal(re.validateReport({ kind: 'error', stack: 'x'.repeat(re.MAX.stack * 2 + 1) }), null, 'far too large');
  const big = re.validateReport({ kind: 'error', message: 'm'.repeat(3000), stack: 's'.repeat(9000) });
  assert.equal(big.message.length, re.MAX.message);
  assert.equal(big.stack.length, re.MAX.stack);
  assert.equal(re.validateReport({ kind: 'boundary', name: 'TypeError' }).name, 'TypeError');
  assert.equal(re.validateReport({ kind: 'error', name: 'bad name; rm -rf' }).name, '', 'a name that is not an identifier is dropped');
  const r = re.validateReport({ kind: 'rejection', name: 'Error', message: 'x', extra: 'ignored' });
  assert.deepEqual(Object.keys(r).sort(), ['componentStack', 'kind', 'message', 'name', 'stack']);
});

test('toErrorLike keeps every frame (and a boundary\'s component frames after them)', () => {
  const e = re.toErrorLike(re.validateReport({ ...winReport({ kind: 'boundary' }), componentStack: '\n    at Panel (http://localhost:5173/src/components/Panel.jsx:3:1)\n    at div' }));
  assert.ok(e instanceof Error);
  assert.equal(e.name, 'TypeError');
  const frames = cr.cleanStack(e.stack);
  assert.deepEqual(frames, [
    'at renderChat (dist/assets/index-abc123.js:12:345)',
    'at src/components/chat/ChatView.jsx:40:7',
    'at [path]:1:1',
    'at Panel (src/components/Panel.jsx:3:1)',
  ]);
});

test('makeLimiter: 20 calls a minute per window, then dropped until the minute passes', () => {
  let t = 1000;
  const allow = re.makeLimiter({ now: () => t });
  for (let i = 0; i < re.PER_MINUTE; i++) assert.equal(allow(1), true);
  assert.equal(allow(1), false);
  assert.equal(allow(2), true, 'another window has its own budget');
  t += 60001;
  assert.equal(allow(1), true);
});

test('fromOwnWindow: only the main frame of an Akron BrowserWindow', () => {
  const mainFrame = {};
  const wc = { id: 3, isDestroyed: () => false, getType: () => 'window', mainFrame };
  const BW = { fromWebContents: (w) => (w === wc ? {} : null) };
  assert.equal(re.fromOwnWindow({ sender: wc, senderFrame: mainFrame }, BW), true);
  assert.equal(re.fromOwnWindow({ sender: wc, senderFrame: {} }, BW), false, 'a sub-frame');
  assert.equal(re.fromOwnWindow({ sender: { ...wc, getType: () => 'webview' }, senderFrame: mainFrame }, BW), false, 'a web view');
  assert.equal(re.fromOwnWindow({ sender: { ...wc, mainFrame } }, BW), false, 'not one of our windows');
  assert.equal(re.fromOwnWindow({ sender: { ...wc, isDestroyed: () => true } }, BW), false);
  assert.equal(re.fromOwnWindow(null, BW), false);
});

// ---------------------------------------------------------------- crash-report with source 'renderer'

test('off by default: a window error is only a local debug-log line, nothing queued or sent', async () => {
  assert.equal(cr.enabled(), false);
  const r = re.handleReport(winReport());
  assert.equal(r.queued, false);
  assert.deepEqual(outbox(), []);
  await cr.flush();
  assert.deepEqual(posted, []);
});

test('on: a window error is queued scrubbed — type, own frames, version, OS; never the message or a folder', async () => {
  dl.setConfig({ autoSend: true });
  const r = re.handleReport(winReport());
  assert.equal(r.queued, true);
  const [p] = readOutbox();
  assert.equal(p.kind, 'crash');
  assert.equal(p.source, 'renderer');
  assert.equal(p.type, 'TypeError');
  assert.equal(p.stack, 'at renderChat (dist/assets/index-abc123.js:12:345)\nat src/components/chat/ChatView.jsx:40:7\nat [path]:1:1');
  const text = JSON.stringify(p);
  for (const leak of ['Cannot read', 'secret-project', '/Users/', 'title', 'evil.example', 'Applications']) assert.ok(!text.includes(leak), `report has no "${leak}"`);
  await cr.flush();
  assert.equal(posted.length, 1);
  assert.equal(posted[0].source, 'renderer');
});

test('dedupe: the same window error is queued once per run and not again within a day', async () => {
  dl.setConfig({ autoSend: true });
  assert.equal(re.handleReport(winReport()).queued, true);
  assert.equal(re.handleReport(winReport()).queued, false, 'same signature in this run');
  await cr.flush();
  cr._reset({ post: async (p) => { posted.push(p); return { ok: true, status: 200 }; } }); // "next start"
  assert.equal(re.handleReport(winReport()).reason, 'duplicate', 'sent within the last day');
});

test('caps: at most 3 window errors an hour, apart from main-process rejections', () => {
  dl.setConfig({ autoSend: true });
  let t = 1_000_000;
  const now = () => t;
  const results = [];
  for (let i = 0; i < 5; i++) results.push(cr.captureError(re.toErrorLike(re.validateReport(winReport({ fn: 'f' + i }))), 'renderer', { now }).queued);
  assert.deepEqual(results, [true, true, true, false, false]);
  // Main-process rejections keep their own hourly budget.
  const mainRej = new TypeError('main thing'); mainRej.stack = `TypeError: main thing\n    at x (${ROOT}/electron/llm.js:1:1)`;
  assert.equal(cr.captureRejection(mainRej, { now }).queued, true);
  t += 60 * 60 * 1000 + 1;
  assert.equal(cr.captureError(re.toErrorLike(re.validateReport(winReport({ fn: 'later' }))), 'renderer', { now }).queued, true, 'a new hour');
});

test('benign window errors and rejections are dropped; a window rejection is typed unhandledRejection', () => {
  dl.setConfig({ autoSend: true });
  assert.equal(re.handleReport({ kind: 'error', name: 'AbortError', message: 'The user aborted a request.', stack: '' }).reason, 'benign');
  assert.equal(re.handleReport({ kind: 'rejection', name: '', message: '', stack: '' }).reason, 'benign', 'reject() with nothing');
  assert.equal(re.handleReport({ kind: 'rejection', name: 'TypeError', message: 'Failed to fetch', stack: '' }).reason, 'benign');
  assert.equal(re.handleReport({ kind: 'error', name: 'Error', message: 'ResizeObserver loop completed with undelivered notifications.', stack: '' }).reason, 'benign');
  const r = re.handleReport(winReport({ kind: 'rejection', name: 'RangeError', message: 'Invalid array length' }));
  assert.equal(r.queued, true);
  const p = readOutbox().find((x) => x.type.startsWith('unhandledRejection'));
  assert.equal(p.type, 'unhandledRejection:RangeError');
  assert.equal(p.source, 'renderer');
  assert.equal(re.handleReport({ kind: 'nope' }).reason, 'invalid');
});

test('register: ipcMain.on listener checks the sender, limits the rate and reaches crash-report', () => {
  const ipcMain = new EventEmitter();
  const calls = [];
  const crash = { captureError: (e, src) => { calls.push(['error', e.name, src]); return { queued: true }; }, captureRejection: (r, o) => { calls.push(['rejection', r && r.name, o.source]); return { queued: true }; } };
  const mainFrame = {};
  const wc = { id: 7, isDestroyed: () => false, getType: () => 'window', mainFrame };
  const BW = { fromWebContents: (w) => (w === wc ? {} : null) };
  re.register({ ipcMain, BrowserWindow: BW, crash });
  ipcMain.emit('autobot:rendererError', { sender: wc, senderFrame: mainFrame }, winReport());
  ipcMain.emit('autobot:rendererError', { sender: wc, senderFrame: mainFrame }, winReport({ kind: 'rejection' }));
  ipcMain.emit('autobot:rendererError', { sender: { ...wc, getType: () => 'webview' }, senderFrame: mainFrame }, winReport());
  ipcMain.emit('autobot:rendererError', { sender: wc, senderFrame: mainFrame }, 'not an object');
  assert.deepEqual(calls, [['error', 'TypeError', 'renderer'], ['rejection', 'TypeError', 'renderer']]);
  for (let i = 0; i < 40; i++) ipcMain.emit('autobot:rendererError', { sender: wc, senderFrame: mainFrame }, winReport({ fn: 'g' + i }));
  // 20 calls in the minute pass the limiter (the bad payload above used one of them); the rest are dropped.
  assert.equal(calls.length, re.PER_MINUTE - 1, 'the rest of the minute is dropped');
});

// ---------------------------------------------------------------- window side

test('window: serializeError gives four short strings; a thrown string keeps only its text', async () => {
  const m = await esm();
  const e = new TypeError('boom'); e.stack = 'TypeError: boom\n    at a (x.js:1:1)';
  assert.deepEqual(m.serializeError(e, 'error'), { kind: 'error', name: 'TypeError', message: 'boom', stack: e.stack, componentStack: '' });
  assert.deepEqual(m.serializeError('just text', 'rejection'), { kind: 'rejection', name: '', message: 'just text', stack: '', componentStack: '' });
  assert.equal(m.serializeError(e, 'bogus').kind, 'error');
  assert.equal(m.serializeError({ name: 'no good!', message: 1 }).name, 'Error');
  const hostile = { get name() { throw new Error('x'); }, get stack() { throw new Error('y'); }, message: 'ok' };
  assert.equal(m.serializeError(hostile).message, 'ok');
  assert.equal(m.serializeError(new Error('x'.repeat(5000))).message.length, 2000);
  assert.equal(m.serializeError(e, 'boundary', '\n    at Panel').componentStack, '\n    at Panel');
});

test('window: the reporter sends each error once, at most 10 a minute and 50 a session', async () => {
  const m = await esm();
  let t = 0;
  const sent = [];
  const report = m.createReporter((r) => sent.push(r), { now: () => t });
  const err = (i) => { const e = new Error('e' + i); e.stack = `Error: e${i}\n    at f${i} (x.js:1:1)`; return e; };
  assert.equal(report(err(0)), true);
  assert.equal(report(err(0)), false, 'same error again');
  for (let i = 1; i < 20; i++) report(err(i));
  assert.equal(sent.length, 10);
  for (let m2 = 0; m2 < 10; m2++) { t += 60001; for (let i = 0; i < 10; i++) report(err(100 + m2 * 10 + i)); }
  assert.equal(sent.length, 50, 'session cap');
  assert.equal(m.createReporter(null)(err(1)), false);
});

test('window: install listens for error and unhandledrejection; load errors and empty rejections are skipped', async () => {
  const m = await esm();
  const listeners = new Map();
  const win = {
    addEventListener: (n, f) => listeners.set(n, [...(listeners.get(n) || []), f]),
    removeEventListener: (n, f) => listeners.set(n, (listeners.get(n) || []).filter((x) => x !== f)),
    emit: (n, ev) => { for (const f of listeners.get(n) || []) f(ev); },
  };
  const got = [];
  const off = m.installRendererErrorReporting(win, (e, kind) => { got.push([kind, e && e.message]); return true; });
  win.emit('error', { error: new Error('script') });
  win.emit('error', { target: {}, error: null }); // a failed <img> load / "Script error."
  win.emit('unhandledrejection', { reason: new Error('async') });
  win.emit('unhandledrejection', { reason: undefined });
  assert.deepEqual(got, [['error', 'script'], ['rejection', 'async']]);
  assert.equal(typeof m.installRendererErrorReporting(win, () => {}), 'function', 'a second install is a no-op');
  off();
  win.emit('error', { error: new Error('after') });
  assert.equal(got.length, 2);
  // No preload call (a plain browser): nothing to install.
  assert.equal(m.getRendererReporter({}), null);
});

test('wired: preload exposes one narrow call; main registers it; the window installs it and an error boundary reports', () => {
  const preload = read('electron', 'preload.js');
  assert.match(preload, /reportRendererError: \(r\) => \{/);
  assert.match(preload, /ipcRenderer\.send\('autobot:rendererError', \{ kind, name: str\(r\.name, 80\), message: str\(r\.message, 2000\), stack: str\(r\.stack, 8000\), componentStack: str\(r\.componentStack, 4000\) \}\)/);
  assert.match(read('electron', 'main.js'), /^require\('\.\/renderer-errors'\)\.register\(\{ ipcMain, BrowserWindow \}\);/m);
  const entry = read('src', 'main.jsx');
  assert.match(entry, /installRendererErrorReporting\(window\)/);
  assert.match(entry, /<ErrorBoundary scope="window"><LicenseGate><App \/><\/LicenseGate><\/ErrorBoundary>/);
  const eb = read('src', 'components', 'common', 'ErrorBoundary.jsx');
  assert.match(eb, /static getDerivedStateFromError/);
  assert.match(eb, /componentDidCatch\(error, info\) \{\s*try \{ \(this\.props\.onReport \|\| reportBoundaryError\)\(error, info\);/);
  assert.match(read('electron', 'crash-report.js'), /if \(source !== 'renderer'\) return capture\(fromError\(err, source\)\);\s*return captureRenderer\(err, \{ now, flushDelayMs \}\);/);
});

test('error boundary: catches a render error, reports it with the component stack, shows Try again', async () => {
  const esbuild = require('esbuild');
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const out = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'components', 'common', 'ErrorBoundary.jsx')],
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
    external: ['react', 'react/jsx-runtime', 'react-dom'], loader: { '.js': 'jsx', '.jsx': 'jsx' }, logLevel: 'silent',
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  const { ErrorBoundary } = mod.exports;
  // getDerivedStateFromError + componentDidCatch, as React calls them.
  const reported = [];
  const b = new ErrorBoundary({ onReport: (e, info) => reported.push([e.message, info.componentStack]), children: null });
  const err = new Error('render broke');
  b.state = ErrorBoundary.getDerivedStateFromError(err);
  b.componentDidCatch(err, { componentStack: '\n    at Panel' });
  assert.deepEqual(reported, [['render broke', '\n    at Panel']]);
  const html = renderToStaticMarkup(b.render());
  assert.match(html, /This panel stopped working/);
  assert.match(html, /Try again/);
  assert.match(html, /role="alert"/);
  const w = new ErrorBoundary({ scope: 'window', children: null });
  w.state = { error: err };
  assert.match(renderToStaticMarkup(w.render()), /Akron Code hit an error[\s\S]*Reload window/);
  const ok = new ErrorBoundary({ children: React.createElement('b', null, 'fine') });
  assert.equal(renderToStaticMarkup(ok.render()), '<b>fine</b>');
  // A reporter that throws never breaks the fallback.
  const bad = new ErrorBoundary({ onReport: () => { throw new Error('x'); } });
  assert.doesNotThrow(() => bad.componentDidCatch(err, {}));
});
