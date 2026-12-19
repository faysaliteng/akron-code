'use strict';
require('./helpers/seal-home');
// Hunt 43 (Remote Control, phone page): cards and the running state go when the relay says the computer left; a card
// whose id the computer no longer knows goes; the replay guard remembers counters across page loads; the page sends
// the relay auth in the Sec-WebSocket-Protocol header. The page needs a browser, so its functions are run in a vm
// from the source. Nothing here touches the real ~/.autobot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'h43-page-'));
const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'mobile', 'web', 'remote.js'), 'utf8');
const e2eUrl = pathToFileURL(path.join(ROOT, 'mobile', 'web', 'e2e.js')).href;

/** The text of a top-level function (or `export function`) in remote.js, up to its closing brace at column 0. */
function fnSource(name) {
  const at = SRC.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm'));
  assert.ok(at >= 0, `${name} is in remote.js`);
  const end = SRC.indexOf('\n}\n', at);
  return SRC.slice(at, end + 2).replace(/^export /, '');
}

test('when the relay says the computer left, cards, the live bubble and "working" go, and the list is redrawn', () => {
  assert.match(SRC, /if \(state\.hostUp && !was\) onHostUp\(\); if \(!p\.host\) onHostGone\(\);/, 'the peer frame with host:false calls onHostGone');
  const dropped = []; let running = null; let drawn = 0;
  const ctx = {
    state: { perms: new Map([['p1', { convId: 'c1' }], ['p2', { convId: 'c2' }]]), asks: new Map([['q1', { convId: 'c1' }]]), live: { el: {}, text: 'half' }, view: 'chats', chats: [{ id: 'c1', running: true }, { id: 'c2', running: false }] },
    dropPerm: (id) => { dropped.push('perm:' + id); ctx.state.perms.delete(id); },
    dropAsk: (id) => { dropped.push('ask:' + id); ctx.state.asks.delete(id); },
    setRunning: (on) => { running = on; },
    drawChats: () => { drawn += 1; },
  };
  vm.runInNewContext(`${fnSource('onHostGone')}; onHostGone();`, ctx);
  assert.deepEqual(dropped.sort(), ['ask:q1', 'perm:p1', 'perm:p2']);
  assert.equal(ctx.state.perms.size + ctx.state.asks.size, 0);
  assert.equal(ctx.state.live, null);
  assert.equal(running, false);
  assert.equal(ctx.state.chats[0].running, false, 'no "working" badge for a computer that is gone');
  assert.equal(drawn, 1, 'the list is drawn again from what the page has (no request: the computer is gone)');
  // Nothing to change on a first connect with the computer offline: the empty list is not drawn as "No chats yet".
  ctx.state.chats = []; drawn = 0;
  vm.runInNewContext('onHostGone();', ctx);
  assert.equal(drawn, 0);
  assert.match(fnSource('drawChats'), /badge ask/, 'the list drawing is its own function');
  assert.match(fnSource('loadChats'), /state\.chats = await request\('list'\) \|\| \[\];\n    drawChats\(\);/);
});

test('a card the computer no longer knows is dropped; other failures keep it', () => {
  const GONE_RE = vm.runInNewContext(`${/export const GONE_RE = (\/.+\/i);/.exec(SRC)[1]}`);
  const permGate = fs.readFileSync(path.join(ROOT, 'electron', 'perm-gate.js'), 'utf8');
  const qGate = fs.readFileSync(path.join(ROOT, 'electron', 'question-gate.js'), 'utf8');
  const permMsg = /error: '(Permission request not found[^']*)'/.exec(permGate)[1];
  const qMsg = /error: '(question not found[^']*)'/.exec(qGate)[1];
  for (const m of [permMsg, qMsg, 'Unknown permission id', 'That question is no longer open', 'already answered', 'request expired']) assert.ok(GONE_RE.test(m), m);
  for (const m of ['not connected', 'Your computer did not answer', 'unknown request', 'Update Akron Code on your computer to do this from the phone.']) assert.ok(!GONE_RE.test(m), m);
  assert.match(SRC, /if \(GONE_RE\.test\(e\.message \|\| ''\)\) \{ dropPerm\(p\.permId\);/);
  assert.match(SRC, /if \(GONE_RE\.test\(e\.message \|\| ''\)\) \{ dropAsk\(a\.qId\);/);
});

test('the phone replay guard remembers counters across page loads (a recorded frame cannot be replayed after a reload)', async () => {
  const e2e = await import(e2eUrl);
  const pl = require('../electron/phone-link');
  const s = pl.newPairing(false);
  const desk = await pl.deriveRoom(s.secret);
  const phone = await e2e.deriveRoom(s.secret);
  // The page's own persist object, run with a fake localStorage.
  const store = new Map();
  const local = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  const mk = (loaded) => vm.runInNewContext(`const REPLAY_STORE = 'akron-remote-replay'; let replayFlush = () => {}; ${fnSource('replayPersist')}; replayPersist(roomId, loaded, { native: null, local })`, { roomId: s.roomId, loaded, local, JSON, Promise, setTimeout, clearTimeout });
  const frame = await pl.seal(desk.key, { re: 'x', ok: true, result: 'first' });
  const g1 = e2e.createReplayGuard({ persist: mk([]) });
  assert.equal((await e2e.open(phone.key, frame, { guard: g1 })).result, 'first');
  const saved = JSON.parse(store.get('akron-remote-replay'));
  assert.equal(saved.room, s.roomId, 'kept per pairing room');
  assert.equal(saved.sessions.length, 1);
  // "Reload": a fresh guard from storage. The same frame (within its 10 minutes) is refused.
  const loaded = saved.room === s.roomId ? saved.sessions : [];
  const g2 = e2e.createReplayGuard({ persist: mk(loaded) });
  assert.equal(await e2e.open(phone.key, frame, { guard: g2 }), null, 'replayed after a reload: refused');
  const next = await pl.seal(desk.key, { re: 'y', ok: true, result: 'second' });
  assert.equal((await e2e.open(phone.key, next, { guard: g2 })).result, 'second', 'new frames still pass');
  // Without persist (as before) the replay passed: this is what the fix closes.
  assert.ok(await e2e.open(phone.key, frame, { guard: e2e.createReplayGuard() }));
  // The page wires it: the guard is made from storage before connecting.
  assert.match(SRC, /const seen = await replayLoad\(p\.roomId\);/);
  assert.match(SRC, /createReplayGuard\(\{ persist: replayPersist\(p\.roomId, seen\),/);
});

test('the page sends the relay auth in the Sec-WebSocket-Protocol header, not the URL; only the app falls back after refusals', () => {
  const c = fnSource('connect');
  assert.match(c, /new WebSocket\(`\$\{base\}\/v1\/relay\?room=\$\{state\.room\.roomId\}&role=phone`, \[RELAY_PROTOCOL, `auth\.\$\{state\.auth\}`\]\)/);
  assert.match(SRC, /const RELAY_PROTOCOL = 'akron-relay\.v1';/);
  assert.match(c, /const ws = legacy\n/, 'the query form is only the fallback');
  // hunt 45: only the app falls back. A browser can't tell an old relay from a plain 404 (computer offline), so the
  // hunt 44 browser fallback put the secret into proxy logs; page and relay deploy together.
  assert.match(c, /!legacy && !opened && NATIVE && \+\+state\.headerFails >= 2/, 'the app falls back to ?auth= after two header refusals');
  assert.doesNotMatch(c, /!legacy && !opened && \+\+state\.headerFails/, 'the browser never falls back to ?auth=');
});
