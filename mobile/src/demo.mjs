// Akron Remote: a demo, for somebody who has no computer with Akron Code at hand (also for the people who check the app for
// the stores). It is a made-up computer inside the app: the page talks to it as to a real one, over the same sealed
// messages, but nothing leaves the phone and no AI answers. A bar on every screen says that it is a demo.
import { deriveRoom, seal, open, bytesToB64 } from '../web/e2e.js';

const CSS = '.bar .demo-bar { background: var(--warn); color: #fff; } .bar .demo-bar button { background: #fff; color: #222; } body.demo #forget { display: none !important; }';
const GARDEN = `A plan for 3 by 4 metres, with the tall plants in the north so they shade nothing:

| Bed | Spring | Summer |
|---|---|---|
| North | Peas | Runner beans |
| Middle | Spinach | Tomatoes |
| South | Radishes | Lettuce |

- Tomatoes need **six hours of sun**.
- Water in the morning, at the roots.
- Sow radishes every two weeks.`;
const PHOTOS = 'Done. The 214 photos now lie in folders by year and month, and none was deleted. Two had no date; they are in `Photos/no-date`.';
const ANSWER = (t) => `This is the demo: no computer is connected and no AI answers. On your own computer, Akron Code would now work on “${t.length > 80 ? `${t.slice(0, 79)}…` : t}”, and you would read its answer here while it grows.\n\nBefore it runs a command, it can ask you first:`;
const YES = '\n\nYou allowed it, so the command would now run on your computer. Press **Stop** whenever an answer should end, and open the chat’s settings beside the message box to choose who answers.';
const NO = '\n\nYou said no, so nothing would run, and Akron Code would look for another way.';

