const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WC = path.join(__dirname, '..', 'wc.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wc-'));
fs.writeFileSync(path.join(dir, 'a.txt'), 'one two\nthree\n');
fs.writeFileSync(path.join(dir, 'b.txt'), 'héllo wörld');
const run = (args, input) => spawnSync(process.execPath, [WC, ...args], { cwd: dir, input, encoding: 'utf8' });
const cols = (...n) => n.map((x) => String(x).padStart(8)).join('');

test('all counts for one file', () => { const r = run(['a.txt']); assert.equal(r.stdout, `${cols(2, 3, 14)} a.txt\n`); assert.equal(r.status, 0); });
test('bytes are bytes, not characters', () => assert.equal(run(['-c', 'b.txt']).stdout, `${cols(13)} b.txt\n`));
test('flags keep the fixed order', () => assert.equal(run(['-w', '-l', 'a.txt']).stdout, `${cols(2, 3)} a.txt\n`));
test('two files and a total', () => {
  const out = run(['-l', 'a.txt', 'b.txt']).stdout;
  assert.equal(out, `${cols(2)} a.txt\n${cols(0)} b.txt\n${cols(2)} total\n`);
});
test('standard input without a name', () => assert.equal(run([], 'x y\nz\n').stdout, `${cols(2, 3, 6)}\n`));
test('missing file: message, others counted, exit 1', () => {
  const r = run(['-l', 'nope.txt', 'a.txt']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /wc\.js: nope\.txt: No such file/);
  assert.match(r.stdout, /a\.txt/);
});
