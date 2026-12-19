require('./helpers/seal-home');
// Terminal re-hunt 12: pty ownership + unguessable ids, shell-integration nonce, python helper marker flush,
// Windows relative file links.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');

// ---- 1. ipc ownership (stub electron + ipcMain) ----
function loadIpc() {
  const origLoad = Module._load;
  Module._load = function (req, parent, ...r) {
    if (req === 'electron') return { BrowserWindow: { getAllWindows: () => [] }, webContents: { getAllWebContents: () => [] }, shell: {}, ipcMain: {}, app: { getPath: () => '/tmp' } };
    return origLoad.call(this, req, parent, ...r);
  };
  try { return require('../electron/ide/ipc'); } finally { Module._load = origLoad; }
}

test('pty write/resize/kill/release only work on terminals of the calling window', async () => {
  const ipcMod = loadIpc();
  const ptyMod = require('../electron/ide/pty');
  const calls = [];
  const orig = { w: ptyMod.writePty, r: ptyMod.resizePty, k: ptyMod.killPty, rel: ptyMod.releasePty, c: ptyMod.createPtyAsync };
  ptyMod.writePty = (id, d) => { calls.push(['write', id, d]); return { ok: true }; };
  ptyMod.resizePty = (id) => { calls.push(['resize', id]); return { ok: true }; };
  ptyMod.killPty = (id) => { calls.push(['kill', id]); return { ok: true }; };
  ptyMod.releasePty = (id) => { calls.push(['release', id]); return { ok: true }; };
  ptyMod.createPtyAsync = async () => ({ ok: true, id: 'pty-1-aaaa' });
  const handlers = {};
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  try {
    try {
      ipcMod.register({ ipcMain, normalizeProvider: (x) => x, hydrateProvider: (x) => x, hydrateOrchestrator: (x) => x, store: { getSettings: () => ({ terminalPersist: true }), setSettings() {} }, broadcast() {} });
    } catch (_) { /* later handlers may need more stubs; the pty ones are registered by now */ }
    assert.ok(handlers['ide:ptyWrite'], 'handlers registered');
    const mkSender = () => ({ once() {}, isDestroyed: () => false, send() {} });
    const a = { sender: mkSender() };
    const b = { sender: mkSender() };
    const created = await handlers['ide:ptyCreate'](a, {});
    assert.equal(created.id, 'pty-1-aaaa');
    // owner works
    assert.equal((await handlers['ide:ptyWrite'](a, { id: 'pty-1-aaaa', data: 'x' })).ok, true);
    assert.equal((await handlers['ide:ptyResize'](a, { id: 'pty-1-aaaa', cols: 80, rows: 24 })).ok, true);
    // other window and unknown ids refused
    for (const [ch, p] of [['ide:ptyWrite', { id: 'pty-1-aaaa', data: 'rm' }], ['ide:ptyResize', { id: 'pty-1-aaaa', cols: 1, rows: 1 }], ['ide:ptyKill', { id: 'pty-1-aaaa' }], ['ide:ptyRelease', { id: 'pty-1-aaaa' }]]) {
      assert.equal((await handlers[ch](b, p)).ok, false, ch);
    }
    assert.equal((await handlers['ide:ptyWrite'](a, { id: 'pty-9', data: 'x' })).ok, false);
    assert.equal((await handlers['ide:ptyKill'](a, null)).ok, false);
    assert.deepEqual(calls.map((c) => c[0]), ['write', 'resize']);
    assert.equal((await handlers['ide:ptyKill'](a, { id: 'pty-1-aaaa' })).ok, true);
    // after kill the id is no longer owned
    assert.equal((await handlers['ide:ptyWrite'](a, { id: 'pty-1-aaaa', data: 'x' })).ok, false);
  } finally {
    ptyMod.writePty = orig.w; ptyMod.resizePty = orig.r; ptyMod.killPty = orig.k; ptyMod.releasePty = orig.rel; ptyMod.createPtyAsync = orig.c;
  }
});

test('pty ids carry a random suffix', () => {
  const src = fs.readFileSync(path.join(root, 'electron/ide/pty.js'), 'utf8');
  assert.match(src, /`pty-\$\{seq\+\+\}-\$\{require\('crypto'\)\.randomBytes\(6\)\.toString\('hex'\)\}`/);
});

