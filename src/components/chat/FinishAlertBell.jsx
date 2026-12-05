import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { createPendingBell, wirePendingBell, NEW_CHAT_EVENT } from '../../utils/finishAlert.js';
import '../../styles/finish-alert.css';

// Item 46f: "Tell me when this finishes". A bell beside the context ring; on, every run
// of this chat ends with a "finished" push alert (ntfy · Telegram · webhook). The choice
// is kept per chat in the main process. A brand-new chat has no id until its first
// message: a choice made there is saved for exactly the chat that draft becomes, and is
// dropped if the user switches chats or starts another new chat first.

export const NO_CHANNEL_HINT = 'No push channel is set up yet: Settings → Notifications → Mobile Push Channels.';

export function bellTitle({ on, mode, pushReady }) {
  const tail = pushReady ? '' : `\n${NO_CHANNEL_HINT}`;
  if (mode === 'every') return `Every run already ends with a “finished” alert (Settings → Notifications).${tail}`;
  if (on) return `On: you get a “finished” alert after every run in this chat. Click to turn off.${tail}`;
  const dflt = mode === 'off' ? 'no alerts' : 'alerts only for runs of 30 s or more';
  return `Tell me when this finishes: a “finished” alert after every run in this chat (the default is ${dflt}).${tail}`;
}

const api = () => (typeof window !== 'undefined' ? window.autobot : null);
const pendingBell = createPendingBell();
if (typeof window !== 'undefined') {
  wirePendingBell(window, pendingBell, (convId, on) => { const a = api(); return a && a.finishAlertSet ? a.finishAlertSet(convId, on) : null; });
}

export function FinishAlertBell({ convId, streaming, openSettings }) {
  const [st, setSt] = useState({ on: false, mode: 'long', pushReady: true });
  const prevId = useRef(convId);
  const a = api();

  useEffect(() => {
    let live = true;
    if (prevId.current !== convId) pendingBell.clear(); // another chat, or "New chat": a draft's bell stays with its draft
    prevId.current = convId;
    if (!a || !a.finishAlertGet) return undefined;
    (async () => {
      try {
        await pendingBell.settled();
        const r = await a.finishAlertGet(convId || null);
        if (live && r && r.ok) setSt({ on: convId ? !!r.on : pendingBell.on, mode: r.mode || 'long', pushReady: r.pushReady !== false });
      } catch (_) {}
    })();
    return () => { live = false; };
  }, [convId, streaming]);

  useEffect(() => {
    if (convId) return undefined;
    const onNew = () => setSt((s) => ({ ...s, on: false }));
    window.addEventListener(NEW_CHAT_EVENT, onNew);
    return () => window.removeEventListener(NEW_CHAT_EVENT, onNew);
  }, [convId]);

  if (!a || !a.finishAlertGet) return null;
  const byDefault = st.mode === 'every';
  const lit = st.on || byDefault;

  const toggle = async () => {
    if (byDefault) { if (openSettings) openSettings({ section: 'notifications' }); return; }
    const next = !st.on;
    setSt((s) => ({ ...s, on: next }));
    if (!convId) { pendingBell.set(next); }
    else {
      try {
        const r = await a.finishAlertSet(convId, next);
        if (r && r.ok) setSt({ on: !!r.on, mode: r.mode || st.mode, pushReady: r.pushReady !== false });
        else setSt((s) => ({ ...s, on: !next }));
      } catch (_) { setSt((s) => ({ ...s, on: !next })); }
    }
    if (next && !st.pushReady && openSettings) openSettings({ section: 'notifications', notice: 'Set up a push channel so the “finished” alert can reach you.' });
  };

  return (
    <button
      type="button"
      className={'finish-bell' + (lit ? ' on' : '') + (byDefault ? ' by-default' : '') + (lit && !st.pushReady ? ' no-channel' : '')}
      data-testid="finish-alert-bell"
      aria-pressed={lit}
      aria-label={st.on ? 'Finished alert on for this chat' : 'Tell me when this finishes'}
      title={bellTitle(st)}
      onClick={toggle}
    >
      <Icon name="Notification" size={14} />
      {lit && <span className="finish-bell-dot" aria-hidden="true" />}
    </button>
  );
}

export default FinishAlertBell;
