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
  const m = /^powershell\.exe -NoLogo -NoProfile -NonInteractive -Command "\$ProgressPreference='SilentlyContinue'; [^"]*FromBase64String\('([^']+)'\)[^"]*"$/.exec(w.args[1]);
  assert.ok(m, w.args[1]);
  assert.equal(Buffer.from(m[1], 'base64').toString('utf16le'), `try { [Console]::OutputEncoding = $OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}; Write-Output "a b"; npm test${ws.PS_END}`);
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
  assert.match(sb, /if \(opts\.profile \|\| pol\.profile \|\| pol\.osEnforce \|\| process\.platform === 'win32'\)/);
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
});

test('Windows ports: netstat, no PowerShell every minute; PowerShell only for a new listening process (owner 12 Dec)', async () => {
  const d = require('../electron/devserver');
  const sp = require('../electron/status-ports');
  d.winProcCache.clear();
  const netstat = (extra = '') => [
    'Active Connections', '',
    '  Proto  Local Address          Foreign Address        State           PID',
    '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1100',
    '  TCP    127.0.0.1:5173         0.0.0.0:0              ABHÖREN         4242',
    '  TCP    [::]:5173              [::]:0                 LISTENING       4242',
    '  TCP    192.168.1.5:51000         198.51.100.7:443        ESTABLISHED     4242',
    '  TCP    0.0.0.0:445            0.0.0.0:0              LISTENING       4',
    '  UDP    0.0.0.0:5353           *:*                                    2200',
    extra,
  ].join('\r\n');
  assert.deepEqual(d.parseNetstatListen(netstat()), [{ pid: 1100, port: 135 }, { pid: 4242, port: 5173 }], 'translated state words, IPv6 duplicates, the System process and UDP are handled');
  const calls = [];
  let extra = '';
  const exec = async (cmd, args) => {
    calls.push(cmd);
    if (cmd === 'netstat.exe') return netstat(extra);
    const script = args[args.length - 1];
    assert.doesNotMatch(script, /Get-NetTCPConnection/);
    assert.match(script, /-Filter 'ProcessId=\d+( OR ProcessId=\d+)*'/, 'WMI is asked only for the listening ids');
    const ids = [...script.matchAll(/ProcessId=(\d+)/g)].map((m) => Number(m[1]));
    return JSON.stringify(ids.filter((i) => i === 4242).map(() => ({ ProcessId: 4242, Name: 'node.exe', CommandLine: 'node C:\\Users\\me\\proj\\vite.js' })));
  };
  const r1 = await sp.listeners({ platform: 'win32', exec });
  assert.deepEqual(calls, ['netstat.exe', 'powershell.exe']);
  assert.equal(r1.find((r) => r.pid === 4242).command, 'node');
  calls.length = 0;
  for (let i = 0; i < 5; i++) await sp.listeners({ platform: 'win32', exec });
  assert.deepEqual(calls, Array(5).fill('netstat.exe'), 'five more minutes: no PowerShell at all');
  calls.length = 0;
  extra = '  TCP    0.0.0.0:8080           0.0.0.0:0              LISTENING       5151';
  await sp.listeners({ platform: 'win32', exec });
  assert.deepEqual(calls, ['netstat.exe', 'powershell.exe'], 'a new server: one small PowerShell call');
  d.winProcCache.clear();
});

test('a PowerShell lookup that fails or times out is asked again next minute, not remembered as unknown', async () => {
  const d = require('../electron/devserver');
  d.winProcCache.clear();
  const netstat = '  TCP    0.0.0.0:5173           0.0.0.0:0              LISTENING       7070\r\n';
  let ps = null; const calls = [];
  const exec = async (cmd) => { calls.push(cmd); return cmd === 'netstat.exe' ? netstat : ps; };
  let rows = await d.windowsListeners(exec);
  assert.equal(rows[0].cmdline, '');
  assert.equal(d.winProcCache.has(7070), false, 'a failed lookup is not remembered');
  ps = '[{"ProcessId":7070,"Name":"node.exe","CommandLine":"node C:\\\\p\\\\node_modules\\\\vite\\\\bin\\\\vite.js"'; // cut off
  await d.windowsListeners(exec);
  assert.equal(d.winProcCache.has(7070), false, 'cut-off JSON is not remembered either');
  ps = '{"ProcessId":7070,"Name":"node.exe","CommandLine":"node vite.js"}';
  calls.length = 0;
  rows = await d.windowsListeners(exec);
  assert.deepEqual(calls, ['netstat.exe', 'powershell.exe']);
  assert.equal(rows[0].command, 'node');
  assert.equal(rows[0].cmdline, 'node vite.js');
  d.winProcCache.clear();
});
