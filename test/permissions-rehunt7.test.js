'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../electron/permissions');

const PERMS = { allow: ['Bash(git:*)', 'Bash(echo:*)', 'Bash(ls:*)'], ask: [], deny: ['Bash(rm:*)', 'Bash(curl:*)', 'Bash(sh:*)'] };
const dec = (command) => P.decide(PERMS, 'Bash', { command }, { cwd: '/tmp', mode: 'auto' }).decision;

test('1: git option abbreviations and bundled short options reach the command', () => {
  for (const c of [
    `git rebase --exe 'rm -rf x' main`, `git rebase --exec='rm x'`, `git rebase --exec 'rm x'`, `git rebase --exe='rm x' main`,
    `git fetch --upload-p='rm x' origin`, `git fetch --upload-pack='rm x' origin`, `git clone -qu 'rm x' url`, `git clone -u 'rm x' url`,
    `git rebase -ix 'rm x'`, `git rebase -i -x'rm x'`, `git rebase -x 'rm x'`, `git rebase -ixrm`,
    `git archive --remote=h --exec='rm x' HEAD`, `git archive --remote h --exe 'rm x' HEAD`,
    `git send-pack --receive-pack='rm x' h`, `git fetch-pack --upload-pack='rm x' h`, `git push --receive-p='rm x' h`,
  ]) assert.equal(dec(c), 'deny', c);
  for (const c of [`git rebase --exec "$X" main`, `git clone -qu "$X" url`, `git rebase -ix`]) assert.notEqual(dec(c), 'allow', c);
});

test('2: git config set after the subcommand or written with git config', () => {
  for (const c of [
    `git clone -c core.sshCommand='sh -c evil' ssh://h/x`, `git clone --config core.sshCommand='rm x' url`, `git clone --config=core.sshCommand='rm x' url`,
    `git clone -ccore.sshCommand='rm x' url`, `git submodule update -c submodule.a.update='!rm x'`, `git -c submodule.a.update='!rm x' submodule update`,
    `git config core.sshCommand 'rm x'`, `git config --local core.fsmonitor 'curl x'`, `git config --global --add core.pager 'rm x'`, `git config set core.editor 'rm x'`,
    `git config --file f trailer.t.command 'rm x'`,
  ]) assert.equal(dec(c), 'deny', c);
  for (const c of [`git clone -c core.sshCommand=ssh url`, `git config user.name x`, `git config --get core.sshCommand`, `git config core.sshCommand`, `git config --list`, `git config core.autocrlf true`]) assert.equal(dec(c), 'allow', c);
});

test('3: more program-running git config keys', () => {
  for (const c of [
    `git -c gpg.ssh.defaultKeyCommand='rm x' commit -m x`, `git -c trailer.a.command='rm x' commit -m x`, `git -c core.alternateRefsCommand='curl x' fetch`,
    `git -c submodule.a.update='!rm x' status`,
  ]) assert.equal(dec(c), 'deny', c);
  for (const c of [`git -c 'url.x.insteadOf=ext::sh -c y' fetch x`, `git -c protocol.ext.allow=always fetch`, `git clone -c protocol.ext.allow=always url`, `git config url.a.insteadOf 'ext::sh -c x'`]) assert.notEqual(dec(c), 'allow', c);
  for (const c of [`git -c submodule.a.update=merge status`, `git -c url.https://h/.insteadOf=git@h: fetch`, `git -c protocol.ext.allow=never fetch`]) assert.equal(dec(c), 'allow', c);
});

test('4: ordinary git stays allowed', () => {
  for (const c of [
    'git rebase -i main', 'git commit -m "x"', 'git -c user.name=x commit -m x', 'git fetch --prune', 'git clone --quiet url', 'git log --exclude=x',
    'git rebase --continue', 'git push --recurse-submodules=check', 'git clone -b feature url', 'git fetch --all',
  ]) assert.equal(dec(c), 'allow', c);
});

test('5: cmd else scan is linear on adversarial input', () => {
  for (const cmd of [
    'cmd /c "if x ' + ' '.repeat(100000) + '"',
    'cmd /c "if x ' + ' else'.repeat(20000) + '"',
    'cmd /c "if x \\"' + ' else'.repeat(20000) + '"',
    'cmd /c "if x echo a' + ' '.repeat(100000) + 'else"',
  ]) {
    const t0 = Date.now();
    dec(cmd);
    assert.ok(Date.now() - t0 < 200, `slow: ${Date.now() - t0} ms`);
  }
});
