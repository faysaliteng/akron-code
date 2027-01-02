// Akron Remote: what the app may use, asked once and in one go at the first start (owner: "android and ios user need to
// allow all permissions first, then can use"), and "Permissions and app lock" in the menu afterwards.
//
// One page says what is asked and why; "Continue" then lets the phone ask, one question after another. The stores do not
// allow an app to insist (Apple 5.1.1(iv), Google "Permissions and APIs that Access Sensitive Information"), and the page
// before the phone's own question must not look like one ("Allow") or offer a way around it ("Skip"). So a no is taken as
// a no: the page says what to use instead and the app opens.
export const ASKED_KEY = 'akron-remote-asked'; // in the web storage: gone with the app, as the phone's own answers are

const CSS = `
.first-start { position: fixed; inset: 0; z-index: 60; background: var(--bg); color: var(--fg); display: flex; flex-direction: column; padding: calc(18px + env(safe-area-inset-top, 0px)) max(20px, env(safe-area-inset-right, 0px)) calc(16px + env(safe-area-inset-bottom, 0px)) max(20px, env(safe-area-inset-left, 0px)); }
body.locked .first-start { display: none; }
.first-start .in { flex: 1; overflow-y: auto; max-width: 560px; width: 100%; margin: 0 auto; }
.first-start h1 { font-size: 24px; line-height: 1.2; margin: 8px 0 10px; }
.first-start .foot { max-width: 560px; width: 100%; margin: 0 auto; padding-top: 12px; }
.first-start .foot .scan-btn { margin: 0; }
.asks { list-style: none; margin: 16px 0 0; padding: 0; display: grid; gap: 14px; }
.asks li { display: flex; gap: 12px; align-items: flex-start; }
.asks .set-txt b { font-weight: 600; }
.asks .say { font-size: 14px; color: var(--muted); }
.asks .is { font-size: 14px; font-weight: 600; }
.asks li.granted .is { color: var(--accent); }
.asks li.denied .is { color: var(--warn); }
.asks button { justify-self: start; margin-top: 6px; padding: 9px 14px; border: 1px solid var(--line); border-radius: 10px; background: var(--card); color: var(--fg); font: inherit; font-size: 15px; font-weight: 600; }
`;
const PATHS = {
  camera: '<path d="M4 8h3l1.5-2.5h7L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.4"/>',
  microphone: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  notifications: '<path d="M6 16v-5a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
};
export const drawing = (name) => `<svg class="ic" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${PATHS[name] || ''}</svg>`;

/** What each permission is for and what to do without it. */
export const WORDS = {
  camera: { title: 'Camera', why: 'Reads the pairing code on your computer’s screen.', without: 'Paste the one-time link instead of scanning the code.' },
  microphone: { title: 'Microphone and speech recognition', why: 'Turns what you say into a message.', without: 'Type your messages.' },
  notifications: { title: 'Notifications', why: 'Tell you that Akron has finished or needs your answer.', without: 'Open the app to see what has happened.' },
  lock: { title: 'App lock', why: 'Face, fingerprint or the phone’s code opens the app, so nobody else reads your chats.', without: 'The app opens without asking. You can turn the lock on later in the menu.' },
};

/**
 * `steps`: [{ id, state(), ask() }], each answering 'granted', 'denied', 'prompt' (not asked yet) or 'absent' (this phone has
 * no such thing). `lock`: { wanted(), set(on), prove() }. `settings()` opens the app's page in the phone's settings.
 */
