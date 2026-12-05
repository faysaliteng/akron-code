import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';

// Item 87 (owner, 4 Dec 10:43): the Remote Control code changes every minute and works once
// (electron/phone-invite.js); once a phone or browser is connected the code is hidden and the
// card says how many are connected, with "+ New connection" to show a code again.
// Used by the Environment panel (compact) and Settings → Server & Pairing.

/** Whole seconds until `expiresAt` (never below 0). */
export function secondsLeft(expiresAt, now = Date.now()) {
  return Math.max(0, Math.ceil((Number(expiresAt) - now) / 1000));
}

/** 'connected' (who is connected, + New connection), 'code' (the changing code) or 'wait' (nothing:
 *  the link is still connecting). Item 87 F10 (hand test 4 Dec, 14:26): for the first seconds after
 *  every start the card showed a fresh code under "Connecting…", then folded to "1 device connected"
 *  when the paired page came back. A code works only once this computer is on the link, so until
 *  then the card shows only its state ("+ New connection" still shows one). */
export function pairingView({ phones = 0, adding = false, connected = true } = {}) {
  if (adding) return 'code';
  if (phones > 0) return 'connected';
  return connected ? 'code' : 'wait';
}

export function RemotePairing({ st, compact = false, setNotice }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [adding, setAdding] = useState(false);
  const [inv, setInv] = useState(null);
  const [now, setNow] = useState(Date.now());
  const invRef = useRef(null);
  const phones = Number((st && st.phones) || 0);
  const on = Boolean(st && st.enabled);
  const view = pairingView({ phones, adding, connected: Boolean(st && st.connected) });
  const site = String((st && st.siteUrl) || 'https://akroncode.dev').replace(/^https?:\/\//, '').replace(/\/+$/, '');

  // A device joined while the code was showing for a new connection: back to "connected".
  const lastPhones = useRef(phones);
  useEffect(() => {
    if (phones > lastPhones.current && adding) {
      setAdding(false);
      if (setNotice) setNotice('A new device is connected to Remote Control.');
    }
    lastPhones.current = phones;
  }, [phones]);

  // The code: asked for while it shows, and again as soon as it runs out (a new one every minute).
  useEffect(() => {
    if (!on || view !== 'code' || !api || !api.phoneInvite) { invRef.current = null; setInv(null); return undefined; }
    let alive = true;
    let asking = false;
    const load = () => {
      if (asking) return;
      asking = true;
      // F5: the clock is read again with each code; it last ticked when the code was shown before,
      // so the first second read "New code in 75 s".
      api.phoneInvite().then((r) => { if (alive && r && r.ok) { invRef.current = r; setInv(r); setNow(Date.now()); } }).catch(() => {}).finally(() => { asking = false; });
    };
    setNow(Date.now());
    load();
    // A device used the code on screen: show the next one at once, not when its minute ends.
    const off = api.onEvent ? api.onEvent((evt) => { if (evt && evt.type === 'phone-joined') { invRef.current = null; load(); } }) : null;
    const t = setVisibleInterval(() => {
      const n = Date.now();
      setNow(n);
      const cur = invRef.current;
      if (!cur || n >= cur.expiresAt) load();
    }, 1000);
    return () => { alive = false; clearVisibleInterval(t); if (typeof off === 'function') off(); };
  }, [on, view]);

  if (!api || !on || view === 'wait') return null;

  const copy = async () => {
    try {
      const r = api.phoneInviteLink ? await api.phoneInviteLink() : null;
      if (!r || !r.ok) { if (setNotice) setNotice((r && r.error) || 'Could not make a link.'); return; }
      await navigator.clipboard.writeText(r.url);
      // 87 F8 (hand test 13:02): a notice shows two lines, and the longer text ended in "…or paste it o…".
      if (setNotice) setNotice('Link copied. Open it on your phone within 10 minutes; it works once.');
    } catch (_) { if (setNotice) setNotice('Could not copy the link.'); }
  };

  if (view === 'connected') {
    return (
      <div className={'rp rp-connected' + (compact ? ' compact' : '')} data-testid="remote-connected">
        <span className="rp-dot" aria-hidden="true" />
        <span className="rp-count">{phones === 1 ? '1 device connected' : `${phones} devices connected`}</span>
        <button type="button" className="rp-new" onClick={() => setAdding(true)} data-testid="remote-new-connection">
          <Icon name="Plus" size={13} /> New connection
        </button>
      </div>
    );
  }

  const left = inv ? secondsLeft(inv.expiresAt, now) : 0;
  const size = compact ? 84 : 180;
  return (
    <div className={'rp rp-code' + (compact ? ' compact' : '')} data-testid="remote-code">
      {inv && inv.qr
        ? <img className="rp-qr" src={inv.qr} width={size} height={size} alt="QR code to connect a phone; it changes every minute" />
        : <span className="rp-qr rp-qr-wait" style={{ width: size, height: size }} aria-hidden="true" />}
      <div className="rp-text">
        <div>Scan this code with your phone, or open <b>{site}/remote</b> in any browser and sign in.</div>
        <div className="rp-timer" aria-live="off">{inv ? `New code in ${left} s · each code works once` : 'Making a code…'}</div>
        <div className="rp-actions">
          <button type="button" className="env-action" onClick={copy} data-testid="remote-copy-link"><Icon name="Copy" size={13} /> Copy one-time link</button>
          {adding && <button type="button" className="env-action" onClick={() => setAdding(false)} data-testid="remote-new-done">Done</button>}
        </div>
      </div>
    </div>
  );
}
