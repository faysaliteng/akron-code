'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 6 of docs/PRODUCTION-READY.md (Gemini audit claims 5-7): Windows parity.
//  - secrets: the AES key is wrapped with DPAPI on Windows (file modes mean nothing there)
//  - shell sandbox: commands run at LOW integrity (Chrome / IE protected-mode model)
//  - dev server: port ownership from Get-NetTCPConnection + the owner's command line
// Runs on any OS: DPAPI is faked, Windows paths use path.win32, nothing touches ~/.autobot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function freshSecretStore(home) {
  process.env.AUTOBOT_HOME = home;
  delete require.cache[require.resolve('../electron/secretstore')];
  return require('../electron/secretstore');
}
// A stand-in for DPAPI: reversible, and visibly not the plain text.
const fakeDpapi = {
  encryptString: (s) => Buffer.from('DPAPI:' + String(s).split('').reverse().join(''), 'utf8'),
  decryptString: (b) => { const t = Buffer.from(b).toString('utf8'); if (!t.startsWith('DPAPI:')) throw new Error('not ours'); return t.slice(6).split('').reverse().join(''); },
};

test('secrets: a new key is created DPAPI-wrapped, with no plain key file', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'win-parity-'));
  const ss = freshSecretStore(home);
  ss._setDpapiForTest(fakeDpapi);
  ss.set('openai', 'sk-test-123');
  assert.equal(fs.existsSync(path.join(home, 'master.key')), false, 'no plain key');
  const wrapped = fs.readFileSync(path.join(home, 'master.key.dpapi'), 'utf8').trim();
  assert.ok(!/^[0-9a-f]{64}$/i.test(wrapped), 'the stored key is not the raw hex');
  ss._setDpapiForTest(fakeDpapi); // drop the cached key: it must unwrap from disk
  assert.equal(ss.get('openai'), 'sk-test-123');
  assert.equal(ss.status().keyProtection, 'windows-dpapi');
  assert.equal(ss.status().backend, 'aes-256-gcm+dpapi');
});

test('secrets: an existing plain key moves under DPAPI and old secrets still open', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'win-parity-'));
  let ss = freshSecretStore(home);
  ss._setDpapiForTest(null); // an older build, or before safeStorage was ready
  ss.set('anthropic', 'sk-ant-test');
  assert.ok(fs.existsSync(path.join(home, 'master.key')));
  ss = freshSecretStore(home);
  ss._setDpapiForTest(fakeDpapi);
  const r = ss.protectMasterKey();
  assert.equal(r.protected, true);
  assert.equal(r.migrated, true);
  assert.equal(fs.existsSync(path.join(home, 'master.key')), false, 'plain copy removed');
  assert.ok(fs.existsSync(path.join(home, 'master.key.dpapi')));
  ss._setDpapiForTest(fakeDpapi);
  assert.equal(ss.get('anthropic'), 'sk-ant-test');
});

test('secrets: a wrapped key is never replaced when DPAPI is unavailable', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'win-parity-'));
  let ss = freshSecretStore(home);
  ss._setDpapiForTest(fakeDpapi);
  ss.set('k', 'v');
  ss = freshSecretStore(home);
  ss._setDpapiForTest(null);
  assert.equal(ss.get('k'), null, 'unreadable for now, not lost');
  assert.throws(() => ss.set('k2', 'v2'));
  assert.equal(fs.existsSync(path.join(home, 'master.key')), false, 'no new plain key that would orphan the secrets');
  ss._setDpapiForTest(fakeDpapi);
  assert.equal(ss.get('k'), 'v');
});

test('shell sandbox: low-integrity wrapper with an encoded PowerShell command', () => {
  const ws = require('../electron/win-sandbox');
  assert.equal(ws.wrap('echo hi', { exists: () => false }), null, 'no helper yet: caller falls back');
  const calls = [];
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-'));
  const w = ws.wrap('Write-Output "a b"; npm test', { cwd, helper: 'C:/x/akron-lowil.exe', exists: () => true, exec: (f, a) => calls.push([f, ...a]) });
  assert.equal(w.sandboxed, true);
  assert.equal(w.backend, 'windows-low-integrity');
  assert.equal(w.file, 'C:/x/akron-lowil.exe');
  assert.equal(w.args[0], path.resolve(cwd));
  const m = /^powershell\.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand (\S+)$/.exec(w.args[1]);
  assert.ok(m, w.args[1]);
  assert.equal(Buffer.from(m[1], 'base64').toString('utf16le'), `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; Write-Output "a b"; npm test`);
  assert.deepEqual(calls[0], ['icacls', path.resolve(cwd), '/setintegritylevel', '(OI)(CI)L'], 'workspace labelled low');
  assert.match(w.env.TEMP, /LocalLow[\\/]AkronCode[\\/]tmp$/);
  const ro = ws.wrap('dir', { cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'ro-')), profile: 'read-only', helper: 'C:/x/h.exe', exists: () => true, exec: () => { throw new Error('read-only must not label'); } });
  assert.equal(ro.sandboxed, true);
  assert.match(ws.wrap('x', { cwd, profile: 'strict-isolated', helper: 'h', exists: () => true, exec: () => {} }).note, /network is not blocked/);
});

