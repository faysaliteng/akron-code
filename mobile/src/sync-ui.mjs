// Akron Remote: the "Synced chats" screen (roadmap Phase 7, part 5), app only.
//
// The relay (remote.js) shows the computer's chats while the computer is on. This screen reads the
// chats your devices synced to your own Akron Server, end-to-end encrypted, so they can be read when
// the computer is off. Read only. It sits over the page (inside <main>, so the app lock hides it too)
// and uses the page's own colours and controls (remote.css).
import { createPhoneSync, parseInvitation } from './sync-client.mjs';

const CSS = `
.sync-view { position: fixed; inset: var(--above, 0px) 0 var(--below, 0px); z-index: 8; background: var(--bg); color: var(--fg); display: flex; flex-direction: column; }
.sync-view[hidden] { display: none; }
.sync-view .sync-bar { display: flex; align-items: center; gap: 8px; padding: calc(10px + env(safe-area-inset-top, 0px)) max(14px, env(safe-area-inset-right, 0px)) 10px max(14px, env(safe-area-inset-left, 0px)); border-bottom: 1px solid var(--line); }
.sync-view .sync-bar b { flex: 1; min-width: 0; font-size: 17px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sync-view .sync-bar button { background: none; border: 0; color: var(--accent); font: inherit; font-weight: 600; padding: 6px 4px; cursor: pointer; }
.sync-view .sync-body { flex: 1; overflow-y: auto; padding: 4px max(16px, env(safe-area-inset-right, 0px)) calc(24px + env(safe-area-inset-bottom, 0px)) max(16px, env(safe-area-inset-left, 0px)); }
.sync-view .sync-key { display: block; margin: 8px 0; padding: 10px; border-radius: 10px; background: var(--code); font: 12px/1.4 ui-monospace, Menlo, monospace; overflow-wrap: anywhere; user-select: all; -webkit-user-select: all; }
.sync-view .sync-row { display: flex; gap: 8px; flex-wrap: wrap; }
.sync-view .sync-row .new-chat { flex: 1 1 0; min-width: 0; justify-content: center; }
.sync-view .sync-err { color: var(--warn); font-size: 14px; }
.sync-view .msg { white-space: pre-wrap; }
.sync-view .msg-meta { font-size: 12px; color: var(--muted); margin-top: 4px; }
`;

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function ago(ts) {
  const s = Math.max(0, (Date.now() - Number(ts || 0)) / 1000);
  if (!ts) return '';
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(Number(ts)).toLocaleDateString();
}
const host = (url) => { try { return new URL(url).host; } catch (_) { return String(url || ''); } };
/** The server a sync invitation points at (its host), or '' when the text is not an invitation. Pure. */
export function inviteHost(text) {
  try { return host(parseInvitation(text).url); } catch (_) { return ''; }
}
/** Hunt 57 (14): the question asked before a scanned invitation is used; a QR code can come from anywhere. */
// (Plain text for confirm(), not markup: built without a template so the markup-escaping check stays strict.)
export const joinQuestion = (h) => 'Join encrypted chat sync with ' + h + '?\n\nOnly continue if you just made this invitation on your own computer. This phone will read the chats synced to that server.';

/** Native HTTP (no CORS: the Akron Server sends no CORS headers), with fetch as the browser fallback. */
export function makeHttp(CapacitorHttp) {
  return async (method, url, { token } = {}) => {
    const headers = { Authorization: 'Bearer ' + token, Accept: 'application/json' };
    if (CapacitorHttp && typeof CapacitorHttp.request === 'function') {
      const r = await CapacitorHttp.request({ method, url, headers, connectTimeout: 15000, readTimeout: 30000 });
      return { status: r.status, data: r.data };
    }
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const t = ctl ? setTimeout(() => ctl.abort(), 30000) : null;
    try {
      const res = await fetch(url, { method, headers, signal: ctl ? ctl.signal : undefined });
      const text = await res.text();
      let data = null; try { data = JSON.parse(text); } catch (_) {}
      return { status: res.status, data };
    } finally { if (t) clearTimeout(t); }
  };
}

