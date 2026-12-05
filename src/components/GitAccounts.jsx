import React, { useCallback, useEffect, useRef, useState } from 'react';

// Git accounts: GitHub, GitLab (gitlab.com or self-hosted), Gitea / Forgejo
// hosts (Codeberg, Gitxen-style) and any other HTTPS git server. Shared by
// Settings → Git accounts and the IDE's Source Control panel (one component,
// two places to reach it). Backend: electron/git-accounts.js; tokens are
// stored encrypted on this computer.

const listeners = new Set();
let last = null;

function api() { return typeof window !== 'undefined' ? window.autobot : null; }

export async function refreshGitAccounts() {
  const a = api();
  if (!a || !a.gitAccounts) return null;
  try { last = await a.gitAccounts(); } catch (_) { last = { accounts: [] }; }
  for (const fn of listeners) fn(last);
  return last;
}

export function useGitAccounts() {
  const [st, setSt] = useState(last);
  useEffect(() => {
    listeners.add(setSt);
    if (!last) refreshGitAccounts();
    return () => { listeners.delete(setSt); };
  }, []);
  return st;
}

function openUrl(url) {
  const a = api();
  try { if (a && a.openExternal) a.openExternal(url); else window.open(url, '_blank'); } catch (_) {}
}

const PROVIDERS = [
  { id: 'github', label: 'GitHub', host: 'github.com', token: 'Personal access token (ghp_… or github_pat_…)', page: (h) => `https://${h}/settings/tokens/new?description=Akron%20Code&scopes=repo,read:user,workflow`, scopes: 'repo, read:user, workflow' },
  { id: 'gitlab', label: 'GitLab', host: 'gitlab.com', token: 'Personal access token (glpat-…)', page: (h) => `https://${h}/-/user_settings/personal_access_tokens?name=Akron%20Code&scopes=api,read_user,write_repository`, scopes: 'api, read_user, write_repository' },
  { id: 'gitea', label: 'Gitea / Forgejo / Codeberg', host: '', token: 'Access token', page: (h) => (h ? `https://${h}/user/settings/applications` : ''), scopes: 'repository and user read/write' },
  { id: 'auto', label: 'Other git host', host: '', token: 'Access token or password', page: () => '', scopes: '' },
];

const KIND_LABEL = { github: 'GitHub', gitlab: 'GitLab', gitea: 'Gitea', git: 'Git' };

