'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const privatePart = require('./helpers/private-part');
// Item 82: remote control by signing in. The computer's half (electron/remote-signin.js) against
// the browser's half (mobile/web/signin.js) and the server's request book
// (website/app/lib/remote-signin.js), all in memory. Nothing touches ~/.autobot.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { createRemoteSignin, sasCode, seal, newKey, commitOf } = require('../electron/remote-signin');

const ROOT = path.join(__dirname, '..');
const web = () => import(pathToFileURL(path.join(ROOT, 'mobile', 'web', 'signin.js')).href);
const book = () => import(pathToFileURL(path.join(ROOT, 'website', 'app', 'lib', 'remote-signin.js')).href);

const PAIRING = { roomId: crypto.randomBytes(16).toString('hex'), secret: crypto.randomBytes(32).toString('base64url') };

// The server's routes for one signed-in computer (device 7 of user 1), over the in-memory book.
async function fakeSite() {
  const { createRemoteSignin: createBook } = await book();
  let clock = 1_000_000;
  const site = createBook({ now: () => clock, randomId: () => crypto.randomBytes(16).toString('base64url') });
  const device = { id: 7, user_id: 1 };
  const calls = [];
  let signedIn = true;
  const pubs = new Map(); // request id -> the browser key it committed to
  const req = ({ pub, label }) => { const r = site.create({ userId: 1, deviceId: 7, commit: commitOf(pub), label }); if (r.ok) pubs.set(r.id, pub); return r; };
  const call = async (method, url, body) => {
    calls.push(`${method} ${url}`);
    if (!signedIn) { const e = new Error('Sign in to your Akron account first.'); e.status = 401; throw e; }
    let m;
    if (method === 'GET' && url === '/api/app/remote/requests') { site.seen(device); return { requests: site.forDevice(device.id) }; }
    if (method === 'POST' && (m = /^\/api\/app\/remote\/requests\/([^/]+)\/key$/.exec(url))) {
      const r = site.setKey(m[1], device.id, body.pub); if (!r.ok) throw Object.assign(new Error(r.error), { status: 422 });
      // The browser reveals its committed key once it sees the computer's key (1.8.15).
      if (pubs.has(m[1])) site.reveal(m[1], 1, pubs.get(m[1]));
      return { ok: true };
    }
    if (method === 'POST' && (m = /^\/api\/app\/remote\/requests\/([^/]+)\/answer$/.exec(url))) { const r = site.answer(m[1], device.id, body); if (!r.ok) throw Object.assign(new Error(r.error), { status: 422 }); return { ok: true }; }
    if (method === 'POST' && url === '/api/app/remote/off') { site.off(device); return { ok: true }; }
    throw Object.assign(new Error('not found'), { status: 404 });
  };
  return { site, req, device, call, calls, advance: (ms) => { clock += ms; }, signOut: () => { signedIn = false; }, signIn: () => { signedIn = true; } };
}

// Timers the test runs by hand.
function handTimers() {
  const q = [];
  return { setTimeout: (fn, ms) => { const t = { fn, ms }; q.push(t); return t; }, clearTimeout: (t) => { const i = q.indexOf(t); if (i >= 0) q.splice(i, 1); }, pending: () => q.slice() };
}
const settle = () => new Promise((r) => setImmediate(r));
async function until(pred, tries = 50) { for (let i = 0; i < tries; i++) { if (await pred()) return true; await settle(); } return false; }

test('the computer and the browser show the same code, and the browser opens the sealed pairing', async () => {
  const w = await web();
  const b = await w.newKeyPair();
  const c = newKey();
  const id = crypto.randomBytes(16).toString('base64url');
  assert.match(sasCode(b.pub, c.pub), /^\d{6}$/);
  assert.strictEqual(await w.sasCode(b.pub, c.pub), sasCode(b.pub, c.pub), 'the same code on both screens');
  assert.notStrictEqual(sasCode(b.pub, newKey().pub), sasCode(b.pub, c.pub), 'another key shows another code');
  const sealed = seal({ ecdh: c.ecdh, webPub: b.pub, desktopPub: c.pub, requestId: id, payload: { r: PAIRING.roomId, k: PAIRING.secret } });
  const out = await w.openSealed({ kp: b.kp, webPub: b.pub, desktopPub: c.pub, requestId: id, sealed });
  assert.deepStrictEqual(out, { r: PAIRING.roomId, k: PAIRING.secret });
  // Bound to the request and both keys: another request id or a swapped key cannot open it.
  await assert.rejects(w.openSealed({ kp: b.kp, webPub: b.pub, desktopPub: c.pub, requestId: crypto.randomBytes(16).toString('base64url'), sealed }));
  await assert.rejects(w.openSealed({ kp: b.kp, webPub: b.pub, desktopPub: newKey().pub, requestId: id, sealed }));
});

