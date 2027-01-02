import React, { useCallback, useEffect, useState } from 'react';
import { AddDocsDialog } from '../chat/AddDocsDialog.jsx';
import { fmtDateTime } from '../../utils/intl.js';

// Settings › Memory & Notebooks › Docs: the documentation sites indexed for @docs (electron/docs-index.js),
// with their state, Re-index, Stop and Remove. While one is indexing the list refreshes every 1.5 s, while one waits
// for its site (status "interrupted": Akron tries again by itself) every 15 s.
export function DocsIndexCard({ Icon, setNotice }) {
  const [sources, setSources] = useState(null);
  const [addOpen, setAddOpen] = useState(false);
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const load = useCallback(() => {
    if (!api || !api.docsList) { setSources([]); return; }
    api.docsList().then((r) => setSources((r && r.sources) || [])).catch(() => setSources([]));
  }, [api]);
  useEffect(load, [load]);
  const busy = (sources || []).some((s) => s.running || s.status === 'indexing' || s.status === 'queued');
  const waits = (sources || []).some((s) => s.status === 'interrupted');
  useEffect(() => {
    if (!busy && !waits) return undefined;
    const t = setInterval(load, busy ? 1500 : 15000);
    return () => clearInterval(t);
  }, [busy, waits, load]);
  const act = async (fn, name) => {
    if (!api || !api[fn]) return;
    const r = await api[fn](name).catch((e) => ({ ok: false, error: e && e.message }));
    if (r && r.ok === false && r.error && setNotice) setNotice(r.error);
    load();
  };
  return (
    <div className="settings-card" data-testid="docs-index-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <h3 style={{ margin: 0 }}>{Icon ? <Icon name="BookText" size={14} /> : null} Docs</h3>
        <button type="button" className="btn-mini" onClick={() => setAddOpen(true)} data-testid="docs-add">+ Add docs</button>
      </div>
      <p className="muted" style={{ marginTop: 6 }}>Documentation sites indexed on this computer. Mention one with @docs in a message and the best matching passages go with it. Crawling follows each site's robots.txt and reads one page at a time. Turn it off under Network &amp; Privacy (Docs indexing).</p>
      {sources && sources.length === 0 && <div className="muted">No docs yet.</div>}
      {(sources || []).map((s) => (
        <div key={s.name} className="docs-row" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0', borderTop: '1px solid var(--border)' }}>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div data-no-i18n=""><b>@docs:{s.name}</b> <span className="muted">· {s.url}</span></div>
            <div className="muted" style={{ fontSize: 12 }} data-no-i18n="">
              {s.status}{s.pages ? ` · ${s.pages} pages · ${s.chunks} passages` : ''}{s.skipped ? ` · ${s.skipped} skipped` : ''}{s.indexedAt ? ` · ${fmtDateTime(s.indexedAt)}` : ''}
            </div>
            {s.error ? <div className="clone-err">{s.error}</div> : null}
          </div>
          {s.running || s.status === 'indexing' || s.status === 'interrupted'
            ? <button type="button" className="btn-mini" onClick={() => act('docsStop', s.name)}>Stop</button>
            : <button type="button" className="btn-mini" onClick={() => act('docsReindex', s.name)}>Re-index</button>}
          <button type="button" className="btn-mini" title="Remove these docs and their index" onClick={() => act('docsRemove', s.name)}>Remove</button>
        </div>
      ))}
      <AddDocsDialog open={addOpen} onClose={() => setAddOpen(false)} onAdded={(name) => { setAddOpen(false); if (setNotice) setNotice('Indexing @docs:' + name + ' in the background.'); load(); }} Icon={Icon} />
    </div>
  );
}
