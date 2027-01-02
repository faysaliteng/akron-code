'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 47, items 3 and 7: clearing Akron Tiny's examples resets the share cursor (and a cursor past a
// file's end starts again at 0), and the router's cache is keyed on a cheap stamp instead of parsing
// every sample on each prediction. A temporary AUTOBOT_HOME: the real ~/.autobot/tiny-dataset is
// never read or written; the "server" is a stand-in.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'hunt47-tiny-share-'));
process.env.AKRON_TINY_DATA = 'on';
const test = require('node:test');
const assert = require('node:assert/strict');

const ds = require('../electron/tiny-dataset');
const share = require('../electron/tiny-share');
const router = require('../electron/tiny-router');
assert.ok(ds.dir().startsWith(process.env.AUTOBOT_HOME), 'test home only');

const fakeServer = () => {
  const calls = [];
  const call = async (method, p, body) => { calls.push({ method, p, prompts: (body && body.samples || []).map((s) => s.prompt) }); return { accepted: body.samples.length, stored: 0 }; };
  return { calls, call };
};
const DEC = (i) => Date.UTC(2026, 11, 5, 9, i);
const shareFile = () => path.join(ds.dir(), 'share.json');

test('3 clear() resets the share cursor: new examples in the same month file are shared', async () => {
  for (let i = 0; i < 5; i += 1) ds.add({ kind: 'turn', own: true, prompt: 'old ' + i }, { now: DEC(i) });
  share.setSharing(true);
  const srv = fakeServer();
  await share.uploadNow({ call: srv.call });
  assert.equal(srv.calls.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(shareFile(), 'utf8')).cursor['samples-2026-12.jsonl'], 5);

  ds.clear();
  const after = JSON.parse(fs.readFileSync(shareFile(), 'utf8'));
  assert.deepEqual(after.cursor, {}, 'cursor reset');
  assert.equal(after.share, true, 'the switch stays on');
  assert.equal(after.sharedTotal, 5, 'the total stays');

  for (let i = 0; i < 2; i += 1) ds.add({ kind: 'turn', own: true, prompt: 'new ' + i }, { now: DEC(10 + i) });
  assert.equal(share.pending().length, 2);
  await share.uploadNow({ call: srv.call });
  assert.deepEqual(srv.calls[1].prompts, ['new 0', 'new 1']);
  assert.equal(share.pending().length, 0);
});

test('3 a cursor past a file\'s end (cleared elsewhere) starts again at 0 and is not resent forever', async () => {
  ds.clear();
  // A stale cursor, as an older version's clear() left it.
  const s = JSON.parse(fs.readFileSync(shareFile(), 'utf8'));
  fs.writeFileSync(shareFile(), JSON.stringify({ ...s, cursor: { 'samples-2026-12.jsonl': 40 } }));
  for (let i = 0; i < 3; i += 1) ds.add({ kind: 'turn', own: true, prompt: 'after ' + i }, { now: DEC(20 + i) });
  assert.deepEqual(share.pending().map((p) => p.index), [0, 1, 2]);
  const srv = fakeServer();
  await share.uploadNow({ call: srv.call });
  assert.deepEqual(srv.calls[0].prompts, ['after 0', 'after 1', 'after 2']);
  assert.equal(JSON.parse(fs.readFileSync(shareFile(), 'utf8')).cursor['samples-2026-12.jsonl'], 3, 'the stale cursor was replaced, not kept by Math.max');
  await share.uploadNow({ call: srv.call });
  assert.equal(srv.calls.length, 1, 'nothing sent twice');
});

test('3 clear() without a share file writes none', () => {
  fs.rmSync(shareFile(), { force: true });
  ds.clear();
  assert.equal(fs.existsSync(shareFile()), false);
});

test('7 changeStamp moves on add and clear, without parsing samples', (t) => {
  const a = ds.changeStamp();
  ds.add({ kind: 'turn', own: true, prompt: 'stamp' }, { now: DEC(30) });
  const b = ds.changeStamp();
  assert.notEqual(a, b);
  ds.clear();
  assert.notEqual(ds.changeStamp(), b);
  const spy = t.mock.method(ds, 'readAll');
  ds.changeStamp();
  assert.equal(spy.mock.callCount(), 0);
});

test('7 predictions reuse the trained router: no stats()/readAll() per prediction until the data changes', async (t) => {
  router._resetServerRouter();
  ds.add({ kind: 'turn', own: true, prompt: 'fix the failing login test', labels: { needs_tools: true, toolCalls: 3, tools: ['Read'] }, outcome: { ok: true } }, { now: DEC(40) });
  await router.ready();
  const stats = t.mock.method(ds, 'stats');
  const readAll = t.mock.method(ds, 'readAll');
  for (let i = 0; i < 20; i += 1) router.predictNow('refactor the parser ' + i);
  assert.equal(stats.mock.callCount(), 0, 'stats() is never called');
  assert.equal(readAll.mock.callCount(), 0, 'samples are not re-read while nothing changed');
  ds.add({ kind: 'turn', own: true, prompt: 'add a dark mode toggle', labels: { needs_tools: true, toolCalls: 2, tools: ['Edit'] }, outcome: { ok: true } }, { now: DEC(41) });
  router.predictNow('next');
  assert.equal(readAll.mock.callCount(), 1, 'a change retrains once');
  await router.ready();
  router.predictNow('again');
  assert.equal(readAll.mock.callCount(), 1);
});
