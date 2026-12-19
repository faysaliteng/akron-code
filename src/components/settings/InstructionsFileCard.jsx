// An editable instructions file (SWARM.md, …) in Settings: load, edit, Save,
// Reset to default. `bridge` is a window.autobot function (action, payload).
import React, { useState } from 'react';
import { Icon } from '../Icon.jsx';

export function InstructionsFileCard({ title, intro, bridgeName, testId }) {
  const [open, setOpen] = useState(false);
  const [doc, setDoc] = useState(null);
  const [saved, setSaved] = useState('');
  const call = (action, payload) => {
    const fn = typeof window !== 'undefined' && window.autobot && window.autobot[bridgeName];
    return fn ? fn(action, payload).catch(() => null) : Promise.resolve(null);
  };
  const load = async () => { const r = await call('get'); if (r && r.ok) setDoc(r); };
  const save = async (reset) => {
    const r = await call(reset ? 'reset' : 'set', reset ? {} : { text: doc ? doc.text : '' });
    if (r && r.ok) { setDoc(r); setSaved(reset ? 'Restored the default instructions.' : 'Saved. The next run uses them.'); }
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
            {saved && <span className="muted" style={{ fontSize: 12, marginRight: 'auto' }}>{saved}</span>}
            <button type="button" className="btn-mini" onClick={() => save(true)}>Reset to default</button>
            <button type="button" className="btn-mini primary" onClick={() => save(false)}>Save</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default InstructionsFileCard;
