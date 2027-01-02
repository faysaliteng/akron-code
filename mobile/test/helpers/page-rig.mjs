// The whole phone page (mobile/web/index.html + remote.js) running in Node against a made-up relay and computer: the real
// code and the real encryption, on a made-up screen (mini-dom.mjs).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeDocument } from './mini-dom.mjs';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'web');
export async function until(fn, what = 'it', ms = 3000) { for (const end = Date.now() + ms; Date.now() < end; await wait(10)) { const v = await fn(); if (v) return v; } throw new Error(`not in ${ms} ms: ${what}`); }
let runs = 0;
const realInterval = globalThis.setInterval; const realTimeout = globalThis.setTimeout;
export const wait = (ms) => new Promise((r) => { realTimeout(r, ms); });
let timers = new Set(); // those of the page that runs: the one before it must not go on when the next one starts

/** Ends the page that runs (after the last test, too: a page without a connection tries again for ever). */
export function closePage() { for (const t of timers) clearTimeout(t); timers = new Set(); globalThis.setTimeout = realTimeout; for (const s of lines) { s.readyState = 3; s.onmessage = null; } lines = []; }
let lines = []; // its connections: an answer that came late drew the old page's chats into the next test's page

/**
 * Starts the page. `paired`: with a pairing kept, as after an earlier visit. `computer(msg)` answers a request (undefined: the
 * usual answer, null: silence). Returns { $, sockets, heard, say, fire, ... }.
 */
export async function openPage({ native = {}, paired = true, computer = () => undefined, chats = [{ id: 'c1', title: 'First', updatedAt: 1, running: false, messages: 1 }], open = () => ({ id: 'c1', title: 'First', running: false, messages: [{ role: 'user', text: 'Hello', ts: 1 }, { role: 'assistant', text: 'Hi.', ts: 2 }] }), browser = false, secure = null, before = null } = {}) {
  closePage(); const mine = timers;
  const e2e = await import(pathToFileURL(path.join(WEB, 'e2e.js')));
  const secret = crypto.randomBytes(32).toString('base64url'); const roomId = crypto.randomBytes(16).toString('hex');
  const kept = secure || new Map(); if (paired) kept.set('akron-remote-pairing', JSON.stringify({ roomId, secret, at: 1 }));
  const { key } = await e2e.deriveRoom(secret);
  const sockets = []; lines = sockets; const heard = []; const net = { up: true, host: true, dead: false };
  const sid = crypto.randomBytes(6).toString('hex');
  let n = 0;
  const sealed = (o) => e2e.seal(key, { ...o, _sid: sid, _n: ++n });
  const store = { get: async (k) => kept.get(k) ?? null, set: async (k, v) => { kept.set(k, String(v)); }, remove: async (k) => { kept.delete(k); } };

  class FakeSocket {
    constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); setTimeout(() => { if (this.readyState !== 0) return; if (!net.up) { this.end(1006); return; } if (net.hang) return; this.readyState = 1; if (this.onopen) this.onopen(); this.hear(JSON.stringify({ t: 'peer', host: net.host, phones: 1 })); }, 5); }
    hear(text) { if (this.onmessage && this.readyState === 1) this.onmessage({ data: text }); }
    end(code) { if (this.readyState === 3) return; this.readyState = 3; if (this.onclose) this.onclose({ code }); }
    close() { this.readyState = 3; const f = this.onclose; if (f) setTimeout(() => f({ code: 1000 }), 0); }
    send(text) {
      if (this.readyState !== 1) throw new Error('not open');
      this.sent.push(text); if (net.dead || text.startsWith('{"t":')) return;
      Promise.resolve(e2e.open(key, text)).then(async (m) => {
        if (!m) return; heard.push(m);
        let a = await computer(m); if (a === null) return;
        if (a === undefined) a = { hello: { host: 'made-up', version: '1.9.1' }, list: chats, pending: { permissions: [], questions: [] }, open: m.op === 'open' ? open(m) : null, state: { convId: m.convId, mode: 'single', model: 'made-up-1' }, settings: { sections: [] } }[m.op] || { ok: true };
        const out = a && a.fail ? { re: m.id, ok: false, error: a.fail } : { re: m.id, ok: true, result: a };
        this.hear(await sealed(out));
      });
    }
  }

  const win = new EventTarget();
  const doc = makeDocument(fs.readFileSync(path.join(WEB, 'index.html'), 'utf8'));
  const nativeObj = browser ? null : { platform: 'ios', relayOrigin: 'wss://relay.test', store, ...native };
  Object.assign(win, { AkronNative: nativeObj || undefined, matchMedia: () => ({ matches: false, addEventListener() {} }) });
  const web = secure ? new Map() : kept; // the app keeps its secrets elsewhere than the page's own storage
  const local = { getItem: (k) => web.get(k) ?? null, setItem: (k, v) => { web.set(k, String(v)); }, removeItem: (k) => { web.delete(k); } };
  const loc = { protocol: 'https:', host: 'site.test', pathname: '/remote/', href: 'https://site.test/remote/', reload() { rig.reloaded += 1; } };
  const session = new Map();
  Object.assign(globalThis, { window: win, document: doc, location: loc, history: { replaceState() { loc.href = `https://site.test${loc.pathname}`; } }, localStorage: local, sessionStorage: { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, v), removeItem: (k) => session.delete(k) }, WebSocket: FakeSocket, requestAnimationFrame: (f) => setTimeout(f, 0), getComputedStyle: () => ({ paddingLeft: '0', paddingRight: '0', fontWeight: '400', fontSize: '16px', fontFamily: 'x' }), fetch: async () => ({ ok: false, status: 404, text: async () => '', json: async () => ({}) }) });
  globalThis.setTimeout = (...a) => { const t = realTimeout(...a); if (timers !== mine) clearTimeout(t); mine.add(t); return t; };
  globalThis.setInterval = (...a) => { const t = realInterval(...a); t.unref(); return t; };
  const rig = {
    $: (id) => doc.getElementById(id), local, doc, win, sockets, heard, net, kept, native: nativeObj, room: { roomId, secret }, reloaded: 0,
    /** An event from the computer, over the newest socket. */
    say: async (o) => { sockets.at(-1).hear(await sealed(o)); await wait(20); },
    fire: (target, type, detail) => target.dispatchEvent(Object.assign(new Event(type), { detail })),
    /** The app leaves the screen, or comes back. */
    away() { doc.hidden = true; doc.visibilityState = 'hidden'; rig.fire(doc, 'visibilitychange'); rig.fire(win, 'akron-app-state', { active: false }); },
    back() { doc.hidden = false; doc.visibilityState = 'visible'; rig.fire(win, 'akron-app-state', { active: true }); rig.fire(doc, 'visibilitychange'); },
    ops: () => heard.map((m) => m.op),
    async openChat() { await until(() => rig.$('chatList').querySelector('button'), 'the chat list'); rig.$('chatList').querySelector('button').click(); await until(() => rig.$('msgs').querySelector('.msg'), 'the chat'); },
  };
  if (before) before(rig);
  rig.page = await import(`${pathToFileURL(path.join(WEB, 'remote.js'))}?run=${++runs}`);
  globalThis.setInterval = realInterval;
  return rig;
}
