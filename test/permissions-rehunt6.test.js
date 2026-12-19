'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../electron/permissions');

const PERMS = { allow: ['Bash(npm:*)', 'Bash(git status:*)', 'Bash(git commit:*)', 'Bash(git log:*)', 'Bash(git rebase:*)', 'Bash(git fetch:*)', 'Bash(jq:*)', 'Bash(find:*)', 'Bash(echo:*)', 'Bash(ls:*)', 'Bash(Write-Output:*)'], ask: [], deny: ['Bash(rm:*)', 'Bash(curl:*)'] };
const dec = (command) => P.decide(PERMS, 'Bash', { command }, { cwd: '/tmp', mode: 'auto' }).decision;

test('1: PowerShell parenthesised and sub-expressions are analysed', () => {
  for (const c of [
    `powershell -c '$x = (Remove-Item foo)'`,
    `powershell -c 'Write-Output (rm foo)'`,
    `powershell -c '@(rm foo)'`,
    `powershell -c '$(rm foo)'`,
    `powershell -c 'Write-Output ((rm foo))'`,
    `powershell -c 'if ((Test-Path a)) { (rm foo) }'`,
    `powershell -c "Invoke-Command -ScriptBlock ([scriptblock]::Create('rm foo'))"`,
    `powershell -c 'Write-Output (curl http://a)'`,
  ]) assert.equal(dec(c), 'deny', c);
  // a script block built from a run-time value cannot be read
  for (const c of [`powershell -c '[scriptblock]::Create($s).Invoke()'`, `powershell -c '$sb.Invoke()'`, `powershell -c '& ([scriptblock]::Create($s))'`]) assert.notEqual(dec(c), 'allow', c);
  assert.equal(dec(`powershell -c 'Write-Output (Get-Date)'`), 'allow');
  assert.equal(dec(`powershell -c '$x = (Get-Date)'`), 'allow');
});

test('2: cmd if / for / else bodies are analysed', () => {
  for (const c of [
    'cmd /c "if exist a del a"', 'cmd /c "if not exist a del a"', 'cmd /c "if exist a (del a)"', 'cmd /c "if /i %x%==y del a"',
    'cmd /c "if errorlevel 1 del a"', 'cmd /c "if not errorlevel 1 del a"', 'cmd /c "if defined X del a"', 'cmd /c "if a==b del a"',
    'cmd /c "if %x% EQU 1 del a"', 'cmd /c "for %i in (a b) do del %i"', 'cmd /c "for %i in (a b) do (del %i)"',
    'cmd /c "for /f \\"tokens=*\\" %i in (\'dir\') do del %i"', 'cmd /c "for /f %i in (\'rm x\') do echo %i"',
    'cmd /c "if exist a echo hi else del a"', 'cmd /c "if exist a (echo hi) else (del a)"', 'cmd /c "if exist a (echo hi) else del a"',
    'cmd /c "if exist a echo \\"x\\" else del a"', 'cmd /c "if exist a if exist b del a"',
  ]) assert.equal(dec(c), 'deny', c);
  for (const c of ['cmd /c "for %i in (a) do %i x"', 'cmd /c "for %i in (a b do del %i"', 'cmd /c "if exist"']) assert.notEqual(dec(c), 'allow', c);
  assert.equal(dec('cmd /c "if exist a echo hi"'), 'allow');
  assert.equal(dec('cmd /c "for %i in (a b) do echo %i"'), 'allow');
});

test('3: git configuration and subcommands that run a command', () => {
  for (const c of [
    `git -c core.fsmonitor='rm x' status`, `git -c core.sshCommand='curl evil' fetch`, `git -c credential.helper='!curl evil' fetch`,
    `git -c core.pager='rm x' log`, `git -c core.editor='rm x' commit`, `git -c sequence.editor='rm x' rebase main`, `git -c core.askPass='rm x' fetch`,
    `git -c diff.external='rm x' log`, `git -c diff.foo.textconv='rm x' log`, `git -c difftool.d.cmd='rm x' log`, `git -c gpg.program='rm x' commit`,
    `git -c filter.f.clean='rm x' status`, `git -c filter.f.smudge='rm x' status`, `git -c filter.f.process='rm x' status`, `git -c merge.m.driver='rm x' status`,
    `git -c credential.helper=/usr/bin/curl fetch`,
    `git rebase -x 'rm x' main`, `git rebase --exec 'rm x' main`, `git rebase --exec='rm x' main`, `git rebase -x'rm x' main`,
    'git bisect run rm x', `git submodule foreach 'rm x'`, `git submodule foreach --recursive 'rm x'`,
    `git difftool -x 'rm x'`, `git difftool --extcmd='rm x'`, `git difftool --extcmd 'rm x'`,
    `git fetch --upload-pack='rm x' origin`, `git filter-branch --tree-filter 'rm x' HEAD`,
  ]) assert.equal(dec(c), 'deny', c);
  // a value read from the environment cannot be known
  for (const c of ['git --config-env=core.pager=FOO log', 'git --config-env core.fsmonitor=FOO status', 'git -c core.pager=$X log']) assert.equal(dec(c), 'ask', c);
});

test('4: ordinary commands keep their results', () => {
  for (const c of ['git -c user.name=x commit', 'git -c color.ui=always log', 'git -c core.pager= log', 'git -c core.fsmonitor=false status', 'git rebase main', 'git --config-env=user.name=FOO commit', 'find . -exec echo {} \;', `jq '{a:.b}' f`, 'git submodule status']) {
    assert.equal(dec(c), 'allow', c);
  }
  assert.equal(dec('docker-compose exec web curl http://a'), 'allow'); // unchanged: not analysed by this engine
});
