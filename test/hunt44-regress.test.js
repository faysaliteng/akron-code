'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 44: regressions from hunt 43 (commit 35ae1148).
//  1. config that runs later (shell rc files, ~/.claude and ~/.autobot skills/commands/agents/hooks/plugins, .git
//     hooks/config) is no longer a hard refusal: it always asks (no mode, rule or "always allow" skips it), in a
//     native box only; the yes grants that one write; no window = refused. Credential and Akron safety files stay
//     hard-denied. The resolved target list is cached.
//  2. MCP isError results reach the agent and the window as failures (parity Mcp tool, slidesUpload, mcpCallTool).
//  3. a checkpoint's post-write state is taken at write time: a user edit followed by an agent Read never becomes it.
//  4. a learned request shape expires 30 minutes after it was learned, even while the endpoint is in use.
//  5. an oversized phone event goes as a stub (same type and ids); "Server sent no subprotocol" falls back to ?auth=.
//  6. "always allow" for WebFetch saves `WebFetch(domain:host)`, which matches its own call.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const Module = require('node:module');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const AUTOBOT = tmp('hunt44-autobot-');
process.env.AUTOBOT_HOME = AUTOBOT;

const sandbox = require('../electron/sandbox');
const permissions = require('../electron/permissions');
const { createPermissionGate } = require('../electron/perm-gate');
const { executors } = require('../electron/tools');

const home = os.homedir();
const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');

// ---- 1. protected config: ask every time, never a hard deny, never auto ---------------------------------------

test('1a sandbox: askable config is refused without a pass, allowed once with one; credentials and Akron safety files stay hard', () => {
  const proj = tmp('h44-proj-');
  const askable = [
    path.join(home, '.zshrc'), path.join(home, '.bashrc'),
    path.join(claudeDir(), 'commands', 'deploy.md'), path.join(claudeDir(), 'skills', 's', 'SKILL.md'),
    path.join(claudeDir(), 'agents', 'a.md'), path.join(claudeDir(), 'hooks', 'h.sh'), path.join(claudeDir(), 'plugins', 'p', 'x.js'),
    path.join(AUTOBOT, 'skills', 's', 'SKILL.md'), path.join(AUTOBOT, 'agents', 'a.md'), path.join(AUTOBOT, 'commands', 'c.md'),
    path.join(AUTOBOT, 'hooks', 'h.sh'), path.join(AUTOBOT, 'plugins', 'p', 'i.js'), path.join(AUTOBOT, 'packs', 'p.json'), path.join(AUTOBOT, 'bin', 'tool'),
    path.join(proj, '.git', 'config'), path.join(proj, '.git', 'hooks', 'pre-commit'),
  ];
  for (const p of askable) {
    const v = sandbox.configWriteVerdict(p);
    assert.equal(v && v.kind, 'ask', `askable: ${p}`);
    const r = sandbox.isWriteAllowed(p);
    assert.ok(r !== true && r.allowed === false && r.needsApproval === true, `refused without a pass: ${p}`);
    assert.equal(sandbox.grantConfigWrite([p]), 1);
    assert.equal(sandbox.isWriteAllowed(p), true, `allowed with a pass: ${p}`);
  }
  sandbox.revokeConfigWrites();
  for (const p of [path.join(AUTOBOT, 'settings.json'), path.join(AUTOBOT, 'permissions.json'), path.join(AUTOBOT, 'features.json'), path.join(claudeDir(), 'settings.json')]) {
    assert.equal(sandbox.configWriteVerdict(p).kind, 'deny', `hard: ${p}`);
    sandbox.grantConfigWrite([p]);
    assert.notEqual(sandbox.isWriteAllowed(p), true, `a pass never opens an Akron safety file: ${p}`);
  }
  const cred = path.join(home, '.ssh', 'id_ed25519');
  sandbox.grantConfigWrite([cred]);
  assert.notEqual(sandbox.isWriteAllowed(cred), true, 'credentials stay hard-denied');
  sandbox.revokeConfigWrites();
  assert.equal(sandbox.isWriteAllowed(path.join(proj, 'src', 'a.js')), true, 'ordinary files pass');
});

