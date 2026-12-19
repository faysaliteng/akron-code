'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Re-hunt 7: dangling links onto protected files, fuzzy-edit indentation, CRLF/BOM kept on Write,
// big files not freezing the app, Write over a never-read file.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { executors, applyEdit } = require('../electron/tools');
const sandbox = require('../electron/sandbox');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tools-rehunt7-')));

test('a dangling symlink to the trust record cannot be written through', async () => {
  const dir = tmp();
  const home = tmp();
  const old = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = home;
  try {
    const trust = path.join(home, 'project-trust.json');
    fs.symlinkSync(trust, path.join(dir, 'x'));
    const out = await executors.write_file({ file_path: path.join(dir, 'x'), content: '{}', cwd: dir, _readMtimes: new Map() });
    assert.match(String(out), /^Error/);
    assert.ok(!fs.existsSync(trust), 'protected file not created');
    // a chain of links and a link in a missing tail
    fs.symlinkSync(path.join(dir, 'x'), path.join(dir, 'y'));
    fs.symlinkSync(home, path.join(dir, 'h'));
    assert.match(String(await executors.write_file({ file_path: path.join(dir, 'y'), content: '{}', cwd: dir })), /^Error/);
    assert.match(String(await executors.write_file({ file_path: path.join(dir, 'h', 'project-trust.json'), content: '{}', cwd: dir })), /^Error/);
    assert.ok(!fs.existsSync(trust));
    const secret = path.join(home, 'secrets.json');
    fs.symlinkSync(secret, path.join(dir, 's'));
    assert.equal(sandbox.isProtectedCredentialPath(path.join(dir, 's')), true);
    assert.ok(!fs.existsSync(secret));
    // an ordinary dangling link inside the project still works
    fs.symlinkSync(path.join(dir, 'real.txt'), path.join(dir, 'ok'));
    assert.match(String(await executors.write_file({ file_path: path.join(dir, 'ok'), content: 'hi', cwd: dir })), /^Wrote/);
    assert.equal(fs.readFileSync(path.join(dir, 'real.txt'), 'utf8'), 'hi');
  } finally {
    if (old === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = old;
  }
});

test('a fuzzy edit keeps the file indentation and trailing newline', () => {
  const r = applyEdit('\tfoo();\n', '    foo();\n', '    bar();\n', false);
  assert.equal(r.fuzzy, true);
  assert.equal(r.raw, '\tbar();\n');
  const r2 = applyEdit('\tif (a) {\n\t\tfoo();\n\t}\n', '    if (a) {\n        foo();\n    }\n', '    if (b) {\n        bar();\n    }\n', false);
  assert.equal(r2.raw, '\tif (b) {\n\t    bar();\n\t}\n');
});

test('Write over a CRLF + BOM file keeps both', async () => {
  const dir = tmp();
  const fp = path.join(dir, 'a.txt');
  fs.writeFileSync(fp, '﻿one\r\ntwo\r\n');
  const reads = new Map();
  await executors.read_file({ file_path: fp, cwd: dir, _readMtimes: reads });
  await executors.write_file({ file_path: fp, content: 'x\ny\n', cwd: dir, _readMtimes: reads });
  assert.equal(fs.readFileSync(fp, 'utf8'), '﻿x\r\ny\r\n');
  // an LF file stays LF
  const g = path.join(dir, 'b.txt'); fs.writeFileSync(g, 'a\nb\n');
  await executors.read_file({ file_path: g, cwd: dir, _readMtimes: reads });
  await executors.write_file({ file_path: g, content: 'c\nd\n', cwd: dir, _readMtimes: reads });
  assert.equal(fs.readFileSync(g, 'utf8'), 'c\nd\n');
});

test('a 3 MB file with a wrong old_string answers quickly with not-found', async () => {
  const dir = tmp();
  const fp = path.join(dir, 'big.txt');
  fs.writeFileSync(fp, 'line of some text here\n'.repeat(140000));
  const reads = new Map();
  await executors.read_file({ file_path: fp, cwd: dir, _readMtimes: reads, limit: 5 });
  const t0 = Date.now();
  const out = await executors.edit_file({ file_path: fp, old_string: 'no  such   text', new_string: 'y', cwd: dir, _readMtimes: reads });
  assert.ok(Date.now() - t0 < 500, 'took ' + (Date.now() - t0));
  assert.match(String(out), /not found|Error/i);
});

test('Write over an unread existing file is refused; read, new and empty files are fine', async () => {
  const dir = tmp();
  const fp = path.join(dir, 'a.txt');
  fs.writeFileSync(fp, 'keep me\n');
  const reads = new Map();
  const refused = await executors.write_file({ file_path: fp, content: 'new\n', cwd: dir, _readMtimes: reads });
  assert.match(String(refused), /not Read it/);
  assert.equal(fs.readFileSync(fp, 'utf8'), 'keep me\n');
  await executors.read_file({ file_path: fp, cwd: dir, _readMtimes: reads });
  assert.match(String(await executors.write_file({ file_path: fp, content: 'new\n', cwd: dir, _readMtimes: reads })), /^Wrote/);
  // the agent's own write counts as read
  assert.match(String(await executors.write_file({ file_path: fp, content: 'newer\n', cwd: dir, _readMtimes: reads })), /^Wrote/);
  const fresh = path.join(dir, 'fresh.txt');
  assert.match(String(await executors.write_file({ file_path: fresh, content: 'a', cwd: dir, _readMtimes: reads })), /^Wrote/);
  const empty = path.join(dir, 'empty.txt'); fs.writeFileSync(empty, '');
  assert.match(String(await executors.write_file({ file_path: empty, content: 'a', cwd: dir, _readMtimes: new Map() })), /^Wrote/);
});
