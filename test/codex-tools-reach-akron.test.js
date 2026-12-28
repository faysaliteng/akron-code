'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 F12 and F13 (5 Dec 2026, Browser Bot round 21): on Codex (GPT-6-Luna) the agent answered
// "I couldn't open the Akron Browser Bot because its code-mode host executable is missing".
// F12: Codex 0.17x runs MCP tools through codex-code-mode-host, which it looks for beside bin/codex; Akron's
//      runtime had it only in vendor/<triple>/bin (and the bundled copy's bin/codex is a plain file).
// F13: with that fixed, Codex refused each Akron tool: "MCP tool call requires approval, but approval policy
//      is never". Akron's bridge decides itself what needs the user's yes, so Codex approves the akron server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'akron-f12-')); }

function fakeCodexPackage(root, triple) {
  const b = path.join(root, 'vendor', triple, 'bin');
  fs.mkdirSync(b, { recursive: true });
  fs.writeFileSync(path.join(b, 'codex'), '#!/bin/sh\necho codex-cli 0.174.0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(b, 'codex-code-mode-host'), '#!/bin/sh\n', { mode: 0o755 });
  fs.mkdirSync(path.join(root, 'vendor', triple, 'codex-path'), { recursive: true });
}

test('F12: staging Codex puts codex-code-mode-host beside bin/codex', { skip: process.platform === 'win32' }, async () => {
  const { DESCRIPTORS, vendorTriple } = require('../electron/runtimes');
  const d = DESCRIPTORS.find((x) => x.id === 'codex');
  const triple = vendorTriple(process.platform, process.arch);
  const pkg = tmp(); const dest = path.join(tmp(), '0.174.0');
  fakeCodexPackage(pkg, triple);
  await d.stage(pkg, dest, { platform: process.platform, arch: process.arch });
  const host = path.join(dest, 'bin', 'codex-code-mode-host');
  assert.ok(fs.existsSync(host), 'the host is in bin/');
  assert.equal(fs.readlinkSync(host), path.join('..', 'vendor', triple, 'bin', 'codex-code-mode-host'), 'a relative link');
  assert.equal(fs.readlinkSync(path.join(dest, 'bin', 'codex')), path.join('..', 'vendor', triple, 'bin', 'codex'));
  // A copy that follows links (scripts/vendor-runtimes.js copies with dereference) keeps the host in bin/.
  const copy = path.join(tmp(), 'copy');
  fs.cpSync(dest, copy, { recursive: true, dereference: true });
  assert.ok(fs.statSync(path.join(copy, 'bin', 'codex-code-mode-host')).isFile());
});

test('F12: a runtime staged before the fix is repaired in place when Akron resolves it', { skip: process.platform === 'win32' }, async () => {
  const { DESCRIPTORS, createRuntimes, vendorTriple } = require('../electron/runtimes');
  const d = DESCRIPTORS.find((x) => x.id === 'codex');
  assert.equal(typeof d.repair, 'function');
  const triple = vendorTriple(process.platform, process.arch);
  const user = tmp();
  const ver = path.join(user, 'runtimes', 'codex', '0.174.0');
  fakeCodexPackage(ver, triple);
  fs.mkdirSync(path.join(ver, 'bin'));
  fs.copyFileSync(path.join(ver, 'vendor', triple, 'bin', 'codex'), path.join(ver, 'bin', 'codex')); // the old, copied layout
  fs.chmodSync(path.join(ver, 'bin', 'codex'), 0o755);
  fs.writeFileSync(path.join(ver, 'VERSION'), '0.174.0\n');
  const rt = createRuntimes({ userDir: user, bundledDir: '', onEvent: () => {} });
  // point "current" the way the module does
  const cur = path.join(user, 'runtimes', 'codex', 'current');
  try { fs.symlinkSync('0.174.0', cur); } catch (_) {}
  fs.writeFileSync(path.join(user, 'runtimes', 'codex', 'current.ptr'), '0.174.0');
  const r = await rt.resolve('codex');
  assert.equal(r.source, 'installed');
  assert.ok(fs.existsSync(path.join(ver, 'bin', 'codex-code-mode-host')), 'the host was put beside bin/codex');
  const again = await d.repair(ver, process.platform);
  assert.deepEqual(again, [], 'nothing to do the second time');
});

test('F13: Codex turns approve the akron server, only when config.toml has it', () => {
  const tb = require('../electron/tool-bridge');
  const dir = tmp();
  const file = path.join(dir, 'config.toml');
  assert.deepEqual(tb.codexMcpArgs(file), [], 'no config.toml: nothing (an override for a missing server stops Codex)');
  fs.writeFileSync(file, '[mcp_servers.rea]\ncommand = "rea"\n');
  assert.deepEqual(tb.codexMcpArgs(file), []);
  fs.writeFileSync(file, '[mcp_servers.akron]\nurl = "http://127.0.0.1:8768/mcp"\nbearer_token_env_var = "AKRON_BRIDGE_TOKEN"\n');
  assert.deepEqual(tb.codexMcpArgs(file), ['-c', 'mcp_servers.akron.default_tools_approval_mode="approve"']);
});

test('F13 (source): codex exec, the stdin form and the app-server all carry it', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8');
  const cli = read('cli-runner.js');
  // The per-turn form also names the opt-in bridge groups the request asks for (tool-bridge optInGroupsFor).
  assert.equal((cli.match(/\['exec', '--json', '--skip-git-repo-check', '-C', cwd, \.\.\.require\('\.\/extra-folders'\)\.args\(cwd\), \.\.\.require\('\.\/tool-bridge'\)\.codexMcpArgs\(\)\]/g) || []).length, 1);
  assert.equal((cli.match(/\['exec', '--json', '--skip-git-repo-check', '-C', cwd, \.\.\.require\('\.\/extra-folders'\)\.args\(cwd\), \.\.\.tb\.codexMcpArgs\(undefined, undefined, \[\.\.\.tb\.optInGroupsFor\(prompt\), \.\.\.\(isSingleTurn \|\| opts\.leanTurn \? \[\] : \['plan'\]\)\], opts\.convId\)\]/g) || []).length, 1);
  assert.ok(read('codex-app-server.js').includes("bin, ['app-server', ...require('./tool-bridge').codexMcpArgs(undefined, undefined, ['plan'], convId)]"));
});
