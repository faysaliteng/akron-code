import React, { useCallback, useEffect, useState } from 'react';
import { bugbotStatusLine, bugbotEventLine } from './bugbotRelayModel.mjs';

// Settings › Git › BugBot: automatic pull request reviews with no port opened on this computer
// (electron/bugbot-relay.js). GitHub sends the repository's webhooks to akroncode.dev, which checks
// them and passes them to this Akron over the encrypted relay; the review runs here and is posted
// as a pull request comment through the signed-in Git account. Events wait on akroncode.dev for up
// to 24 hours while Akron is closed.

export function BugBotRelayCard({ setNotice }) {
  const api = (typeof window !== 'undefined' && window.autobot) || {};
  const [st, setSt] = useState(null);
  const [server, setServer] = useState(null);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);

  const refresh = useCallback(async () => {
    if (!api.bugbotStatus) return;
    try { const r = await api.bugbotStatus(); if (r && r.ok) setSt(r); } catch (_) {}
  }, [api]);
  const refreshServer = useCallback(async () => {
    if (!api.bugbotServerStatus) return;
    try { const r = await api.bugbotServerStatus(); setServer(r && r.ok ? r.hook : null); } catch (_) { setServer(null); }
  }, [api]);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => { if (st && st.configured && st.signedIn) refreshServer(); }, [st && st.configured, st && st.signedIn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(refresh, 5000); return () => clearInterval(t); }, [refresh]);

  if (!api.bugbotStatus || !st) return null;
  const repos = st.repos || [];

  const run = async (key, fn) => {
    setBusy(key); setMsg('');
    try { await fn(); } catch (e) { setMsg((e && e.message) || 'That did not work.'); } finally { setBusy(''); refresh(); }
  };
  const setup = () => run('setup', async () => {
    const r = await api.bugbotSetup();
    if (!r || !r.ok) { setMsg((r && r.error) || 'Could not set up the webhook.'); return; }
    setSecret(r.secret || '');
    setMsg('Webhook ready. Add it to your GitHub repository (Settings › Webhooks) with the URL and secret below.');
    refreshServer();
  });
  const remove = () => run('remove', async () => {
    const r = await api.bugbotRemove();
    setConfirmRemove(false); setSecret(''); setServer(null);
    setMsg(r && r.serverError ? `Removed here; akroncode.dev said: ${r.serverError}` : 'Webhook removed. Delete it in GitHub too.');
  });
  const reveal = () => run('reveal', async () => { const r = await api.bugbotRevealSecret(); setSecret((r && r.secret) || ''); });
  const copy = (text, what) => { try { navigator.clipboard.writeText(text); if (setNotice) setNotice(`Copied the ${what}`); } catch (_) {} };
  const addFolder = () => run('folder', async () => {
    if (!api.pickFolder) return;
    const r = await api.pickFolder();
    const dir = typeof r === 'string' ? r : (r && (r.path || (Array.isArray(r.filePaths) && r.filePaths[0])));
    if (dir) await api.bugbotSetRepos([...repos, dir]);
  });
  const removeFolder = (dir) => run('folder', async () => { await api.bugbotSetRepos(repos.filter((d) => d !== dir)); });
  const toggle = (on) => run('toggle', async () => { await api.bugbotSetEnabled(on); });

  const line = bugbotStatusLine(st, server);
  const last = st.lastEvent ? bugbotEventLine(st.lastEvent) : '';

  return (
    <div className="settings-card" data-testid="bugbot-relay-card">
      <h3>BugBot</h3>
      <p className="muted" style={{ marginTop: -4 }}>
        Akron reviews pull requests when they open or change, and when someone comments @akron or /review. GitHub sends its webhooks to akroncode.dev, which passes them to this computer over the encrypted relay, so no port is opened here. The review runs on this computer with your models and is posted as a comment through your Git account. While Akron is closed, events wait up to 24 hours.
      </p>

      <div className="env-prof-row" style={{ marginBottom: 10 }}>
        <div className="env-prof-meta">
          <span className="env-prof-title">{line.title}</span>
          {line.sub && <span className="env-prof-sub">{line.sub}</span>}
        </div>
        <span className={'mc-pill ' + line.pill}>{line.pill === 'done' ? 'Connected' : line.pill === 'waiting' ? 'Offline' : 'Off'}</span>
      </div>

      {!st.signedIn && <p className="muted">Sign in to your Akron account to use BugBot through akroncode.dev.</p>}

      {!st.configured && st.signedIn && (
        <button type="button" className="btn-mini primary" disabled={!!busy} onClick={setup} data-testid="bugbot-setup">{busy === 'setup' ? 'Setting up…' : 'Set up webhook'}</button>
      )}

      {st.configured && (
        <>
          <div className="row">
            <label style={{ flex: 1 }}>
              Payload URL
              <input readOnly value={st.url} onFocus={(e) => e.target.select()} data-no-i18n="" />
            </label>
            <button type="button" className="btn-mini" onClick={() => copy(st.url, 'webhook URL')}>Copy</button>
          </div>
          <div className="row">
            <label style={{ flex: 1 }}>
              Secret
              <input readOnly type={secret ? 'text' : 'password'} value={secret || '••••••••••••'} onFocus={(e) => e.target.select()} data-no-i18n="" />
            </label>
            {secret
              ? <button type="button" className="btn-mini" onClick={() => copy(secret, 'webhook secret')}>Copy</button>
              : <button type="button" className="btn-mini" disabled={!!busy} onClick={reveal}>Show</button>}
          </div>
          <p className="muted">In GitHub: repository › Settings › Webhooks › Add webhook. Content type application/json. Events: Pull requests and Issue comments.</p>

          <h4 style={{ marginTop: 12 }}>Repository folders</h4>
          <p className="muted">Akron reviews a pull request in the folder on this computer whose GitHub remote is that repository, in a separate worktree (your checkout is not touched).</p>
          {repos.length === 0 && <p className="muted">No folder yet.</p>}
          {repos.map((d) => (
            <div className="ct-row" key={d}>
              <span data-no-i18n="">{d}</span>
              <button type="button" className="btn-mini danger" disabled={!!busy} onClick={() => removeFolder(d)}>Remove</button>
            </div>
          ))}
          <button type="button" className="btn-mini" style={{ marginTop: 6 }} disabled={!!busy} onClick={addFolder}>Add folder…</button>

          {last && <p className="muted" style={{ marginTop: 10 }} data-testid="bugbot-last-event">Last event: <span data-no-i18n="">{last}</span></p>}
          {server && server.last_event_at && <p className="muted">akroncode.dev last received: <span data-no-i18n="">{server.last_event} · {new Date(server.last_event_at).toLocaleString()}</span>{server.pending ? ` · ${server.pending} waiting` : ''}</p>}
          {st.lastError && <p className="muted">{st.lastError}</p>}

          <div className="env-prof-actions" style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <label className="check"><input type="checkbox" checked={!!st.enabled} disabled={!!busy} onChange={(e) => toggle(e.target.checked)} /> Receive events while Akron runs</label>
            <button type="button" className="btn-mini" disabled={!!busy} onClick={() => { refresh(); refreshServer(); }}>Refresh</button>
            <button type="button" className="btn-mini" disabled={!!busy} onClick={setup} title="A new URL and secret; the old ones stop working">New URL and secret</button>
            {!confirmRemove
              ? <button type="button" className="btn-mini danger" disabled={!!busy} onClick={() => setConfirmRemove(true)}>Remove webhook</button>
              : (
                <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                  <span className="muted">Remove it? Events waiting on akroncode.dev are deleted.</span>
                  <button type="button" className="btn-mini danger" disabled={!!busy} onClick={remove}>Remove</button>
                  <button type="button" className="btn-mini" onClick={() => setConfirmRemove(false)}>Cancel</button>
                </span>
              )}
          </div>
        </>
      )}
      {msg && <p className="muted" style={{ marginTop: 8 }}>{msg}</p>}
    </div>
  );
}

export default BugBotRelayCard;
