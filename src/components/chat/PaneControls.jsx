import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { useDismiss } from '../../utils/appHelpers.jsx';
import { useWorkbenchHiddenRef } from '../KeepAlive.jsx';

/**
 * Side-pane layout controls, as in the Claude desktop app:
 *  - Move to: dock the pane on the right (default), left, top or bottom of the chat
 *  - Expand (⇧⌘\): the pane fills the window; "Show session" brings the chat back
 *  - Open in new window: the same pane, full size, in its own Akron window
 * The dock is remembered; expanded is per window and per session.
 */
const DOCKS = [
  { id: 'left', label: 'Left', cls: 'is-left' },
  { id: 'right', label: 'Right', cls: 'is-right' },
  { id: 'top', label: 'Top', cls: 'is-top' },
  { id: 'bottom', label: 'Bottom', cls: 'is-bottom' },
];
const DOCK_KEY = 'autobot:paneDock';

const readDock = () => {
  try { const v = localStorage.getItem(DOCK_KEY); return DOCKS.some((d) => d.id === v) ? v : 'right'; } catch (_) { return 'right'; }
};

/** Applies dock/expanded to the surrounding .main-split, so plain CSS lays it out. */
export function usePaneLayout(paneRef) {
  const [dock, setDockState] = useState(readDock);
  const [expanded, setExpanded] = useState(() => document.documentElement.classList.contains('akron-pane-window'));
  const setDock = (d) => { setDockState(d); try { localStorage.setItem(DOCK_KEY, d); } catch (_) {} window.dispatchEvent(new Event('akron:pane-dock')); };

  useEffect(() => {
    const split = paneRef.current && paneRef.current.closest('.main-split');
    if (!split) return undefined;
    split.dataset.paneDock = dock;
    split.dataset.paneExpanded = expanded ? '1' : '0';
    return () => { delete split.dataset.paneDock; delete split.dataset.paneExpanded; };
  }, [paneRef, dock, expanded]);

  useEffect(() => { // a pane window opens expanded
    const on = () => setExpanded(true);
    window.addEventListener('akron:pane-window', on);
    return () => window.removeEventListener('akron:pane-window', on);
  }, []);

  const wbHiddenRef = useWorkbenchHiddenRef();
  useEffect(() => {
    const onKey = (e) => {
      if (wbHiddenRef.current) return; // item 117: this view is mounted but hidden
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === '\\' || e.code === 'Backslash')) {
        e.preventDefault();
        setExpanded((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return { dock, setDock, expanded, setExpanded };
}

function DockGlyph({ cls }) {
  return <span className={'pc-dock-glyph ' + cls} aria-hidden="true"><span /></span>;
}

export function PaneControls({ layout, paneType }) {
  const { dock, setDock, expanded, setExpanded } = layout;
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState(null);
  const wrapRef = useRef(null);
  const btnRef = useRef(null);
  // Fixed to the window (never clipped by a short top/bottom pane); opens upward when there's no room below.
  const toggleMenu = () => {
    if (open) { setOpen(false); return; }
    const r = btnRef.current && btnRef.current.getBoundingClientRect();
    if (r) {
      const right = Math.max(8, window.innerWidth - r.right);
      setMenuPos(window.innerHeight - r.bottom < 240 ? { right, top: 'auto', bottom: window.innerHeight - r.top + 6 } : { right, top: r.bottom + 6 });
    }
    setOpen(true);
  };
  useDismiss(open, [wrapRef], () => setOpen(false));
  const mac = /Mac/i.test(navigator.platform || '');
  const kbd = mac ? '⇧⌘\\' : 'Ctrl+Shift+\\';

  const openInWindow = () => {
    setOpen(false);
    let convId = '';
    try { convId = JSON.parse(localStorage.getItem('autobot:activeId') || '""') || ''; } catch (_) {}
    if (window.autobot && typeof window.autobot.openPaneWindow === 'function') window.autobot.openPaneWindow({ pane: paneType || '', convId });
  };

  return (
    <div className="pc-wrap" ref={wrapRef}>
      {expanded ? (
        <button type="button" className="pc-show-session" onClick={() => setExpanded(false)} title={`Show session (${kbd})`}>
          <Icon name="Collapse" size={13} /> <span>Show session</span>
        </button>
      ) : (
        <button type="button" className="icon-btn pc-btn" onClick={() => setExpanded(true)} title={`Expand (${kbd})`} aria-label="Expand pane">
          <Icon name="Expand" size={14} />
        </button>
      )}
      <button
        type="button"
        ref={btnRef}
        className={'icon-btn pc-btn' + (open ? ' active' : '')}
        onClick={toggleMenu}
        title="Pane layout"
        aria-label="Pane layout"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Icon name="Layout" size={14} />
      </button>
      {open && (
        <div className="pc-menu" role="menu" style={menuPos ? { position: 'fixed', ...menuPos } : undefined}>
          <div className="pc-menu-label">Move to</div>
          <div className="pc-docks">
            {DOCKS.map((d) => (
              <button
                key={d.id}
                type="button"
                role="menuitemradio"
                aria-checked={dock === d.id}
                className={'pc-dock' + (dock === d.id ? ' on' : '')}
                title={d.label}
                onClick={() => { setDock(d.id); setExpanded(false); setOpen(false); }}
              >
                <DockGlyph cls={d.cls} />
              </button>
            ))}
          </div>
          <div className="pc-sep" />
          <button type="button" role="menuitem" className="pc-item" onClick={() => { setExpanded((v) => !v); setOpen(false); }}>
            <Icon name={expanded ? 'Collapse' : 'Expand'} size={14} />
            <span>{expanded ? 'Show session' : 'Expand'}</span>
            <kbd>{kbd}</kbd>
          </button>
          <div className="pc-sep" />
          <button type="button" role="menuitem" className="pc-item" onClick={openInWindow}>
            <Icon name="WindowNew" size={14} />
            <span>Open in new window</span>
          </button>
        </div>
      )}
    </div>
  );
}
