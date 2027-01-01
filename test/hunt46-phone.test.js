'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 46: Akron Remote (phone page, app and the desktop's phone link).
//   1. approvals and questions asked while no phone was connected were lost: perm-gate lists what waits,
//      phone-link answers a 'pending' request, the page asks on connect and on opening a chat (matched by id)
//   2. a #r=&k= link replaced a kept pairing silently, and a damaged one before it was checked
//   3. the sign-in code was made from the first computer key, the answer opened with the latest one
//   5. the app's own notices showed the command and the chat title on the lock screen
//   6. invite.js sent the relay auth in the URL
//   7. a message over 4000 characters showed twice (the computer cuts it, the page compared it whole)
//   8. a message sent again after a timeout ran twice
//   9. review, Swarm limits and the approvals alert could be loosened from the phone without the owner
//  10. a link with both #r= and &i= was taken as an invite and then kept the lasting pairing
//  11. the app's page had no CSP; Android backed up its data
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const REMOTE = read('mobile', 'web', 'remote.js');
/** A top-level function of remote.js, up to its closing brace at column 0. */
function fnSource(name) {
  const at = REMOTE.search(new RegExp(`^(?:export )?(?:async )?function ${name}\\(`, 'm'));
  assert.ok(at >= 0, `${name} is in remote.js`);
  return REMOTE.slice(at, REMOTE.indexOf('\n}\n', at) + 2).replace(/^export /, '');
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(10); } throw new Error('timed out'); }
async function phoneRig(opts = {}) {
  const pl = require('../electron/phone-link');
  const s = pl.newPairing(false);
  const room = await pl.deriveRoom(s.secret);
  const sockets = []; const out = []; const renderer = [];
  const link = pl.createPhoneLink({
    wsFactory: () => { const h = {}; const ws = { readyState: 1, on: (e, fn) => { h[e] = fn; }, send: (m) => { if (!String(m).startsWith('{"t"')) out.push(m); }, close() {}, h }; sockets.push(ws); return ws; },
    requestRenderer: async (req) => { renderer.push(req); return { ok: true }; },
    ...opts,
  });
  link.start();
  await until(() => sockets.length);
  sockets[0].h.open();
  let n = 100;
  const phonesUp = (k) => sockets[0].h.message(`{"t":"peer","phones":${k}}`);
  const phone = async (msg) => { sockets[0].h.message(await pl.seal(room.key, { id: ++n, ...msg })); return n; };
  const reply = async (id) => until(async () => (await Promise.all(out.map((f) => pl.open(room.key, f)))).find((m) => m && m.re === id));
  return { link, renderer, phonesUp, call: async (msg) => reply(await phone(msg)) };
}
const noConfig = { protectedConfigTargets: () => [], suggestSafeAllowRule: () => null, savePermissionRule: () => ({ ok: true }) };

test('1: perm-gate lists the asks that wait (read-only), never a protected config write', async () => {
  const { createPermissionGate } = require('../electron/perm-gate');
  let boxAsked = 0;
  const gate = createPermissionGate({
    ...noConfig,
    protectedConfigTargets: (tool, args) => (args && args.file_path === '/x/.zshrc' ? [{ abs: '/x/.zshrc', reason: 'runs later' }] : []),
    confirmConfigWrite: async () => { boxAsked += 1; return false; },
  });
  const events = [];
  const a = gate.prompt({ convId: 'c1', toolName: 'Bash', args: { command: 'ls' }, summary: 'ls', emit: (e) => events.push(e) });
  gate.prompt({ convId: 'c2', toolName: 'Write', args: { file_path: '/tmp/a' }, summary: 'Write /tmp/a', emit: () => {} });
  const cfg = gate.prompt({ convId: 'c1', toolName: 'Write', args: { file_path: '/x/.zshrc', content: 'x' }, emit: () => {} });
  await cfg; // asked in the native box only
  assert.equal(boxAsked, 1);
  const all = gate.listPending();
  assert.equal(all.length, 2, 'the protected config write is never listed');
  const id = events[0].id;
  assert.deepEqual(all.find((p) => p.id === id), { id, convId: 'c1', tool: 'Bash', summary: 'ls', kind: 'permission' });
  assert.deepEqual(gate.listPending('c2').map((p) => p.tool), ['Write']);
  all[0].summary = 'changed'; // a copy: the gate's entry is not touched
  assert.equal(gate.listPending('c1')[0].summary, 'ls');
  gate.answer(id, { allow: false });
  await a;
  assert.deepEqual(gate.listPending('c1'), []);
});

