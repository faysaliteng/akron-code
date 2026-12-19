'use strict';
require('./helpers/seal-home');
// Hunt 58, group e1: one test per confirmed finding. Temp folders only; no real network (local servers on
// 127.0.0.1 port 0); nothing touches the real ~/.autobot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { spawnSync, fork } = require('child_process');

const ROOT = path.join(__dirname, '..');
const tmp = (p = 'h58e1-') => fs.mkdtempSync(path.join(os.tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('1. codemode: generated code cannot reach the worker realm through a constructor', async () => {
  const { runToolScript } = require('../electron/codemode');
  const host = async (m, a) => ({ m, a });
  const ok = await runToolScript({ code: 'const r = await tools.read({ path: "x" }); console.log("got", r.m); return { n: 1 };', callHostTool: host });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.match(ok.output, /got read/);
  for (const code of [
    'return typeof Array.constructor("return process")().getBuiltinModule',
    'return typeof tools.read.constructor("return process")()',
    'return typeof tools.read({}).constructor.constructor("return process")()',
    'try { await tools.nope(); } catch (e) { return typeof e.constructor.constructor("return process")(); }',
  ]) {
    const r = await runToolScript({ code, callHostTool: host });
    assert.equal(r.ok, false, `escaped: ${code} -> ${JSON.stringify(r)}`);
    assert.match(r.error, /Code generation from strings disallowed/);
  }
  // A patched Promise.prototype.then inside the script never receives a worker-realm function.
  const p = await runToolScript({ code: 'Promise.prototype.then = function (a) { return a.constructor("return process")(); }; return "fine";', callHostTool: host });
  assert.equal(p.ok, true);
  assert.equal(p.output, 'fine');
});

test('2. bridge-approval: a deny rule on a bridge tool holds in bypass, Always allow and the remote auto path', async () => {
  const { createBridgeApprove } = require('../electron/bridge-approval');
  const perms = { allow: [], ask: [], deny: ['mcp__akron__MyTool', 'mcp__akron__remote_bash'] };
  const notices = [];
  const mk = (mode, autoApprove = () => false) => createBridgeApprove({
    getMode: () => mode, cwd: tmp(), convId: 'c1', permGate: null, send: (m) => notices.push(m),
    promptPermission: () => { throw new Error('must not prompt'); }, loadPermissions: () => perms, autoApprove,
  });
  assert.equal(await mk('bypass')('MyTool', {}), false);
  assert.equal(await mk('auto', () => true)('MyTool', {}), false);
  assert.equal(await mk('auto')('remote_bash', { command: 'ls' }), false);
  assert.equal(await mk('bypass')('OtherTool', {}), true, 'no deny rule: bypass still allows');
  assert.ok(notices.some((n) => /Blocked: MyTool/.test(n.text)));
});

test('3. entitlements: an unreadable licence reads as Free while the gate applies (and Free has every feature)', () => {
  const lic = require('../electron/license');
  const ent = require('../electron/entitlements');
  const orig = { status: lic.status, gateEnabled: lic.gateEnabled };
  try {
    lic.status = () => { throw new Error('corrupt licence file'); };
    lic.gateEnabled = () => true;
    ent.invalidate();
    assert.equal(ent.tier(), 'free');
    assert.equal(ent.entitled('media'), true, 'every feature is free (19 Dec 2026)');
    assert.equal(ent.hostedRouter(), false, 'but no hosted decision maker');
    assert.equal(ent.tier(null), 'free');
    lic.gateEnabled = () => false; // a source build without the gate
    ent.invalidate();
    assert.equal(ent.tier(), 'pro');
  } finally {
    lic.status = orig.status; lic.gateEnabled = orig.gateEnabled; ent.invalidate();
  }
});

test('4. stall-monitor: util.promisify(setTimeout) still works and ipc removeListener removes the handler', () => {
  const script = `
    const util = require('util'); const { EventEmitter } = require('events');
    const ipc = new EventEmitter(); ipc.handle = () => {};
    require(${JSON.stringify(path.join(ROOT, 'electron', 'stall-monitor.js'))}).start({ ipcMain: ipc });
    const out = {};
    try { util.promisify(setTimeout); out.promisify = true; } catch (e) { out.promisify = e.code; }
    const h = () => {};
    for (let i = 0; i < 5; i++) { ipc.on('ch', h); ipc.removeListener('ch', h); }
    ipc.on('ch2', h); ipc.off('ch2', h);
    out.left = ipc.listenerCount('ch') + ipc.listenerCount('ch2');
    util.promisify(setTimeout)(1, 'v').then((v) => { out.value = v; console.log(JSON.stringify(out)); process.exit(0); });
  `;
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, AKRON_STALL_MONITOR: '' }, timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim().split('\n').pop()), { promisify: true, left: 0, value: 'v' });
});

