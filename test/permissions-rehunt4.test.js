'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../electron/permissions');

const PERMS = { allow: ['Bash(npm:*)', 'Bash(git status)', 'Bash(ls:*)', 'Bash(cd:*)', 'Bash(echo:*)', 'Bash(parallel:*)'], ask: [], deny: ['Bash(rm:*)', 'Bash(del:*)', 'Bash(Remove-Item:*)'] };
const dec = (command) => P.decide(PERMS, 'Bash', { command }, { cwd: '/tmp', mode: 'auto' }).decision;

test('1: wrappers run the command they wrap', () => {
  for (const c of ['parallel rm ::: x', 'echo a | parallel rm', 'parallel -j4 rm {} ::: x', "parallel 'rm {}' ::: x", 'chronic rm x', 'pkexec rm x', 'pkexec --user u rm x', 'chroot / rm x', 'chroot --userspec=u:g / rm x', 'nsenter rm x', 'nsenter -t 1 rm x', 'unshare rm x', 'unshare -n rm x', 'strace rm x', 'strace -o out rm x', 'ltrace rm x', 'gtimeout 5 rm x', 'doas rm x', 'firejail rm x', 'firejail --net=none rm x', 'proxychains rm x', 'torsocks rm x', 'catchsegv rm x', 'valgrind rm x', 'valgrind --tool=memcheck rm x', 'perf stat rm x', 'perf stat -e cycles rm x', 'ionice -c3 rm x', 'systemd-run rm x', 'systemd-run --unit u rm x', 'runuser -u u -- rm x', 'runuser -u u rm x', "sg grp -c 'rm x'", 'sg grp "rm x"']) {
    assert.equal(dec(c), 'deny', c);
  }
});

test('1: everyday uses of the same wrappers keep their decisions', () => {
  assert.equal(dec('parallel --version'), 'allow');
  assert.equal(dec('parallel echo ::: a b'), 'allow');
  assert.equal(dec('time npm test'), 'allow');
  assert.equal(dec('npm test'), 'allow');
  assert.equal(dec('git status'), 'allow');
  assert.equal(dec('ls -la'), 'allow');
  assert.equal(dec('cd x && npm run build'), 'allow');
  assert.equal(dec("git commit -m \"$(cat <<'EOF'\nmsg\nEOF\n)\"") === 'deny', false);
  // an unknown command with `rm` as a plain argument is not guessed at
  assert.equal(dec('foo rm x') === 'deny', false);
});

test('2: trap analyses its action', () => {
  assert.equal(dec("trap 'rm x' EXIT"), 'deny');
  assert.equal(dec("trap -- 'rm x' EXIT INT"), 'deny');
  assert.equal(dec('trap "echo a; rm x" ERR'), 'deny');
  assert.equal(dec("trap 'echo bye' EXIT"), 'allow');
  assert.equal(dec('trap - EXIT'), 'allow');
  assert.equal(dec('trap -l'), 'allow');
  assert.equal(dec('trap -p'), 'allow');
  assert.equal(dec('trap EXIT'), 'allow');
});

test('3: Windows shells run their command string', () => {
  for (const c of ['cmd /c del x', 'cmd.exe /c "del x"', 'CMD /C del x', 'cmd /k del x', 'cmd /d /s /c "echo a && del x"', 'cmd /c "echo a & del x"',
    'powershell -Command Remove-Item x', 'powershell -c Remove-Item x', 'pwsh -Co Remove-Item x', 'PowerShell.exe -NoProfile -Command "& {Remove-Item x}"',
    'powershell -command "Get-Date; Remove-Item x"', 'pwsh -Command "echo a | Remove-Item x"',
    'powershell -EncodedCommand cgBtAA==', 'powershell -enc cgBtAA==', 'pwsh -e cgBtAA==']) {
    assert.equal(dec(c), 'deny', c);
  }
  assert.equal(dec('cmd /c echo hi'), 'allow');
  assert.equal(dec('powershell -Command Get-Date'), 'allow');
  // an encoded command that does not decode cannot be checked
  assert.notEqual(dec('powershell -EncodedCommand !!notbase64'), 'allow');
});

test('4: Windows command names ignore case and .exe/.cmd/.bat', () => {
  for (const c of ['DEL x', 'Del x', 'remove-item x', 'Remove-item x', 'REMOVE-ITEM x', 'rm.exe x', 'del.exe x', 'del.bat x', 'C:\\tools\\rm.exe x']) assert.equal(dec(c), 'deny', c);
  // ordinary commands stay case-sensitive on Linux (macOS and Windows ignore case: see permissions-rehunt5)
  const perms = { allow: [], ask: [], deny: ['Bash(rm:*)'] };
  assert.notEqual(P.decide(perms, 'Bash', { command: 'RM x' }, { cwd: '/tmp', mode: 'auto', platform: 'linux' }).decision, 'deny');
  assert.equal(P.decide(perms, 'Bash', { command: 'rm.exe x' }, { cwd: '/tmp', mode: 'auto' }).decision, 'deny');
});
