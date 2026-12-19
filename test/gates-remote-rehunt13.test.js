'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 13 (gates / remote / patch): feature words, plan-exit mode refusals, unstage in an empty repo, phone replay
// store (coalesced writes, evicted sessions), apply-patch (hard link move, case rename, bigint inode, empty result,
// rollback), search cap after the allow filter, mode picker rollback.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ic = require('../electron/ipc-confirm');
const store = require('../electron/store');
const gate = require('../electron/run-mode-gate');
const pl = require('../electron/phone-link');
const { applyPatchToWorkspace, applyChunksToText } = require('../electron/apply-patch');
const search = require('../electron/ide/search');

const tmp = (n) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `akron-rh13-${n}-`)));
const asked = [];
let answer = false;
ic.setDialog((o) => { asked.push(o); return answer; });

// ---- 1. coerceFeatures ----
test('coerceFeatures: off/on words map to booleans, an unknown word leaves the saved value alone', () => {
  for (const w of ['off', 'No', ' n ', 'DISABLED', 'null', 'undefined', 'none', 'false', '0', '']) assert.equal(store.coerceFeatures({ autoReview: w }).autoReview, false, w);
  for (const w of ['on', 'YES', 'y', 'Enabled', 'true', '1']) assert.equal(store.coerceFeatures({ autoReview: w }).autoReview, true, w);
  assert.equal('autoReview' in store.coerceFeatures({ autoReview: 'maybe' }), false);
  // setFeatures keeps the saved value for an unknown word
  store.setFeatures({ autoReview: false });
  assert.equal(store.setFeatures({ autoReview: 'banana' }).autoReview, false);
  assert.equal(store.setFeatures({ autoReview: 'on' }).autoReview, true);
  store.setFeatures({ autoReview: true });
});

// ---- 2 + 3. run-mode gate ----
const ev = { sender: { id: 3 } };
const stAuto = { getSettings: () => ({ permissionMode: 'auto' }) };
const run = async (p) => { await gate.applyToRun(ev, p, { store: stAuto, winFor: () => null, runId: 'r' }); return p; };

test('an explicit yes for the turn clears an older planPrevMode refusal', async () => {
  gate.reset(); asked.length = 0; answer = false;
  let p = await run({ convId: 'c', cwd: '/p', permissions: 'ask', planPrevMode: 'bypass' });
  assert.equal(p.planPrevMode, 'auto');
  answer = true;
  p = await run({ convId: 'c', cwd: '/p', permissions: 'bypass', planPrevMode: 'bypass' }); // user allows bypass for the turn
  assert.equal(p.planPrevMode, 'bypass', 'plan exit is not clamped any more');
  p = await run({ convId: 'c', cwd: '/p', permissions: 'ask', planPrevMode: 'bypass' });
  assert.equal(p.planPrevMode, 'bypass');
  answer = false;
});

test('a refused planPrevMode only silences that mode or a looser one', async () => {
  gate.reset(); asked.length = 0; answer = false;
  const stAsk = { getSettings: () => ({ permissionMode: 'ask' }) };
  const go = async (prev) => { const q = { convId: 'e', cwd: '/p', permissions: 'ask', planPrevMode: prev }; await gate.applyToRun(ev, q, { store: stAsk, winFor: () => null, runId: 'r' }); return q; };
  let q = await go('bypass'); assert.equal(asked.length, 1); assert.equal(q.planPrevMode, 'ask');
  q = await go('bypass'); assert.equal(asked.length, 1, 'same mode: not asked again');
  q = await go('acceptEdits'); assert.equal(asked.length, 2, 'acceptEdits gets its own question'); assert.equal(q.planPrevMode, 'ask');
  q = await go('bypass'); assert.equal(asked.length, 2, 'bypass stays remembered as refused');
  q = await go('acceptEdits'); assert.equal(asked.length, 2);
  gate.reset();
});

