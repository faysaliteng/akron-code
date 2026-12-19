'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const privatePart = require('./helpers/private-part');
// Item 9: phone link. A real relay (website/app/relay.js) on a local port, the
// desktop link (electron/phone-link.js) as host, and a phone client built from
// the browser module (mobile/web/e2e.js). Nothing touches ~/.autobot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const WebSocket = require('ws');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-link-'));
const pl = require('../electron/phone-link');
// A phone asking to open a chat in a folder now needs the owner's yes at the computer (hunt 41).
// This end-to-end test plays the owner saying yes.
require('../electron/ipc-confirm').setDialog(() => true);
const e2eUrl = pathToFileURL(path.join(__dirname, '..', 'mobile', 'web', 'e2e.js')).href;
const relayUrl = pathToFileURL(path.join(__dirname, '..', 'website', 'app', 'relay.js')).href;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(25); } throw new Error('timed out'); }

test('desktop and browser crypto agree in both directions; tampering and stale frames are refused', async () => {
  const e2e = await import(e2eUrl);
  const s = pl.newPairing(false);
  const desk = await pl.deriveRoom(s.secret);
  const phone = await e2e.deriveRoom(s.secret);
  assert.equal(desk.auth, phone.auth, 'same relay proof');
  assert.match(desk.auth, /^[0-9a-f]{64}$/);
  const f1 = await pl.seal(desk.key, { op: 'x', text: 'héllo ✓ 🦊' });
  assert.equal((await e2e.open(phone.key, f1)).text, 'héllo ✓ 🦊');
  const f2 = await e2e.seal(phone.key, { op: 'y', n: 7 });
  assert.equal((await pl.open(desk.key, f2)).n, 7);
  const t = JSON.parse(f1); t.c = Buffer.from(Buffer.from(t.c, 'base64').map((b, i) => (i === 3 ? b ^ 1 : b))).toString('base64');
  assert.equal(await e2e.open(phone.key, JSON.stringify(t)), null, 'tampered');
  const other = await e2e.deriveRoom(pl.newPairing(false).secret);
  assert.equal(await e2e.open(other.key, f1), null, 'another pairing cannot read it');
  assert.equal(await pl.open(desk.key, f2, { maxAgeMs: -1 }), null, 'stale');
  assert.ok(!f1.includes('héllo'), 'the relay sees ciphertext only');
});

test('pairing link carries the secret only in the #fragment', () => {
  const s = pl.newPairing(false);
  const url = pl.pairingUrl('https://akroncode.dev', s);
  const u = new URL(url);
  assert.equal(u.pathname, '/remote/');
  assert.equal(u.search, '');
  assert.match(u.hash, new RegExp(`^#r=${s.roomId}&k=`));
  assert.match(pl.relayUrl('https://akroncode.dev', s.roomId, 'a'.repeat(64)), /^wss:\/\/akroncode\.dev\/v1\/relay\?room=[0-9a-f]{32}&role=host&auth=a{64}$/);
});

