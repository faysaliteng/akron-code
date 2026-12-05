import React, { useEffect, useRef } from 'react';
import { Icon } from '../Icon.jsx';
import { useDismiss } from '../../utils/appHelpers.jsx';
import { SEGMENTS, isSegmentVisible, segmentPatch } from './corners.js';

// Item 69 (d): right-click the status bar for a checklist of its segments. The choice is saved in
// settings (statusBarHidden); Settings → Appearance shows the same list (StatusBarSegmentsCard).
export function SegmentMenu({ at, settings, onToggle, onClose }) {
  const ref = useRef(null);
  useDismiss(Boolean(at), [ref], onClose);
  useEffect(() => {
    if (!at) return;
    const el = ref.current && ref.current.querySelector('button');
    if (el) try { el.focus({ preventScroll: true }); } catch (_) {}
  }, [at]);
  if (!at) return null;
  const left = Math.max(8, Math.min(at.x, window.innerWidth - 248));
  const bottom = Math.max(30, window.innerHeight - at.y + 4);
  const onKey = (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...ref.current.querySelectorAll('button')];
    const i = items.indexOf(document.activeElement);
    const next = items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length];
    if (next) next.focus();
  };
  return (
    <div ref={ref} className="sbc-pop sbc-menu" role="menu" aria-label="Status bar segments" style={{ left, bottom }} onKeyDown={onKey}>
      <div className="sbc-pop-head"><span className="sbc-pop-title">Show in the status bar</span></div>
      {SEGMENTS.map((s) => {
        const on = isSegmentVisible(settings, s.id);
        return (
          <button key={s.id} type="button" role="menuitemcheckbox" aria-checked={on} className="sbc-menu-item" onClick={() => onToggle(s.id)} title={s.hint}>
            <span className="sbc-check" aria-hidden="true">{on ? <Icon name="Check" size={11} /> : null}</span>
            <span>{s.label}</span>
          </button>
        );
      })}
      <div className="sbc-menu-note">"Needs you" always shows when an agent waits.</div>
    </div>
  );
}

/** The same list for Settings → Appearance. */
export function StatusBarSegmentsCard({ settings, setSettings }) {
  return (
    <div className="settings-card" data-testid="statusbar-segments-card">
      <h3><Icon name="Layout" size={14} /> Status bar</h3>
      <p className="muted" style={{ margin: '0 0 8px' }}>What the bar along the bottom of the window shows. Right-click the bar for the same list. "Needs you" always shows when an agent waits for you.</p>
      {SEGMENTS.map((s) => (
        <label key={s.id} className="check">
          <input type="checkbox" checked={isSegmentVisible(settings, s.id)} onChange={() => setSettings({ ...settings, ...segmentPatch(settings, s.id) })} />
          {s.label} <span className="muted">· {s.hint}</span>
        </label>
      ))}
      <label style={{ display: 'block', marginTop: 10 }}>Plan usage shows
        <select value={settings.usageDisplay === 'left' ? 'left' : 'used'} onChange={(e) => setSettings({ ...settings, usageDisplay: e.target.value })}>
          <option value="used">How much is used</option>
          <option value="left">How much is left</option>
        </select>
      </label>
    </div>
  );
}
