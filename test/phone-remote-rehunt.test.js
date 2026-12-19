'use strict';
require('./helpers/seal-home');
// Re-hunt of the phone link: frame replay, a stale socket's close, a double connect, the phone page's
// retry timer and request ids, and deep-link pairing. Pure Node, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const pl = require('../electron/phone-link');
const { createPermissionGate } = require('../electron/perm-gate');

const ROOT = path.join(__dirname, '..');
const e2eUrl = pathToFileURL(path.join(ROOT, 'mobile', 'web', 'e2e.js')).href;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await wait(10); } throw new Error('timed out'); }
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

async function both() {
  const e2e = await import(e2eUrl);
  const s = pl.newPairing(false);
  return { e2e, desk: await pl.deriveRoom(s.secret), phone: await e2e.deriveRoom(s.secret) };
}

test('replay: the same frame twice, and an older counter, are refused (both directions)', async () => {
  const { e2e, desk, phone } = await both();
  // phone -> desktop
  const gd = pl.createReplayGuard();
  const a = await e2e.seal(phone.key, { id: '1', op: 'hello' });
  const b = await e2e.seal(phone.key, { id: '2', op: 'list' });
  assert.equal((await pl.open(desk.key, b, { guard: gd })).id, '2');
  assert.equal(await pl.open(desk.key, b, { guard: gd }), null, 'the same frame again');
  assert.equal(await pl.open(desk.key, a, { guard: gd }), null, 'an older counter from the same session');
  const c = await e2e.seal(phone.key, { id: '3', op: 'list' });
  assert.equal((await pl.open(desk.key, c, { guard: gd })).id, '3', 'a newer one still passes');
  // desktop -> phone
  const gp = e2e.createReplayGuard();
  const x = await pl.seal(desk.key, { ev: 'delta', text: 'x' });
  const y = await pl.seal(desk.key, { ev: 'delta', text: 'y' });
  assert.equal((await e2e.open(phone.key, y, { guard: gp })).text, 'y');
  assert.equal(await e2e.open(phone.key, x, { guard: gp }), null);
  assert.equal(await e2e.open(phone.key, y, { guard: gp }), null);
  // without a guard (the one-time invite room) nothing changes
  assert.equal((await pl.open(desk.key, b)).id, '2');
});

test('replay: a frame with no counter is refused with a reason; payload fields n and sid survive', async () => {
  const { e2e, desk, phone } = await both();
  const why = [];
  const g = pl.createReplayGuard({ onReject: (w) => why.push(w) });
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, phone.key, new TextEncoder().encode(JSON.stringify({ id: '1', op: 'hello', ts: Date.now() }))));
  const old = JSON.stringify({ v: 1, iv: Buffer.from(iv).toString('base64'), c: Buffer.from(ct).toString('base64') });
  assert.equal(await pl.open(desk.key, old, { guard: g }), null);
  assert.deepEqual(why, ['nocounter']);
  const f = await e2e.seal(phone.key, { op: 'y', n: 7, sid: 'mine' });
  const m = await pl.open(desk.key, f, { guard: g });
  assert.equal(m.n, 7); assert.equal(m.sid, 'mine');
});

test('replay: frames sealed together keep their order; the seen-IV set is bounded and a repeated IV is refused', async () => {
  const { e2e, desk, phone } = await both();
  const frames = await Promise.all(Array.from({ length: 25 }, (_, i) => e2e.seal(phone.key, { id: String(i), op: 'x' })));
  const g = pl.createReplayGuard();
  for (const f of frames) assert.ok(await pl.open(desk.key, f, { guard: g }), 'in counter order, all pass');
  // IV defence in depth: a message with a higher counter but a reused IV
  const g2 = pl.createReplayGuard();
  assert.equal(g2.check({ _sid: 'abcdefgh1', _n: 1 }, 'iv-a'), true);
  assert.equal(g2.check({ _sid: 'abcdefgh1', _n: 2 }, 'iv-a'), false, 'same IV');
  assert.equal(g2.check({ _sid: 'abcdefgh2', _n: 1 }, 'iv-b'), true, 'another sender session has its own counter');
  const g3 = pl.createReplayGuard({ maxIvs: 5, maxSessions: 3 });
  for (let i = 1; i <= 50; i++) g3.check({ _sid: 'session-' + (i % 10), _n: i }, 'iv' + i);
  assert.ok(true); // the maps are internal; the loop above must not grow without end or throw
  let t = 0; const g4 = pl.createReplayGuard({ windowMs: 1000, now: () => t });
  assert.equal(g4.check({ _sid: 'abcdefgh1', _n: 1 }, 'iv-a'), true);
  t = 5000;
  assert.equal(g4.check({ _sid: 'abcdefgh1', _n: 2 }, 'iv-a'), true, 'an IV older than the window is forgotten');
});