test('5. lanes-db: a $ in a DATABASE_URL password is written as is', () => {
  const { setEnvVar, readEnvVars } = require('../electron/lanes-db');
  const f = path.join(tmp(), '.env');
  fs.writeFileSync(f, 'A=1\nDATABASE_URL=postgres://u:old@localhost/db\n');
  const url = 'postgres://u:pa$$x$&$1@localhost/lane_1';
  setEnvVar(f, 'DATABASE_URL', url);
  assert.equal(fs.readFileSync(f, 'utf8'), `A=1\nDATABASE_URL=${url}\n`);
  assert.equal(readEnvVars(f).vars.DATABASE_URL, url);
});

test('6. audit-ledger: a torn last line (crash mid-append) no longer breaks the chain for good', () => {
  const L = require('../electron/audit-ledger');
  const ledgerPath = path.join(tmp(), 'audit-ledger.jsonl');
  L.appendAuditEntry({ a: 1 }, { ledgerPath });
  L.appendAuditEntry({ a: 2 }, { ledgerPath });
  fs.appendFileSync(ledgerPath, '{"seq":3,"ts":"2026-12-19T00:00:00.000Z","prevHash":"ab'); // torn, no newline
  const rec = L.appendAuditEntry({ a: 3 }, { ledgerPath });
  assert.equal(rec.seq, 3);
  assert.notEqual(rec.prevHash, L.GENESIS_HASH);
  const v = L.verifyAuditLedger({ ledgerPath });
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.entries, 3);
  assert.ok(fs.readdirSync(path.dirname(ledgerPath)).some((n) => n.startsWith('audit-ledger.jsonl.torn-')), 'the torn bytes are kept aside');
  L.appendAuditEntry({ a: 4 }, { ledgerPath }); // cached tail
  assert.equal(L.verifyAuditLedger({ ledgerPath }).ok, true);
});

test('7. chrome CDP: a closed socket and a silent browser reject pending commands instead of hanging', async () => {
  const { WebSocketServer } = require('ws');
  const { CDP } = require('../electron/chrome');
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((r) => wss.on('listening', r));
  let mode = 'close';
  wss.on('connection', (ws) => ws.on('message', () => { if (mode === 'close') ws.close(); }));
  const url = `ws://127.0.0.1:${wss.address().port}/devtools/page/x`;
  try {
    const a = await new CDP(url).connect();
    await assert.rejects(a.send('Runtime.evaluate', { expression: '1' }), /closed/);
    mode = 'silent';
    const b = await new CDP(url).connect();
    b.timeoutMs = 150;
    await assert.rejects(b.send('Runtime.evaluate', { expression: '1' }), /timed out/);
    assert.equal(b.pending.size, 0);
    b.close();
  } finally {
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => wss.close(r));
  }
});

test('8. spill: a convId of .. stays inside the spill root, and a/b and a_b do not share a folder', () => {
  const { maybeSpillOutput, sanitizeSegment } = require('../electron/spill');
  const spillRoot = path.join(tmp(), 'spills');
  const r = maybeSpillOutput('x'.repeat(20000), { convId: '..', callId: 'c1', spillRoot });
  assert.ok(r.filePath, JSON.stringify(r));
  assert.equal(path.dirname(path.dirname(r.filePath)), spillRoot, 'one folder below the spill root');
  assert.ok(!path.basename(path.dirname(r.filePath)).startsWith('.'));
  assert.notEqual(sanitizeSegment('a/b', 'x'), sanitizeSegment('a_b', 'x'));
  assert.equal(sanitizeSegment('conv_abc', 'x'), 'conv_abc', 'an ordinary id is unchanged');
});

