// Skills, plugins, extensions and the terminal view (moved out of
// WorkspaceViews.jsx on 2 Dec 2026, audit claim 12: no file over 3,000 lines).
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { countOf } from '../../utils/plural.js';
import { Icon } from '../Icon.jsx';
import ConnectorLogo from '../../ConnectorLogo.jsx';
import { ProjectsView, McpView } from '../../features/WorkspacePanels.jsx';
import { EmptyState, ErrorState, LoadingState } from '../common/States.jsx';
import { isComposingEvent } from '../../utils/imeGuard.js';

// ---------- Skills ----------
export const SKILL_SOURCE_LABELS = { bundled: 'Bundled', organisation: 'From your organisation', claude: 'Claude Code', custom: 'Custom' };
export const SKILL_SOURCE_ORDER = ['bundled', 'organisation', 'claude', 'custom'];

export function SkillsViewBody({ skills, toggleSkill, setAllSkills, refreshSkills }) {
  const [importing, setImporting] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importNote, setImportNote] = useState('');
  // Import a git repo as a plugin pack (same installer as Runtimes & Updates › Git plugins).
  const importFromGit = async () => {
    const url = importUrl.trim();
    if (!url || !window.autobot || !window.autobot.installGitPlugin) return;
    setBusy(true); setImportNote(`Cloning ${url}…`);
    try {
      const r = await window.autobot.installGitPlugin({ url });
      if (!r || !r.ok) { setImportNote(`Import failed: ${(r && r.error) || 'unknown error'}`); return; }
      const c = (r.pack && r.pack.counts) || (r.entry && r.entry.packCounts) || {};
      const parts = ['skills', 'agents', 'commands', 'mcp', 'hooks'].filter((k) => Number(c[k]) > 0).map((k) => `${c[k]} ${k === 'mcp' ? 'MCP server' + (c[k] === 1 ? '' : 's') : (c[k] === 1 ? k.replace(/s$/, '') : k)}`);
      setImportNote(parts.length
        ? `Imported ${r.id}: ${parts.join(', ')}. Ask the agent to use them, e.g. "use the ${r.id} skills to…".`
        : `Cloned ${r.id}, but it has nothing Akron can load as a plugin (no SKILL.md, agents, commands or .mcp.json). You can still ask the agent to read the repo and build a tool or skill from it.`);
      setImportUrl('');
      if (refreshSkills) refreshSkills();
      loadImported();
    } finally { setBusy(false); }
  };
  // Repositories imported this way, each with Remove (there was no way to take one out
  // again from the app, found while recording the website video, 3 Dec).
  const [imported, setImported] = useState([]);
  const [confirmRemove, setConfirmRemove] = useState('');
  const loadImported = useCallback(async () => {
    try {
      const r = window.autobot && window.autobot.listGitPlugins ? await window.autobot.listGitPlugins() : null;
      setImported(r && Array.isArray(r.plugins) ? r.plugins.filter((p) => p && p.id) : []);
    } catch (_) { setImported([]); }
  }, []);
  useEffect(() => { if (importing) loadImported(); }, [importing, loadImported]);
  const removeImported = async (p) => {
    if (confirmRemove !== p.id) { setConfirmRemove(p.id); return; }
    setConfirmRemove('');
    setBusy(true);
    try {
      const r = window.autobot && window.autobot.uninstallGitPlugin ? await window.autobot.uninstallGitPlugin(p.id) : null;
      setImportNote(r && r.ok !== false ? `Removed ${p.name || p.id} (${r.removed || 0} items).` : `Could not remove ${p.name || p.id}: ${(r && r.error) || 'unknown error'}`);
      if (refreshSkills) refreshSkills();
      loadImported();
    } finally { setBusy(false); }
  };
  const [q, setQ] = useState('');
  const [group, setGroup] = useState('all'); // 'all' | source | 'enabled' | 'disabled'
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newContent, setNewContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // Re-read from disk when the panel opens so skills added by the model
  // (create_skill) or by another window show up immediately.
  useEffect(() => { if (refreshSkills) refreshSkills(); }, [refreshSkills]);

  const enabledCount = skills.filter((s) => s.enabled !== false).length;

  // Upload a .md file from disk → parsed + saved as a custom skill.
  const uploadSkill = async () => {
    setErr('');
    const picked = await window.autobot.pickSkillFile();
    if (!picked) return;
    if (picked.ok === false) { setErr(picked.error || 'Could not read file.'); return; }
    setBusy(true);
    const r = await window.autobot.addSkill(picked.name, picked.content);
    setBusy(false);
    if (!r || r.ok === false) { setErr((r && r.error) || 'Could not save skill.'); return; }
    if (refreshSkills) await refreshSkills();
  };

  // Author a skill inline (name + Markdown body).
  const saveSkill = async () => {
    setErr('');
    if (!newName.trim() || !newContent.trim()) { setErr('Name and content are required.'); return; }
    setBusy(true);
    const r = await window.autobot.addSkill(newName.trim(), newContent);
    setBusy(false);
    if (!r || r.ok === false) { setErr((r && r.error) || 'Could not save skill.'); return; }
    setAdding(false); setNewName(''); setNewContent('');
    if (refreshSkills) await refreshSkills();
  };

  const removeSkill = async (name) => {
    setErr('');
    const r = await window.autobot.deleteSkill(name);
    if (!r || r.ok === false) { setErr((r && r.error) || 'Could not delete skill.'); return; }
    if (refreshSkills) await refreshSkills();
  };

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    return skills.filter((s) => {
      if (group === 'enabled' && s.enabled === false) return false;
      if (group === 'disabled' && s.enabled !== false) return false;
      if (group !== 'all' && group !== 'enabled' && group !== 'disabled' && s.source !== group) return false;
      if (query) {
        const hay = (s.name + ' ' + s.description + ' ' + (s.source || '')).toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [skills, q, group]);

  const groups = useMemo(() => {
    const bySource = {};
    for (const s of filtered) (bySource[s.source || 'custom'] = bySource[s.source || 'custom'] || []).push(s);
    return SKILL_SOURCE_ORDER.map((src) => ({ src, label: SKILL_SOURCE_LABELS[src] || src, items: bySource[src] || [] }))
      .filter((g) => g.items.length > 0);
  }, [filtered]);

  return (
    <div className="panel skills-panel">
      <div className="panel-head">
        <h2>Skills</h2>
        <span className="muted">{enabledCount}/{skills.length} enabled</span>
      </div>

      <div className="skills-toolbar">
        <input aria-label="Search skills by name or description…"
          className="skills-search"
          placeholder="Search skills by name or description…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select aria-label="Filter by group" className="skills-filter" value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="all">All sources</option>
          <option value="enabled">Enabled only</option>
          <option value="disabled">Disabled only</option>
          {SKILL_SOURCE_ORDER.map((src) => (
            <option key={src} value={src}>{SKILL_SOURCE_LABELS[src] || src}</option>
          ))}
        </select>
        <button onClick={() => setAllSkills(true)}>Enable all</button>
        <button onClick={() => setAllSkills(false)}>Disable all</button>
        <button className="primary" disabled={busy} onClick={uploadSkill}><Icon name="Upload" size={13} /> Add skill (.md)</button>
        <button disabled={busy} onClick={() => { setAdding((v) => !v); setErr(''); }}>{adding ? 'Cancel' : 'New skill'}</button>
        <button disabled={busy} onClick={() => { setImporting((v) => !v); setErr(''); setImportNote(''); }} data-testid="skills-import-git-toggle">{importing ? 'Cancel' : <><Icon name="GitBranch" size={13} /> Import from GitHub</>}</button>
      </div>

      {importing && (
        <div className="skill-author" data-testid="skills-import-git">
          <p className="muted" style={{ margin: 0 }}>Paste a GitHub (or any git) repo made for Claude Code or other agents. Akron clones it and loads its skills, agents, commands and MCP servers; it stays up to date on launch.</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input aria-label="GitHub repository URL" style={{ flex: '1 1 260px', minWidth: 0 }} placeholder="https://github.com/owner/repo" value={importUrl} onChange={(e) => setImportUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingEvent(e)) importFromGit(); }} />
            <button className="primary" disabled={busy || !importUrl.trim()} onClick={importFromGit}>{busy ? 'Importing…' : 'Import'}</button>
          </div>
          {importNote && <p className="muted" style={{ margin: 0 }} data-testid="skills-import-note">{importNote}</p>}
          {imported.length > 0 && (
            <div className="skill-imported" data-testid="skills-imported-list">
              <p className="muted" style={{ margin: 0 }}>Imported repositories ({imported.length})</p>
              {imported.map((p) => {
                const c = p.packCounts || {};
                const what = ['skills', 'agents', 'commands'].filter((k) => Number(c[k]) > 0).map((k) => `${c[k]} ${k}`).join(', ');
                return (
                  <div key={p.id} className="skill-imported-row">
                    <span className="skill-imported-name" title={p.url || ''}>{p.name || p.id}</span>
                    {what && <span className="muted">{what}</span>}
                    <button type="button" disabled={busy} className={confirmRemove === p.id ? 'danger' : ''} onClick={() => removeImported(p)} onBlur={() => setConfirmRemove((v) => (v === p.id ? '' : v))}>
                      {confirmRemove === p.id ? 'Remove: sure?' : 'Remove'}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {err && <p className="form-error">{err}</p>}

      {adding && (
        <div className="skill-author">
          <input aria-label="Skill name" placeholder="Skill name (e.g. release-notes)" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <textarea aria-label="Skill body (Markdown)"
            rows={6}
            placeholder={'Markdown body. Optional frontmatter:\n---\nname: my-skill\ndescription: What it does\n---\n\n# Instructions…'}
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
          />
          <div className="row-actions">
            <button className="primary" disabled={busy} onClick={saveSkill}>Save skill</button>
            <span className="muted">Saved to ~/.autobot/skills/ and discoverable via the list_skills tool.</span>
          </div>
        </div>
      )}

      <p className="muted skills-hint">Enabled skills are auto-discoverable by the model via the "list_skills" tool. Toggle any skill on or off; changes persist and apply immediately. Upload any <code>.md</code> file to add your own skill.</p>

      {skills.length === 0 && (
        <EmptyState
          icon="Sparkles"
          title="No skills yet"
          body="Skills are instructions the agent loads when a task needs them. Write one above, or import a pack from GitHub."
          actionLabel="Refresh"
          onAction={refreshSkills}
        />
      )}
      {skills.length > 0 && filtered.length === 0 && (
        <EmptyState compact icon="Search" title="No skills match." actionLabel="Clear filters" onAction={() => { setQ(''); setGroup('all'); }} />
      )}

      {groups.map((g) => (
        <div key={g.src} className="skills-group">
          <div className="skills-group-head">{g.label} <span className="muted">{g.items.length}</span></div>
          {g.items.map((s) => {
            const on = s.enabled !== false;
            return (
              <div key={s.name} className={'skillitem' + (on ? '' : ' off')}>
                <button
                  className={'switch' + (on ? ' on' : '')}
                  role="switch"
                  aria-checked={on}
                  onClick={() => toggleSkill(s.name)}
                  title={on ? 'Click to deactivate' : 'Click to activate'}
                >
                  <span className="knob" />
                </button>
                <div className="skillitem-body">
                  <div className="skillitem-title">
                    <b>{s.name}</b>
                    <span className="skill-src">{SKILL_SOURCE_LABELS[s.source] || s.source}</span>
                  </div>
                  <span className="skillitem-desc">{s.description}</span>
                </div>
                {s.source === 'custom' && (
                  <button className="icon-btn" title="Delete skill" onClick={() => removeSkill(s.name)}><Icon name="Trash" size={13} /></button>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

// ---------- Plugins & Connectors (directory + install + configure + test) ----------
export function PluginsViewBody({ onOpenGdrive, gdriveState } = {}) {
  const [items, setItems] = useState([]);
  const [cats, setCats] = useState([]);
  const [q, setQ] = useState('');
  const [type, setType] = useState('all');
  const [cat, setCat] = useState('all');
  const [installedOnly, setInstalledOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [stats, setStats] = useState(null);
  const [shown, setShown] = useState(120);
  const [tab, setTab] = useState('directory');
  const [authBusy, setAuthBusy] = useState(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [editingId, setEditingId] = useState(null);
  const [cfgDraft, setCfgDraft] = useState({ apiKey: '', endpointUrl: '', command: '' });
  const [testMap, setTestMap] = useState({}); // id -> { ok, detail, error }

  const refreshStats = useCallback(async () => {
    try {
      const s = await window.autobot.pluginStats();
      if (s) setStats(s);
      const c = await window.autobot.pluginCategories();
      if (Array.isArray(c)) setCats(c);
    } catch (_) {}
  }, []);

  const refresh = useCallback(async () => {
    const opts = {};
    if (type !== 'all') opts.type = type;
    if (cat !== 'all') opts.category = cat;
    if (installedOnly) opts.installedOnly = true;
    const query = q.trim();
    setListLoading(true);
    try {
      const list = query
        ? await window.autobot.searchPlugins(query, { ...opts, limit: 600 })
        : await window.autobot.listPlugins(opts);
      setItems(Array.isArray(list) ? list : []);
      setListError('');
    } catch (e) {
      setListError((e && e.message) || 'Could not load the plugin directory.');
    } finally {
      setListLoading(false);
    }
  }, [q, type, cat, installedOnly]);

  useEffect(() => { refreshStats(); }, [refreshStats]);
  useEffect(() => { refresh(); }, [refresh]);
  // Any filter change starts the list over at the first page.
  useEffect(() => { setShown(120); }, [q, type, cat, installedOnly]);

  // Registry sync runs in the background; pick it up shortly after first paint.
  useEffect(() => {
    if (!stats || stats.registry) return;
    const t = setTimeout(refreshStats, 4000);
    return () => clearTimeout(t);
  }, [stats, refreshStats]);

  const setInstalled = async (id, on) => {
    setErr('');
    setBusy(true);
    try {
      const r = on ? await window.autobot.installPlugin(id) : await window.autobot.uninstallPlugin(id);
      if (r && r.ok === false) setErr(r.error);
      else if (r && r.needsSetup === 'gdrive' && onOpenGdrive) {
        onOpenGdrive();
      } else if (r && r.needsAuth) {
        // OAuth-gated connector: installation succeeded, the server wants a token.
        setErr('Installed. Click “Sign in” (or “Configure”) on the card to authorize with the provider.');
      } else if (r && r.needsValue) {
        setEditingId(id);
        setCfgDraft({ apiKey: '', endpointUrl: '', command: '' });
      } else if (r && r.connectError) setErr('Installed, but could not connect: ' + r.connectError);
      else if (on && r && r.entry && r.entry.auth === 'apikey' && !r.entry.connected) {
        setEditingId(id);
        setCfgDraft({ apiKey: '', endpointUrl: (r.entry.endpoint && r.entry.endpoint.url) || '', command: '' });
      }
    } finally {
      setBusy(false);
      await refresh();
      refreshStats();
    }
  };

  const openConfigure = (it) => {
    if (it.builtInAdapter === 'gdrive' && onOpenGdrive) {
      onOpenGdrive();
      return;
    }
    setEditingId((prev) => (prev === it.id ? null : it.id));
    setCfgDraft({
      apiKey: '',
      endpointUrl: (it.endpoint && it.endpoint.url) || '',
      command: (it.command && it.command.command) || '',
    });
  };

  const saveConfigure = async (it) => {
    setErr('');
    setAuthBusy(it.id);
    try {
      const r = await window.autobot.configurePlugin(it.id, cfgDraft);
      if (!r || r.ok === false) {
        const msg = (r && r.error) || 'Failed to save configuration';
        setErr(msg);
        setTestMap((m) => ({ ...m, [it.id]: { ok: false, error: msg } }));
      } else {
        setEditingId(null);
        setTestMap((m) => ({ ...m, [it.id]: { ok: true, detail: r.detail || `Connected (${(r.tools || []).length || 'OK'})` } }));
      }
    } catch (e) {
      setErr(e && e.message ? e.message : String(e));
    } finally {
      setAuthBusy(null);
      await refresh();
      refreshStats();
    }
  };

  const testConnector = async (it) => {
    setErr('');
    setAuthBusy(it.id);
    try {
      const r = await window.autobot.testPlugin(it.id);
      if (r && r.needsSetup === 'gdrive' && onOpenGdrive) {
        onOpenGdrive();
      }
      setTestMap((m) => ({
        ...m,
        [it.id]: r && r.ok
          ? { ok: true, detail: r.detail || 'OK' }
          : { ok: false, error: (r && r.error) || 'Test failed' },
      }));
    } catch (e) {
      setTestMap((m) => ({ ...m, [it.id]: { ok: false, error: e && e.message ? e.message : String(e) } }));
    } finally {
      setAuthBusy(null);
      await refresh();
      refreshStats();
    }
  };

  // Browser sign-in for an OAuth-gated connector (MCP OAuth 2.1 + PKCE).
  const signIn = async (id) => {
    setErr('');
    setAuthBusy(id);
    try {
      const r = await window.autobot.pluginAuthStart(id);
      if (!r || r.ok === false) setErr((r && r.error) || 'sign-in failed');
      else if (r.connected === false) setErr('Signed in, but the connector still refused: ' + (r.connectError || 'unknown error'));
      else if (r.error) setErr(r.error);
    } catch (e) {
      setErr(e && e.message ? e.message : String(e));
    } finally {
      setAuthBusy(null);
      await refresh();
      refreshStats();
    }
  };

  const signOut = async (id) => {
    setErr('');
    setAuthBusy(id);
    try {
      const r = await window.autobot.pluginSignOut(id);
      if (r && r.ok === false) setErr(r.error);
    } catch (e) {
      setErr(e && e.message ? e.message : String(e));
    } finally {
      setAuthBusy(null);
      await refresh();
      refreshStats();
    }
  };

  const refreshRegistry = async () => {
    setErr('');
    setBusy(true);
    try {
      const r = await window.autobot.refreshRegistry();
      await refreshStats();
      await refresh();
      if (r && r.ok === false) setErr(r.error || 'The directory of connectors could not be fetched.');
    } catch (e) {
      setErr(e && e.message ? e.message : String(e));
    } finally { setBusy(false); }
  };

  const installedCount = items.filter((i) => i.installed).length;
  const visible = items.slice(0, shown);
  const reg = stats && stats.registry;
  const regCount = reg ? reg.count || 0 : 0;

  return (
    <div className="panel plugins-panel">
      <div className="panel-head">
        <h2>Plugins &amp; Connectors</h2>
        <span className="muted">{installedCount} installed · {items.length} available</span>
      </div>
      <div className="seg">
        <button className={tab === 'directory' ? 'on' : ''} onClick={() => setTab('directory')}>Directory</button>
        <button className={tab === 'extensions' ? 'on' : ''} onClick={() => setTab('extensions')}>Chrome extensions</button>
      </div>

      {tab === 'extensions' && <ExtensionsView />}

      {tab === 'directory' && (<>
      <p className="muted">Connect external services so the model can read your docs, issues, messages, and data. Installing a connector registers it with the MCP layer; connectors marked “needs sign-in” require credentials before their tools work.</p>

      <div className="skills-toolbar">
        <input aria-label="Search plugins & connectors…" className="skills-search" placeholder="Search plugins & connectors…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Filter by type" className="skills-filter" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="all">All types</option>
          <option value="connector">Connectors</option>
          <option value="plugin">Plugins</option>
        </select>
        <select aria-label="Filter by category" className="skills-filter" value={cat} onChange={(e) => setCat(e.target.value)}>
          <option value="all">All categories</option>
          {cats.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={installedOnly} onChange={(e) => setInstalledOnly(e.target.checked)} /> Installed only</label>
      </div>

      {stats && (
        <div className="plugin-registry-row">
          <span className="muted">
            {(stats.curated && stats.curated.connectors) || stats.connectors} built-in connectors ·{' '}
            {(stats.curated && stats.curated.plugins) || stats.plugins} plugins · {stats.categories} categories
          </span>
          <span className="muted">
            {regCount > 0
              ? `+${regCount} live MCP servers${reg && reg.refreshing ? ' (syncing…)' : ''}`
              : reg && reg.refreshing ? 'Syncing MCP registry…' : 'MCP registry not synced yet'}
          </span>
          <button disabled={busy || (reg && reg.refreshing)} onClick={refreshRegistry}>Refresh registry</button>
        </div>
      )}

      {err && <p className="form-error">{err}</p>}
      {listLoading && items.length === 0 && <LoadingState label="Loading plugins and connectors…" skeleton={4} />}
      {!listLoading && listError && <ErrorState message={listError} onRetry={refresh} />}
      {!listLoading && !listError && items.length === 0 && (
        <EmptyState compact icon="Search" title="No plugins or connectors match." actionLabel="Clear filters" onAction={() => { setQ(''); setType('all'); setCat('all'); setInstalledOnly(false); }} />
      )}

      <div className="plugin-grid">
        {visible.map((it) => {
          const isDrive = it.builtInAdapter === 'gdrive';
          const isConnected = isDrive ? !!(gdriveState && gdriveState.connected) : !it.requiresSignIn;
          const tr = testMap[it.id];
          return (
          <div key={it.id} className={'plugin-card' + (it.installed ? ' installed' : '') + (it.available === false ? ' unavailable' : '')}>
            <div className="plugin-card-head">
              <div className="plugin-card-id">
                <ConnectorLogo id={it.id} name={it.name} url={it.endpoint && it.endpoint.url} type={it.type} />
                <div className="plugin-card-meta">
                  <b>{it.name}</b>
                  <span className="skill-src">{it.category}</span>
                </div>
              </div>
              {(it.available !== false || it.installed) && (
                <button
                  className={it.installed ? '' : 'primary'}
                  disabled={busy}
                  onClick={() => setInstalled(it.id, !it.installed)}
                >
                  {it.installed ? 'Remove' : 'Install'}
                </button>
              )}
            </div>
            <p className="plugin-card-desc">{it.description}</p>
            {it.available === false && <p className="plugin-card-unavailable muted">{it.unavailableReason || 'Not available yet — no official MCP server'}</p>}
            <div className="plugin-card-foot">
              <span className="muted">{it.auth === 'none' ? 'No sign-in needed' : it.auth === 'oauth' ? 'OAuth sign-in' : 'API key'}</span>
              <span className="badge">{it.type}</span>
              {it.origin === 'registry' && <span className="badge">registry</span>}
              {it.installed && !isConnected && <span className="badge warn">needs sign-in</span>}
              {it.installed && isConnected && <span className="badge ok">{it.toolCount > 0 ? countOf(it.toolCount, 'tool') : (isDrive && gdriveState ? `connected (${gdriveState.mode || 'drive'})` : 'connected')}</span>}
              {it.installed && isDrive && (
                <button className="plugin-auth primary" onClick={() => onOpenGdrive && onOpenGdrive()}>
                  {isConnected ? 'Configure Drive' : 'Set up'}
                </button>
              )}
              {it.installed && !isDrive && it.endpoint && it.auth === 'oauth' && (
                it.requiresSignIn
                  ? <button className="plugin-auth primary" disabled={authBusy === it.id} onClick={() => signIn(it.id)}>
                      {authBusy === it.id ? 'Signing in…' : 'Sign in'}
                    </button>
                  : <button className="plugin-auth" disabled={authBusy === it.id} onClick={() => signOut(it.id)}>
                      Sign out
                    </button>
              )}
              {it.installed && !isDrive && (it.auth === 'apikey' || it.secretLabel || (it.auth === 'oauth' && !it.endpoint)) && (
                <button className={'plugin-auth' + (it.requiresSignIn ? ' primary' : '')} disabled={authBusy === it.id} onClick={() => openConfigure(it)}>
                  {editingId === it.id ? 'Close' : (it.requiresSignIn ? 'Configure' : 'Edit key')}
                </button>
              )}
              {it.installed && (
                <button className="plugin-auth" disabled={authBusy === it.id} onClick={() => testConnector(it)}>
                  {authBusy === it.id ? 'Testing…' : 'Test'}
                </button>
              )}
            </div>
            {tr && (
              <div className={'plugin-test-res ' + (tr.ok ? 'ok' : 'err')}>
                {tr.ok ? `✓ ${tr.detail}` : `✕ ${tr.error}`}
              </div>
            )}
            {it.installed && editingId === it.id && (
              <div className="plugin-cfg-drawer">
                <input aria-label="API key or token"
                  type={it.secretLabel && !/URL/.test(it.secretLabel) ? 'text' : 'password'}
                  placeholder={it.secretLabel ? it.secretLabel + '…' : it.auth === 'oauth' ? 'Bearer / personal access token…' : 'Paste API key / token…'}
                  value={cfgDraft.apiKey}
                  onChange={(e) => setCfgDraft((d) => ({ ...d, apiKey: e.target.value }))}
                />
                <input aria-label="Optional MCP server URL (https://.../mcp)"
                  type="text"
                  placeholder="Optional MCP server URL (https://.../mcp)"
                  value={cfgDraft.endpointUrl}
                  onChange={(e) => setCfgDraft((d) => ({ ...d, endpointUrl: e.target.value }))}
                />
                <input aria-label="Optional stdio MCP command (e.g. npx -y @org/mcp)"
                  type="text"
                  placeholder="Optional stdio MCP command (e.g. npx -y @org/mcp)"
                  value={cfgDraft.command}
                  onChange={(e) => setCfgDraft((d) => ({ ...d, command: e.target.value }))}
                />
                <div className="plugin-cfg-actions">
                  <button className="btn-mini primary" disabled={authBusy === it.id} onClick={() => saveConfigure(it)}>
                    {authBusy === it.id ? 'Connecting…' : 'Save & Connect'}
                  </button>
                  <button className="btn-mini" onClick={() => setEditingId(null)}>Cancel</button>
                </div>
              </div>
            )}
          </div>
          );
        })}
      </div>

      {items.length > visible.length && (
        <div className="plugin-more">
          <button onClick={() => setShown((n) => n + 240)}>
            Show more ({items.length - visible.length} left)
          </button>
        </div>
      )}
      </>)}
    </div>
  );
}

// ---------- Chrome extensions ----------
export function ExtensionsView() {
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [opened, setOpened] = useState({});

  const refresh = useCallback(async () => {
    try {
      const list = await window.autobot.extensionList();
      setRows(Array.isArray(list) ? list : []);
      const st = await window.autobot.extensionStatus();
      if (st) setStatus(st);
    } catch (e) {
      setErr(e && e.message ? e.message : String(e));
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => window.autobot.onExtensionWindowError((msg) => {
    setErr(String(msg || 'The extension window could not load.'));
    refresh();
  }), [refresh]);

  const rescan = async () => {
    setBusy(true); setErr('');
    try { await window.autobot.extensionScan(); await refresh(); }
    catch (e) { setErr(e && e.message ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const open = async (row) => {
    setBusy(true); setErr('');
    try {
      const r = await window.autobot.extensionOpen({ extensionId: row.id, page: row.defaultPage });
      if (!r || r.ok === false) setErr((r && (r.message || r.error)) || 'Could not open the extension.');
      else setOpened((o) => ({ ...o, [row.id]: r.windowId }));
      await refresh();
    } catch (e) { setErr(e && e.message ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const close = async (row) => {
    const id = opened[row.id];
    if (!id) return;
    await window.autobot.extensionClose(id);
    setOpened((o) => { const n = { ...o }; delete n[row.id]; return n; });
    await refresh();
  };

  return (
    <div className="extensions-view">
      <p className="muted">
        Unpacked Chrome MV3/MV2 extensions are hosted with a real <code>chrome-extension://</code> origin and a
        <code> chrome.*</code> surface backed by Akron Code. Drop a folder in <code>~/.autobot/extensions/&lt;id&gt;</code> and rescan.
      </p>
      <div className="plugin-registry-row">
        <span className="muted">
          {rows.length} installed{status ? ` · ${status.native} native · ${status.windows} open · ${status.sinks} attached` : ''}
          {status && status.bridge ? ` · bridge ${status.bridge.ready ? 'ready' : 'off'}${status.bridge.port ? ' on :' + status.bridge.port : ''}` : ''}
        </span>
        <button disabled={busy} onClick={rescan}>{busy ? 'Working…' : 'Rescan folder'}</button>
      </div>

      {err && <p className="form-error">{err}</p>}
      {rows.length === 0 && (
        <p className="muted">No extensions installed. Add one under <code>~/.autobot/extensions/&lt;id&gt;/manifest.json</code>.</p>
      )}

      <div className="plugin-grid">
        {rows.map((row) => (
          <div key={row.id} className="plugin-card">
            <div className="plugin-card-head">
              <div>
                <b>{row.name}</b>
                <span className="skill-src">{row.version} · MV{row.manifestVersion}{row.hasBackground ? ' · worker' : ''}</span>
              </div>
              <div className="ext-actions">
                {opened[row.id]
                  ? <button onClick={() => close(row)}>Close</button>
                  : <button className="primary" disabled={busy} onClick={() => open(row)}>Open</button>}
              </div>
            </div>
            {row.description && <p className="plugin-card-desc">{row.description}</p>}
            <div className="plugin-card-foot">
              <span className="muted mono-id">{row.id}</span>
            </div>
            {row.permissions.length > 0 && (
              <div className="ext-perms">
                {row.permissions.slice(0, 8).map((p) => <span key={p} className="badge">{p}</span>)}
                {row.permissions.length > 8 && <span className="badge">+{row.permissions.length - 8}</span>}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------- Scheduled tasks (delegated to AutomationsView hub) ----------

// ProjectsView, McpView, NotebooksView extracted to src/features/WorkspacePanels.jsx

// ---------- Terminal ----------
export function TerminalView({ terminal, setTerminal, startTerminal, runInTerminal, writeTerminal, killTerminal }) {
  const [cmd, setCmd] = useState('');
  const active = terminal.tabs.find((t) => t.id === terminal.active);
  const submit = (e) => {
    e.preventDefault();
    if (!cmd.trim()) return;
    runInTerminal(cmd);
    setCmd('');
  };
  return (
    <div className="panel terminal-panel">
      <div className="panel-head"><h2>Terminal</h2>
        <div><button onClick={startTerminal}>+ New tab</button> <button onClick={() => writeTerminal('\x03')} title="Send Ctrl-C">Ctrl-C</button></div>
      </div>
      {terminal.tabs.length === 0 && <p className="muted">No terminal tabs. Start one to run shell commands.</p>}
      {terminal.tabs.length > 0 && (
        <div className="term-tabs">
          {terminal.tabs.map((t) => (
            <button key={t.id} className={'term-tab ' + (t.id === terminal.active ? 'on' : '')} aria-keyshortcuts="Delete" onKeyDown={(e) => { if (e.key === 'Delete') { e.preventDefault(); killTerminal(t.id); } }} onClick={() => setTerminal((s) => ({ ...s, active: t.id }))}>
              {t.id} <span className="term-cwd">{t.cwd.split('/').pop()}</span>
              <span className="term-close" aria-hidden="true" onClick={(e) => { e.stopPropagation(); killTerminal(t.id); }}>×</span>
            </button>
          ))}
        </div>
      )}
      {active && (
        <>
          <pre className="term-output">{active.output || '(no output)'}</pre>
          <form className="term-input" onSubmit={submit}>
            <span className="term-prompt">$</span>
            <input aria-label="Terminal command" value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="command…" autoFocus />
          </form>
        </>
      )}
    </div>
  );
}
