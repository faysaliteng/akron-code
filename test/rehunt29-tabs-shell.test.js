'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const browser = require('../electron/browser');
const buildExec = require('../electron/tools/browser-executors');
const { ShellManager } = require('../electron/shell');
const ex = buildExec({ truncate: (x) => x });

async function withTabs(fn) {
  const sent = [];
  const keys = ['listTabs', 'sendTabCommand', 'getGuest'];
  const saved = {};
  for (const k of keys) saved[k] = browser[k];
  browser.listTabs = () => ({ tabs: [{ id: 10, title: 'A', url: 'https://a.test' }, { id: 20, title: 'B', url: 'https://b.test' }, { id: 30, title: 'C', url: 'https://c.test' }], activeId: 20 });
  browser.sendTabCommand = (c) => { sent.push(c); return { ok: true }; };
  browser.getGuest = () => null;
  try { await fn(sent); } finally { for (const k of keys) browser[k] = saved[k]; }
}

test('browser_tabs switch/close use the 1-based number shown by list', () => withTabs(async (sent) => {
  await ex.browser_tabs({ action: 'switch', index: 2 });
  assert.deepEqual(sent.pop(), { type: 'switch', tabId: 20 });
  await ex.browser_tabs({ action: 'close', index: 3 });
  assert.deepEqual(sent.pop(), { type: 'close', tabId: 30 });
  await ex.browser_tabs({ action: 'switch', index: 1 });
  assert.deepEqual(sent.pop(), { type: 'switch', tabId: 10 });
}));

test('browser_tabs never falls back to the active tab', () => withTabs(async (sent) => {
  for (const index of [undefined, null, '', 'x', NaN, 0, 4, -1, 1.5]) {
    for (const action of ['close', 'switch']) {
      const out = await ex.browser_tabs({ action, index });
      assert.match(out, /No such tab/);
      assert.match(out, /3 tabs/);
    }
  }
  assert.equal(sent.length, 0);
}));

const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => fs.existsSync(p));
test('slow rc file: late startup sentinel is not leaked into the first command', { skip: process.platform === 'win32' || !BASH }, async () => {
  const mgr = new ShellManager();
  mgr.startupWaitMs = 300;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'r29home-'));
  fs.writeFileSync(path.join(home, '.bashrc'), 'echo BANNER\nsleep 1.5\n');
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const { id } = mgr.start({ cwd: home, shell: BASH });
  const entry = mgr.shells.get(id);
  try {
    const out = await mgr.run(id, 'echo hello', { timeoutMs: 8000 });
    assert.match(out, /hello/);
    assert.doesNotMatch(out, /__AUTOBOT_READY_/);
    assert.doesNotMatch(out, /BANNER/);
  } finally {
    process.env.HOME = oldHome;
    try { process.kill(-entry.proc.pid, 'SIGKILL'); } catch (_) {}
    mgr.killAll();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
