'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ShellManager } = require('../electron/shell');

const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => fs.existsSync(p));
const opts = { skip: process.platform === 'win32' || !BASH };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withShell(fn, { rc } = {}) {
  const mgr = new ShellManager();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'sh28-'));
  const oldHome = process.env.HOME;
  if (rc) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sh28home-'));
    fs.writeFileSync(path.join(home, '.bashrc'), rc);
    process.env.HOME = home;
  }
  const { id } = mgr.start({ cwd, shell: BASH });
  const entry = mgr.shells.get(id);
  try { await fn(mgr, id, entry); } finally {
    process.env.HOME = oldHome;
    try { process.kill(-entry.proc.pid, 'SIGKILL'); } catch (_) {}
    mgr.killAll();
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

test('background command (`cmd &`) returns', opts, () => withShell(async (m, id) => {
  const out = await m.run(id, 'echo a &', { timeoutMs: 2000 });
  assert.match(out, /a/);
  assert.doesNotMatch(out, /timed out|syntax/);
}));

test('trailing comment does not swallow the marker', opts, () => withShell(async (m, id) => {
  const out = await m.run(id, 'echo hi # note', { timeoutMs: 2000 });
  assert.equal(out, 'hi');
}));

test('trailing newlines and heredocs work', opts, () => withShell(async (m, id) => {
  assert.equal(await m.run(id, 'echo nl\n\n\n', { timeoutMs: 2000 }), 'nl');
  const out = await m.run(id, 'cat <<EOF\nline1\nEOF\n', { timeoutMs: 2000 });
  assert.equal(out, 'line1');
}));

test('rc-file prompts and banners do not leak into results', opts, () => withShell(async (m, id) => {
  const out = await m.run(id, 'echo clean', { timeoutMs: 3000 });
  assert.equal(out, 'clean');
  assert.doesNotMatch(out, /PROMPT>|BANNER/);
  assert.equal(await m.run(id, 'echo again', { timeoutMs: 2000 }), 'again');
}, { rc: "PS1='PROMPT> '; PS2='CONT> '; PROMPT_COMMAND='echo PC'; echo BANNER\n" }));

test('unterminated quote times out, shell is killed and the next run restarts', opts, () => withShell(async (m, id) => {
  const t = await m.run(id, 'echo "abc', { timeoutMs: 400 });
  assert.match(t, /timed out/);
  await sleep(1900);
  const next = await m.run(id, 'echo works', { timeoutMs: 3000 });
  assert.match(next, /\[shell restarted\]/);
  assert.match(next, /works/);
}));

test('a timed-out `sleep 30; echo CHAINED` does not leak into the next run', opts, () => withShell(async (m, id) => {
  const t = await m.run(id, 'sleep 30; echo CHAINED', { timeoutMs: 400 });
  assert.match(t, /timed out/);
  await sleep(300);
  const next = await m.run(id, 'echo after', { timeoutMs: 3000 });
  assert.doesNotMatch(next, /CHAINED/);
  assert.match(next, /after/);
}));

test('a timed-out chain whose second step keeps running gets the shell group killed', opts, () => withShell(async (m, id) => {
  const t = await m.run(id, 'sleep 30; sleep 30', { timeoutMs: 400 });
  assert.match(t, /timed out/);
  await sleep(1900);
  const next = await m.run(id, 'echo fine', { timeoutMs: 3000 });
  assert.match(next, /fine/);
}));
