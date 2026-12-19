// An editable instructions file (SWARM.md, …) in Settings: load, edit, Save,
// Reset to default. `bridge` is a window.autobot function (action, payload).
import React, { useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { tf } from '../../i18n-dom.js';

export function InstructionsFileCard({ title, intro, bridgeName, testId }) {
  const [open, setOpen] = useState(false);
  const [doc, setDoc] = useState(null);
  const [saved, setSaved] = useState('');
  // Hunt 59: a failed save or reset says so (it used to show nothing), Reset asks first, and text typed
  // while a save was on its way is kept instead of being replaced by the saved copy.
  const textRef = useRef('');
  textRef.current = doc ? doc.text : '';
  const call = (action, payload) => {
    const fn = typeof window !== 'undefined' && window.autobot && window.autobot[bridgeName];
    return fn ? Promise.resolve(fn(action, payload)).catch((e) => ({ ok: false, error: (e && e.message) || String(e) })) : Promise.resolve(null);
  };
  const load = async () => {
    const r = await call('get');
    if (r && r.ok) setDoc(r);
    else setSaved(r && r.error ? tf('Could not load the instructions: {error}', { error: r.error }) : 'Could not load the instructions.');
  };
  const save = async (reset) => {
    if (reset && !window.confirm(tf('Replace these instructions with the default? Your changes are lost.'))) return;
    const sent = doc ? doc.text : '';
    const r = await call(reset ? 'reset' : 'set', reset ? {} : { text: sent });
    if (!r || !r.ok) {
      const e = r && r.error;
      setSaved(reset ? (e ? tf('Not restored: {error}', { error: e }) : 'Not restored.') : (e ? tf('Not saved: {error}', { error: e }) : 'Not saved.'));
      return;
    }
    if (!reset && textRef.current !== sent) { setDoc((d) => ({ ...r, text: d ? d.text : r.text })); setSaved('Saved the earlier text; your newer edits are not saved yet.'); return; }
    setDoc(r);
    setSaved(reset ? 'Restored the default instructions.' : 'Saved. The next run uses them.');
  };
  return (
    <div className="settings-card" data-testid={testId}>
      <h3><Icon name="File" size={14} /> {title}</h3>
      <p className="muted" style={{ margin: '0 0 8px' }}>{intro}</p>
      <button type="button" className="storage-details-btn" aria-expanded={open} onClick={() => { setOpen((v) => !v); if (!doc) load(); }}>
        <Icon name={open ? 'CaretDown' : 'CaretRight'} size={11} /> {open ? 'Hide' : 'Edit instructions'}
      </button>
      {open && doc && (
        <div className="autopick-rules-body">
          <p className="muted" style={{ margin: '6px 0', fontSize: 12 }}>Saved at {doc.file}{doc.isDefault ? ' · default' : ''}</p>
          <textarea className="autopick-rules-text" spellCheck={false} rows={16} value={doc.text} aria-label={title} onChange={(e) => { setDoc({ ...doc, text: e.target.value }); setSaved(''); }} />
          <div className="autopick-actions">
            {saved && <span className="muted" style={{ fontSize: 12, marginInlineEnd: 'auto' }}>{saved}</span>}
            <button type="button" className="btn-mini" onClick={() => save(true)}>Reset to default</button>
            <button type="button" className="btn-mini primary" onClick={() => save(false)}>Save</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default InstructionsFileCard;