test('end to end through a real relay: list, send, events, permission', { skip: privatePart('website/app/relay.js') }, async (t) => {
  const { createRelay } = await import(relayUrl);
  const e2e = await import(e2eUrl);
  const server = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const relay = createRelay();
  relay.attachTo(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const site = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { relay.close(); server.close(); });

  pl.newPairing(false);
  const asked = [];
  const answered = [];
  const link = pl.createPhoneLink({
    siteUrl: site,
    version: '9.9.9',
    requestRenderer: async (req) => {
      asked.push(req);
      if (req.op === 'list') return [{ id: 'c1', title: 'Fix the login', running: false, messages: 4 }];
      if (req.op === 'send') return { ok: true, convId: req.convId };
      if (req.op === 'state') return { mode: 'auto', swarm: false };
      if (req.op === 'set' && req.field === 'permissions' && req.value === 'bypass') return { error: 'Full access can be turned on only at the computer.' };
      return { ok: true };
    },
    permGate: { answer: (id, payload) => { answered.push([id, payload]); return { ok: true }; } },
  });
  link.start();
  t.after(() => link.stop());
  await until(() => link.status().connected);

  // The phone: secret from the pairing link, frames through the relay.
  const st = pl.readState();
  const room = await e2e.deriveRoom(st.secret);
  const phone = new WebSocket(`ws://127.0.0.1:${server.address().port}/v1/relay?room=${st.roomId}&role=phone&auth=${room.auth}`);
  const inbox = [];
  let openChain = Promise.resolve(); // as the phone page does (F45): frames opened in the order they came
  phone.on('message', (d) => { const s = String(d); if (s.startsWith('{"t":"peer"')) return; openChain = openChain.then(() => e2e.open(room.key, s)).then((m) => { if (m) inbox.push(m); }); });
  await new Promise((r) => phone.on('open', r));
  t.after(() => phone.close());
  await until(() => link.status().phones === 1);
  const ask = async (id, op, extra = {}) => { phone.send(await e2e.seal(room.key, { id, op, ...extra })); return until(() => inbox.find((m) => m.re === id)); };

  assert.equal((await ask('1', 'hello')).result.version, '9.9.9');
  const list = await ask('2', 'list');
  assert.deepEqual(list.result.map((c) => c.title), ['Fix the login']);
  const sent = await ask('3', 'send', { convId: 'c1', text: 'run the tests' });
  assert.equal(sent.ok, true);
  assert.deepEqual(asked.find((r) => r.op === 'send'), { op: 'send', convId: 'c1', text: 'run the tests', newChat: false, model: '', cwd: '' });
  // A new chat from the phone (the eval driver uses it too).
  assert.equal((await ask('3b', 'send', { newChat: true, text: 'start fresh', model: 'opus 5.5', cwd: '/Users/x/shop' })).ok, true);
  assert.deepEqual(asked.filter((r) => r.op === 'send')[1], { op: 'send', convId: null, text: 'start fresh', newChat: true, model: 'opus 5.5', cwd: '/Users/x/shop' });

  // Item 9b: the composer's settings from the phone; the window's refusal reaches the phone as an error.
  const stt = await ask('3c', 'state', { convId: 'c1' });
  assert.deepEqual(stt.result, { mode: 'auto', swarm: false });
  assert.equal((await ask('3d', 'set', { convId: 'c1', field: 'swarm', value: true })).ok, true);
  assert.deepEqual(asked.find((r) => r.op === 'set' && r.field === 'swarm').value, true);
  const refused = await ask('3e', 'set', { convId: 'c1', field: 'permissions', value: 'bypass' });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /only at the computer/);

  // Live events from the desktop run reach the phone (deltas batched).
  link.forward('c1', { type: 'delta', text: 'All ' });
  link.forward('c1', { type: 'delta', text: 'green.' });
  link.forward('c1', { type: 'tool', id: 'call-1', name: 'Bash', args: { command: 'npm test' } });
  link.forward('c1', { type: 'permission', id: 'perm-1', tool: 'Bash', summary: 'rm -rf build' });
  // Item 82 F41: an Antigravity command names itself; a declined call reaches the phone as failed.
  link.forward('c1', { type: 'tool', id: 'call-2', name: 'run_command', args: { CommandLine: 'ls -la' } });
  link.forward('c1', { type: 'toolResult', id: 'call-2', name: 'run_command', result: 'ok' });
  link.forward('c1', { type: 'tool', id: 'call-3', name: 'Write', args: { file_path: '/p/a.txt', content: 'hi' } });
  link.forward('c1', { type: 'toolResult', id: 'call-3', name: 'Write', isError: true, result: 'The user declined Write' });
  // Item 82 F45 (4 Dec 09:46, this test): two events could reach the phone in either order.
  for (let i = 0; i < 30; i++) link.forward('c1', { type: 'tool', id: `burst-${i}`, name: 'Read', args: { file_path: `/p/${i}.txt` } });
  link.forward('c1', { type: 'done' });
  await until(() => inbox.some((m) => m.ev === 'done'));
  const deltas = inbox.filter((m) => m.ev === 'delta').map((m) => m.text).join('');
  assert.equal(deltas, 'All green.');
  assert.ok(inbox.filter((m) => m.ev === 'delta').length <= 2, 'deltas are batched');
  assert.deepEqual(inbox.find((m) => m.ev === 'tool'), { ...inbox.find((m) => m.ev === 'tool'), name: 'Bash', arg: 'npm test', convId: 'c1', id: 'call-1' });
  assert.equal(inbox.find((m) => m.ev === 'permission').permId, 'perm-1');
  assert.equal(inbox.find((m) => m.ev === 'tool' && m.id === 'call-2').arg, 'ls -la');
  assert.equal(inbox.find((m) => m.ev === 'tool' && m.id === 'call-3').arg, '/p/a.txt');
  assert.deepEqual(inbox.filter((m) => m.ev === 'toolFailed').map((m) => [m.convId, m.id]), [['c1', 'call-3']], 'only the failed call');
  assert.deepEqual(inbox.filter((m) => m.ev === 'tool').map((m) => m.id), ['call-1', 'call-2', 'call-3', ...Array.from({ length: 30 }, (_, i) => `burst-${i}`)], 'in the order they happened');
  assert.ok(inbox.findIndex((m) => m.ev === 'toolFailed') > inbox.findIndex((m) => m.id === 'call-3' && m.ev === 'tool'), 'a failure after its call');
  assert.equal(inbox[inbox.length - 1].ev, 'done', 'done comes last');

  const perm = await ask('4', 'permission', { permId: 'perm-1', allow: true });
  assert.equal(perm.ok, true);
  assert.deepEqual(answered[0], ['perm-1', { allow: true, scope: 'once' }]);

  // Hand test of item 82, 4 Dec 05:59: a question answered at the computer stayed on the phone page
  // with a live Allow button. The computer now says when a question closes, so phones drop the card.
  link.forward('c1', { type: 'permissionCleared', id: 'perm-2', reason: 'denied' });
  await until(() => inbox.some((m) => m.ev === 'permissionCleared'));
  const cleared = inbox.find((m) => m.ev === 'permissionCleared');
  assert.equal(cleared.convId, 'c1');
  assert.equal(cleared.permId, 'perm-2');

  // Hand test of item 82, 4 Dec 06:52: a message typed on the computer reaches the phone when its turn
  // starts. A Swarm worker's own words and end stay off the phone (its 'done' ended the turn there);
  // a worker's question still goes.
  const before = inbox.length;
  link.forward('c1', { type: 'turnStart', messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: 'earlier' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: [{ type: 'text', text: 'count to 40' }, { type: 'image_url', image_url: { url: 'data:' } }] }] });
  link.forward('c1', { type: 'delta', text: 'worker words', subagent: 'api', agentId: 'w1' });
  link.forward('c1', { type: 'tool', id: 'w-call', name: 'Bash', args: { command: 'ls' }, subagent: 'api' });
  link.forward('c1', { type: 'done', subagent: 'api', agentId: 'w1' });
  link.forward('c1', { type: 'permission', id: 'perm-3', tool: 'Bash', summary: 'ls', subagent: 'api' });
  link.forward('c1', { type: 'error', message: 'end marker' });
  await until(() => inbox.some((m) => m.ev === 'error' && m.message === 'end marker'));
  await new Promise((r) => setTimeout(r, 400)); // past the delta batch
  const later = inbox.slice(before);
  assert.deepEqual(later.map((m) => m.ev), ['user', 'permission', 'error']);
  assert.deepEqual([later[0].convId, later[0].text], ['c1', 'count to 40']);

  // Item 82 F50 (hand test 4 Dec, 15:51): a run ends with 'done' and then 'complete'; both reached the
  // phone as the turn's end (two requests for the chat, two "Akron finished" in the phone app's
  // background). One end per turn; the next turn's start makes room for its own.
  const b2 = inbox.length;
  link.forward('c1', { type: 'turnStart', text: 'Reply with one word: Porto' });
  link.forward('c1', { type: 'delta', text: 'Porto' });
  link.forward('c1', { type: 'done' });
  link.forward('c1', { type: 'complete', messages: [] });
  link.forward('c1', { type: 'turnStart', text: 'again' });
  link.forward('c1', { type: 'complete', messages: [] });
  link.forward('c1', { type: 'cancelled' });
  link.forward('c1', { type: 'error', message: 'end marker 2' });
  await until(() => inbox.some((m) => m.ev === 'error' && m.message === 'end marker 2'));
  assert.deepEqual(inbox.slice(b2).map((m) => m.ev), ['user', 'delta', 'done', 'user', 'done', 'error']);
});

