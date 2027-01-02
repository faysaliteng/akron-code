'use strict';
/** A made-up chat app and a made-up clock: the list at the left, the open chat at the right, calls that ring. What the hands press, type and read is what stands here. */
const people = require('../../src/people'); const fence = require('../../src/fence'); const gate = require('../../src/gate');
function clock(t = 1800000000000) {
  const c = { t, waits: [], now: () => c.t, sleep: (ms) => new Promise((r) => { c.waits.push({ at: c.t + ms, r }); }), calm: async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); for (let i = 0; i < 40; i++) await Promise.resolve(); },
    /** Lets the time go by, second by second; `each` is called every second. */
    async go(ms, each = () => {}) { const end = c.t + ms; let sec = Math.floor(c.t / 1000); await c.calm(); while (c.t < end) { c.t = Math.min(end, c.t + 250); for (;;) { const due = c.waits.filter((w) => w.at <= c.t); if (!due.length) break; c.waits = c.waits.filter((w) => w.at > c.t); due.forEach((w) => w.r()); await c.calm(); } if (Math.floor(c.t / 1000) !== sec) { sec = Math.floor(c.t / 1000); each(); await c.calm(); } } } };
  return c;
}
/** `chats`: { name: [texts] }; a text that begins with "> " was written by the user. */
function world({ chats = {}, url = 'http://127.0.0.1:4791', split = false, search = true } = {}) {
  const w = { chats: Object.fromEntries(Object.entries(chats).map(([k, v]) => [k, v.map((t) => ({ text: t.replace(/^> /, ''), me: /^> /.test(t), at: '10:02' }))])), open: '', field: '', find: '', call: null, url, pressed: [], app: 'Safari', off: false, sent: [], now: Date.now, ended: 0, answers: {}, input: null, looks: 0 };
  const el = (id, label, kind, x, y, ww = 120, h = 24, more = {}) => ({ id, label, kind, role: { button: 'AXButton', field: 'AXTextField', text: 'AXStaticText', heading: 'AXHeading' }[kind], value: '', placeholder: '', enabled: true, secure: false, frame: { x, y, w: ww, h }, center: { x: x + ww / 2, y: y + h / 2 }, actions: [], ...more });
  w.elements = () => {
    const out = [el('bar', 'smart search field', 'field', 300, 60, 500, 28), el('h', 'Talkie', 'heading', 40, 110)]; if (search) out.push(el('find', 'Search chats', 'field', 40, 140, 246, 38, { value: w.find }));
    Object.entries(w.chats).filter(([n]) => n.toLowerCase().includes(w.find.toLowerCase())).forEach(([n, l], i) => { const m = l[l.length - 1]; const p = m ? `${m.me ? 'You: ' : ''}${m.text}` : ''; if (split) { out.push(el(`row:${n}`, n, 'text', 60, 200 + i * 60, 150), el(`p${i}`, p, 'text', 60, 222 + i * 60, 200), el(`t${i}`, m ? m.at : '', 'text', 250, 200 + i * 60, 40)); } else out.push(el(`row:${n}`, `${n} ${p}${m ? ` ${m.at}` : ''}`, 'button', 30, 190 + i * 60, 270, 58)); });
    if (w.open) { out.push(el('head', w.open, 'heading', 320, 110, 300, 30), el('voice', 'Voice call', 'button', 860, 108, 90), el('video', 'Video call', 'button', 960, 108, 90)); w.chats[w.open].slice(-10).forEach((m, i) => out.push(el(`m${i}`, m.text, 'text', m.me ? 700 : 330, 170 + i * 44, 300), el(`mt${i}`, m.at, 'text', m.me ? 700 : 330, 192 + i * 44, 40))); out.push(el('msg', 'Type a message', 'field', 320, 700, 640, 40, { value: w.field }), el('send', 'Send', 'button', 970, 700, 70, 40)); }
    if (w.call) { const c = w.call; out.push(el('cn', c.who, 'heading', 480, 300, 200)); if (c.state === 'rings') out.push(el('cs', 'Incoming voice call', 'text', 480, 340, 200), el('no', 'Decline', 'button', 440, 420, 90), el('yes', 'Accept', 'button', 560, 420, 90)); else out.push(el('cs', c.state === 'on' ? `${String(Math.floor((w.now() - (c.on = c.on || w.now())) / 60000)).padStart(2, '0')}:${String(Math.floor((w.now() - c.on) / 1000) % 60).padStart(2, '0')}` : 'Ringing…', 'text', 480, 340, 200), el('mute', 'Mute', 'button', 440, 420, 90), el('end', 'End call', 'button', 560, 420, 90)); }
    return out;
  };
  w.write = (name, text, at = '10:05') => { (w.chats[name] = w.chats[name] || []).push({ text, me: false, at }); const o = Object.entries(w.chats); w.chats = Object.fromEntries([[name, w.chats[name]], ...o.filter(([k]) => k !== name)]); };
  w.ring = (who) => { w.call = { who, state: 'rings' }; };
  w.send = () => { if (!w.field || !w.open) return; w.chats[w.open].push({ text: w.field, me: true, at: '10:06' }); w.sent.push([w.open, w.field]); w.field = ''; if (w.onSend) w.onSend(w.open); };
  const act = (id) => { w.pressed.push(id); if (w.broken && w.broken(id)) throw new Error('gone'); if (id.startsWith('row:')) { w.open = id.slice(4); w.focus = ''; } else if (id === 'msg') w.focus = 'msg'; else if (id === 'find') w.focus = 'find'; else if (id === 'send') w.send(); else if (id === 'voice' || id === 'video') { w.call = { who: w.open, state: 'dials' }; w.dialled = (w.dialled || []).concat(w.open); if (w.onDial) w.onDial(w.open); } else if (id === 'end' || id === 'no') { w.call = null; w.ended++; } else if (id === 'yes') w.call.state = 'on'; };
  w.agent = () => ({ see: async ({ app }) => { w.looks++; if (w.off || app !== w.app) throw Object.assign(new Error('app not found'), { code: 'no_app' }); const elements = w.elements(); return { snapshot: { app: { name: app }, page: w.url, elements } }; }, act: async (id) => act(id), monitor: { start() {}, on: (f) => { w.input = f; return () => { w.input = null; }; } }, close: async () => {},
    native: { activate: async () => ({ ok: true }), front: async () => ({ front: { name: w.app } }), ping: async () => ({}), type: async ({ text }) => { const all = w.all; w.all = false; if (w.focus === 'msg') w.field = (all ? '' : w.field) + text; else if (w.focus === 'find') w.find = (all ? '' : w.find) + text; }, key: async ({ combo }) => { w.all = /\+a$/.test(combo); if (combo === 'return' && w.focus === 'msg') w.send(); } } });
  w.touch = (kind = 'key') => { if (w.input) w.input({ type: 'input', kind }); };
  return w;
}
module.exports = { clock, world, core: { people, fence, gate } };
