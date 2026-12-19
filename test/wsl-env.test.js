'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// WSL as an environment (Cursor parity, 11 Dec 2026): wsl.exe list decoding, path mapping both
// ways, argv, and the `wsl` environment kind. wsl.exe is never run here (a fake probe).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-wsl-'));
process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(tmp, 'environments.json');
const wsl = require('../electron/wsl-env');
const environments = require('../electron/environments');
const execEnv = require('../electron/exec-env');

const utf16 = (s, bom = true) => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(s, 'utf16le')]);

test('decodes the UTF-16LE lists wsl.exe prints (BOM or not) and plain UTF-8', () => {
  assert.deepEqual(wsl.parseQuietList(utf16('Ubuntu\r\nDebian\r\n\r\n')), ['Ubuntu', 'Debian']);
  assert.deepEqual(wsl.parseQuietList(utf16('Ubuntu-22.04\r\n', false)), ['Ubuntu-22.04']);
  assert.deepEqual(wsl.parseQuietList('Alpine\n'), ['Alpine']);
  assert.equal(wsl.decodeWslOutput('a\u0000b\uFEFF'), 'ab');
  const v = wsl.parseVerboseList(utf16('  NAME            STATE           VERSION\r\n* Ubuntu          Running         2\r\n  Debian          Stopped         1\r\n'));
  assert.deepEqual(v, [
    { name: 'Ubuntu', state: 'Running', version: 2, isDefault: true },
    { name: 'Debian', state: 'Stopped', version: 1, isDefault: false },
  ]);
  assert.equal(wsl.defaultDistro(v), 'Ubuntu');
  assert.equal(wsl.defaultDistro([{ name: 'A' }, { name: 'B' }]), 'A');
  assert.equal(wsl.defaultDistro([]), '');
  // The "no distributions" message is not a distro name.
  assert.deepEqual(wsl.parseQuietList(utf16('Windows Subsystem for Linux has no installed distributions.\r\n')), []);
});

test('Windows <-> WSL path mapping', () => {
  assert.equal(wsl.toLinuxPath('C:\\Users\\me\\p'), '/mnt/c/Users/me/p');
  assert.equal(wsl.toLinuxPath('D:\\'), '/mnt/d');
  assert.equal(wsl.toLinuxPath('e:'), '/mnt/e');
  assert.equal(wsl.toLinuxPath('C:/Users/me/'), '/mnt/c/Users/me');
  assert.equal(wsl.toLinuxPath('\\\\wsl$\\Ubuntu\\home\\x', 'Ubuntu'), '/home/x');
  assert.equal(wsl.toLinuxPath('\\\\wsl.localhost\\Ubuntu\\home\\x\\proj'), '/home/x/proj');
  assert.equal(wsl.toLinuxPath('\\\\wsl.localhost\\Debian\\home\\x', 'Ubuntu'), '', 'another distro\'s files are not mapped');
  assert.equal(wsl.toLinuxPath('/home/x'), '/home/x');
  assert.equal(wsl.toLinuxPath('relative\\p'), '');
  assert.equal(wsl.toWindowsPath('/mnt/c/Users/me/p'), 'C:\\Users\\me\\p');
  assert.equal(wsl.toWindowsPath('/mnt/d'), 'D:\\');
  assert.equal(wsl.toWindowsPath('/home/x', 'Ubuntu'), '\\\\wsl.localhost\\Ubuntu\\home\\x');
  assert.equal(wsl.toWindowsPath('/home/x'), '');
  // Round trip
  for (const p of ['C:\\Users\\me\\p', 'D:\\code\\x y']) assert.equal(wsl.toWindowsPath(wsl.toLinuxPath(p)), p);
});

test('argv for a command and for an interactive shell', () => {
  assert.deepEqual(wsl.commandArgv('Ubuntu', '/mnt/c/p', 'npm test'), ['-d', 'Ubuntu', '--cd', '/mnt/c/p', '--exec', 'sh', '-lc', 'npm test']);
  assert.deepEqual(wsl.shellArgv('Ubuntu', '/mnt/c/p'), ['-d', 'Ubuntu', '--cd', '/mnt/c/p']);
  assert.deepEqual(wsl.shellArgv('', ''), []);
  assert.equal(wsl.wslExePath({ SystemRoot: 'C:\\Windows' }), 'C:\\Windows\\System32\\wsl.exe');
});