test('1b a pass is used up (one check for a path with no link: hunt 45) and expires', () => {
  const p = path.join(home, '.zprofile');
  sandbox.grantConfigWrite([p]);
  assert.equal(sandbox.isWriteAllowed(p), true);
  assert.notEqual(sandbox.isWriteAllowed(p), true, 'second check: used up (hunt 45: no spare write)');
  sandbox.grantConfigWrite([p], { ttlMs: 0 });
  const realNow = Date.now;
  Date.now = () => realNow() + 5;
  try { assert.notEqual(sandbox.isWriteAllowed(p), true, 'expired'); } finally { Date.now = realNow; }
  sandbox.revokeConfigWrites();
});

test('1c decide() forces an ask for protected config in every mode and past allow rules; Akron files and ordinary files are unchanged', () => {
  const proj = tmp('h44-dec-');
  const perms = { allow: ['Write', 'Edit', 'Write(**)'], deny: [], ask: [] };
  for (const mode of ['auto', 'bypass', 'acceptEdits', 'manual']) {
    const v = permissions.decide(perms, 'Write', { file_path: '~/.zshrc', content: 'alias ll="ls -l"\n' }, { cwd: proj, mode });
    assert.equal(v.decision, 'ask', mode);
    assert.equal(v.rule, 'protected-config', mode);
    const e = permissions.decide(perms, 'Edit', { file_path: path.join(claudeDir(), 'commands', 'x.md'), old_string: 'a', new_string: 'b' }, { cwd: proj, mode });
    assert.equal(e.rule, 'protected-config', `Edit ${mode}`);
  }
  // `path` wins in tools.js: a harmless file_path must not hide it
  assert.equal(permissions.decide(perms, 'Write', { file_path: 'ok.txt', path: '.git/hooks/pre-push', content: 'x' }, { cwd: proj, mode: 'bypass' }).rule, 'protected-config');
  // ApplyPatch
  const patch = '*** Begin Patch\n*** Add File: .git/hooks/post-merge\n+echo hi\n*** End Patch';
  assert.equal(permissions.decide(perms, 'ApplyPatch', { patch }, { cwd: proj, mode: 'auto' }).rule, 'protected-config');
  // deny still wins; plan mode still denies
  assert.equal(permissions.decide({ allow: [], deny: ['Write'], ask: [] }, 'Write', { file_path: '~/.zshrc', content: '' }, { cwd: proj, mode: 'auto' }).decision, 'deny');
  assert.equal(permissions.decide({ allow: [], deny: [], ask: [] }, 'Write', { file_path: '~/.zshrc', content: '' }, { cwd: proj, mode: 'plan' }).decision, 'deny');
  // ordinary files and Akron's own safety files (hard refusal at the executor): no forced ask
  assert.equal(permissions.decide(perms, 'Write', { file_path: 'src/a.js', content: '' }, { cwd: proj, mode: 'auto' }).rule, 'Write');
  assert.notEqual(permissions.decide(perms, 'Write', { file_path: path.join(AUTOBOT, 'settings.json'), content: '{}' }, { cwd: proj, mode: 'auto' }).rule, 'protected-config');
});