test('item 82 F50: a turn\'s start clears its end mark even while no phone is connected', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'phone-link.js'), 'utf8');
  // (Roadmap Phase 8: the push marks are cleared and asked for there too, also before the no-phone return.)
  assert.match(src, /function forward\(convId, evt\) \{\n {4}if \(evt && evt\.type === 'turnStart' && convId\) \{ turnEnded\.delete\(convId\); pushedEnd\.delete\(convId\); \}\n {4}if \(evt && convId\) pushFor\(convId, evt\);\n {4}if \(!connected \|\| phones < 1/);
  assert.match(src, /case 'done': case 'complete': case 'cancelled':\n.*\n {8}if \(turnEnded\.has\(convId\)\) return;\n {8}turnEnded\.add\(convId\);/);
  // main.js tells the link of every run's start before any of the run's events.
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const sendAt = main.indexOf('try { phoneLink.forward(convId, evt); } catch (_) {}');
  const startAt = main.indexOf("try { phoneLink.forward(convId, { type: 'turnStart', messages }); } catch (_) {}");
  assert.ok(sendAt > 0 && startAt > sendAt && startAt - sendAt < 800, 'the start is sent right after the run\'s send is made');
});

test('the computer tells phones the message that started a turn; the page draws it once', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /try \{ phoneLink\.forward\(convId, \{ type: 'turnStart', messages \}\); \} catch \(_\) \{\}/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'remote.js'), 'utf8');
  assert.match(src, /if \(e\.ev === 'user'\) \{/);
  assert.match(src, /state\.ownSend = \{ text, at: Date\.now\(\) \};/, "the phone's own message is not drawn twice");
  assert.ok(src.indexOf("if (e.ev === 'user')") < src.indexOf("if (e.ev === 'delta')"), 'the question comes before its answer');
});

