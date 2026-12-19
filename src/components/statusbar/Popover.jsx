import React, { useLayoutEffect, useRef, useState } from 'react';
import { useDismiss } from '../../utils/appHelpers.jsx';
import { popoverPosition } from '../../utils/r2-guards.js';

// Item 69: one small panel above a status-bar segment (or beside a sidebar-foot button). The bar
// clips its overflow, so the panel is fixed to the window and placed from its anchor's box.
// Esc, a click outside and a webview taking focus close it (useDismiss).
export function Popover({ open, anchorRef, onClose, align = 'left', place = 'above', label, className = '', children }) {
  const ref = useRef(null);
  const [pos, setPos] = useState(null);
  useDismiss(open, [ref, anchorRef], onClose);
  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    // Hunt 59: the panel is measured and kept inside the window on both sides (a 320-360 px panel ran off
    // a narrow window), `align` and `place` mirror in a right-to-left UI, and a resize places it again.
    const measure = () => {
      const a = anchorRef && anchorRef.current;
      if (!a) return;
      const box = ref.current ? ref.current.getBoundingClientRect() : { width: 0, height: 0 };
      const rtl = (document.documentElement && document.documentElement.dir === 'rtl') || (typeof getComputedStyle === 'function' && getComputedStyle(a).direction === 'rtl');
      setPos(popoverPosition({ rect: a.getBoundingClientRect(), vw: window.innerWidth, vh: window.innerHeight, width: box.width, height: box.height, align, place, rtl }));
    };
    measure();
    window.addEventListener('resize', measure);
    // Keyboard: the first control in the panel takes focus.
    const t = setTimeout(() => {
      const el = ref.current && ref.current.querySelector('button:not([disabled]), [href], input, [tabindex]:not([tabindex="-1"])');
      if (el) try { el.focus({ preventScroll: true }); } catch (_) {}
    }, 0);
    return () => { clearTimeout(t); window.removeEventListener('resize', measure); };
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
