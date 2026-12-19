import React, { useCallback, useEffect, useState } from 'react';
import { Logo } from '../utils/appHelpers.jsx';
import { fmtNumber } from '../utils/intl.js';

// Item 79d: the light build's first launch after sign-in, "Setting up Akron". It downloads what the full
// installer carries (agent CLIs, Node / Git / Python, language servers, skills, plugins, Akron Tiny, default
// settings and the protected core), each checked by SHA-256 and signature in the main process
// (electron/light-setup.js). Same look as the sign-in card (.license-gate / .license-card). The full build
// answers { light: false } and this renders the app straight away.
const api = () => (typeof window !== 'undefined' ? window.autobot : null) || {};

const STATE = { queued: 'Queued', downloading: 'Downloading', verifying: 'Checking', installing: 'Installing', done: 'Done', error: 'Failed' };
// The decimal mark follows the UI language (hunt 59).
const mb = (n) => `${fmtNumber(Math.max(0, Number(n) || 0) / 1048576, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;

export function LightSetupGate({ children }) {
  const [st, setSt] = useState(null);
  const [pkgs, setPkgs] = useState({});
  const load = useCallback(async () => {
    const a = api();
    if (!a.lightSetupStatus) { setSt({ light: false }); return null; }
    const s = await a.lightSetupStatus().catch(() => ({ light: false }));
    setSt(s);
    return s;
  }, []);
  const start = useCallback(async () => {
    setSt((s) => ({ ...(s || {}), phase: 'checking', error: '' }));
    const s = await api().lightSetupStart().catch((e) => ({ light: true, phase: 'error', error: String((e && e.message) || e) }));
    if (s) setSt(s);
  }, []);
  useEffect(() => {
    let off = null;
    if (api().onLightSetupEvent) {
      off = api().onLightSetupEvent((ev) => {
        if (ev && ev.type === 'package' && ev.pkg) setPkgs((p) => ({ ...p, [ev.pkg.id]: ev.pkg }));
        if (ev && ev.type === 'phase') setSt((s) => ({ ...(s || {}), phase: ev.phase, error: ev.error || '', code: ev.code || '' }));
        if (ev && ev.type === 'status' && ev.status) setSt(ev.status);
      });
    }
    load().then((s) => { if (s && s.light && !(s.complete && s.coreReady)) start(); });
    return () => { if (off) off(); };
  }, [load, start]);
  if (!st) return null;
  if (!st.light || (st.complete && st.coreReady)) return children;
  const list = Object.values(pkgs);
  const total = list.reduce((n, p) => n + (Number(p.size) || 0), 0);
  const got = list.reduce((n, p) => n + Math.min(Number(p.received) || 0, Number(p.size) || 0), 0);
  const pct = total ? Math.round((got / total) * 100) : 0;
  const busy = st.phase === 'checking' || st.phase === 'downloading';
  return (
    <div className="license-gate" role="dialog" aria-label="Setting up Akron">
      <div className="license-card">
        <div className="license-brand"><Logo size={22} /> Akron Code</div>
        <h1>Setting up Akron</h1>
        <p className="muted">Downloading additional packages. Each one is checked by its hash and signature before it is used.</p>
        <div className="autopick-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${pct}%` }} /></div>
        <p className="muted small" data-no-i18n>{mb(got)} / {mb(total)} · {pct}%</p>
        {list.length > 0 && (
          <div className="license-actions">
            {list.map((p) => (
              <div key={p.id} className="muted small">
                <b data-no-i18n>{p.label || p.id}</b> · <span>{STATE[p.state] || p.state}</span>
                <span data-no-i18n>{p.size ? ` · ${mb(p.received)} / ${mb(p.size)}` : ''}{p.state === 'downloading' && p.speed ? ` · ${mb(p.speed)}/s` : ''}</span>
                {p.state === 'error' && p.error && <div className="license-msg" data-no-i18n>{p.error}</div>}
              </div>
            ))}
          </div>
        )}
        {st.error && <p className="license-msg" role="status" data-no-i18n>{st.error}</p>}
        {(st.phase === 'error' || st.phase === 'paused') && <p className="muted small">Akron Code keeps what is already installed. Setup goes on when you press Retry.</p>}
        <div className="license-actions">
          {busy
            ? <button type="button" onClick={() => api().lightSetupPause()}>Pause</button>
            : <button type="button" className="license-primary" onClick={start}>{st.phase === 'paused' ? 'Resume' : 'Retry'}</button>}
        </div>
      </div>
    </div>
  );
}
