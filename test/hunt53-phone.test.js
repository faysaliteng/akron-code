'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 53: Akron Remote (phone page, app and the desktop's phone link).
//   1. a socket the relay closed right after it opened (1009, 4008) reconnected every second for ever
//   2. no message limit on the phone: a 300k paste closed the socket, a 25k one was cut silently to 20000 by the computer
//   3. two failed opens (the computer merely offline) put the relay auth into the URL
//   4. the owner's dialog showed 200/80 characters of a folder or setting value, the window applied 400
//   5. "Forget this computer" left the synced chats' key and cache and the replay memory behind
//   6. a notification tapped on a cold start opened the chat list (the event came before the page had the key)
//   7. request() sent on a socket that closed while sealing (TypeError toast); waiting requests died only after 20 s
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const REMOTE = read('mobile', 'web', 'remote.js');
const INDEX = read('mobile', 'web', 'index.html');
const NATIVE_SRC = read('mobile', 'src', 'native.js');
/** A top-level function of remote.js, up to its closing brace at column 0. */
function fnSource(name) {
  const at = REMOTE.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm'));
  assert.ok(at >= 0, `${name} is in remote.js`);
  return REMOTE.slice(at, REMOTE.indexOf('\n}\n', at) + 2).replace(/^export /, '');
}
/** `export const NAME = ...;` lines of remote.js as plain consts. */
const constLine = (name) => { const m = REMOTE.match(new RegExp(`^export const ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} = .*;$`, 'm')); assert.ok(m, `${name} is exported`); return m[0].replace(/^export /, ''); };
const LIMITS = `${constLine('MESSAGE_MAX')} ${constLine('FRAME_MAX')} ${constLine('TOO_LONG')} ${constLine('RETRY_MIN')}`;

/** A value from a vm context as a plain object of this realm (deepEqual compares prototypes). */
const plain = (v) => JSON.parse(JSON.stringify(v));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(10); } throw new Error('timed out'); }
async function phoneRig(opts = {}) {
  const pl = require('../electron/phone-link');
  const s = pl.newPairing(false);
  const room = await pl.deriveRoom(s.secret);
  const sockets = []; const out = []; const renderer = []; const asked = [];
  const link = pl.createPhoneLink({
    wsFactory: () => { const h = {}; const ws = { readyState: 1, on: (e, fn) => { h[e] = fn; }, send: (m) => { if (!String(m).startsWith('{"t"')) out.push(m); }, close() {}, h }; sockets.push(ws); return ws; },
    requestRenderer: async (req) => { renderer.push(req); return { ok: true }; },
    confirmLoosen: async (lines) => { asked.push(lines); return true; },
    ...opts,
  });
  link.start();
  await until(() => sockets.length);
  sockets[0].h.open();
  sockets[0].h.message('{"t":"peer","phones":1}');
  let n = 100;
  const phone = async (msg) => { sockets[0].h.message(await pl.seal(room.key, { id: ++n, ...msg })); return n; };
  const reply = async (id) => until(async () => (await Promise.all(out.map((f) => pl.open(room.key, f)))).find((m) => m && m.re === id));
  return { link, renderer, asked, call: async (msg) => reply(await phone(msg)) };
}

// ---------- 1: the back-off ----------
test('1: the retry delay keeps doubling to 30 s and the rate limit waits at least 5 s', () => {
  const ctx = vm.createContext({ Number, Math });
  vm.runInContext(`${LIMITS} ${fnSource('retryAfterClose')}`, ctx);
  const f = (...a) => plain(ctx.retryAfterClose(...a));
  assert.deepEqual(f(1000, 1006), { delay: 1000, retry: 2000 });
  assert.deepEqual(f(2000, 1006), { delay: 2000, retry: 4000 });
  assert.deepEqual(f(16000, 1006), { delay: 16000, retry: 30000 });
  assert.deepEqual(f(30000, 1006), { delay: 30000, retry: 30000 }, 'capped');
  assert.deepEqual(f(1000, 4008), { delay: 5000, retry: 10000 }, 'the relay rate limit: never once a second');
  assert.deepEqual(f(undefined, 1009), { delay: 1000, retry: 2000 }, 'a missing delay starts at 1 s');
});