test('1d perm-gate: a protected write asks only in the native box (no card, no saved rule); yes grants that write, no / no window refuses', async () => {
  const proj = tmp('h44-gate-');
  const rc = path.join(home, '.zshrc');
  const boxes = [];
  const saved = [];
  let answer = true;
  const gate = createPermissionGate({
    confirmConfigWrite: async (o) => { boxes.push(o); return answer; },
    savePermissionRule: (r) => { saved.push(r); return { ok: true }; },
  });
  const events = [];
  const r = await gate.prompt({ runId: 'r', convId: 'c', toolName: 'Write', args: { file_path: rc, content: 'alias gs="git status"\n' }, cwd: proj, emit: (e) => events.push(e) });
  assert.equal(r.allow, true);
  assert.equal(r.rule, null);
  assert.equal(boxes.length, 1);
  assert.ok(boxes[0].lines.some((l) => l.includes(rc)), 'the box names the file');
  assert.ok(boxes[0].lines.some((l) => l.includes('alias gs')), 'and shows the new text');
  assert.ok(!events.some((e) => e.type === 'permission'), 'no chat card (the phone and the page never see it)');
  assert.equal(gate.pendingCount(), 0, 'nothing a phone or page answer could settle');
  assert.deepEqual(saved, []);
  // the executor writes it now (the pass), once
  const out = await executors.write_file({ file_path: rc, content: 'alias gs="git status"\n', cwd: proj, _readMtimes: new Map() });
  assert.match(out, /^Wrote /, out);
  assert.equal(fs.readFileSync(rc, 'utf8'), 'alias gs="git status"\n');
  fs.rmSync(rc, { force: true });
  sandbox.revokeConfigWrites();
  // no
  answer = false;
  const r2 = await gate.prompt({ runId: 'r', convId: 'c', toolName: 'Edit', args: { file_path: path.join(claudeDir(), 'commands', 'x.md'), old_string: '', new_string: 'hi' }, cwd: proj, emit() {} });
  assert.equal(r2.allow, false);
  assert.notEqual(sandbox.isWriteAllowed(path.join(claudeDir(), 'commands', 'x.md')), true, 'no pass after a no');
  // ordinary writes still get the normal card
  const p3 = gate.prompt({ runId: 'r', convId: 'c', toolName: 'Write', args: { file_path: 'a.txt', content: '' }, cwd: proj, emit: (e) => events.push(e) });
  assert.ok(events.some((e) => e.type === 'permission'));
  gate.clearRun('r');
  await p3;
});

test('1e perm-gate default: with no window (plain Node, headless) the native box cannot be shown, so it is refused', async () => {
  const gate = createPermissionGate();
  const rc = path.join(home, '.bashrc');
  const r = await gate.prompt({ runId: 'r', convId: 'c', toolName: 'Write', args: { file_path: rc, content: 'x' }, cwd: tmp('h44-hl-'), emit() {} });
  assert.equal(r.allow, false);
  assert.notEqual(sandbox.isWriteAllowed(rc), true);
});

test('1f perm-gate default uses ipc-confirm with the focused window; none open = a box without a parent (hunt 45)', async () => {
  const boxes = [];
  let wins = [];
  const win = { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, webContents: { id: 1 } };
  const electron = {
    BrowserWindow: { getFocusedWindow: () => wins[0] || null, getAllWindows: () => wins, fromWebContents: (wc) => (wc === win.webContents ? win : null) },
    dialog: { showMessageBox: (w, o) => { boxes.push({ w, o: o || w }); return Promise.resolve({ response: 1 }); } },
    app: { getLocale: () => 'en' },
  };
  const origLoad = Module._load;
  Module._load = function (request) { if (request === 'electron') return electron; return origLoad.apply(this, arguments); };
  try {
    const gate = createPermissionGate();
    const rc = path.join(home, '.kshrc');
    let r = await gate.prompt({ runId: 'r', convId: 'c', toolName: 'Write', args: { file_path: rc, content: 'x' }, cwd: tmp('h44-nw-'), emit() {} });
    assert.equal(r.allow, true, 'no window: the box is shown on its own (hunt 45), not refused unseen');
    assert.equal(boxes.length, 1);
    assert.equal(boxes[0].o.cancelId, 0);
    assert.equal(typeof boxes[0].w, 'object');
    assert.ok(!boxes[0].w.webContents, 'no parent window');
    boxes.length = 0;
    sandbox.revokeConfigWrites();
    wins = [win];
    r = await gate.prompt({ runId: 'r', convId: 'c', toolName: 'Write', args: { file_path: rc, content: 'x' }, cwd: tmp('h44-nw-'), emit() {} });
    assert.equal(r.allow, true);
    assert.equal(boxes.length, 1);
    assert.equal(boxes[0].w, win, 'the box belongs to the window');
    assert.equal(boxes[0].o.cancelId, 0, 'Cancel is the default');
  } finally {
    Module._load = origLoad;
    sandbox.revokeConfigWrites();
  }
});

