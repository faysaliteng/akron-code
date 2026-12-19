'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Hunt 41 (Remote Control): a paired phone may only tighten permissions; events keep their order; stop and reset
// end what a phone started and drop queued frames; a send names its chat.
const test = require('node:test');
const assert = require('node:assert/strict');
const pl = require('../electron/phone-link');
const ic = require('../electron/ipc-confirm');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(10); } throw new Error('timed out'); }

async function rig(opts = {}) {
  const s = pl.newPairing(false);
  const room = await pl.deriveRoom(s.secret);
  const sockets = []; const out = [];
  const renderer = [];
  const link = pl.createPhoneLink({
    wsFactory: () => { const h = {}; const ws = { readyState: 1, on: (e, fn) => { h[e] = fn; }, send: (m) => { if (!String(m).startsWith('{"t"')) out.push(m); }, close() {}, h }; sockets.push(ws); return ws; },
    requestRenderer: async (req) => { renderer.push(req); return { ok: true, convId: req.convId || 'c-new' }; },
    ...opts,
  });
  link.start();
  await until(() => sockets.length);
  sockets[0].h.open();
  sockets[0].h.message('{"t":"peer","phones":1}');
  let n = 100;
  const phone = async (msg) => { sockets[0].h.message(await pl.seal(room.key, { id: ++n, ...msg })); return n; };
  const frames = async () => Promise.all(out.map((f) => pl.open(room.key, f)));
  const reply = async (id) => (await until(async () => (await frames()).find((m) => m && m.re === id)));
  return { link, sockets, out, renderer, phone, frames, reply, room };
}

test('permission mode: the phone may only tighten; loosening needs the owner, Full access is refused', async () => {
  const asked = [];
  let allow = false;
  const r = await rig({ confirmLoosen: async (lines) => { asked.push(lines.join('\n')); return allow; } });
  const set = async (field, value) => r.reply(await r.phone({ op: 'set', convId: 'c1', field, value }));
  assert.equal((await set('permissions', 'ask')).ok, true);
  assert.equal((await set('permissions', 'plan')).ok, true);
  assert.equal(asked.length, 0, 'tightening needs no question');
  assert.equal(r.renderer.length, 2);
  const a = await set('permissions', 'auto');
  assert.equal(a.ok, false); assert.match(a.error, /did not allow/);
  const b = await set('permissions', 'acceptEdits');
  assert.equal(b.ok, false);
  assert.equal(asked.length, 2);
  assert.equal(r.renderer.length, 2, 'refused: never reached the window');
  const c = await set('permissions', 'bypass');
  assert.equal(c.ok, false); assert.match(c.error, /only at the computer/);
  assert.equal(asked.length, 2, 'Full access is not even offered to the owner');
  allow = true;
  assert.equal((await set('permissions', 'auto')).ok, true);
  assert.equal(r.renderer.length, 3, 'allowed at the computer: forwarded');
  r.link.stop();
});

test('cwd and loosening settings go through the owner; harmless settings do not', async () => {
  const asked = [];
  const r = await rig({ confirmLoosen: async (lines) => { asked.push(lines.join('\n')); return false; } });
  const call = async (msg) => r.reply(await r.phone(msg));
  assert.equal((await call({ op: 'set', convId: 'c1', field: 'cwd', value: '/etc' })).ok, false);
  assert.equal((await call({ op: 'setting', settingId: 'security.permissions', value: 'auto' })).ok, false);
  assert.equal((await call({ op: 'setting', settingId: 'security.autoApproveAgentTools', value: true })).ok, false);
  assert.equal((await call({ op: 'setting', settingId: 'security.permissions', value: 'bypass' })).ok, false);
  assert.equal((await call({ op: 'send', newChat: true, text: 'hi', cwd: '/etc' })).ok, false);
  assert.equal(asked.length, 4);
  assert.equal(r.renderer.length, 0);
  assert.equal((await call({ op: 'setting', settingId: 'security.permissions', value: 'plan' })).ok, true);
  assert.equal((await call({ op: 'setting', settingId: 'appearance.accent', value: 'blue' })).ok, true);
  assert.equal((await call({ op: 'set', convId: 'c1', field: 'effort', value: 'low' })).ok, true);
  assert.equal(r.renderer.length, 3);
  r.link.stop();
});

test('the default confirm is the native owner dialog (ipc-confirm)', async () => {
  const seen = [];
  ic.setDialog((o) => { seen.push(o.lines.join('|')); return false; });
  try {
    const r = await rig();
    const res = await r.reply(await r.phone({ op: 'set', convId: 'c1', field: 'permissions', value: 'auto' }));
    assert.equal(res.ok, false);
    assert.equal(seen.length, 1);
    assert.match(seen[0], /Permission mode/);
    r.link.stop();
  } finally { ic.setDialog(null); }
});

