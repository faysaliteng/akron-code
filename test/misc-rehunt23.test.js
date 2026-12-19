require('./helpers/seal-home');
'use strict';
// Round 23: a save whose target is held for a moment (Windows antivirus or indexer) is retried, not lost.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('writeFileDurable retries a briefly held target and still saves', () => {
  const { writeFileDurable } = require('../electron/secret-fields');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh23-'));
  const f = path.join(d, 'settings.json');
  fs.writeFileSync(f, '{"a":1}');
  const real = fs.renameSync;
  let fails = 2;
  fs.renameSync = function (a, b) { if (String(b) === f && fails-- > 0) { const e = new Error('busy'); e.code = 'EBUSY'; throw e; } return real.call(this, a, b); };
  try { writeFileDurable(f, '{"a":2}'); } finally { fs.renameSync = real; }
  assert.strictEqual(fs.readFileSync(f, 'utf8'), '{"a":2}');
  assert.deepStrictEqual(fs.readdirSync(d), ['settings.json'], 'no temp file left');
});

test('a held target that never frees up still fails cleanly with no temp file left', () => {
  const { writeFileDurable } = require('../electron/secret-fields');
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'rh23-'));
  const f = path.join(d, 'x.json');
  const real = fs.renameSync;
  fs.renameSync = function () { const e = new Error('perm'); e.code = 'EPERM'; throw e; };
  try { assert.throws(() => writeFileDurable(f, '{}'), (e) => e.code === 'EPERM'); } finally { fs.renameSync = real; }
  assert.deepStrictEqual(fs.readdirSync(d), []);
});

test('the Windows terminal timeout ends the stuck shell instead of queueing behind it', () => {
  const s = fs.readFileSync(path.join(__dirname, '../electron/shell.js'), 'utf8');
  assert.match(s, /'taskkill', \['\/PID', String\(entry\.proc\.pid\), '\/T', '\/F'\]/);
  assert.match(s, /entry\.exited = true;/);
});
