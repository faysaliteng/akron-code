import React, { useState, useEffect, useCallback } from 'react';
import { orcaPluginsChanged } from '../../orcaPlugins.js';
import { orcaAddedSummary } from './ClaudeMarketplaces.jsx';
import { isComposingEvent } from '../../utils/imeGuard.js';

// Item 53: Orca plugins installed in Akron (electron/orca-plugins.js). Install one
// straight from a GitHub repository, see what it added and what is not supported
// yet (and why), turn its MCP servers on or off, remove it. Catalogs are added
// under Plugin marketplaces.
export function OrcaPlugins({ query = '', setNotice, setError }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [plugins, setPlugins] = useState([]);
  const [spec, setSpec] = useState('');
  const [subdir, setSubdir] = useState('');
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    if (!api || !api.orcaPlugins) return;
    try { const r = await api.orcaPlugins(); if (r && r.ok) setPlugins(r.plugins || []); } catch (_) {}
  }, [api]);
  useEffect(() => {
    load();
    const on = () => load();
    window.addEventListener('akron:orca-plugins-changed', on);
    return () => window.removeEventListener('akron:orca-plugins-changed', on);
  }, [load]);

  const changed = async () => { await orcaPluginsChanged(); await load(); };
  const install = async () => {
    const v = spec.trim();
    if (!v) return;
    setBusy('install');
    try {
      let r = await api.orcaInstallRepo(v, subdir.trim());
      // Another source already installed a plugin with this name: replace it only when the user says so.
      if (r && !r.ok && (r && r.needsConfirm && typeof window.confirm === 'function' && window.confirm(`${r.error || 'A plugin with this name is already installed from another source.'}\n\nReplace it with this one?`))) r = await api.orcaInstallRepo(v, subdir.trim(), { confirmOverwrite: true });
      if (!r || !r.ok) { if (setError) setError((r && r.error) || 'Could not install the plugin'); return; }
      const added = orcaAddedSummary(r.plugin);
      const warn = r.plugin.warnings && r.plugin.warnings.length ? ` Skipped: ${r.plugin.warnings.join(' ')}` : '';
      if (setNotice) setNotice(`Installed ${r.plugin.name}${added ? `: ${added}` : ''}.${warn}`);
      setSpec(''); setSubdir('');
      await changed();
    } finally { setBusy(''); }
  };
  const remove = async (p) => {
    if (typeof window.confirm === 'function' && !window.confirm(`Remove ${p.name}? This deletes only the files Akron installed for it.`)) return;
    setBusy('remove:' + p.key);
    try {
      const r = await api.orcaRemove(p.key);
      if (!r || !r.ok) { if (setError) setError((r && r.error) || `Could not remove ${p.name}`); return; }
      if (setNotice) setNotice(`Removed ${p.name}.`);
      await changed();
    } finally { setBusy(''); }
  };
  const toggleMcp = async (p, s) => {
    setBusy('mcp:' + p.key);
    try {
      const r = await api.repoPackSetOptional(p.pack, { mcp: s.name, enabled: !s.enabled });
      if (!r || r.ok === false) { if (setError) setError((r && r.error) || 'Could not change the MCP server'); return; }
      await load();
    } finally { setBusy(''); }
  };

  if (!api || !api.orcaPlugins) return null;
  const q = String(query || '').trim().toLowerCase();
  const shown = plugins.filter((p) => !q || `${p.name} ${p.description} ${p.key}`.toLowerCase().includes(q));

  return (
    <section className="cust-shelf" data-testid="orca-plugins">
      <div className="cust-shelf-head">
        <h2>Orca plugins</h2>
        <span className="cust-shelf-sub">Orca's plugin format (orca-plugin.json). Akron installs the data parts: looks, terminal themes, fonts, syntaxes, icon themes and MCP servers. Panels, commands and workers are code, which Akron never runs. A plugin needs a licence to install.</span>
      </div>
      <div className="mkt-add">
        <input className="mkt-input" value={spec} placeholder="owner/name or a git URL" aria-label="Orca plugin repository" disabled={busy === 'install'}
          onChange={(e) => setSpec(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingEvent(e)) install(); }} />
        <input className="mkt-input" value={subdir} placeholder="folder (optional)" aria-label="Folder in the repository" disabled={busy === 'install'} style={{ maxWidth: 180 }}
          onChange={(e) => setSubdir(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingEvent(e)) install(); }} />
        <button type="button" className="primary" disabled={busy === 'install' || !spec.trim()} onClick={install}>{busy === 'install' ? 'Installing…' : 'Install from repository'}</button>
      </div>
      {!shown.length && <div className="mkt-empty">No Orca plugin installed.</div>}
      <div className="cust-pack-grid">
        {shown.map((p) => (
          <div key={p.key} className="cust-pack-card installed" data-testid="orca-plugin">
            <div className="cust-pack-top">
              <div className="cust-card-copy">
                <div className="cust-card-title-row">
                  <span className="cust-card-title">{p.name}</span>
                  <span className="cust-pack-badge">{p.execution}</span>
                </div>
                <div className="cust-pack-desc">{p.description || 'No description.'}</div>
              </div>
              <button type="button" className="cust-ghost-btn" disabled={Boolean(busy)} onClick={() => remove(p)}>{busy === 'remove:' + p.key ? 'Removing…' : 'Remove'}</button>
            </div>
            <div className="cust-pack-note">{p.key} · v{p.version} · licence {p.license}</div>
            <div className="cust-pack-note">Added: {orcaAddedSummary(p) || 'nothing'}</div>
            {(p.mcp || []).map((s) => (
              <div key={s.name} className="cust-pack-note">
                MCP {s.name}: <code>{s.command}</code>{' '}
                <button type="button" className="btn-mini" disabled={Boolean(busy)} onClick={() => toggleMcp(p, s)}>{s.enabled ? 'Turn off' : 'Turn on'}</button>
              </div>
            ))}
            {(p.unsupported || []).length > 0 && (
              <div className="cust-pack-note">Not supported yet: {p.unsupported.map((u) => `${u.kind} (${u.reason})`).join(' ')}</div>
            )}
            {(p.warnings || []).length > 0 && <div className="cust-pack-note">Skipped: {p.warnings.join(' ')}</div>}
          </div>
        ))}
      </div>
    </section>
  );
}

export default OrcaPlugins;