test('Allow on the computer: the browser gets the pairing through the site, which never holds it', { skip: privatePart('website/app/lib/remote-signin.js') }, async () => {
  const w = await web();
  const s = await fakeSite();
  const asked = [];
  const timers = handTimers();
  const rs = createRemoteSignin({ call: s.call, readPairing: () => PAIRING, ask: async (q) => { asked.push(q); return true; }, timers });
  rs.start();
  await until(() => s.site.online(7));
  assert.ok(s.site.online(7), 'polling marks the computer online');

  const b = await w.newKeyPair();
  const made = s.req({ pub: b.pub, label: 'Chrome on a Mac' });
  assert.ok(made.ok);
  assert.strictEqual(s.site._requests.get(made.id).webPub, '', 'the site holds only the commitment at first');
  await rs._tick(); await settle(); await rs._tick(); // key, then the revealed browser key
  await until(() => s.site._requests.get(made.id)?.status === 'allowed');
  const req = s.site._requests.get(made.id);
  assert.ok(req, 'the request is still there for the browser');
  assert.strictEqual(req.status, 'allowed');
  assert.strictEqual(asked.length, 1);
  assert.strictEqual(asked[0].label, 'Chrome on a Mac');
  assert.strictEqual(asked[0].code, await w.sasCode(b.pub, req.desktopPub), 'the computer asked with the code the browser shows');
  assert.ok(!JSON.stringify([...s.site._requests.values()]).includes(PAIRING.secret), 'the site never holds the secret');
  const v = s.site.view(made.id, 1);
  const out = await w.openSealed({ kp: b.kp, webPub: b.pub, desktopPub: v.desktop_pub, requestId: made.id, sealed: v.sealed });
  assert.deepStrictEqual(out, { r: PAIRING.roomId, k: PAIRING.secret });

  // A request already taken up is not asked about twice.
  await rs._tick();
  assert.strictEqual(asked.length, 1);
  rs.stop();
  await settle();
  assert.ok(s.calls.includes('POST /api/app/remote/off'), 'turning it off tells the site');
  assert.strictEqual(s.site.online(7), false);
  assert.strictEqual(timers.pending().length, 0, 'no more polling once off');
});

test('Deny, or Remote Control turned off while asking, answers no; signed out slows the polling', { skip: privatePart('website/app/lib/remote-signin.js') }, async () => {
  const w = await web();
  const s = await fakeSite();
  const timers = handTimers();
  let answerNext = false;
  let release;
  const rs = createRemoteSignin({ call: s.call, readPairing: () => PAIRING, ask: async () => (answerNext === 'hold' ? new Promise((r) => { release = r; }) : answerNext), timers, intervalMs: 5000 });
  rs.start();
  await until(() => s.site.online(7));

  const b = await w.newKeyPair();
  const one = s.req({ pub: b.pub, label: 'Safari on an iPhone or iPad' }).id;
  await rs._tick(); await settle(); await rs._tick(); // key, then the revealed browser key
  await until(() => s.site._requests.get(one)?.status === 'denied');
  assert.strictEqual(s.site.view(one, 1).status, 'denied');

  answerNext = 'hold';
  const two = s.req({ pub: b.pub }).id;
  await rs._tick(); await settle(); await rs._tick(); // key, then the revealed browser key
  await until(() => typeof release === 'function');
  rs.stop();
  release(true); // the owner clicked Allow after turning Remote Control off
  await until(() => s.site._requests.get(two)?.status === 'denied');
  assert.strictEqual(s.site._requests.get(two).status, 'denied', 'no pairing once Remote Control is off');

  // Signed out: the computer keeps asking, less and less often, and says so.
  const rs2 = createRemoteSignin({ call: s.call, readPairing: () => PAIRING, ask: async () => true, timers, intervalMs: 5000, maxBackoffMs: 60000 });
  s.signOut();
  rs2.start();
  await settle();
  const waits = [];
  for (let i = 0; i < 6; i++) { const t = timers.pending().pop(); waits.push(t.ms); timers.clearTimeout(t); await rs2._tick(); }
  assert.deepStrictEqual(waits, [10000, 20000, 40000, 60000, 60000, 60000]);
  assert.strictEqual(rs2.status().signedIn, false);
  rs2.stop();
});

