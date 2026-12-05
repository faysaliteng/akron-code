'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46t round, 5 Dec 2026 (1.7.51): generate_document with no output path and no project folder wrote
// doc-<hex>.pdf into process.cwd()/.akron-studio, the folder the app was started from. Started from a
// terminal in a git checkout it littered the checkout; started from Finder the folder is "/" and the write failed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const docStudio = require('../electron/doc-studio');

test('no output path and no project folder: the file goes to the temp folder, the start folder stays empty', async (t) => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-docdef-')));
  const launchDir = path.join(base, 'launched-from');
  fs.mkdirSync(launchDir);
  const before = process.cwd();
  process.chdir(launchDir);
  let made = '';
  t.after(() => { process.chdir(before); if (made) fs.rmSync(made, { force: true }); fs.rmSync(base, { recursive: true, force: true }); });
  const r = await docStudio.generateDocument({ title: 'Note', content: 'Hello.' }, {});
  made = r.path || r.output_path || '';
  assert.ok(made, 'a file path is returned');
  assert.ok(fs.existsSync(made), 'the file exists');
  assert.ok(made.startsWith(path.join(fs.realpathSync(os.tmpdir()), '.akron-studio')) || made.startsWith(path.join(os.tmpdir(), '.akron-studio')), made);
  assert.deepStrictEqual(fs.readdirSync(launchDir), [], 'nothing written where the app was started');
});

test('a project folder given: the default file still goes into that project', async (t) => {
  const ws = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-docws-')));
  t.after(() => fs.rmSync(ws, { recursive: true, force: true }));
  const r = await docStudio.generateDocument({ title: 'Note', content: 'Hello.' }, { cwd: ws });
  const made = r.path || r.output_path || '';
  assert.strictEqual(path.dirname(made), path.join(ws, '.akron-studio'));
  assert.ok(fs.existsSync(made));
});