test('the phone page drops a question that closed elsewhere, and on its turn\'s end', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'mobile', 'web', 'remote.js'), 'utf8');
  assert.match(src, /if \(e\.ev === 'permissionCleared'\) \{ dropPerm\(e\.permId\); relist\(\); return; \}/, 'item 95 F6: the chat list is drawn again too');
  assert.match(src, /if \(e\.ev === 'done'\) for \(const p of \[\.\.\.state\.perms\.values\(\)\]\) if \(p\.convId === e\.convId\) dropPerm\(p\.permId\);/);
  // Hunt 43: one shared rule (GONE_RE, tested in hunt43-phone-page) for both cards.
  assert.match(src, /if \(GONE_RE\.test\(e\.message \|\| ''\)\) \{ dropPerm\(p\.permId\);/, 'an answer that came too late removes the card instead of re-enabling it');
});

test('the phone page shows one row per tool call, and the message box keeps its room while a turn runs', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'remote.js'), 'utf8');
  assert.match(src, /else if \(e\.ev === 'tool'\) \{ liveTool\(e\);/, 'a live tool event goes through liveTool');
  assert.match(src, /t\.dataset\.call === e\.id/, 'the second announcement of a call fills its row in');
  const css = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'remote.css'), 'utf8');
  assert.match(css, /\.composer\.running \.send, \.composer\.running \.stop \{ width: 44px;[^}]*font-size: 0;/);
});

test('the relay refuses a wrong proof, a phone opening a room, and a sixth phone', { skip: privatePart('website/app/relay.js') }, async (t) => {
  const { createRelay } = await import(relayUrl);
  const server = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const relay = createRelay({ limits: { maxPhones: 1 } });
  relay.attachTo(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { relay.close(); server.close(); });
  const base = `ws://127.0.0.1:${server.address().port}/v1/relay`;
  const room = 'ab'.repeat(16); const auth = 'cd'.repeat(32);
  const status = (url) => new Promise((resolve) => { const w = new WebSocket(url); w.on('open', () => resolve({ w, code: 101 })); w.on('unexpected-response', (q, res) => resolve({ code: res.statusCode })); w.on('error', () => {}); });
  assert.equal((await status(`${base}?room=${room}&role=phone&auth=${auth}`)).code, 404, 'a phone cannot open a room');
  const host = await status(`${base}?room=${room}&role=host&auth=${auth}`);
  assert.equal(host.code, 101);
  t.after(() => host.w.close());
  assert.equal((await status(`${base}?room=${room}&role=phone&auth=${'ef'.repeat(32)}`)).code, 403, 'wrong proof');
  const p1 = await status(`${base}?room=${room}&role=phone&auth=${auth}`);
  assert.equal(p1.code, 101);
  t.after(() => p1.w.close());
  await wait(50);
  assert.equal((await status(`${base}?room=${room}&role=phone&auth=${auth}`)).code, 429, 'phone limit');
  assert.equal((await status(`${base}?room=nothex&role=host&auth=${auth}`)).code, 400);
});

