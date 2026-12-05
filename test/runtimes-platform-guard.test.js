'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 2 Dec 2026: the Windows installer built on a Mac carried the Mac's tools (Mach-O Claude, Codex,
// Node, Git, Python: 2.4 GB that cannot run on Windows). Packaging now refuses that.
// Temp folders only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { checkRuntimesMatchPlatform } = require('../scripts/harden-fuses');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-guard-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
const ctx = (platform, appOutDir) => ({ electronPlatformName: platform, appOutDir, packager: { appInfo: { productFilename: 'Akron Code' }, executableName: 'akronbot' } });
function pkg(name, files) {
  const out = path.join(base, name);
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(out, 'resources', 'runtimes', rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return out;
}

test('a Windows package with Mac tools is refused, naming each tool', () => {
  const out = pkg('win-from-mac', {
    'claude-code/META.json': JSON.stringify({ id: 'claude-code', host: 'darwin-arm64' }),
    'node/bin/node': 'x', 'git/bin/git': 'x', 'python/bin/python3': 'x',
  });
  assert.throws(() => checkRuntimesMatchPlatform(ctx('win32', out)), (e) => /Packaging for win32/.test(e.message)
    && /claude-code \(built for darwin-arm64\)/.test(e.message) && /node \(no node\.exe for win32\)/.test(e.message)
    && /git \(no cmd\/git\.exe/.test(e.message) && /python \(no python\.exe/.test(e.message));
});

test('a Windows package with Windows tools passes, x64 tools in an arm64 package too (CI builds both on x64)', () => {
  const out = pkg('win-ok', {
    'claude-code/META.json': JSON.stringify({ id: 'claude-code', host: 'win32-x64' }),
    'node/node.exe': 'x', 'git/cmd/git.exe': 'x', 'python/python.exe': 'x',
  });
  assert.doesNotThrow(() => checkRuntimesMatchPlatform(ctx('win32', out)));
  const linux = pkg('linux-ok', { 'codex/META.json': JSON.stringify({ host: 'linux-x64' }), 'node/bin/node': 'x' });
  assert.doesNotThrow(() => checkRuntimesMatchPlatform(ctx('linux', linux)));
  assert.doesNotThrow(() => checkRuntimesMatchPlatform(ctx('win32', path.join(base, 'no-runtimes'))), 'a package without runtimes is fine');
});

test('wired into the after-pack hook, before the fuses are flipped', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'harden-fuses.js'), 'utf8');
  assert.match(src, /checkRuntimesMatchPlatform\(context\);\n\s+ensureUnpackedIcons\(context\);/);
  assert.ok(src.indexOf('checkRuntimesMatchPlatform(context);') < src.indexOf('await flipFuses('));
});
