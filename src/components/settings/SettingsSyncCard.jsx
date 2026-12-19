import React, { useEffect, useState } from 'react';
import { fmtDateTime } from '../../utils/intl.js';

// Settings › System › Settings sync (electron/settings-sync.js): settings, keybindings, skills and
// custom commands, end-to-end encrypted with a passphrase, through the user's Akron account.
// Off until the user turns it on. Never API keys or other secrets.
const SECTIONS = [
  { id: 'settings', label: 'Settings' },
  { id: 'keybindings', label: 'Keybindings' },
  { id: 'skills', label: 'Skills' },
  { id: 'commands', label: 'Custom commands' },
];
const RESULTS = [
  { id: 'same', label: 'Up to date' },
  { id: 'pushed', label: 'Sent from this computer' },
  { id: 'pulled', label: 'Taken from your account' },
  { id: 'merged', label: 'Merged' },
];
const labelOf = (list, id) => ((list.find((x) => x.id === id) || {}).label || id);

function when(ts) {
  if (!ts) return '';
  try { return fmtDateTime(ts); } catch (_) { return ''; }
}

export function SettingsSyncCard({ setNotice }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [st, setSt] = useState(null);
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [last, setLast] = useState(null);
  const [newPass, setNewPass] = useState('');

  const load = () => { if (api && api.settingsSyncStatus) api.settingsSyncStatus().then((s) => setSt(s || null)).catch(() => {}); };
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps
  // An automatic sync that stopped (passphrase changed elsewhere, synced copy deleted there) shows here at once.
  useEffect(() => (api && api.onSettingsSyncProblem ? api.onSettingsSyncProblem(() => load()) : undefined), []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!api || !api.settingsSyncStatus || !st) return null;

  const run = async (what, fn) => {
    setBusy(what);
    setError('');
    try {
      const r = await fn();
      if (r && r.ok === false && !r.declined) setError(r.error || 'Settings sync failed.');
      else setLast(r || null);
      if (r && r.status) setSt(r.status); else load();
      return r;
    } catch (e) {
      setError(String((e && e.message) || e));
      return null;
    } finally { setBusy(''); }
  };

  const turnOn = async () => {
    if (pass.length < 8) { setError('Use a sync passphrase of at least 8 characters.'); return; }
    if (pass !== pass2) { setError('The two passphrases are not the same.'); return; }
    const r = await run('on', () => api.settingsSyncEnable({ passphrase: pass }));
    if (r && r.ok !== false) { setPass(''); setPass2(''); if (setNotice) setNotice('Settings sync is on.'); }
  };
  const usePassphrase = async () => {
    if (newPass.length < 8) { setError('Use a sync passphrase of at least 8 characters.'); return; }
    const r = await run('newpass', () => api.settingsSyncUpdatePassphrase({ passphrase: newPass }));
    if (r && r.ok !== false) { setNewPass(''); if (setNotice) setNotice('Settings sync is on again with the new passphrase.'); }
  };
  const wipe = async () => {
    if (!window.confirm('Delete your synced settings, keybindings, skills and commands from akroncode.dev? Nothing on this computer is deleted. Sync turns off here; other computers stop syncing until you turn it on again.')) return;
    const r = await run('wipe', () => api.settingsSyncWipeRemote());
    if (r && r.ok !== false && setNotice) setNotice('Synced data deleted from akroncode.dev.');
  };

  const result = (last && last.sections ? last : null) || st.lastResult;
  const conflicts = (result && result.conflicts) || [];
  // The last automatic sync failed: say why here instead of failing silently.
  const lastError = !error && st.lastResult && st.lastResult.ok === false && !st.passphraseChanged ? st.lastResult.error : '';
  return (
    <div className="settings-card" data-testid="settings-sync-card">
      <h3>Settings sync</h3>
      <p className="muted" style={{ marginTop: 0 }}>Keep your settings, keybindings, skills and custom commands the same on every computer where you use your Akron account. Everything is encrypted on this computer with your sync passphrase before it leaves, and Akron stores only the encrypted copy. API keys, sign-ins and other secrets are never synced.</p>
      {!st.netAllowed && <p className="muted">Settings sync is turned off in Settings › Permissions &amp; Privacy › Network &amp; Privacy.</p>}
      {st.netAllowed && !st.signedIn && <p className="muted">Sign in to your Akron account in Settings › Account to use settings sync.</p>}

      {st.netAllowed && st.signedIn && !st.enabled && (
        <div style={{ display: 'grid', gap: 8 }}>
          <label>Sync passphrase
            <input type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} aria-label="Sync passphrase" data-testid="sync-pass" />
          </label>
          <label>Type it again
            <input type="password" autoComplete="new-password" value={pass2} onChange={(e) => setPass2(e.target.value)} aria-label="Confirm sync passphrase" data-testid="sync-pass2" />
          </label>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>Use the same passphrase on each computer. It cannot be recovered: if you forget it, delete the synced data and start again with a new one.</p>
          <div className="modal-actions" style={{ justifyContent: 'flex-start' }}>
            <button type="button" className="primary" disabled={!!busy || !pass} onClick={turnOn}>{busy === 'on' ? 'Turning on…' : 'Turn on'}</button>
          </div>
        </div>
      )}

      {st.enabled && st.passphraseChanged && (
        <div className="settings-sync-newpass" role="alert" data-testid="sync-newpass" style={{ display: 'grid', gap: 8, marginBottom: 8 }}>
          <p style={{ margin: 0 }}><b>Your sync passphrase was changed on another computer.</b> Enter the new passphrase to keep syncing. Nothing is synced until you do.</p>
          <label>New sync passphrase
            <input type="password" autoComplete="current-password" value={newPass} onChange={(e) => setNewPass(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && newPass && !busy) usePassphrase(); }} aria-label="New sync passphrase" data-testid="sync-newpass-input" />
          </label>
          <div className="modal-actions" style={{ justifyContent: 'flex-start' }}>
            <button type="button" className="primary" disabled={!!busy || !newPass} onClick={usePassphrase}>{busy === 'newpass' ? 'Checking…' : 'Use this passphrase'}</button>
          </div>
        </div>
      )}

      {st.enabled && (
        <div style={{ display: 'grid', gap: 8 }}>
          <div className="oc-group">
            <div className="oc-row">
              <div className="oc-row-meta">
                <div className="oc-row-title">Last sync</div>
                <div className="oc-row-sub">{st.lastSync ? when(st.lastSync) : 'Not synced yet'}</div>
              </div>
              <div className="oc-row-ctrl">
                <button type="button" disabled={!!busy || !st.signedIn || !st.netAllowed} onClick={() => run('sync', () => api.settingsSyncNow())}>{busy === 'sync' ? 'Syncing…' : 'Sync now'}</button>
              </div>
            </div>
            {result && result.sections && SECTIONS.map((sec) => (
              <div className="oc-row" key={sec.id}>
                <div className="oc-row-meta"><div className="oc-row-title">{sec.label}</div></div>
                <div className="oc-row-ctrl"><span className="muted">{result.sections[sec.id] ? labelOf(RESULTS, result.sections[sec.id]) : '—'}</span></div>
              </div>
            ))}
          </div>
          {conflicts.length > 0 && (
            <div className="muted" role="status" data-testid="sync-conflicts">
              <b>Changed on two computers:</b>
              <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                {conflicts.map((c) => <li key={c.section}>{`${labelOf(SECTIONS, c.section)}: kept the newer copy from ${c.kept} (${when(c.at)})`}</li>)}
              </ul>
            </div>
          )}
          {Array.isArray(st.pendingLoosenings) && st.pendingLoosenings.length > 0 && (
            <div className="muted" role="status" data-testid="sync-pending">
              <b>Waiting for you:</b> another computer changed settings that would loosen safety here. They were not applied.
              <ul style={{ margin: '4px 0 0 18px', padding: 0 }}>
                {st.pendingLoosenings.map((p) => {
                  const id = p.sub ? `${p.key}.${p.sub}` : p.key;
                  return (
                    <li key={id}>
                      {(Array.isArray(p.lines) && p.lines.length ? p.lines.join('; ') : id)}{p.from ? ` (from ${p.from})` : ''}{' '}
                      <button type="button" className="link" disabled={!!busy} onClick={() => run('accept', () => api.settingsSyncAcceptPending(id))}>Apply</button>{' '}
                      <button type="button" className="link" disabled={!!busy} onClick={() => run('dismiss', () => api.settingsSyncDismissPending(id))}>Keep mine</button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={st.auto !== false} onChange={(e) => run('auto', () => api.settingsSyncSetAuto(e.target.checked))} /> Sync automatically (at start and every 30 minutes)
          </label>
          {!st.hasPassphrase && <p className="muted">Enter your sync passphrase again: turn sync off and on.</p>}
          <div className="modal-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
            <button type="button" disabled={!!busy} onClick={() => run('off', () => api.settingsSyncDisable())}>Turn off</button>
            <button type="button" disabled={!!busy || !st.signedIn} onClick={wipe}>{busy === 'wipe' ? 'Deleting…' : 'Delete synced data from akroncode.dev'}</button>
          </div>
        </div>
      )}
      {error && <p className="error" role="alert" data-testid="sync-error">{error}</p>}
      {lastError && <p className="error" role="status" data-testid="sync-last-error">{lastError}</p>}
    </div>
  );
}
