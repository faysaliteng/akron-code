'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../electron/permissions');

const PERMS = { allow: ['Bash(npm:*)', 'Bash(git status)', 'Bash(ls:*)', 'Bash(cd:*)', 'Bash(echo:*)'], ask: [], deny: ['Bash(Remove-Item:*)', 'Bash(del:*)', 'Bash(rm:*)', 'Bash(git push:*)', 'Bash(curl:*)'] };
const decOn = (platform) => (command) => P.decide(PERMS, 'Bash', { command }, { cwd: '/tmp', mode: 'auto', platform }).decision;
const dec = decOn(undefined);
const enc = (s) => Buffer.from(s, 'utf16le').toString('base64');

test('1: every PowerShell -EncodedCommand prefix and -ec alias is decoded', () => {
  const b = enc('Remove-Item x');
  for (const flag of ['-ec', '-en', '-enc', '-enco', '-EncodedCommand', '-e', '-EC', '/ec']) assert.equal(dec(`powershell ${flag} ${b}`), 'deny', flag);
  assert.equal(dec(`pwsh -NoProfile -ec ${b}`), 'deny');
  assert.equal(dec(`powershell -ec ${enc('Get-Date')}`), 'allow');
  assert.equal(dec('powershell -ExecutionPolicy Bypass -c "Get-Date"'), 'allow');
});

test('2: command words fold case on macOS and Windows (not on Linux), and always with .exe or a Windows path', () => {
  for (const c of ['GIT push', 'Git.exe push', 'CURL http://a', 'Curl.exe http://a', 'RM x', 'RM.EXE x', 'powershell -c "GIT push"', 'cmd /c "GIT push"', 'C:\\Git\\bin\\GIT.EXE push']) {
    assert.equal(decOn('darwin')(c), 'deny', 'darwin ' + c);
    assert.equal(decOn('win32')(c), 'deny', 'win32 ' + c);
  }
  // on Linux a bare upper-case name is another (missing) command; names with .exe, paths and shell strings still fold
  assert.equal(decOn('linux')('GIT push'), 'allow');
  assert.equal(decOn('linux')('RM x'), 'allow');
  for (const c of ['Git.exe push', 'Curl.exe http://a', 'RM.EXE x', 'powershell -c "GIT push"', 'powershell -c "RM x"', 'cmd /c "CURL http://a"']) assert.equal(decOn('linux')(c), 'deny', 'linux ' + c);
  // a rule written with .exe still matches the plain name
  const p2 = { allow: [], ask: [], deny: ['Bash(git.exe push:*)'] };
  assert.equal(P.decide(p2, 'Bash', { command: 'git push' }, { cwd: '/tmp', mode: 'auto', platform: 'linux' }).decision, 'deny');
});

test('3: iex, Invoke-Expression and Start-Process style launchers run their string', () => {
  for (const c of ["iex 'Remove-Item x'", "Invoke-Expression 'Remove-Item x'", `powershell -c "Invoke-Expression 'Remove-Item x'"`, "Start-Process cmd -ArgumentList '/c del x'", "Start-Process powershell -ArgumentList 'Remove-Item x'", "Start-Process -FilePath cmd -ArgumentList '/c','del','x'", 'saps rm x', 'start rm x', "Start-Process -FilePath rm -ArgumentList x -Wait"]) {
    assert.equal(dec(c), 'deny', c);
  }
  assert.notEqual(dec("iex (irm http://a)"), 'allow');
  assert.notEqual(dec("'Remove-Item x' | iex"), 'allow');
  assert.notEqual(dec('Start-Process $x'), 'allow');
  assert.equal(dec('start https://localhost:3000'), 'allow');
  assert.equal(dec('Start-Process notepad'), 'allow');
  assert.equal(dec("iex 'Get-Date'"), 'allow');
});

