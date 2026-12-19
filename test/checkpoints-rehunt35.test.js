'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Round 35: tool snapshots outside the project survive a workspace scan setting cwd; 50 MB per-file cap; pruning.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ck = require('../electron/checkpoints');

const made = [];
function tmp(tag) { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `akron-ck35-${tag}-`))); made.push(d); return d; }
let n = 0;
const cid = () => `c35-${process.pid}-${++n}`;
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } });

test('rewind restores a Write-snapshotted file outside the project even after a workspace scan set cwd', () => {
  const proj = tmp('proj'); const outside = tmp('out');
  const f = path.join(outside, 'note.txt');
  fs.writeFileSync(f, 'old');
  const conv = cid();
  ck.snapshotFile(conv, 't1', f);
  fs.writeFileSync(f, 'new');
  const before = { stats: new Map(), preBytes: new Map(), preSigs: new Map(), dirty: new Set(), blobs: new Map(), conv: new Set() };
  fs.writeFileSync(path.join(proj, 'a.txt'), 'x');
  ck.snapshotWorkspaceChanges(conv, 't1', proj, before, new Map([[path.join(proj, 'a.txt'), '1:1']]));
  assert.equal(ck.listCheckpoints(conv)[0].cwd, proj);
  const r = ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(f, 'utf8'), 'old');
  assert.ok(r.restored.includes(f));
  assert.ok(!r.skipped.includes(f));
});

test('legacy records without viaTool are still filtered by cwd', () => {
  const proj = tmp('proj'); const outside = tmp('out');
  const f = path.join(outside, 'x.txt'); fs.writeFileSync(f, 'new');
  const conv = cid();
  const dir = ck.snapDir(conv, 't1'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '0-x'), 'old');
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ id: 't1', turn: 't1', at: new Date().toISOString(), cwd: proj, files: [{ path: f, backup: '0-x', existed: true }] }));
  const r = ck.restore(conv, 't1');
  assert.deepEqual(r.skipped, [f]);
  assert.equal(fs.readFileSync(f, 'utf8'), 'new');
});

test('a file over the cap is not copied and rewind reports it skipped as too-large', () => {
  const d = tmp('big'); const f = path.join(d, 'big.bin');
  fs.closeSync(fs.openSync(f, 'w')); fs.truncateSync(f, ck.MAX_FILE_BYTES + 1);
  const conv = cid();
  const rec = ck.snapshotFile(conv, 't1', f);
  assert.equal(rec.state, 'too-large');
  assert.equal(rec.backup, null);
  assert.deepEqual(fs.readdirSync(ck.snapDir(conv, 't1')), ['meta.json']);
  const r = ck.restore(conv, 't1');
  assert.deepEqual(r.skipped, [f]);
  assert.equal(r.skippedReasons[f], 'too-large');
  assert.equal(fs.statSync(f).size, ck.MAX_FILE_BYTES + 1);
});

test('pruning drops the oldest turns, never the newest, and pruned turns are not listed', async () => {
  const d = tmp('prune'); const conv = cid();
  for (let i = 1; i <= 5; i++) {
    const f = path.join(d, `f${i}.txt`); fs.writeFileSync(f, 'x'.repeat(1000));
    ck.snapshotFile(conv, `t${i}`, f);
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(ck.listCheckpoints(conv).length, 5);
  assert.equal(ck.pruneConversation(conv, { maxTurns: 3 }), 2);
  assert.deepEqual(ck.listCheckpoints(conv).map((c) => c.turn), ['t3', 't4', 't5']);
  assert.equal(ck.pruneConversation(conv, { maxBytes: 1 }), 2);
  assert.deepEqual(ck.listCheckpoints(conv).map((c) => c.turn), ['t5']);
  assert.equal(ck.pruneConversation(conv, { maxTurns: 0, maxBytes: 0 }), 0);
});