test('1: a phone that joins later gets the approvals and questions that wait; a stale id is refused as gone', async () => {
  const { createPermissionGate } = require('../electron/perm-gate');
  const gate = createPermissionGate(noConfig);
  const answeredQ = [];
  const questionGate = { answer: (id, p) => { if (id !== 'q7') return { ok: false, error: 'question not found (cleared or aborted)' }; answeredQ.push(p); return { ok: true }; } };
  const r = await phoneRig({ permGate: gate, questionGate });
  try {
    // Asked while no phone is connected: the live events go nowhere.
    let permId = null;
    const asked = gate.prompt({ convId: 'c1', toolName: 'Bash', args: { command: 'npm test' }, summary: 'npm test', emit: (e) => { permId = e.id; r.link.forward('c1', e); } });
    r.link.forward('c1', { type: 'question', id: 'q7', questions: [{ question: 'Which resin?', options: [{ label: 'Epoxy' }] }] });
    r.link.forward('c2', { type: 'question', id: 'q8', questions: [{ question: 'Gone soon?' }] });
    r.link.forward('c2', { type: 'questionCleared', id: 'q8' });
    r.phonesUp(1);
    const all = await r.call({ op: 'pending' });
    assert.equal(all.ok, true);
    assert.deepEqual(all.result.permissions, [{ permId, convId: 'c1', tool: 'Bash', summary: 'npm test' }]);
    assert.deepEqual(all.result.questions.map((q) => [q.qId, q.convId, q.questions[0].question]), [['q7', 'c1', 'Which resin?']], 'a cleared question is not listed');
    assert.deepEqual((await r.call({ op: 'pending', convId: 'c9' })).result, { permissions: [], questions: [] });
    // A stale or made-up id: refused with the gate's own words (the page drops the card on them).
    const stale = await r.call({ op: 'permission', permId: 'p-made-up-1', allow: true });
    assert.equal(stale.ok, false);
    const GONE_RE = vm.runInNewContext(/export const GONE_RE = (\/.+\/i);/.exec(REMOTE)[1]);
    assert.match(stale.error, GONE_RE);
    // The listed one can be allowed from the phone (it saw the whole request).
    const ok = await r.call({ op: 'permission', permId, allow: true });
    assert.equal(ok.ok, true);
    assert.equal((await asked).allow, true);
    const again = await r.call({ op: 'permission', permId, allow: true });
    assert.equal(again.ok, false, 'answered once only');
    assert.match(again.error, GONE_RE);
    assert.equal((await r.call({ op: 'question', qId: 'q7', answers: { q0: 'Epoxy' } })).ok, true);
    assert.equal(answeredQ.length, 1);
  } finally { r.link.stop(); }
});

test('1: the page merges what waits by id, drops what the computer no longer has, and asks on connect and on open', () => {
  const inVm = vm.runInNewContext(`${fnSource('mergePending')}; mergePending`, { Map, Set, Array, String });
  const plain = (v) => JSON.parse(JSON.stringify(v)); // the vm's arrays are another realm's
  const mergePending = (...a) => plain(inVm(...a));
  const perms = new Map([['p-old', { convId: 'c1', permId: 'p-old' }], ['p-live', { convId: 'c1', permId: 'p-live' }], ['p-other', { convId: 'c2', permId: 'p-other' }]]);
  const asks = new Map();
  const r = { permissions: [{ permId: 'p-live', convId: 'c1', tool: 'Bash' }, { permId: 'p-new', convId: 'c1', tool: 'Write', summary: 'Write a' }, { permId: 7 }], questions: [{ qId: 'q1', convId: 'c1', questions: [{ question: 'Which?' }] }] };
  const { added, gone } = mergePending(perms, asks, r, 'c1');
  assert.deepEqual(added.map((e) => e.permId || e.qId), ['p-new', 'q1']);
  assert.deepEqual(gone, [{ ev: 'permission', id: 'p-old' }]);
  assert.ok(perms.has('p-other'), 'another chat\'s card is left alone when one chat was asked for');
  // A second answer with the same ids adds nothing (no duplicate cards).
  assert.deepEqual(mergePending(perms, asks, r, 'c1').added, []);
  // All chats: every card the answer does not have goes (the caller drops them; p-old was not dropped here).
  assert.deepEqual(mergePending(perms, asks, { permissions: [], questions: [] }).gone.map((g) => g.id).sort(), ['p-live', 'p-new', 'p-old', 'p-other', 'q1']);
  assert.match(fnSource('onHostUp'), /await syncPending\(\);/);
  assert.match(fnSource('openChat'), /if \(!afterTurn\) syncPending\(convId\);/);
  assert.match(fnSource('syncPending'), /request\('pending', convId \? \{ convId \} : \{\}\)/);
});

