import React, { useEffect, useRef, useState } from 'react';
import { RemotePairing } from './RemotePairing.jsx';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';

// Settings → Server & Pairing: use Akron from your phone (item 9). The desktop
// keeps one end-to-end encrypted connection open through akroncode.dev's relay;
// the phone pairs by scanning the QR code (the secret is in the link's #part,
// which never reaches a server). See electron/phone-link.js.
export function PhoneLinkCard({ setNotice }) {
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [err, setErr] = useState('');
  const api = typeof window !== 'undefined' ? window.autobot : null;
  // Hunt 59: the 3-second poll and the user's actions share one counter. A poll that was already on
  // its way when the switch was flipped is dropped, so the switch no longer jumps back for a moment.
  const seqRef = useRef(0);

  useEffect(() => {
    if (!api || !api.phoneStatus) return undefined;
    let alive = true;
    const load = () => {
      const mine = ++seqRef.current;
      api.phoneStatus().then((s) => { if (alive && mine === seqRef.current) setSt(s); }).catch(() => {});
    };
    load();
    const t = setVisibleInterval(load, 3000, { idleMs: 15000 });
    return () => { alive = false; clearVisibleInterval(t); };
  }, []);

  if (!api || !api.phoneStatus) return null;
  const run = async (fn) => {
    const mine = ++seqRef.current;
    setBusy(true); setErr('');
    try {
      const r = await fn();
      if (r && r.ok === false) setErr(r.error || 'The change did not go through.');
      if (mine === seqRef.current && r && typeof r === 'object' && r.ok !== false) setSt(r);
    } catch (e) {
      setErr((e && e.message) || String(e));
    } finally { setBusy(false); }
  };
  const state = !st ? '' : !st.enabled ? 'Off' : st.connected ? (st.phones > 0 ? 'Connected' : 'Connected · waiting for your phone') : (st.error ? `Reconnecting · ${st.error}` : 'Connecting…');

  return (
    <div className="settings-card phone-link-card" data-testid="phone-link-card">
      <h3>Remote Control: use Akron from your phone or any browser</h3>
      <p className="muted" style={{ marginTop: 0 }}>Chat with this computer's Akron from your iPhone or Android phone: see your chats, send messages, watch replies arrive, stop a run, and allow or deny actions. Messages are encrypted end to end; akroncode.dev only passes them along and cannot read them.</p>
      <label className="check">
        <input type="checkbox" checked={Boolean(st && st.enabled)} disabled={busy || !st} onChange={(e) => run(e.target.checked ? api.phoneStart : api.phoneStop)} />
        Keep a connection open for my phone and browsers (Remote Control)
      </label>
      {err && <p className="muted phone-link-warn" role="alert">{err}</p>}
      <p className="muted" style={{ marginTop: 6 }}>While it is on, open <b>{String((st && st.siteUrl) || 'https://akroncode.dev').replace(/^https?:\/\//, '')}/remote</b> in any browser, sign in with this Akron account and choose this computer: Akron asks you here, showing a code to check. Or pair with the QR code or the link below.</p>
      {st && st.enabled && (
        <div className="phone-link-pair">
          <div className="phone-link-side">
            <div className="phone-link-state" role="status">{state}</div>
            {/* Item 87: the code changes every minute and works once; hidden once a device is connected. */}
            <RemotePairing st={st} setNotice={setNotice} />
            <ol className="muted phone-link-steps">
              <li>Scan the code with your phone's camera, or paste the one-time link on the web page.</li>
              <li>Open the page, then add it to your home screen to use it like an app.</li>
            </ol>
            <div className="phone-link-actions">
              {!confirmReset
                ? <button type="button" onClick={() => setConfirmReset(true)}>Unpair all…</button>
                : <button type="button" className="danger" onClick={() => { setConfirmReset(false); run(api.phoneReset); }}>Unpair all phones and browsers</button>}
            </div>
            <p className="muted phone-link-warn">A code or link works once, and only for a minute (the link for 10 minutes), so a photo of an old one is useless. Unpair all if a device you paired is lost.</p>
          </div>
        </div>
      )}
    </div>
  );
}
