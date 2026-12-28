// Settings → Runtimes & Updates: Git, Python, Node.js, the video tools, the language servers and the speech engine, which
// Akron Code fetches when they are needed. Here is what they take, one button to have them all before a time without internet, and one that
// takes them off. Backend: electron/parts-store.js via window.autobot.parts().
import React, { useCallback, useEffect, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { partLine, partName } from '../../utils/partLine.js';
import { tf } from '../../i18n-dom.js';

const mb = (n) => Math.max(1, Math.round((Number(n) || 0) / 1e6));

export function PartsSection() {
  const api = (typeof window !== 'undefined' && window.autobot) || {};
  const [now, setNow] = useState(null);
  const [line, setLine] = useState('');
  const [busy, setBusy] = useState('');
  const [sure, setSure] = useState(false);
  const [notes, setNotes] = useState([]);

  const refresh = useCallback(async () => {
    const r = api.parts ? await api.parts().catch(() => null) : null;
    if (r && r.ok) setNow(r);
  }, [api]);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => (api.onEvent ? api.onEvent((evt) => {
    if (!evt || evt.type !== 'part') return;
    if (evt.state !== 'gone' && evt.state !== 'before') setLine(partLine(evt));
    if (evt.state === 'ready' || evt.state === 'failed') refresh();
  }) : undefined), [api, refresh]);
  // The second click has to come soon: one much later is not taken for the yes to a question from long before.
  useEffect(() => { if (!sure) return undefined; const t = setTimeout(() => setSure(false), 5000); return () => clearTimeout(t); }, [sure]);

  const run = async (what) => {
    setBusy(what); setNotes([]); setSure(false);
    try {
      const r = await api.parts(what);
      if (what === 'again' && !r.ok) setNotes([r.error]);
      if (what === 'empty') {
        const list = (names) => names.map(partName).join(', ');
        setNotes(!r.ok ? [r.error] : [
          tf('Freed {size} MB. A tool comes back when a job needs it.', { size: Math.round((r.freed || 0) / 1e6) }),
          r.left.length ? tf('In use, so they stay: {names}.', { names: list(r.left) }) : '',
          r.stuck.length ? tf('Could not be removed: {names}.', { names: list(r.stuck) }) : '',
        ].filter(Boolean));
      }
    } catch (e) { setNotes([String((e && e.message) || e)]); }
    setBusy('');
    refresh();
  };

  const { before } = now || {};
  if (!now || (!now.missing && !now.here && !before)) return null; // everything is inside this app, or on the computer already
  const installing = busy === 'again' || now.installing;
  const getting = busy === 'get' || now.getting;
  return (
    <div className="settings-card" data-testid="parts-card">
      <h3><Icon name="Download" size={14} /> Tools fetched when needed</h3>
      <p className="muted" style={{ marginTop: -6 }}>Git, Python, Node.js, the video tools and the language servers come the first time a job needs them, the speech engine with the first speech model. Get them all now if you will be without internet.</p>
      <p data-testid="parts-taken">{now.here ? tf('They take {size} MB on this computer.', { size: mb(now.taken) }) : 'Nothing has been fetched yet.'}{!now.missing && <> <span className="muted">Everything is here.</span></>}</p>
      <div className="rt-foot">
        {now.missing > 0 && (
          <button type="button" className="btn-mini" disabled={getting || !!busy} onClick={() => run('get')} data-testid="parts-get">
            {getting ? 'Fetching…' : tf('Get everything now ({size} MB)', { size: mb(now.toFetch) })}
          </button>
        )}
        {now.here > 0 && (
          <button type="button" className={'btn-mini' + (sure ? ' danger' : '')} disabled={getting || !!busy} onClick={() => (sure ? run('empty') : setSure(true))} data-testid="parts-empty">
            {busy === 'empty' ? 'Removing…' : sure ? 'Click again to remove them' : 'Remove fetched tools'}
          </button>
        )}
        <span className="muted rt-note" aria-live="polite">{line || notes.join(' ')}</span>
      </div>
      {before && (
        <div data-testid="parts-before">
          <p>
            {before.names.length > 0 && tf('Packages you added to the old version are not in this one: {names}.', { names: before.names.join(', ') })}
            {before.more && <> {before.names.length > 0 ? tf('There may have been more.') : tf('Packages you added with pip or npm to the Python or Node.js of the old version are not in this one. Install the ones you need again.')}</>}
            {before.failed.length > 0 && <> {tf('Could not be installed: {names}.', { names: before.failed.join(', ') })}</>}
          </p>
          <div className="rt-foot">
            {before.names.length > 0 && <button type="button" className="btn-mini" disabled={installing || getting || !!busy} onClick={() => run('again')} data-testid="parts-again">{installing ? 'Installing…' : tf('Install them again')}</button>}
            <button type="button" className="btn-mini" disabled={installing || !!busy} onClick={() => run('forget')} data-testid="parts-forget">Dismiss</button>
          </div>
        </div>
      )}
    </div>
  );
}

export default PartsSection;
