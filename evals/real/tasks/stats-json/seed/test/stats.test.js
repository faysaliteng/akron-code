const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { summarize } = require('../stats');

const CLI = path.join(__dirname, '..', 'stats.js');

test('summarize counts numbers and invalid lines', () => {
  assert.deepEqual(summarize('1\n5\n\nx\n3\n'), { count: 3, min: 1, max: 5, mean: 3, invalid: 1 });
});

test('prints one line per file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), '2\n4\n');
  const r = spawnSync(process.execPath, [CLI, 'a.txt'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.stdout, 'a.txt: count=2 min=2 max=4 mean=3.00 invalid=0\n');
  assert.equal(r.status, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});
