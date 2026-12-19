require('./helpers/seal-home');
// Terminal re-hunt 13: reload releases ptys, UNC/root-relative/home links, setMeta ownership, pending create,
// shell-integration nonce dropped from the environment early.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');

function loadIpc() {
  const origLoad = Module._load;
  Module._load = function (req, parent, ...r) {
    if (req === 'electron') return { BrowserWindow: { getAllWindows: () => [] }, webContents: { getAllWebContents: () => [] }, shell: {}, ipcMain: {}, app: { getPath: () => '/tmp' } };
    return origLoad.call(this, req, parent, ...r);
  };
  try { return require('../electron/ide/ipc'); } finally { Module._load = origLoad; }
}

function setup(createImpl) {
  const ipcMod = loadIpc();
  const ptyMod = require('../electron/ide/pty');
  const calls = [];
  const orig = { w: ptyMod.writePty, rel: ptyMod.releasePty, c: ptyMod.createPtyAsync, m: ptyMod.setPtyMeta, rp: ptyMod.restorePersistent };
  ptyMod.writePty = () => ({ ok: true });
  ptyMod.releasePty = (id) => { calls.push(['release', id]); return { ok: true }; };
  ptyMod.setPtyMeta = (id, meta) => { calls.push(['meta', id, meta]); return { ok: true }; };
  ptyMod.createPtyAsync = createImpl || (async () => ({ ok: true, id: 'pty-1-aaaa' }));
  ptyMod.restorePersistent = async () => [];
  const handlers = {};
  try {
    ipcMod.register({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, normalizeProvider: (x) => x, hydrateProvider: (x) => x, hydrateOrchestrator: (x) => x, store: { getSettings: () => ({ terminalPersist: true }), setSettings() {} }, broadcast() {} });
  } catch (_) {}
  const restore = () => { ptyMod.writePty = orig.w; ptyMod.releasePty = orig.rel; ptyMod.createPtyAsync = orig.c; ptyMod.setPtyMeta = orig.m; ptyMod.restorePersistent = orig.rp; };
  const mkSender = () => {
    const l = {};
    return { destroyed: false, on(ev, fn) { (l[ev] = l[ev] || []).push(fn); }, once(ev, fn) { (l[ev] = l[ev] || []).push(fn); }, emit(ev, ...a) { (l[ev] || []).forEach((f) => f(...a)); }, isDestroyed() { return this.destroyed; }, send() {} };
  };
  return { handlers, calls, restore, mkSender };
}

test('a reload releases the window\'s terminals and clears ownership', async () => {
  const t = setup();
  try {
    const wc = t.mkSender();
    const a = { sender: wc };
    assert.equal((await t.handlers['ide:ptyCreate'](a, {})).id, 'pty-1-aaaa');
    assert.equal((await t.handlers['ide:ptyWrite'](a, { id: 'pty-1-aaaa', data: 'x' })).ok, true);
    wc.emit('did-navigate-in-page');
    wc.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    assert.deepEqual(t.calls, [], 'same-document or merely started navigation keeps terminals');
    wc.emit('did-navigate');
    assert.deepEqual(t.calls, [['release', 'pty-1-aaaa']]);
    assert.equal((await t.handlers['ide:ptyWrite'](a, { id: 'pty-1-aaaa', data: 'x' })).ok, false, 'old id no longer owned');
    // the reloaded page can create and own new terminals
    assert.equal((await t.handlers['ide:ptyCreate'](a, {})).ok, true);
    wc.emit('render-process-gone');
    assert.equal(t.calls.length, 2);
  } finally { t.restore(); }
});

test('a window closed while its terminal starts gets the new terminal released', async () => {
  let resolve;
  const t = setup(() => new Promise((r) => { resolve = r; }));
  try {
    const wc = t.mkSender();
    const p = t.handlers['ide:ptyCreate']({ sender: wc }, {});
    wc.destroyed = true;
    wc.emit('destroyed');
    resolve({ ok: true, id: 'pty-2-bbbb' });
    const res = await p;
    assert.equal(res.ok, false);
    assert.deepEqual(t.calls, [['release', 'pty-2-bbbb']]);
  } finally { t.restore(); }
});

test('a create pending across a reload is released, not adopted by the new page', async () => {
  let resolve;
  const t = setup(() => new Promise((r) => { resolve = r; }));
  try {
    const wc = t.mkSender();
    const p = t.handlers['ide:ptyCreate']({ sender: wc }, {});
    wc.emit('did-navigate');
    resolve({ ok: true, id: 'pty-3-cccc' });
    assert.equal((await p).ok, false);
    assert.deepEqual(t.calls, [['release', 'pty-3-cccc']]);
  } finally { t.restore(); }
});

test('ptySetMeta needs ownership and never lets the page set siNonce', async () => {
  const t = setup();
  try {
    const a = { sender: t.mkSender() };
    const b = { sender: t.mkSender() };
    await t.handlers['ide:ptyCreate'](a, {});
    assert.equal((await t.handlers['ide:ptySetMeta'](b, { id: 'pty-1-aaaa', meta: { title: 'x' } })).ok, false);
    assert.equal((await t.handlers['ide:ptySetMeta'](a, { id: 'nope', meta: {} })).ok, false);
    assert.equal(t.calls.length, 0);
    assert.equal((await t.handlers['ide:ptySetMeta'](a, { id: 'pty-1-aaaa', meta: { title: 'x', siNonce: 'evil' } })).ok, true);
    assert.deepEqual(t.calls, [['meta', 'pty-1-aaaa', { title: 'x' }]]);
  } finally { t.restore(); }
});

