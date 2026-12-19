'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mc = require('../electron/memory-curator');
const ci = require('../electron/claude-import');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const convOf = (text, id = 'c1') => [{ id, messages: [{ id: 'm1', role: 'user', content: text, ts: 1 }] }];
const corrupts = (dir) => fs.readdirSync(dir).filter((n) => n.includes('.corrupt-'));

test('corrupt store is copied aside before defaults are returned; a later save cannot lose it', () => {
  const dir = tmp('akron-mc24-');
  const sp = path.join(dir, 'curated.json');
  fs.writeFileSync(sp, '{"entries":[{"id":"a","content":"x"}], truncated');
  const st = mc.loadState(sp);
  assert.deepEqual(st.entries, []);
  const c = corrupts(dir);
  assert.equal(c.length, 1);
  assert.match(fs.readFileSync(path.join(dir, c[0]), 'utf8'), /truncated/);
  mc.setAutoCurate(true, sp);
  assert.equal(corrupts(dir).length, 1);
  assert.match(fs.readFileSync(path.join(dir, c[0]), 'utf8'), /truncated/);
});

test('non-object entries are dropped so null elements cannot throw', () => {
  const dir = tmp('akron-mc24-');
  const sp = path.join(dir, 'curated.json');
  fs.writeFileSync(sp, JSON.stringify({ entries: [null, 3, 'x', { id: 1, content: 'a' }, { id: 'ok', area: 'about', content: 'fine' }] }));
  assert.deepEqual(mc.loadState(sp).entries.map((e) => e.id), ['ok']);
  assert.match(mc.formatCuratedPromptBlock(sp), /fine/);
});

test('curate keeps deletes made during the model call and serializes overlapping runs', async () => {
  const dir = tmp('akron-mc24-');
  const sp = path.join(dir, 'curated.json');
  mc.saveState({ ...mc.loadState(sp), entries: [
    { id: 'keep', area: 'about', content: 'keep me', archived: false },
    { id: 'gone', area: 'about', content: 'delete me', archived: false },
  ] }, sp);
  let release; const gate = new Promise((r) => { release = r; });
  let active = 0, maxActive = 0;
  const chatFn = async () => {
    active++; maxActive = Math.max(maxActive, active);
    await gate;
    active--;
    return { content: JSON.stringify({ facts: [{ area: 'preferences', content: 'I prefer tabs over spaces', quote: 'I prefer tabs over spaces', convId: 'c1', sourceMsgId: 'm1', replaces: ['gone'] }] }) };
  };
  const p1 = mc.curateFromConversations({ convs: convOf('I prefer tabs over spaces'), storePath: sp, chatFn });
  const p2 = mc.curateFromConversations({ convs: convOf('I prefer tabs over spaces'), storePath: sp, chatFn });
  await new Promise((r) => setTimeout(r, 20));
  mc.deleteCuratedEntry('gone', sp); // user deletes while the model is thinking
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(maxActive, 1, 'runs are serialized');
  const ids = mc.loadState(sp).entries.map((e) => e.id);
  assert.ok(ids.includes('keep'));
  assert.ok(!ids.includes('gone'), 'deleted entry is not resurrected');
  assert.equal(r1.added, 1);
  assert.equal(r2.added, 0, 'second run sees the first one\'s entry');
  assert.equal(ids.length, 2);
});

function sessionFile(home, sid, text, inner = sid) {
  const proj = path.join(home, 'projects', '-Users-test-x');
  fs.mkdirSync(proj, { recursive: true });
  const f = path.join(proj, sid + '.jsonl');
  fs.writeFileSync(f, JSON.stringify({ type: 'user', uuid: 'u' + sid, sessionId: inner, cwd: '/x', timestamp: '2026-12-01T10:00:00Z', message: { role: 'user', content: text } }) + '\n');
  return f;
}

test('importSessions picks files by name/mtime and does not parse the rest', () => {
  const home = tmp('akron-ci24-');
  sessionFile(home, 'aaaa', 'first');
  sessionFile(home, 'bbbb', 'second');
  const real = ci.parseSession; // spy through fs reads instead (parseSession is internal)
  const origRead = fs.readFileSync; const reads = [];
  fs.readFileSync = function (p, ...a) { if (String(p).endsWith('.jsonl')) reads.push(path.basename(String(p))); return origRead.call(this, p, ...a); };
  try {
    const got = ci.importSessions({ home, ids: ['cc_aaaa'] });
    assert.deepEqual(got.map((c) => c.id), ['cc_aaaa']);
    assert.deepEqual(reads, ['aaaa.jsonl']);
    reads.length = 0;
    const known = { cc_aaaa: Date.now() + 100000, cc_bbbb: 0 };
    const got2 = ci.importSessions({ home, known });
    assert.deepEqual(got2.map((c) => c.id), ['cc_bbbb']);
    assert.deepEqual(reads, ['bbbb.jsonl'], 'unchanged file never parsed');
  } finally { fs.readFileSync = origRead; }
  assert.ok(real);
});

test('importSessions falls back to parsing when a wanted id differs from the file name', () => {
  const home = tmp('akron-ci24-');
  sessionFile(home, 'file1', 'hello', 'inner1');
  const got = ci.importSessions({ home, ids: ['cc_inner1'] });
  assert.deepEqual(got.map((c) => c.id), ['cc_inner1']);
});

test('scanAsync matches scan, yields to the event loop, and reuses cached parses', async () => {
  const home = tmp('akron-ci24-');
  for (let i = 0; i < 5; i++) sessionFile(home, 's' + i, 'msg ' + i);
  let ticks = 0; const iv = setInterval(() => { ticks++; }, 0);
  const a = await ci.scanAsync({ home });
  clearInterval(iv);
  assert.equal(a.length, 5);
  assert.deepEqual(a, ci.scan({ home }));
  const origRead = fs.readFileSync; let n = 0;
  fs.readFileSync = function (p, ...x) { if (String(p).endsWith('.jsonl')) n++; return origRead.call(this, p, ...x); };
  try { ci.scan({ home }); } finally { fs.readFileSync = origRead; }
  assert.equal(n, 0, 'cached');
  const b = await ci.importSessionsAsync({ home, ids: ['cc_s1'] });
  assert.equal(b.length, 1);
});
