'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46r (resource diet): Akron Tiny's helper holds the model in memory (about 2 GB measured on
// 3 Dec), so it starts on first use, stops after the idle minutes (setting, default 10) and starts
// again by itself on the next request. A fake helper process and a fake clock; no model.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tiny-idle-test-'));
test.after(() => { try { require('../electron/akron-tiny').stop(); } catch (_) {} fs.rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }); });

const tiny = require('../electron/akron-tiny');
const ROOT = path.join(__dirname, '..');

// A stand-in for the helper process. `hold` keeps answers back until released.
function fakeSpawner({ hold = false } = {}) {
  const spawned = [];
  const held = [];
  const spawnImpl = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.killed = false;
    child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', 0)); };
    child.stdin = {
      on() {},
      write(line) {
        const req = JSON.parse(line);
        const answer = () => child.stdout.emit('data', Buffer.from(JSON.stringify({ id: req.id, ok: true, text: 'hi', ms: 1 }) + '\n'));
        if (hold) held.push(answer); else setImmediate(answer);
        return true;
      },
    };
    setImmediate(() => child.stdout.emit('data', Buffer.from(JSON.stringify({ ready: true, gpu: 'test' }) + '\n')));
    spawned.push(child);
    return child;
  };
  return { spawnImpl, spawned, held };
}
const flush = () => new Promise((r) => setImmediate(r));
const MIN = 60000;

test('the idle setting: default 10 minutes, kept with the on/off switch, shown in status', () => {
  assert.equal(tiny.DEFAULT_IDLE_MINUTES, 10);
  assert.equal(tiny.idleMinutes(), 10);
  assert.equal(tiny.status().idleMinutes, 10);
  tiny.setEnabled(false);
  tiny.setIdleMinutes(15);
  assert.equal(tiny.idleMinutes(), 15);
  assert.equal(tiny.enabled(), false, 'setting the minutes keeps the switch');
  tiny.setEnabled(true);
  assert.equal(tiny.idleMinutes(), 15, 'turning it on keeps the minutes');
  tiny.setIdleMinutes(9999);
  assert.equal(tiny.idleMinutes(), 240, 'capped at four hours');
  assert.throws(() => tiny.setIdleMinutes(0), /1 or more/);
  assert.ok(tiny.status().idleChoices.includes(10));
  tiny.setIdleMinutes(10);
});

test('starts on first use, stops after the idle minutes, starts again on the next request', async (t) => {
  tiny.stop();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakeSpawner();
  const opts = { spawnImpl: f.spawnImpl, nodePath: process.execPath };
  assert.equal(f.spawned.length, 0, 'nothing runs before the first request');

  const r1 = await tiny.complete({ user: 'hello', ...opts });
  assert.equal(r1.text, 'hi');
  assert.equal(f.spawned.length, 1);
  assert.equal(tiny.status().running, true);

  t.mock.timers.tick(9 * MIN);
  assert.equal(tiny.status().running, true, '9 minutes unused: still running');
  await tiny.complete({ user: 'again', ...opts });
  assert.equal(f.spawned.length, 1, 'the running helper answered');
  t.mock.timers.tick(9 * MIN);
  assert.equal(tiny.status().running, true, 'the clock restarted with the last request');
  t.mock.timers.tick(1 * MIN + 1);
  assert.equal(tiny.status().running, false, '10 minutes unused: stopped');
  assert.equal(f.spawned[0].killed, true, 'the process was ended');

  const r3 = await tiny.complete({ user: 'back', ...opts });
  assert.equal(r3.text, 'hi', 'the next request starts it again transparently');
  assert.equal(f.spawned.length, 2);
  tiny.stop();
});

test('a helper started without a request (after install) still stops by itself', async (t) => {
  tiny.stop();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakeSpawner();
  await tiny.start({ spawnImpl: f.spawnImpl, nodePath: process.execPath });
  assert.equal(tiny.status().running, true);
  t.mock.timers.tick(10 * MIN + 1);
  assert.equal(tiny.status().running, false);
  assert.equal(f.spawned[0].killed, true);
});

test('the idle clock never cuts off a request that is still being answered', async (t) => {
  tiny.stop();
  tiny.setIdleMinutes(2);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakeSpawner({ hold: true });
  const p = tiny.complete({ user: 'slow', timeoutMs: 60 * MIN, spawnImpl: f.spawnImpl, nodePath: process.execPath });
  await flush(); await flush();
  t.mock.timers.tick(2 * MIN + 1);
  assert.equal(tiny.status().running, true, 'busy: it waits');
  f.held.shift()();
  assert.equal((await p).text, 'hi');
  t.mock.timers.tick(2 * MIN - 1000);
  assert.equal(tiny.status().running, true, 'the clock counts from the answer');
  t.mock.timers.tick(1001);
  assert.equal(tiny.status().running, false);
  tiny.setIdleMinutes(10);
});

test('a new setting applies to the running helper at once', async (t) => {
  tiny.stop();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fakeSpawner();
  await tiny.complete({ user: 'x', spawnImpl: f.spawnImpl, nodePath: process.execPath });
  tiny.setIdleMinutes(5);
  t.mock.timers.tick(5 * MIN + 1);
  assert.equal(tiny.status().running, false);
  tiny.setIdleMinutes(10);
});

test('wiring: no warm start at launch or after install; the setting reaches the helper; the card offers it', () => {
  const ipc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-features.js'), 'utf8');
  assert.doesNotMatch(ipc, /akronTiny\.start\(/, 'nothing starts the helper before a request');
  assert.match(ipc, /\^idle:\\d\+\$/);
  assert.match(ipc, /akronTiny\.setIdleMinutes\(Number\(action\.slice\(5\)\)\)/);
  const card = fs.readFileSync(path.join(ROOT, 'src', 'components', 'settings', 'ExtendedSettingsPanels.jsx'), 'utf8');
  assert.match(card, /data-testid="akron-tiny-idle"/);
  assert.match(card, /act\('idle:' \+ e\.target\.value\)/);
  assert.match(card, /stops after \{st\.idleMinutes \|\| 10\} minutes unused/);
});
