'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
require('./helpers/private-home'); // its own home: it changes the sandbox settings
// Hunt 42 fixes (18 Dec 2026), some of them regressions from hunt 41 (410da4f2):
//   1. phone-link: harmless notification ids (notif.permissions, notif.sound.permissions) asked the owner.
//   2. providerSavePatch: keys under 12 characters all mask to "••••", so a new endpoint kept the old key.
//   3. models probe: Anthropic-compatible gateways on other hosts got only a Bearer header.
//   4/5. file URLs broke on '#', '?' and Windows paths; '.ico' was sent as image/ico.
//   6. PowerShell / Monitor could leave the sandbox without the ask Bash gets; bg.js passed the flag on.
//   7. `agy mcp add --header 'Authorization: Bearer <token>'` showed the bridge token in `ps`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h42-fix-gates-')));
test.after(() => { try { require('../electron/bg').reset(); } catch (_) {} try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });

// ---- 1: the phone's settings gate matches the real security ids only ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(10); } throw new Error('timed out'); }
async function phoneRig(opts = {}) {
  const pl = require('../electron/phone-link');
  const s = pl.newPairing(false);
  const room = await pl.deriveRoom(s.secret);
  const sockets = []; const out = []; const renderer = [];
  const link = pl.createPhoneLink({
    wsFactory: () => { const h = {}; const ws = { readyState: 1, on: (e, fn) => { h[e] = fn; }, send: (m) => { if (!String(m).startsWith('{"t"')) out.push(m); }, close() {}, h }; sockets.push(ws); return ws; },
    requestRenderer: async (req) => { renderer.push(req); return { ok: true }; },
    ...opts,
  });
  link.start();
  await until(() => sockets.length);
  sockets[0].h.open();
  sockets[0].h.message('{"t":"peer","phones":1}');
  let n = 100;
  const phone = async (msg) => { sockets[0].h.message(await pl.seal(room.key, { id: ++n, ...msg })); return n; };
  const reply = async (id) => until(async () => (await Promise.all(out.map((f) => pl.open(room.key, f)))).find((m) => m && m.re === id));
  return { link, renderer, call: async (msg) => reply(await phone(msg)) };
}

test('1: notification settings named "permissions" need no owner confirm; real security settings still do', async () => {
  const asked = [];
  const r = await phoneRig({ confirmLoosen: async (lines) => { asked.push(lines.join('\n')); return false; } });
  try {
    // Hunt 46: turning notif.permissions or agents.review OFF now asks the owner (test/hunt46-phone.test.js); turning them on does not.
    for (const [settingId, value] of [['notif.permissions', true], ['notif.sound.permissions', 'Glass'], ['notif.agent', true], ['appearance.accent', 'blue'], ['agents.review', true], ['chat.align', 'left']]) {
      const res = await r.call({ op: 'setting', settingId, value });
      assert.equal(res.ok, true, settingId);
    }
    assert.equal(asked.length, 0, 'none of them asked at the computer');
    const security = ['security.trustedFolders', 'security.computerUse', 'security.autoApproveAgentTools', 'security.computerUseTeach', 'security.chrome', 'security.bridges',
      'security.autoReview', 'security.localOnly', 'security.net.github', 'agents.extensions', 'agents.developer', 'agents.remote', 'models.tinyShare'];
    for (const settingId of security) {
      const res = await r.call({ op: 'setting', settingId, value: true });
      assert.equal(res.ok, false, settingId);
      assert.match(res.error, /did not allow/, settingId);
    }
    assert.equal(asked.length, security.length, 'each security setting asked the owner');
    assert.ok(asked.every((l) => /Permissions setting/.test(l)));
    // Look-alike ids are not security ids.
    for (const settingId of ['xsecurity.chrome', 'agents.remoteish', 'skills.chrome-devtools', 'notif.security.x']) assert.equal((await r.call({ op: 'setting', settingId, value: true })).ok, true, settingId);
    assert.equal(asked.length, security.length);
  } finally { r.link.stop(); }
});

