'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: file tools dropped `$name` from paths, damaged Latin-1 files, wrote invalid
// notebooks, and turned new text into CRLF in an LF file with one CRLF line.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { executors, applyEdit } = require('../electron/tools');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tools-hunt-'));

test('a $name in a path is kept (Remix route files)', async () => {
  const dir = tmp();
  await executors.write_file({ file_path: 'app/routes/users.$userId.tsx', content: 'x\n', cwd: dir });
  assert.ok(fs.existsSync(path.join(dir, 'app', 'routes', 'users.$userId.tsx')));
  assert.ok(!fs.existsSync(path.join(dir, 'app', 'routes', 'users..tsx')));
});

test('a Latin-1 file is refused, not damaged', async () => {
  const dir = tmp();
  const fp = path.join(dir, 'a.properties');
  const bytes = Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x3d, 0x63, 0x61, 0x66, 0xe9, 0x0a, 0x78, 0x3d, 0x31, 0x0a]); // name=café (Latin-1)\nx=1\n
  fs.writeFileSync(fp, bytes);
  const out = await executors.edit_file({ file_path: fp, old_string: 'x=1', new_string: 'x=2', cwd: dir });
  assert.match(String(out), /not UTF-8/);
  assert.ok(fs.readFileSync(fp).equals(bytes), 'bytes unchanged');
  const ok = path.join(dir, 'b.txt'); fs.writeFileSync(ok, 'café\nx=1\n');
  assert.doesNotMatch(String(await executors.edit_file({ file_path: ok, old_string: 'x=1', new_string: 'x=2', cwd: dir })), /not UTF-8/);
});

test('one CRLF line does not make new text CRLF in an LF file; a CRLF file stays CRLF', () => {
  const r = applyEdit('a\nb\nc\r\nd\n', 'b', 'b1\nb2', false);
  assert.equal(r.raw, 'a\nb1\nb2\nc\r\nd\n');
  const r2 = applyEdit('a\r\nb\r\nc\r\n', 'b', 'b1\nb2', false);
  assert.equal(r2.raw, 'a\r\nb1\r\nb2\r\nc\r\n');
});

test('notebooks stay valid: no outputs on markdown, no ids before nbformat 4.5', async () => {
  const dir = tmp();
  const fp = path.join(dir, 'n.ipynb');
  fs.writeFileSync(fp, JSON.stringify({ nbformat: 4, nbformat_minor: 4, metadata: {}, cells: [{ cell_type: 'code', metadata: {}, source: ['1'], outputs: [{ output_type: 'stream', name: 'stdout', text: ['1'] }], execution_count: 1 }] }));
  await executors.notebook_edit({ notebook_path: fp, cell_id: '0', cell_type: 'markdown', new_source: '# T', cwd: dir });
  await executors.notebook_edit({ notebook_path: fp, edit_mode: 'insert', new_source: 'print(2)', cwd: dir });
  const nb = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const md = nb.cells.find((c) => c.cell_type === 'markdown');
  assert.ok(md && !('outputs' in md) && !('execution_count' in md), JSON.stringify(md));
  assert.ok(nb.cells.every((c) => !('id' in c)), 'no ids in a 4.4 notebook');
});
