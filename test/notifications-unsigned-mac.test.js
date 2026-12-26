'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Electron 42+ (item 13e): macOS notifications need a signed app; when the native one
// fails, the same text goes out through `display notification`, with the text passed
// as arguments so quotes cannot break the script.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createNotificationService } = require('../electron/notifications');

function fakeNotification(failWith) {
  return class extends EventEmitter {
    static isSupported() { return true; }
    constructor(opts) { super(); this.opts = opts; }
    show() { if (failWith) setImmediate(() => this.emit('failed', {}, failWith)); }
  };
}

test('a failed macOS notification falls back to display notification', async () => {
  const calls = [];
  const svc = createNotificationService({
    platform: 'darwin', NotificationClass: fakeNotification('UNErrorDomain error 1 (not allowed)'), appMod: { dock: null },
    execFileFn: (cmd, args, opts, cb) => { calls.push({ cmd, args }); cb && cb(null); },
  });
  const r = svc.notify({ title: 'Akron Code', body: 'Task "build" is done', force: true });
  assert.equal(r.shown, true);
  await new Promise((res) => setImmediate(res));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, '/usr/bin/osascript');
  assert.deepEqual(calls[0].args.slice(-3), ['Akron Code', 'Task "build" is done', '']);
  assert.ok(!calls[0].args.slice(0, 6).join(' ').includes('build'), 'the text is an argument, not part of the script');
  assert.match(svc._lastFallback().error, /not allowed/);
});

test('a working notification, or another platform, never runs the fallback', async () => {
  const calls = [];
  const exec = (cmd, args) => { calls.push(args); };
  createNotificationService({ platform: 'darwin', NotificationClass: fakeNotification(null), appMod: { dock: null }, execFileFn: exec }).notify({ title: 't', body: 'b', force: true });
  createNotificationService({ platform: 'win32', NotificationClass: fakeNotification('x'), appMod: {}, execFileFn: exec }).notify({ title: 't', body: 'b', force: true });
  await new Promise((res) => setImmediate(res));
  assert.equal(calls.length, 0);
});

test('a test run shows nothing in the notification centre of the person at this computer', { skip: process.env.GITHUB_ACTIONS ? 'GitHub\'s machines may show it' : false }, () => {
  const cp = require('node:child_process'); const real = cp.execFile; const started = [];
  cp.execFile = (cmd) => { started.push(cmd); }; // harmless also when the guard is gone
  const { EventEmitter } = require('node:events');
  const made = []; class Refused extends EventEmitter { constructor() { super(); made.push(this); } show() {} static isSupported() { return true; } }
  try {
    const s = createNotificationService({ NotificationClass: Refused, getWindows: () => [], platform: 'darwin' });
    s.notify({ title: 'Made up', body: 'for alice', force: true, platform: 'darwin' });
    assert.equal(made.length, 1);
    made[0].emit('failed', {}, 'not signed');
    assert.deepEqual(started, []);
  } finally { cp.execFile = real; }
});
