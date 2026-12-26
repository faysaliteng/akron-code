'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 57g: full-text search of old sessions (one row per session) and "Resume in a new chat".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sessionDb = require('../electron/session-db');
const search = require('../electron/session-search');

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 5, 9, 0, 0);

test('hits are grouped per session: best snippet, match count, folder and time from the session list', () => {
  const meta = new Map([['a', { title: 'Auth work', cwd: '/w/shop', updatedAt: 5 }], ['b', { title: 'Docs', cwd: '/w/docs', updatedAt: 9 }]]);
  const rows = search.groupHits([
    { convId: 'a', msgId: 'm1', score: 2, snippet: 'weak' },
    { convId: 'a', msgId: 'm2', score: 6, snippet: 'the oauth callback fix' },
    { convId: 'b', msgId: 'm9', score: 6.2, snippet: 'oauth in docs' },
    { convId: '', score: 99 },
  ], meta);
  assert.deepEqual(rows.map((r) => [r.convId, r.hits]), [['a', 2], ['b', 1]], 'two matching messages rank above one slightly better line');
  assert.equal(rows[0].snippet, 'the oauth callback fix');
  assert.equal(rows[0].msgId, 'm2');
  assert.equal(rows[0].cwd, '/w/shop');
  assert.equal(rows[0].title, 'Auth work');
});

test('the resume seed carries the task, the last answer and the recent messages, clipped', () => {
  const conv = {
    id: 'x', title: 'OAuth callback', cwd: '/w/shop', updatedAt: NOW - 3 * DAY,
    messages: [
      { role: 'user', content: 'Fix the OAuth callback that loops' },
      { role: 'assistant', content: 'Looking at the redirect handler.' },
      { role: 'user', content: 'Also keep the state param' },
      { role: 'tool', content: 'ignored' },
      { role: 'assistant', content: [{ type: 'text', text: 'Fixed: the handler now checks state. ' + 'x'.repeat(4000) }] },
    ],
  };
  const seed = search.resumeSeed(conv, { now: NOW });
  assert.match(seed, /^Resuming an earlier session: "OAuth callback" \(3 days ago\) in \/w\/shop\./);
  assert.match(seed, /The task: Fix the OAuth callback that loops/);
  assert.match(seed, /- User: Also keep the state param/);
  assert.match(seed, /- Assistant: Looking at the redirect handler\./);
  assert.match(seed, /Where it stood \(the last answer\): Fixed: the handler now checks state\./);
  assert.doesNotMatch(seed, /ignored/, 'tool output is left out');
  assert.ok(seed.length < 5000, `seed stays short (${seed.length})`);
  assert.match(seed, /Continue from here: $/);
  assert.match(search.resumeSeed({ title: 'Empty', messages: [] }), /The task: \(not recorded\)[\s\S]*\(no answer yet\)/);
});

test('real database: sessions are found by their words, also old ones, and resume builds the seed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-57g-'));
  const dbPath = path.join(dir, 'akron.db');
  try {
    await sessionDb.initSessionDb({ dbPath });
    const put = (id, title, texts, updatedAt) => sessionDb.upsertConversation({
      id, title, cwd: '/w/' + id, createdAt: updatedAt, updatedAt,
      messages: texts.map((t, i) => ({ id: `${id}_m${i}`, role: i % 2 ? 'assistant' : 'user', content: t, createdAt: updatedAt + i })),
    }, { dbPath });
    await put('old', 'Payment webhook', ['Why does the stripe webhook signature fail?', 'The webhook secret was rotated; signature check now uses the new secret.', 'Add a test for the webhook'], NOW - 90 * DAY);
    await put('new', 'Landing page', ['Make the hero bigger', 'Done, hero is 20% larger.'], NOW - DAY);
    await put('mid', 'Webhook retries', ['Retry the webhook on 500'], NOW - 10 * DAY);

    const r = await search.searchSessions('webhook signature', { dbPath });
    assert.equal(r.ok, true);
    assert.equal(r.results[0].convId, 'old', 'a 90-day-old session is found by its words');
    assert.ok(r.results[0].hits >= 1);
    assert.equal(r.results[0].cwd, '/w/old');
    assert.match(r.results[0].snippet.toLowerCase(), /webhook/);
    assert.ok(!r.results.some((x) => x.convId === 'new'));
    const one = await search.searchSessions('webhook', { dbPath });
    assert.deepEqual([...new Set(one.results.map((x) => x.convId))].sort(), ['mid', 'old'], 'one row per session');
    assert.deepEqual((await search.searchSessions('x', { dbPath })).results, [], 'one letter is not searched');

    const res = await search.resumeSession('old', { dbPath, now: NOW });
    assert.equal(res.ok, true);
    assert.equal(res.cwd, '/w/old');
    assert.match(res.seed, /The task: Why does the stripe webhook signature fail\?/);
    assert.match(res.seed, /Where it stood \(the last answer\): The webhook secret was rotated/);
    assert.equal((await search.resumeSession('missing', { dbPath })).ok, false);
    assert.equal((await search.resumeSession('', { dbPath })).ok, false);
  } finally {
    sessionDb.closeSessionDb(dbPath);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('wired: IPC handlers exist and the Search panel offers Resume in new chat', () => {
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-agent-hub.js'), 'utf8');
  assert.match(ipc, /'autobot:sessionSearch'/);
  assert.match(ipc, /'autobot:sessionResume'/);
  const sv = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  const search = sv.slice(sv.indexOf('export function SearchView('), sv.indexOf('const runAskHistory'));
  assert.match(search, /const word = q\.trim\(\);/);
  assert.match(search, /await window\.autobot\.sessionSearch\(word,/);
  assert.ok(search.indexOf('setPastHits((r') < search.indexOf('searchAll('), 'the saved chats show without waiting for the search in the files');
  assert.match(sv, /akron:resume-session/);
  const hub = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'inbox', 'AgentHub.jsx'), 'utf8');
  assert.match(hub, /addEventListener\('akron:resume-session'/);
  assert.match(hub, /sessionResume\(convId\)/);
});