// ---- 4. App.jsx ----
test('App.jsx: a declined mode change rolls the ref and the picker back', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.ok(!/savedModeRef\.current = permissions;/.test(src), 'the ref is never set before the save succeeds');
  assert.match(src, /r\.ok === false \|\| r\.declined/);
  assert.match(src, /if \(back\) setPermissions\(back\)/);
  assert.ok(src.split('\n').length <= 3491);
});

// ---- 5. unstage in a repo with no commits ----
test('unstageFiles works for "." and a directory in a repo with no commits', async () => {
  const dir = tmp('u');
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' }).toString();
  g('init', '-q');
  fs.mkdirSync(path.join(dir, 'sub')); fs.writeFileSync(path.join(dir, 'sub', 'a.txt'), '1'); fs.writeFileSync(path.join(dir, 'b.txt'), '1');
  g('add', '.');
  const git = require('../electron/git');
  let r = await git.unstageFiles(dir, ['sub']);
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(g('diff', '--cached', '--name-only').split('\n').filter(Boolean), ['b.txt']);
  r = await git.unstageFiles(dir, ['.']);
  assert.equal(r.ok, true, r.error);
  assert.equal(g('diff', '--cached', '--name-only').trim(), '');
});

// ---- 6. phone replay store ----
const dataDirFile = () => path.join(path.resolve(process.env.AUTOBOT_HOME), 'phone-link-replay.json');

test('replay store: saves are coalesced, flush writes now, a restart sees the counters, stale tmp files go', () => {
  const f = dataDirFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  try { fs.unlinkSync(f); } catch (_) {}
  const stale = f + '.99999.tmp'; fs.writeFileSync(stale, 'x'); const old = new Date(Date.now() - 3600 * 1000); fs.utimesSync(stale, old, old);
  const g = pl.createReplayGuard({ persist: pl.replayStore });
  const msg = (n) => ({ _sid: 'phone-session-xyz', _n: n, ts: Date.now() });
  for (let n = 1; n <= 20; n++) assert.equal(g.check(msg(n), 'iv' + n), true);
  assert.equal(fs.existsSync(f), false, 'nothing written per frame');
  const g2 = pl.createReplayGuard({ persist: pl.replayStore }); // sees the unsaved counters
  assert.equal(g2.check(msg(20), 'ivx'), false);
  g.flush();
  assert.equal(fs.existsSync(f), true);
  assert.equal(fs.existsSync(stale), false, 'stale tmp swept');
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')).sessions.map((e) => [e[0], e[1]]), [['phone-session-xyz', 20]]);
  assert.equal(fs.readdirSync(path.dirname(f)).filter((n) => /replay.*\.tmp$/.test(n)).length, 0);
});

test('replay guard: a frame from an evicted session older than the eviction is refused after a restart', () => {
  let saved = { entries: [], meta: {} };
  const persist = { load: () => saved.entries, loadMeta: () => saved.meta, save: (e, m) => { saved = { entries: e, meta: m }; } };
  const now = Date.now();
  const g = pl.createReplayGuard({ persist, maxSessions: 2 });
  const fr = (sid, n, ts) => ({ _sid: sid, _n: n, ts });
  assert.equal(g.check(fr('session-aaaa', 1, now - 5000), 'i1'), true);
  assert.equal(g.check(fr('session-bbbb', 1, now - 4000), 'i2'), true);
  assert.equal(g.check(fr('session-cccc', 1, now - 3000), 'i3'), true); // evicts session-aaaa
  assert.ok(saved.meta.evictedBefore >= now - 5000);
  const g2 = pl.createReplayGuard({ persist, maxSessions: 2 }); // restart
  assert.equal(g2.check(fr('session-aaaa', 1, now - 5000), 'i1'), false, 'old frame of the evicted session is a replay');
  assert.equal(g2.check(fr('session-aaaa', 2, Date.now()), 'i9'), true, 'a newer frame passes');
  const why = []; const g3 = pl.createReplayGuard({ persist: { load: () => [], loadMeta: () => ({ evictedBefore: now - 1000 }), save() {} }, onReject: (w) => why.push(w) });
  assert.equal(g3.check(fr('session-zzzz', 1, now - 2000), 'i5'), false); assert.deepEqual(why, ['evicted']);
});