test('the phone app references its files by content hash (Cloudflare caches them for hours)', () => {
  const crypto = require('node:crypto');
  const dir = path.join(__dirname, '..', 'mobile', 'web');
  const h = (f) => crypto.createHash('md5').update(fs.readFileSync(path.join(dir, f))).digest('hex').slice(0, 10);
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.ok(html.includes(`/remote/remote.css?v=${h('remote.css')}"`), 'run node mobile/scripts/version-web.mjs');
  assert.ok(html.includes(`/remote/remote.js?v=${h('remote.js')}"`), 'run node mobile/scripts/version-web.mjs');
  assert.ok(fs.readFileSync(path.join(dir, 'remote.js'), 'utf8').includes(`from './e2e.js?v=${h('e2e.js')}'`));
  assert.ok(fs.readFileSync(path.join(dir, 'remote.js'), 'utf8').includes(`from './signin.js?v=${h('signin.js')}'`), 'run node mobile/scripts/version-web.mjs');
});

test('the new chat sheet puts the message first, folds the models away, and shows home as ~', () => {
  const fs = require('node:fs'); const path = require('node:path'); const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'remote.js'), 'utf8');
  const sheet = src.slice(src.indexOf('async function openNewChat()'), src.indexOf("// ---------- the computer's Settings"));
  assert.ok(sheet.indexOf("section(body, 'Message')") < sheet.indexOf("section(body, 'Model (optional)')"), 'message and Start come before the models');
  assert.match(sheet, /document\.createElement\('details'\)/, 'the model list is folded');
  assert.match(sheet, /b\.textContent = homeShort\(d\)/);
  const fn = src.slice(src.indexOf('function homeShort'), src.indexOf('function section('));
  const homeShort = vm.runInNewContext(`(${fn.replace(/^function homeShort/, 'function')})`);
  assert.strictEqual(homeShort('/Users/ana/Akron Bot/pip'), '~/Akron Bot/pip');
  assert.strictEqual(homeShort('/home/ana/code'), '~/code');
  assert.strictEqual(homeShort('C:\\Users\\ana\\code'), '~\\code');
  assert.strictEqual(homeShort('/opt/work'), '/opt/work');
});


test('Enter sends from a computer browser; on a touch phone Return adds a line', () => {
  const fs = require('node:fs'); const path = require('node:path'); const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'remote.js'), 'utf8');
  const fn = src.slice(src.indexOf('function enterSends'), src.indexOf("$('input').addEventListener('keydown'"));
  const make = (fine) => vm.runInNewContext(`(${fn.trim().replace(/^function enterSends/, 'function')})`, { window: { matchMedia: () => ({ matches: fine }) } });
  const key = (o) => ({ key: 'Enter', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, isComposing: false, keyCode: 13, ...o });
  assert.strictEqual(make(true)(key({})), true, 'mouse and keyboard: Enter sends');
  assert.strictEqual(make(true)(key({ shiftKey: true })), false, 'Shift+Enter adds a line');
  assert.strictEqual(make(true)(key({ isComposing: true })), false, 'an input method still choosing');
  assert.strictEqual(make(true)(key({ keyCode: 229 })), false);
  assert.strictEqual(make(true)(key({ key: 'a' })), false);
  assert.strictEqual(make(false)(key({})), false, 'touch phone: Return adds a line');
  assert.match(src, /\$\('input'\)\.addEventListener\('keydown', \(ev\) => \{ if \(enterSends\(ev\)\) \{ ev\.preventDefault\(\); \$\('sendBtn'\)\.click\(\); \} \}\)/);
  assert.match(src, /ta\.addEventListener\('keydown', \(ev\) => \{ if \(enterSends\(ev\)\) \{ ev\.preventDefault\(\); go\.click\(\); \} \}\)/, 'the new chat sheet too');
});

test('item 82 F36: on a computer the Remote page is a centred column, its menu and sheet inside it', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const css = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'remote.css'), 'utf8');
  const wide = css.slice(css.indexOf('@media (min-width: 800px)'));
  assert.ok(wide.length > 30, 'a wide-screen rule');
  assert.match(wide, /\.bar, main, \.composer \{ padding-left: calc\(\(100% - 760px\) \/ 2\); padding-right: calc\(\(100% - 760px\) \/ 2\); \}/);
  assert.match(wide, /\.menu-pop \{ right: calc\(\(100% - 760px\) \/ 2\); \}/, 'the menu opens under its button');
  assert.match(wide, /\.sheet \{ left: calc\(\(100% - 760px\) \/ 2\); right: calc\(\(100% - 760px\) \/ 2\);/);
});