// ---- 2. nonce ----
test('shell integration passes a nonce, every script appends it, and each launch gets its own', () => {
  const si = require('../electron/ide/shell-integration');
  const base = fs.mkdtempSync(path.join(require('os').tmpdir(), 'akron-r12-'));
  const a = si.prepareShellIntegration({ shellBin: '/bin/bash', env: { AKRON_SI_NONCE: 'inherited' }, baseDir: base });
  const b = si.prepareShellIntegration({ shellBin: '/bin/bash', env: {}, baseDir: base });
  assert.match(a.nonce, /^[0-9a-f]{32}$/);
  assert.equal(a.env.AKRON_SI_NONCE, a.nonce);
  assert.notEqual(a.nonce, b.nonce);
  const off = si.prepareShellIntegration({ shellBin: '/bin/sh', env: { AKRON_SI_NONCE: 'x' }, baseDir: base });
  assert.equal(off.enabled, false);
  assert.equal(off.env.AKRON_SI_NONCE, undefined);
  const all = si.scripts();
  for (const [kind, files] of Object.entries(all)) {
    for (const [name, text] of Object.entries(files)) {
      if (!/133;|633;/.test(text)) continue;
      assert.match(text, /AKRON_SI_NONCE/, `${kind}/${name} reads the nonce`);
      assert.match(text, /nonce|AkronN/i, `${kind}/${name} appends it`);
      assert.doesNotMatch(text, /133;[ABC]\\a|133;D;%s\\a|633;E;%s\\a|Cwd=%s\\a/, `${kind}/${name} has a sequence without nonce`);
    }
  }
  fs.rmSync(base, { recursive: true, force: true });
});

let P;
test('parseShellIntegrationOsc drops sequences with a missing or wrong nonce', async () => {
  P = await import('../src/ide/shellIntegration.js');
  const n = 'cafebabecafebabecafebabecafebabe';
  assert.deepEqual(P.parseShellIntegrationOsc(133, `D;0;${n}`, n), { type: 'finished', exitCode: 0 });
  assert.deepEqual(P.parseShellIntegrationOsc(633, `E;ls;${n}`, n), { type: 'commandLine', commandLine: 'ls' });
  assert.deepEqual(P.parseShellIntegrationOsc(133, `A;${n}`, n), { type: 'promptStart' });
  assert.equal(P.parseShellIntegrationOsc(133, 'D;0', n), null, 'forged, no nonce');
  assert.equal(P.parseShellIntegrationOsc(133, 'A', n), null);
  assert.equal(P.parseShellIntegrationOsc(633, 'E;rm -rf ~;wrong', n), null);
  assert.equal(P.parseShellIntegrationOsc(633, `E;ls;${n}x`, n), null);
  assert.equal(P.parseShellIntegrationOsc(133, `A;${n}`, ''), null, 'terminal without integration tracks nothing');
  assert.equal(P.parseShellIntegrationOsc(133, `A;${n}`), null);
});

// ---- 3. python helper ----
test('python helper flushes an unterminated resize marker instead of holding input forever', () => {
  const src = fs.readFileSync(path.join(root, 'electron/ide/pty-python-helper.js'), 'utf8');
  assert.match(src, /len\(data\) - i > 64/);
  // Run the real feed() logic with the fixed branch in python.
  const py = spawnSync('python3', ['-c', 'print(1)']);
  if (py.status !== 0) return;
  const helper = require('../electron/ide/pty-python-helper');
  const code = typeof helper === 'string' ? helper : (helper.PY_PTY_HELPER || helper.default);
  const m = String(code).match(/def feed\(data, more_waiting\):[\s\S]*?\n(?=while True:)/);
  assert.ok(m, 'feed found');
  const prog = `
MARK = b"\\x1b]777;resize;"
held = b""
outq = b""
def set_size(a,b): pass
${m[0]}
feed(MARK + b"x" * 100 + b"ls\\n", False)
assert held == b"", held
assert outq.endswith(b"ls\\n") and b"x" * 100 in outq, outq
outq = b""
feed(MARK + b"12", False)
assert held == MARK + b"12" and outq == b""
feed(b"4,80\\x07rest", False)
assert outq == b"rest", outq
print("ok")
`;
  const r = spawnSync('python3', ['-I', '-c', prog], { encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'ok', r.stderr);
});

// ---- 4. Windows file links ----
test('resolveTerminalPath keeps Windows separators, drive letters and UNC roots', async () => {
  const L = await import('../src/ide/terminalFileLinks.js');
  assert.equal(L.resolveTerminalPath('..\\a.js', 'C:\\proj\\sub'), 'C:\\proj\\a.js');
  assert.equal(L.resolveTerminalPath('lib/b.js', 'C:\\proj\\sub'), 'C:\\proj\\sub\\lib\\b.js');
  assert.equal(L.resolveTerminalPath('..\\..\\..\\..\\x.js', 'C:\\proj\\sub'), 'C:\\x.js');
  assert.equal(L.resolveTerminalPath('..\\a.js', '\\\\srv\\share\\p\\q'), '\\\\srv\\share\\p\\a.js');
  assert.equal(L.resolveTerminalPath('a.js', 'C:/proj'), 'C:\\proj\\a.js');
  assert.equal(L.resolveTerminalPath('../a.js', '/home/me/proj'), '/home/me/a.js');
  assert.equal(L.resolveTerminalPath('./a.js', '/'), '/a.js');
  assert.equal(L.resolveTerminalPath('C:\\z.js', 'C:\\proj'), 'C:\\z.js');
});