// ---- 2: a new endpoint always takes its own key and tokens ----
const stub = {
  name: 'stub-editor',
  setup(b) {
    b.onResolve({ filter: /monaco|\?worker/ }, (a) => ({ path: a.path, namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'module.exports = new Proxy(function () {}, { get: (t, k) => (k === "__esModule" ? false : function () {}) });', loader: 'js' }));
  },
};
async function loadSrc(entry) {
  const out = await esbuild.build({
    entryPoints: [path.join(ROOT, entry)], bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', logLevel: 'silent',
    plugins: [stub], external: ['react', 'react/jsx-runtime', 'react-dom'],
    loader: { '.json': 'json', '.css': 'empty', '.svg': 'text', '.png': 'dataurl', '.woff2': 'empty', '.ttf': 'empty' },
  });
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
}

test('2: switching endpoints with short keys (both masked "••••") sends the new key, and no key deletes the old', async () => {
  const { providerSavePatch } = await loadSrc('src/hooks/usePerConvSessionState.js');
  const A = { baseURL: 'http://localhost:1234/v1', apiKey: '••••', model: 'm' }; // "lm-studio"
  const toB = providerSavePatch(A, { ...A, baseURL: 'http://localhost:11434/v1' }, null, null); // "ollama", also "••••"
  assert.equal(toB.provider.baseURL, 'http://localhost:11434/v1');
  assert.ok('apiKey' in toB.provider && 'accessToken' in toB.provider && 'refreshToken' in toB.provider, 'all secret fields travel with the new base URL');
  assert.equal(toB.provider.apiKey, '••••', 'main resolves the mask against the NEW endpoint');
  const noKey = providerSavePatch(A, { baseURL: 'http://localhost:8080/v1', model: 'm' }, null, null);
  assert.ok('apiKey' in noKey.provider && noKey.provider.apiKey === undefined, 'undefined: main deletes the old key');
  const oauth = { baseURL: 'https://a.example/v1', accessToken: '••••', refreshToken: '••••' };
  const o2 = providerSavePatch(oauth, { ...oauth, baseURL: 'https://b.example/v1' }, null, null);
  assert.equal(o2.provider.accessToken, '••••'); assert.equal(o2.provider.refreshToken, '••••');
  // Unchanged base URL: only what changed is sent (hunt 41 behaviour kept).
  const t = providerSavePatch(A, { ...A, temperature: 0.2 }, null, null);
  assert.deepEqual(Object.keys(t.provider).sort(), ['_updatedAt', 'temperature']);
  // The main-side merge drops the old key for undefined.
  const store = require('../electron/store');
  const merged = store.mergeSettingsPatch({ provider: { baseURL: 'http://localhost:1234/v1', apiKey: 'lm-studio' } }, noKey);
  assert.equal('apiKey' in merged.provider, false);
});

// ---- 3, 4, 5: ipc-features-2 helpers ----
test('3: Anthropic-compatible gateways on other hosts get x-api-key and anthropic-version as well as Bearer', () => {
  const { modelsProbeHeaders } = require('../electron/ipc/ipc-features-2.js');
  for (const base of ['https://api.z.ai/api/anthropic', 'https://api.minimax.io/anthropic', 'https://api.minimax.io/anthropic/v1']) {
    const h = modelsProbeHeaders(base, 'k1');
    assert.equal(h['x-api-key'], 'k1', base);
    assert.equal(h['anthropic-version'], '2023-06-01', base);
    assert.equal(h.Authorization, 'Bearer k1', base);
  }
  assert.deepEqual(modelsProbeHeaders('https://api.anthropic.com/v1', 'k2'), { Accept: 'application/json', 'x-api-key': 'k2', 'anthropic-version': '2023-06-01' });
  const plain = modelsProbeHeaders('https://api.openai.com/v1', 'k3');
  assert.equal(plain.Authorization, 'Bearer k3');
  assert.equal(plain['x-api-key'], undefined);
  assert.equal(modelsProbeHeaders('https://example.com/anthropically/v1', 'k')['x-api-key'], undefined, 'a path segment, not any text');
  assert.equal(modelsProbeHeaders('https://example.com/v1?x=/anthropic', 'k')['x-api-key'], undefined, 'never the query');
  assert.equal(modelsProbeHeaders('https://gw.example/v1', 'k', { anthropicStyle: true })['x-api-key'], 'k');
  assert.equal(modelsProbeHeaders('https://api.z.ai/api/anthropic', '').Authorization, undefined, 'no key, no auth headers');
  assert.equal(modelsProbeHeaders('https://openrouter.ai/api/v1', 'k')['X-Title'], 'Akron Code');
});