test('2/10: links are checked before they are kept; a kept pairing is replaced only after the owner says so', async () => {
  const pairingFromLink = vm.runInNewContext(`${fnSource('pairingFromLink')}; pairingFromLink`, { URLSearchParams, String, Date });
  const room = 'a'.repeat(32); const secret = 'k'.repeat(43); const inviteRoom = 'b'.repeat(32);
  assert.ok(pairingFromLink(`https://akroncode.dev/remote/#r=${room}&k=${secret}`));
  assert.equal(pairingFromLink(`https://akroncode.dev/remote/#r=${room}&k=${secret}&i=${inviteRoom}`), null, 'both: invalid');
  const inv = await import(pathToFileURL(path.join(ROOT, 'mobile', 'web', 'invite.js')).href);
  assert.ok(inv.inviteFromLink(`https://akroncode.dev/remote/#i=${inviteRoom}&k=${secret}`));
  assert.equal(inv.inviteFromLink(`https://akroncode.dev/remote/#i=${inviteRoom}&k=${secret}&r=${room}`), null, 'both: invalid');
  assert.equal(inv.inviteFromLink(`https://akroncode.dev/remote/#r=${room}&i=${inviteRoom}&k=${secret}`), null);

  const { deriveRoom } = await import(pathToFileURL(path.join(ROOT, 'mobile', 'web', 'e2e.js')).href);
  const pairingUsable = vm.runInNewContext(`${fnSource('pairingUsable')}; pairingUsable`, { deriveRoom });
  const good = Buffer.alloc(32, 7).toString('base64url');
  assert.equal(await pairingUsable({ roomId: room, secret: good }), true);
  assert.equal(await pairingUsable({ roomId: room, secret: 'k'.repeat(44) }), false, 'a 44-character secret that is not 32 bytes');
  assert.equal(await pairingUsable({ roomId: 'XYZ', secret: good }), false);

  const readPairing = fnSource('readPairing');
  assert.ok(readPairing.indexOf('pairingUsable(fromLink)') < readPairing.indexOf('storeSet(JSON.stringify(fromLink))'), 'checked before it is kept');
  assert.ok(readPairing.indexOf('mayReplacePairing(fromLink)') < readPairing.indexOf('storeSet(JSON.stringify(fromLink))'), 'asked before it replaces');
  const pairWith = fnSource('pairWith');
  assert.ok(pairWith.indexOf('pairingUsable(lasting)') < pairWith.indexOf('storeSet('));
  assert.ok(pairWith.indexOf('mayReplacePairing(lasting)') < pairWith.indexOf('pairingFromText(link)'), 'an invite is not spent before the owner says yes');
  assert.match(fnSource('mayReplacePairing'), /return askInPage\(REPLACE_PAIRING_Q, 'Pair'\);/);
  assert.match(REMOTE, /export const REPLACE_PAIRING_Q = 'Pair with a new computer\? The current pairing will be replaced\.';/);
  assert.match(REMOTE, /pairWith\(u, \{ confirmed: true \}\)/, 'the app\'s deep-link sheet already asked');
});