test('item 82 F37: an approval\'s description names the file for Claude Code\'s file_path too', () => {
  const fs = require('node:fs'); const path = require('node:path'); const vm = require('node:vm');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const start = src.indexOf('function summarizeTool(name, args = {}) {');
  const body = src.slice(start, src.indexOf('\n}\n', start) + 2);
  const summarizeTool = vm.runInNewContext(`(${body})`);
  assert.strictEqual(summarizeTool('Write', { file_path: '/w/deny-test.txt', content: 'hello' }), 'Write /w/deny-test.txt');
  assert.strictEqual(summarizeTool('Edit', { file_path: '/w/a.js' }), 'Edit /w/a.js');
  assert.strictEqual(summarizeTool('mcp__workspace__write_file', { path: 'b.txt' }), 'Write b.txt');
  assert.strictEqual(summarizeTool('Bash', { command: 'ls' }), 'ls');
  assert.ok(!/undefined/.test(summarizeTool('Write', {})), 'never "undefined"');
});

test('item 82 F41: a declined or failed call reads so on the phone, as on the computer', () => {
  const root = path.join(__dirname, '..');
  const js = fs.readFileSync(path.join(root, 'mobile', 'web', 'remote.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'mobile', 'web', 'remote.css'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'src', 'App.jsx'), 'utf8');
  // The saved chat sends each call's failed state and its argument by the shared helper.
  assert.match(app, /tools: Array\.isArray\(m\.tools\) \? m\.tools\.filter\(\(t\) => !\/\^subagenthandback\$\/i\.test\(String\(\(t && t\.name\) \|\| ''\)\)\)\.slice\(-20\)\.map\(\(t\) => \(\{ name: String\(\(t && t\.name\) \|\| 'tool'\), arg: toolArgText\(t && t\.args, 120\), \.\.\.\(t && \(t\.isError \|\| t\.status === 'error'\) \? \{ failed: true, \.\.\.\(declinedResult\(t\.result \|\| t\.error\) \? \{ declined: true \} : \{\}\) \} : \{\}\) \}\)\)/, 'a saved call keeps status \"error\"; a live result says isError');
  assert.match(js, /box\.appendChild\(toolRow\(tl\.name, tl\.arg, '', tl\.failed, tl\.declined\)\)/);
  assert.match(js, /else if \(e\.ev === 'toolFailed'\) failTool\(e\.id, e\.declined\);/);
  assert.match(css, /\.tool\.failed \.x \{ color: var\(--warn\)/);
  // The row words, run in a small stand-in for the page.
  const start = js.indexOf('const NOT_DONE');
  const end = js.indexOf('function failTool');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fake = { createElement: () => ({ dataset: {}, className: '', innerHTML: '' }) };
  const make = new Function('document', 'esc', js.slice(start, end) + '; return { toolRow, toolLabel };');
  const { toolRow } = make(fake, esc);
  assert.equal(toolRow('Write', '/p/a.txt', 'c', true).innerHTML, '<span class="x" aria-hidden="true">✗</span> <b>Not written</b> /p/a.txt');
  assert.equal(toolRow('Edit', '/p/a.txt', 'c', true).innerHTML, '<span class="x" aria-hidden="true">✗</span> <b>Not edited</b> /p/a.txt');
  assert.equal(toolRow('Bash', 'npm test', 'c', true).innerHTML, '<span class="x" aria-hidden="true">✗</span> <b>Bash failed</b> npm test');
  assert.equal(toolRow('Write', '/p/a.txt', 'c', false).innerHTML, '<b>Write</b> /p/a.txt');
  assert.equal(toolRow('Write', '/p/a.txt', 'c', true).className, 'tool failed');
});

test('item 82 F42: a declined command reads "Not run" on the phone and the computer; one that ran and failed does not', async () => {
  const root = path.join(__dirname, '..');
  const { pathToFileURL } = require('node:url');
  const at = await import(pathToFileURL(path.join(root, 'src', 'utils', 'agentTerminals.js')).href);
  assert.equal(at.declinedResult('The user declined Bash in Akron. Do not retry it unless they ask.'), true);
  assert.equal(at.declinedResult("The user doesn't want to proceed with this tool use. The tool use was rejected"), true);
  assert.equal(at.declinedResult('ls: /private/x: Permission denied'), false, 'an OS refusal means the command ran');
  assert.equal(at.declinedResult('exit 1\nnpm ERR! Test failed.'), false);
  // The phone's live event carries the same check.
  const pl = fs.readFileSync(path.join(root, 'electron', 'phone-link.js'), 'utf8');
  const re = new Function(pl.match(/const DECLINED_RE = (\/.*\/i);/)[0] + '; return DECLINED_RE;')();
  for (const t of ['The user declined Write in Akron.', 'ls: x: Permission denied', "doesn't want to proceed"]) assert.equal(re.test(t), at.declinedResult(t), t);
  assert.match(pl, /sendToPhones\(\{ ev: 'toolFailed', convId, id: String\(evt\.id\)\.slice\(0, 80\), \.\.\.\(DECLINED_RE\.test\(String\(evt\.result \|\| ''\)\.slice\(0, 600\)\) \? \{ declined: true \} : \{\}\) \}\)/);
  // The phone's row words.
  const js = fs.readFileSync(path.join(root, 'mobile', 'web', 'remote.js'), 'utf8');
  const start = js.indexOf('const NOT_DONE');
  const end = js.indexOf('function failTool');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fake = { createElement: () => ({ dataset: {}, className: '', innerHTML: '' }) };
  const { toolRow } = new Function('document', 'esc', js.slice(start, end) + '; return { toolRow, toolLabel };')(fake, esc);
  assert.equal(toolRow('Bash', 'date > phone-deny.txt', 'c', true, true).innerHTML, '<span class="x" aria-hidden="true">✗</span> <b>Not run</b> date &gt; phone-deny.txt');
  assert.equal(toolRow('run_command', 'npm test', 'c', true, true).innerHTML, '<span class="x" aria-hidden="true">✗</span> <b>Not run</b> npm test');
  assert.equal(toolRow('Bash', 'npm test', 'c', true, false).innerHTML, '<span class="x" aria-hidden="true">✗</span> <b>Bash failed</b> npm test', 'ran and failed');
  assert.equal(toolRow('Write', '/p/a.txt', 'c', true, true).innerHTML, '<span class="x" aria-hidden="true">✗</span> <b>Not written</b> /p/a.txt');
  assert.equal(toolRow('WebFetch', 'https://x', 'c', true, true).innerHTML, '<span class="x" aria-hidden="true">✗</span> <b>WebFetch declined</b> https://x');
});

test('item 82 F43: an answer you stopped says so, on the computer and the phone', async () => {
  const root = path.join(__dirname, '..');
  const { pathToFileURL } = require('node:url');
  const sr = await import(pathToFileURL(path.join(root, 'src', 'hooks', 'useSessionRuns.js')).href).catch(() => null);
  const runs = fs.readFileSync(path.join(root, 'src', 'hooks', 'useSessionRuns.js'), 'utf8');
  assert.match(runs, /export function buildCommittedAssistantMessage\(run, errorText = '', opts = \{\}\) \{/);
  assert.match(runs, /stopped: \(opts && opts\.stopped\) \? true : undefined,/);
  assert.match(runs, /const msg = buildCommittedAssistantMessage\(committedRun, errorText, opts\);/);
  if (sr && sr.buildCommittedAssistantMessage) {
    const run = { live: { content: '1. Mountains rise…\n15. Ancient r', tools: [] }, startedAt: Date.now() - 4000 };
    assert.equal(sr.buildCommittedAssistantMessage(run, '', { stopped: true }).stopped, true);
    assert.equal(sr.buildCommittedAssistantMessage(run).stopped, undefined, 'a finished answer has no mark');
  }
  const app = fs.readFileSync(path.join(root, 'src', 'App.jsx'), 'utf8');
  assert.match(app, /commitSessionLive\(cid, run\.runId, '', \{ stopped: true \}\);/, 'Stop (the computer or the phone) marks it');
  // Item 88: a narrow chat shortens it to "Stopped"; the full words stay in the tooltip.
  assert.match(app, /<span className="response-stopped" title="Stopped by you">Stopped<span className="rmeta-long"> by you<\/span><\/span>/);
  assert.match(app, /\.\.\.\(m\.stopped \? \{ stopped: true \} : \{\}\) \} : \{\}\)/, 'the phone is told');
  const js = fs.readFileSync(path.join(root, 'mobile', 'web', 'remote.js'), 'utf8');
  assert.match(js, /\+ \(m\.stopped \? ' · stopped by you' : ''\)/);
});

test('item 82 F44: a phone page left open offers the newer page and comes back to the open chat', () => {
  const root = path.join(__dirname, '..');
  const dir = path.join(root, 'mobile', 'web');
  const js = fs.readFileSync(path.join(dir, 'remote.js'), 'utf8');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  // The bar sits in the sticky header, hidden until a newer page is served.
  assert.match(html, /<div id="updateBar" class="update-bar" role="status" hidden><span>Akron Remote has an update\.<\/span><button type="button" id="updateReload">Reload<\/button><\/div>\n<\/header>/);
  // It asks the site on a return to the page (at most every 5 minutes) and every half hour.
  assert.match(js, /document\.addEventListener\('visibilitychange', \(\) => \{ if \(document\.visibilityState === 'visible'\) checkPageVersion\(\); \}\);/);
  assert.match(js, /setInterval\(checkPageVersion, 30 \* 60000\);/);
  assert.match(js, /async function onHostUp\(\) \{\n  checkPageVersion\(\);/, 'and when the computer comes back online');
  assert.match(js, /if \(!LOADED_VER \|\| Date\.now\(\) - verAskedAt < 5 \* 60000\) return;/);
  assert.match(js, /fetch\('\/remote\/', \{ cache: 'no-cache', credentials: 'same-origin' \}\)/);
  // It compares the style and script stamps version-remote.mjs writes into index.html.
  const fn = js.match(/const pageStamps = \(html\) => [^\n]+;/)[0];
  const pageStamps = new Function(`${fn}; return pageStamps;`)();
  const stamps = pageStamps(html).split(' ');
  assert.equal(stamps.length, 2, 'remote.css and remote.js');
  assert.ok(stamps.every((s) => /\?v=[0-9a-f]{10}$/.test(s)));
  assert.notEqual(pageStamps(html.replace(/remote\.css\?v=[0-9a-f]+/, 'remote.css?v=0123456789')), pageStamps(html), 'a style-only change counts');
  assert.match(js, /const LOADED_VER = pageStamps\(document\.head\.innerHTML\);/);
  assert.match(js, /if \(served && served !== LOADED_VER\) \$\('updateBar'\)\.hidden = false;/);
  assert.equal(pageStamps('<link rel="stylesheet" href="remote.css">\n<script type="module" src="remote.js"></script>'), '', 'the phone app copy has none, so it never asks');
  // Reload comes back to the chat that was open.
  assert.match(js, /sessionStorage\.setItem\('akron-remote-reopen', state\.convId\)/);
  assert.match(js, /reopen = sessionStorage\.getItem\('akron-remote-reopen'\); sessionStorage\.removeItem\('akron-remote-reopen'\);/);
  assert.match(js, /if \(reopen\) openChat\(reopen\);\n  else if \(state\.view === 'chat' && state\.convId\) openChat\(state\.convId\);/);
});

test('item 82 F45: frames are sealed, sent and opened one after another on both sides', () => {
  const root = path.join(__dirname, '..');
  const link = fs.readFileSync(path.join(root, 'electron', 'phone-link.js'), 'utf8');
  // Hunt 43: one request may become several frames (a big delta split to fit the relay); each is still sealed and sent in line.
  assert.match(link, /const p = sendChain\.then\(async \(\) => \{\n      try \{\n        let sent = false;\n        for \(const piece of fitForPhone\(obj\)\) \{\n          const frame = await seal\(key, piece\);\n          if \(!ws \|\| !connected\) return false;/);
  assert.match(link, /ws\.send\(frame\); sent = true;\n        \}\n        return sent;\n      \} catch \(_\) \{ return false; \}\n    \}\);\n    sendChain = p;/);
  assert.match(link, /openChain = openChain\.then\(\(\) => open\(key, text, \{ guard \}\)\)\.then\(\(msg\) => \{ if \(msg && msg\.id && msg\.op\) handle\(msg\); \}, \(\) => \{\}\);/, 'a long request does not hold up the next one: only the opening is in line');
  const js = fs.readFileSync(path.join(root, 'mobile', 'web', 'remote.js'), 'utf8');
  assert.match(js, /openChain = openChain\.then\(\(\) => open\(state\.key, text, \{ guard \}\)\)\.then\(\(msg\) => \{/);
  assert.doesNotMatch(js, /ws\.onmessage = async/);
});
