'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Roadmap Phase 4: the code index stays current from the workspace watcher (debounced, only the changed
// files), answers callers / callees / references / importers through CodebaseSearch, and a coding turn
// starts with a short <relevant_code> block.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ci = require('../electron/ide/codebase-index');
const rel = require('../electron/code-relations');
// The file must not exit while a native watcher (un)subscribe is still running (SIGTRAP under load, hunt 58).
test.after(() => require('../electron/ide/fs-watcher').settled());
const live = require('../electron/code-index-live');
const tr = require('../electron/turn-retrieval');

function project(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ci-')));
  for (const [p, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), body);
  }
  return dir;
}
const FILES = {
  'src/cart.js': "const { applyDiscount } = require('./pricing');\nfunction checkout(cart) {\n  const total = computeTotal(cart);\n  return applyDiscount(total, cart.code);\n}\nfunction computeTotal(cart) {\n  return cart.items.reduce((n, i) => n + i.price, 0);\n}\nmodule.exports = { checkout, computeTotal };\n",
  'src/pricing.js': "function applyDiscount(total, code) {\n  return code === 'TEN' ? total * 0.9 : total;\n}\nmodule.exports = { applyDiscount };\n",
  'src/report.js': "const { computeTotal } = require('./cart');\nfunction summary(cart) {\n  return 'Total: ' + computeTotal(cart);\n}\nmodule.exports = { summary };\n",
  'app/models/user.py': 'def load_user(uid):\n    return {"id": uid}\n',
  'app/views.py': 'from app.models.user import load_user\n\ndef show(uid):\n    return load_user(uid)\n',
};