test('3: the sign-in answer is opened only with the computer key the code was made from', () => {
  const poll = fnSource('pollAsk');
  assert.match(poll, /ask\.desktopPub = v\.desktop_pub;[^\n]*\n\s*ask\.code = await sasCode\(ask\.pub, v\.desktop_pub\);/);
  assert.match(poll, /if \(ask\.desktopPub && v\.desktop_pub && v\.desktop_pub !== ask\.desktopPub\) \{ withdraw\(ask\); return endAsk\(/);
  assert.match(poll, /openSealed\(\{ kp: ask\.kp, webPub: ask\.pub, desktopPub: ask\.desktopPub,/);
  assert.doesNotMatch(poll, /desktopPub: v\.desktop_pub/);
});

test('5: the app\'s own notices say nothing from the chat', () => {
  const on = REMOTE.slice(REMOTE.indexOf('function onEvent'), REMOTE.indexOf('function toast'));
  const calls = on.match(/localNotify\([^\n]*\)/g);
  assert.equal(calls.length, 4); // one of them for a turn that failed
  for (const c of calls) {
    assert.match(c, /^localNotify\('Akron (needs your answer|finished|stopped)', '(Open Akron Remote to answer\.|A task finished|A task ended with an error)', \{ convId: e\.convId \}\)/, c);
  }
});

test('6: an invite sends the relay auth in the protocol header; a reconnect keeps it there (never ?auth= in the URL)', async () => {
  const inv = await import(pathToFileURL(path.join(ROOT, 'mobile', 'web', 'invite.js')).href);
  const made = [];
  class FakeWS { constructor(url, protocols) { made.push({ url, protocols }); this.sent = []; setTimeout(() => this.onclose && this.onclose(), 5); } send() {} close() {} }
  const parsed = { roomId: 'c'.repeat(32), secret: Buffer.alloc(32, 3).toString('base64url') };
  await assert.rejects(inv.redeemInvite(parsed, { WS: FakeWS, base: 'wss://relay.test' }), /run out/);
  assert.ok(made.length >= 1 && made.length <= 2, `one attempt plus at most one reconnect, got ${made.length}`);
  for (const m of made) {
    assert.doesNotMatch(m.url, /auth=/, 'the pairing secret never travels in the URL');
    assert.equal(m.protocols[0], 'akron-relay.v1');
    assert.match(m.protocols[1], /^auth\.[0-9a-f]{64}$/);
  }
  const src = fs.readFileSync(path.join(ROOT, 'mobile', 'web', 'invite.js'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*\/\//.test(l)).map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  assert.doesNotMatch(code, /[?&]auth=/, 'invite.js has no URL-auth fallback in code (comments may explain why)');
});

test('7: a long message the computer cut is still recognised as the one already shown', () => {
  const on = REMOTE.slice(REMOTE.indexOf('function onEvent'), REMOTE.indexOf('let toastTimer'));
  const at = on.indexOf('const USER_TEXT_MAX');
  const sameUserText = vm.runInNewContext(`${on.slice(at)}; sameUserText`);
  const long = 'x'.repeat(5000) + ' end';
  assert.equal(sameUserText(long, long.slice(0, 4000)), true);
  assert.equal(sameUserText('  ' + long, long.slice(0, 3998)), true, 'leading spaces and the cut');
  assert.equal(sameUserText('hello', 'hello '), true);
  assert.equal(sameUserText('hello', 'hello there'), false);
  assert.match(on, /const own = state\.ownSend && sameUserText\(state\.ownSend\.text, text\)/);
  assert.match(on, /sameUserText\(users\[users\.length - 1\]\.dataset\.text, text\)/);
  assert.match(read('electron', 'phone-link.js'), /sendToPhones\(\{ ev: 'user', convId, text: text\.slice\(0, 4000\) \}\)/, 'the cut the page matches');
});

test('8: a send retried with the same request id runs once; the retry gets the first answer', async () => {
  let release;
  const calls = [];
  const r = await phoneRig({
    requestRenderer: async (req) => {
      calls.push(req);
      if (req.text === 'slow') await new Promise((res) => { release = res; });
      if (req.text === 'fails') return { error: 'Akron is busy' };
      return { ok: true, convId: req.convId };
    },
  });
  try {
    r.phonesUp(1);
    const rid = 'SESSIONabc.s4';
    const first = r.call({ op: 'send', convId: 'c1', text: 'slow', rid });
    await until(() => calls.length === 1);
    const retry = r.call({ op: 'send', convId: 'c1', text: 'slow', rid }); // the phone timed out and sent it again
    await wait(50);
    assert.equal(calls.length, 1, 'not run a second time while the first still runs');
    release();
    const [a, b] = await Promise.all([first, retry]);
    assert.deepEqual([a.ok, b.ok], [true, true]);
    assert.deepEqual(b.result, a.result);
    assert.equal((await r.call({ op: 'send', convId: 'c1', text: 'slow', rid })).ok, true);
    assert.equal(calls.length, 1, 'a finished one is answered from memory too');
    // hunt 47: the same rid with another message is not swallowed (the key is the rid and what is sent)
    assert.equal((await r.call({ op: 'send', convId: 'c1', text: 'slow2', rid })).ok, true);
    assert.equal(calls.length, 2, 'a different message under a reused rid runs');
    // A failure is forgotten: the same id runs again.
    await r.call({ op: 'send', convId: 'c1', text: 'fails', rid: 'SESSIONabc.s5' });
    await r.call({ op: 'send', convId: 'c1', text: 'fails', rid: 'SESSIONabc.s5' });
    assert.equal(calls.filter((c) => c.text === 'fails').length, 2);
    // No id (an older page) or a malformed one: every send runs.
    await r.call({ op: 'send', convId: 'c1', text: 'plain' });
    await r.call({ op: 'send', convId: 'c1', text: 'plain', rid: 'bad id!' });
    assert.equal(calls.filter((c) => c.text === 'plain').length, 2);
  } finally { r.link.stop(); }
  // The page keeps one id per message until it went through.
  const sendRid = vm.runInNewContext(`${fnSource('sendRid')}; sendRid`, { state: { nextId: 1, sendTry: null }, SESSION_ID: 'S'.repeat(16), Date });
  const x = sendRid('c1', 'hi');
  assert.equal(sendRid('c1', 'hi'), x);
  assert.notEqual(sendRid('c1', 'other'), x);
  // hunt 47: the composer passes its own box, so typing in it again starts a new send (see hunt47-regress)
  assert.match(REMOTE, /await request\('send', \{ convId: state\.convId, text, rid: sendRid\(state\.convId, text, \$\('input'\)\) \}\);\n\s*state\.sendTry = null;/);
});

test('9: loosening review, Swarm limits or the approvals alert from the phone asks the owner', async () => {
  const asked = [];
  const r = await phoneRig({ confirmLoosen: async (lines) => { asked.push(lines.join('\n')); return false; } });
  try {
    r.phonesUp(1);
    for (const [settingId, value] of [['agents.review', false], ['notif.permissions', false], ['agents.swarmUsd', 0], ['agents.swarmTokens', 0], ['agents.swarmMinutes', 0], ['agents.swarmUsd', 500]]) {
      const res = await r.call({ op: 'setting', settingId, value });
      assert.equal(res.ok, false, `${settingId}=${value}`);
      assert.match(res.error, /did not allow/);
    }
    assert.equal(asked.length, 6);
    for (const [settingId, value] of [['agents.review', true], ['notif.permissions', true], ['notif.sound.permissions', 'Glass'], ['agents.swarmUsdx', 0]]) {
      assert.equal((await r.call({ op: 'setting', settingId, value })).ok, true, settingId);
    }
    assert.equal(asked.length, 6, 'turning a check back on is not asked');
  } finally { r.link.stop(); }
});

test('11: the app\'s page carries a CSP; Android does not back up the app\'s data', async () => {
  const build = await import(pathToFileURL(path.join(ROOT, 'mobile', 'scripts', 'build-www.mjs')).href);
  const html = build.rewriteIndex(read('mobile', 'web', 'index.html'));
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  assert.ok(m, 'a CSP meta');
  assert.ok(html.indexOf(m[0]) < html.indexOf('<script'), 'before any script');
  const csp = Object.fromEntries(m[1].split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.ok(csp['script-src'].includes("'self'"));
  assert.ok(!csp['script-src'].some((v) => /unsafe|\*|https:$/.test(v)), 'no inline or remote scripts');
  assert.deepEqual(csp['connect-src'].filter((v) => /^wss?:/.test(v)), ['wss://akroncode.dev'], 'only the relay the app uses');
  assert.match(read('mobile', 'src', 'native.js'), /relayOrigin: 'wss:\/\/akroncode\.dev'/, 'the relay the CSP names');
  assert.deepEqual(csp['object-src'], ["'none'"]);
  assert.deepEqual(csp['base-uri'], ["'self'"]);
  assert.match(read('mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'), /android:allowBackup="false"/);
});