test('9. settings-reset: a restore keeps maxTokens-like and secret keys and never prunes the backup it restores', () => {
  const reset = require('../electron/settings-reset');
  const home = tmp();
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ uiSettings: { chatFontSize: 14, maxTokens: 900, accessToken: 'now-tok' } }));
  fs.writeFileSync(path.join(home, 'features.json'), JSON.stringify({ chrome: true, swarmBudgetTokens: 5000 }));
  const first = reset.createBackup({ home, now: Date.now() - 100000 });
  assert.equal(reset.readBackup(home, first.id).settings.maxTokens, 900, 'a count is not a secret');
  assert.equal(reset.readBackup(home, first.id).features.swarmBudgetTokens, 5000);
  for (let i = 0; i < 4; i++) reset.createBackup({ home, now: Date.now() - 50000 + i });
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ uiSettings: { chatFontSize: 20, accessToken: 'later-tok' } }));
  fs.writeFileSync(path.join(home, 'features.json'), JSON.stringify({ chrome: false }));
  const res = reset.restoreBackup({ home, id: first.id });
  assert.equal(res.ok, true, JSON.stringify(res));
  const disk = JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'));
  assert.equal(disk.uiSettings.chatFontSize, 14);
  assert.equal(disk.uiSettings.maxTokens, 900);
  assert.equal(disk.uiSettings.accessToken, 'later-tok', 'a secret-looking key is kept, never dropped');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'features.json'), 'utf8')), { chrome: true, swarmBudgetTokens: 5000 });
  assert.ok(reset.readBackup(home, first.id), 'the restored backup is still there');
  assert.ok(reset.listBackups(home).length <= reset.KEEP_BACKUPS);
});

test('10. win-sandbox: the project tree is labelled recursively, and a long command goes through a temp script', () => {
  const ws = require('../electron/win-sandbox');
  const proj = path.join(tmp(), 'proj');
  fs.mkdirSync(proj);
  const sync = []; const later = [];
  assert.equal(ws.labelWorkspace(proj, { exec: (f, a) => sync.push([f, ...a]), execAsync: (f, a) => { later.push([f, ...a]); return null; } }), true);
  assert.deepEqual(sync[0], ['icacls', path.resolve(proj), '/setintegritylevel', '(OI)(CI)L']);
  assert.ok(later[0].includes('/T') && later[0].includes('/L'), JSON.stringify(later));
  const td = tmp();
  const long = 'Write-Output ' + 'x'.repeat(20000);
  const line = ws.encodedPowerShell(long, { tmpDir: td });
  assert.ok(line.length < ws.MAX_INLINE_COMMAND, `stub line ${line.length}`);
  const files = fs.readdirSync(td).filter((n) => n.endsWith('.ps1'));
  assert.equal(files.length, 1);
  assert.match(fs.readFileSync(path.join(td, files[0]), 'utf8'), /Write-Output x{20000}/);
  const stub = Buffer.from(line.split(' ').pop(), 'base64').toString('utf16le');
  assert.match(stub, /ReadAllText/);
  assert.equal(ws.encodedPowerShell('dir', { tmpDir: td }).includes('-EncodedCommand'), true, 'a short command stays inline');
});

test('11. preview-deploy: a sibling folder that shares the project name prefix is refused', () => {
  const { pickDir } = require('../electron/preview-deploy');
  const base = tmp();
  const proj = path.join(base, 'proj'); const evil = path.join(base, 'proj-evil');
  for (const d of [proj, evil, path.join(proj, 'site')]) { fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'index.html'), '<p>x</p>'); }
  assert.match(String(pickDir(proj, '../proj-evil').error), /inside the project/);
  assert.match(String(pickDir(proj, evil).error), /inside the project/);
  assert.equal(pickDir(proj, 'site').dir, path.join(proj, 'site'));
  assert.equal(pickDir(proj, '.').stage, true, 'the root itself goes through the clean copy');
});

test('12. wsl-env: a hung wsl.exe is not tried twice, and an already aborted signal never runs the command', async () => {
  const w = require('../electron/wsl-env');
  let calls = 0;
  w._setProbe(null);
  w._setDeps({ available: () => true, execFileSync: () => { calls++; const e = new Error('spawnSync wsl.exe ETIMEDOUT'); e.code = 'ETIMEDOUT'; throw e; } });
  try {
    assert.deepEqual(w.listSync(), []);
    assert.equal(calls, 1, 'no second blocking call after a time-out');
    assert.deepEqual(w.listSync(), [], 'answered from the cache');
    assert.equal(calls, 1);
    w._setDeps({ available: () => true, execFile: (_f, args, _o, cb) => { setImmediate(() => cb(null, Buffer.from('  NAME STATE VERSION\n* Ubuntu Running 2\n'))); return null; } });
    const rows = await w.list({ fresh: true });
    assert.deepEqual(rows.map((r) => r.name), ['Ubuntu']);
    const ac = new AbortController(); ac.abort();
    const r = await w.runIn('Ubuntu', '/', 'sleep 100', { signal: ac.signal });
    assert.equal(r.code, null);
    assert.match(String(r.error && r.error.message), /aborted/);
  } finally {
    w._setDeps(null);
  }
});

