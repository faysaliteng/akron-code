import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { formatRelativeTime } from '../NotificationCenter.jsx';
import { KIND_LABEL, inboxView } from './inboxModel.js';
import '../../styles/agent-hub.css';

// Item 57e: the activity inbox button and panel (top right, beside the notification bell).
// "Needs you" first, then "Finished"; click a row to open the chat (that marks it read).
const KIND_ICON = { 'needs-you': 'Notification', done: 'CheckCircle', failed: 'Warning' };

function Row({ it, now, onOpen, onRead }) {
  return (
    <div className={'inbox-row kind-' + it.kind + (it.read ? ' read' : '')} data-testid="inbox-row">
      <button type="button" className="inbox-row-main" onClick={() => onOpen(it)} title="Open this chat">
        <span className="inbox-row-ico"><Icon name={KIND_ICON[it.kind] || 'Info'} size={13} /></span>
        <span className="inbox-row-body">
          <span className="inbox-row-top">
            <span className="inbox-row-kind">{KIND_LABEL[it.kind]}</span>
            <span className="inbox-row-time">{formatRelativeTime(it.at, now)}</span>
          </span>
          <span className="inbox-row-title">{it.title}</span>
          {it.detail && <span className="inbox-row-detail">{it.detail}</span>}
        </span>
      </button>
      {!it.read && (
        <button type="button" className="notif-item-btn inbox-row-read" title="Mark read" aria-label={`Mark ${it.title} read`} onClick={() => onRead(it)}>
          <Icon name="Check" size={12} />
        </button>
      )}
    </div>
  );
}

export function ActivityInbox({ items, onOpen, onRead, onReadAll, onClearRead }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const ref = useRef(null);
  const view = inboxView(items);

  useEffect(() => {
    if (!open) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30000);
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { clearInterval(t); document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const openRow = (it) => { setOpen(false); onOpen(it); };
  const needs = view.needsYou.length;

  return (
    <div className="notif-center-anchor inbox-anchor" ref={ref}>
      <button
        type="button"
        className={'notif-bell-btn' + (open ? ' on' : '') + (view.unread ? ' has-unread' : '')}
        title={view.unread ? `Inbox: ${needs ? `${needs} need${needs === 1 ? 's' : ''} you, ` : ''}${view.finished.length} finished` : 'Inbox: you are all caught up'}
        aria-label={`Activity inbox, ${view.unread} unread`}
        aria-expanded={open}
        data-testid="inbox-btn"
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="Checklist" size={15} />
        {view.unread > 0 && <span className={'notif-badge' + (needs ? ' warning' : '')}>{view.unread > 99 ? '99+' : view.unread}</span>}
      </button>
      {open && (
        <div className="notif-drawer inbox-drawer" role="dialog" aria-label="Activity inbox" data-testid="inbox-panel">
          <div className="notif-drawer-head">
            <div className="notif-drawer-title-group">
              <span className="notif-drawer-title">Inbox</span>
              {view.unread > 0 && <span className="notif-unread-pill">{view.unread} unread</span>}
            </div>
            <div className="notif-drawer-actions">
              <button type="button" className="notif-head-btn" disabled={!view.unread} title="Mark everything read" onClick={onReadAll}>
                <Icon name="CheckDouble" size={13} /><span>Mark all read</span>
              </button>
              <button type="button" className="notif-head-btn" disabled={!view.earlier.length} title="Remove the read entries" onClick={onClearRead}>
                <Icon name="Trash" size={13} /><span>Clear read</span>
              </button>
            </div>
          </div>
          <div className="notif-list inbox-list">
            {view.caughtUp && (
              <div className="inbox-caught-up" data-testid="inbox-caught-up">
                <Icon name="CheckCircle" size={22} />
                <span className="inbox-caught-title">You&rsquo;re all caught up</span>
                <span className="inbox-caught-sub">Chats that need you or finish while you are elsewhere show up here.</span>
              </div>
            )}
            {needs > 0 && <div className="inbox-section">Needs you</div>}
            {view.needsYou.map((it) => <Row key={it.id} it={it} now={now} onOpen={openRow} onRead={onRead} />)}
            {view.finished.length > 0 && <div className="inbox-section">Finished</div>}
            {view.finished.map((it) => <Row key={it.id} it={it} now={now} onOpen={openRow} onRead={onRead} />)}
            {view.earlier.length > 0 && <div className="inbox-section muted-section">Earlier</div>}
            {view.earlier.map((it) => <Row key={it.id} it={it} now={now} onOpen={openRow} onRead={onRead} />)}
          </div>
        </div>
      )}
    </div>
  );
}
