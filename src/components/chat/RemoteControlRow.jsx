import React, { useEffect, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { RemotePairing } from '../settings/RemotePairing.jsx';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';

// Item 82: the Environment panel's "Remote Control" switch turns on the real link (the same as
// Settings → Server & Pairing): akroncode.dev/remote in any browser, signed in with this Akron
// account (the owner allows it here, checking a code) or with the code, and the phone app.
// Everything stays end-to-end encrypted; akroncode.dev only passes it along.
export function RemoteControlRow({ setNotice }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!api || !api.phoneStatus) return undefined;
    let alive = true;
    let known = false;
    let retry = null;
    // Item 87 F6 (hand test 12:36): for the first seconds after start the status call is refused
    // while the license check runs; the switch then drew "off" for up to 4 s although Remote Control
    // was on. Until the first answer it shows "checking", and a refused first call is retried in 1 s.
    const load = () => api.phoneStatus().then((s) => { if (alive) { known = true; setSt(s); } }).catch(() => {
      if (alive && !known && !retry) retry = setTimeout(() => { retry = null; load(); }, 1000);
    });
    load();
    const t = setVisibleInterval(load, 4000, { idleMs: 20000 }); // item 46r: paused while hidden, slower while nobody is at the computer
    return () => { alive = false; clearVisibleInterval(t); if (retry) clearTimeout(retry); };
  }, []);

  if (!api || !api.phoneStatus) return null;
  const on = Boolean(st && st.enabled);
  const site = String((st && st.siteUrl) || 'https://akroncode.dev').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const s = await (on ? api.phoneStop() : api.phoneStart());
      setSt(s);
      // 87 F9 (hand test 13:13): a notice shows two lines, and "…open 127.0.0.1:8787/remote in any browser and…" was cut.
      if (setNotice) setNotice(on ? 'Remote Control is off.' : `Remote Control is on. Open ${site}/remote and sign in.`);
    } catch (e) {
      if (setNotice) setNotice(`Remote Control: ${(e && e.message) || e}`);
    } finally { setBusy(false); }
  };
  // Hand test of item 82, 4 Dec 06:30: after the account server dropped this computer's sign-in the
  // card said "Sign in … here first" with nothing to click. "Sign in" checks the account now: a
  // computer the server no longer accepts is signed out and Akron's own sign-in screen opens.
  const signIn = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const s = api.licenseRefresh ? await api.licenseRefresh() : null;
      try { window.dispatchEvent(new Event('akron-license-check')); } catch (_) {}
      if (s && s.allowed && s.email && setNotice) setNotice(s.offline ? `Could not reach ${site}. Check the connection and try again.` : `Signed in as ${s.email}. Remote Control connects in a moment.`);
      setSt(await api.phoneStatus());
    } catch (e) {
      if (setNotice) setNotice(`Sign in: ${(e && e.message) || e}`);
    } finally { setBusy(false); }
  };
  // With a device connected, RemotePairing says how many (item 87); the line says only the link's state.
  const state = !on ? '' : st.connected ? (st.phones > 0 ? 'Connected' : 'Ready · nothing connected yet') : (st.error ? 'Reconnecting…' : 'Connecting…');
  const approve = Boolean(st && st.approve !== false);
  const setApprove = async () => {
    if (busy || !api.phoneApprove) return;
    setBusy(true);
    try { setSt(await api.phoneApprove(!approve)); } catch (e) { if (setNotice) setNotice(`Remote Control: ${(e && e.message) || e}`); } finally { setBusy(false); }
  };
  const signedOut = Boolean(st && st.signin && st.signin.signedIn === false);

  return (
    <>
      <button type="button" className="env-crow env-click" onClick={toggle} disabled={busy || !st} role="switch" aria-checked={on} aria-busy={!st} title={st ? `Use Akron on this computer from any browser or your phone (${site}/remote)` : 'Checking Remote Control…'} data-testid="env-remote-link-toggle">
        <Icon name="Computer" size={15} />
        <span className="env-crow-label">Remote Control</span>
        <span className={'env-switch' + (on ? ' on' : '') + (st ? '' : ' wait')}><span /></span>
      </button>
      {on && api.phoneApprove && (
        <button type="button" className="env-crow env-click" onClick={setApprove} disabled={busy} role="switch" aria-checked={approve} data-testid="env-phone-approve" title="Off: the phone and the browser can still say no, but not yes">
          <Icon name="LockShield" size={15} />
          <span className="env-crow-label">Approve from phone</span>
          <span className={'env-switch' + (approve ? ' on' : '')}><span /></span>
        </button>
      )}
      {on && (
        <div className="env-remote-card" data-testid="env-remote-link-card">
          <div className="env-remote-state" role="status">{state}</div>
          {/* Item 87: a code that changes every minute and works once; hidden once connected. */}
          <RemotePairing st={st} compact setNotice={setNotice} />
          {signedOut && <div className="env-remote-text muted">This computer is signed out of your Akron account, so only the code or the one-time link connects. <button type="button" className="env-link" onClick={signIn} disabled={busy} data-testid="env-remote-signin">Sign in</button></div>}
        </div>
      )}
    </>
  );
}
