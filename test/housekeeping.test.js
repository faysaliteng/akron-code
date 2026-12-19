'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Housekeeping: old operational records age out, chats and settings are never
// touched, checkpoints go whole, logs are capped, replaced CLI copies removed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const hk = require('../electron/housekeeping');

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
function mk(file, body, ageDays) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  const t = new Date(now - ageDays * DAY);
  fs.utimesSync(file, t, t);
}

test('old records go, recent ones and protected data stay', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hk-'));
  mk(path.join(home, 'agent-runs', 'old.json'), 'x'.repeat(1000), 40);
  mk(path.join(home, 'agent-runs', 'new.json'), 'y', 2);
  mk(path.join(home, 'spills', 'conv1', 'old.txt'), 'z'.repeat(500), 45);
  // a checkpoint snapshot: one old file and one recent -> kept whole
  mk(path.join(home, 'checkpoints', 'c1', 'snapA', 'meta.json'), '{}', 40);
  mk(path.join(home, 'checkpoints', 'c1', 'snapA', 'b1'), 'b', 1);
  // an all-old snapshot -> removed whole
  mk(path.join(home, 'checkpoints', 'c1', 'snapB', 'meta.json'), '{}', 40);
  mk(path.join(home, 'checkpoints', 'c1', 'snapB', 'b1'), 'b', 40);
  // protected: never touched however old
  for (const rel of ['akron.db', 'sessions/s.json', 'memory.json', 'media-cache/img.png', 'audit-ledger.jsonl', 'skills/a/SKILL.md', 'plugins-git/p/README.md'])
    mk(path.join(home, rel), 'keep', 400);

  const r = await hk.run({ home, retentionDays: 30, now: () => now });
  assert.ok(!fs.existsSync(path.join(home, 'agent-runs', 'old.json')));
  assert.ok(fs.existsSync(path.join(home, 'agent-runs', 'new.json')));
  assert.ok(!fs.existsSync(path.join(home, 'spills', 'conv1')));
  assert.ok(fs.existsSync(path.join(home, 'checkpoints', 'c1', 'snapA', 'meta.json')), 'a snapshot with a recent file stays whole');
  assert.ok(!fs.existsSync(path.join(home, 'checkpoints', 'c1', 'snapB')));
  for (const rel of ['akron.db', 'sessions/s.json', 'memory.json', 'media-cache/img.png', 'audit-ledger.jsonl', 'skills/a/SKILL.md', 'plugins-git/p/README.md'])
    assert.ok(fs.existsSync(path.join(home, rel)), rel + ' must never be removed');
  assert.ok(r.freed >= 1500);
  assert.ok(fs.existsSync(path.join(home, 'housekeeping.json')));
});

test('retention 0 keeps everything; logs are still capped', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hk0-'));
  mk(path.join(home, 'agent-runs', 'ancient.json'), 'x', 900);
  const big = path.join(home, 'logs', 'rate-limits.jsonl');
  mk(big, 'x'.repeat(6 * 1024 * 1024), 0);
  await hk.run({ home, retentionDays: 0, now: () => now });
  assert.ok(fs.existsSync(path.join(home, 'agent-runs', 'ancient.json')));
  assert.ok(!fs.existsSync(big) || fs.statSync(big).size < 5 * 1024 * 1024);
  assert.ok(fs.existsSync(big + '.1'), 'rotated, not deleted');
});

test('a replaced old CLI copy is removed only when the current one is healthy', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hkrt-'));
  const ud = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hkud-'));
  mk(path.join(home, 'runtimes', 'codex', '1.0.0', 'bin'), 'old', 30);
  mk(path.join(home, 'runtimes', 'grok', '1.0.0', 'bin'), 'old', 30);
  fs.mkdirSync(path.join(ud, 'runtimes', 'codex', '2.0.0'), { recursive: true });
  fs.symlinkSync('2.0.0', path.join(ud, 'runtimes', 'codex', 'current'));
  const t = new Date(now - 30 * DAY);
  for (const id of ['codex', 'grok']) fs.utimesSync(path.join(home, 'runtimes', id), t, t);
  await hk.run({ home, userData: ud, retentionDays: 30, now: () => now });
  assert.ok(!fs.existsSync(path.join(home, 'runtimes', 'codex')), 'replaced copy removed');
  assert.ok(fs.existsSync(path.join(home, 'runtimes', 'grok')), 'no healthy replacement: kept');
});
