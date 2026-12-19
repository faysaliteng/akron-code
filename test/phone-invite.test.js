'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const privatePart = require('./helpers/private-part');
// Item 87 (owner, 4 Dec 10:43): the Remote Control code changes every minute and works once; it
// never holds the computer's lasting pairing. Unit tests of the computer's side with fake sockets,
// then the whole swap through the real relay with the real page code (mobile/web/invite.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { pathToFileURL } = require('url');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-inv87-'));
const prevHome = process.env.AUTOBOT_HOME;
process.env.AUTOBOT_HOME = HOME;
test.after(() => { if (prevHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prevHome; });

const pl = require('../electron/phone-link');
const pi = require('../electron/phone-invite');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

const PAIRING = { roomId: 'ab'.repeat(16), secret: 'S'.repeat(43), enabled: true };

function fakeWorld() {
  const sockets = [];
  const wsFactory = (url, protocols) => {
    const h = {};
    const sock = { url, protocols, sent: [], closed: false, on: (ev, fn) => { h[ev] = fn; }, send: (t) => sock.sent.push(t), close: () => { sock.closed = true; if (h.close) h.close(1000); }, deliver: (t) => h.message && h.message(t) };
    sockets.push(sock);
    return sock;
  };
  const pending = [];
  const timers = { setTimeout: (fn, ms) => { const t = { fn, ms }; pending.push(t); return t; }, clearTimeout: (t) => { const i = pending.indexOf(t); if (i >= 0) pending.splice(i, 1); } };
  return { sockets, wsFactory, timers, pending };
}
const params = (url) => new URLSearchParams(String(url).slice(String(url).indexOf('#') + 1));
const settle = () => new Promise((r) => setTimeout(r, 20));
// Wait for what the code is doing, not a fixed 20 ms: under a loaded machine (the full suite on CI)
// the key derivation before a room opens, or the reply to a join, can take longer.
const opened = async (inv) => { await settle(); await Promise.all([...inv._all].map((i) => i.ready)); };
async function replied(sock, before) {
  for (const end = Date.now() + 5000; sock.sent.length <= before && Date.now() < end;) await settle();
}

test('the QR code is a one-time invite: its own room and secret, never the lasting pairing; the same for a minute, then new', async () => {
  const w = fakeWorld();
  let t = 1_000_000;
  const inv = pi.createInvites({ siteUrl: 'https://akroncode.dev', readPairing: () => PAIRING, wsFactory: w.wsFactory, timers: w.timers, now: () => t });
  const a = inv.qr();
  assert.match(a.url, /^https:\/\/akroncode\.dev\/remote\/#i=[0-9a-f]{32}&k=[A-Za-z0-9_-]{43}$/);
  assert.ok(!a.url.includes(PAIRING.roomId) && !a.url.includes(PAIRING.secret), 'the lasting pairing is not in the code');
  assert.strictEqual(a.expiresAt - t, 60000);
  await opened(inv);
  const sock = w.sockets[0];
  const room = await pl.deriveRoom(params(a.url).get('k'));
  assert.strictEqual(sock.url, `wss://akroncode.dev/v1/relay?room=${params(a.url).get('i')}&role=host`, 'the computer holds the invite room (auth in the header, not the URL)');
  assert.deepStrictEqual(sock.protocols, ['akron-relay.v1', `auth.${room.auth}`]);
  t += 30000;
  assert.strictEqual(inv.qr().url, a.url, 'the same code for its minute');
  t += 30001;
  const b = inv.qr();
  assert.notStrictEqual(b.url, a.url, 'a new code after a minute');
  assert.ok(w.pending.some((x) => x.ms === 75000), 'each room closes after its minute plus 15 s of grace');
});

test('a join gets the lasting pairing once; a second join, a late join or Remote Control off gets nothing', async () => {
  const w = fakeWorld();
  let t = 5_000_000;
  let pairing = PAIRING;
  const joined = [];
  const inv = pi.createInvites({ siteUrl: 'https://akroncode.dev', readPairing: () => pairing, wsFactory: w.wsFactory, timers: w.timers, now: () => t, onJoined: (i) => joined.push(i) });
  const a = inv.qr();
  await opened(inv);
  const sock = w.sockets[0];
  const { key } = await pl.deriveRoom(params(a.url).get('k'));
  const ask = async (id) => { const n = sock.sent.length; sock.deliver(await pl.seal(key, { id, op: 'join' })); await replied(sock, n); return pl.open(key, sock.sent[sock.sent.length - 1]); };

  const r1 = await ask('j1');
  assert.deepStrictEqual({ re: r1.re, ok: r1.ok, result: r1.result }, { re: 'j1', ok: true, result: { r: PAIRING.roomId, k: PAIRING.secret } });
  assert.deepStrictEqual(joined.map((j) => j.kind), ['qr']);
  assert.notStrictEqual(inv.qr().url, a.url, 'a used code is replaced on screen at once');
  const r2 = await ask('j2');
  assert.deepStrictEqual([r2.ok, r2.error], [false, 'used']);

  // Another code, asked after its minute and the grace: refused.
  const b = inv.qr();
  await opened(inv);
  const sockB = w.sockets[w.sockets.length - 1];
  const kb = (await pl.deriveRoom(params(b.url).get('k'))).key;
  t = b.expiresAt + 15001;
  const nB = sockB.sent.length; sockB.deliver(await pl.seal(kb, { id: 'late', op: 'join' })); await replied(sockB, nB);
  const late = await pl.open(kb, sockB.sent[sockB.sent.length - 1]);
  assert.deepStrictEqual([late.ok, late.error], [false, 'expired']);

  // Remote Control turned off: refused.
  t = 9_000_000; pairing = { ...PAIRING, enabled: false };
  const c = inv.qr(); await opened(inv);
  const sockC = w.sockets[w.sockets.length - 1];
  const kc = (await pl.deriveRoom(params(c.url).get('k'))).key;
  const nC = sockC.sent.length; sockC.deliver(await pl.seal(kc, { id: 'off', op: 'join' })); await replied(sockC, nC);
  const off = await pl.open(kc, sockC.sent[sockC.sent.length - 1]);
  assert.deepStrictEqual([off.ok, off.error], [false, 'off']);

  // A frame sealed with another key is ignored.
  const before = sockC.sent.length;
  const other = (await pl.deriveRoom('Z'.repeat(43))).key;
  sockC.deliver(await pl.seal(other, { id: 'x', op: 'join' })); await settle();
  assert.strictEqual(sockC.sent.length, before);
  assert.strictEqual(joined.length, 1);
});

test('the copied link: one use, 10 minutes, at most three open; off or reset closes every invite', async () => {
  const w = fakeWorld();
  const t = 1_000;
  const inv = pi.createInvites({ siteUrl: 'http://127.0.0.1:8787', readPairing: () => PAIRING, wsFactory: w.wsFactory, timers: w.timers, now: () => t });
  const l1 = inv.link();
  assert.match(l1.url, /^http:\/\/127\.0\.0\.1:8787\/remote\/#i=[0-9a-f]{32}&k=/);
  assert.strictEqual(l1.ttlMs, 600000);
  inv.link(); inv.link(); inv.link();
  await opened(inv);
  assert.strictEqual([...inv._all].filter((i) => i.kind === 'link').length, 3, 'the oldest link is dropped');
  assert.strictEqual(w.sockets.length, 3, 'the dropped link was closed before its room opened, and never opens it');
  inv.qr(); await opened(inv);
  inv.closeAll();
  assert.strictEqual(inv.status().open, 0);
  assert.ok(w.sockets.every((s) => s.closed));
});

test('end to end through the real relay: the page swaps a scanned code for the pairing, once', { skip: privatePart('website/app/relay.js') }, async (t) => {
  const { createRelay } = await import(pathToFileURL(path.join(__dirname, '..', 'website', 'app', 'relay.js')).href);
  const page = await import(pathToFileURL(path.join(__dirname, '..', 'mobile', 'web', 'invite.js')).href);
  const WebSocket = require('ws');
  const server = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const relay = createRelay();
  relay.attachTo(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const site = `http://127.0.0.1:${server.address().port}`;
  const invites = pi.createInvites({ siteUrl: site, readPairing: () => PAIRING });
  t.after(() => { invites.closeAll(); relay.close(); server.close(); });

  const code = invites.qr();
  const parsed = page.inviteFromLink(code.url);
  assert.ok(parsed && parsed.roomId === params(code.url).get('i'));
  assert.strictEqual(page.inviteFromLink(`${site}/remote/#r=${PAIRING.roomId}&k=${PAIRING.secret}`), null, 'a lasting link is not an invite');
  await new Promise((r) => setTimeout(r, 150)); // the computer joins the invite room
  const got = await page.redeemInvite(parsed, { WS: WebSocket, base: `ws://127.0.0.1:${server.address().port}`, timeoutMs: 4000 });
  assert.deepStrictEqual({ roomId: got.roomId, secret: got.secret }, { roomId: PAIRING.roomId, secret: PAIRING.secret });

  // The same code again: used (or its room already closed): refused with a plain reason.
  await assert.rejects(page.redeemInvite(parsed, { WS: WebSocket, base: `ws://127.0.0.1:${server.address().port}`, timeoutMs: 4000 }), /already used|run out/);
  // A made-up invite: the relay has no such room.
  await assert.rejects(page.redeemInvite({ roomId: 'cd'.repeat(16), secret: 'Q'.repeat(43) }, { WS: WebSocket, base: `ws://127.0.0.1:${server.address().port}`, timeoutMs: 4000 }), /run out/);

  // F2 (hand test, 4 Dec 11:00): the same code a while later. The computer has left the room but
  // the relay still keeps it, so the page connects and finds nobody there. It must say so within a
  // few seconds, not wait 15 s and blame the computer.
  await new Promise((r) => setTimeout(r, 1700)); // the computer leaves 1.5 s after answering
  const t0 = Date.now();
  await assert.rejects(page.redeemInvite(parsed, { WS: WebSocket, base: `ws://127.0.0.1:${server.address().port}`, timeoutMs: 15000, goneMs: 600 }), /run out or was already used/);
  assert.ok(Date.now() - t0 < 3000, `failed fast (${Date.now() - t0} ms)`);
});

test('wired: the window never gets the lasting link; both cards use the changing code; the page and the app ship invite.js', async () => {
  const ipc = read('electron', 'ipc', 'ipc-phone.js');
  assert.match(ipc, /const \{ pairingUrl: _lasting, \.\.\.rest \} = phoneLink\.status\(\);/);
  assert.doesNotMatch(ipc, /toDataURL\(st\.pairingUrl/);
  assert.match(ipc, /ipcMain\.handle\('autobot:phoneInvite'/);
  assert.match(ipc, /ipcMain\.handle\('autobot:phoneStop', \(\) => \{ invites\.closeAll\(\);/);
  for (const f of [['src', 'components', 'chat', 'RemoteControlRow.jsx'], ['src', 'components', 'settings', 'PhoneLinkCard.jsx']]) {
    const src = read(...f);
    assert.match(src, /<RemotePairing st=\{st\}/, f.join('/'));
    assert.doesNotMatch(src, /st\.pairingUrl|st\.qr/, f.join('/'));
  }
  // The file is JSX: evaluate just its two pure helpers.
  const rpSrc = read('src', 'components', 'settings', 'RemotePairing.jsx');
  const fnSrc = (name) => rpSrc.match(new RegExp(`export function ${name}\\([\\s\\S]*?\\n\\}`))[0].replace('export ', '');
  const pairingView = new Function(`${fnSrc('pairingView')}; return pairingView;`)();
  const secondsLeft = new Function(`${fnSrc('secondsLeft')}; return secondsLeft;`)();
  assert.strictEqual(pairingView({ phones: 2 }), 'connected', 'connected: the code is hidden');
  assert.strictEqual(pairingView({ phones: 2, adding: true }), 'code', '+ New connection shows it again');
  assert.strictEqual(pairingView({ phones: 0 }), 'code');
  // F10 (hand test 4 Dec, 14:26): no code under "Connecting…" (it only works once the link is up).
  assert.strictEqual(pairingView({ phones: 0, connected: false }), 'wait');
  assert.strictEqual(pairingView({ phones: 0, connected: true }), 'code', 'link up, nobody connected: the code');
  assert.strictEqual(pairingView({ phones: 1, connected: true }), 'connected');
  assert.strictEqual(pairingView({ phones: 0, adding: true, connected: false }), 'code', '+ New connection still shows one');
  assert.match(rpSrc, /const view = pairingView\(\{ phones, adding, connected: Boolean\(st && st\.connected\) \}\);/);
  assert.match(rpSrc, /if \(!api \|\| !on \|\| view === 'wait'\) return null;/);
  assert.match(rpSrc, /if \(!on \|\| view !== 'code' \|\| !api \|\| !api\.phoneInvite\) \{ invRef\.current = null; setInv\(null\); return undefined; \}/, 'no code is made while waiting');
  assert.strictEqual(secondsLeft(10_500, 1_000), 10);
  assert.strictEqual(secondsLeft(500, 1_000), 0);
  assert.match(rpSrc, /New code in \$\{left\} s · each code works once/);
  assert.match(rpSrc, /data-testid="remote-new-connection"/);
  assert.match(rpSrc, /evt\.type === 'phone-joined'\) \{ invRef\.current = null; load\(\); \}/, 'a used code is replaced on screen at once');
  assert.match(rpSrc, /invRef\.current = r; setInv\(r\); setNow\(Date\.now\(\)\);/, 'F5: the count is right from the first frame');
  const remote = read('mobile', 'web', 'remote.js');
  assert.match(remote, /import \{ inviteFromLink, redeemInvite \} from '\.\/invite\.js\?v=[0-9a-f]{10}';/);
  assert.match(remote, /if \(!isPairingText\(v\)\)/);
  // F3: a code opened while the page is already open (only the #fragment changes) is handled too.
  assert.match(remote, /window\.addEventListener\('hashchange', \(\) => \{\s*const link = location\.href;\s*if \(!isPairingText\(link\)\) return;\s*history\.replaceState\(null, '', location\.pathname\);[^\n]*\n\s*pairWith\(link\);/);
  // F4: after a refused code the status line goes back to the connection's state.
  assert.match(remote, /if \(\$\('sub'\)\) \{ if \(state\.room\) setDot\(\); else \$\('sub'\)\.textContent = 'Not connected'; \}/);
  const build = await import(pathToFileURL(path.join(__dirname, '..', 'mobile', 'scripts', 'build-www.mjs')).href);
  {
    assert.deepStrictEqual(build.pageModules(), ['e2e.js', 'invite.js', 'remote.js', 'signin.js'], 'the app ships every module the page loads (F1)');
    assert.doesNotMatch(build.rewriteModule(remote), /from '[^']+\?v=/, 'no import keeps its cache-buster');
  }
});

// Item 87 F6 (hand test 12:36): right after start the status call is refused while the license check
// runs, and the switch drew "off" for up to 4 s although Remote Control was on.
test('F6: until the first status answer the switch shows "checking" (neither on nor off) and a refused first call is retried in 1 s', () => {
  const fsx = require('node:fs');
  const px = require('node:path');
  const row = fsx.readFileSync(px.join(__dirname, '..', 'src', 'components', 'chat', 'RemoteControlRow.jsx'), 'utf8');
  assert.match(row, /className=\{'env-switch' \+ \(on \? ' on' : ''\) \+ \(st \? '' : ' wait'\)\}/);
  assert.match(row, /aria-busy=\{!st\}/);
  assert.match(row, /if \(alive && !known && !retry\) retry = setTimeout\(\(\) => \{ retry = null; load\(\); \}, 1000\)/);
  assert.match(row, /if \(retry\) clearTimeout\(retry\)/);
  const css = fsx.readFileSync(px.join(__dirname, '..', 'src', 'styles', 'app-4-team-ide.css'), 'utf8');
  assert.match(css, /\.env-switch\.wait \{ opacity: 0\.45; \}/);
});

// Item 87 F7 (hand test 12:54): the card's address broke inside "127" ("open 12" / "7.0.0.1:8787/remote")
// because it used word-break: break-all, which breaks anywhere even when the address fits on the next line.
test('F7: the code card keeps the address whole and breaks it only if it cannot fit on a line of its own', () => {
  const fsx = require('node:fs');
  const px = require('node:path');
  const css = fsx.readFileSync(px.join(__dirname, '..', 'src', 'styles', 'app-4-team-ide.css'), 'utf8');
  const rule = (css.match(/\.rp-text b \{[^}]*\}/) || [''])[0];
  assert.match(rule, /overflow-wrap: anywhere/);
  assert.doesNotMatch(rule, /break-all/);
});

// Item 87 F8 (hand test 13:02): the "Link copied" notice ran past the notice's two lines and ended in
// "…or paste it o…". It is short enough now to be read whole.
test('F8: the copied-link notice fits a notice\'s two lines and still says it works once, for 10 minutes', () => {
  const fsx = require('node:fs');
  const px = require('node:path');
  const src = fsx.readFileSync(px.join(__dirname, '..', 'src', 'components', 'settings', 'RemotePairing.jsx'), 'utf8');
  const m = src.match(/setNotice\('(Link copied\.[^']*)'\)/);
  assert.ok(m, 'the notice is one plain string');
  assert.ok(m[1].length <= 72, `at most 72 characters (two lines of a 340 px notice): ${m[1].length}`);
  assert.match(m[1], /10 minutes/);
  assert.match(m[1], /works once/);
});

test('F9: the "Remote Control is on" notice fits a notice\'s two lines with the local test address', () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "components", "chat", "RemoteControlRow.jsx"), "utf8");
  const m = src.match(/`(Remote Control is on[^`]*)`/);
  assert.ok(m, 'the notice is one template string');
  const text = m[1].replace('${site}', '127.0.0.1:8787');
  assert.ok(text.length <= 64, `at most 64 characters with the longer local address: ${text.length} (${text})`);
  assert.match(text, /127\.0\.0\.1:8787\/remote/);
  assert.match(text, /sign in/);
});
