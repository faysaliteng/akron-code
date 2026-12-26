import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createLatestGate } from '../utils/r0-hunt59.js';
import { Logo } from '../utils/appHelpers.jsx';
import { LightSetupGate } from './LightSetup.jsx';
import { tf } from '../i18n-dom.js';

// Sign-in gate: Akron Code needs an Akron account (akroncode.dev). Akron Code is free, every
// feature, for ever; Pro ($10/month or $96/year) only adds Akron's hosted decision maker. Only a
// suspended or unverified account is stopped here. The main process
// (electron/license.js) keeps the device token and a cached license so short
// outages never lock anyone out.
const api = () => (typeof window !== 'undefined' ? window.autobot : null) || {};

function openUrl(u) { try { (api().openExternal || window.open)(u); } catch (_) {} }

export function LicenseGate({ children }) {
  const [st, setSt] = useState(null);
  // Hunt 59: a status check that answers after a newer one, or after a sign-in finished, is dropped
  // (a slow network refresh flipped the app back to "Check your Akron account" right after sign-in).
  const gateRef = useRef(null);
  if (!gateRef.current) gateRef.current = createLatestGate();
  const load = useCallback(async () => {
    const a = api();
    const gate = gateRef.current;
    const n = gate.next();
    if (!a.licenseStatus) { setSt({ allowed: true }); return; }
    const s0 = await a.licenseStatus().catch(() => ({ allowed: true }));
    if (!gate.isLatest(n)) return;
    setSt(s0);
    // Hunt 60: also when account.json was unreadable but the device still holds its sign-in (stateUnreadable).
    if (s0 && s0.gate && (s0.email || s0.stateUnreadable)) {
      const s1 = await a.licenseRefresh().catch(() => null);
      if (s1 && gate.isLatest(n)) setSt(s1);
    }
  }, []);
  const signedIn = useCallback((r) => { gateRef.current.bump(); setSt(r); }, []);
  useEffect(() => { load(); const t = setInterval(load, 6 * 3600 * 1000); return () => clearInterval(t); }, [load]);
  // Asked to check now (Remote Control's "Sign in" after the server dropped this computer).
  useEffect(() => { const f = () => load(); window.addEventListener('akron-license-check', f); return () => window.removeEventListener('akron-license-check', f); }, [load]);
  if (!st) return null;
  if (st.allowed) return <LightSetupGate>{children}</LightSetupGate>; // item 79d: light build only
  return <SignInScreen st={st} onDone={signedIn} />;
}

// Hunt 45: a signed-out app can still update itself (the fix for a sign-in problem may be the update). The main
// process checks its own feed, verifies the signed checksum list and installs only that file.
function UpdateLink() {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [found, setFound] = useState(null);
  if (!api().updateCheck) return null;
  const check = async () => {
    setBusy(true); setNote('');
    try {
      const r = await api().updateCheck({});
      if (!r || !r.ok) setNote((r && r.error) || 'Could not check for updates.');
      // Hunt 60 r22: a Microsoft Store copy says where its updates come from, not "is up to date".
      else if (r.storeManaged && r.message) setNote(r.message);
      else if (!r.updateAvailable) setNote(`Akron Code v${r.currentVersion || ''} is up to date.`);
      else if (!r.asset) setNote(r.message || `v${r.latestVersion} has no build for this computer yet.`);
      else { setFound(r); setNote(`Akron Code v${r.latestVersion} is available.`); }
    } finally { setBusy(false); }
  };
  const install = async (force = false) => {
    setBusy(true);
    try {
      const d = await api().updateDownload({});
      if (!d || !d.ok) { setNote((d && d.error) || 'The download did not finish.'); return; }
      const a = await api().updateApply(d.path, force ? { force: true } : {});
      if (a && a.busy) setNote('Work is still running. Install anyway from Settings → Runtimes & Updates.');
      else if (!a || !a.ok) setNote((a && a.error) || 'The update could not be installed.');
      else setNote('Installing the update…');
    } finally { setBusy(false); }
  };
  return (
    <p className="muted small">
      <button type="button" className="license-link" disabled={busy} onClick={check}>{busy ? 'Checking…' : 'Check for updates'}</button>
      {note && <> {note}</>}
      {found && found.asset && <> <button type="button" className="license-link" disabled={busy} onClick={() => install(false)}>Download and install</button></>}
    </p>
  );
}