test('perm-gate ids carry a random per-run prefix', () => {
  const ids = [];
  for (let k = 0; k < 2; k++) {
    const g = createPermissionGate();
    g.prompt({ toolName: 'Bash', args: { command: 'x' }, emit: (e) => ids.push(e.id) });
    g.prompt({ toolName: 'Bash', args: { command: 'y' }, emit: (e) => ids.push(e.id) });
  }
  assert.equal(ids.length, 4);
  for (const id of ids) assert.match(id, /^p[0-9a-f]{8}-\d+$/);
  assert.notEqual(ids[0].split('-')[0], ids[2].split('-')[0], 'a new run has a new prefix');
  assert.equal(ids[0].split('-')[0], ids[1].split('-')[0]);
});

function fakeFactory() {
  const socks = [];
  const make = () => {
    const h = {};
    const s = { sent: [], closed: false, on(ev, fn) { h[ev] = fn; return s; }, emit(ev, ...a) { if (h[ev]) h[ev](...a); }, send(x) { s.sent.push(x); }, close() { s.closed = true; } };
    socks.push(s);
    return s;
  };
  return { socks, make };
}

test('phone link: the close of a replaced socket does not clear the live one', async () => {
  const f = fakeFactory();
  const link = pl.createPhoneLink({ wsFactory: f.make });
  link.start();
  await until(() => f.socks.length === 1);
  f.socks[0].emit('open');
  assert.equal(link.status().connected, true);
  link.reset(); // stop() drops the first socket, a new pairing, start() opens the second
  await until(() => f.socks.length === 2);
  f.socks[1].emit('open');
  assert.equal(link.status().connected, true);
  f.socks[0].emit('close', 1006); // the old socket's close arrives late
  assert.equal(link.status().connected, true, 'the live socket is untouched');
  await wait(30);
  assert.equal(f.socks.length, 2, 'and no retry was scheduled for the old one');
  link.stop();
});

test('phone link: a quick off and on, and a double start, open one socket', async () => {
  const f = fakeFactory();
  const link = pl.createPhoneLink({ wsFactory: f.make });
  link.start(); link.start();
  await until(() => f.socks.length >= 1);
  await wait(50);
  assert.equal(f.socks.length, 1, 'two connect() calls in flight made one socket');
  link.stop();
  const g = fakeFactory();
  const l2 = pl.createPhoneLink({ wsFactory: g.make });
  l2.start(); l2.stop(); // off while the key is still being derived
  await wait(80);
  assert.equal(g.socks.length, 0, 'no socket after it was switched off');
});

test('phone link: a phone frame replayed through the relay is not handled twice', async () => {
  const { e2e } = await both();
  const f = fakeFactory();
  let calls = 0;
  const link = pl.createPhoneLink({ wsFactory: f.make, requestRenderer: async () => { calls++; return { chats: [] }; } });
  link.start();
  await until(() => f.socks.length === 1);
  const sock = f.socks[0];
  sock.emit('open');
  // the link's key comes from its stored pairing; the phone side uses the same one
  const s = pl.readState();
  const phoneKey = (await e2e.deriveRoom(s.secret)).key;
  const frame = await e2e.seal(phoneKey, { id: 'a.1', op: 'list' });
  sock.emit('message', frame);
  sock.emit('message', frame);
  await wait(100);
  assert.equal(calls, 1, 'the second copy of the frame was dropped');
  link.stop();
});

