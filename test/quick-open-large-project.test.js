'use strict';
require('./helpers/seal-home');
// A project of 50,000 files has more than 50,000 entries, because folders count too: the file box asked for 50,000 and never
// knew the last folders, without a word about it (found by scripts/perf/scenes.js, 26 Dec 2026).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { project } = require('../scripts/perf/big-user');
const { BIG } = require('../electron/perf-scenes');
const watcher = require('../electron/ide/fs-watcher');

const asked = Number(/readAllFiles = useCallback\(\(\) => readNodes\(\{ maxEntries: (\d+)/.exec(fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'IdeWorkbench.jsx'), 'utf8'))[1]);
const files = (nodes, out = []) => { for (const n of nodes) { if (!n.isDir) out.push(n.name); if (n.children) files(n.children, out); } return out; };

test('the box for files knows every file of a project with 50,000 of them, the last folder too', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-quick-')));
  try {
    assert.equal(project(dir), BIG.project.files);
    const r = await watcher.readTreeAsync(dir, { maxEntries: asked, maxDepth: 24 });
    const all = files(r.nodes); assert.equal(all.length, BIG.project.files); assert.ok(all.includes(BIG.project.deep)); assert.equal(r.truncated, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