test('shell sandbox: never labels a drive root, the home folder or system folders', () => {
  const ws = require('../electron/win-sandbox');
  assert.equal(ws.isUnsafeToLabel(path.parse(process.cwd()).root), true);
  assert.equal(ws.isUnsafeToLabel(process.env.USERPROFILE || os.homedir()), true);
  assert.equal(ws.isUnsafeToLabel(path.join(os.homedir(), 'projects', 'app')), false);
  assert.equal(ws.labelWorkspace(os.homedir(), { exec: () => { throw new Error('must not run'); } }), false);
});

test('shell sandbox: the C# helper lowers the token to low integrity and keeps the standard handles', () => {
  const src = require('../electron/win-sandbox').HELPER_SOURCE;
  assert.match(src, /ConvertStringSidToSid\("S-1-16-4096"/, 'low mandatory level');
  assert.match(src, /SetTokenInformation\(low, TokenIntegrityLevel/);
  assert.match(src, /CreateProcessAsUser\(low, null, new StringBuilder\(args\[1\]\), IntPtr\.Zero, IntPtr\.Zero, true/);
  assert.match(src, /STARTF_USESTDHANDLES/);
  const os1 = fs.readFileSync(path.join(__dirname, '..', 'electron', 'os-sandbox.js'), 'utf8');
  assert.match(os1, /const low = require\('\.\/win-sandbox'\)\.wrap\(cmd, \{ cwd: absCwd, profile: prof \}\);\s*if \(low\) return low;/);
  const sb = fs.readFileSync(path.join(__dirname, '..', 'electron', 'sandbox.js'), 'utf8');
  assert.match(sb, /if \(opts\.profile \|\| pol\.osEnforce \|\| process\.platform === 'win32'\)/);
  const tools = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  assert.match(tools, /sandbox\.wrapShell\(command, \{ dangerouslyDisableSandbox, cwd: dir \}\)/);
  assert.match(tools, /env: \{ \.\.\.bundledNodePathEnv\(\), \.\.\.\(wrapped\.env \|\| \{\}\) \}/);
});

test('dev server: Windows listeners are owned by a command line inside the project', () => {
  const d = require('../electron/devserver');
  const rows = d.parseWindowsListeners(JSON.stringify({
    c: [{ LocalPort: 5173, OwningProcess: 42 }, { LocalPort: 3001, OwningProcess: 7 }, { LocalPort: 5173, OwningProcess: 42 }],
    p: [{ ProcessId: 42, Name: 'node.exe', CommandLine: '"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\me\\proj\\node_modules\\vite\\bin\\vite.js' },
        { ProcessId: 7, Name: 'FreeLLMAPI.exe', CommandLine: 'C:\\Apps\\FreeLLMAPI.exe' }],
  }));
  assert.equal(rows.length, 2, 'duplicate listener rows collapse');
  assert.equal(rows[0].command, 'node');
  assert.equal(d.cmdlineInProject(rows[0].cmdline, 'C:\\Users\\me\\proj'), true);
  assert.equal(d.cmdlineInProject(rows[1].cmdline, 'C:\\Users\\me\\proj'), false, 'another app on :3001 is not this project');
  assert.equal(d.cmdlineInProject(rows[0].cmdline, 'C:\\Users\\me\\pro'), false, 'a folder-name prefix is not inside');
  assert.equal(d.cmdlineInProject(rows[0].cmdline, 'C:\\'), false, 'a drive root owns nothing');
  assert.equal(d.parseWindowsListeners('not json'), null);
  assert.deepEqual(d.parseWindowsListeners('{"c":{"LocalPort":8080,"OwningProcess":9},"p":{"ProcessId":9,"Name":"python.exe","CommandLine":"python -m http.server"}}').map((r) => r.port), [8080], 'single objects (PowerShell unwraps one-item arrays)');
  assert.match(d.WIN_LISTENERS_PS, /Get-NetTCPConnection -State Listen/);
});
