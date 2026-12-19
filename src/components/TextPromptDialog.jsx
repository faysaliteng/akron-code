import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// Electron does not implement window.prompt() (it returns nothing), so the
// buttons that asked for a name or a note through it did nothing at all.
// askText() opens this in-app dialog instead and resolves with the text, or
// null when the user cancels. <TextPromptHost /> is mounted once in App.
const EVENT = 'akron:ask-text';

export function askText(label, initial = '') {
  return new Promise((resolve) => {
    window.dispatchEvent(new CustomEvent(EVENT, { detail: { label: String(label || ''), initial: String(initial || ''), resolve } }));
  });
}

export function TextPromptHost() {
  const [req, setReq] = useState(null);
  const [value, setValue] = useState('');
  const inputRef = useRef(null);
  useEffect(() => {
    const onAsk = (e) => {
      const d = e.detail || {};
      setReq((prev) => { if (prev) prev.resolve(null); return d; });
      setValue(d.initial || '');
    };
    window.addEventListener(EVENT, onAsk);
    return () => window.removeEventListener(EVENT, onAsk);
  }, []);
  useEffect(() => { if (req) setTimeout(() => inputRef.current?.focus(), 0); }, [req]);
  if (!req) return null;
  const finish = (text) => { req.resolve(text); setReq(null); };
  const ok = () => { const t = value.trim(); finish(t ? t : null); };
  // Rendered on <body>, above every modal: mounted in the title bar with the same layer as Settings,
  // a note asked from inside Settings (Memory → + Add Manual) opened behind it, unseen (46e round 2).
  const dialog = (
    <div className="modal-overlay text-prompt-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) finish(null); }}>
      <form className="modal text-prompt-modal" role="dialog" aria-modal="true" aria-label={req.label} onSubmit={(e) => { e.preventDefault(); ok(); }} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(null); } }}>
        <label>
          {req.label}
          <input ref={inputRef} value={value} onChange={(e) => setValue(e.target.value)} aria-label={req.label} />
        </label>
        <div className="modal-actions">
          <button type="button" onClick={() => finish(null)}>Cancel</button>
          <button type="submit" className="primary" disabled={!value.trim()}>OK</button>
        </div>
      </form>
    </div>
  );
  return typeof document !== 'undefined' && document.body ? createPortal(dialog, document.body) : dialog;
}
