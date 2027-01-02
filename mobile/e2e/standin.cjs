'use strict';
// A computer for the walk of the iPhone app, where the Rust version of Akron Code is not built: the same link and the same
// one-time codes as in Akron Code (electron/phone-link.js, phone-invite.js), and a made-up window behind them. The chain with
// the real program is chain.cjs. Everything is on 127.0.0.1; the walk asks for what it needs over http:
//   /invite → a one-time link   /count → phones on the relay   /drop, /shut, /open → the line   /ran → commands that ran
//   HOME=$(mktemp -d) node mobile/e2e/standin.cjs <port of the relay> <port for the walk>
const http = require('http');
const os = require('os');
const { startRelay } = require('./relay.cjs');
if (!process.env.GITHUB_ACTIONS && !/^(?:\/private)?\/(?:tmp|var\/folders)\//.test(os.homedir())) { console.error('HOME must be a folder of its own: the pairing is kept there'); process.exit(86); }
const { createPhoneLink, readState } = require('../../electron/phone-link');
const { createInvites } = require('../../electron/phone-invite');

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const SUN = 'Tomatoes need six hours of sun.';

async function main([relayPort, askPort]) {
  const relay = await startRelay({ port: Number(relayPort) || 0 }); const ran = []; const asks = new Map(); let n = 0;
  const chats = [{ id: 'c1', title: 'Water the garden', updatedAt: Date.now() - 3600000, messages: [{ role: 'user', text: 'When do I water?', ts: 1 }, { role: 'assistant', text: 'In the **morning**, at the roots.\n\n| Bed | Litres |\n|---|---|\n| North | 6 |\n| South | 9 |', ts: 2, model: 'made-up-1' }] }];
  const runs = new Map(); let link = null;
  const permGate = { listPending: (c) => [...asks].filter(([, a]) => !c || a.convId === c).map(([id, a]) => ({ id, kind: 'permission', convId: a.convId, tool: 'Bash', summary: a.command })), answer(id, { allow }) { const a = asks.get(id); if (!a) return { ok: false }; asks.delete(id); link.forward(a.convId, { type: 'permissionCleared', id }); a.r(allow); return { ok: true }; } };
  async function turn(c, text) {
    const run = { stopped: false }; runs.set(c.id, run); c.messages.push({ role: 'user', text, ts: Date.now() }); const m = { role: 'assistant', text: '', ts: Date.now(), model: 'made-up-1' };
    const end = (stopped) => { if (run.over) return; run.over = true; runs.delete(c.id); if (m.text) c.messages.push({ ...m, stopped }); /* as the computer: nothing is kept of an answer without a word */ link.forward(c.id, { type: stopped ? 'cancelled' : 'done' }); }; run.stop = () => { run.stopped = true; for (const [id, a] of asks) if (a.convId === c.id) { asks.delete(id); link.forward(c.id, { type: 'permissionCleared', id }); } end(true); };
    link.forward(c.id, { type: 'turnStart', text }); await sleep(300);
    if (/run it/i.test(text)) { const id = `p${++n}`; const command = `echo ${n} > ran.txt`; const yes = await new Promise((r) => { asks.set(id, { convId: c.id, command, r }); link.forward(c.id, { type: 'permission', id, tool: 'Bash', summary: command }); }); if (run.stopped) return; if (yes) { ran.push(command); link.forward(c.id, { type: 'tool', id: `t${n}`, name: 'Bash', args: { command } }); } m.text = yes ? 'The command ran. ' : 'The command did not run. '; link.forward(c.id, { type: 'delta', text: m.text }); }
    for (const w of SUN.match(/\S+\s*/g)) { if (run.stopped) return; await sleep(/slow/i.test(text) ? 1500 : 250); if (run.stopped) return; m.text += w; link.forward(c.id, { type: 'delta', text: w }); }
    end(false);
  }
  const look = { mode: 'single', model: 'made-up-1', permissions: 'ask', effort: 'auto', swarm: false, permissionChoices: ['ask', 'plan'], effortChoices: ['auto', 'low'], models: [{ id: 'made-up-1', label: 'made-up-1', provider: 'Made up' }], folders: ['~/my-project'], cwd: '~/my-project' };
  const requestRenderer = async (q) => {
    const c = chats.find((x) => x.id === q.convId);
    if (q.op === 'list') return chats.map((x) => ({ id: x.id, title: x.title, updatedAt: x.updatedAt, running: runs.has(x.id), messages: x.messages.length }));
    if (q.op === 'open') return c ? { id: c.id, title: c.title, running: runs.has(c.id), messages: c.messages } : { error: 'chat not found' };
    if (q.op === 'state') return { convId: q.convId, ...look };
    if (q.op === 'settings') return { sections: [{ id: 'notif', title: 'Notifications', items: [{ id: 'notif.sound', label: 'Sound', type: 'toggle', value: true }] }] };
    if (q.op === 'send') { let to = c; if (q.newChat) { to = { id: `c${++n + 1}`, title: q.text.slice(0, 40), updatedAt: Date.now(), messages: [] }; chats.unshift(to); } if (!to) return { error: 'chat not found' }; setTimeout(() => turn(to, q.text), 30); return { ok: true, convId: to.id }; }
    if (q.op === 'stop') { const r = runs.get(q.convId); if (r) r.stop(); return { ok: true }; }
    return { ok: true };
  };
  const say = (t) => console.log(`${new Date().toISOString().slice(11, 23)} ${t}`); let was = Date.now(); let who = '';
  setInterval(() => { const t = Date.now(); if (t - was > 1200) say(`this program stood still for ${t - was} ms`); was = t; const w = `computer ${relay.hosted() ? 'there' : 'away'}, phones ${relay.phones()}`; if (w !== who) say(who = w); }, 200).unref(); // a red step can then tell the machine from the app
  link = createPhoneLink({ siteUrl: relay.site, permGate, version: '1.9.1', requestRenderer }); link.start();
  const invites = createInvites({ siteUrl: relay.site, readPairing: () => readState() });
  const says = { '/invite': async () => { const i = invites.link(); await sleep(500); return i.url; }, '/count': () => relay.phones(), '/drop': () => relay.drop(), '/shut': () => relay.shut(true), '/open': () => relay.shut(false), '/ran': () => ran.length, '/sealed': () => (relay.seen.open.length ? `not sealed: ${relay.seen.open[0]}` : `sealed ${relay.seen.frames}`) };
  http.createServer(async (q, r) => { const f = says[q.url]; r.writeHead(f ? 200 : 404, { 'content-type': 'text/plain' }); r.end(f ? String((await f()) ?? 'ok') : ''); console.log(`${new Date().toISOString().slice(11, 19)} ${q.url}`); }).listen(Number(askPort) || 0, '127.0.0.1', function up() { console.log(`relay ${relay.site}, the walk asks at http://127.0.0.1:${this.address().port}`); });
}
main(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1); });