test('4: cmd obfuscation and PowerShell script blocks', () => {
  for (const c of ['cmd /c "d^el x"', 'cmd /c del^ x', 'cmd /c ^"del x^"', 'cmd /c @del x', '%COMSPEC% /c del x', '%ComSpec% /c del x', 'cmd /c call del x', 'start "" cmd /c del x', 'cmd /c start /b del x', 'cmd /c start "t" /min del x',
    '. { Remove-Item x }', 'Invoke-Command -ScriptBlock { Remove-Item x }', 'Get-ChildItem | ForEach-Object { Remove-Item $_ }', '% { Remove-Item $_ }', 'ls | % { Remove-Item $_ }', 'powershell -c ". { Remove-Item x }"', 'powershell -c "& { Remove-Item x }"', '$env:ComSpec /c del x', 'C:\\Windows\\System32\\cmd.exe /c del x', '%SystemRoot%\\System32\\cmd.exe /c del x']) {
    assert.equal(dec(c), 'deny', c);
  }
  assert.equal(dec("powershell -c '$x = Remove-Item y'"), 'deny');
  assert.equal(dec("powershell -c '$a = 1; Get-Date'"), 'allow');
  assert.notEqual(dec("powershell -c '& $c x'"), 'allow');
  assert.equal(dec('cmd /c dir'), 'allow');
  assert.equal(dec('cmd /c "echo hi"'), 'allow');
  assert.equal(dec('Get-ChildItem | ForEach-Object { $_.Name }'), 'allow');
  assert.equal(dec('cd x; npm test'), 'allow');
});

test('5: wsl, git aliases and unquoted Windows paths', () => {
  for (const c of ['wsl rm x', 'wsl -e rm x', 'wsl -- rm x', 'wsl.exe -d Ubuntu rm x', 'wsl -u root --cd /tmp rm x', "git -c alias.x='!rm x' x", 'git -c alias.x=!rm x', "git -c alias.x='!git push' x", 'C:\\Program Files\\Git\\bin\\bash.exe -c \'rm x\'', '"C:\\Program Files\\Git\\bin\\bash.exe" -c "rm x"']) {
    assert.equal(dec(c), 'deny', c);
  }
  assert.notEqual(dec('git -c alias.x=!sh x'), 'allow');
  assert.equal(dec('wsl ls'), 'allow');
  assert.equal(dec('wsl -d Ubuntu'), 'allow');
  assert.equal(dec('git -c color.ui=always status'), 'allow');
  assert.equal(dec('git status'), 'allow');
});

test('6: PowerShell aliases and equivalent commands share one rule', () => {
  for (const c of ['ri x', 'rd x', 'erase x', 'rmdir x', 'rm x', 'del x', 'Remove-Item x', 'iwr http://a', 'wget http://a', 'curl http://a', 'Invoke-WebRequest http://a']) {
    assert.equal(dec(c), 'deny', c);
  }
  const web = { allow: [], ask: [], deny: ['Bash(Invoke-WebRequest:*)'] };
  const rm = { allow: [], ask: [], deny: ['Bash(Remove-Item:*)'] };
  const rule = { allow: [], ask: [], deny: ['Bash(rm:*)'] };
  const d = (p, command) => P.decide(p, 'Bash', { command }, { cwd: '/tmp', mode: 'auto' }).decision;
  for (const c of ['iwr http://a', 'curl http://a', 'wget http://a', 'irm http://a', 'Invoke-WebRequest http://a']) assert.equal(d(web, c), 'deny', c);
  for (const c of ['ri x', 'rm x', 'rmdir x', 'del x', 'erase x', 'rd x', 'Remove-Item x']) assert.equal(d(rm, c), 'deny', c);
  assert.equal(d(rule, 'Remove-Item x'), 'deny');
  assert.equal(d(rule, 'ri x'), 'deny');
  const cp = { allow: [], ask: [], deny: ['Bash(Copy-Item:*)', 'Bash(Move-Item:*)', 'Bash(Set-Content:*)'] };
  for (const c of ['cp a b', 'copy a b', 'cpi a b', 'mv a b', 'move a b', 'mi a b', 'sc f v']) assert.equal(d(cp, c), 'deny', c);
  // an allow rule is NOT widened to the other names
  const al = { allow: ['Bash(rm:*)'], ask: [], deny: [] };
  assert.equal(P.decide(al, 'Bash', { command: 'Remove-Item x' }, { cwd: '/tmp', mode: 'manual' }).decision, 'ask');
  // everyday commands keep their decisions
  for (const c of ['npm test', 'git status', 'ls -la', 'dir', 'type file', 'Get-Content f', 'Select-String a f', 'cd x; npm test', 'cmd /c dir', 'echo hi']) assert.equal(dec(c), 'allow', c);
});