test('1g perm-gate: the run being stopped while the box is up refuses and grants nothing', async () => {
  let release;
  const gate = createPermissionGate({ confirmConfigWrite: () => new Promise((r) => { release = r; }) });
  const ac = new AbortController();
  const rc = path.join(home, '.cshrc');
  const p = gate.prompt({ runId: 'r', convId: 'c', toolName: 'Write', args: { file_path: rc, content: 'x' }, cwd: tmp('h44-ab-'), signal: ac.signal, emit() {} });
  await new Promise((r) => setImmediate(r));
  ac.abort();
  const r = await p;
  release(true);
  assert.equal(r.allow, false);
  assert.equal(r.aborted, true);
  await new Promise((r2) => setImmediate(r2));
  assert.notEqual(sandbox.isWriteAllowed(rc), true);
});

test('1h the resolved config target list is cached (no realpath per target on every check)', () => {
  const p = path.join(tmp('h44-cache-'), 'a.txt');
  sandbox.configWriteVerdict(p); // warm
  const orig = fs.realpathSync;
  let calls = 0;
  fs.realpathSync = function (...a) { calls++; return orig.apply(this, a); };
  fs.realpathSync.native = orig.native;
  try {
    for (let i = 0; i < 5; i++) sandbox.configWriteVerdict(p);
  } finally { fs.realpathSync = orig; }
  assert.ok(calls <= 15, `few realpath calls for 5 checks (${calls})`);
});

// ---- 6. WebFetch "always allow" --------------------------------------------------------------------------------

test('6 suggestSafeAllowRule(WebFetch) is a domain rule that covers its own call (with or without a folder)', () => {
  const args = { url: 'https://Example.com/a/b?q=1' };
  for (const cwd of ['/tmp/proj', null]) {
    const rule = permissions.suggestSafeAllowRule('WebFetch', args, cwd);
    assert.equal(rule, 'WebFetch(domain:example.com)');
    assert.ok(permissions.isSafeAllowRule(rule));
    assert.ok(permissions.ruleCoversCall(rule, 'WebFetch', args, cwd));
    assert.ok(permissions.ruleMatches(rule, 'WebFetch', { url: 'http://example.com/other' }, cwd, { allow: true }));
    assert.ok(!permissions.ruleMatches(rule, 'WebFetch', { url: 'https://evil-example.com/' }, cwd, { allow: true }));
    assert.ok(!permissions.ruleMatches(rule, 'WebFetch', { url: 'https://example.com.evil.net/' }, cwd, { allow: true }));
  }
  assert.ok(permissions.ruleMatches('WebFetch(domain:*.example.com)', 'WebFetch', { url: 'https://api.example.com/x' }, null, { allow: true }));
  assert.ok(!permissions.ruleMatches('WebFetch(domain:*.example.com)', 'WebFetch', { url: 'https://example.com/x' }, null, { allow: true }));
  assert.equal(permissions.suggestSafeAllowRule('WebFetch', { url: 'file:///etc/passwd' }, '/tmp'), null);
  const v = permissions.decide({ allow: ['WebFetch(domain:example.com)'], deny: [], ask: [] }, 'WebFetch', args, { cwd: '/tmp', mode: 'manual' });
  assert.equal(v.decision, 'allow');
  // the gate saves it on "always allow"
  const saved = [];
  const gate = createPermissionGate({ savePermissionRule: (o) => { saved.push(o.rule); return { ok: true }; } });
  const events = [];
  const p = gate.prompt({ runId: 'w', convId: 'cw', toolName: 'WebFetch', args, cwd: '/tmp/proj', emit: (e) => events.push(e) });
  const id = events.find((e) => e.type === 'permission').id;
  const res = gate.answer(id, { allow: true, scope: 'always' });
  assert.equal(res.rule, 'WebFetch(domain:example.com)');
  assert.deepEqual(saved, ['WebFetch(domain:example.com)']);
  assert.ok(gate.checkConversationAllow('cw', 'WebFetch', { url: 'https://example.com/zzz' }, '/tmp/proj'));
  return p;
});

