'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Re-hunt 41, code index off the main thread: indexing and search run in a worker thread, the
// parsed vectors and tokens stay in memory between searches, and a search skips the full walk
// while the live watcher reports nothing changed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const idx = require('../electron/ide/codebase-index');
const live = require('../electron/code-index-live');

function project(n) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h41w-')));
  for (let i = 0; i < n; i++) {
    const d = path.join(root, 'src', `m${i % 40}`);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, `file${i}.js`), `// module ${i}\nfunction handler${i}(req, res) {\n  const total${i} = req.items.reduce((n, x) => n + x.price * ${i}, 0);\n  return res.send({ total: total${i}, id: 'order-${i}' });\n}\nmodule.exports = { handler${i} };\n`);
  }
  return { root, indexDir: fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h41w-idx-'))) };
}
const cleanup = (...dirs) => { for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {} } };

test('indexing and search run in a worker thread and do not stall the main thread', async () => {
  const { root, indexDir } = project(3000);
  let maxGap = 0;
  let last = Date.now();
  const tick = setInterval(() => { const now = Date.now(); maxGap = Math.max(maxGap, now - last); last = now; }, 5);
  try {
    const t0 = Date.now();
    const r = await idx.searchCodebase(root, 'handler2999 total price', { indexDir });
    const took = Date.now() - t0;
    await new Promise((res) => setTimeout(res, 30)); // let the interval report a stall that just ended
    assert.equal(r.ok, true);
    assert.equal(r.hits[0].file, 'src/m39/file2999.js');
    const info = await idx._engineInfo();
    assert.equal(info.isMainThread, false, 'the engine runs in a worker thread');
    assert.ok(maxGap < 250, `main thread stalled ${maxGap} ms during a ${took} ms index + search`);
  } finally { clearInterval(tick); await idx.closeAll(); cleanup(root, indexDir); }
});

test('parsed vectors and tokens are cached per index until it changes', async () => {
  const { root, indexDir } = project(30);
  try {
    await idx.searchCodebase(root, 'handler3 total', { indexDir });
    const a = (await idx._engineInfo()).memBuilds;
    await idx.searchCodebase(root, 'handler7 price', { indexDir });
    await idx.searchCodebase(root, 'order id', { indexDir });
    assert.equal((await idx._engineInfo()).memBuilds, a, 'unchanged index: no re-parse');
    fs.writeFileSync(path.join(root, 'src', 'm0', 'file0.js'), 'function brandNewCheckoutFlow() { return 42; }\n');
    const r = await idx.searchCodebase(root, 'brandNewCheckoutFlow', { indexDir });
    assert.equal(r.hits[0].file, 'src/m0/file0.js');
    assert.equal((await idx._engineInfo()).memBuilds, a + 1, 'a changed index is parsed again');
  } finally { await idx.closeAll(); cleanup(root, indexDir); }
});

test('a search skips the full walk while the live watcher reports nothing changed', async () => {
  const { root, indexDir } = project(20);
  let listener = null;
  const deps = {
    index: idx,
    watcher: { subscribeWorkspace: (r, fn) => { listener = fn; return () => {}; }, watcherBackend: () => 'parcel' },
  };
  try {
    const first = await idx.indexWorkspace(root, { indexDir });
    assert.equal(first.walked, true);
    // The live index for this test's index folder: route indexFiles to it.
    deps.index = { hasIndex: () => true, indexFiles: (r, files) => idx.indexFiles(r, files, { indexDir }) };
    assert.equal(live.startLiveIndex(root, { debounceMs: 5000, deps }).ok, true);
    const a = await idx.searchCodebase(root, 'handler3 total', { indexDir });
    assert.equal(a.walked, true, 'first search after the watcher started walks once');
    const b = await idx.searchCodebase(root, 'handler4 total', { indexDir });
    assert.equal(b.walked, false, 'nothing changed: no walk');
    // A change the watcher reported but has not flushed yet is applied before the search.
    fs.writeFileSync(path.join(root, 'src', 'm1', 'file1.js'), 'function freshlyEditedThing() { return 1; }\n');
    listener([{ relPath: 'src/m1/file1.js' }]);
    const c = await idx.searchCodebase(root, 'freshlyEditedThing', { indexDir });
    assert.equal(c.walked, false);
    assert.equal(c.hits[0].file, 'src/m1/file1.js');
    // An event the live index cannot apply alone (a folder, .gitignore) brings the walk back.
    listener([{ relPath: 'src/m2' }]);
    const d = await idx.searchCodebase(root, 'handler2 total', { indexDir });
    assert.equal(d.walked, true);
  } finally { live.stopLiveIndex(root); await idx.closeAll(); cleanup(root, indexDir); }
});