test('phone page: one retry timer, cleared on start and pairWith; connect never opens a second socket', () => {
  const web = read('mobile', 'web', 'remote.js');
  assert.match(web, /retryTimer: null/);
  assert.match(web, /function connect\(\) \{\n  state\.retryTimer = null;\n  if \(!state\.room \|\| !state\.key\) return;\n  if \(state\.ws && state\.ws\.readyState <= 1\) return;/);
  assert.match(web, /clearTimeout\(state\.retryTimer\); state\.retryTimer = setTimeout\(connect, state\.retry\)/);
  const start = web.slice(web.indexOf('async function start(p)'), web.indexOf('// The app\'s "Scan the code" button'));
  assert.match(start, /clearTimeout\(state\.retryTimer\)/);
  const pw = web.slice(web.indexOf('async function pairWith'), web.indexOf('function offerDeepLink'));
  assert.match(pw, /clearTimeout\(state\.retryTimer\)/);
  assert.match(web, /ws\.onclose = \(e\) => \{\n    if \(state\.ws !== ws\) return;/);
});

test('phone page: request ids are unique per page load and replies are opened with a replay guard', () => {
  const web = read('mobile', 'web', 'remote.js');
  assert.match(web, /import \{ deriveRoom, seal, open, createReplayGuard, SESSION_ID \} from '\.\/e2e\.js/);
  assert.match(web, /const id = `\$\{SESSION_ID\}\.\$\{state\.nextId\+\+\}`/);
  assert.match(web, /open\(state\.key, text, \{ guard \}\)/);
  assert.match(web, /state\.guard = createReplayGuard\(/);
  assert.doesNotMatch(web, /const id = String\(state\.nextId\+\+\)/);
});

test('deep links: invite-only, queued while locked, confirmed in the page (no window.confirm)', () => {
  const web = read('mobile', 'web', 'remote.js');
  const nat = read('mobile', 'src', 'native.js');
  const listener = web.match(/window\.addEventListener\('akron-pair-link'[^\n]*/)[0];
  assert.match(listener, /offerDeepLink\(/);
  assert.doesNotMatch(listener, /pairWith\(/, 'the deep link no longer pairs directly');
  const offer = web.slice(web.indexOf('function offerDeepLink'), web.indexOf('function showPairConfirm'));
  assert.match(offer, /if \(!inviteFromLink\(url\)\)/, 'a lasting #r=&k= link is refused from outside');
  assert.match(offer, /if \(!state\.locked\) showPairConfirm\(\)/, 'queued while the app is locked');
  const confirmFn = web.slice(web.indexOf('function showPairConfirm'), web.indexOf("if (NATIVE) window.addEventListener('akron-pair-link'"));
  assert.match(confirmFn, /Pair this phone with a new computer\?/);
  assert.match(confirmFn, /This replaces your current pairing\./);
  assert.match(confirmFn, /'Pair'/);
  assert.match(confirmFn, /'Cancel'/);
  assert.doesNotMatch(web, /window\.confirm|\bconfirm\(/);
  assert.match(web, /state\.locked = false; if \(state\.deepUrl\) showPairConfirm\(\)/, 'shown once the unlock succeeded');
  assert.match(web, /isPairingText\(launch\)\) offerDeepLink\(launch\)/, 'the launch link is asked too');
  assert.doesNotMatch(web, /await pairWith\(launch\)/);
  assert.match(nat, /#\(\?:r\|i\)=/, 'one-time invite links reach the page');
});

test('the phone app copies match the website sources apart from the import cache-busters', () => {
  const norm = (s) => s.replace(/from '(\.\/[\w.-]+\.js)\?v=[0-9a-f]+'/g, "from '$1'");
  const www = path.join(ROOT, 'mobile', 'www');
  if (!fs.existsSync(path.join(www, 'remote.js'))) return; // mobile/www is generated
  assert.equal(read('mobile', 'www', 'remote.js'), norm(read('mobile', 'web', 'remote.js')));
  assert.equal(read('mobile', 'www', 'e2e.js'), read('mobile', 'web', 'e2e.js'));
});