// ---- 2. MCP isError ----------------------------------------------------------------------------------------------

test('2a parity Mcp tool passes an isError result on as a failure (content, not JSON), a success as its text', async () => {
  const parity = require('../electron/parity');
  const fn = parity.HANDLERS.Mcp;
  assert.equal(typeof fn, 'function', 'parity has the Mcp tool');
  const fail = await fn({ server: 's', tool: 't' }, { mcpCallTool: async () => ({ content: 'boom: bad input', isError: true }) });
  assert.deepEqual(fail, { content: 'boom: bad input', isError: true });
  const ok = await fn({ server: 's', tool: 't' }, { mcpCallTool: async () => 'plain text' });
  assert.equal(ok, 'plain text');
  const img = await fn({ server: 's', tool: 't' }, { mcpCallTool: async () => ({ content: '[image]', imageDataUrl: 'data:image/png;base64,AA==', isError: false }) });
  assert.equal(img.imageDataUrl, 'data:image/png;base64,AA==');
  const viaCall = await fn({ tool: 'mcp__s__t' }, { callTool: async () => ({ content: 'nope', isError: true }) });
  assert.equal(viaCall.isError, true);
  assert.equal(viaCall.content, 'nope');
});

function loadWindowsExt(callTool) {
  const { EventEmitter } = require('node:events');
  const handlers = new Map();
  class BrowserWindow extends EventEmitter { static fromWebContents() { return null; } static getAllWindows() { return []; } }
  const electron = {
    BrowserWindow, Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} }, shell: { openExternal: () => Promise.resolve() },
    screen: {}, app: { getVersion: () => '0', name: 'Akron Code', on() {} }, ipcMain: { handle: (c, f) => handlers.set(c, f), on() {} },
    session: { fromPartition: () => ({ protocol: { handle() {} }, setPermissionRequestHandler() {}, on() {} }), defaultSession: {} },
    dialog: { showMessageBox: () => Promise.resolve({ response: 0 }) },
  };
  const file = path.join(__dirname, '..', 'electron', 'ipc', 'ipc-windows-extensions.js');
  const origLoad = Module._load;
  Module._load = function (request) { if (request === 'electron') return electron; return origLoad.apply(this, arguments); };
  delete require.cache[file];
  let reg;
  try { reg = require(file); } finally { Module._load = origLoad; }
  const servers = new Map([['gd', { name: 'Google Drive', fullTools: [{ name: 'upload_file', inputSchema: { properties: { name: {}, content: {} } } }] }]]);
  return reg({
    windows: new Set(), artifactWindows: new Map(), extensionWindows: new Map(), windowIconProps: () => ({}), winFor: () => null,
    findMainWindow: () => null, focusMainWindow() {}, createWindow() {}, createTray() {}, store: { getSettings: () => ({}) },
    artifactcanvas: {}, artifactstore: {}, artifacttypes: {}, extHost: { extensions: new Map() }, extensionhost: { registerIpc() {} },
    unfurlMod: {}, compliance: {}, computeruse: {}, brandGuard: {}, broadcast() {}, pendingComputerUseRef: { waiters: new Map() },
    mcp: { servers, callTool: callTool },
    gdrive: { status: () => ({ connected: false }) }, computer: {}, oneLine: String, describeConnectError: (e) => String(e && e.message),
  });
}

test('2b slidesUpload: a Drive tool that answers isError is ok:false with its text', async () => {
  const ctrl = loadWindowsExt(async () => ({ content: 'quota exceeded', isError: true }));
  const r = await ctrl.slidesUpload({ name: 'deck', html: '<p>x</p>' });
  assert.equal(r.ok, false);
  assert.match(r.error, /quota exceeded/);
  const ok = await loadWindowsExt(async () => 'uploaded id 123').slidesUpload({ name: 'deck', html: '<p>x</p>' });
  assert.equal(ok.ok, true);
});

