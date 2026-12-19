'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 43, chat state: auto-compact must not lose the middle of a long kept message, a second compaction
// carries the first digest's lists forward, and a chat re-created after deletion survives another
// window's merge.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function loadAppHelpers() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h43s-'));
  const out = path.join(dir, 'appHelpers.cjs');
  esbuild.buildSync({ entryPoints: [path.join(ROOT, 'src', 'utils', 'appHelpers.jsx')], bundle: true, format: 'cjs', platform: 'node', outfile: out, logLevel: 'silent' });
  const mem = new Map();
  global.localStorage = global.localStorage || { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const mod = require(out);
  fs.rmSync(dir, { recursive: true, force: true });
  return mod;
}
function loadEsm(rel) {
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', packages: 'external', logLevel: 'silent',
  }).outputFiles[0].text;
  const m = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', out)(m, m.exports, require);
  return m.exports;
}
const A = loadAppHelpers();

test('bug 6: a shortened kept message is returned whole for the archive, and the marker does not claim it was archived', () => {
  const long = 'START ' + 'x'.repeat(30000) + ' MIDDLE-SECRET ' + 'y'.repeat(30000) + ' END';
  const msgs = [
    { id: '1', role: 'user', content: 'first ask' },
    { id: '2', role: 'assistant', content: 'first answer' },
    { id: '3', role: 'user', content: 'paste' },
    { id: '4', role: 'assistant', content: long },
  ];
  const dig = A.buildLocalCompactDigest(msgs, 2, 10000);
  const kept = dig.messages.find((m) => m.id === '4');
  assert.ok(kept.content.length < long.length, 'the kept copy is shortened');
  assert.ok(!kept.content.includes('MIDDLE-SECRET'));
  assert.ok(!/archived by auto-compact/.test(kept.content), 'no false "archived" claim');
  assert.match(kept.content, /…\[\d+ chars omitted from context\]…/);
  assert.ok(Array.isArray(dig.archiveExtra) && dig.archiveExtra.length === 1);
  assert.strictEqual(dig.archiveExtra[0].content, long, 'the original, whole');
  assert.deepStrictEqual(A.buildLocalCompactDigest(msgs.slice(0, 3), 2, 10000).archiveExtra, []);
});

test('bug 6: both callers archive the shortened originals (event stream and runCompactNowFlow)', async () => {
  const es = read('src', 'hooks', 'useAutobotEventStream.js');
  const blk = es.slice(es.indexOf('const dig = buildLocalCompactDigest(msgs, 2'), es.indexOf('compactedAt: acMeta.at,'));
  assert.match(blk, /dig\.archiveExtra/);
  assert.match(blk, /persistArchive\(c, toArchive, setConvs\)/);
  assert.match(blk, /archivedMessages: \[\.\.\.\(c\.archivedMessages \|\| \[\]\), \.\.\.toArchive\]/);
  const long = 'A'.repeat(40000) + 'MID' + 'B'.repeat(40000);
  const res = await A.runCompactNowFlow({
    conv: { id: 'c', messages: [{ id: 'a', role: 'user', content: 'q' }, { id: 'b', role: 'assistant', content: 'r' }, { id: 'c1', role: 'user', content: 'go' }, { id: 'd', role: 'assistant', content: long }] },
    provider: { model: 'some-model', contextWindow: 8000 }, keepTail: 2, trigger: 'manual',
  });
  assert.ok(res.archivedHead.some((m) => m.id === 'd' && m.content === long), 'App.jsx archives res.archivedHead: the whole copy is in it');
  assert.ok(res.archivedHead.some((m) => m.id === 'a'));
});

