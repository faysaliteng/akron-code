'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bg = require('../electron/bg');
const { executors } = require('../electron/tools');
const { ShellManager } = require('../electron/shell');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-rehunt22-')));

function withHome(fn) {
  return async () => {
    const home = tmp();
    fs.mkdirSync(path.join(home, 'bin'));
    const prev = process.env.AUTOBOT_HOME;
    process.env.AUTOBOT_HOME = home;
    try { await fn(home); } finally { process.env.AUTOBOT_HOME = prev; }
  };
}

const NODE_PATH_DIR = path.join(__dirname, '..', 'node_modules');

test('background Bash gets the same bundled PATH/NODE_PATH as foreground', withHome(async (home) => {
  const dir = tmp();
  const out = await executors.bash({ command: 'echo "P=$PATH"; echo "N=$NODE_PATH"', cwd: dir, run_in_background: true });
  const id = /background shell (\S+?)[\s.(]/.exec(out)[1];
  await bg.waitFor(id, 15000);
  const text = bg.getJob(id).output;
  assert.ok(text.includes(path.join(home, 'bin')), text);
  assert.ok(text.includes(NODE_PATH_DIR), text);
}));

test('startShell and startMonitor default to the bundled env', withHome(async (home) => {
  const s = bg.startShell({ command: 'echo "P=$PATH"', cwd: tmp() });
  await s.done;
  assert.ok(s.output.includes(path.join(home, 'bin')), s.output);
  const lines = [];
  const m = bg.startMonitor({ command: 'echo "P=$PATH"', cwd: tmp(), timeoutMs: 15000, onLine: (l) => lines.push(l) });
  await m.done;
  assert.ok(lines.join('\n').includes(path.join(home, 'bin')) || m.output.includes(path.join(home, 'bin')), m.output);
}));

test('ShellManager.run timeout leaves no interval, stops the command, and the next command still runs', async () => {
  const realSet = global.setInterval, realClear = global.clearInterval;
  const active = new Set();
  global.setInterval = (...a) => { const h = realSet(...a); active.add(h); return h; };
  global.clearInterval = (h) => { active.delete(h); return realClear(h); };
  const mgr = new ShellManager();
  const { id } = mgr.start({ cwd: tmp() });
  const entry = mgr.shells.get(id);
  const writes = [];
  const origWrite = entry.proc.stdin.write.bind(entry.proc.stdin);
  entry.proc.stdin.write = (d, ...r) => { writes.push(String(d)); return origWrite(d, ...r); };
  try {
    const out = await mgr.run(id, 'sleep 30', { timeoutMs: 300 });
    assert.match(out, /timed out/);
    assert.equal(active.size, 0, 'poll interval must be cleared after timeout');
    assert.ok(!writes.includes('\x03'), 'no Ctrl-C byte down the pipe (it would be glued to the next command)');
    if (process.platform !== 'win32') {
      await new Promise((r) => setTimeout(r, 400));
      const next = await mgr.run(id, 'echo still-ok', { timeoutMs: 5000 });
      assert.match(next, /still-ok/, 'the sleep was stopped and the shell works');
    }
  } finally {
    global.setInterval = realSet; global.clearInterval = realClear;
    try { process.kill(-entry.proc.pid, 'SIGKILL'); } catch (_) { try { entry.proc.kill('SIGKILL'); } catch (__) {} }
  }
});
