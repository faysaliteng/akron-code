import React, { useState, useEffect, useCallback } from 'react';

// Settings → Git → Linear: the Linear key, the Linear user that stands for Akron, and which repository
// each Linear team or project works in (electron/linear-agent.js). The key and the webhook secret
// come back masked ("••••abcd"); a field left as it is keeps the saved value.

const RUN_STATUS = {
  running: { label: 'Working', pill: 'working' },
  done: { label: 'Done', pill: 'done' },
  failed: { label: 'Failed', pill: 'err' },
  'needs-attention': { label: 'Needs attention', pill: 'waiting' },
  'no-repo': { label: 'No linked repository', pill: 'waiting' },
  interrupted: { label: 'Interrupted', pill: 'err' },
};

export function LinearAgentCard({ setNotice }) {
  const api = (typeof window !== 'undefined' && window.autobot) || {};
  const [cfg, setCfg] = useState(null);
  const [apiKey, setApiKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [lookup, setLookup] = useState(null); // { viewer, teams, users }
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');

  const refresh = useCallback(async () => {
    if (!api.linearGetConfig) return;
    try {
      const r = await api.linearGetConfig();
      if (r && r.ok) setCfg(r.config);
    } catch (_) {}
    try {
      const s = api.linearStatus ? await api.linearStatus() : null;
      if (s && s.ok) setStatus(s);
    } catch (_) {}
  }, [api]);

  useEffect(() => { refresh(); }, [refresh]);

  const check = useCallback(async (typedKey) => {
    if (!api.linearTest) return;
    setBusy('test');
    setMsg('');
    try {
      const r = await api.linearTest({ apiKey: typedKey || '' });
      if (r && r.ok) setLookup(r);
      else { setLookup(null); setMsg((r && r.error) || 'Could not reach Linear.'); }
    } finally {
      setBusy('');
    }
  }, [api]);

  // Teams and users load once a saved key is there, so the pickers show names.
  useEffect(() => { if (cfg && cfg.hasApiKey && !lookup) check(''); }, [cfg && cfg.hasApiKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!cfg) return null;
  const set = (patch) => setCfg((c) => ({ ...c, ...patch }));
  const repos = Array.isArray(cfg.repos) ? cfg.repos : [];
  const setRepo = (i, patch) => set({ repos: repos.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const teams = (lookup && lookup.teams) || [];
  const users = (lookup && lookup.users) || [];

  const save = async () => {
    if (!api.linearSaveConfig) return;
    setBusy('save');
    setMsg('');
    try {
      const patch = {
        enabled: Boolean(cfg.enabled),
        openPr: cfg.openPr !== false,
        pollSeconds: Number(cfg.pollSeconds) || 120,
        akronUserId: cfg.akronUserId || '',
        akronUserName: (users.find((u) => u.id === cfg.akronUserId) || {}).name || cfg.akronUserName || '',
        repos: repos.filter((r) => r && String(r.cwd || '').trim()),
      };
      if (apiKey.trim()) patch.apiKey = apiKey.trim();
      if (webhookSecret.trim()) patch.webhookSecret = webhookSecret.trim();
      const r = await api.linearSaveConfig(patch);
      if (r && r.ok) {
        setCfg(r.config);
        setApiKey('');
        setWebhookSecret('');
        setMsg('Saved.');
        if (patch.apiKey) check('');
        refresh();
      } else {
        setMsg((r && r.error) || 'Could not save.');
      }
    } finally {
      setBusy('');
    }
  };

  const clearSecret = async (field) => {
    if (!api.linearSaveConfig) return;
    const r = await api.linearSaveConfig(field === 'apiKey' ? { apiKey: '', enabled: false } : { webhookSecret: '' });
    if (r && r.ok) { setCfg(r.config); if (field === 'apiKey') setLookup(null); }
  };

  const pickFolder = async (i) => {
    if (!api.pickFolder) return;
    try {
      const r = await api.pickFolder();
      const dir = typeof r === 'string' ? r : (r && (r.path || (Array.isArray(r.filePaths) && r.filePaths[0])));
      if (dir) setRepo(i, { cwd: dir });
    } catch (_) {}
  };

  const pollNow = async () => {
    if (!api.linearPollNow) return;
    setBusy('poll');
    try {
      const r = await api.linearPollNow();
      if (r && r.ok && Array.isArray(r.started) && r.started.length) {
        const line = `Linear: started ${r.started.join(', ')}`;
        setMsg(line);
        setNotice && setNotice(line);
      } else if (r && r.ok && r.baseline != null) {
        setMsg('Akron now watches for new assignments.');
      } else if (r && r.ok) {
        setMsg((r && r.error) || 'No new issues assigned to Akron.');
      } else {
        setMsg((r && r.error) || 'Could not reach Linear.');
      }
      refresh();
    } finally {
      setBusy('');
    }
  };

  const runs = (status && Array.isArray(status.runs)) ? status.runs.slice(0, 8) : [];

  return (
    <div className="settings-card" data-testid="linear-agent-card">
      <h3>Linear</h3>
      <p className="muted" style={{ marginTop: -4 }}>
        Assign a Linear issue to Akron: Akron works on it in the linked repository, posts progress and the result as comments, and opens a pull request when the code changes.
      </p>

      <div className="env-prof-row" style={{ marginBottom: 10 }}>
        <div className="env-prof-meta">
          <span className="env-prof-title">{cfg.hasApiKey ? 'Connected' : 'Not connected'}</span>
          {lookup && lookup.viewer && <span className="env-prof-sub">{lookup.viewer.name}</span>}
        </div>
        <span className={'mc-pill ' + (cfg.enabled && cfg.hasApiKey && cfg.akronUserId ? 'done' : 'idle')}>
          {cfg.enabled && cfg.hasApiKey && cfg.akronUserId ? 'On' : 'Off'}
        </span>
      </div>

      <div className="row">
        <label>
          Linear API key
          <input
            type="password"
            autoComplete="off"
            value={apiKey}
            placeholder={cfg.hasApiKey ? cfg.apiKey : 'lin_api_…'}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </label>
      </div>
      <p className="muted">Make a personal API key in Linear (Settings → Security &amp; access). Leave the field empty to keep the saved key.</p>
      <div className="env-prof-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn-mini" disabled={!!busy || !(apiKey.trim() || cfg.hasApiKey)} onClick={() => check(apiKey.trim())}>
          {busy === 'test' ? 'Checking…' : 'Check connection'}
        </button>
        {cfg.hasApiKey && <button type="button" className="btn-mini danger" disabled={!!busy} onClick={() => clearSecret('apiKey')}>Remove key</button>}
      </div>

      <label style={{ marginTop: 10 }}>
        Akron&apos;s Linear user
        <select value={cfg.akronUserId || ''} onChange={(e) => set({ akronUserId: e.target.value, akronUserName: (users.find((u) => u.id === e.target.value) || {}).name || '' })}>
          <option value="">Choose a user</option>
          {cfg.akronUserId && !users.some((u) => u.id === cfg.akronUserId) && <option value={cfg.akronUserId}>{cfg.akronUserName || cfg.akronUserId}</option>}
          {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </label>
      <p className="muted">Issues assigned to this user start a run. A separate Linear member (or a bot account) for Akron works best.</p>

      <label className="check"><input type="checkbox" checked={!!cfg.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> Work on issues assigned to Akron</label>
      <label className="check"><input type="checkbox" checked={cfg.openPr !== false} onChange={(e) => set({ openPr: e.target.checked })} /> Open a pull request when the code changes</label>
      <label>
        Check Linear every (seconds)
        <input type="number" min={60} max={3600} step={30} value={cfg.pollSeconds || 120} onChange={(e) => set({ pollSeconds: e.target.value })} />
      </label>

      <h4 style={{ marginTop: 12 }}>Linked repositories</h4>
      <p className="muted">A project row wins over a team row; a row with no team is used for every other issue.</p>
      {repos.length === 0 && <p className="muted">No repository linked yet.</p>}
      {repos.map((r, i) => (
        <div className="row" key={i} style={{ alignItems: 'flex-end', gap: 8 }}>
          <label>
            Team
            <select
              value={r.teamId || (r.teamKey ? 'key:' + r.teamKey : '')}
              onChange={(e) => {
                const t = teams.find((x) => x.id === e.target.value);
                setRepo(i, t ? { teamId: t.id, teamKey: t.key } : { teamId: '', teamKey: '' });
              }}
            >
              <option value="">Any team</option>
              {r.teamKey && !teams.some((t) => t.id === r.teamId) && <option value={r.teamId || 'key:' + r.teamKey}>{r.teamKey}</option>}
              {teams.map((t) => <option key={t.id} value={t.id}>{t.key} · {t.name}</option>)}
            </select>
          </label>
          <label>
            Project ID (optional)
            <input value={r.projectId || ''} placeholder="Linear project id" onChange={(e) => setRepo(i, { projectId: e.target.value })} />
          </label>
          <label style={{ flex: 2 }}>
            Repository folder
            <input value={r.cwd || ''} placeholder="/path/to/repo" onChange={(e) => setRepo(i, { cwd: e.target.value })} />
          </label>
          <button type="button" className="btn-mini" onClick={() => pickFolder(i)}>Choose…</button>
          <button type="button" className="btn-mini danger" onClick={() => set({ repos: repos.filter((_, j) => j !== i) })}>Remove</button>
        </div>
      ))}
      <button type="button" className="btn-mini" style={{ marginTop: 6 }} onClick={() => set({ repos: [...repos, { teamId: '', teamKey: '', projectId: '', cwd: '' }] })}>Add repository</button>

      <h4 style={{ marginTop: 12 }}>Webhook (optional)</h4>
      <p className="muted">Akron checks Linear on its own, so no public address is needed. For instant starts, add a Linear webhook for Issues that reaches this computer through a tunnel, with this path and signing secret.</p>
      {status && status.webhookUrl && <p className="muted"><code>{status.webhookUrl}</code></p>}
      <div className="row">
        <label>
          Webhook signing secret
          <input
            type="password"
            autoComplete="off"
            value={webhookSecret}
            placeholder={cfg.hasWebhookSecret ? cfg.webhookSecret : 'lin_wh_…'}
            onChange={(e) => setWebhookSecret(e.target.value)}
          />
        </label>
      </div>
      {cfg.hasWebhookSecret && <button type="button" className="btn-mini danger" onClick={() => clearSecret('webhookSecret')}>Remove secret</button>}

      <div className="env-prof-actions" style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button type="button" className="btn-mini primary" disabled={!!busy} onClick={save}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
        {cfg.enabled && cfg.hasApiKey && cfg.akronUserId && (
          <button type="button" className="btn-mini" disabled={!!busy} onClick={pollNow}>{busy === 'poll' ? 'Checking…' : 'Check now'}</button>
        )}
      </div>
      {msg && <p className="muted" style={{ marginTop: 8 }}>{msg}</p>}
      {status && status.lastError && <p className="muted" style={{ marginTop: 4 }}>{status.lastError}</p>}

      {runs.length > 0 && (
        <>
          <h4 style={{ marginTop: 12 }}>Recent issues</h4>
          <div className="ct-list">
            {runs.map((r) => (
              <div className="ct-row" key={r.issueId + ':' + r.startedAt}>
                <span>
                  <b>{r.identifier}</b> <span className="muted">{r.title}</span>
                  {/* Hunt 52: say why a run needs attention (e.g. its work folder was kept for uncommitted changes). */}
                  {r.status === 'needs-attention' && (r.note || r.error) && (
                    <span className="muted" style={{ display: 'block', fontSize: 12, marginTop: 2, overflowWrap: 'anywhere' }}>{r.note || r.error}</span>
                  )}
                </span>
                <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span className={'mc-pill ' + ((RUN_STATUS[r.status] && RUN_STATUS[r.status].pill) || 'idle')}>{(RUN_STATUS[r.status] && RUN_STATUS[r.status].label) || r.status}</span>
                  {r.prUrl && <button type="button" className="btn-mini" onClick={() => api.openExternal && api.openExternal(r.prUrl)}>Pull request</button>}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
