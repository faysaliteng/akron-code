// Item 66: the small lines on a teammate's messages: "Check-in" above a check-in result, and
// "Memory updated: …" under a reply where the teammate changed its own MEMORY.md.
import React from 'react';
import { Icon } from '../Icon.jsx';

const hhmm = (t) => { try { const d = new Date(Number(t)); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; } catch (_) { return ''; } };

export function CheckinTag({ m }) {
  if (!m || !m.checkin) return null;
  const c = m.checkin;
  return (
    <div className={'tmm-checkin' + (c.ok === false ? ' failed' : '')} data-testid="teammate-checkin-tag">
      <Icon name={c.ok === false ? 'Warning' : 'Calendar'} size={11} />
      <span>{c.ok === false ? 'Check-in did not finish' : 'Check-in'}{c.at ? ` · ${hhmm(c.at)}` : ''} · read only</span>
    </div>
  );
}

export function MemoryNote({ m }) {
  if (!m || !m.memoryNote) return null;
  return (
    <div className="tmm-memory" role="status" data-testid="teammate-memory-note" title="Edit it in the teammate's Instructions & memory tab">
      <Icon name="Note" size={11} />
      <span>{m.memoryNote}</span>
    </div>
  );
}