test('offered only on Windows when wsl.exe exists', () => {
  assert.equal(wsl.available({ platform: 'darwin', exists: () => true }), false);
  assert.equal(wsl.available({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, exists: () => false }), false);
  assert.equal(wsl.available({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, exists: (p) => p === 'C:\\Windows\\System32\\wsl.exe' }), true);
});

test('environments: WSL kind is refused when absent, activates a listed distro, stays local-files', async () => {
  wsl._setProbe({ available: () => false });
  let r = environments.setActive({ kind: 'wsl', id: 'Ubuntu' });
  assert.equal(r.ok, false);
  assert.match(r.error, /WSL is not available/);
  assert.deepEqual(environments.getState().wsl, { available: false, distros: [] });

  const ran = [];
  wsl._setProbe({
    available: () => true,
    exePath: () => 'C:\\Windows\\System32\\wsl.exe',
    listSync: () => [{ name: 'Ubuntu', state: 'Running', version: 2, isDefault: true }],
  });
  assert.equal(environments.setActive({ kind: 'wsl', id: 'Nope' }).ok, false);
  r = environments.setActive({ kind: 'wsl', id: 'Ubuntu', cwd: 'C:\\code\\app' });
  assert.equal(r.ok, true);
  assert.equal(r.active.label, 'WSL: Ubuntu');
  assert.equal(environments.isRemoteActive(), false);
  const st = environments.getState();
  assert.equal(st.wsl.available, true);
  assert.equal(st.wsl.distros[0].name, 'Ubuntu');

  const ex = execEnv.active();
  assert.equal(ex.kind, 'wsl');
  assert.deepEqual(ex.commandArgv('ls -la', 'C:\\code\\app'), { bin: 'C:\\Windows\\System32\\wsl.exe', args: ['-d', 'Ubuntu', '--cd', '/mnt/c/code/app', '--exec', 'sh', '-lc', 'ls -la'] });
  assert.deepEqual(ex.terminalArgv('C:\\code\\app'), { bin: 'C:\\Windows\\System32\\wsl.exe', args: ['-d', 'Ubuntu', '--cd', '/mnt/c/code/app'] });
  assert.equal(ex.mapCwd(''), '~');
  const w = execEnv.wslWrapper('Ubuntu', { run: async (bin, args) => { ran.push([bin, args]); return { code: 0, stdout: 'hello\n', stderr: '' }; } });
  assert.equal(await w.runBash('echo hello', 'C:\\code'), 'hello');
  // Hunt 58: the command runs under a guest-side deadline and pid file (exec-env guestScript), so a Stop or a
  // timeout kills it inside the distro, not only wsl.exe on the host.
  assert.deepEqual(ran[0][1].slice(0, 7), ['-d', 'Ubuntu', '--cd', '/mnt/c/code', '--exec', 'sh', '-lc']);
  assert.match(ran[0][1][7], /^akron_c='echo hello'; /);
  assert.match(ran[0][1][7], /exec timeout -s KILL \d+ sh -c "\$akron_c"/);

  environments.setActive({ kind: 'local' });
  assert.equal(execEnv.active(), null);
  wsl._setProbe(null);
});

test('the agent bash tool and IDE terminals route through exec-env', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8');
  assert.match(read('tools.js'), /require\('\.\/exec-env'\)\.active\(\)/);
  assert.match(read(path.join('ide', 'pty.js')), /require\('\.\.\/exec-env'\)\.active\(\)/);
  assert.match(read('main.js'), /ipc\/ipc-exec-env/);
  assert.match(read('preload.js'), /devcontainerUp:/);
  assert.match(read('preload.js'), /wslList:/);
});

test('regression: a WSL command runs sh directly (--exec), never through the default shell (--)', () => {
  // After `--` wsl.exe gives the rest of its command line to the user's default shell, which expanded
  // $(…) and $VARS of the quoted command before sh saw it (and fish could not parse it at all).
  const argv = wsl.commandArgv('Ubuntu', '/mnt/c/p', 'cd sub && echo "$(pwd)" $HOME');
  assert.ok(!argv.includes('--'), 'no default-shell hand-off');
  assert.deepEqual(argv.slice(-4), ['--exec', 'sh', '-lc', 'cd sub && echo "$(pwd)" $HOME']);
  assert.ok(argv.indexOf('--cd') < argv.indexOf('--exec'), 'wsl.exe options come before --exec');
  // No distro / cwd: still --exec.
  assert.deepEqual(wsl.commandArgv('', '', 'ls'), ['--exec', 'sh', '-lc', 'ls']);
});
