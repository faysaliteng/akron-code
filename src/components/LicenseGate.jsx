import React, { useCallback, useEffect, useState } from 'react';
import { Logo } from '../utils/appHelpers.jsx';

// Sign-in gate: Akron Code needs an Akron account (akroncode.dev). New accounts get a
// 30-day trial with every feature; after it the app keeps working as Free, or the account
// buys Pro or Lifetime (docs/PLANS-V2.md). Only a suspended account is stopped here. The main process
// (electron/license.js) keeps the device token and a cached license so short
// outages never lock anyone out.
const api = () => (typeof window !== 'undefined' ? window.autobot : null) || {};

function openUrl(u) { try { (api().openExternal || window.open)(u); } catch (_) {} }

export function LicenseGate({ children }) {
  const [st, setSt] = useState(null);
  const load = useCallback(async () => {
    const a = api();
    if (!a.licenseStatus) { setSt({ allowed: true }); return; }
    const s0 = await a.licenseStatus().catch(() => ({ allowed: true }));
    setSt(s0);
    if (s0 && s0.gate && s0.email) { const s1 = await a.licenseRefresh().catch(() => null); if (s1) setSt(s1); }
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 6 * 3600 * 1000); return () => clearInterval(t); }, [load]);
  // Asked to check now (Remote Control's "Sign in" after the server dropped this computer).
  useEffect(() => { const f = () => load(); window.addEventListener('akron-license-check', f); return () => window.removeEventListener('akron-license-check', f); }, [load]);
  if (!st) return null;
  if (st.allowed) return children;
  return <SignInScreen st={st} onDone={setSt} />;
}

function SignInScreen({ st, onDone }) {
  const expired = st.email && st.reason !== 'signed-out';
  const [mode, setMode] = useState('password'); // password (default) | code
  const [step, setStep] = useState('email'); // email | code
  const [email, setEmail] = useState(st.email || '');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [deviceLimit, setDeviceLimit] = useState(false);
  const [needTotp, setNeedTotp] = useState(false); // account has 2FA: ask for the authenticator code
  const [totp, setTotp] = useState('');
  const run = async (fn) => { setBusy(true); setMsg(''); try { await fn(); } finally { setBusy(false); } };
  const sendCode = () => run(async () => {
    const r = await api().licenseStart(email);
    if (r && r.ok) { setStep('code'); setMsg(`We emailed a 6-digit code to ${email.trim()}.`); } else setMsg((r && r.message) || 'Could not send the code.');
  });
  const verify = () => run(async () => {
    const r = await api().licenseVerify(email, code, needTotp ? { totp } : {});
    if (r && (r.code === 'totp_required' || r.code === 'totp_invalid')) setNeedTotp(true);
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
              <button type="button" onClick={async () => { const r = await api().licenseRefresh(); if (r) onDone(r); }}>I've paid — check again</button>
              <button type="button" className="license-link" onClick={async () => onDone(await api().licenseSignOut())}>Use another account</button>
            </div>
          </>
        ) : (
          <>
            <h1>Sign in to Akron Code</h1>
            <p className="muted">You stay signed in on this computer until you sign out. New here? <button type="button" className="license-link" onClick={() => openUrl(st.signupUrl)}>Create an account</button> — your first 30 days are free, no card needed.</p>
            {mode === 'code' && step === 'email' && (
              <form onSubmit={(e) => { e.preventDefault(); sendCode(); }}>
                <label>Email<input type="email" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" /></label>
                <button type="submit" className="license-primary" disabled={busy || !email.trim()}>{busy ? 'Sending…' : 'Email me a sign-in code'}</button>
              </form>
            )}
            {mode === 'code' && step === 'code' && (
              <form onSubmit={(e) => { e.preventDefault(); verify(); }}>
                <label>6-digit code<input inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="123456" /></label>
                {needTotp && <label>Authenticator code<input name="totp" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={11} placeholder="6-digit code or a recovery code" value={totp} onChange={(e) => setTotp(e.target.value.replace(/[^\dA-Za-z-]/g, ''))} /></label>}
                <button type="submit" className="license-primary" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Sign in'}</button>
                <button type="button" className="license-link" onClick={() => { setStep('email'); setCode(''); }}>Use a different email</button>
              </form>
            )}
            {mode === 'password' && (
              <form onSubmit={(e) => { e.preventDefault(); withPassword(e.currentTarget); }}>
                <label>Email<input type="email" name="email" autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
                <label>Password<input type="password" name="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>
                {needTotp && <label>Authenticator code<input name="totp" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={11} placeholder="6-digit code or a recovery code" value={totp} onChange={(e) => setTotp(e.target.value.replace(/[^\dA-Za-z-]/g, ''))} /></label>}
                <button type="submit" className="license-primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
                <button type="button" className="license-link" onClick={() => openUrl(String(st.signupUrl || '').replace(/\/signup$/, '/forgot'))}>Forgot password?</button>
              </form>
            )}
            <button type="button" className="license-link" onClick={() => { setMode(mode === 'code' ? 'password' : 'code'); setMsg(''); setStep('email'); }}>
              {mode === 'code' ? 'Sign in with a password instead' : 'Email me a code instead'}
            </button>
          </>
        )}
        {msg && <p className="license-msg" role="status">{msg}</p>}
        {deviceLimit && mode === 'password' && (
          <button type="button" className="license-primary" disabled={busy} onClick={(e) => withPassword(e.currentTarget.closest('.license-card').querySelector('form'), true)}>
            Sign out the oldest computer and continue
          </button>
        )}
        {st.offline && <p className="muted small">Can't reach akroncode.dev right now — check your connection.</p>}
      </div>
      <p className="license-foot">Akron Code by Akronlogic.com · <button type="button" className="license-link" onClick={() => openUrl('https://akroncode.dev/privacy')}>Privacy</button> · <button type="button" className="license-link" onClick={() => openUrl('https://akroncode.dev/terms')}>Terms</button></p>
    </div>
  );
}