export function installPermissions({ steps, lock = null, settings = null, doc = document, storage = (typeof localStorage !== 'undefined' ? localStorage : null) }) {
  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };
  const button = (cls, text, onclick) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = onclick; return b; };
  const safe = async (f, otherwise) => { try { return (await f()) || otherwise; } catch (_) { return otherwise; } };
  const stateOf = (s) => safe(() => s.state(), 'absent');
  if (doc.head) { const style = el('style'); style.textContent = CSS; doc.head.appendChild(style); }

  function rows(list) {
    const ul = el('ul', 'asks');
    const all = list.map(({ step }) => {
      const w = WORDS[step.id]; const li = el('li'); li.dataset.id = step.id;
      const pic = el('span', 'set-ic'); pic.innerHTML = drawing(step.id);
      const txt = el('span', 'set-txt'); const is = el('span', 'is'); is.hidden = true;
      txt.append(el('b', '', w.title), el('span', 'say', w.why), is); li.append(pic, txt); ul.appendChild(li);
      return { li, txt, is, tell(state, words) { li.className = state; is.textContent = words; is.hidden = !words; } };
    });
    return { ul, all };
  }

  /** The first start. Resolves when the app may open; at once when it was done before. */
  async function firstStart() {
    try { if (!storage || storage.getItem(ASKED_KEY)) return; } catch (_) { return; }
    const open = [];
    for (const step of steps) { const state = await stateOf(step); if (state === 'prompt') open.push({ step }); }
    const done = () => { try { storage.setItem(ASKED_KEY, '1'); } catch (_) {} };
    if (!open.length) { done(); return; }
    const page = el('section', 'first-start'); page.id = 'firstStart'; page.setAttribute('aria-labelledby', 'firstTitle');
    const body = el('div', 'in'); const title = el('h1', '', 'Before you start'); title.id = 'firstTitle';
    const lead = el('p', 'muted', 'Your phone now asks you about each of these, one after the other.');
    const { ul, all } = rows(open); body.append(title, lead, ul);
    const foot = el('div', 'foot'); page.append(body, foot);
    await new Promise((resolve) => {
      const go = button('scan-btn', 'Continue', async () => {
        go.disabled = true; let no = 0;
        for (const [i, { step }] of open.entries()) {
          all[i].tell('now', '…');
          const state = await safe(() => step.ask(), 'denied');
          if (state === 'granted') all[i].tell('granted', 'Allowed');
          else if (state === 'absent') all[i].tell('', 'Not on this phone');
          else { no += 1; all[i].tell('denied', `Not allowed. ${WORDS[step.id].without}`); }
        }
        done();
        if (!no) { resolve(); return; }
        lead.textContent = 'The app works without these, too. You can change your answers later: menu, Permissions and app lock.';
        foot.replaceChildren(button('scan-btn', 'Open the app', resolve));
      });
      foot.appendChild(go); doc.body.appendChild(page);
    });
    page.remove();
  }

  /** "Permissions and app lock" in the menu: what is allowed, asking what was never asked, and the lock's switch. */
  async function open() {
    const menu = doc.getElementById('menu'); if (menu) menu.hidden = true;
    const old = doc.getElementById('permSheet'); if (old) old.remove();
    const back = el('div', 'sheet-back'); back.id = 'permSheet'; back.style.zIndex = '40';
    const box = el('div', 'sheet'); box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', 'Permissions and app lock');
    const head = el('div', 'sheet-head'); head.append(el('b', '', 'Permissions and app lock'), button('sheet-close', 'Done', () => back.remove()));
    const body = el('div', 'sheet-body'); box.append(head, body); back.appendChild(box); doc.body.appendChild(back);
    const list = [];
    for (const step of steps) { if (step.id === 'lock') continue; const state = await stateOf(step); if (state !== 'absent') list.push({ step, state }); }
    const { ul, all } = rows(list); let no = false;
    list.forEach(({ step, state }, i) => {
      if (state === 'granted') { all[i].tell('granted', 'Allowed'); return; }
      if (state === 'denied') { no = true; all[i].tell('denied', `Not allowed. ${WORDS[step.id].without}`); return; }
      all[i].tell('', 'Not asked yet'); all[i].txt.appendChild(button('', 'Continue', async () => { await safe(() => step.ask(), 'denied'); open(); }));
    });
    body.appendChild(ul);
    if (no && settings) body.appendChild(button('new-chat', 'Open the phone’s settings', () => settings()));
    if (lock) {
      const row = el('label', 'switch-row'); const words = el('span'); words.append(el('b', '', WORDS.lock.title), el('span', 'sub', WORDS.lock.why));
      const sw = el('input'); sw.type = 'checkbox'; sw.id = 'lockSwitch'; sw.setAttribute('role', 'switch'); sw.checked = Boolean(await safe(() => lock.wanted(), false));
      const note = el('p', 'muted'); note.hidden = true; note.style.margin = '0';
      // Either way the person proves who they are first: nobody else may take the lock away, and a lock that cannot be opened is never put on.
      sw.onchange = async () => {
        const on = sw.checked; sw.disabled = true; let why = '';
        try { if (await lock.prove() === 'absent') why = 'This phone has no screen lock. Set one in the phone’s settings first.'; else await lock.set(on); } catch (_) { why = 'Nothing was changed.'; }
        if (why) sw.checked = !on;
        note.textContent = why; note.hidden = !why; sw.disabled = false;
      };
      row.append(words, sw); body.append(row, note);
    }
  }

  function mount() {
    const menu = doc.getElementById('menu');
    if (!menu || doc.getElementById('permMenu')) return;
    const b = button('', 'Permissions and app lock', open); b.id = 'permMenu';
    menu.insertBefore(b, doc.getElementById('forget') || null);
  }
  return { firstStart, open, mount };
}
