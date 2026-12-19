'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { applyPatchToWorkspace, parsePatch } = require('../electron/apply-patch');

const imp = (...p) => import(pathToFileURL(path.join(__dirname, '..', ...p)).href);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'akron-patch11-'));
const apply = (cwd, patch) => applyPatchToWorkspace({ patch, cwd });

test('case-only rename keeps the file (either filesystem)', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'src'));
  fs.writeFileSync(path.join(d, 'src', 'Foo.js'), 'a\nb\n');
  const r = apply(d, '*** Begin Patch\n*** Update File: src/Foo.js\n*** Move to: src/foo.js\n@@\n a\n-b\n+c\n*** End Patch');
  assert.equal(r.ok, true, r.error);
  const names = fs.readdirSync(path.join(d, 'src'));
  assert.deepEqual(names, ['foo.js']);
  assert.equal(fs.readFileSync(path.join(d, 'src', 'foo.js'), 'utf8'), 'a\nc\n');
});

test('CRLF files stay CRLF; BOM kept; unchanged lines byte-identical', () => {
  const d = tmp();
  const f = path.join(d, 'a.txt');
  fs.writeFileSync(f, '﻿one\r\ntwo\r\nthree\r\n');
  const r = apply(d, '*** Begin Patch\n*** Update File: a.txt\n@@\n one\n-two\n+2\n+2b\n three\n*** End Patch');
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(f, 'utf8'), '﻿one\r\n2\r\n2b\r\nthree\r\n');
  fs.writeFileSync(f, 'x\ny\nz');
  assert.equal(apply(d, '*** Begin Patch\n*** Update File: a.txt\n@@\n y\n+y2\n z\n*** End Patch').ok, true);
  assert.equal(fs.readFileSync(f, 'utf8'), 'x\ny\ny2\nz');
});

test('unified diff: removed "-- x" line does not end the hunk', () => {
  const diff = ['--- a/q.sql', '+++ b/q.sql', '@@ -1,4 +1,3 @@', ' select 1;', '--- old comment', ' select 2;', '-select 3;', '+select 4;', ''].join('\n');
  const p = parsePatch(diff);
  assert.equal(p.hunks.length, 1);
  const lines = p.hunks[0].chunks[0].lines;
  assert.equal(lines.length, 5);
  assert.deepEqual(lines[1], { op: '-', text: '-- old comment' });
  const two = diff + '--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-x\n+y\n';
  assert.equal(parsePatch(two).hunks.length, 2);
});

test('same file patched twice applies cumulatively; Add/Move onto an existing path refuse', () => {
  const d = tmp();
  const f = path.join(d, 'a.txt');
  fs.writeFileSync(f, '1\n2\n3\n');
  const r = apply(d, '*** Begin Patch\n*** Update File: a.txt\n@@\n-1\n+one\n*** Update File: a.txt\n@@\n-3\n+three\n*** End Patch');
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(f, 'utf8'), 'one\n2\nthree\n');
  const add = apply(d, '*** Begin Patch\n*** Add File: a.txt\n+new\n*** End Patch');
  assert.equal(add.ok, false);
  assert.equal(fs.readFileSync(f, 'utf8'), 'one\n2\nthree\n');
  fs.writeFileSync(path.join(d, 'b.txt'), 'keep\n');
  const mv = apply(d, '*** Begin Patch\n*** Update File: a.txt\n*** Move to: b.txt\n@@\n-2\n+two\n*** End Patch');
  assert.equal(mv.ok, false);
  assert.equal(fs.readFileSync(path.join(d, 'b.txt'), 'utf8'), 'keep\n');
  assert.equal(fs.existsSync(f), true);
});

test('devserver spawns with windowsHide', async () => {
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'devserver.js'), 'utf8'), /detached: true, stdio: 'ignore', shell: launch\.shell, windowsHide: true/);
});

test('linkify protects reference definitions, titled links, and stays linear', async () => {
  const { linkifyBareDomains } = await imp('src', 'utils', 'linkAndFileHelpers.js');
  for (const s of [
    '[docs]: community.lovable.app/events',
    '[docs]: <community.lovable.app/events> "Title here"',
    'see [a](community.lovable.app/x "the title") ok',
    "see [a](community.lovable.app/x 'the title') ok",
  ]) assert.equal(linkifyBareDomains(s), s, s);
  assert.match(linkifyBareDomains('visit community.lovable.app/x now'), /\[community\.lovable\.app\/x\]\(https:\/\//);
  for (const ch of ['[', '<', '[a](']) {
    const big = (ch + 'a ').repeat(50000);
    const t0 = Date.now();
    linkifyBareDomains(big);
    assert.ok(Date.now() - t0 < 200, `${ch} took ${Date.now() - t0} ms`);
  }
});