function SignInScreen({ st, onDone }) {
  // needs-sign-in (hunt 45): the account is on file but this computer lost its sign-in: show the sign-in form.
  const expired = st.email && st.reason !== 'signed-out' && st.reason !== 'needs-sign-in';
  const [mode, setMode] = useState('password'); // password (default) | code
  const [step, setStep] = useState('email'); // email | code
  const [email, setEmail] = useState(st.email || '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(st.reason !== 'needs-sign-in' ? '' : st.signInAgain && st.email
    ? tf('Akron Code is no longer signed in as {email} on this computer. Sign in again to keep your plan.', { email: st.email })
    : (st.message || 'Sign in again to keep your plan.'));
  const [deviceLimit, setDeviceLimit] = useState(false);
  const [linkLimit, setLinkLimit] = useState(false); // browser sign-in hit the device limit (hunt 45)
  const [needTotp, setNeedTotp] = useState(false); // account has 2FA: ask for the authenticator code
  const [totp, setTotp] = useState('');
  // Browser sign-in (organisations that require single sign-on): the code to compare and the page to open.
  const [link, setLink] = useState(null);
  useEffect(() => {
    if (!link || !api().licenseLinkPoll) return undefined;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      const r = await api().licenseLinkPoll().catch(() => ({ pending: true, retry: true }));
      if (stop) return;
      if (r && r.ok) { onDone(r); return; }
      // A network hiccup or a busy server keeps waiting (hunt 45); only the server's final answer stops.
      if (r && r.pending) { setTimeout(tick, (r.retry ? Math.max(5, link.interval) : link.interval) * 1000); return; }
      setLinkLimit(Boolean(r && r.code === 'device_limit'));
      setLink(null); setMsg((r && r.message) || 'The browser sign-in did not finish. Start again.');
    };
    const t = setTimeout(tick, link.interval * 1000);
    return () => { stop = true; clearTimeout(t); };
  }, [link, onDone]);
  // Same approved browser sign-in, now signing out the oldest computer (no password needed in this mode).
  const linkReplaceOldest = () => run(async () => {
    const r = api().licenseLinkPoll ? await api().licenseLinkPoll({ replaceOldest: true }).catch(() => null) : null;
    if (r && r.ok) { setLinkLimit(false); onDone(r); return; }
    if (!r || r.code !== 'device_limit') setLinkLimit(false);
    setMsg((r && r.message) || 'The browser sign-in did not finish. Start again.');
  });
  const withBrowser = () => run(async () => {
    setLinkLimit(false);
    const r = api().licenseLinkStart ? await api().licenseLinkStart() : null;
    if (!r || !r.ok) { setMsg((r && r.message) || 'Could not start the browser sign-in.'); return; }
    setLink(r);
    openUrl(r.url);
  });
  // Organisations that require SSO refuse a code or password sign-in with sso_required.
  const ssoHint = (r) => r && r.code === 'sso_required';
  const run = async (fn) => { setBusy(true); setMsg(''); try { await fn(); } finally { setBusy(false); } };
  const sendCode = () => run(async () => {
    const r = await api().licenseStart(email);
    if (r && r.ok) { setStep('code'); setMsg(`We emailed a 6-digit code to ${email.trim()}.`); } else setMsg((r && r.message) || 'Could not send the code.');
  });
  const verify = () => run(async () => {
    const r = await api().licenseVerify(email, code, needTotp ? { totp } : {});
    if (r && (r.code === 'totp_required' || r.code === 'totp_invalid')) setNeedTotp(true);
    if (ssoHint(r)) { setMsg(r.message); withBrowser(); return; }
    if (r && r.ok) onDone(r); else setMsg((r && r.message) || 'That code did not work.');
  });
  // Reads the fields themselves on submit, so password managers and autofill that set
  // values without key events still work.
  const withPassword = (form, replaceOldest = false) => run(async () => {
    const fd = form ? new FormData(form) : null;
    const em = String((fd && fd.get('email')) || email).trim();
    const pw = String((fd && fd.get('password')) || password);
    if (!em || !pw) { setMsg('Enter your email and password.'); return; }
    const fdTotp = String((fd && fd.get('totp')) || totp).replace(/\s+/g, '');
    const r = await api().licensePassword(em, pw, { ...(replaceOldest ? { replaceOldest: true } : {}), ...(fdTotp ? { totp: fdTotp } : {}) });
    setDeviceLimit(Boolean(r && r.code === 'device_limit'));
    if (r && (r.code === 'totp_required' || r.code === 'totp_invalid')) setNeedTotp(true);
    if (ssoHint(r)) { setMsg(r.message); withBrowser(); return; }
    // Many wrong passwords for this account (from anywhere): akroncode.dev emails a code instead (hunt 45). Go to
    // the code step for this address; the person types the emailed code there.
    if (r && r.code === 'code_required') { setEmail(em); setMode('code'); setStep('code'); setCode(''); setMsg(r.message || `Check your email: we sent a 6-digit code to ${em}.`); return; }
    if (r && r.ok) onDone(r); else setMsg((r && r.message) || 'Wrong email or password.');
  });
  const lic = st.license || {};
  return (
    <div className="license-gate" role="dialog" aria-label="Sign in to Akron Code">
      <div className="license-card">
        <div className="license-brand"><Logo size={22} /> Akron Code</div>
        {expired ? (
          <>
            <h1>{lic.status === 'suspended' || st.reason === 'suspended' ? 'Your account is suspended' : 'Check your Akron account'}</h1>
            <p className="muted">Signed in as <b>{st.email}</b>. {lic.status === 'suspended' || st.reason === 'suspended' ? 'Write to support@akroncode.dev and we will sort it out.' : 'Open your account to see your plan, then check again.'}</p>
            <div className="license-actions">
              <button type="button" className="license-primary" onClick={() => openUrl(st.accountUrl || st.billingUrl)}>Open your account</button>
              <button type="button" onClick={async () => { const r = await api().licenseRefresh(); if (r) onDone(r); }}>Check again</button>
              <button type="button" className="license-link" onClick={async () => onDone(await api().licenseSignOut())}>Use another account</button>
            </div>
          </>
        ) : (
          <>
            <h1>Sign in to Akron Code</h1>
            <p className="muted">You stay signed in on this computer until you sign out. New here? <button type="button" className="license-link" onClick={() => openUrl(st.signupUrl)}>Create an account</button> — Akron Code is free, no card needed.</p>
            {link && (
              <div className="license-link-box" role="status">
                <p>Finish signing in with your browser, through your organisation's identity provider. Check that the browser shows this code:</p>
                <p className="license-code"><b>{link.userCode}</b></p>
                <div className="license-actions">
                  <button type="button" className="license-primary" onClick={() => openUrl(link.url)}>Open the browser again</button>
                  <button type="button" className="license-link" onClick={() => setLink(null)}>Cancel</button>
                </div>
              </div>
            )}
            {!link && mode === 'code' && step === 'email' && (
              <form onSubmit={(e) => { e.preventDefault(); sendCode(); }}>
                <label>Email<input type="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" /></label>
                <button type="submit" className="license-primary" disabled={busy || !email.trim()}>{busy ? 'Sending…' : 'Email me a sign-in code'}</button>
              </form>
            )}
            {!link && mode === 'code' && step === 'code' && (
              <form onSubmit={(e) => { e.preventDefault(); verify(); }}>
                <label>6-digit code<input inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="123456" /></label>
                {needTotp && <label>Authenticator code<input name="totp" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={11} placeholder="6-digit code or a recovery code" value={totp} onChange={(e) => setTotp(e.target.value.replace(/[^\dA-Za-z-]/g, ''))} /></label>}
                <button type="submit" className="license-primary" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Sign in'}</button>
                <button type="button" className="license-link" onClick={() => { setStep('email'); setCode(''); }}>Use a different email</button>
              </form>
            )}
            {!link && mode === 'password' && (
              <form onSubmit={(e) => { e.preventDefault(); withPassword(e.currentTarget); }}>
                <label>Email<input type="email" name="email" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
                <label>Password<input type="password" name="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
                {needTotp && <label>Authenticator code<input name="totp" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={11} placeholder="6-digit code or a recovery code" value={totp} onChange={(e) => setTotp(e.target.value.replace(/[^\dA-Za-z-]/g, ''))} /></label>}
                <button type="submit" className="license-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
                <button type="button" className="license-link" onClick={() => openUrl(String(st.signupUrl || '').replace(/\/signup$/, '/forgot'))}>Forgot password?</button>
              </form>
            )}
            {!link && (
              <button type="button" className="license-link" onClick={() => { setMode(mode === 'code' ? 'password' : 'code'); setMsg(''); setStep('email'); }}>
                {mode === 'code' ? 'Sign in with a password instead' : 'Email me a code instead'}
              </button>
            )}
            {!link && <button type="button" className="license-link" disabled={busy} onClick={withBrowser}>Sign in with your browser (single sign-on)</button>}
          </>
        )}
        {msg && <p className="license-msg" role="status">{msg}</p>}
        {linkLimit && !link && (
          <button type="button" className="license-primary" disabled={busy} onClick={linkReplaceOldest}>
            Sign out the oldest computer
          </button>
        )}
        {deviceLimit && mode === 'password' && (
          <button type="button" className="license-primary" disabled={busy} onClick={(e) => withPassword(e.currentTarget.closest('.license-card').querySelector('form'), true)}>
            Sign out the oldest computer and continue
          </button>
        )}
        {st.offline && <p className="muted small">Can't reach akroncode.dev right now — check your connection.</p>}
        <UpdateLink />
      </div>
      <p className="license-foot">Akron Code by Akronlogic.com · <button type="button" className="license-link" onClick={() => openUrl('https://akroncode.dev/privacy')}>Privacy</button> · <button type="button" className="license-link" onClick={() => openUrl('https://akroncode.dev/terms')}>Terms</button></p>
    </div>
  );
}