function AddAccount({ onDone, initialProvider = 'github' }) {
  const [prov, setProv] = useState(initialProvider);
  const P = PROVIDERS.find((p) => p.id === prov) || PROVIDERS[0];
  const [host, setHost] = useState(P.host);
  const [username, setUsername] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [device, setDevice] = useState(null);
  const pollRef = useRef(null);
  const st = useGitAccounts();

  useEffect(() => { setHost(P.host); setMsg(''); }, [prov]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (pollRef.current) clearTimeout(pollRef.current); }, []);

  const finish = useCallback(async (r) => {
    setBusy('');
    if (r && r.ok) {
      setToken(''); setDevice(null); setUsername('');
      setMsg(r.warning || '');
      await refreshGitAccounts();
      if (onDone) onDone(r);
    } else setMsg((r && r.error) || 'Sign-in failed.');
  }, [onDone]);

  const add = async () => {
    setBusy('add'); setMsg('');
    finish(await api().gitAccountAdd({ kind: prov, host: host || P.host, username, token }));
  };
  const withGh = async () => { setBusy('gh'); setMsg(''); finish(await api().gitAccountGhCli()); };
  const withBrowser = async () => {
    setBusy('device'); setMsg('');
    const r = await api().gitAccountDeviceStart();
    if (!r || !r.ok) { finish(r); return; }
    setDevice(r);
    openUrl(r.verificationUri);
    let wait = (r.interval || 5) * 1000;
    const tick = async () => {
      const p = await api().gitAccountDevicePoll(r.deviceCode);
      if (p && p.pending) { if (p.slowDown) wait += 5000; pollRef.current = setTimeout(tick, wait); return; }
      finish(p);
    };
    pollRef.current = setTimeout(tick, wait);
  };
  const page = P.page(host || P.host);

  return (
    <div className="gh-add">
      <div className="gh-provs" role="tablist">
        {PROVIDERS.map((p) => (
          <button key={p.id} type="button" role="tab" aria-selected={prov === p.id} className={'gh-prov' + (prov === p.id ? ' on' : '')} onClick={() => setProv(p.id)}>{p.label}</button>
        ))}
      </div>
      {prov === 'github' && (
        <div className="gh-actions">
          {st && st.deviceFlow && <button type="button" className="btn-mini primary" disabled={!!busy} onClick={withBrowser}>{busy === 'device' ? 'Waiting for GitHub…' : 'Sign in with browser'}</button>}
          <button type="button" className="btn-mini" disabled={!!busy} onClick={withGh} title="Reuse the sign-in of the GitHub CLI (gh)">{busy === 'gh' ? 'Checking…' : 'Use GitHub CLI sign-in'}</button>
        </div>
      )}
      {device && <div className="gh-device">Enter code <b className="gh-code">{device.userCode}</b> on <a href="#" onClick={(e) => { e.preventDefault(); openUrl(device.verificationUri); }}>{device.verificationUri}</a></div>}
      <div className="gh-fields">
        <input value={host} placeholder={prov === 'gitlab' ? 'gitlab.com or your GitLab host' : 'git host, e.g. git.example.com'} onChange={(e) => setHost(e.target.value)} spellCheck={false} aria-label="Host" />
        {(prov === 'auto' || prov === 'gitea') && <input value={username} placeholder={prov === 'auto' ? 'Username' : 'Username (optional)'} onChange={(e) => setUsername(e.target.value)} spellCheck={false} aria-label="Username" autoComplete="off" />}
        <div className="gh-token-row">
          <input type="password" value={token} placeholder={P.token} onChange={(e) => setToken(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && token.trim()) add(); }} autoComplete="off" spellCheck={false} aria-label="Token" />
          <button type="button" className="btn-mini primary" disabled={!token.trim() || !(host || P.host) || !!busy} onClick={add}>{busy === 'add' ? 'Checking…' : 'Sign in'}</button>
        </div>
      </div>
      {page && <a href="#" className="gh-link" onClick={(e) => { e.preventDefault(); openUrl(page); }}>Create a token on {host || P.host}{P.scopes ? ` (${P.scopes})` : ''}</a>}
      {msg && <div className="gh-msg">{msg}</div>}
    </div>
  );
}

function AccountRow({ a, compact }) {
  const remove = async () => { await api().gitAccountRemove(a.host); refreshGitAccounts(); };
  return (
    <div className={'gh-account signed-in' + (compact ? ' compact' : '')}>
      {a.avatar ? <img className="gh-avatar" src={a.avatar} alt="" /> : <span className="gh-avatar gh-avatar-letter">{(a.name || a.host).charAt(0).toUpperCase()}</span>}
      <div className="gh-who">
        <b>{a.name}</b>
        <span className="muted">{a.login ? '@' + a.login + ' · ' : ''}{a.host} · {KIND_LABEL[a.kind] || a.kind}</span>
      </div>
      <button type="button" className="btn-mini" onClick={remove}>Sign out</button>
    </div>
  );
}

/** Signed-in accounts plus "Add account". */
export function GitAccountsPanel({ compact = false, onDone }) {
  const st = useGitAccounts();
  const [adding, setAdding] = useState(false);
  if (!st) return <div className="gh-account muted">Checking git accounts…</div>;
  const accts = st.accounts || [];
  return (
    <div className={'gh-accounts' + (compact ? ' compact' : '')}>
      {!compact && <p className="muted gh-intro">Sign in so Akron can push, pull, clone your private repositories and publish new ones, like Cursor and VS Code. Works with GitHub, GitLab, Gitea / Forgejo hosts and any other git server.</p>}
      {accts.map((a) => <AccountRow key={a.host} a={a} compact={compact} />)}
      {(adding || !accts.length)
        ? <AddAccount onDone={(r) => { setAdding(false); if (onDone) onDone(r); }} />
        : <button type="button" className="btn-mini gh-add-btn" onClick={() => setAdding(true)}>+ Add another account</button>}
    </div>
  );
}

/** Settings → Git accounts. */
export function GitAccountsSettingsSection() {
  return (
    <div className="settings-card">
      <h3>Git accounts</h3>
      <GitAccountsPanel />
      <p className="muted gh-foot">Used by the IDE's Source Control (Push, Pull, Sync, Publish) and Clone Repository. Tokens are stored encrypted on this computer and only sent to their own host.</p>
    </div>
  );
}