test('4/5: file URLs survive "#", "?", "%" and spaces; .ico is image/x-icon (studioInspect end to end)', async () => {
  const { localFileUrl, imageMime } = require('../electron/ipc/ipc-features-2.js');
  const { fileURLToPath } = require('node:url');
  const dir = path.join(tmp, 'a #b ?c %d');
  fs.mkdirSync(dir, { recursive: true });
  const ico = path.join(dir, 'fav#1.ico');
  fs.writeFileSync(ico, Buffer.from([0, 0, 1, 0]));
  assert.equal(fileURLToPath(localFileUrl(ico)), ico, 'the URL turns back into the same path');
  assert.ok(!/[#?]/.test(localFileUrl(ico).slice('file://'.length)));
  assert.equal(imageMime('ico'), 'image/x-icon');
  assert.equal(imageMime('JPG'), 'image/jpeg');
  assert.equal(imageMime('svg'), 'image/svg+xml');
  const handlers = {};
  try { require('../electron/ipc/ipc-features-2.js')({ ipcMain: { handle: (n, f) => { handlers[n] = f; }, on() {} } }); } catch (_) { /* later registrations need more of ctx */ }
  const r = await handlers['autobot:studioInspect']({}, { path: ico });
  assert.equal(r.ok, true, r.error);
  assert.match(r.dataUrl, /^data:image\/x-icon;base64,/);
  assert.equal(fileURLToPath(r.fileUrl), ico);
  if (process.platform === 'win32') assert.match(localFileUrl('C:\\Users\\x y\\a#b.png'), /^file:\/\/\/C:\/Users\/x%20y\/a%23b\.png$/);
});

// ---- 6: every shell tool asks before leaving the sandbox; bg.js drops the flag unless allowed ----
test('6: PowerShell and Monitor ask before running outside the sandbox, like Bash', () => {
  const perms = require('../electron/permissions');
  const store = require('../electron/store');
  const before = store.getSettings().sandbox;
  try {
    store.setSettings({ sandbox: { ...(before || {}), enabled: true, allowUnsandboxedCommands: true } });
    for (const tool of ['Bash', 'PowerShell', 'Monitor']) {
      for (const mode of ['bypass', 'auto', 'manual']) {
        const v = perms.decide({ allow: [`${tool}(ls)`, 'Bash(ls)'] }, tool, { command: 'ls', dangerouslyDisableSandbox: true }, { cwd: tmp, mode });
        assert.equal(v.decision, 'ask', `${tool} ${mode}`);
        assert.equal(v.rule, 'unsandboxed-command', `${tool} ${mode}`);
      }
      assert.equal(perms.decide({ deny: ['Bash(ls)'] }, tool, { command: 'ls', dangerouslyDisableSandbox: true }, { cwd: tmp, mode: 'auto' }).decision, 'deny', `${tool}: deny still wins`);
    }
    store.setSettings({ sandbox: { ...(before || {}), enabled: true, allowUnsandboxedCommands: false } });
    assert.equal(perms.decide({ allow: ['PowerShell(ls)', 'Bash(ls)'] }, 'PowerShell', { command: 'ls', dangerouslyDisableSandbox: true }, { cwd: tmp, mode: 'auto' }).decision, 'allow', 'not allowed in settings: the flag is ignored, no ask');
  } finally {
    store.setSettings({ sandbox: { ...(before || {}), enabled: false, allowUnsandboxedCommands: false } });
  }
});

test('6: bg.startMonitor / startShell pass dangerouslyDisableSandbox on only when settings allow it', { skip: process.platform === 'win32' }, async () => {
  const bg = require('../electron/bg');
  const sandbox = require('../electron/sandbox');
  const origWrap = sandbox.wrapShell;
  const origAllowed = sandbox.unsandboxedAllowed;
  const seen = [];
  sandbox.wrapShell = (command, opts) => { seen.push(opts.dangerouslyDisableSandbox); return { file: '/bin/sh', args: ['-c', 'true'], sandboxed: true }; };
  try {
    sandbox.unsandboxedAllowed = () => false;
    const m1 = bg.startMonitor({ command: 'true', cwd: tmp, dangerouslyDisableSandbox: true, timeoutMs: 5000 });
    const s1 = bg.startShell({ command: 'true', cwd: tmp, dangerouslyDisableSandbox: true });
    sandbox.unsandboxedAllowed = () => true;
    const m2 = bg.startMonitor({ command: 'true', cwd: tmp, dangerouslyDisableSandbox: true, timeoutMs: 5000 });
    const m3 = bg.startMonitor({ command: 'true', cwd: tmp, timeoutMs: 5000 });
    await Promise.all([m1, s1, m2, m3].map((j) => j && j.done));
    assert.deepEqual(seen, [false, false, true, false]);
  } finally {
    sandbox.wrapShell = origWrap;
    sandbox.unsandboxedAllowed = origAllowed;
  }
});

// ---- 7: the bridge token never goes on agy's command line ----
test('7: the Antigravity entry is written to mcp_config.json (0600), never passed to `agy mcp add`', async () => {
  const bridge = require('../electron/tool-bridge');
  const home = fs.mkdtempSync(path.join(tmp, 'tb-'));
  const files = { agy: path.join(home, 'gem', 'config', 'mcp_config.json'), codex: path.join(home, 'codex', 'config.toml') };
  const calls = [];
  const execFile = (bin, args, _o, cb) => { calls.push([path.basename(bin), ...args]); setImmediate(() => cb(null)); };
  bridge.setPrimaryCopy(true);
  try {
    const st = await bridge.start({ home, runTool: async () => '', toolDefinitions: [] });
    // No file yet: it is created, owner-only.
    assert.equal(await bridge.ensureRegistered('agy', '/x/agy', { execFile, files }), true);
    assert.deepEqual(calls, [], 'no agy process was started');
    assert.ok(!calls.flat().some((a) => String(a).includes(st.token)), 'the token is on no command line');
    assert.ok(bridge.entryPointsHere('agy', files.agy));
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(files.agy).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(files.agy)).mode & 0o777, 0o700);
    }
    // Another copy's entry is replaced; other servers and keys are kept; no temp file is left.
    fs.writeFileSync(files.agy, JSON.stringify({ theme: 'x', mcpServers: { akron: { url: 'http://127.0.0.1:65000/mcp', serverUrl: 'http://127.0.0.1:65000/mcp', headers: { Authorization: 'Bearer other' }, disabled: true }, rea: { command: 'rea' } } }), { mode: 0o644 });
    assert.equal(await bridge.ensureRegistered('agy', '/x/agy', { execFile, files }), true);
    const j = JSON.parse(fs.readFileSync(files.agy, 'utf8'));
    assert.deepEqual(j.mcpServers.akron, { serverUrl: st.url, headers: { Authorization: 'Bearer ' + st.token } });
    assert.deepEqual(j.mcpServers.rea, { command: 'rea' });
    assert.equal(j.theme, 'x');
    if (process.platform !== 'win32') assert.equal(fs.statSync(files.agy).mode & 0o777, 0o600, 'a loose file is tightened');
    assert.deepEqual(fs.readdirSync(path.dirname(files.agy)), ['mcp_config.json']);
    // A file that does not parse is left alone.
    fs.writeFileSync(files.agy, '{ not json');
    assert.equal(await bridge.ensureRegistered('agy', '/x/agy', { execFile, files }), false);
    assert.equal(fs.readFileSync(files.agy, 'utf8'), '{ not json');
    assert.deepEqual(calls, []);
    // The source never builds an `agy mcp add --header` call again.
    const src = fs.readFileSync(path.join(ROOT, 'electron', 'tool-bridge.js'), 'utf8');
    assert.ok(!/'mcp', 'add', '--header'/.test(src));
  } finally {
    bridge.stop();
    bridge.setPrimaryCopy(null);
  }
});