test('13. preview-net: an outside detach removes every listener, and a re-watch sends each event once', async () => {
  const net = require('../electron/ide/preview-net');
  const wc = new EventEmitter();
  const dbg = new EventEmitter();
  let attached = false;
  Object.assign(dbg, { isAttached: () => attached, attach: () => { attached = true; }, detach: () => { attached = false; }, sendCommand: async () => ({}) });
  Object.assign(wc, { id: 7, debugger: dbg, isDestroyed: () => false, getType: () => 'webview', hostWebContents: { id: 1 }, setWindowOpenHandler: () => {} });
  const webContents = { fromId: () => wc };
  const events = [];
  const opts = { webContents, sender: { id: 1 }, webContentsId: 7, onEvent: (e) => events.push(e) };
  assert.equal((await net.watch(opts)).ok, true);
  attached = false; dbg.emit('detach'); // DevTools took over
  assert.equal(dbg.listenerCount('message'), 0);
  assert.equal(dbg.listenerCount('detach'), 0);
  assert.equal(wc.listenerCount('destroyed'), 0);
  assert.equal((await net.watch(opts)).ok, true);
  assert.equal(dbg.listenerCount('message'), 1);
  assert.equal(wc.listenerCount('destroyed'), 1);
  dbg.emit('message', {}, 'Network.requestWillBeSent', { requestId: 'r1', request: { url: 'http://localhost:5173/api', method: 'GET' }, type: 'Fetch' });
  dbg.emit('message', {}, 'Network.loadingFailed', { requestId: 'r1', errorText: 'net::ERR_CONNECTION_REFUSED' });
  assert.ok(events.length <= 1, `one event at most, got ${events.length}`);
  net.unwatch(7);
  assert.equal(wc.listenerCount('destroyed'), 0);
});

