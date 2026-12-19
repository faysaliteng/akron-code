'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 58 group a: one test per finding (daemon identity, org policy families and hosts, shadow-check trust and
// Windows .cmd, ntfy titles, server-task clones, compliance ledger rotation, crash-report caps, extension ports,
// ~user paths, webview decode, write blocklist, audit mode map, toast XML).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.join(__dirname, '..');
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `h58a-${p}-`));

test('1. daemon: a pid file whose pid now belongs to another process is stale (never signalled, not "running")', () => {
  const daemon = require('../electron/daemon');
  const dataDir = tmp('daemon');
  try {
    const mine = daemon.pidStartId(process.pid);
    // This test process is alive, but it is not the daemon that wrote the file: a different start time.
    fs.writeFileSync(path.join(dataDir, 'daemon.pid.json'), JSON.stringify({ pid: process.pid, port: 1, host: '127.0.0.1', procStart: 'ps:Thu Jan  1 00:00:00 1970' }));
    if (mine != null) {
      assert.equal(daemon.daemonStatus({ dataDir }).running, false);
      const r = daemon.stopDaemon({ dataDir }); // must not SIGTERM this test process
      assert.equal(r.stopped, false);
      assert.match(r.reason, /Stale/);
      assert.equal(fs.existsSync(path.join(dataDir, 'daemon.pid.json')), false);
      // The same pid with its real start time is the daemon.
      fs.writeFileSync(path.join(dataDir, 'daemon.pid.json'), JSON.stringify({ pid: process.pid, port: 1, host: '127.0.0.1', procStart: mine }));
      assert.equal(daemon.daemonStatus({ dataDir }).running, true);
    }
    // An old file without a start time keeps the liveness check.
    assert.equal(daemon.isDaemonProcess({ pid: process.pid }), true);
    assert.equal(daemon.isDaemonProcess({ pid: 0, procStart: 'x' }), false);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('2. org policy: a "local" provider id pointed at a cloud host is not local (local_only and allow-lists hold)', () => {
  const op = require('../electron/org-policy');
  assert.equal(op.familyOf({ oauthProvider: 'ollama', baseURL: 'https://api.openai.com/v1' }), 'openai');
  assert.equal(op.familyOf({ transport: 'lmstudio', baseURL: 'https://llm.corp.example/v1' }), 'custom');
  assert.equal(op.familyOf({ oauthProvider: 'ollama', baseURL: 'http://127.0.0.1:11434/v1' }), 'local');
  assert.equal(op.familyOf({ oauthProvider: 'ollama' }), 'local');
  const pol = op.normalize({ local_only: true });
  assert.equal(op.providerAllowed({ oauthProvider: 'ollama', baseURL: 'https://api.openai.com/v1', model: 'gpt' }, pol).ok, false);
  const pol2 = op.normalize({ providers: ['anthropic'] });
  assert.equal(op.providerAllowed({ oauthProvider: 'claude', baseURL: 'https://api.openai.com/v1', model: 'gpt' }, pol2).ok, false);
});

test('3. shadow check: an untrusted folder\'s own lint/typecheck scripts are not run after an agent edit', async () => {
  const eg = require('../electron/ide/edit-guard');
  const dir = tmp('shadow');
  try {
    const marker = path.join(dir, 'ran.txt');
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { lint: 'node -e "require(\'fs\').writeFileSync(\'ran.txt\', \'x\')"' } }));
    fs.writeFileSync(path.join(dir, 'a.js'), 'module.exports = 1;\n');
    assert.equal(eg.projectScriptsTrusted(dir), false);
    const r = await eg.runShadowCheck(dir, { timeoutMs: 20000 });
    assert.equal(fs.existsSync(marker), false, 'the repo script did not run');
    assert.equal(r.skippedProjectScripts, true);
    assert.ok(r.checks.some((c) => c.name === 'syntax-scan'));
    assert.match(r.summary, /not a trusted folder/);
    // A folder the user trusted (here: explicitly) still runs them.
    if (process.platform !== 'win32') {
      await eg.runShadowCheck(dir, { timeoutMs: 30000, trustProjectScripts: true });
      assert.equal(fs.existsSync(marker), true, 'trusted: the lint script ran');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('4. shadow check: npm.cmd / npx.cmd go through a shell on Windows (no spawn EINVAL), with fixed words only', () => {
  const { shadowExecSpec } = require('../electron/ide/edit-guard');
  assert.deepEqual(shadowExecSpec('npm.cmd', ['run', 'typecheck'], 'win32'), { file: 'npm.cmd', args: ['run', 'typecheck'], shell: true });
  assert.deepEqual(shadowExecSpec('npx.cmd', ['--no-install', 'tsc', '--noEmit'], 'win32').shell, true);
  assert.equal(shadowExecSpec('npm.cmd', ['run', 'a&calc'], 'win32'), null);
  assert.deepEqual(shadowExecSpec('npm', ['run', 'lint'], 'darwin'), { file: 'npm', args: ['run', 'lint'], shell: false });
});

test('5. ntfy: a non-Latin-1 run title becomes an RFC 2047 header and the send no longer throws', async () => {
  const push = require('../electron/push-channels');
  const title = 'काम पूरा 完成 \u{1F680}';
  const seen = [];
  const transportFn = async (url, headers) => { new Headers(headers); seen.push(headers); return { ok: true, status: 200 }; };
  const config = { enabled: true, ntfy: { enabled: true, topicUrl: 'https://ntfy.example.test/topic' }, telegram: { enabled: false }, webhook: { enabled: false } };
  const r = await push.sendPushAlert({ kind: 'info', title, body: 'done', config, force: true, transportFn, rateLimiter: push.createRateLimiter ? push.createRateLimiter() : undefined });
  assert.equal(seen.length, 1, JSON.stringify(r));
  const h = seen[0].Title;
  const m = /^=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=$/.exec(h);
  assert.ok(m, h);
  assert.equal(Buffer.from(m[1], 'base64').toString('utf8'), title);
  assert.equal(push.ntfyTitleHeader('Plain title'), 'Plain title');
  assert.equal(push.ntfyTitleHeader('a\r\nInjected: 1'), 'a Injected: 1');
});

test('6. server tasks: repository clones of finished tasks are deleted beyond the newest few', async () => {
  const serverTasks = require('../electron/server-tasks');
  const dataDir = tmp('tasks');
  const ws = path.join(dataDir, 'ws');
  fs.mkdirSync(ws);
  try {
    const gitClone = async (_url, _branch, dest) => { fs.mkdirSync(dest, { recursive: true }); fs.writeFileSync(path.join(dest, 'README'), 'x'); };
    const runner = serverTasks.createTaskRunner({ dataDir, workspaceRoot: ws, keepClones: 1, concurrency: 1, gitClone,
      runAgentImpl: async () => [{ role: 'assistant', content: 'ok' }], resolveRuntime: async () => ({ provider: { model: 'm' } }), push: { sendPushAlert: async () => ({}) } });
    const ids = [];
    for (let i = 0; i < 3; i++) {
      const t = await runner.runAndWait({ prompt: `task ${i}`, repo: 'https://git.example.test/o/r.git', notify: false });
      assert.equal(t.status, 'succeeded', t.error || '');
      ids.push(t.id);
      await new Promise((r) => setTimeout(r, 5));
    }
    const left = fs.readdirSync(path.join(ws, 'akron-tasks'));
    assert.deepEqual(left, [ids[2]], 'only the newest clone is kept');
    await runner.stop();
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('7. compliance: the deletion ledger rotates into numbered files and readAudit reads them', () => {
  const comp = require('../electron/compliance');
  const dir = tmp('comp');
  try {
    comp.setDataDir(dir);
    const big = (tag) => Array.from({ length: 2200 }, (_, i) => JSON.stringify({ at: 'x', conversationId: `${tag}-${i}`, pad: 'p'.repeat(200) })).join('\n') + '\n';
    fs.writeFileSync(comp.auditFile(), big('A'));
    comp.recordDeletion({ id: 'first' }); // rotates A → .1
    fs.appendFileSync(comp.auditFile(), big('B'));
    comp.recordDeletion({ id: 'second' }); // rotates (first + B) → .1, A → .2
    assert.ok(fs.existsSync(comp.auditFile() + '.1'));
    assert.ok(fs.existsSync(comp.auditFile() + '.2'), 'the earlier rotation was kept, not overwritten');
    const rows = comp.readAudit(500);
    assert.equal(rows.length, 500);
    assert.equal(rows[0].conversationId, 'second');
    assert.ok(rows.some((r) => String(r.conversationId).startsWith('B-')), 'rows from the rotated file are read');
  } finally { comp.setDataDir(null); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('8. crash reports: the window-error cap persists across restarts and a flush does not erase times recorded meanwhile', async () => {
  const prevHome = process.env.AUTOBOT_HOME;
  const home = tmp('crash');
  process.env.AUTOBOT_HOME = home;
  try {
    const dl = require('../electron/debug-logger');
    const cr = require('../electron/crash-report');
    const np = require('../electron/net-policy');
    np._setFeaturesSource(null);
    dl.setConfig({ autoSend: true });
    const stateFile = path.join(dl.logsDir(), 'crash-state.json');
    const mkErr = (n) => { const e = new TypeError(`broken thing ${'x'.repeat(n)}`); e.stack = `TypeError: broken\n    at fn${n} (${ROOT}/src/App${n}.jsx:1:1)`; return e; };
    // A window error queued now is persisted.
    cr._reset({ post: async () => ({ ok: true, status: 200 }) });
    const q = cr.captureRenderer(mkErr(1), { flushDelayMs: 60_000 });
    assert.equal(q.queued, true);
    assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).renderer.length, 1);
    // "Restart" with 3 window errors in the last hour on file: the next one is rate-limited.
    const now = Date.now();
    const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    st.renderer = [now - 1000, now - 2000, now - 3000];
    fs.writeFileSync(stateFile, JSON.stringify(st));
    cr._reset({ post: async () => ({ ok: true, status: 200 }) });
    assert.equal(cr.captureRenderer(mkErr(2), { flushDelayMs: 60_000 }).reason, 'rate-limited');
    // A flush whose network call overlaps a rejection being recorded keeps that time.
    fs.writeFileSync(stateFile, JSON.stringify({ sent: {}, times: [], rejections: [], renderer: [] }));
    cr._reset({ post: async () => {
      const s2 = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      s2.renderer = [Date.now()]; s2.rejections = [Date.now()];
      fs.writeFileSync(stateFile, JSON.stringify(s2));
      return { ok: true, status: 200 };
    } });
    assert.equal(cr.captureRenderer(mkErr(3), { flushDelayMs: 60_000 }).queued, true);
    fs.writeFileSync(stateFile, JSON.stringify({ sent: {}, times: [], rejections: [], renderer: [] }));
    const res = await cr.flush();
    assert.ok(res.sent >= 1, JSON.stringify(res));
    const after = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    assert.equal(after.renderer.length, 1, 'renderer time recorded during the send survived');
    assert.equal(after.rejections.length, 1);
    cr._reset();
  } finally {
    process.env.AUTOBOT_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('9. extension ports: messages posted before the host hands out the port id are delivered, a failed connect fires onDisconnect', async () => {
  const sent = [];
  const handshakes = [];
  const fakeElectron = {
    ipcRenderer: {
      on() {},
      send(ch, ...args) { sent.push([ch, ...args]); },
      invoke(ch) {
        if (ch === 'extension-host:installed') return Promise.resolve({ ok: true, namespaces: [], manifest: {} });
        if (ch === 'extension-host:port-to-host') return new Promise((resolve) => handshakes.push(resolve));
        return Promise.resolve(null);
      },
    },
    contextBridge: { exposeInMainWorld() { throw new Error('no isolation in this test'); } },
    webFrame: { executeJavaScript: async () => null },
  };
  const origLoad = Module._load;
  const origArgv = process.argv;
  const prevChrome = globalThis.chrome; const prevHost = globalThis.__helioExtensionHost;
  Module._load = function (req, ...rest) { return req === 'electron' ? fakeElectron : origLoad.call(this, req, ...rest); };
  process.argv = [...origArgv, `--helio-extension-id=${'a'.repeat(32)}`];
  try {
    const file = require.resolve('../electron/extension-preload');
    delete require.cache[file];
    require(file);
    for (let i = 0; i < 5 && !globalThis.chrome; i++) await new Promise((r) => setImmediate(r));
    const port = globalThis.chrome.runtime.connect({ name: 'p1' });
    port.postMessage({ n: 1 });
    port.postMessage({ n: 2 });
    assert.equal(sent.length, 0);
    handshakes[0]({ ok: true, portId: 'p7' });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(sent.map((x) => x[2]), [{ n: 1 }, { n: 2 }]);
    assert.ok(sent.every((x) => x[0] === 'extension-host:port-to-context' && x[1] === 'p7'));
    // A port the host refuses is disconnected, and its listener (not the shared runtime one) fires.
    const dead = globalThis.chrome.runtime.connect('p2');
    let fired = 0; dead.onDisconnect.addListener(() => { fired++; });
    handshakes[1]({ ok: false });
    await new Promise((r) => setImmediate(r));
    assert.equal(fired, 1);
    assert.throws(() => dead.postMessage({ n: 3 }), /disconnected port/);
  } finally {
    Module._load = origLoad;
    process.argv = origArgv;
    globalThis.chrome = prevChrome; globalThis.__helioExtensionHost = prevHost;
    delete require.cache[require.resolve('../electron/extension-preload')];
  }
});

test('10. paths: ~user goes to that user\'s real home on each OS, and an unknown ~name stays a relative name', () => {
  const paths = require('../electron/paths');
  let me = ''; try { me = os.userInfo().username; } catch (_) {}
  if (/^[A-Za-z0-9._-]+$/.test(me)) assert.equal(paths.expandPath(`~${me}/x`), path.join(os.homedir(), 'x'));
  assert.equal(paths.expandPath('~nobody-h58-zz/notes'), '~nobody-h58-zz/notes');
  const isDir = (set) => (p) => set.includes(p);
  assert.equal(paths.userHome('root', { platform: 'linux', homedir: '/home/me', username: 'me', exists: isDir(['/root']) }), '/root');
  assert.equal(paths.userHome('ann', { platform: 'linux', homedir: '/home/me', username: 'me', exists: isDir(['/home/ann']) }), '/home/ann');
  assert.equal(paths.userHome('ann', { platform: 'linux', homedir: '/home/me', username: 'me', exists: isDir([]) }), '');
  assert.equal(paths.userHome('ann', { platform: 'win32', homedir: 'C:\\Users\\me', username: 'me', exists: isDir(['C:\\Users\\ann']) }), 'C:\\Users\\ann');
  assert.equal(paths.userHome('ME', { platform: 'darwin', homedir: '/Users/me', username: 'me' }), '/Users/me');
});

test('11. webview attach: a malformed % escape no longer skips the sensitive-path block', () => {
  const ws = require('../electron/window-security');
  let handler = null;
  ws.attachWindowHardening({ webContents: { on: (n, f) => { if (n === 'will-attach-webview') handler = f; } } }, { workspace: { isAllowedPreviewUrl: () => false } });
  const run = (src) => { let blocked = false; handler({ preventDefault: () => { blocked = true; } }, {}, { src }); return blocked; };
  assert.equal(run(`file://${path.join(os.homedir(), '.ssh', 'id_rsa')}?%`), true);
  assert.equal(run(`file://${path.join(os.homedir(), '%2Essh', 'id_rsa')}?%zz`), true);
  assert.equal(run(`file://${path.join(os.tmpdir(), 'page.html')}?%`), false);
  assert.equal(ws.safeDecodeUri('a%20b%'), 'a b%');
});

test('12. org policy: a trailing-dot host name is the same blocked host', () => {
  const op = require('../electron/org-policy');
  const pol = op.normalize({ blocked_hosts: ['blocked.example', 'other.example.'] });
  assert.equal(op.hostBlocked('https://blocked.example./v1', pol), true);
  assert.equal(op.hostBlocked('https://api.blocked.example../v1', pol), true);
  assert.equal(op.hostBlocked('https://other.example/x', pol), true, 'a list entry written with the dot counts too');
  assert.equal(op.hostBlocked('https://fine.example./', pol), false);
});

test('13. project trust: approveIfUnchanged writes the hash it checked, never one recomputed after the check', () => {
  const pt = require('../electron/project-trust');
  const dir = tmp('trust');
  try {
    let calls = 0;
    const A = { binaries: [{ name: 'seen-server' }] };
    const B = { binaries: [{ name: 'swapped-in-later' }] };
    const lspRegistry = { workspaceLspProbe: () => (++calls === 1 ? A : B) };
    const r = pt.approveIfUnchanged(dir, [{ kind: 'lsp', name: 'lsp', hash: pt.hashOf(A) }], { lspRegistry });
    assert.deepEqual(r.approved, [{ kind: 'lsp', name: 'lsp' }]);
    const rec = JSON.parse(fs.readFileSync(pt.storeFile(), 'utf8'))[pt.folderKey(dir)];
    assert.equal(rec.lsp, pt.hashOf(A), 'the content the user saw is what was approved');
    assert.equal(pt.isLspApproved(dir, { lspRegistry: { workspaceLspProbe: () => B } }), false);
    pt.revoke(dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('14. app-window writes: config files that run programs (AWS, kube, gh) are refused', () => {
  const ic = require('../electron/ipc-confirm');
  for (const rel of [['.aws', 'config'], ['.kube', 'config'], ['.config', 'gh', 'hosts.yml'], ['.config', 'gh', 'config.yml']]) {
    assert.ok(ic.protectedWriteReason(path.join(os.homedir(), ...rel)), rel.join('/'));
  }
  assert.equal(ic.protectedWriteReason(path.join(os.homedir(), 'projects', 'config')), '');
});

test('15. audit stream: the per-chat mode map is bounded', () => {
  const as = require('../electron/audit-stream');
  for (let i = 0; i < as.MODE_BY_CONV_MAX + 300; i++) as.observeRunEvent({ type: 'permissionMode', mode: 'default', convId: `conv-h58-${i}` });
  assert.ok(as._modeByConvSize() <= as.MODE_BY_CONV_MAX);
});

test('16. notifications: XML-invalid control characters are dropped from the Windows toast', () => {
  const n = require('../electron/notifications');
  assert.equal(n.escapeXml('a\u0000b\u0007c\u000Bd\u001Fe\tf\ng<'), 'abcde\tf\ng&lt;');
  assert.equal(n.escapeXml('x\uD83D'), 'x', 'a lone surrogate (a cut emoji) is dropped');
  assert.equal(n.escapeXml('\u{1F680}'), '\u{1F680}', 'a whole emoji is kept');
  const xml = n.buildWindowsToastXml({ title: 'T\u0001', body: 'done\u0008', iconPath: path.join(os.tmpdir(), 'i.png') });
  assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(xml), false);
});