/** Put the screen and its menu entry on the page. `native` is window.AkronNative (store, scan). */
export function installSync({ native, CapacitorHttp, doc = document, storage = (typeof localStorage !== 'undefined' ? localStorage : null), ask = (q) => confirm(q) } = {}) {
  const sync = createPhoneSync({
    http: makeHttp(CapacitorHttp),
    secure: native.store,
    cache: storage ? { get: (k) => storage.getItem(k), set: (k, v) => storage.setItem(k, v), remove: (k) => storage.removeItem(k) } : null,
  });

  const style = doc.createElement('style');
  style.textContent = CSS;
  doc.head.appendChild(style);

  const view = doc.createElement('section');
  view.id = 'syncView';
  view.className = 'sync-view';
  view.hidden = true;
  view.setAttribute('role', 'dialog');
  view.setAttribute('aria-modal', 'true');
  view.setAttribute('aria-labelledby', 'syncTitle');
  view.innerHTML = '<div class="sync-bar"><button type="button" id="syncBack" hidden>Back</button><b id="syncTitle">Synced chats</b><button type="button" id="syncClose">Done</button></div><div class="sync-body" id="syncBody" aria-live="polite"></div>';
  (doc.getElementById('main') || doc.body).appendChild(view);
  const $ = (id) => doc.getElementById(id);
  const body = $('syncBody');

  let screen = 'list';
  let busy = false;

  function setBar(title, back) { $('syncTitle').textContent = title; $('syncBack').hidden = !back; }

  async function renderJoin(err = '') {
    screen = 'join';
    setBar('Synced chats', false);
    let info;
    try { info = await sync.publicInfo(); } catch (e) { body.innerHTML = `<p class="sync-err">${esc((e && e.message) || e)}</p>`; return; }
    body.innerHTML = `
      <div class="panel">
        <p class="muted">Read the chats your computer syncs to your own Akron Server, also when the computer is off. They are end-to-end encrypted: only your devices can read them, not the server.</p>
        <div class="connect-card">
          <p><b>1.</b> On your computer, open <b>Settings → Your server → Encrypted chat sync</b>, paste this phone's sync key under <b>Add a device</b> and press <b>Add device</b>.</p>
          <code class="sync-key" id="syncPub">${esc(info.publicKey)}</code>
          <p class="muted">Fingerprint: <code>${esc(info.fingerprint.slice(0, 19))}</code> (the computer shows the same next to the device).</p>
          <div class="sync-row"><button type="button" class="new-chat" id="syncCopy">Copy the key</button></div>
        </div>
        <div class="connect-card">
          <p><b>2.</b> Copy the invitation the computer shows and paste it here.</p>
          <form class="paste-form" id="syncJoinForm" autocomplete="off">
            <label for="syncInv">Invitation</label>
            <div class="paste-row"><input id="syncInv" type="text" spellcheck="false" autocapitalize="off" placeholder="akron-sync:1:…"><button type="submit" id="syncJoinBtn">Join</button></div>
          </form>
          ${native.scan ? '<button type="button" class="new-chat" id="syncScan">Scan the invitation</button>' : ''}
          <p class="sync-err" id="syncErr" ${err ? '' : 'hidden'}>${esc(err)}</p>
        </div>
      </div>`;
    $('syncCopy').onclick = async () => {
      try { await navigator.clipboard.writeText(info.publicKey); $('syncCopy').textContent = 'Copied'; } catch (_) {
        const r = doc.createRange(); r.selectNodeContents($('syncPub')); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
      }
    };
    const join = async (text) => {
      if (busy || !String(text || '').trim()) return;
      busy = true; $('syncJoinBtn').disabled = true; $('syncErr').hidden = true;
      try {
        const r = await sync.acceptInvitation(text);
        if (!r.ok) { $('syncErr').textContent = r.error; $('syncErr').hidden = false; return; }
        busy = false;
        await renderList(true);
      } finally { busy = false; const b = $('syncJoinBtn'); if (b) b.disabled = false; }
    };
    $('syncJoinForm').onsubmit = (ev) => { ev.preventDefault(); join($('syncInv').value); };
    if ($('syncScan')) {
      $('syncScan').onclick = async () => {
        try {
          const v = await native.scan();
          if (!v) return;
          // Hunt 57 (14): a scanned code is shown and confirmed before anything is sent to the server it names.
          const h = inviteHost(v);
          if (!h) { $('syncErr').textContent = 'That code is not a sync invitation.'; $('syncErr').hidden = false; return; }
          if (!ask(joinQuestion(h))) return;
          $('syncInv').value = v; join(v);
        } catch (e) { $('syncErr').textContent = String((e && e.message) || e); $('syncErr').hidden = false; }
      };
    }
  }

  async function renderList(fetchFirst) {
    screen = 'list';
    setBar('Synced chats', false);
    const st = await sync.status();
    if (!st.joined) return renderJoin();
    let err = '';
    if (fetchFirst) {
      body.innerHTML = '<p class="muted">Getting your synced chats…</p>';
      try { await sync.refresh(); } catch (e) {
        err = (e && e.message) || String(e);
        if (e && e.code === 'revoked') { await sync.forget(); return renderJoin(err); }
      }
    }
    const list = await sync.chats();
    body.innerHTML = `
      <div class="panel">
        <div class="muted">From ${esc(host(st.server))}${err ? '' : ' · end-to-end encrypted'}</div>
        ${err ? `<p class="sync-err">${esc(err)} Showing what this phone already has.</p>` : ''}
        <div class="sync-row" style="margin-top:10px"><button type="button" class="new-chat" id="syncRefresh">Refresh</button><button type="button" class="new-chat" id="syncForget">Stop syncing…</button></div>
        ${list.length ? '<ul class="chat-list" id="syncList" aria-label="Synced chats"></ul>' : '<p class="muted">No synced chats yet. Turn on <b>Encrypted chat sync</b> on your computer and press <b>Sync now</b> there.</p>'}
      </div>`;
    const ul = $('syncList');
    for (const c of list) {
      const li = doc.createElement('li');
      li.innerHTML = `<button type="button"><span class="t">${esc(c.title)}</span><span class="m">${esc(ago(c.updatedAt))} · ${c.messages.length} messages</span></button>`;
      li.querySelector('button').onclick = () => renderChat(c);
      ul.appendChild(li);
    }
    $('syncRefresh').onclick = () => renderList(true);
    $('syncForget').onclick = async () => {
      if (!confirm('Stop syncing on this phone? Its copy of the synced chats is removed. Your computer keeps them, and you can join again.')) return;
      await sync.forget();
      renderJoin();
    };
  }

  function renderChat(c) {
    screen = 'chat';
    setBar(c.title, true);
    body.innerHTML = '<div class="panel"><div class="msgs" id="syncMsgs"></div><p class="muted" style="margin-top:14px">Read only. Synced chats can be continued on a computer.</p></div>';
    const box = $('syncMsgs');
    for (const m of c.messages) {
      const d = doc.createElement('div');
      d.className = 'msg ' + (m.role === 'user' ? 'user' : 'assistant');
      d.textContent = m.content; // plain text: never markup from a synced message
      const meta = [m.model, m.ts ? new Date(m.ts).toLocaleString() : ''].filter(Boolean).join(' · ');
      if (meta) { const f = doc.createElement('div'); f.className = 'msg-meta'; f.textContent = meta; d.appendChild(f); }
      box.appendChild(d);
    }
    body.scrollTop = body.scrollHeight;
  }

  async function open() {
    const menu = $('menu'); if (menu) menu.hidden = true;
    view.hidden = false;
    try { await renderList(true); } catch (e) { body.innerHTML = `<p class="sync-err">${esc((e && e.message) || e)}</p>`; }
  }
  function close() { view.hidden = true; }
  $('syncClose').onclick = close;
  $('syncBack').onclick = () => { if (screen === 'chat') renderList(false); else close(); };

  // The entry: in the menu (top right), so it is there paired or not.
  const menu = $('menu');
  if (menu && !$('syncMenu')) {
    const b = doc.createElement('button');
    b.type = 'button';
    b.id = 'syncMenu';
    b.textContent = 'Synced chats';
    b.onclick = open;
    const forget = $('forget');
    menu.insertBefore(b, forget || null);
  }
  return { open, close, sync };
}
