import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityInbox } from './ActivityInbox.jsx';
import { JumpPalette } from '../palette/JumpPalette.jsx';
import { addEvents, clearRead, dropMissing, eventsFrom, loadInbox, markAllRead, markConvRead, markRead, saveInbox } from './inboxModel.js';
import { publishInboxUnread, unreadResultIds } from './inboxUnread.js';

// Item 57: one place in App for the agent features taken from Orca (ideas only, our own code):
//   the activity inbox (57e), the Cmd+J jump palette (57f) and "Resume in a new chat" for a
//   past session found by full-text search (57g; the Search panel asks for it with the
//   'akron:resume-session' event). App renders <AgentHub> once, beside the notification bell.

const asSet = (s) => new Set(s && typeof s.forEach === 'function' ? s : []);

export function AgentHub({ convs = [], activeId = null, streamingConvIds, waitingPermissionConvIds, waitingQuestionConvIds, onOpenConv, onNewChat, inputRef, onOpenUrl, setNotice }) {
  const [inbox, setInbox] = useState(() => loadInbox());
  const [jumpOpen, setJumpOpen] = useState(false);
  const convsRef = useRef(convs);
  convsRef.current = convs;
  const activeRef = useRef(activeId);
  activeRef.current = activeId;

  useEffect(() => { saveInbox(inbox); publishInboxUnread(unreadResultIds(inbox)); }, [inbox]);

  // Turns that end and chats that start waiting become inbox entries. The last message (and
  // its error) lands just after the run flag drops, so read the chats a moment later.
  const stateRef = useRef({ running: asSet(streamingConvIds), waiting: asSet(waitingPermissionConvIds), questions: asSet(waitingQuestionConvIds) });
  useEffect(() => {
    const next = { running: asSet(streamingConvIds), waiting: asSet(waitingPermissionConvIds), questions: asSet(waitingQuestionConvIds) };
    const prev = stateRef.current;
    stateRef.current = next;
    const t = setTimeout(() => {
      const events = eventsFrom(prev, next, convsRef.current);
      if (events.length) setInbox((list) => addEvents(list, events, { activeId: activeRef.current }));
    }, 400);
    return () => clearTimeout(t);
  }, [streamingConvIds, waitingPermissionConvIds, waitingQuestionConvIds]);

  // Opening a chat reads its entries; deleted chats leave the inbox.
  useEffect(() => { if (activeId) setInbox((list) => markConvRead(list, activeId)); }, [activeId]);
  useEffect(() => { if (Array.isArray(convs) && convs.length) setInbox((list) => dropMissing(list, convs)); }, [convs.length]);

  // Cmd+J (Ctrl+J): the jump palette. In the IDE workbench the same keys toggle its terminal.
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || String(e.key || '').toLowerCase() !== 'j') return;
      if (typeof document !== 'undefined' && document.querySelector('.ide-workbench')) return;
      if (e.target && e.target.closest && e.target.closest('.monaco-editor')) return;
      e.preventDefault();
      setJumpOpen((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Resume a past session: a new chat in its folder, the composer filled with a short seed.
  const resume = useCallback(async (convId) => {
    const api = typeof window !== 'undefined' ? window.autobot : null;
    const r = api && api.sessionResume ? await api.sessionResume(convId).catch(() => null) : null;
    if (!r || !r.ok || !r.seed) { if (setNotice) setNotice(`Could not resume that session: ${(r && r.error) || 'it is not in the saved history'}`); return; }
    if (onNewChat) onNewChat(r.cwd || '');
    setTimeout(() => {
      const el = inputRef && inputRef.current;
      if (el) { el.value = r.seed; el.dispatchEvent(new Event('input', { bubbles: true })); el.focus(); }
      if (setNotice) setNotice(`Resuming “${r.title}”: check the summary in the box, then send.`);
    }, 300);
  }, [onNewChat, inputRef, setNotice]);
  useEffect(() => {
    const onResume = (e) => { const id = e && e.detail && e.detail.convId; if (id) resume(String(id)); };
    window.addEventListener('akron:resume-session', onResume);
    return () => window.removeEventListener('akron:resume-session', onResume);
  }, [resume]);

  const open = (id) => { if (id && onOpenConv) onOpenConv(id); };
  return (
    <>
      <ActivityInbox
        items={inbox}
        onOpen={(it) => { setInbox((list) => markRead(list, it.id)); open(it.convId); }}
        onRead={(it) => setInbox((list) => markRead(list, it.id))}
        onReadAll={() => setInbox((list) => markAllRead(list))}
        onClearRead={() => setInbox((list) => clearRead(list))}
      />
      {jumpOpen && (
        <JumpPalette
          convs={convs}
          onClose={() => setJumpOpen(false)}
          onOpenConv={open}
          onNewChat={(dir) => onNewChat && onNewChat(dir)}
          onOpenUrl={(url) => { if (onOpenUrl) onOpenUrl(url); else if (window.autobot && window.autobot.openExternal) window.autobot.openExternal(url); }}
          onResume={resume}
        />
      )}
    </>
  );
}