test('relations: callers, callees, references and importers from the stored calls and imports', async () => {
  const dir = project(FILES);
  try {
    const index = await ci.readIndex(dir);
    assert.ok(index.files.length >= 5);
    const callers = rel.callers(index, 'computeTotal').map((c) => `${c.file}#${c.in}`).sort();
    assert.deepEqual(callers, ['src/cart.js#checkout', 'src/report.js#summary']);
    const callees = rel.callees(index, 'checkout');
    assert.ok(callees.found);
    const byName = Object.fromEntries(callees.calls.map((c) => [c.name, c.definedAt]));
    assert.deepEqual(byName.computeTotal, ['src/cart.js:6']);
    assert.deepEqual(byName.applyDiscount, ['src/pricing.js:1']);
    assert.deepEqual(rel.importers(index, 'src/pricing.js').map((x) => x.file), ['src/cart.js']);
    assert.deepEqual(rel.importers(index, 'src/cart.js').map((x) => x.file), ['src/report.js']);
    assert.deepEqual(rel.importers(index, 'app/models/user.py').map((x) => x.file), ['app/views.py']);
    const refs = rel.references(index, 'applyDiscount');
    assert.equal(refs.definitions[0].file, 'src/pricing.js');
    assert.ok(refs.callers.some((c) => c.file === 'src/cart.js'));
    assert.ok(refs.importers.some((i) => i.file === 'src/cart.js'));
    const text = rel.describe(index, 'callers', 'computeTotal');
    assert.match(text, /Defined at: src\/cart\.js:6/);
    assert.match(text, /CALLERS of computeTotal \(2\)/);
    assert.equal(rel.describe(index, 'callers', '').isError, true);
    assert.equal(rel.describe(index, 'nope', 'x').isError, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('CodebaseSearch exposes the relation modes', async () => {
  const dir = project(FILES);
  try {
    const { runTool, toolDefinitions } = require('../electron/tools');
    const def = toolDefinitions.find((d) => d.name === 'CodebaseSearch');
    assert.deepEqual(def.parameters.properties.mode.enum, ['search', 'callers', 'callees', 'references', 'importers']);
    const out = await runTool('CodebaseSearch', { mode: 'callers', symbol: 'computeTotal', cwd: dir }, { cwd: dir });
    const text = typeof out === 'string' ? out : out.content;
    assert.match(text, /src\/report\.js:\d+(-\d+)? in summary/);
    const imp = await runTool('CodebaseSearch', { mode: 'importers', file: 'src/pricing.js', cwd: dir }, { cwd: dir });
    assert.match(typeof imp === 'string' ? imp : imp.content, /src\/cart\.js/);
    live.stopLiveIndex(dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('indexFiles re-indexes only the given files, and drops removed ones', async () => {
  const dir = project(FILES);
  try {
    assert.equal((await ci.indexFiles(dir, ['src/cart.js'])).ok, false, 'no index yet: nothing is built');
    await ci.indexWorkspace(dir);
    fs.writeFileSync(path.join(dir, 'src/pricing.js'), "function applyCoupon(t) { return t - 1; }\nmodule.exports = { applyCoupon };\n");
    fs.writeFileSync(path.join(dir, 'src/new.js'), "function fresh() { return applyCoupon(3); }\n");
    fs.rmSync(path.join(dir, 'src/report.js'));
    const r = await ci.indexFiles(dir, ['src/pricing.js', path.join(dir, 'src/new.js'), 'src/report.js', 'src/cart.js', '../outside.js']);
    assert.equal(r.ok, true);
    assert.equal(r.indexed, 2, 'pricing + new (cart unchanged)');
    assert.equal(r.removed, 1);
    const index = await ci.readIndex(dir, { refresh: false });
    assert.ok(index.files.some((f) => f.path === 'src/new.js'));
    assert.ok(!index.files.some((f) => f.path === 'src/report.js'));
    assert.deepEqual(rel.callers(index, 'applyCoupon').map((c) => c.file), ['src/new.js']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the live index re-indexes changed files after a quiet moment, from watcher events', async () => {
  let listener = null;
  let unsubscribed = false;
  const batches = [];
  const deps = {
    index: { hasIndex: () => true, indexFiles: async (root, files) => { batches.push(files.slice().sort()); return { ok: true, indexed: files.length, removed: 0 }; } },
    watcher: { subscribeWorkspace: (root, fn) => { listener = fn; return () => { unsubscribed = true; }; } },
  };
  const root = path.join(os.tmpdir(), 'akron-live-fake');
  const r = live.startLiveIndex(root, { debounceMs: 40, deps });
  assert.deepEqual(r, { ok: true, started: true, root });
  assert.equal(live.startLiveIndex(root, { deps }).started, false, 'one watcher per project');
  listener([{ relPath: 'src/a.js' }, { relPath: 'README.md' }, { relPath: 'logo.png' }]);
  listener([{ relPath: 'src/a.js' }, { relPath: 'src/b.ts' }]);
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(batches.length, 0, 'debounced');
  await new Promise((res) => setTimeout(res, 80));
  await live.settle(root);
  assert.deepEqual(batches, [['README.md', 'src/a.js', 'src/b.ts']], 'one batch, images skipped');
  assert.equal(live.liveStatus(root).indexed, 3);
  assert.equal(live.stopLiveIndex(root), true);
  assert.equal(unsubscribed, true);
  assert.equal(live.startLiveIndex(root, { deps: { ...deps, index: { hasIndex: () => false } } }).ok, false, 'never builds an index on its own');
});

test('the real watcher feeds the live index end to end', async () => {
  const dir = project(FILES);
  try {
    await ci.indexWorkspace(dir);
    const r = live.startLiveIndex(dir, { debounceMs: 150 });
    assert.equal(r.ok, true);
    await new Promise((res) => setTimeout(res, 300)); // the watcher's bootstrap
    // Under a loaded full run the native subscription can come up after the first write, and that event is then never
    // reported (in the app the next search's full walk covers it). So the file keeps being edited, as a person would,
    // until the watcher reports it; still no search runs.
    const write = (n) => fs.writeFileSync(path.join(dir, 'src/added.js'), `function brandNewThing() { return computeTotal({ items: [] }); } // ${n}\n`);
    write(0);
    let found = false;
    for (let i = 0; i < 60 && !found; i++) {
      if (i && i % 8 === 0) write(i);
      await new Promise((res) => setTimeout(res, 150));
      await live.settle(dir);
      const index = await ci.readIndex(dir, { refresh: false });
      found = index.files.some((f) => f.path === 'src/added.js');
    }
    assert.ok(found, 'the new file reached the index without a search');
    assert.ok(live.liveStatus(dir).indexed >= 1);
  } finally { live.stopLiveIndex(dir); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('fs-watcher: a subscriber survives the IDE unwatching, and the last one closes it', () => {
  const w = require('../electron/ide/fs-watcher');
  const dir = project({ 'a.js': '' });
  try {
    const unsub = w.subscribeWorkspace(dir, () => {});
    assert.equal(w.watchWorkspace(dir, () => {}).alreadyWatching, true);
    w.unwatchWorkspace(dir);
    assert.equal(w.watchWorkspace(dir, () => {}).alreadyWatching, true, 'still watched for the subscriber');
    w.unwatchWorkspace(dir);
    unsub();
    const again = w.watchWorkspace(dir, () => {});
    assert.ok(!again.alreadyWatching, 'closed after the last listener');
    w.unwatchWorkspace(dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('relevant code: trivial turns are skipped; a coding turn gets a capped <relevant_code> block', async () => {
  assert.equal(tr.wantsCode('hi'), false);
  assert.equal(tr.wantsCode('thanks a lot!'), false);
  assert.equal(tr.wantsCode('fix the discount bug in checkout'), true);
  assert.equal(tr.wantsCode('why does computeTotal return NaN for empty carts'), true);
  const hits = [
    { file: 'src/cart.js', startLine: 2, endLine: 5, breadcrumb: 'checkout', symbols: [], snippet: 'function checkout(cart) {\n  const total = computeTotal(cart);\n  return x;\n  more' },
    { file: '.env', startLine: 1, endLine: 2, snippet: 'KEY=secret' },
    { file: 'src/pricing.js', startLine: 1, endLine: 3, symbols: [{ kind: 'function', name: 'applyDiscount' }], snippet: 'function applyDiscount() {}' },
  ];
  const block = tr.formatBlock(hits);
  assert.match(block, /^<relevant_code>/);
  assert.match(block, /- src\/cart\.js:2-5 checkout\n {4}function checkout\(cart\) \{/);
  assert.match(block, /src\/pricing\.js:1-3 \[function applyDiscount\]/);
  assert.ok(!block.includes('.env') && !block.includes('KEY=secret'), 'secret files never appear');
  assert.ok(!block.includes('  more'), 'three snippet lines at most');
  assert.ok(tr.formatBlock(hits, { maxChars: 260 }).length <= 260);
  assert.equal(tr.formatBlock([]), '');

  const dir = project(FILES);
  try {
    let searched = 0;
    const deps = { index: { hasIndex: () => true }, live: { startLiveIndex: () => ({}) }, search: async () => { searched += 1; return { ok: true, hits }; } };
    assert.equal(await tr.relevantCodeBlock(dir, 'hello there', { deps }), '');
    assert.equal(searched, 0);
    assert.match(await tr.relevantCodeBlock(dir, 'fix the discount bug in checkout', { deps }), /src\/cart\.js/);
    const slow = { ...deps, search: () => new Promise((res) => setTimeout(() => res({ ok: true, hits }), 500)) };
    assert.equal(await tr.relevantCodeBlock(dir, 'fix the discount bug in checkout', { deps: slow, timeBoxMs: 50 }), '', 'time-boxed');
    // A real index: the block names the cart code.
    await ci.indexWorkspace(dir);
    const real = await tr.relevantCodeBlock(dir, 'fix how checkout applies the discount code', { deps: { live: { startLiveIndex: () => ({}) } }, timeBoxMs: 10000 });
    assert.match(real, /src\/(cart|pricing)\.js/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /turn-retrieval'\)\.relevantCodeBlock\(currentCwd, lastUserFastText/);
  assert.match(src, /depth === 0 && !trivialTurn && !remoteEnv && opts\.turnStart/);
});
