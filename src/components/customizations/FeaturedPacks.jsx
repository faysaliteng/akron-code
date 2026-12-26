import React, { useState, useEffect, useCallback } from 'react';
import { tfCount } from '../../utils/r1-i18n.js';

// Featured repo packs: one-click install of every surface an open-source repo
// ships (skills, agents, commands) into Akron-owned folders; MCP servers and
// repo rules are listed and stay off until enabled here. Workflow templates
// clone and run nothing — they add a manual-run automation for a chosen folder.

// Hunt 59 (r1, item 17): each chip is one translatable template with its plural forms.
const LABELS = {
  skills: { one: '{n} skill', other: '{n} skills' },
  agents: { one: '{n} agent', other: '{n} agents' },
  commands: { one: '{n} command', other: '{n} commands' },
  mcp: { one: '{n} MCP (opt-in)', other: '{n} MCP (opt-in)' },
  rules: { one: '{n} rule (opt-in)', other: '{n} rules (opt-in)' },
};

function countChips(counts) {
  const out = [];
  for (const k of ['skills', 'agents', 'commands', 'mcp', 'rules']) {
    const n = counts && Number(counts[k]);
    if (n > 0) out.push(tfCount(n, LABELS[k]));
  }
  return out;
}

export function FeaturedPacks({ query = '', setNotice, setError, onChanged }) {
  const [packs, setPacks] = useState([]);
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState('');

  const load = useCallback(async () => {
    try {
      if (!window.autobot || !window.autobot.repoPacksList) return;
      const r = await window.autobot.repoPacksList();
      if (r && Array.isArray(r.packs)) setPacks(r.packs);
    } catch (_) {}
  }, []);

  useEffect(() => { load(); }, [load]);

  const after = async () => {
    await load();
    if (onChanged) { try { await onChanged(); } catch (_) {} }
  };

  const install = async (p) => {
    setBusy(p.id);
    try {
      const r = await window.autobot.repoPackInstall(p.id);
      if (!r || r.ok === false) setError && setError((r && r.error) || `Could not install ${p.name}`);
      else {
        const c = (r.pack && r.pack.counts) || {};
        setNotice && setNotice(`Installed ${p.name}: ${countChips(c).join(' · ') || 'no surfaces found'}`);
      }
      await after();
    } catch (e) {
      setError && setError((e && e.message) || `Could not install ${p.name}`);
    } finally { setBusy(''); }
  };

  const uninstall = async (p) => {
    if (typeof window.confirm === 'function' && !window.confirm(`Remove ${p.name}? This deletes only the files Akron installed for it.`)) return;
    setBusy(p.id);
    try {
      const r = await window.autobot.repoPackUninstall(p.id);
      if (!r || r.ok === false) setError && setError((r && r.error) || `Could not remove ${p.name}`);
      else setNotice && setNotice(`Removed ${p.name} (${r.removed || 0} items)`);
      await after();
    } finally { setBusy(''); }
  };

  const addWorkflow = async (p) => {
    if (!window.autobot || !window.autobot.pickFolder) return;
    const picked = await window.autobot.pickFolder();
    const folder = typeof picked === 'string' ? picked : (picked && (picked.path || (Array.isArray(picked.filePaths) && picked.filePaths[0])));
    if (!folder) return;
    setBusy(p.id);
    try {
      const r = await window.autobot.repoPackAddWorkflow({ id: p.id, folder });
      if (!r || r.ok === false) setError && setError((r && r.error) || 'Could not add the automation');
      else setNotice && setNotice(`Added "${(r.task && r.task.name) || p.name}" to Automations (manual run only)`);
    } finally { setBusy(''); }
  };

  const toggleOptional = async (p, patch) => {
    setBusy(p.id);
    try {
      const r = await window.autobot.repoPackSetOptional(p.id, patch);
      if (!r || r.ok === false) setError && setError((r && r.error) || 'Could not change the setting');
      await after();
    } finally { setBusy(''); }
  };

  const q = String(query || '').trim().toLowerCase();
  const shown = packs.filter((p) => !q || `${p.name} ${p.description} ${p.license} ${p.url}`.toLowerCase().includes(q));
  if (!shown.length) return null;

  return (
    <section className="cust-shelf" data-testid="featured-packs">
      <div className="cust-shelf-head">
        <h2>Featured packs</h2>
        <span className="cust-shelf-sub">Open-source agents, skills and commands. One click installs into Akron only — never into ~/.claude.</span>
      </div>
      <div className="cust-pack-grid">
        {shown.map((p) => {
          const isBusy = busy === p.id;
          const chips = countChips(p.installed && p.counts ? p.counts : p.adds);
          const opt = p.optional;
          return (
            <div key={p.id} className={'cust-pack-card' + (p.installed ? ' installed' : '')}>
              <div className="cust-pack-top">
                <div className="cust-card-copy">
                  <div className="cust-card-title-row">
                    <span className="cust-card-title">{p.name}</span>
                    <span className="cust-pack-badge">{p.license}</span>
                    {p.kind === 'workflow' && <span className="cust-pack-badge wf">Workflow template</span>}
                  </div>
                  <div className="cust-pack-desc">{p.description}</div>
                </div>
                {p.kind === 'workflow' ? (
                  <button type="button" className="cust-ghost-btn" disabled={isBusy} onClick={() => addWorkflow(p)}>
                    {isBusy ? '…' : 'Add automation…'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className={p.installed ? 'cust-ghost-btn' : 'primary'}
                    disabled={isBusy}
                    onClick={() => (p.installed ? uninstall(p) : install(p))}
                  >
                    {isBusy ? (p.installed ? 'Removing…' : 'Installing…') : (p.installed ? 'Uninstall' : 'Install')}
                  </button>
                )}
              </div>
              {chips.length > 0 && <div className="cust-pack-chips">{chips.map((c) => <span key={c}>{c}</span>)}</div>}
              {Array.isArray(p.extras) && p.extras.map((x) => <div key={x} className="cust-pack-note">{x}</div>)}
              {Array.isArray(p.notes) && p.notes.map((x) => <div key={x} className="cust-pack-note">{x}</div>)}
              {p.installed && opt && (opt.mcp.length > 0 || opt.rules.length > 0) && (
                <div className="cust-pack-opt">
                  <button type="button" className="cust-pack-link" onClick={() => setOpen(open === p.id ? '' : p.id)}>
                    {open === p.id ? 'Hide optional parts' : 'Optional parts (off by default)'}
                  </button>
                  {open === p.id && (
                    <div className="cust-pack-opt-body">
                      {opt.mcp.map((m) => (
                        <label key={m.name} className="cust-pack-toggle">
                          <input type="checkbox" checked={m.enabled} disabled={isBusy} onChange={(e) => toggleOptional(p, { mcp: m.name, enabled: e.target.checked })} />
                          <span>MCP server <b>{m.name}</b> <code>{m.command}</code> — added to ~/.autobot/mcp.json; it only starts when you connect it.{m.needsReapproval && <b style={{ color: 'var(--warn-ink, var(--warn, #f5a524))' }}> {m.reapprovalReason === 'files' ? "The plugin was updated and this server runs the plugin's own code, so it was switched off. Turn it on again only if you trust the new version." : "The plugin's update changed this server's command, so it was switched off. Turn it on again only if you trust the new command."}</b>}</span>
                        </label>
                      ))}
                      {opt.rules.length > 0 && (
                        <label className="cust-pack-toggle">
                          <input type="checkbox" checked={opt.rulesEnabled} disabled={isBusy} onChange={(e) => toggleOptional(p, { rules: true, enabled: e.target.checked })} />
                          <span>Use the repo's {opt.rules.join(' + ')} as standing memory in every session.</span>
                        </label>
                      )}
                      {opt.hooks && opt.hooks.length > 0 && <div className="cust-pack-note">Hooks found ({opt.hooks.length}) are never installed: they run repo code.</div>}
                    </div>
                  )}
                </div>
              )}
              <a className="cust-pack-url" href={p.url} target="_blank" rel="noreferrer noopener">{p.url.replace(/^https:\/\//, '')}</a>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export default FeaturedPacks;
