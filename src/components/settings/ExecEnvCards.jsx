import React, { useState, useEffect, useCallback, useRef } from 'react';
import { logIsFor } from '../../utils/r1-hunt59.js';

// Settings › Environments: Dev container and WSL (Cursor parity, 11 Dec 2026). A dev container's
// files stay on this computer (the project folder is mounted); the agent's shell and the IDE
// terminals run inside it. electron/ipc/ipc-exec-env.js does the work.

export function DevContainerCard({ cwd, active, refreshEnvState, onSwitchEnvironment }) {
  const [info, setInfo] = useState(null); // devcontainerDetect result
  const [busy, setBusy] = useState('');
  const [log, setLog] = useState('');
  const [msg, setMsg] = useState('');
  const api = typeof window !== 'undefined' ? window.autobot : null;

  const detect = useCallback(async () => {
    if (!api || !api.devcontainerDetect || !cwd) { setInfo(null); return; }
    try { setInfo(await api.devcontainerDetect({ cwd })); } catch (_) { setInfo(null); }
  }, [api, cwd]);
  useEffect(() => { detect(); }, [detect]);

  // Hunt 59 (r1, item 20): log lines carry the folder they are for; another project's start output
  // stays out of this card. A folder change also clears the old project's log.
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;
  useEffect(() => { setLog(''); setMsg(''); }, [cwd]);
  useEffect(() => {
    if (!api || !api.onDevcontainerLog) return undefined;
    return api.onDevcontainerLog((d) => { if (logIsFor(d, cwdRef.current)) setLog((prev) => (prev + d.text).slice(-4000)); });
  }, [api]);

  if (!api || !api.devcontainerDetect) return null;
  const s = info && info.summary;
  const isActive = Boolean(info && info.id && active && active.kind === 'container' && active.id === info.id);

  const reopen = async () => {
    setBusy('up');
    setLog('');
    setMsg('Starting the dev container…');
    try {
      const r = await api.devcontainerUp({ cwd });
      if (r && r.ok) {
        setMsg(`Running in ${r.label || 'the dev container'}${r.ports && r.ports.length ? ` · ports ${r.ports.join(', ')}` : ''}.`);
        refreshEnvState && refreshEnvState();
        detect();
      } else {
        setMsg((r && r.error) || 'The dev container did not start.');
        if (r && r.log) setLog(r.log);
      }
    } catch (e) {
      setMsg(String((e && e.message) || e || 'The dev container did not start.'));
    } finally { setBusy(''); }
  };
  const stop = async () => {
    setBusy('stop');
    try {
      const r = await api.devcontainerStop({ id: info.id });
      setMsg(r && r.ok ? 'Dev container stopped.' : ((r && r.error) || 'Could not stop the dev container.'));
      refreshEnvState && refreshEnvState();
    } catch (e) {
      setMsg(String((e && e.message) || e || 'Could not stop the dev container.'));
    } finally { setBusy(''); }
  };

  return (
    <div className="settings-card">
      <h3>Dev Container</h3>
      {!cwd && <p className="muted">Open a project folder to use its dev container.</p>}
      {cwd && info && !info.found && <p className="muted">No devcontainer.json in this project.</p>}
      {info && info.found && !s && <p className="muted">{info.error}</p>}
      {s && (
        <div className={'env-prof-row' + (isActive ? ' active' : '')}>
          <div className="env-prof-meta">
            <span className="env-prof-title">{s.name}</span>
            <span className="env-prof-sub">
              {s.source === 'compose' ? `Compose service ${s.service}` : (s.source === 'dockerfile' ? 'Dockerfile' : s.image)} · {s.workspaceFolder}
              {s.ports && s.ports.length ? ` · ports ${s.ports.map((p) => p.split(':').slice(-1)[0]).join(', ')}` : ''}
            </span>
            {s.unsupported && s.unsupported.length > 0 && <span className="env-prof-sub">Not used by Akron: {s.unsupported.join(', ')}</span>}
          </div>
          <div className="env-prof-actions">
            {!isActive && <button type="button" className="btn-mini primary" disabled={Boolean(busy)} onClick={reopen}>{busy === 'up' ? 'Starting…' : 'Reopen in Container'}</button>}
            {isActive && <button type="button" className="btn-mini" onClick={() => onSwitchEnvironment({ kind: 'local' })}>Use This Computer</button>}
            {info.profile && <button type="button" className="btn-mini" disabled={Boolean(busy)} onClick={stop}>Stop</button>}
          </div>
        </div>
      )}
      <p className="muted">Builds and starts the container with your Docker or Podman. The project folder is mounted; the agent&apos;s shell and the terminals run inside.</p>
      {msg && <p className="muted" style={{ marginTop: 6 }}>{msg}</p>}
      {log && <pre className="env-log" style={{ maxHeight: 160, overflow: 'auto', fontSize: 11, whiteSpace: 'pre-wrap', margin: '6px 0 0' }}>{log}</pre>}
    </div>
  );
}

export function WslCard({ envState, active, onSwitchEnvironment }) {
  const wsl = (envState && envState.wsl) || { available: false, distros: [] };
  if (!wsl.available) return null;
  return (
    <div className="settings-card">
      <h3>WSL</h3>
      <p className="muted">Run the agent&apos;s shell and the terminals in a WSL distro. Windows paths are opened through /mnt.</p>
      {!wsl.distros.length && <p className="muted">No WSL distros installed.</p>}
      {wsl.distros.length > 0 && (
        <div className="env-prof-list">
          {wsl.distros.map((d) => {
            const isAct = active && active.kind === 'wsl' && active.id === d.name;
            return (
              <div key={d.name} className={'env-prof-row' + (isAct ? ' active' : '')}>
                <div className="env-prof-meta">
                  <span className="env-prof-title">{d.name}{d.isDefault ? ' (default)' : ''}</span>
                  {d.version ? <span className="env-prof-sub">WSL {d.version}{d.state ? ` · ${d.state}` : ''}</span> : null}
                </div>
                <div className="env-prof-actions">
                  <button type="button" className={'btn-mini ' + (isAct ? '' : 'primary')} onClick={() => onSwitchEnvironment(isAct ? { kind: 'local' } : { kind: 'wsl', id: d.name })}>
                    {isAct ? 'Use This Computer' : 'Use'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
