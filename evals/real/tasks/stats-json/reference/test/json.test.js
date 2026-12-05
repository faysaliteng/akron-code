const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CLI = path.join(__dirname, '..', 'stats.js');

test('--json output, errors and unknown options', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), '2\n4\nx\n');
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' });

  const ok = run('a.txt', '--json');
  assert.deepEqual(JSON.parse(ok.stdout), {
    files: [{ file: 'a.txt', count: 2, min: 2, max: 4, mean: 3, invalid: 1 }],
    total: { count: 2, min: 2, max: 4, mean: 3, invalid: 1 },
    errors: [],
  });

  const missing = run('--json', 'nope.txt');
  assert.equal(missing.status, 1);
  assert.equal(missing.stderr, '');
  assert.deepEqual(JSON.parse(missing.stdout).errors, [{ file: 'nope.txt', error: 'not found' }]);

  const bad = run('--yaml', 'a.txt');
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown option --yaml/);
  fs.rmSync(dir, { recursive: true, force: true });
});