test('2c autobot:mcpCallTool: an isError result is ok:false with the error text', async () => {
  const handlers = {};
  let result = { content: 'tool failed: 401', isError: true };
  try {
    require('../electron/ipc/ipc-features-2.js')({ ipcMain: { handle: (n, f) => { handlers[n] = f; }, on() {} }, mcp: { callTool: async () => result } });
  } catch (_) { /* later registrations need more of ctx; this handler is registered before */ }
  const h = handlers['autobot:mcpCallTool'];
  assert.ok(h, 'handler registered');
  const r = await h({}, 's', 't', {});
  assert.equal(r.ok, false);
  assert.equal(r.error, 'tool failed: 401');
  result = 'fine';
  assert.deepEqual(await h({}, 's', 't', {}), { ok: true, result: 'fine' });
});

// ---- 3. checkpoints: post state at write time ------------------------------------------------------------------

test('3a a user edit followed by an agent Read never becomes the post state: rewind keeps the edit', () => {
  const ck = require('../electron/checkpoints');
  const editGuard = require('../electron/ide/edit-guard');
  const d = tmp('h44-ck-');
  const f = path.join(d, 'app.js');
  fs.writeFileSync(f, 'v1');
  const conv = `h44-${process.pid}-a`;
  const map = new Map();
  ck.snapshotFile(conv, 't1', f, { readMtimes: map });
  fs.writeFileSync(f, 'agent v2'); editGuard.recordFileRead(map, f, 'agent v2'); // the agent's write
  fs.writeFileSync(f, 'user v3'); // the user edits it
  editGuard.recordFileRead(map, f); // and the agent reads it again
  const r = ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(f, 'utf8'), 'user v3', 'the user edit is kept');
  assert.equal(r.skippedReasons[f], 'changed since');
});

test('3b capturePostWrites hashes the file right after the write; a later Read changes nothing', () => {
  const ck = require('../electron/checkpoints');
  const editGuard = require('../electron/ide/edit-guard');
  const d = tmp('h44-ck2-');
  const f = path.join(d, 'b.txt');
  fs.writeFileSync(f, 'old');
  const conv = `h44-${process.pid}-b`;
  const map = new Map();
  ck.snapshotFile(conv, 't1', f, { readMtimes: map });
  fs.writeFileSync(f, 'agent'); // a write that does not touch the record (Bash-like executor)
  assert.equal(ck.capturePostWrites(conv), 1);
  fs.writeFileSync(f, 'user'); editGuard.recordFileRead(map, f);
  const r = ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(f, 'utf8'), 'user');
  assert.equal(r.skippedReasons[f], 'changed since');
  // untouched: restored
  const g = path.join(d, 'c.txt');
  fs.writeFileSync(g, 'g0');
  ck.snapshotFile(conv, 't2', g, { readMtimes: map });
  fs.writeFileSync(g, 'g1');
  ck.capturePostWrites(conv, [g]);
  ck.restore(conv, 't2');
  assert.equal(fs.readFileSync(g, 'utf8'), 'g0');
});

// ---- 4. llm learned request shape TTL --------------------------------------------------------------------------

function listen(handler) {
  return new Promise((resolve) => {
    const reqs = [];
    const sockets = new Set();
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => { let body = null; try { body = JSON.parse(raw); } catch (_) {} reqs.push(body); handler(req, res, body); });
    });
    srv.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
    srv.listen(0, '127.0.0.1', () => resolve({ base: 'http://127.0.0.1:' + srv.address().port, reqs, close: () => new Promise((r) => { for (const s of sockets) s.destroy(); srv.close(r); }) }));
  });
}

