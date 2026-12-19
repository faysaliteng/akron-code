import React, { useEffect, useRef, useState } from 'react';
import { isComposingEvent } from '../../utils/imeGuard.js';

// "+ Add docs" from the @ list (and Settings › Memory & Notebooks › Docs): a name and a URL. Akron
// indexes the pages under that URL in the background (electron/docs-index.js) and the new
// @docs:<name> mention goes into the composer at once.
export function AddDocsDialog({ open, onClose, onAdded, Icon }) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const urlRef = useRef(null);
  useEffect(() => { if (open) { setErr(''); setBusy(false); setTimeout(() => urlRef.current && urlRef.current.focus(), 0); } }, [open]);
  if (!open) return null;
  const submit = async () => {
    const u = url.trim();
    if (!u || busy) return;
    if (!window.autobot || !window.autobot.docsAdd) { setErr('Docs indexing is not available in this window.'); return; }
    setBusy(true); setErr('');
    let r;
    try { r = await window.autobot.docsAdd({ name: name.trim(), url: u }); } catch (e) { r = { ok: false, error: (e && e.message) || 'Could not add these docs.' }; }
    setBusy(false);
    if (r && r.ok) { setName(''); setUrl(''); onAdded && onAdded(r.name); }
    else setErr((r && r.error) || 'Could not add these docs.');
  };
  const onKey = (e) => { if (isComposingEvent(e)) return; if (e.key === 'Enter') { e.preventDefault(); submit(); } if (e.key === 'Escape' && !busy) { e.preventDefault(); onClose(); } };
  return (
    <div className="ide-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="ide-modal clone-dialog add-docs-dialog" role="dialog" aria-label="Add docs" data-testid="add-docs-dialog">
        <div className="clone-head">
          <b>Add docs</b>
          <button type="button" className="ide-icon-btn" title="Close" onClick={onClose} disabled={busy}>{Icon ? <Icon name="X" size={13} /> : '×'}</button>
        </div>
        <p className="muted" style={{ margin: '0 0 8px' }}>Akron reads the pages under this address (it follows the site's robots.txt, one page at a time, up to 150 pages) and keeps a search index on this computer. Then mention them with @docs.</p>
        <div className="clone-row">
          <input ref={urlRef} value={url} placeholder="https://react.dev/reference/react" onChange={(e) => setUrl(e.target.value)} onKeyDown={onKey} spellCheck={false} aria-label="Docs URL" />
        </div>
        <div className="clone-row">
          <input value={name} placeholder="Name, for example react (optional)" onChange={(e) => setName(e.target.value)} onKeyDown={onKey} spellCheck={false} aria-label="Docs name" />
          <button type="button" className="ide-primary-btn" disabled={!url.trim() || busy} onClick={submit}>{busy ? 'Adding…' : 'Add and index'}</button>
        </div>
        {err && <div className="clone-err">{err}</div>}
      </div>
    </div>
  );
}
