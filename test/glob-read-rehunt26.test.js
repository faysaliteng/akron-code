'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Round 26: Glob listed names inside ~/.ssh etc.; Read of huge documents had no size guard.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Glob over home skips .ssh, lists notes, and hides symlinks to protected files', async () => {
  const { executors } = require('../electron/tools');
  const h = os.homedir();
  fs.mkdirSync(path.join(h, '.ssh'), { recursive: true });
  fs.mkdirSync(path.join(h, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(h, '.ssh', 'id_x'), 'k');
  fs.writeFileSync(path.join(h, 'notes', 'x.txt'), 'n');
  fs.symlinkSync(path.join(h, '.ssh', 'id_x'), path.join(h, 'notes', 'id_link'));
  for (const pat of ['**/id_*', '**/*']) {
    const out = await executors.glob({ pattern: pat, path: h, cwd: h });
    assert.ok(!/\.ssh/.test(out), out);
    assert.ok(!/id_link/.test(out), out);
  }
  const out = await executors.glob({ pattern: '**/*.txt', path: h, cwd: h });
  assert.match(out, /notes\/x\.txt/);
});

test('big documents are refused with a Bash hint', async () => {
  const { executors } = require('../electron/tools');
  const doc = require('../electron/doc-studio');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bigdoc-'));
  const csv = path.join(d, 'big.sqlite'); fs.writeFileSync(csv, ''); fs.truncateSync(csv, 30 * 1024 * 1024);
  const tsv = path.join(d, 'big.tsv'); fs.writeFileSync(tsv, ''); fs.truncateSync(tsv, 30 * 1024 * 1024);
  const pdf = path.join(d, 'big.pdf'); fs.writeFileSync(pdf, ''); fs.truncateSync(pdf, 60 * 1024 * 1024);
  const ok = path.join(d, 'ok.csv'); fs.writeFileSync(ok, 'a,b\n1,2\n');
  for (const f of [csv, pdf]) {
    const r = await executors.read_file({ path: f, cwd: d });
    assert.match(r, /limit.*Bash/s);
    await assert.rejects(doc.readDocument(f), /limit/);
  }
  await assert.rejects(doc.readDocument(tsv), /limit/);
  const r = await executors.read_file({ path: ok, cwd: d });
  assert.ok(!/limit/.test(r), r);
});