test('bug 7: a second compaction keeps the first digest\'s Requests, Files and Progress', () => {
  const first = A.buildLocalCompactDigest([
    { id: '1', role: 'user', content: 'Build the login page' },
    { id: '2', role: 'assistant', content: 'Login page done', tools: [{ args: { path: 'src/Login.jsx' } }] },
    { id: '3', role: 'user', content: 'Now add tests' },
    { id: '4', role: 'assistant', content: 'Tests added', tools: [{ args: { file_path: 'test/login.test.js' } }] },
    { id: '5', role: 'user', content: 'tail ask' },
    { id: '6', role: 'assistant', content: 'tail answer' },
  ], 2);
  assert.match(first.summaryText, /Auto-compacted 4 earlier messages/);
  const second = A.buildLocalCompactDigest([
    ...first.messages,
    { id: '7', role: 'user', content: 'Deploy it', tools: [] },
    { id: '8', role: 'assistant', content: 'Deployed', tools: [{ args: { path: 'deploy.sh' } }] },
    { id: '9', role: 'user', content: 'thanks' },
  ], 1);
  const s = second.summaryText;
  assert.match(s, /- Requests: .*"Build the login page".*"Now add tests".*"Deploy it"/);
  assert.match(s, /- Files touched: src\/Login\.jsx, test\/login\.test\.js, deploy\.sh/);
  assert.match(s, /- Progress: .*Login page done.*Tests added.*Deployed/);
  assert.ok(!/Progress: [^\n]*Auto-compacted/.test(s), 'the old digest is not quoted as progress');
  assert.match(s, /Auto-compacted 8 earlier messages/, '4 from the first digest + the 4 new ones before the tail');
  // the main process's digest format and a model-written summary are read too
  const fromMain = A.parseCompactDigest({ compactedDigest: true, role: 'assistant', content: '**Compacted conversation** — 3 earlier messages summarized.\n\nCompacted 3 earlier messages into working digest.\n- User requests: "a" · "b"\n- Files touched: x.js\n- Recent progress: done' });
  assert.deepStrictEqual([fromMain.asks, fromMain.files, fromMain.progress, fromMain.count], [['a', 'b'], ['x.js'], ['done'], 3]);
  const llm = A.parseCompactDigest({ compactedDigest: true, role: 'assistant', content: '**Compacted conversation** — 2 earlier messages summarized.\n\nThe user is migrating the DB to Postgres; schema written.' });
  assert.match(llm.summary, /migrating the DB to Postgres/);
  const third = A.buildLocalCompactDigest([{ id: 'd', role: 'assistant', compactedDigest: true, content: '**Compacted conversation** — 2 earlier messages summarized.\n\nThe user is migrating the DB to Postgres; schema written.' }, { id: 'x', role: 'user', content: 'go on' }], 1);
  assert.match(third.summaryText, /- Earlier summary: The user is migrating the DB to Postgres/);
  assert.strictEqual(A.parseCompactDigest({ role: 'assistant', content: '- Requests: "x"' }), null, 'only a digest message is parsed');
});

test('bug 8: a chat re-created after its tombstone is kept by the merge; a stale copy is still dropped', () => {
  const CW = loadEsm('src/hooks/useCrossWindowConvSync.js');
  const tomb = { c: 1000 };
  const stale = { id: 'c', messages: [], updatedAt: 900, ts: 500 };
  const recreated = { id: 'c', messages: [{ id: 'm', content: 'hi' }], updatedAt: 1500, ts: 1400 };
  const other = { id: 'o', messages: [] };
  assert.deepStrictEqual(CW.mergeConvLists([stale, other], [other], tomb, new Set()).map((c) => c.id), ['o']);
  const kept = CW.mergeConvLists([recreated, other], [other], tomb, new Set());
  assert.ok(kept === null || kept.some((c) => c.id === 'c'), 'the re-created chat stays');
  assert.strictEqual(kept, null, 'nothing changed');
  const revved = { id: 'c', messages: [], _rev: 2000 };
  assert.strictEqual(CW.mergeConvLists([revved], [], tomb, new Set()), null);
  // a newer copy that only the other window has is added; a stale one is not
  assert.deepStrictEqual(CW.mergeConvLists([other], [recreated, other], tomb, new Set()).map((c) => c.id), ['c', 'o']);
  assert.strictEqual(CW.mergeConvLists([other], [stale, other], tomb, new Set()), null);
});
