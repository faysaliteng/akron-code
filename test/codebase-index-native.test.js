'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 13e (audit claim 9, second half): the code index on Node's built-in SQLite.
// The database stays in its file and a pass writes only what changed, in place;
// sql.js files open unchanged; a damaged file is moved aside, never trusted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const idx = require('../electron/ide/codebase-index');
const { nativeSqlite, openNative } = require('../electron/ide/native-sqlite');

function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-native-idx-')));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'cart.js'), 'function addToCart(item) { return [item]; }\nmodule.exports = { addToCart };\n');
  fs.writeFileSync(path.join(root, 'src', 'pay.js'), 'function chargeCard(amount) { return amount > 0; }\nmodule.exports = { chargeCard };\n');
  return { root, indexDir: path.join(root, '.idx') };
}

test('this runtime has node:sqlite and the index uses it', () => {
  assert.equal(typeof nativeSqlite(), 'function');
});

test('changes are written into the same file in place, never by rewriting the whole file', async () => {
  const { root, indexDir } = project();
  try {
    const a = await idx.indexWorkspace(root, { indexDir });
    assert.equal(a.saved, true);
    const ino = fs.statSync(a.dbFile).ino;
    fs.writeFileSync(path.join(root, 'src', 'pay.js'), 'function chargeCard(amount, currency) { return amount > 0 && !!currency; }\n');
    const b = await idx.indexWorkspace(root, { indexDir });
    assert.equal(b.indexed, 1);
    assert.equal(fs.statSync(b.dbFile).ino, ino, 'same file (sql.js replaced the whole file on every save)');
    const hits = await idx.searchCodebase(root, 'chargeCard currency', { indexDir });
    assert.ok(hits.hits.some((h) => /pay\.js$/.test(h.file || h.path || h.file_path || '')), JSON.stringify(hits.hits.slice(0, 2)));
    // Another reader sees the committed index straight from the file.
    const other = openNative(b.dbFile);
    assert.equal(other.prepare("SELECT count(*) AS n FROM files").step(), true);
    other.close();
  } finally { idx.closeAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('an index written by sql.js opens natively, and a damaged file is moved aside', async () => {
  const { root, indexDir } = project();
  try {
    const script = `const idx = require(${JSON.stringify(path.join(__dirname, '..', 'electron', 'ide', 'codebase-index.js'))}); idx.indexWorkspace(${JSON.stringify(root)}, { indexDir: ${JSON.stringify(indexDir)} }).then((r) => { console.log(JSON.stringify({ saved: r.saved, files: r.totalFiles })); idx.closeAll(); });`;
    const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, AKRON_INDEX_SQLJS: '1' } });
    assert.match(r.stdout, /"saved":true,"files":2/, r.stderr);
    const viaNative = await idx.indexWorkspace(root, { indexDir });
    assert.equal(viaNative.skippedUnchanged, 2, 'the sql.js index is read as it is, nothing re-indexed');
    assert.equal(viaNative.saved, false);
    idx.closeAll();
    fs.writeFileSync(viaNative.dbFile, 'this is not a database, it is a damaged file '.repeat(200));
    const fresh = await idx.indexWorkspace(root, { indexDir });
    assert.equal(fresh.indexed, 2, 'rebuilt from the project');
    assert.ok(fs.readdirSync(indexDir).some((f) => /\.corrupt-\d+$/.test(f)), 'the damaged file is kept aside, not deleted');
  } finally { idx.closeAll(); fs.rmSync(root, { recursive: true, force: true }); }
});
