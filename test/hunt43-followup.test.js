'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 43 follow-ups: partial-rewind warnings, restore of a shortened message, renderer digest parsing,
// relay auth in the Sec-WebSocket-Protocol header (phone-invite, bugbot-relay) and 4000 / 4002 handling.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const esm = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);

// ---- 1. rewind result ----
test('rewind: a partial result lists each skipped file with a plain reason; a clean one stays quiet', async () => {
  const rr = await esm('src', 'utils', 'rewindResult.js');
  assert.equal(rr.rewindWarning({ ok: true, partial: false, restored: 2, removed: 0, skipped: 0, skippedFiles: [] }), '');
  const r = { ok: true, partial: true, skipped: 4, skippedFiles: ['/p/a.js', '/p/b.bin', '/p/c.txt', '/p/d.txt'], skippedReasons: { '/p/a.js': 'changed since', '/p/b.bin': 'too-large', '/p/d.txt': 'outside the project' } };
  const w = rr.rewindWarning(r);
  assert.match(w, /Partly rewound: 4 files were left as they are/);
  assert.match(w, /\/p\/a\.js: changed since the agent wrote it/);
  assert.match(w, /\/p\/b\.bin: too large to back up/);
  assert.match(w, /\/p\/c\.txt: not backed up \(changed by a shell command\)/);
  assert.match(w, /\/p\/d\.txt: outside the project/);
  assert.match(rr.rewindWarning({ partial: true, skippedFiles: ['/x'] }), /1 file was left/);
});

test('rewind: every screen that shows a rewind result uses the warning', () => {
  assert.match(read('src', 'components', 'LiveProgress.jsx'), /rewindWarning\(r\)[\s\S]{0,300}onRewindDone && !warn/);
  assert.match(read('src', 'components', 'chat', 'WorkspaceViews.jsx'), /const warn = rewindWarning\(r\);[\s\S]{0,200}Rewound with warnings/);
  const sc = read('src', 'hooks', 'slashCommands.jsx');
  assert.match(sc, /rewindSkippedLines\(res\)/);
  assert.match(sc, /Partly rewound to checkpoint/);
  assert.match(read('src', 'components', 'CodeReviewPane.jsx'), /setRewindWarn\(warn\);[\s\S]{0,200}onRewindDone && !warn/);
});

// ---- 2. restoreArchived ----
test('restoreArchived: a message shortened by auto-compact comes back in full from the archive', async () => {
  const { restoreArchived } = await esm('src', 'utils', 'chatArchive.js');
  const full = 'x'.repeat(6000);
  const short = 'xxxx\n\n…[5000 chars omitted from context]…\n\nxxxx';
  const conv = { messages: [{ id: 'd', compactedDigest: true, content: '**Auto-compacted 3 earlier messages**' }, { id: 'm9', role: 'user', content: short }, { id: 'm10', role: 'assistant', content: 'kept' }] };
  const out = restoreArchived(conv, [{ id: 'm1', role: 'user', content: 'old' }, { id: 'm9', role: 'user', content: full }]);
  assert.deepEqual(out.messages.map((m) => m.id), ['m1', 'm9', 'm10']);
  assert.equal(out.messages[1].content, full);
  // a live copy without the marker still wins; a longer-looking archived copy must not replace it
  const same = restoreArchived({ messages: [{ id: 'm9', content: 'edited' }] }, [{ id: 'm9', content: 'edited a lot longer' }]);
  assert.equal(same.messages[0].content, 'edited');
  // marker present but the archived copy is not longer: keep live
  const nl = restoreArchived({ messages: [{ id: 'm9', content: short }] }, [{ id: 'm9', content: 'tiny' }]);
  assert.equal(nl.messages[0].content, short);
});

// ---- 3. parseDigest ----
test('parseDigest reads the renderer digest and still reads the main-process one', () => {
  const { parseDigest, buildLocalDigest } = require('../electron/compact-digest');
  const renderer = ['**Auto-compacted 5 earlier messages** (full history archived).', '- Requests: "fix the login" · "add tests"', '- Files touched: src/a.js, src/b.js', '- Progress: did one · did two', '- Earlier summary: before that we set up'].join('\n');
  const p = parseDigest(renderer);
  assert.deepEqual(p.asks, ['fix the login', 'add tests']);
  assert.deepEqual(p.files, ['src/a.js', 'src/b.js']);
  assert.deepEqual(p.outcomes.slice(0, 2), ['did one', 'did two']);
  assert.ok(p.outcomes.some((o) => /set up/.test(o)));
  assert.equal(parseDigest('just a message'), null);
  const next = buildLocalDigest([{ role: 'assistant', content: renderer }, { role: 'user', content: 'now deploy' }]);
  assert.match(next, /"fix the login"/);
  assert.match(next, /src\/b\.js/);
  assert.match(next, /"now deploy"/);
  const own = parseDigest(buildLocalDigest([{ role: 'user', content: 'hello there' }]));
  assert.deepEqual(own.asks, ['hello there']);
});