test('a send without a chat is refused; with one it goes through', async () => {
  const r = await rig();
  const bad = await r.reply(await r.phone({ op: 'send', text: 'rm everything' }));
  assert.equal(bad.ok, false); assert.match(bad.error, /which chat/);
  assert.equal(r.renderer.length, 0);
  const good = await r.reply(await r.phone({ op: 'send', convId: 'c1', text: 'hello' }));
  assert.equal(good.ok, true);
  assert.equal(r.renderer.length, 1);
  const fresh = await r.reply(await r.phone({ op: 'send', newChat: true, text: 'hello' }));
  assert.equal(fresh.ok, true);
  r.link.stop();
});

test('text that came before a tool call, question, permission or error reaches the phone first', async () => {
  const r = await rig();
  r.link.forward('c1', { type: 'delta', text: 'Let me look. ' });
  r.link.forward('c2', { type: 'delta', text: 'other chat' });
  r.link.forward('c1', { type: 'tool', id: 't1', name: 'Read', args: { path: 'a' } });
  r.link.forward('c1', { type: 'permission', id: 'p1', tool: 'Bash', summary: 'ls' });
  r.link.forward('c1', { type: 'error', message: 'boom' });
  await until(async () => (await r.frames()).some((m) => m.ev === 'error'));
  const evs = (await r.frames()).map((m) => `${m.ev}:${m.convId}`);
  assert.deepEqual(evs.slice(0, 3), ['delta:c1', 'tool:c1', 'permission:c1']);
  assert.ok(evs.indexOf('delta:c1') < evs.indexOf('tool:c1'));
  await wait(300);
  const all = await r.frames();
  assert.equal(all.filter((m) => m.ev === 'delta' && m.convId === 'c1').length, 1, 'flushed once, not again by the timer');
  assert.equal(all.filter((m) => m.ev === 'delta' && m.convId === 'c2').length, 1, 'the other chat still flushes on its timer');
  r.link.stop();
});

test('stop and reset end a turn the phone started and forget its approvals', async () => {
  for (const how of ['stop', 'reset']) {
    const r = await rig();
    await r.reply(await r.phone({ op: 'send', convId: 'c1', text: 'go' }));
    r.link.forward('c1', { type: 'permission', id: 'p9', tool: 'Bash', summary: 'ls' });
    r.link.forward('c1', { type: 'delta', text: 'pending words' });
    const before = r.renderer.length;
    r.link[how]();
    await wait(20);
    const stops = r.renderer.slice(before).filter((q) => q.op === 'stop' && q.convId === 'c1');
    assert.equal(stops.length, 1, `${how} stops the phone's run`);
    await wait(300);
    if (how === 'stop') assert.equal((await r.frames()).filter((m) => m.ev === 'delta').length, 0, 'buffered words are dropped');
    r.link.stop();
  }
});

test('frames queued before stop are not handled', async () => {
  const r = await rig();
  const f1 = await pl.seal(r.room.key, { id: 501, op: 'send', convId: 'c1', text: 'one' });
  const f2 = await pl.seal(r.room.key, { id: 502, op: 'send', convId: 'c1', text: 'two' });
  r.sockets[0].h.message(f1);
  r.sockets[0].h.message(f2);
  r.link.stop(); // before either frame is opened
  await wait(150);
  assert.equal(r.renderer.filter((q) => q.op === 'send').length, 0);
});

test('after stop, a late permission allow is refused as unseen', async () => {
  const answers = [];
  const r = await rig({ permGate: { answer: (id, o) => { answers.push([id, o.allow]); return { ok: true }; } } });
  r.link.forward('c1', { type: 'permission', id: 'p5', tool: 'Bash', summary: 'ls' });
  assert.equal((await r.reply(await r.phone({ op: 'permission', permId: 'p5', allow: true }))).ok, true);
  r.link.forward('c1', { type: 'permission', id: 'p6', tool: 'Bash', summary: 'ls' });
  r.link.stop();
  r.link.start();
  await until(() => r.sockets.length > 1);
  r.sockets[1].h.open(); r.sockets[1].h.message('{"t":"peer","phones":1}');
  const id = 900;
  r.sockets[1].h.message(await pl.seal(r.room.key, { id, op: 'permission', permId: 'p6', allow: true }));
  const rep = await until(async () => { for (const f of r.out) { const m = await pl.open(r.room.key, f); if (m && m.re === id) return m; } return null; });
  assert.equal(rep.ok, false);
  assert.deepEqual(answers, [['p5', true]]);
  r.link.stop();
});
