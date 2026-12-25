'use strict';
require('./helpers/seal-home');
// Hunt 65, freeze 0: the first switch to the IDE asked for every language server with a stat per folder, name and
// extension: about 13,000 blocking file calls on Windows. Each search folder is now listed once per question.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const registry = require('../electron/ide/lsp-registry');
const lsp = require('../electron/ide/lsp');

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-fix65-lsp-')));
test.after(() => { lsp.configure({}); fs.rmSync(base, { recursive: true, force: true }); });
let n = 0;
const dir = (name) => { const d = path.join(base, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const bin = (d, name) => { fs.mkdirSync(d, { recursive: true }); const f = path.join(d, name); fs.writeFileSync(f, 'x', { mode: 0o755 }); return f; };

/** Runs fn and counts the synchronous file calls it makes. */
function counted(fn) {
  const names = ['statSync', 'existsSync', 'readFileSync', 'realpathSync', 'readdirSync', 'lstatSync'];
  const real = {};
  let calls = 0;
  for (const k of names) { real[k] = fs[k]; fs[k] = Object.assign(function countedCall(...a) { calls++; return real[k].apply(this, a); }, real[k]); }
  try { return { value: fn(), calls }; } finally { for (const k of names) fs[k] = real[k]; }
}

/** A PC with 15 PATH folders, a few of them real and holding servers. */
function windowsPc() {
  const found = [dir('p1'), dir('p2'), dir('p3')];
  const PATH = [...Array.from({ length: 12 }, (_, i) => path.join(base, 'missing', String(i))), ...found].join(';');
  const opts = { platform: 'win32', env: { PATH }, home: dir('home'), lspRoot: path.join(dir('lsp'), 'servers') };
  return { found, opts };
}

test('all languages are answered with a few dozen file calls, not thousands', () => {
  const { found, opts } = windowsPc();
  bin(found[0], 'gopls.exe');
  lsp.configure(opts);
  const ws = dir('ws');
  const status = counted(() => lsp.lspStatus(ws));
  assert.ok(Object.keys(status.value).length > 40);
  assert.equal(status.value.go.binary, path.join(found[0], 'gopls.exe'));
  assert.ok(status.calls < 150, `lspStatus made ${status.calls} file calls`);
  const servers = counted(() => lsp.lspServers(ws));
  assert.equal(servers.value.find((s) => s.serverId === 'gopls').installed, true);
  assert.ok(servers.calls < 150, `lspServers made ${servers.calls} file calls`);
});

test('the shared lookup finds exactly what a search for one name finds (folder order, extension order, case)', () => {
  const { found, opts } = windowsPc();
  bin(found[1], 'gopls.exe'); bin(found[2], 'gopls.cmd'); // the earlier folder wins
  bin(found[1], 'taplo'); bin(found[1], 'taplo.bat'); bin(found[1], 'taplo.exe'); // .exe before .bat before none
  bin(path.join(opts.lspRoot, 'bin'), 'zls.exe');
  bin(found[0], 'marksman.EXE'); // Windows does not care about case; other systems do
  fs.mkdirSync(path.join(found[0], 'clangd.exe')); bin(found[2], 'clangd.exe'); // a folder of that name is no program
  const ws = dir('ws');
  const lookup = registry.createLookup(ws, opts);
  for (const s of registry.listServers()) assert.equal(registry.findBinary(s.bin, ws, { ...opts, lookup }), registry.findBinary(s.bin, ws, opts), s.bin);
  const at = (name) => registry.findBinary(name, ws, { ...opts, lookup });
  assert.equal(at('gopls'), path.join(found[1], 'gopls.exe'));
  assert.equal(at('taplo'), path.join(found[1], 'taplo.exe'));
  assert.equal(at('zls'), path.join(opts.lspRoot, 'bin', 'zls.exe'));
  assert.equal(at('clangd'), path.join(found[2], 'clangd.exe'));
});

test('a server the user just installed is seen at the next question', () => {
  const { found, opts } = windowsPc();
  lsp.configure(opts);
  const ws = dir('ws');
  assert.equal(lsp.lspStatus(ws).go.available, false);
  bin(found[2], 'gopls.exe');
  assert.equal(lsp.lspStatus(ws).go.available, true);
});

test('an untrusted folder\'s own servers stay out, also through PATH; its Pyright venv still needs approval', () => {
  const { found, opts } = windowsPc();
  const ws = dir('ws');
  const own = path.join(ws, 'node_modules', '.bin');
  bin(own, 'gopls.exe');
  bin(found[0], 'pyright-langserver.cmd');
  fs.writeFileSync(path.join(ws, 'pyrightconfig.json'), '{ "venv": "x" }');
  const o = { ...opts, env: { PATH: `${own};${opts.env.PATH}` }, trusted: false, bundled: false };
  lsp.configure(o);
  const st = lsp.lspStatus(ws);
  assert.equal(st.go.available, false);
  assert.equal(st.python.available, false);
  assert.equal(registry.resolveServer('python', ws, o).needsApproval, true);
  lsp.configure({ ...o, trusted: true });
  assert.equal(lsp.lspStatus(ws).go.binary, path.join(own, 'gopls.exe'));
  assert.equal(lsp.lspStatus(ws).python.server, 'pyright');
});

test('a folder that cannot be listed is still asked file by file', { skip: process.platform === 'win32' || (process.getuid && process.getuid() === 0) }, () => {
  const { found, opts } = windowsPc();
  bin(found[0], 'gopls.exe');
  fs.chmodSync(found[0], 0o311); // may be entered, not listed
  try {
    lsp.configure(opts);
    assert.equal(lsp.lspStatus(dir('ws')).go.binary, path.join(found[0], 'gopls.exe'));
  } finally { fs.chmodSync(found[0], 0o755); }
});