// ---- 4a. phone-invite ----
const pl = require('../electron/phone-link');
const pi = require('../electron/phone-invite');
const PAIRING = { roomId: 'ab'.repeat(16), secret: 'S'.repeat(43), enabled: true };
function inviteWorld() {
  const sockets = [];
  const wsFactory = (url, protocols) => {
    const h = {};
    const sock = { url, protocols, sent: [], on: (ev, fn) => { h[ev] = fn; }, send() {}, close() {}, emit: (ev, ...a) => h[ev] && h[ev](...a) };
    sockets.push(sock);
    return sock;
  };
  const timers = { setTimeout: (fn, ms) => ({ fn, ms }), clearTimeout() {} };
  return { sockets, wsFactory, timers };
}
test('phone-invite: auth in the Sec-WebSocket-Protocol header, ?auth= only after a 400', async () => {
  const w = inviteWorld();
  const inv = pi.createInvites({ siteUrl: 'https://akroncode.dev', readPairing: () => PAIRING, wsFactory: w.wsFactory, timers: w.timers });
  const a = inv.qr();
  await Promise.all([...inv._all].map((i) => i.ready));
  const s = w.sockets[0];
  assert.ok(!/auth=/.test(s.url), 'no auth in the URL');
  assert.equal(s.protocols[0], 'akron-relay.v1');
  assert.match(s.protocols[1], /^auth\.[0-9a-f]{64}$/);
  s.emit('error', new Error('Unexpected server response: 400'));
  await Promise.all([...inv._all].map((i) => i.ready));
  const s2 = w.sockets[1];
  assert.ok(s2, 'tried once more');
  assert.match(s2.url, /&auth=[0-9a-f]{64}$/);
  assert.ok(!s2.protocols);
  s2.emit('error', new Error('Unexpected server response: 400'));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(w.sockets.length, 2, 'no endless retry');
  inv.closeAll();
  assert.ok(a.url);
});

// ---- 4b. bugbot-relay ----
const bb = require('../electron/bugbot-relay');
function botWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt43fu-'));
  const sockets = [];
  const wsFactory = (url, protocols) => {
    const h = {};
    const sock = { url, protocols, on: (ev, fn) => { h[ev] = fn; }, send() {}, close() {}, emit: (ev, ...a) => h[ev] && h[ev](...a) };
    sockets.push(sock);
    return sock;
  };
  const pending = [];
  const timers = { setTimeout: (fn, ms) => { const t = { fn, ms }; pending.push(t); return t; }, clearTimeout: (t) => { const i = pending.indexOf(t); if (i >= 0) pending.splice(i, 1); } };
  const api = async (method, p, body) => (method === 'POST' ? { id: 'h1', url: 'https://akroncode.dev/api/hooks/github/h1', secret: 'sec-' + 'z'.repeat(30) } : { ok: true });
  const link = bb.createBugbotRelay({ dir, api, wsFactory, timers, netAllowed: () => true });
  return { link, sockets, pending };
}
test('bugbot-relay: header auth, 400 fallback to ?auth=, 4000 retries in ~5 min, 4002 reconnects quietly', async () => {
  const w = botWorld();
  await w.link.setup();
  const s = w.sockets[0];
  assert.ok(!/auth=/.test(s.url));
  assert.equal(s.protocols[0], 'akron-relay.v1');
  assert.match(s.protocols[1], /^auth\.[0-9a-f]{64}$/);
  // an older relay: 400 before open, then close -> next socket uses the query form
  s.emit('error', new Error('Unexpected server response: 400'));
  s.emit('close', 1006);
  assert.equal(w.pending.length, 1);
  w.pending.shift().fn();
  const s2 = w.sockets[1];
  assert.match(s2.url, /&auth=[0-9a-f]{64}$/);
  assert.ok(!s2.protocols);
  s2.emit('open');
  // 4000: no longer final, retried about five minutes later (+-20%)
  s2.emit('close', 4000);
  assert.equal(w.pending.length, 1);
  const d = w.pending[0].ms;
  assert.ok(d >= 240000 && d <= 360000, `delay ${d}`);
  assert.match(w.link.status().lastError, /Another Akron/);
  w.pending.shift().fn();
  const s3 = w.sockets[2];
  assert.ok(s3, 'reconnected after 4000');
  s3.emit('open');
  assert.equal(w.link.status().lastError, '');
  // 4002: idle room closed by the relay: reconnect at the normal short delay, no error text
  s3.emit('close', 4002);
  assert.equal(w.link.status().lastError, '');
  assert.equal(w.pending.length, 1);
  assert.ok(w.pending[0].ms <= 2000, `delay ${w.pending[0].ms}`);
  w.pending.shift().fn();
  assert.equal(w.sockets.length, 4);
  w.link.stop();
});