test('the computer\'s question closes by itself: Cancel in the browser, the request running out, Remote Control off', { skip: privatePart('website/app/lib/remote-signin.js') }, async () => {
  const w = await web();
  const s = await fakeSite();
  const timers = handTimers();
  const openQs = new Map(); // id -> { closed }
  // Like Electron's message box with a signal: an abort closes it as if cancelled (no answer).
  const ask = ({ id, signal }) => new Promise((resolve) => {
    const q = { closed: false };
    openQs.set(id, q);
    signal.addEventListener('abort', () => { q.closed = true; resolve(false); }, { once: true });
  });
  const rs = createRemoteSignin({ call: s.call, readPairing: () => PAIRING, ask, timers });
  rs.start();
  await until(() => s.site.online(7));
  const b = await w.newKeyPair();

  // 1. Cancel in the browser.
  const one = s.req({ pub: b.pub }).id;
  await rs._tick(); await settle(); await rs._tick(); // key, then the revealed browser key
  await until(() => openQs.has(one));
  assert.strictEqual(rs.status().asking, 1);
  assert.deepStrictEqual(s.site.cancel(one, 2), { ok: false, error: 'not_found' }, 'only its own user can cancel it');
  assert.deepStrictEqual(s.site.cancel(one, 1), { ok: true });
  await rs._tick();
  await until(() => openQs.get(one).closed);
  assert.ok(openQs.get(one).closed, 'the question closed at the next check');
  await until(() => rs.status().asking === 0);
  assert.ok(!s.calls.some((c) => c.includes(`${one}/answer`)), 'nothing answered for a withdrawn request');

  // 2. The request runs out (5 minutes).
  const two = s.req({ pub: b.pub }).id;
  await rs._tick(); await settle(); await rs._tick(); // key, then the revealed browser key
  await until(() => openQs.has(two));
  s.advance(5 * 60 * 1000 + 1);
  await rs._tick();
  await until(() => openQs.get(two).closed);
  assert.ok(openQs.get(two).closed);

  // 3. Remote Control off while a question is open.
  const three = s.req({ pub: b.pub }).id;
  await rs._tick(); await settle(); await rs._tick(); // key, then the revealed browser key
  await until(() => openQs.has(three));
  rs.stop();
  await until(() => openQs.get(three).closed);
  assert.ok(openQs.get(three).closed);
  assert.strictEqual(s.site.view(three, 1).status, 'denied', 'the browser is told no');

  // A failed check (offline) does not close an open question.
  const rs2 = createRemoteSignin({ call: s.call, readPairing: () => PAIRING, ask, timers });
  rs2.start();
  await until(() => s.site.online(7));
  const four = s.req({ pub: b.pub }).id;
  await rs2._tick(); await settle(); await rs2._tick(); // key, then the revealed browser key
  await until(() => openQs.has(four));
  s.signOut();
  await rs2._tick();
  await settle();
  assert.strictEqual(openQs.get(four).closed, false);
  rs2.stop();
});