/** { pairing, Socket }: a pairing for this run only, and the socket that stands for the relay and the computer. */
export function createDemo({ pace = 1, now = () => Date.now(), random = (n) => crypto.getRandomValues(new Uint8Array(n)) } = {}) {
  const pairing = { roomId: [...random(16)].map((b) => b.toString(16).padStart(2, '0')).join(''), secret: bytesToB64(random(32)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''), demo: true };
  const said = (role, text, more = {}) => ({ role, text, ts: now(), ...(role === 'assistant' ? { model: 'Example model', brand: '', ms: 9000 } : {}), ...more });
  const chats = [
    { id: 'demo-garden', title: 'Plan the vegetable garden', messages: [said('user', 'Plan a vegetable garden of 3 by 4 metres for me.'), said('assistant', GARDEN)] },
    { id: 'demo-photos', title: 'Sort the holiday photos', messages: [said('user', 'Sort my holiday photos by month.'), said('assistant', PHOTOS, { tools: [{ name: 'Read', arg: 'Photos' }, { name: 'Bash', arg: 'mkdir -p Photos/2026/08' }] })] },
  ];
  chats.forEach((c, i) => { c.updatedAt = now() - (i + 1) * 3600000; });
  const look = { mode: 'single', model: 'Example model', brand: '', swarm: false, permissions: 'ask', effort: 'auto', permissionChoices: ['ask', 'auto', 'acceptEdits', 'plan'], effortChoices: ['auto', 'low', 'medium', 'high'], models: [{ id: 'Example model', label: 'Example model', provider: 'Demo' }, { id: 'Small example', label: 'Small example', provider: 'Demo' }], folders: ['~/Garden', '~/Photos'], cwd: '~/Garden' };
  const sections = [
    { id: 'notifications', title: 'Notifications', sub: 'When the computer tells you something', items: [{ id: 'demo.sound', label: 'Sound', type: 'toggle', value: true }, { id: 'demo.when', label: 'Tell me about', type: 'choice', value: 'all', choices: [['all', 'Everything'], ['ask', 'Questions']] }] },
    { id: 'security', title: 'Security', sub: 'What Akron Code may do by itself', items: [{ id: 'demo.full', label: 'Full access', type: 'toggle', value: false, locked: 'Change this on the computer: it lets Akron do more without asking.' }] },
  ];
  let sockets = []; const runs = new Map(); const asked = new Map(); let n = 0;
  const say = (o) => { for (const s of sockets) s.tell(o); };
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms * pace); });

  async function turn(c, text) {
    const run = { stopped: false }; runs.set(c.id, run);
    c.messages.push(said('user', text)); c.updatedAt = now();
    const live = said('assistant', '', { tools: [] });
    const end = (more = {}) => { if (run.over) return; run.over = true; runs.delete(c.id); c.messages.push({ ...live, ...more }); c.updatedAt = now(); say({ ev: 'done', convId: c.id }); };
    run.stop = () => { run.stopped = true; if (run.permId) { asked.delete(run.permId); say({ ev: 'permissionCleared', convId: c.id, permId: run.permId }); } end({ stopped: true }); };
    const speak = async (t) => { for (const piece of t.match(/\S+\s*|\s+/g) || []) { if (run.stopped) return; live.text += piece; say({ ev: 'delta', convId: c.id, text: piece }); await wait(70); } };
    say({ ev: 'user', convId: c.id, text }); await wait(500); if (run.stopped) return;
    live.tools.push({ name: 'Read', arg: 'garden.md' }); say({ ev: 'tool', convId: c.id, id: `t${++n}`, name: 'Read', arg: 'garden.md' });
    await wait(400); await speak(ANSWER(text)); if (run.stopped) return;
    run.permId = `p${++n}`; const answer = new Promise((r) => { asked.set(run.permId, { convId: c.id, tool: 'Bash', summary: 'ls Garden', r }); });
    say({ ev: 'permission', convId: c.id, permId: run.permId, tool: 'Bash', summary: 'ls Garden' });
    const yes = await answer; run.permId = ''; if (run.stopped) return;
    if (yes) { live.tools.push({ name: 'Bash', arg: 'ls Garden' }); say({ ev: 'tool', convId: c.id, id: `t${++n}`, name: 'Bash', arg: 'ls Garden' }); }
    await speak(yes ? YES : NO); if (!run.stopped) end();
  }

  function answer(m) {
    const c = chats.find((x) => x.id === m.convId);
    switch (m.op) {
      case 'hello': return { host: 'the demo', version: 'demo' };
      case 'list': return [...chats].sort((a, b) => b.updatedAt - a.updatedAt).map((x) => ({ id: x.id, title: x.title, updatedAt: x.updatedAt, running: runs.has(x.id), messages: x.messages.length }));
      case 'pending': return { permissions: [...asked].filter(([, a]) => !m.convId || a.convId === m.convId).map(([permId, a]) => ({ permId, convId: a.convId, tool: a.tool, summary: a.summary })), questions: [] };
      case 'open': return c ? { id: c.id, title: c.title, running: runs.has(c.id), messages: c.messages.slice(-40) } : { error: 'chat not found' };
      case 'state': return { convId: m.convId || null, ...look };
      case 'set': if (m.field === 'mode') look.mode = m.value; else if (m.field === 'model') { look.mode = 'single'; look.model = m.value; } else if (m.field in look) look[m.field] = m.value; return { ok: true };
      case 'settings': return { sections };
      case 'setting': { const it = sections.flatMap((s) => s.items).find((x) => x.id === m.settingId); if (!it || it.locked) throw new Error('This can be changed only on the computer.'); it.value = m.value; return { ok: true }; }
      case 'permission': { const a = asked.get(m.permId); if (!a) throw new Error('permission not found'); asked.delete(m.permId); a.r(Boolean(m.allow)); return { ok: true }; }
      case 'send': {
        let to = c;
        if (m.newChat) { to = { id: `demo-${++n}`, title: String(m.text).slice(0, 60), updatedAt: now(), messages: [] }; chats.unshift(to); }
        if (!to) throw new Error('chat not found');
        if (runs.has(to.id)) throw new Error('The demo answers one message at a time.');
        setTimeout(() => { turn(to, String(m.text)); }, 50 * pace); return { ok: true, convId: to.id };
      }
      case 'stop': { const r = runs.get(m.convId); if (r) r.stop(); return { ok: true }; }
      default: throw new Error('unknown request');
    }
  }

  class Socket {
    constructor() {
      this.readyState = 0; this.room = deriveRoom(pairing.secret);
      setTimeout(() => { if (this.readyState !== 0) return; this.readyState = 1; sockets.push(this); if (this.onopen) this.onopen(); this.hear('{"t":"peer","host":true,"phones":1}'); }, 30);
    }
    hear(data) { if (this.readyState === 1 && this.onmessage) this.onmessage({ data }); }
    async tell(o) { this.hear(await seal((await this.room).key, o)); }
    async send(text) {
      if (String(text).startsWith('{"t":')) return; // what the page tells the relay (a push address among it) goes nowhere
      const m = await open((await this.room).key, text); if (!m) return;
      let out; try { out = { re: m.id, ok: true, result: answer(m) }; } catch (e) { out = { re: m.id, ok: false, error: e.message }; }
      if (out.result && out.result.error) out = { re: m.id, ok: false, error: out.result.error };
      await this.tell(out);
    }
    close() { if (this.readyState === 3) return; this.readyState = 3; sockets = sockets.filter((s) => s !== this); if (this.onclose) this.onclose({ code: 1000 }); }
  }
  return { pairing, Socket };
}

/** The button on the first screen, and the bar that says "demo" on every screen while it runs. */
export function installDemo({ native, doc = document, win = window, reload = () => location.reload() }) {
  const demo = createDemo(); native.demo = demo;
  const el = (tag, cls, text) => { const x = doc.createElement(tag); if (cls) x.className = cls; if (text) x.textContent = text; return x; };
  function begin() {
    doc.body.classList.add('demo');
    const real = native.store; native.store = { ...real, set: async (k, v) => (k === 'akron-remote-replay' ? undefined : real.set(k, v)) }; // the page notes which messages of a computer it has seen; there is none
    const bar = el('div', 'update-bar demo-bar'); bar.id = 'demoBar'; bar.setAttribute('role', 'status');
    const leave = el('button', '', 'Leave'); leave.type = 'button'; leave.setAttribute('aria-label', 'Leave the demo'); leave.onclick = reload;
    bar.append(el('span', '', 'Demo: no computer is connected, nothing here is real.'), leave); doc.querySelector('.bar').appendChild(bar);
    win.dispatchEvent(new CustomEvent('akron-demo'));
  }
  function mount() {
    const at = doc.getElementById('unpaired'); if (!at || doc.getElementById('demoBtn')) return;
    const style = el('style'); style.textContent = CSS; doc.head.appendChild(style);
    const p = el('p', 'muted', 'No computer with Akron Code at hand?'); const b = el('button', 'new-chat', 'Try the demo'); b.type = 'button'; b.id = 'demoBtn'; b.onclick = begin; at.append(p, b);
  }
  return { mount, begin, demo };
}
