import React, { useLayoutEffect, useRef, useState } from 'react';
import { useDismiss } from '../../utils/appHelpers.jsx';

// Item 69: one small panel above a status-bar segment (or beside a sidebar-foot button). The bar
// clips its overflow, so the panel is fixed to the window and placed from its anchor's box.
// Esc, a click outside and a webview taking focus close it (useDismiss).
export function Popover({ open, anchorRef, onClose, align = 'left', place = 'above', label, className = '', children }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  useDismiss(open, [ref, anchorRef], onClose);
  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    const a = anchorRef && anchorRef.current;
    if (!a) return;
    const r = a.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const p = place === 'right'
      ? { left: Math.round(r.right + 6), bottom: Math.max(8, Math.round(vh - r.bottom)) }
      : { bottom: Math.round(vh - r.top + 6), ...(align === 'right' ? { right: Math.max(8, Math.round(vw - r.right)) } : { left: Math.max(8, Math.round(r.left)) }) };
    setPos(p);
    // Keyboard: the first control in the panel takes focus.
    const t = setTimeout(() => {
      const el = ref.current && ref.current.querySelector('button:not([disabled]), [href], input, [tabindex]:not([tabindex="-1"])');
      if (el) try { el.focus({ preventScroll: true }); } catch (_) {}
    }, 0);
    return () => clearTimeout(t);
  }, [open, align, place, anchorRef]);
  if (!open) return null;
  return (
    <div ref={ref} className={'sbc-pop ' + className} role="dialog" aria-label={label} style={pos || { visibility: 'hidden' }}>
      {children}
    </div>
  );
}

/** A labelled section heading inside a panel. */
export function PopHead({ title, children }) {
  return (
    <div className="sbc-pop-head">
      <span className="sbc-pop-title">{title}</span>
      {children ? <span className="sbc-pop-actions">{children}</span> : null}
    </div>
  );
}
