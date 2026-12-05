'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Gemini audit, claim 9: the code index stays in memory and is written only
// when its contents change; one index pass at a time per project.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const idx = require('../electron/ide/codebase-index');

function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-idx-')));
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src', 'cart.js'), 'function addToCart(item) { return [item]; }\nmodule.exports = { addToCart };\n');
  fs.writeFileSync(path.join(root, 'src', 'pay.js'), 'function chargeCard(amount) { return amount > 0; }\nmodule.exports = { chargeCard };\n');
  return { root, indexDir: path.join(root, '.idx') };
}

test('an unchanged project is not written again; a change is', async () => {
  const { root, indexDir } = project();
  try {
    const a = await idx.indexWorkspace(root, { indexDir });
    assert.equal(a.saved, true, 'first pass writes the new index');
    const m1 = fs.statSync(a.dbFile).mtimeMs;
    await new Promise((r) => setTimeout(r, 30));
    const b = await idx.indexWorkspace(root, { indexDir });
    assert.equal(b.saved, false, 'nothing changed: nothing written');
    assert.equal(b.skippedUnchanged, 2);
    assert.equal(fs.statSync(b.dbFile).mtimeMs, m1);
    fs.writeFileSync(path.join(root, 'src', 'pay.js'), 'function chargeCard(amount, currency) { return amount > 0 && !!currency; }\n');
    const c = await idx.indexWorkspace(root, { indexDir });
    assert.equal(c.saved, true);
    assert.equal(c.indexed, 1);
    fs.rmSync(path.join(root, 'src', 'cart.js'));
    const d = await idx.indexWorkspace(root, { indexDir });
    assert.equal(d.saved, true);
    assert.equal(d.removed, 1);
  } finally { idx.closeAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('searches use the open index and still find the code; parallel searches are safe', async () => {
  const { root, indexDir } = project();
  try {
    const [r1, r2, r3] = await Promise.all([
      idx.searchCodebase(root, 'charge card amount', { indexDir }),
      idx.searchCodebase(root, 'add item to cart', { indexDir }),
      idx.searchCodebase(root, 'charge card amount', { indexDir }),
    ]);
    for (const r of [r1, r2, r3]) assert.equal(r.ok, true);
    assert.match(r1.hits[0].file || r1.hits[0].file_path || r1.hits[0].path, /pay\.js/);
    assert.match(r2.hits[0].file || r2.hits[0].file_path || r2.hits[0].path, /cart\.js/);
    const db = path.join(indexDir, fs.readdirSync(indexDir).find((f) => f.endsWith('.sqlite') || f.endsWith('.db')) || '');
    const m = fs.statSync(db).mtimeMs;
    await idx.searchCodebase(root, 'charge', { indexDir });
    assert.equal(fs.statSync(db).mtimeMs, m, 'a search on an unchanged project writes nothing');
  } finally { idx.closeAll(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('another process rewriting the index file is noticed', async () => {
  const { root, indexDir } = project();
  try {
    const a = await idx.indexWorkspace(root, { indexDir });
    // Simulate the CLI rebuilding the same index: a newer file on disk.
    const later = Date.now() / 1000 + 5;
    fs.utimesSync(a.dbFile, later, later);
    const b = await idx.indexWorkspace(root, { indexDir });
    assert.equal(b.ok, true);
    assert.equal(b.skippedUnchanged, 2, 'reloaded from disk and still up to date');
  } finally { idx.closeAll(); fs.rmSync(root, { recursive: true, force: true }); }
});
