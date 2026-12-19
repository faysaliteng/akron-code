'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// LSP registry: shape, binary resolution order, rootPatterns detection, and that nothing
// installs a server unless the user asks (no network: installs use an injected runner).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const registry = require('../electron/ide/lsp-registry');
const lsp = require('../electron/ide/lsp');
const depManager = require('../electron/dep-manager');

const IS_WIN = process.platform === 'win32';

function tmpDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function fakeBin(dir, name, body = '') {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, IS_WIN ? name + '.cmd' : name);
  fs.writeFileSync(file, body || (IS_WIN ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n'));
  if (!IS_WIN) fs.chmodSync(file, 0o755);
  return file;
}

test('registry covers 25+ languages with well-formed server entries', () => {
  const langs = registry.listLanguages();
  assert.ok(langs.length >= 25, `expected 25+ languages, got ${langs.length}`);
  for (const must of ['typescript', 'javascript', 'python', 'go', 'rust', 'c', 'cpp', 'java', 'csharp', 'php', 'ruby', 'swift', 'kotlin',
    'lua', 'shell', 'yaml', 'json', 'html', 'css', 'vue', 'svelte', 'dockerfile', 'terraform', 'zig', 'elixir', 'haskell', 'scala',
    'dart', 'toml', 'markdown', 'sql']) {
    assert.ok(Array.isArray(registry.REGISTRY[must]) && registry.REGISTRY[must].length, `missing language ${must}`);
  }
  const byId = new Map();
  for (const [langId, servers] of Object.entries(registry.REGISTRY)) {
    for (const s of servers) {
      assert.equal(typeof s.id, 'string', `${langId}: id`);
      assert.ok(s.bin && typeof s.bin === 'string' && !/\s/.test(s.bin), `${s.id}: bin is a bare command name`);
      assert.ok(Array.isArray(s.args) && s.args.every((a) => typeof a === 'string'), `${s.id}: args`);
      assert.ok(Array.isArray(s.rootPatterns), `${s.id}: rootPatterns`);
      assert.ok(s.installCmd && typeof s.installCmd === 'object', `${s.id}: installCmd`);
      const variants = s.installCmd.kind ? [s.installCmd] : Object.values(s.installCmd);
      assert.ok(variants.length, `${s.id}: installCmd variants`);
      for (const v of variants) {
        assert.ok(registry.INSTALL_KINDS.has(v.kind), `${s.id}: install kind ${v.kind}`);
        if (v.kind === 'npm' || v.kind === 'pip' || v.kind === 'gem') assert.ok(Array.isArray(v.packages) && v.packages.length, `${s.id}: packages`);
        if (v.kind === 'go') assert.match(v.module, /@/);
        if (v.kind === 'brew') assert.ok(v.formula);
        if (v.kind === 'dotnet') assert.ok(v.tool);
        if (v.kind === 'rustup') assert.ok(v.component);
        if (v.kind === 'exec') assert.ok(v.cmd && Array.isArray(v.args));
        if (v.kind === 'manual') assert.ok(v.hint || v.url);
      }
      if (byId.has(s.id)) assert.equal(byId.get(s.id), s, `${s.id}: one definition per server id`);
      byId.set(s.id, s);
    }
  }
  // Every server's install plan is computable on every platform without running anything.
  for (const s of registry.listServers()) {
    for (const platform of ['darwin', 'linux', 'win32']) {
      const plan = registry.buildInstallPlan(s.installCmd, { platform, lspRoot: '/nonexistent/lsp' });
      assert.ok(plan.ok || plan.manual || plan.error, `${s.id}/${platform}: plan`);
      if (plan.ok) assert.ok(plan.steps.length && plan.steps.every((st) => typeof st.cmd === 'string' && Array.isArray(st.args)));
    }
  }
  assert.equal(fs.existsSync('/nonexistent/lsp'), false, 'buildInstallPlan never touches the disk');
});

test('files map to registry languages and LSP languageIds', () => {
  assert.equal(registry.normalizeLanguage('typescript', '/p/a.tsx'), 'typescript');
  assert.equal(registry.lspLanguageIdFor('typescript', '/p/a.tsx'), 'typescriptreact');
  assert.equal(registry.lspLanguageIdFor('javascript', '/p/a.jsx'), 'javascriptreact');
  assert.equal(registry.normalizeLanguage('plaintext', '/p/App.vue'), 'vue');
  assert.equal(registry.normalizeLanguage('ini', '/p/pyproject.toml'), 'toml');
  assert.equal(registry.normalizeLanguage('hcl', '/p/main.tf'), 'terraform');
  assert.equal(registry.normalizeLanguage('plaintext', '/p/Dockerfile'), 'dockerfile');
  assert.equal(registry.normalizeLanguage('plaintext', '/p/Dockerfile.prod'), 'dockerfile');
  assert.equal(registry.normalizeLanguage('plaintext', '/p/Gemfile'), 'ruby');
  assert.equal(registry.normalizeLanguage('shell'), 'shell');
  assert.equal(registry.lspLanguageIdFor('shell', '/p/x.sh'), 'shellscript');
  assert.equal(registry.normalizeLanguage('plaintext', '/p/notes.txt'), null);
  assert.equal(registry.normalizeLanguage('unknown-lang-xyz'), null);
  for (const [langId, meta] of Object.entries(registry.LANGUAGES)) {
    assert.equal(registry.normalizeLanguage(langId), langId);
    for (const ext of meta.extensions || []) assert.ok(registry.normalizeLanguage('', '/p/f' + ext), `${ext} resolves`);
  }
});

test('binaries resolve from workspace node_modules/.bin, then PATH, then ~/.autobot/lsp-servers', () => {
  const root = tmpDir('akron-lsp-order-');
  try {
    const ws = path.join(root, 'ws');
    const pathDir = path.join(root, 'pathbin');
    const lspRoot = path.join(root, 'lsp-servers');
    // bundled:false isolates this from the app's shipped vendor/lsp-servers (present only after a
    // local dist build, absent on CI); this subtest checks the workspace/PATH/lspRoot order, not the
    // bundled servers — those have their own subtest below. Without it the test is non-deterministic.
    const opts = { env: { PATH: pathDir }, lspRoot, wellKnown: false, trusted: true, bundled: false }; // the folder is allowed (an untrusted one is tested in project-files-rehunt4)
    const name = 'yaml-language-server';

    const order = registry.searchDirs(ws, opts);
    assert.deepEqual(order.slice(0, 3), [path.join(ws, 'node_modules', '.bin'), pathDir, path.join(lspRoot, 'node_modules', '.bin')]);

    assert.equal(registry.findBinary(name, ws, opts), null);
    const inLspRoot = fakeBin(path.join(lspRoot, 'node_modules', '.bin'), name);
    assert.equal(registry.findBinary(name, ws, opts), inLspRoot);
    const inPath = fakeBin(pathDir, name);
    assert.equal(registry.findBinary(name, ws, opts), inPath);
    const inWs = fakeBin(path.join(ws, 'node_modules', '.bin'), name);
    assert.equal(registry.findBinary(name, ws, opts), inWs);

    // Go / gem / dotnet installs land in lsp-servers/bin, pip in lsp-servers/venv.
    const goBin = fakeBin(path.join(lspRoot, 'bin'), 'gopls');
    assert.equal(registry.findBinary('gopls', ws, opts), goBin);

    // Preference order inside a language: first resolvable candidate wins.
    const pylsp = fakeBin(path.join(lspRoot, IS_WIN ? 'venv/Scripts' : 'venv/bin'), 'pylsp');
    let r = registry.resolveServer('python', ws, opts);
    assert.equal(r.server.id, 'pylsp');
    assert.equal(r.binPath, pylsp);
    const pyright = fakeBin(pathDir, 'pyright-langserver');
    r = registry.resolveServer('python', ws, opts);
    assert.equal(r.server.id, 'pyright');
    assert.equal(r.binPath, pyright);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('rootPatterns pick the nearest project root inside the workspace', () => {
  const ws = tmpDir('akron-lsp-root-');
  try {
    const w = (rel, body = '') => { const f = path.join(ws, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
    w('package.json', '{}');
    w('packages/api/tsconfig.json', '{}');
    const tsFile = w('packages/api/src/deep/index.ts');
    const rootTs = w('scripts/build.ts');
    w('services/billing/go.mod', 'module x');
    const goFile = w('services/billing/cmd/main.go');
    w('dotnet/App/App.csproj', '<Project/>');
    const csFile = w('dotnet/App/Program.cs');
    const shFile = w('tools/run.sh');

    const ts = registry.REGISTRY.typescript[0].rootPatterns;
    assert.equal(registry.detectRoot(tsFile, ws, ts), path.join(ws, 'packages', 'api'));
    assert.equal(registry.detectRoot(rootTs, ws, ts), ws);
    assert.equal(registry.detectRoot(goFile, ws, registry.REGISTRY.go[0].rootPatterns), path.join(ws, 'services', 'billing'));
    assert.equal(registry.detectRoot(csFile, ws, registry.REGISTRY.csharp[0].rootPatterns), path.join(ws, 'dotnet', 'App'), 'glob *.csproj');
    assert.equal(registry.detectRoot(shFile, ws, registry.REGISTRY.shell[0].rootPatterns), ws, 'no patterns -> workspace');
    assert.equal(registry.detectRoot(goFile, ws, ['Cargo.toml']), ws, 'no match -> workspace, never above it');
    assert.equal(registry.detectRoot(null, ws, ts), ws);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('missing servers are reported with an install hint and never auto-installed', async () => {
  const root = tmpDir('akron-lsp-noinstall-');
  const lspRoot = path.join(root, 'lsp-servers');
  const ws = path.join(root, 'ws');
  fs.mkdirSync(ws);
  const calls = [];
  const saved = { a: depManager.installRegistryServer, b: depManager.installLspServer };
  depManager.installRegistryServer = async (...a) => { calls.push(['installRegistryServer', ...a]); return { ok: false }; };
  depManager.installLspServer = async (...a) => { calls.push(['installLspServer', ...a]); return { ok: false }; };
  lsp.configure({ env: { PATH: path.join(root, 'empty') }, lspRoot, wellKnown: false, bundled: false });
  try {
    for (const [langId, meta] of Object.entries(registry.LANGUAGES)) {
      const file = path.join(ws, 'f' + meta.extensions[0]);
      const res = await lsp.lspEnsure(ws, langId, () => {}, null, file);
      assert.equal(res.ok, true, langId);
      assert.equal(res.available, false, `${langId} has no server`);
      assert.equal(res.langId, langId);
      assert.ok(res.missing && res.missing.serverId && res.missing.install, `${langId}: install hint`);
      const n = await lsp.lspNotify(ws, langId, 'textDocument/didOpen', { file, textDocument: { languageId: langId, version: 1, text: '' } });
      assert.equal(n.available, false);
      const q = await lsp.lspRequest(ws, langId, 'textDocument/completion', { file, textDocument: {}, position: { line: 0, character: 0 } });
      assert.equal(q.available, false);
    }
    const status = lsp.lspStatus(ws);
    assert.ok(Object.values(status).every((s) => s.available === false && s.missing));
    assert.ok(lsp.lspServers(ws).every((s) => s.installed === false && typeof s.install === 'string'));
    assert.deepEqual(calls, [], 'no installer was called');
    assert.equal(fs.existsSync(lspRoot), false, 'nothing was written to ~/.autobot/lsp-servers');
  } finally {
    depManager.installRegistryServer = saved.a;
    depManager.installLspServer = saved.b;
    lsp.configure({});
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('explicit install runs only the registry argv (injected runner, no network)', async () => {
  const lspRoot = tmpDir('akron-lsp-install-');
  try {
    const ran = [];
    const runner = async (cmd, args, opts) => {
      ran.push({ cmd: path.basename(cmd), args, env: opts.env });
      fakeBin(path.join(lspRoot, 'bin'), 'gopls');
      return { ok: true, stdout: '', stderr: '' };
    };
    const res = await depManager.installRegistryServer('gopls', { lspRoot, runner });
    assert.equal(res.ok, true);
    assert.equal(ran.length, 1);
    assert.deepEqual(ran[0].args, ['install', 'golang.org/x/tools/gopls@latest']);
    assert.equal(ran[0].env.GOBIN, path.join(lspRoot, 'bin'));

    let runs = 0;
    const counting = async () => { runs++; return { ok: true }; };
    const manual = await depManager.installRegistryServer('sourcekit-lsp', { lspRoot, runner: counting });
    assert.equal(manual.ok, false);
    assert.equal(manual.manual, true);
    assert.match(manual.error, /Install manually/);
    const unknown = await depManager.installRegistryServer('rm -rf /', { lspRoot, runner: counting });
    assert.equal(unknown.ok, false);
    assert.equal(runs, 0);

    const failing = await depManager.installRegistryServer('rust-analyzer', { lspRoot, runner: async () => ({ ok: false, stderr: 'spawn rustup ENOENT' }) });
    assert.equal(failing.ok, false);
    assert.match(failing.error, /rustup is not installed/);

    // Settings → Runtimes lists registry servers alongside the npm ones.
    const st = depManager.getDependenciesStatus({ lspRoot });
    const ids = st.lspServers.map((s) => s.id);
    for (const id of ['typescript', 'python', 'web', 'gopls', 'rust-analyzer', 'clangd', 'jdtls', 'csharp-ls', 'intelephense', 'ruby-lsp', 'zls', 'marksman']) {
      assert.ok(ids.includes(id), `status lists ${id}`);
    }
    assert.equal(new Set(ids).size, ids.length, 'no duplicate entries');
    assert.ok(!ids.includes('vscode-html-language-server'), 'covered by the bundled web entry');
  } finally {
    fs.rmSync(lspRoot, { recursive: true, force: true });
  }
});

test('registry server end to end: document sync, server requests, capability gating', { skip: IS_WIN }, async () => {
  const root = tmpDir('akron-lsp-e2e-');
  const ws = path.join(root, 'ws');
  const script = `#!${process.execPath}
let buf = Buffer.alloc(0);
const docs = {};
const state = { versions: [], config: null, opened: 0 };
const send = (o) => { const s = JSON.stringify(o); process.stdout.write('Content-Length: ' + Buffer.byteLength(s) + '\\r\\n\\r\\n' + s); };
process.stdin.on('data', (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    const i = buf.indexOf('\\r\\n\\r\\n'); if (i < 0) break;
    const len = parseInt(/Content-Length: (\\d+)/i.exec(buf.subarray(0, i).toString())[1], 10);
    if (buf.length < i + 4 + len) break;
    const m = JSON.parse(buf.subarray(i + 4, i + 4 + len).toString()); buf = buf.subarray(i + 4 + len);
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { capabilities: { completionProvider: { resolveProvider: true, triggerCharacters: ['.'] }, hoverProvider: true } } });
    else if (m.method === 'initialized') send({ jsonrpc: '2.0', id: 900, method: 'workspace/configuration', params: { items: [{ section: 'yaml' }, { section: 'nope' }] } });
    else if (m.id === 900 && !m.method) state.config = m.result;
    else if (m.method === 'textDocument/didOpen') { state.opened++; docs[m.params.textDocument.uri] = m.params.textDocument.text; state.versions.push(m.params.textDocument.version); state.languageId = m.params.textDocument.languageId; }
    else if (m.method === 'textDocument/didChange') { docs[m.params.textDocument.uri] = m.params.contentChanges[0].text; state.versions.push(m.params.textDocument.version); }
    else if (m.method === 'textDocument/completion') send({ jsonrpc: '2.0', id: m.id, result: { isIncomplete: false, items: [{ label: 'len' + (docs[m.params.textDocument.uri] || '').length }] } });
    else if (m.method === 'akron/state') send({ jsonrpc: '2.0', id: m.id, result: state });
    else if (m.id != null && m.method) send({ jsonrpc: '2.0', id: m.id, result: null });
  }
});
`;
  fakeBin(path.join(ws, 'node_modules', '.bin'), 'yaml-language-server', script);
  const file = path.join(ws, 'conf', 'app.yaml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'a: 1\n');
  lsp.configure({ env: { PATH: path.join(root, 'empty') }, lspRoot: path.join(root, 'lsp'), wellKnown: false, trusted: true });
  try {
    const ensured = await lsp.lspEnsure(ws, 'yaml', null, null, file);
    assert.equal(ensured.running, true);
    assert.equal(ensured.serverId, 'yaml-language-server');
    assert.equal(ensured.root, ws);

    // Request before any didOpen: the renderer is asked to resend with the buffer.
    const first = await lsp.lspRequest(ws, 'yaml', 'textDocument/completion', { file, textDocument: {}, position: { line: 0, character: 0 } });
    assert.equal(first.needsSync, true);

    await lsp.lspNotify(ws, 'yaml', 'textDocument/didOpen', { file, textDocument: { languageId: 'yaml', version: 1, text: 'a: 1\n' } });
    await lsp.lspNotify(ws, 'yaml', 'textDocument/didChange', { file, textDocument: { version: 7 }, contentChanges: [{ text: 'a: 12\n' }] });
    await lsp.lspNotify(ws, 'yaml', 'textDocument/didChange', { file, textDocument: { version: 3 }, contentChanges: [{ text: 'a: 12\n' }] }); // same text: skipped
    const withSync = await lsp.lspRequest(ws, 'yaml', 'textDocument/completion', { file, textDocument: {}, position: { line: 0, character: 0 }, syncText: 'a: 123456\n' });
    assert.equal(withSync.ok, true);
    assert.equal(withSync.result.items[0].label, 'len10', 'server saw the synced buffer before answering');
    assert.deepEqual(withSync.triggerCharacters, ['.']);

    const unsupported = await lsp.lspRequest(ws, 'yaml', 'textDocument/rename', { file, textDocument: {}, position: { line: 0, character: 0 }, newName: 'b' });
    assert.equal(unsupported.unsupported, true, 'capability gating: no request sent for rename');

    const st = (await lsp.lspRequest(ws, 'yaml', 'akron/state', {})).result;
    assert.deepEqual(st.versions, [1, 2, 3], 'versions are monotonic and owned by the bridge');
    assert.equal(st.opened, 1);
    assert.equal(st.languageId, 'yaml');
    assert.deepEqual(st.config, [registry.findServerById('yaml-language-server').settings.yaml, null], 'workspace/configuration answered from registry settings');

    // didSave / didClose arrive as { file } only (IdeWorkbench) and still reach the server.
    await lsp.lspNotify(ws, 'yaml', 'textDocument/didSave', { file, text: 'a: 123456\n' });
    await lsp.lspNotify(ws, 'yaml', 'textDocument/didClose', { file });
    const afterClose = await lsp.lspRequest(ws, 'yaml', 'textDocument/completion', { file, textDocument: {}, position: { line: 0, character: 0 } });
    assert.equal(afterClose.needsSync, true, 'closed documents must be re-synced before requests');

    assert.equal(lsp.lspStatus(ws).yaml.running, true);
    lsp.lspRestart('yaml-language-server');
    assert.equal(lsp.lspStatus(ws).yaml.running, false);
  } finally {
    lsp.lspStopAll();
    lsp.configure({});
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('R, Julia, Nim, CMake and Protocol Buffers: files, servers, launch args and install plans', () => {
  const lang = (f) => registry.normalizeLanguage('plaintext', f);
  assert.equal(lang('/p/analysis.r'), 'r');
  assert.equal(lang('/p/analysis.R'), 'r');
  assert.equal(lang('/p/report.Rmd'), 'r');
  assert.equal(registry.lspLanguageIdFor('r', '/p/report.Rmd'), 'rmd');
  assert.equal(registry.lspLanguageIdFor('r', '/p/analysis.R'), 'r');
  assert.equal(lang('/p/src/Model.jl'), 'julia');
  assert.equal(lang('/p/main.nim'), 'nim');
  assert.equal(lang('/p/config.nims'), 'nim');
  assert.equal(lang('/p/CMakeLists.txt'), 'cmake');
  assert.equal(lang('/p/cmake/FindFoo.cmake'), 'cmake');
  assert.equal(lang('/p/notes.txt'), null, 'only CMakeLists.txt, not every .txt');
  assert.equal(lang('/p/api/v1/user.proto'), 'proto');
  assert.equal(registry.normalizeLanguage('protobuf'), 'proto');

  const ids = (l) => registry.REGISTRY[l].map((s) => s.id);
  assert.deepEqual(ids('r'), ['r-languageserver']);
  assert.deepEqual(ids('julia'), ['julia-languageserver']);
  assert.deepEqual(ids('nim'), ['nimlangserver']);
  assert.deepEqual(ids('cmake'), ['neocmakelsp', 'cmake-language-server']);
  assert.deepEqual(ids('proto'), ['buf', 'protols']);

  const srv = (id) => registry.findServerById(id);
  assert.deepEqual([srv('r-languageserver').bin, ...srv('r-languageserver').args], ['R', '--no-echo', '-e', 'languageserver::run()']);
  assert.deepEqual(srv('julia-languageserver').args.slice(-2), ['-e', 'using LanguageServer; runserver()']);
  assert.deepEqual(srv('neocmakelsp').args, ['stdio']);
  assert.deepEqual(srv('buf').args, ['lsp', 'serve']);

  const plan = (id, platform = 'darwin') => registry.buildInstallPlan(srv(id).installCmd, { platform, lspRoot: '/nonexistent/lsp' });
  assert.equal(plan('nimlangserver').display, 'nimble install -g nimlangserver');
  assert.equal(plan('neocmakelsp').display, 'cargo install neocmakelsp');
  assert.equal(plan('protols').display, 'cargo install protols');
  assert.equal(plan('buf').display, 'brew install bufbuild/buf/buf');
  assert.equal(plan('buf', 'win32').manual, true);
  assert.deepEqual(plan('cmake-language-server').steps.at(-1).args.slice(-1), ['cmake-language-server']);
  assert.match(plan('r-languageserver').display, /^R --no-echo -e .*install\.packages\(\\?"languageserver/);
  assert.match(plan('julia-languageserver').display, /^julia -e .*Pkg\.add\(\\?"LanguageServer/);
  assert.equal(fs.existsSync('/nonexistent/lsp'), false);

  // Resolution picks the first installed candidate (CMake: neocmakelsp, else cmake-language-server).
  const root = tmpDir('akron-lsp-new-');
  try {
    const bin = path.join(root, 'bin');
    const opts = { env: { PATH: bin }, lspRoot: path.join(root, 'lsp'), wellKnown: false };
    assert.equal(registry.resolveServer('cmake', path.join(root, 'ws'), opts).server, null);
    fakeBin(bin, 'cmake-language-server');
    assert.equal(registry.resolveServer('cmake', path.join(root, 'ws'), opts).server.id, 'cmake-language-server');
    fakeBin(bin, 'neocmakelsp');
    assert.equal(registry.resolveServer('cmake', path.join(root, 'ws'), opts).server.id, 'neocmakelsp');
    fakeBin(bin, 'protols');
    assert.equal(registry.resolveServer('proto', path.join(root, 'ws'), opts).server.id, 'protols');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.ok(registry.listLanguages().length >= 49);
});

test('servers shipped in the app are found last, and only when the user has none', () => {
  const root = tmpDir('akron-lsp-bundled-');
  const prev = process.env.AKRON_BUNDLED_LSP_ROOT;
  try {
    const bundle = path.join(root, 'bundle');
    process.env.AKRON_BUNDLED_LSP_ROOT = bundle;
    const ws = path.join(root, 'ws');
    const lspRoot = path.join(root, 'lsp-servers');
    const opts = { env: { PATH: path.join(root, 'empty') }, lspRoot, wellKnown: false };
    const shipped = fakeBin(path.join(bundle, 'node_modules', '.bin'), 'pyright-langserver');
    assert.equal(registry.bundledLspBinDir(), path.join(bundle, 'node_modules', '.bin'));
    assert.equal(registry.searchDirs(ws, opts).slice(-1)[0], path.join(bundle, 'node_modules', '.bin'), 'searched last');
    let r = registry.resolveServer('python', ws, opts);
    assert.equal(r.server.id, 'pyright');
    assert.equal(r.binPath, shipped, 'nothing installed: the shipped Pyright');
    const mine = fakeBin(path.join(lspRoot, IS_WIN ? 'venv/Scripts' : 'venv/bin'), 'pylsp');
    r = registry.resolveServer('python', ws, opts);
    assert.equal(r.server.id, 'pylsp', 'a server the user installed wins over the shipped one');
    assert.equal(r.binPath, mine);
    assert.equal(registry.resolveServer('python', ws, { ...opts, bundled: false }).server.id, 'pylsp');
    // The servers get the app's Node last on PATH.
    const env = registry.serverEnv(shipped, { ...opts, env: { PATH: '/usr/bin' } });
    assert.ok(env.PATH.startsWith('/usr/bin'), 'the user PATH comes first');
    assert.ok(env.PATH.includes(path.join(bundle, 'node_modules', '.bin')));
  } finally {
    if (prev === undefined) delete process.env.AKRON_BUNDLED_LSP_ROOT; else process.env.AKRON_BUNDLED_LSP_ROOT = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
