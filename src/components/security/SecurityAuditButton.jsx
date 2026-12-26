import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SecurityAuditDrawer } from './SecurityAuditDrawer.jsx';
import { upsertEvents, isDenial } from './securityAudit.js';

// Shield button for the session pane header. It owns the live subscription so
// its badge counts denials and flagged untrusted content even while the
// drawer is closed; the drawer itself only renders when open.
// `ask`: a number that goes up when the menu of a narrow window asks for the drawer (the shield has no room there).
export function SecurityAuditButton({ convId = null, Icon, ask = 0 }) {
  const api = typeof window !== 'undefined' && window.autobot ? window.autobot.auditStream : null;
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState([]);
  const [seenSeq, setSeenSeq] = useState(0);

  useEffect(() => {
    if (!api) return undefined;
    let alive = true;
    api.list({ limit: 2000 }).then((res) => {
      if (alive && res && Array.isArray(res.events)) setEvents((prev) => upsertEvents(prev, res.events));
    }).catch(() => {});
    const off = typeof api.onEvents === 'function'
      ? api.onEvents((batch) => { if (alive) setEvents((prev) => upsertEvents(prev, batch)); })
      : null;
    return () => { alive = false; if (off) off(); };
  }, [api]);

  const flagged = open ? 0 : events.filter((e) => (e.seq || 0) > seenSeq && (isDenial(e) || (e.kind === 'quarantine' && e.suspicious))).length;
  const lastSeq = events.length ? events[events.length - 1].seq || 0 : 0;
  // Opening or closing the drawer marks everything so far as seen.
  const toggle = useCallback(() => { setSeenSeq(lastSeq); setOpen((v) => !v); }, [lastSeq]);
  const close = useCallback(() => { setSeenSeq(lastSeq); setOpen(false); }, [lastSeq]);
  const clear = useCallback(async () => {
    try { if (api && api.clear) await api.clear(); } catch (_) {}
    setEvents([]);
  }, [api]);

  const asked = useRef(ask);
  useEffect(() => { if (ask !== asked.current) { asked.current = ask; toggle(); } }, [ask, toggle]);

  if (!api) return null;
  const I = Icon || (() => null);
  return (
    <>
      <button
        type="button"
        className={'icon-btn conv-env-btn sa-btn' + (open ? ' active' : '') + (flagged > 0 ? ' has-flag' : '')}
        title="Security & Audit — tool calls, network domains, redactions, quarantined content"
        data-testid="security-audit-btn"
        onClick={(e) => { e.stopPropagation(); toggle(); }}
      >
        <I name="LockShield" size={15} />
        {flagged > 0 && <span className="conv-overview-badge sa-badge">{flagged > 99 ? '99+' : flagged}</span>}
      </button>
      <SecurityAuditDrawer open={open} onClose={close} events={events} convId={convId} onClear={clear} Icon={Icon} />
    </>
  );
}