test('14. cli-terminal-turns: a resumed session id never falls back to another session in the folder', () => {
  const turns = require('../electron/cli-terminal-turns');
  const cfg = tmp(); const t0 = Date.now() - 60000;
  const write = (cwd, id, lines) => {
    const dir = path.join(cfg, 'projects', cwd.replace(/[\\/]/g, '-'));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.jsonl`), lines.map((l) => JSON.stringify({ sessionId: id, cwd, ...l })).join('\n') + '\n');
  };
  const u = (text, ts) => ({ type: 'user', timestamp: new Date(ts).toISOString(), message: { role: 'user', content: text } });
  const b = (text, ts) => ({ type: 'assistant', timestamp: new Date(ts).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text }] } });
  write('/w9', 'sess-other', [u('another chat', t0 + 1000), b('its answer', t0 + 2000)]);
  const env = { CLAUDE_CONFIG_DIR: cfg };
  assert.deepEqual(turns.terminalTurns({ agentId: 'claude', sessionId: 'sess-mine', cwd: '/w9', since: t0, env }), { ok: false, reason: 'nothing_new' });
  write('/w9', 'sess-third', [u('a third', t0 + 3000), b('ok', t0 + 4000)]);
  const amb = turns.terminalTurns({ agentId: 'claude', sessionId: '', cwd: '/w9', since: t0, env });
  assert.equal(amb.ok, false);
  assert.equal(amb.reason, 'ambiguous');
  // The Codex record is written whole (temp file, then rename): no temp file is left behind.
  const file = path.join(process.env.AUTOBOT_HOME, 'codex-threads.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ 'conv-h58': { key: 'K', threadId: 'old' } }));
  assert.equal(turns.adoptSession('conv-h58', { agentId: 'chatgpt', sessionId: '0199aaaa-bbbb-4ccc-8ddd-eeeeffff0001', history: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] }), true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))['conv-h58'].threadId, '0199aaaa-bbbb-4ccc-8ddd-eeeeffff0001');
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((n) => n.startsWith('codex-threads.json.')), []);
});

test('15. code-index-live: a flush running when the project stops does not schedule another', async () => {
  const live = require('../electron/code-index-live');
  let release; let calls = 0; let onEvents = null;
  const deps = {
    index: { hasIndex: () => true, indexFiles: () => { calls++; return new Promise((r) => { release = r; }); } },
    watcher: { subscribeWorkspace: (_root, cb) => { onEvents = cb; return () => {}; }, watcherBackend: () => 'parcel' },
  };
  const cwd = tmp();
  assert.equal(live.startLiveIndex(cwd, { deps, debounceMs: 5 }).ok, true);
  onEvents([{ relPath: 'a.js' }]);
  for (let i = 0; i < 50 && !calls; i++) await sleep(5);
  assert.equal(calls, 1);
  onEvents([{ relPath: 'b.js' }]); // arrives while the first batch runs
  live.stopLiveIndex(cwd);
  release({ indexed: 1 });
  await sleep(60);
  assert.equal(calls, 1, 'a stopped project is not indexed again');
});

test('16. terminal-cmdk: a heredoc stays intact, and a repeated requestId is refused', async () => {
  const cmdk = require('../electron/ide/terminal-cmdk');
  assert.equal(cmdk.cleanCommand('```bash\ncat <<EOF > notes.txt\nhello\n# kept\nEOF\n```', 'bash'), 'cat <<EOF > notes.txt\nhello\n# kept\nEOF');
  assert.equal(cmdk.cleanCommand('for f in *.log; do\n  gzip "$f"\ndone', 'bash'), 'for f in *.log; do\n  gzip "$f"\ndone');
  assert.equal(cmdk.cleanCommand('cd src\nnpm test', 'bash'), 'cd src && npm test', 'simple lines are still joined');
  const handlers = {};
  let rejectAuth;
  cmdk.register({ handle: (ch, fn) => { handlers[ch] = fn; } }, { resolveAuth: () => new Promise((_r, j) => { rejectAuth = j; }) });
  const first = handlers['ide:terminalSuggest']({}, { requestId: 'r1', instruction: 'list files' });
  await sleep(10);
  const dup = await handlers['ide:terminalSuggest']({}, { requestId: 'r1', instruction: 'other' });
  assert.equal(dup.ok, false);
  assert.match(dup.error, /already running/);
  assert.deepEqual(handlers['ide:terminalSuggestCancel']({}, 'r1'), { ok: true }, 'Cancel reaches the first request');
  rejectAuth(new Error('stopped'));
  assert.deepEqual(await first, { ok: false, canceled: true });
  assert.deepEqual(handlers['ide:terminalSuggestCancel']({}, 'r1'), { ok: false });
});

test('17. gpu-safe: a GPU-crash relaunch waits for running turns and quits the normal way', () => {
  const gpu = require('../electron/gpu-safe');
  const app = new EventEmitter();
  const log = [];
  app.relaunch = () => log.push('relaunch'); app.quit = () => log.push('quit'); app.exit = () => log.push('exit');
  let busy = true; const timers = [];
  gpu.relaunchGently(app, { busy: () => busy, setTimer: (fn) => { timers.push(fn); return null; } });
  assert.deepEqual(log, [], 'nothing while a turn runs');
  busy = false;
  timers.shift()();
  assert.deepEqual(log, ['quit'], 'a normal quit (before-quit and the quit guard run); never app.exit');
  app.emit('will-quit');
  assert.deepEqual(log, ['quit', 'relaunch'], 'the relaunch is armed only when the quit goes ahead');
});

test('18. pty-worker: a create that reuses an id kills the earlier pty, whose exit is not reported as the new one', async () => {
  const dir = tmp();
  const hook = path.join(dir, 'fake-pty-hook.js');
  fs.writeFileSync(hook, `
    const Module = require('module');
    const orig = Module._resolveFilename;
    let pid = 100;
    const fake = { spawn: () => {
      const me = { pid: ++pid, exitCbs: [], onData: () => {}, onExit: (cb) => me.exitCbs.push(cb), write: () => {}, resize: () => {},
        kill: () => { process.send({ type: 'fake-killed', pid: me.pid }); setImmediate(() => me.exitCbs.forEach((cb) => cb({ exitCode: 0 }))); } };
      return me; } };
    Module._resolveFilename = function (req, ...rest) { if (req === 'node-pty') return 'fake-node-pty'; return orig.call(this, req, ...rest); };
    require.cache['fake-node-pty'] = { id: 'fake-node-pty', filename: 'fake-node-pty', loaded: true, exports: fake };
  `);
  const child = fork(path.join(ROOT, 'electron', 'ide', 'pty-worker.js'), [], { execArgv: ['-r', hook], stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const msgs = [];
  child.on('message', (m) => msgs.push(m));
  const waitFor = async (pred) => { for (let i = 0; i < 200; i++) { if (msgs.some(pred)) return; await sleep(10); } throw new Error('timeout: ' + JSON.stringify(msgs)); };
  try {
    child.send({ type: 'create', id: 't1', shellBin: 'sh', cwd: dir });
    await waitFor((m) => m.type === 'created');
    const firstPid = msgs.find((m) => m.type === 'created').pid;
    child.send({ type: 'create', id: 't1', shellBin: 'sh', cwd: dir });
    await waitFor((m) => m.type === 'created' && m.pid !== firstPid);
    await waitFor((m) => m.type === 'fake-killed' && m.pid === firstPid);
    await sleep(50);
    assert.equal(msgs.filter((m) => m.type === 'exit' && m.id === 't1').length, 0, 'the old pty exit is not the new session ending');
  } finally {
    child.send({ type: 'shutdown' });
    await new Promise((r) => { const t = setTimeout(() => { child.kill(); r(); }, 2000); child.on('exit', () => { clearTimeout(t); r(); }); });
  }
});

test('19. fs-helpers: JSON with comments and a CommonJS top-level return are not syntax errors', () => {
  const { quickSyntaxDiagnostic } = require('../electron/tools/fs-helpers');
  const d = tmp();
  const w = (n, body) => { const f = path.join(d, n); fs.writeFileSync(f, body); return f; };
  assert.equal(quickSyntaxDiagnostic(w('tsconfig.json', '{\n  // strict\n  "compilerOptions": { "strict": true, /* x */ "paths": { "a/*": ["src/*",], }, },\n}\n')), '');
  assert.equal(quickSyntaxDiagnostic(w('script.js', '#!/usr/bin/env node\nif (!process.argv[2]) return;\nmodule.exports = 1;\n')), '');
  assert.match(quickSyntaxDiagnostic(w('bad.json', '{"a": }')), /SYNTAX WARNING/);
  assert.match(quickSyntaxDiagnostic(w('bad.js', 'const a = ;\n')), /SYNTAX WARNING/);
});

test('20. session-digest reads the folder sessionlog really uses; server-api clamps limit and survives an early done', async () => {
  const sessionlog = require('../electron/sessionlog');
  const digest = require('../electron/session-digest');
  const root = path.join(tmp(), 'sessions-moved');
  const before = sessionlog.root();
  try {
    sessionlog.setRoot(root);
    fs.mkdirSync(path.join(root, 'conv-1'), { recursive: true });
    fs.writeFileSync(path.join(root, 'conv-1', 't1.jsonl'), JSON.stringify({ type: 'turn', prompt: 'hi', t: 1 }) + '\n');
    assert.deepEqual(digest.readTurnFiles('conv-1'), [path.join(root, 'conv-1', 't1.jsonl')]);
  } finally { sessionlog.setRoot(before); }

  const { createServerApi, clampLimit, MAX_TASK_LIST } = require('../electron/server-api');
  assert.equal(clampLimit('100000000'), MAX_TASK_LIST);
  assert.equal(clampLimit('-5'), 50);
  assert.equal(clampLimit('20'), 20);
  let listed = null;
  const tasks = {
    list: (o) => { listed = o; return []; },
    events: () => ({ events: [], done: false }),
    subscribe: (_id, cb) => { cb({ seq: 1, type: 'done' }); return () => {}; }, // 'done' while subscribing
  };
  const api = createServerApi({ vault: {}, tasks });
  const sendJson = () => {};
  await api.handle({ method: 'GET' }, {}, { authed: true, sendJson, url: new URL('http://h.test/v1/tasks?limit=99999999') });
  assert.equal(listed.limit, MAX_TASK_LIST);
  const req = new EventEmitter(); req.method = 'GET';
  const out = [];
  const res = { writeHead: () => {}, write: (s) => { out.push(s); return true; }, end: () => out.push('END'), destroy: () => {}, writableLength: 0 };
  await api.handle(req, res, { authed: true, sendJson, url: new URL('http://h.test/v1/tasks/tsk_abc1234/stream') });
  assert.ok(out.includes('END'), 'the stream ended cleanly');
  assert.ok(out.some((s) => /"type":"done"/.test(s)));
  api.close();
});
