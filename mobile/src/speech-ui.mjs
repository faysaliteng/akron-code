// Akron Remote: speak a message instead of typing it (owner: "voice must work"). The phone's own speech recognition turns
// the words into text (ios/App/App/Speech.swift, android .../AkronSpeechPlugin.java); the page only ever gets the text, puts
// it into the box as it grows, and nothing is sent before the person presses Send.
import { drawing } from './permissions-ui.mjs';

const CSS = `
.mic { display: inline-flex; align-items: center; justify-content: center; gap: 8px; flex: none; }
.composer .mic { width: 44px; padding: 0; background: var(--card); color: var(--accent); border: 1px solid var(--line); }
.mic.on { background: var(--warn); color: #fff; border-color: var(--warn); }
.composer:not(.empty) .mic:not(.on) { display: none; }
.composer.empty .send { display: none; }
.sheet .mic, .perm .mic { min-height: 44px; padding: 0 14px; border-radius: 12px; border: 1px solid var(--line); background: var(--card); color: var(--fg); font: inherit; font-weight: 600; font-size: 15px; }
.sheet .mic.on, .perm .mic.on { background: var(--warn); color: #fff; }
.mic.on .ic { animation: mic 1.2s ease-in-out infinite; }
@keyframes mic { 50% { opacity: .45; } }
@media (prefers-reduced-motion: reduce) { .mic.on .ic { animation: none; } }
`;
export const DENIED = 'Akron Remote may not use the microphone. Allow it in the phone’s settings, or type.';

/** The words so far: some recognisers begin a new text after a pause (`done`: that piece is finished), others go on with the old one. Pure. */
export function joinHeard(kept, now, text, done) {
  const t = String(text || '').trim();
  const again = Boolean(now.done && now.text && t && t.length < now.text.length && !now.text.startsWith(t));
  const all = again ? [...kept, now.text] : kept;
  return { kept: all, now: { text: t || now.text, done: Boolean(done) }, text: [...all, t || now.text].filter(Boolean).join(' ') };
}
/** What was in the box, then what was said. Pure. */
export const putAfter = (before, said) => (before && said ? `${before}${/\s$/.test(before) ? '' : ' '}${said}` : before || said);

/** `plugin` is AkronSpeech; `say` shows a short message to the person. */
export function installSpeech({ plugin, say = () => {}, doc = document, lang = () => (typeof navigator !== 'undefined' && navigator.language) || '' }) {
  if (doc.head) { const style = doc.createElement('style'); style.textContent = CSS; doc.head.appendChild(style); }
  let live = null; // { field, button, before, kept, now }
  const status = async () => { try { return await plugin.status(); } catch (_) { return { available: false, permission: 'denied' }; } };
  const look = (b, on) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); b.setAttribute('aria-label', on ? 'Stop listening' : 'Speak instead of typing'); const w = b.querySelector('.words'); if (w) w.textContent = on ? 'Listening… tap to stop' : 'Speak'; };
  function write(field, text) { field.value = text; const e = new Event('input', { bubbles: true }); e.spoken = true; field.dispatchEvent(e); }
  function over() { if (!live) return; const l = live; live = null; look(l.button, false); }

  plugin.addListener('partial', (e) => {
    if (!live || !e || (e.turn !== undefined && e.turn !== live.turn)) return;
    Object.assign(live, joinHeard(live.kept, live.now, e.text, e.done)); write(live.field, putAfter(live.before, live.text));
  });
  plugin.addListener('end', (e) => {
    if (!live || !e || (e.turn !== undefined && e.turn !== live.turn)) return;
    if (e.text) { Object.assign(live, joinHeard(live.kept, live.now, e.text, true)); write(live.field, putAfter(live.before, live.text)); }
    const nothing = !live.text; over();
    if (e.error) say(e.error); else if (nothing) say('Nothing was heard. Tap the microphone and speak, or type.');
  });
  /** Ends it. `drop`: what is still on its way does not go into the box any more. */
  async function stop({ drop = false } = {}) { if (!live) return; if (drop) over(); try { await plugin.stop(); } catch (_) { over(); } }
  async function start(field, button) {
    if (live) { const same = live.button === button; await stop({ drop: !same }); if (same) return; }
    let s = await status();
    if (s.available && s.permission === 'prompt') { try { s = await plugin.ask(); } catch (_) { s = { available: true, permission: 'denied' }; } }
    if (!s.available) { say('This phone cannot turn speech into text. Type your message.'); return; }
    if (s.permission !== 'granted') { say(DENIED); return; }
    live = { field, button, before: field.value, kept: [], now: { text: '', done: false }, text: '', turn: undefined }; look(button, true);
    const mine = live;
    try { const r = await plugin.start({ lang: lang() }); mine.turn = r && r.turn; } catch (e) { if (live === mine) over(); say((e && e.message) || 'Speech recognition did not start. Type your message.'); }
  }

  /** A microphone button for a text box: in the composer before Send, elsewhere under the box. */
  function addMic(field) {
    if (!field || field.hasMic) return null;
    field.hasMic = true; const inComposer = field.id === 'input';
    const b = doc.createElement('button'); b.type = 'button'; b.className = 'mic'; b.innerHTML = drawing('microphone') + (inComposer ? '' : '<span class="words"></span>'); look(b, false);
    b.onclick = () => start(field, b);
    const send = inComposer ? doc.getElementById('sendBtn') : null;
    if (send) send.parentNode.insertBefore(b, send); else field.parentNode.insertBefore(b, field.nextSibling || null);
    field.addEventListener('input', (e) => { if (!e.spoken && live && live.field === field) stop({ drop: true }); }); // the person types on: their words count
    b.hidden = true; status().then((s) => { b.hidden = !s.available; if (inComposer) b.parentNode.classList.toggle('empty', Boolean(s.available) && !field.value.trim()); });
    return b;
  }
  function mount() {
    addMic(doc.getElementById('input'));
    const form = doc.getElementById('composer'); if (form) form.addEventListener('submit', () => stop({ drop: true }), true); // what was said has gone off: nothing may come back into the box
  }
  return { status, ask: () => plugin.ask(), addMic, mount, stop, listening: () => Boolean(live) };
}