test('pty.setPtyMeta also strips siNonce', () => {
  const src = fs.readFileSync(path.join(root, 'electron/ide/pty.js'), 'utf8');
  assert.match(src, /delete clean\.siNonce/);
});

test('file links: UNC, root-relative and home paths', async () => {
  const L = await import('../src/ide/terminalFileLinks.js');
  const unc = L.findFileLinks('\\\\srv\\share\\dir\\a.js:10 failed');
  assert.equal(unc.length, 1);
  assert.equal(unc[0].start, 0);
  assert.equal(unc[0].path, '\\\\srv\\share\\dir\\a.js');
  assert.equal(unc[0].line, 10);
  const drive = L.findFileLinks('at C:\\a\\b.js:10:2');
  assert.equal(drive[0].path, 'C:\\a\\b.js');
  assert.equal(drive[0].line, 10);
  assert.equal(L.resolveTerminalPath('\\\\srv\\share\\a.js', 'C:\\proj'), '\\\\srv\\share\\a.js');
  assert.equal(L.resolveTerminalPath('\\a\\b.js', 'C:\\proj\\sub'), 'C:\\a\\b.js');
  assert.equal(L.resolveTerminalPath('\\a\\b.js', '\\\\srv\\share\\p\\q'), '\\\\srv\\share\\a\\b.js');
  assert.equal(L.resolveTerminalPath('C:\\a\\b.js', 'C:\\proj'), 'C:\\a\\b.js');
  assert.equal(L.resolveTerminalPath('~/x/a.js', '/w/p', '/home/me'), '/home/me/x/a.js');
  assert.equal(L.resolveTerminalPath('~\\x\\a.js', 'C:\\w', 'C:\\Users\\me'), 'C:\\Users\\me\\x\\a.js');
  assert.equal(L.resolveTerminalPath('~/x/a.js', 'C:\\w', 'C:\\Users\\me'), 'C:\\Users\\me\\x\\a.js');
  const panel = fs.readFileSync(path.join(root, 'src/ide/TerminalPanel.jsx'), 'utf8');
  assert.match(panel, /resolveTerminalPath\(l\.path, cwd, \(window\.autobot && window\.autobot\.homeDir\)/);
});

test('shell scripts drop the nonce from the environment before the user\'s rc files', () => {
  const si = require('../electron/ide/shell-integration');
  const all = si.scripts();
  const zshenv = all.zsh['.zshenv'];
  assert.ok(zshenv.indexOf('unset AKRON_SI_NONCE') >= 0 && zshenv.indexOf('unset AKRON_SI_NONCE') < zshenv.indexOf('. "$AKRON_USER_ZDOTDIR'));
  const bash = all.bash['akron.bash'];
  assert.ok(bash.indexOf('unset AKRON_SI_NONCE') < bash.indexOf('. "$HOME/.bashrc"'));
  const helper = require('../electron/ide/pty-python-helper').PY_PTY_HELPER;
  assert.ok(helper.indexOf('os.environ.pop("AKRON_SI_NONCE"') > helper.indexOf('os.execv'));
});

for (const [kind, bin] of [['bash', '/bin/bash'], ['zsh', '/bin/zsh']]) {
  test(`real ${kind}: user rc and its children cannot see the nonce`, { skip: !fs.existsSync(bin) }, () => {
    const si = require('../electron/ide/shell-integration');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r13-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-r13h-'));
    const out = path.join(home, 'seen.txt');
    const rc = `printf 'rc[%s]\\n' "$AKRON_SI_NONCE" >> "${out}"; env | grep -c AKRON_SI_NONCE >> "${out}"\n`;
    fs.writeFileSync(path.join(home, kind === 'bash' ? '.bashrc' : '.zshrc'), rc);
    fs.writeFileSync(path.join(home, '.zshenv'), rc);
    const prep = si.prepareShellIntegration({ shellBin: bin, env: { HOME: home, PATH: process.env.PATH, TERM: 'dumb' }, baseDir: base });
    assert.equal(prep.enabled, true);
    assert.equal(prep.env.AKRON_SI_NONCE, prep.nonce);
    const r = spawnSync(bin, prep.args, { env: prep.env, input: 'env | grep -c AKRON_SI_NONCE; echo "v=$AKRON_SI_NONCE"; exit\n', encoding: 'utf8', timeout: 15000 });
    const seen = fs.readFileSync(out, 'utf8');
    assert.ok(!seen.includes(prep.nonce), 'rc files did not see the nonce: ' + seen);
    const outText = String(r.stdout || '').replace(/\x1b\][^\x07]*\x07/g, ''); // the nonce is meant to be in the OSC markers
    assert.ok(!outText.includes(prep.nonce), 'the shell session does not hold it in its environment');
    assert.match(outText, /(^|\n)v=\s*(\r?\n|$)/, 'variable is empty in the session');
    fs.rmSync(base, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
}