test('1: the delay goes back to 1 s only after a socket stayed open 30 s (the desktop STABLE_MS rule)', () => {
  const c = fnSource('connect');
  assert.doesNotMatch(c, /ws\.onopen = \(\) => \{ state\.up = true; state\.retry = 1000/, 'onopen no longer resets the back-off');
  assert.match(c, /state\.stableTimer = setTimeout\(\(\) => \{ state\.stableTimer = null; if \(state\.ws === ws && state\.up\) state\.retry = RETRY_MIN; \}, STABLE_MS\);/);
  assert.match(c, /clearTimeout\(state\.stableTimer\); state\.stableTimer = null;\n\s+failPending\(closeReason\(code\)\);/, 'onclose stops the stable timer and fails waiting requests');
  assert.match(c, /const next = retryAfterClose\(state\.retry, code\);\n\s+state\.retry = next\.delay;.*\n\s+clearTimeout\(state\.retryTimer\); state\.retryTimer = setTimeout\(connect, state\.retry\); state\.retry = next\.retry;/);
  assert.match(c, /if \(code === 1009\) state\.sendTry = null;/, 'an oversize frame is never retried under the same rid');
  assert.match(REMOTE, /^export const RETRY_MIN = 1000, RETRY_MAX = 30000, STABLE_MS = 30000, RATE_LIMIT_WAIT = 5000;$/m);
});

// ---------- 2: the message limit ----------
test('2: the composer counter shows from 90 % of the limit and says by how much a message is over', () => {
  const ctx = vm.createContext({ Number });
  vm.runInContext(`${LIMITS} ${fnSource('composerCount')}`, ctx);
  const f = (...a) => plain(ctx.composerCount(...a));
  assert.deepEqual(f(0), { over: false, text: '' });
  assert.deepEqual(f(17999), { over: false, text: '' });
  assert.deepEqual(f(18000), { over: false, text: '18,000 / 20,000' });
  assert.deepEqual(f(20000), { over: false, text: '20,000 / 20,000' }, 'exactly the limit still goes');
  assert.deepEqual(f(21340), { over: true, text: '1,340 over the 20,000-character limit' });
  assert.deepEqual(plain(vm.runInContext('[MESSAGE_MAX, FRAME_MAX]', ctx)), [20000, 200 * 1024], 'the desktop PHONE_FRAME_MAX, under the relay 256 KiB');
});

test('2: the page refuses a long message in the composer and in request(), the counter is wired, no silent maxlength', () => {
  assert.match(INDEX, /<output id="count" for="input" aria-live="polite" hidden/, 'the counter element');
  assert.doesNotMatch(INDEX, /maxlength/, 'a maxlength would cut a paste silently');
  assert.match(REMOTE, /if \(text\.length > MESSAGE_MAX\) \{ toast\(TOO_LONG\); return; \}/, 'Send refuses with the reason');
  assert.match(REMOTE, /\$\('input'\)\.addEventListener\('input', \(\) => \{ autoGrow\(\); \$\('sendBtn'\)\.disabled = showCount\(\)\.over; \}\);/);
  const r = fnSource('request');
  assert.match(r, /if \(op === 'send' && typeof extra\.text === 'string' && extra\.text\.length > MESSAGE_MAX\) throw new Error\(TOO_LONG\);/);
  assert.match(r, /if \(frame\.length > FRAME_MAX\) throw new Error\(TOO_LONG\);/, 'a frame the relay would close the socket for never leaves');
  assert.match(REMOTE, /if \(code === 1009\) return TOO_LONG;/);
});

test('2: the computer answers "too long" instead of cutting the message at 20000', async () => {
  const pl = require('../electron/phone-link');
  assert.equal(pl.PHONE_TEXT_MAX, 20000, 'the phone MESSAGE_MAX');
  const rig = await phoneRig();
  const ok = await rig.call({ op: 'send', convId: 'c1', text: 'x'.repeat(20000) });
  assert.equal(ok.ok, true);
  assert.equal(rig.renderer[0].text.length, 20000, 'the whole message, at the limit');
  const no = await rig.call({ op: 'send', convId: 'c1', text: 'y'.repeat(20001) });
  assert.equal(no.ok, false);
  assert.match(no.error, /too long \(max 20000 characters\)/);
  assert.equal(rig.renderer.length, 1, 'nothing cut reached the window');
  // With a rid (a retry), the refusal is not cached as an answer.
  const no2 = await rig.call({ op: 'send', convId: 'c1', text: 'y'.repeat(20001), rid: 'A'.repeat(16) + '.s1' });
  assert.equal(no2.ok, false);
  rig.link.stop();
});

// ---------- 3: the auth never in the URL ----------
test('3: the page has no ?auth= fallback at all (the relay takes the header; a plain failure to connect is not a refusal)', () => {
  // The website lives beside the app checkout on the owner's machine only (never in this repository).
  const relayPath = path.join(path.dirname(path.resolve(__dirname, '..')), 'akron-website', 'website', 'app', 'relay.js');
  const relay = fs.existsSync(relayPath) ? fs.readFileSync(relayPath, 'utf8') : '';
  if (relay) assert.match(relay, /offered\.find\(\(p\) => p\.startsWith\('auth\.'\)\)/, 'the relay reads the auth from Sec-WebSocket-Protocol');
  const c = fnSource('connect');
  assert.match(c, /\[RELAY_PROTOCOL, `auth\.\$\{state\.auth\}`\]/);
  assert.doesNotMatch(c, /auth=\$\{state\.auth\}/, 'the auth never goes in the URL');
  assert.doesNotMatch(REMOTE, /legacyAuth|headerFails/);
  assert.doesNotMatch(REMOTE.replace(/^\s*\/\/.*$/gm, ''), /[?&]auth=/, 'nowhere in the page (comments aside)');
});

// ---------- 4: the owner sees exactly what is applied ----------
test('4: cleanPhoneCwd and shownValue', () => {
  const pl = require('../electron/phone-link');
  assert.equal(pl.cleanPhoneCwd('/Users/me/proj'), '/Users/me/proj');
  assert.equal(pl.cleanPhoneCwd('  /Users/me/proj//src/  '), path.normalize('/Users/me/proj//src/'));
  assert.equal(pl.cleanPhoneCwd('/Users/me/../../etc'), null, '".." parts are refused');
  assert.equal(pl.cleanPhoneCwd('proj/src'), null, 'relative');
  assert.equal(pl.cleanPhoneCwd('/a\nb'), null, 'control characters');
  assert.equal(pl.cleanPhoneCwd('/' + 'a'.repeat(400)), null, 'longer than the window applies');
  assert.equal(pl.cleanPhoneCwd('/' + 'a'.repeat(399)), '/' + 'a'.repeat(399));
  assert.equal(pl.cleanPhoneCwd(42), null);
  assert.equal(pl.shownValue(true), 'true');
  assert.equal(pl.shownValue(3), '3');
  assert.equal(pl.shownValue('a  b\nc'), '"a  b\\nc"', 'spaces and breaks visible');
  assert.equal(pl.shownValue('x'.repeat(400)).length, 402);
  assert.equal(pl.shownValue('x'.repeat(401)), null);
  assert.equal(pl.PHONE_VALUE_MAX, 400);
});

test('4: the dialog line holds the whole folder the window gets; a hidden tail, ".." or an overlong value is refused', async () => {
  const rig = await phoneRig();
  const safeTail = '/Users/me/' + 'a'.repeat(150) + '/' + 'b'.repeat(150) + '/real-target';
  const r1 = await rig.call({ op: 'set', field: 'cwd', value: safeTail });
  assert.equal(r1.ok, true);
  assert.equal(rig.asked.length, 1);
  assert.ok(rig.asked[0][0].includes(`"${path.normalize(safeTail)}"`), 'the dialog shows the full folder, not 200 characters of it');
  assert.equal(rig.renderer[0].value, path.normalize(safeTail), 'the window gets exactly what the owner saw');
  const r2 = await rig.call({ op: 'set', field: 'cwd', value: '/Users/me/proj/../../../etc' });
  assert.equal(r2.ok, false); assert.match(r2.error, /full path without "\.\." parts/);
  const r3 = await rig.call({ op: 'set', field: 'cwd', value: '/' + 'z'.repeat(420) });
  assert.equal(r3.ok, false, 'longer than the dialog can show whole: refused, never cut');
  const r4 = await rig.call({ op: 'send', newChat: true, cwd: '/Users/me/../../tmp', text: 'hi' });
  assert.equal(r4.ok, false); assert.match(r4.error, /full path/);
  assert.equal(rig.asked.length, 1, 'no dialog for a refused folder');
  const r5 = await rig.call({ op: 'send', newChat: true, cwd: '/Users/me/other', text: 'hi' });
  assert.equal(r5.ok, true);
  assert.equal(rig.renderer[1].cwd, '/Users/me/other');
  assert.ok(rig.asked[1][0].includes('"/Users/me/other"'));
  // A security setting: the whole value in the dialog (JSON, breaks visible); too long to show is refused.
  const v = 'allow ' + 'q'.repeat(300) + '\nrm -rf ~';
  const r6 = await rig.call({ op: 'setting', settingId: 'security.allowList', value: v });
  assert.equal(r6.ok, true);
  assert.ok(rig.asked[2][0].includes(JSON.stringify(v)), 'the full value, 80 characters was not enough');
  assert.equal(rig.renderer[2].value, v);
  const r7 = await rig.call({ op: 'setting', settingId: 'security.allowList', value: 'q'.repeat(401) });
  assert.equal(r7.ok, false); assert.match(r7.error, /too long to review/);
  const r8 = await rig.call({ op: 'setting', settingId: 'security.' + 'n'.repeat(80), value: true });
  assert.equal(r8.ok, false, 'an id the window would get cut is refused');
  assert.equal(rig.asked.length, 3);
  assert.doesNotMatch(read('electron', 'phone-link.js'), /const flat = /, 'the cutting helper is gone');
  rig.link.stop();
});

// ---------- 5: forget removes everything ----------
test('5: forgetAll removes the pairing, the replay memory and the synced chats (app and browser)', async () => {
  const ctx = vm.createContext({ Promise });
  vm.runInContext(`const STORE = 'akron-remote-pairing'; const REPLAY_STORE = 'akron-remote-replay'; const NATIVE = null; let replayFlush = () => {}; let state = {}; ${fnSource('forgetAll')}`, ctx);
  const removed = []; let forgot = 0; let discarded = 0;
  const native = { store: { remove: async (k) => { removed.push(k); } } };
  await ctx.forgetAll({ native, sync: { forget: async () => { forgot++; return { ok: true }; } }, discard: () => { discarded++; } });
  assert.deepEqual(removed, ['akron-remote-pairing', 'akron-remote-replay']);
  assert.equal(forgot, 1); assert.equal(discarded, 1);
  // The browser: localStorage, no sync screen.
  const local = new Map(); local.set('akron-remote-pairing', 'p'); local.set('akron-remote-replay', 'r'); local.set('other', 'keep');
  await ctx.forgetAll({ native: null, local: { removeItem: (k) => local.delete(k) }, sync: null, discard: null });
  assert.deepEqual([...local.keys()], ['other']);
  // A sync.forget that throws does not stop the reload.
  await ctx.forgetAll({ native, sync: { forget: async () => { throw new Error('offline'); } }, discard: null });
  assert.match(REMOTE, /unpush\.then\(\(\) => forgetAll\(\)\)\.then\(\(\) => location\.reload\(\)\);/);
  assert.match(REMOTE, /write\.discard = \(\) => \{ pending = null; if \(timer\) \{ clearTimeout\(timer\); timer = null; \} \};/, 'a pending replay save is dropped, not written after Forget');
  assert.match(NATIVE_SRC, /window\.AkronNative\.sync = installSync\(\{ native: window\.AkronNative, CapacitorHttp \}\)\.sync;/, 'the app hands the page its sync');
  const SYNC = read('mobile', 'src', 'sync-client.mjs');
  assert.match(SYNC, /async function forget\(\) \{\n\s+try \{ await secure\.remove\(JOIN_KEY\); \} catch \(_\) \{\}\n\s+dropCache\(\);/, 'sync.forget drops the join (group key, device token) and the cache');
});

// ---------- 6: a notification on a cold start ----------
test('6: wantChat keeps the chat until the page is unlocked, paired and the computer is there', () => {
  const opened = [];
  const ctx = vm.createContext({ String, openChat: (id) => opened.push(id), state: { key: null, hostUp: false, locked: true, wantChat: null } });
  vm.runInContext(fnSource('wantChat'), ctx);
  ctx.wantChat('c1');
  assert.deepEqual(opened, []); assert.equal(ctx.state.wantChat, 'c1', 'kept: no key yet');
  ctx.state.key = 'k'; ctx.state.hostUp = true;
  ctx.wantChat(ctx.state.wantChat);
  assert.deepEqual(opened, [], 'still locked');
  ctx.state.locked = false;
  ctx.wantChat(ctx.state.wantChat);
  assert.deepEqual(opened, ['c1']); assert.equal(ctx.state.wantChat, null);
  ctx.wantChat(''); ctx.wantChat(null);
  assert.deepEqual(opened, ['c1']);
  ctx.wantChat('c2');
  assert.deepEqual(opened, ['c1', 'c2'], 'ready: opened at once');
});

test('6: the page applies the kept chat when the computer is up and after the unlock; the app keeps a tap made before the page listened', () => {
  assert.doesNotMatch(REMOTE, /if \(ev\.detail && ev\.detail\.convId && state\.key\) openChat\(ev\.detail\.convId\)/, 'the old one-shot handler is gone');
  assert.match(REMOTE, /window\.addEventListener\('akron-open-chat', \(ev\) => \{ if \(ev\.detail && ev\.detail\.convId\) \{ NATIVE\.pendingOpenChat = null; wantChat\(ev\.detail\.convId\); \} \}\);/);
  assert.match(REMOTE, /if \(NATIVE\.pendingOpenChat\) \{ const c = NATIVE\.pendingOpenChat; NATIVE\.pendingOpenChat = null; wantChat\(c\); \}/);
  assert.match(fnSource('onHostUp'), /if \(state\.wantChat && !state\.locked\) \{ const c = state\.wantChat; state\.wantChat = null; openChat\(c\); \}.*\n\s+else if \(reopen\) openChat\(reopen\);/, 'the notification chat wins over the reload target');
  assert.match(fnSource('unlockGate'), /state\.locked = false; if \(state\.deepUrl\) showPairConfirm\(\); if \(state\.wantChat\) wantChat\(state\.wantChat\); return;/);
  assert.match(NATIVE_SRC, /window\.AkronNative\.pendingOpenChat = String\(extra\.convId\);\n\s+window\.dispatchEvent\(new CustomEvent\('akron-open-chat'/);
});

// ---------- 7: request() and a socket that closes meanwhile ----------
test('7: a socket that closed while the frame was sealed is a clean "not connected", not a TypeError; a send that throws is cleaned up', async () => {
  const mk = (sealHook, ws) => {
    const state = { ws, up: true, key: 'k', nextId: 1, pending: new Map() };
    const ctx = vm.createContext({ state, NATIVE: null, SESSION_ID: 'S'.repeat(16), setTimeout, clearTimeout, Promise, Error, Number, seal: async (key, obj) => { await sealHook(state); return JSON.stringify(obj); } });
    vm.runInContext(`${LIMITS} ${fnSource('request')}`, ctx);
    return { state, request: ctx.request };
  };
  const a = mk((st) => { st.ws = null; st.up = false; }, { readyState: 1, send() { throw new Error('must not send'); } });
  await assert.rejects(a.request('list'), { message: 'not connected' });
  assert.equal(a.state.pending.size, 0);
  const b = mk(() => {}, { readyState: 3, send() { throw new Error('must not send'); } });
  await assert.rejects(b.request('list'), { message: 'not connected' }, 'a closing socket');
  const c = mk(() => {}, { readyState: 1, send() { throw new Error('socket gone'); } });
  await assert.rejects(c.request('list'), { message: 'not connected' });
  assert.equal(c.state.pending.size, 0, 'no pending entry waits 20 s');
  const sent = [];
  const d = mk(() => {}, { readyState: 1, send: (f) => sent.push(f) });
  const p = d.request('open', { convId: 'c1' });
  await wait(0); // the frame is sealed first
  assert.equal(d.state.pending.size, 1); assert.equal(sent.length, 1);
  const id = JSON.parse(sent[0]).id; const w = d.state.pending.get(id); d.state.pending.delete(id); clearTimeout(w.t); w.resolve('r');
  assert.equal(await p, 'r');
  await assert.rejects(d.request('send', { convId: 'c1', text: 'x'.repeat(20001) }), { message: /too long to send \(at most 20,000 characters\)/ });
  assert.equal(sent.length, 1, 'the long message never left');
  await assert.rejects(mk(() => {}, { readyState: 1, send: () => {} }).request('send', { convId: 'c1', text: 'x'.repeat(5000), big: 'z'.repeat(210 * 1024) }), { message: /too long to send/ }, 'a frame over FRAME_MAX never leaves');
});

test('7: on close every waiting request fails at once with the reason for that close', () => {
  const ctx = vm.createContext({ clearTimeout, Error, state: { pending: new Map() } });
  vm.runInContext(`${LIMITS} ${fnSource('closeReason')} ${fnSource('failPending')}`, ctx);
  const got = [];
  const t = setTimeout(() => got.push('timer fired'), 50);
  ctx.state.pending.set('a', { resolve() {}, reject: (e) => got.push(e.message), t });
  ctx.state.pending.set('b', { resolve() {}, reject: (e) => got.push(e.message), t: setTimeout(() => got.push('timer fired'), 50) });
  ctx.failPending(ctx.closeReason(1006));
  assert.deepEqual(got, ['The connection dropped before your computer answered. Try again.', 'The connection dropped before your computer answered. Try again.']);
  assert.equal(ctx.state.pending.size, 0);
  assert.equal(ctx.closeReason(1009), vm.runInContext('TOO_LONG', ctx));
  assert.match(ctx.closeReason(1009), /at most 20,000 characters/);
  assert.match(ctx.closeReason(4008), /Too many messages at once/);
  return wait(80).then(() => assert.deepEqual(got.length, 2, 'the 20 s timers were cleared'));
});