test('the page withdraws its request on Cancel and on timeout; the site has the route', { skip: privatePart('website/app/routes/remote.js') }, () => {
  const fs = require('node:fs');
  const js = fs.readFileSync(path.join(ROOT, 'mobile', 'web', 'remote.js'), 'utf8');
  assert.match(js, /\$\('sasCancel'\)\.onclick = \(\) => \{ withdraw\(signin\.ask\); endAsk\(''\); \};/);
  assert.match(js, /withdraw\(ask\); return endAsk\('Nobody answered/);
  assert.match(js, /\/cancel`, \{ method: 'POST', headers: \{ 'content-type': 'application\/json', 'x-csrf-token': signin\.csrf \}/);
  const routes = fs.readFileSync(path.join(ROOT, 'website', 'app', 'routes', 'remote.js'), 'utf8');
  assert.match(routes, /app\.post\('\/app\/remote\/requests\/:id\/cancel'/);
  const ipc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-phone.js'), 'utf8');
  assert.match(ipc, /AbortSignal\.any\(\[signal, AbortSignal\.timeout/);
});

test('the desktop wiring: Remote Control turns sign-in on and off, and the owner answers on this computer', () => {
  const fs = require('node:fs');
  const ipc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-phone.js'), 'utf8');
  assert.match(ipc, /require\('\.\.\/remote-signin'\)/);
  assert.match(ipc, /authedCall/);
  assert.match(ipc, /showMessageBox/);
  assert.match(ipc, /remoteSignin\.start\(\)/);
  assert.match(ipc, /remoteSignin\.stop\(\)/);
  const page = fs.readFileSync(path.join(ROOT, 'mobile', 'web', 'index.html'), 'utf8');
  assert.match(page, /id="signinBox"/);
  assert.match(page, /id="pasteForm"/);
});

test('hand-test faults of 4 Dec: the list keeps its buttons between checks; the dialog names the real site', () => {
  const fs = require('node:fs');
  const js = fs.readFileSync(path.join(ROOT, 'mobile', 'web', 'remote.js'), 'utf8');
  // Redrawn only when what is shown changed, so a Connect button is never replaced under the pointer.
  assert.match(js, /if \(sig === signin\.listSig && list\.childElementCount\)/);
  const ipc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-phone.js'), 'utf8');
  assert.doesNotMatch(ipc, /account at akroncode\.dev and asked/);
  assert.match(ipc, /account at \$\{String\(process\.env\.AKRON_SITE_URL/);
});

test('hand test of 4 Dec 06:30: a computer the server signed out gets a Sign in button on the card', () => {
  const fs = require('node:fs');
  const row = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'RemoteControlRow.jsx'), 'utf8');
  assert.doesNotMatch(row, /Sign in to your Akron account here first/, 'no hint without a way to act on it');
  // Item 87 moved the note under the changing code; the Sign in button stays.
  assert.match(row, /\{signedOut && <div className="env-remote-text muted">[^\n]*<button type="button" className="env-link" onClick=\{signIn\}/);
  const fn = row.slice(row.indexOf('const signIn = async'), row.indexOf('const state = !on'));
  assert.match(fn, /api\.licenseRefresh\(\)/, 'checks the account now: a 401 signs this computer out');
  assert.match(fn, /window\.dispatchEvent\(new Event\('akron-license-check'\)\)/);
  const gate = fs.readFileSync(path.join(ROOT, 'src', 'components', 'LicenseGate.jsx'), 'utf8');
  assert.match(gate, /window\.addEventListener\('akron-license-check', f\)/, 'the sign-in screen opens at once');
  assert.match(gate, /removeEventListener\('akron-license-check', f\)/);
  // The license module's refresh is what signs a dropped computer out.
  const lic = fs.readFileSync(path.join(ROOT, 'electron', 'license.js'), 'utf8');
  assert.match(lic, /if \(err\.status === 401\) \{ setToken\(''\); s\.license = null; s\.email = ''; (?:if \(!s\._bad\) )?writeState\(s\); \}/);
});

test('hand test of 4 Dec 06:40: signing in again reaches Remote Control at once, not after the minute-long wait', { skip: privatePart('website/app/lib/remote-signin.js') }, async () => {
  const s = await fakeSite();
  const timers = handTimers();
  const rs = createRemoteSignin({ call: s.call, readPairing: () => PAIRING, ask: async () => false, timers, intervalMs: 5000, maxBackoffMs: 60000 });
  s.signOut();
  rs.start();
  await settle();
  for (let i = 0; i < 4; i++) { const t = timers.pending().pop(); timers.clearTimeout(t); await rs._tick(); }
  assert.strictEqual(timers.pending().pop().ms, 60000, 'signed out: a minute between checks');
  assert.strictEqual(rs.status().signedIn, false);
  s.signIn();
  rs.poke();
  await settle();
  assert.strictEqual(rs.status().signedIn, true, 'the card stops saying signed out at once');
  assert.ok(s.site.online(7), 'and the browser lists the computer again');
  assert.strictEqual(timers.pending().pop().ms, 5000, 'back to the normal pace');
  rs.stop();
  rs.poke(); // off: nothing happens
  const fs = require('node:fs');
  const lic = fs.readFileSync(path.join(ROOT, 'electron', 'license.js'), 'utf8');
  // Hunt 45: the three sign-ins share finishSignIn(), which tells once the token is really kept.
  assert.equal((lic.match(/return finishSignIn\(j\);/g) || []).length, 3, 'code, password and browser (1.8.3) sign-in all tell');
  assert.match(lic, /function finishSignIn\(j\) \{[\s\S]*?tellSignedIn\(\);[\s\S]*?\n\}/);
  const ipc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-phone.js'), 'utf8');
  assert.match(ipc, /license\.onSignedIn\(\(\) => remoteSignin\.poke\(\)\)/);
  assert.match(ipc, /if \(rs\.on && !rs\.signedIn && license\.signedIn\(\)\) remoteSignin\.poke\(\);/);
});

test('re-hunt 12 Dec: a browser key that does not match its commitment is refused, and the owner is never asked', { skip: privatePart('website/app/lib/remote-signin.js') }, async () => {
  const w = await web();
  const s = await fakeSite();
  const asked = [];
  const rs = createRemoteSignin({ call: s.call, readPairing: () => PAIRING, ask: async (q) => { asked.push(q); return true; }, timers: handTimers() });
  rs.start();
  await until(() => s.site.online(7));
  const b = await w.newKeyPair();
  const other = await w.newKeyPair();
  assert.strictEqual(await w.commitOf(b.pub), commitOf(b.pub), 'browser and computer hash the key the same way');
  const id = s.site.create({ userId: 1, deviceId: 7, commit: commitOf(b.pub), label: 'x' }).id;
  await rs._tick(); await settle();
  assert.strictEqual(s.site._requests.get(id).status, 'keyed');
  // A server in between cannot swap in another key: the book refuses it, and so would the computer.
  assert.deepStrictEqual(s.site.reveal(id, 1, other.pub), { ok: false, error: 'bad_key' });
  const r = s.site._requests.get(id);
  r.webPub = other.pub; r.status = 'revealed'; // a dishonest server forces it through anyway
  await rs._tick();
  await until(() => s.site._requests.get(id)?.status === 'denied');
  assert.strictEqual(s.site._requests.get(id).status, 'denied');
  assert.strictEqual(asked.length, 0, 'no code shown for a swapped key');
  rs.stop();
});

test('re-hunt 12 Dec: a restart between key and reveal is denied promptly, and a failed key POST is retried', { skip: privatePart('website/app/lib/remote-signin.js') }, async () => {
  const w = await web();
  const s = await fakeSite();
  const b = await w.newKeyPair();
  s.site.seen(s.device);
  // Restart: the first run keyed the request, the new run has no key for it.
  const id = s.site.create({ userId: 1, deviceId: 7, commit: commitOf(b.pub), label: 'x' }).id;
  s.site.setKey(id, 7, newKey().pub);
  assert.strictEqual(s.site._requests.get(id).status, 'keyed');
  const asked = [];
  const rs = createRemoteSignin({ call: s.call, readPairing: () => PAIRING, ask: async (q) => { asked.push(q); return true; }, timers: handTimers() });
  rs.start();
  await until(() => s.site._requests.get(id)?.status === 'denied');
  assert.strictEqual(s.site._requests.get(id).status, 'denied', 'the new instance denies it at once');
  assert.strictEqual(asked.length, 0);
  rs.stop();

  // A key POST that fails once with 503 is retried on the next tick.
  let fail = true;
  const flaky = async (method, url, body) => {
    if (fail && /\/key$/.test(url)) { fail = false; throw Object.assign(new Error('busy'), { status: 503 }); }
    return s.call(method, url, body);
  };
  const rs2 = createRemoteSignin({ call: flaky, readPairing: () => PAIRING, ask: async () => true, timers: handTimers() });
  rs2.start();
  await until(() => s.site.online(7));
  const id2 = s.req({ pub: b.pub, label: 'y' }).id;
  await settle();
  await rs2._tick(); await settle();
  assert.strictEqual(s.site._requests.get(id2).status, 'pending', 'first key POST failed');
  await rs2._tick(); await settle(); await rs2._tick(); await settle();
  await until(() => s.site._requests.get(id2)?.status === 'allowed');
  assert.strictEqual(s.site._requests.get(id2).status, 'allowed', 'retried and answered');
  rs2.stop();
});

test('re-hunt 12 Dec: the browser withdraws the request when its reveal fails', () => {
  const src = require('node:fs').readFileSync(path.join(ROOT, 'mobile', 'web', 'remote.js'), 'utf8');
  assert.match(src, /if \(!rv \|\| rv\.status !== 200\) \{ withdraw\(ask\); return endAsk\(/);
});