// ---- 7. apply-patch ----
const upd = (from, to, oldL, newL) => `*** Begin Patch\n*** Update File: ${from}\n${to ? `*** Move to: ${to}\n` : ''}@@\n-${oldL}\n+${newL}\n*** End Patch`;

test('apply-patch: moving onto a hard link of the source leaves only the new name', () => {
  const d = tmp('h');
  fs.writeFileSync(path.join(d, 'a.txt'), 'one\n'); fs.linkSync(path.join(d, 'a.txt'), path.join(d, 'b.txt'));
  const r = applyPatchToWorkspace({ patch: upd('a.txt', 'b.txt', 'one', 'two'), cwd: d });
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.existsSync(path.join(d, 'a.txt')), false);
  assert.equal(fs.readFileSync(path.join(d, 'b.txt'), 'utf8'), 'two\n');
});

test('apply-patch: a case-only rename works when neither spelling matches the disk case', (t) => {
  const d = tmp('c');
  fs.writeFileSync(path.join(d, 'Readme.md'), 'x\n');
  if (!fs.existsSync(path.join(d, 'README.md'))) return t.skip('case-sensitive file system');
  const r = applyPatchToWorkspace({ patch: upd('readme.md', 'README.md', 'x', 'y'), cwd: d });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(fs.readdirSync(d), ['README.md']);
  assert.equal(fs.readFileSync(path.join(d, 'README.md'), 'utf8'), 'y\n');
});

test('apply-patch: inode comparison uses bigint stats', () => {
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'apply-patch.js'), 'utf8'), /statSync\(a, \{ bigint: true \}\)/);
});

test('apply-patch: removing every line leaves an empty file', () => {
  const r = applyChunksToText('only\n', [{ contextHint: '', lines: [{ op: '-', text: 'only' }] }], 'f');
  assert.equal(r.ok, true); assert.equal(r.content, '');
  const r2 = applyChunksToText('a\nb\n', [{ contextHint: '', lines: [{ op: '-', text: 'a' }, { op: '-', text: 'b' }] }], 'f');
  assert.equal(r2.content, '');
});

test('apply-patch: a failure while writing restores earlier files and removes created ones', () => {
  const d = tmp('r');
  fs.writeFileSync(path.join(d, 'a.txt'), 'one\n');
  fs.writeFileSync(path.join(d, 'b.txt'), 'bee\n');
  fs.writeFileSync(path.join(d, 'blocker'), 'file'); // a plain file where a folder is needed
  const patch = `*** Begin Patch\n*** Update File: a.txt\n@@\n-one\n+ONE\n*** Add File: new/n.txt\n+n\n*** Delete File: b.txt\n*** Add File: blocker/x.txt\n+x\n*** End Patch`;
  assert.throws(() => applyPatchToWorkspace({ patch, cwd: d }));
  assert.equal(fs.readFileSync(path.join(d, 'a.txt'), 'utf8'), 'one\n');
  assert.equal(fs.readFileSync(path.join(d, 'b.txt'), 'utf8'), 'bee\n');
  assert.equal(fs.existsSync(path.join(d, 'new')), false);
  assert.equal(fs.readFileSync(path.join(d, 'blocker'), 'utf8'), 'file');
});

// ---- 8. search cap after allowFile ----
test('search: blocked files do not fill maxResults (JS engine and ripgrep)', async () => {
  const d = tmp('s');
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(d, `a-secret-${i}.txt`), 'needle\n');
  fs.writeFileSync(path.join(d, 'z-ok.txt'), 'needle\n');
  for (const forceJs of [true, false]) {
    const r = await search.searchWorkspace({ cwd: d, query: 'needle', maxResults: 3, forceJs, allowFile: (f) => !/secret/.test(f) });
    assert.deepEqual(r.matches.map((m) => m.relPath), ['z-ok.txt'], forceJs ? 'js' : 'rg');
  }
});