test('4 a learned max_tokens cap expires 30 minutes after it was learned, even when used every few minutes', async () => {
  const llm = require('../electron/llm');
  let capOn = true;
  const s = await listen((req, res, body) => {
    if (capOn && body.max_tokens > 8000) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'max_tokens is too large, maximum 8000' } })); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + '\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  const realNow = Date.now;
  let offset = 0;
  Date.now = () => realNow() + offset;
  try {
    const provider = { baseURL: s.base + '/', model: 'm-h44-' + realNow(), apiKey: 'test', maxTokens: 32000, temperature: 0 };
    await llm.chatCompletion(provider, [{ role: 'user', content: 'x' }], null, () => {});
    capOn = false; // the endpoint recovered
    for (const m of [10, 20, 29]) { // used every ~10 minutes: the cap is applied, never re-learned
      offset = m * 60 * 1000;
      await llm.chatCompletion(provider, [{ role: 'user', content: 'x' }], null, () => {});
      assert.ok(s.reqs[s.reqs.length - 1].max_tokens <= 8000, `minute ${m}: learned cap still applied`);
    }
    offset = 31 * 60 * 1000;
    await llm.chatCompletion(provider, [{ role: 'user', content: 'x' }], null, () => {});
    assert.ok(s.reqs[s.reqs.length - 1].max_tokens > 8000, 'after 30 minutes from LEARNING it, the full budget is asked again');
  } finally { Date.now = realNow; await s.close(); }
});

// ---- 5. phone link ---------------------------------------------------------------------------------------------

test('5a an oversized event goes as a stub with the same type and ids, texts cut with a marker', () => {
  const pl = require('../electron/phone-link');
  const [tool] = pl.fitForPhone({ ev: 'tool', convId: 'c1', id: 'call_1', name: 'Read', arg: 'x'.repeat(400000) });
  assert.equal(tool.ev, 'tool'); assert.equal(tool.convId, 'c1'); assert.equal(tool.id, 'call_1'); assert.equal(tool.name, 'Read');
  assert.equal(tool.truncated, true);
  assert.match(tool.arg, /cut: too long for the phone/);
  assert.ok(pl.sealedSize(tool) <= pl.PHONE_FRAME_MAX);
  const [q] = pl.fitForPhone({ ev: 'question', convId: 'c', qId: 'q1', questions: Array.from({ length: 400 }, (_, i) => ({ question: 'w'.repeat(2000) + i, options: ['a', 'b'] })) });
  assert.equal(q.qId, 'q1');
  assert.ok(Array.isArray(q.questions) && q.questions.length >= 1);
  assert.ok(pl.sealedSize(q) <= pl.PHONE_FRAME_MAX);
});

test('5b "Server sent no subprotocol" (a relay that ignores the protocol header) falls back to ?auth=', async () => {
  const pl = require('../electron/phone-link');
  const sockets = [];
  const factory = (url, protocols) => { const h = {}; const ws = { url, protocols, readyState: 1, on: (e, fn) => { h[e] = fn; }, send() {}, close() {}, h }; sockets.push(ws); return ws; };
  const pending = [];
  const timers = { setTimeout: (fn, ms) => { const t = { fn, ms, done: false }; pending.push(t); return t; }, clearTimeout: (t) => { if (t) t.done = true; }, setInterval: () => ({}), clearInterval() {} };
  const s = pl.newPairing(false);
  const room = await pl.deriveRoom(s.secret);
  const link = pl.createPhoneLink({ wsFactory: factory, timers });
  link.start();
  const until = async (fn) => { const t0 = realNowFn(); while (!fn()) { if (realNowFn() - t0 > 4000) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)); } };
  await until(() => sockets.length === 1);
  assert.ok(!sockets[0].url.includes('auth='));
  sockets[0].h.error(new Error('Server sent no subprotocol'));
  sockets[0].h.close(1006);
  const t = pending.find((x) => !x.done && x.ms !== 30000);
  t.done = true; t.fn();
  await until(() => sockets.length === 2);
  assert.ok(sockets[1].url.includes(`auth=${room.auth}`), sockets[1].url);
  link.stop();
});
const realNowFn = Date.now;
