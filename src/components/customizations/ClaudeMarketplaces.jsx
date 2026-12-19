import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { orcaPluginsChanged } from '../../orcaPlugins.js';
import { updatesLine } from './marketplaceText.js';
import { RatingBadge, PluginReviews } from './PluginReviews.jsx';
import { reviewKey } from '../../utils/reviewKey.js';
import { EmptyState, ErrorState, LoadingState } from '../common/States.jsx';
import { isComposingEvent } from '../../utils/imeGuard.js';
import { tr as tf, tfCount } from '../../utils/r1-i18n.js'; // lazy i18n-dom: this panel is bundled in Node tests
import { createRequestSeq, validOpenId, dataFor } from '../../utils/r1-hunt59.js';

// Item 52: Claude Code plugin marketplaces (electron/plugin-marketplaces.js).
// Add a marketplace repository, browse and search its plugins, install one.
// Nothing is cloned or loaded before you click; installs go into Akron only.
// Item 53: Orca catalogs (orca-catalog.json) are marketplaces too; their plugins
// install their data parts only (electron/orca-plugins.js).
const KIND = { folder: 'in the marketplace', url: 'own repository', github: 'own repository', 'git-subdir': 'folder of a repository', orca: 'Orca plugin' };
const ORCA_KINDS = { themes: 'look', terminalThemes: 'terminal theme', fonts: 'font', syntaxes: 'syntax', iconThemes: 'icon theme', mcpServers: 'MCP server' };

/** "2 looks, 1 font" from an installed Orca plugin record. */
export function orcaAddedSummary(p) {
  if (!p) return '';
  // Hunt 59 (r1, item 17): each count is one translatable template with its plural form.
  const n = (c, one, other) => (c ? tfCount(c, { one, other }) : '');
  const len = (k) => (p[k] || []).length;
  return [
    n(len('looks'), '{n} look', '{n} looks'),
    n(len('terminalThemes'), '{n} terminal theme', '{n} terminal themes'),
    n(len('fonts'), '{n} font', '{n} fonts'),
    n(len('syntaxes'), '{n} syntax', '{n} syntaxes'),
    n(len('iconThemes'), '{n} icon theme', '{n} icon themes'),
    n(len('mcp'), '{n} MCP server (off until you enable it)', '{n} MCP servers (off until you enable them)'),
    n(Number(p.editorThemes) || 0, '{n} editor theme', '{n} editor themes'),
  ].filter(Boolean).join(', ');
}
/** Where to find what an Orca plugin added (hand test 5 Dec: a terminal colour pack said "Pick its
 *  look in Settings → Appearance" although it adds no look). */
export function orcaWhereHint(p) {
  if (!p) return '';
  const has = (k) => Array.isArray(p[k]) && p[k].length > 0;
  const parts = [];
  if (has('looks')) parts.push('pick its look in Settings → Appearance');
  const appear = [has('terminalThemes') && 'terminal colours', has('fonts') && 'fonts'].filter(Boolean);
  if (appear.length) parts.push(`choose its ${appear.join(' and ')} in Settings → Appearance › From Orca plugins`);
  const ide = [p.editorThemes > 0 && 'editor theme', has('iconThemes') && 'file icons'].filter(Boolean);
  if (ide.length) parts.push(`pick its ${ide.join(' and ')} in the IDE's Themes panel`);
  if (has('syntaxes')) parts.push('the IDE editor colours its languages on its own');
  if (!parts.length) return '';
  const t = parts.join('; ');
  return t[0].toUpperCase() + t.slice(1) + '.';
}
const PAGE = 48;
const I18N = { tf, tfCount }; // hunt 59 (r1): the reviews panel's sentences, translated


export function ClaudeMarketplaces({ query = '', setNotice, setError, onChanged }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [list, setList] = useState([]);
  const [official, setOfficial] = useState(null);
  const [orcaCatalogs, setOrcaCatalogs] = useState([]);
  const [spec, setSpec] = useState('');
  const [busy, setBusy] = useState('');
  const [openId, setOpenId] = useState('');
  const [rawData, setData] = useState(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [limit, setLimit] = useState(PAGE);
  // Roadmap Phase 11: each plugin's stars from akroncode.dev, and the one whose reviews are open.
  const [ratings, setRatings] = useState({});
  const [ratingsOff, setRatingsOff] = useState(false);
  const [openReviews, setOpenReviews] = useState('');
  const [listLoaded, setListLoaded] = useState(false);
  const [listError, setListError] = useState('');
  const [pluginsError, setPluginsError] = useState('');
  // Hunt 59 (r1, item 2): only the open tab's own plugin list is ever drawn or acted on.
  const data = dataFor(rawData, openId);

  const load = useCallback(async () => {
    if (!api || !api.marketplaces) { setListLoaded(true); return; }
    try {
      const r = await api.marketplaces();
      if (r && r.ok) { setList(r.marketplaces || []); setOfficial(r.official || null); setOrcaCatalogs(r.orca || []); setListError(''); }
      else setListError((r && r.error) || 'Could not read your marketplaces.');
    } catch (e) { setListError((e && e.message) || 'Could not read your marketplaces.'); }
    setListLoaded(true);
  }, [api]);
  useEffect(() => { load(); }, [load]);

  // Hunt 59 (r1, item 2): the answer is tagged with its marketplace and a stale one (an earlier tab,
  // an earlier read of this tab) is dropped, so Install never pairs tab B with a card from tab A.
  const pluginsSeq = useRef(null);
  if (!pluginsSeq.current) pluginsSeq.current = createRequestSeq();
  const loadPlugins = useCallback(async (id) => {
    if (!api || !id) return;
    const req = pluginsSeq.current.next();
    setPluginsError('');
    try {
      const r = await api.marketplacePlugins(id, {});
      if (!pluginsSeq.current.isCurrent(req)) return;
      setData(r && r.ok ? { ...r, id } : null);
      if (r && !r.ok) { setPluginsError(r.error || 'Could not read this marketplace.'); if (setError) setError(r.error); }
    } catch (e) { if (pluginsSeq.current.isCurrent(req)) setPluginsError((e && e.message) || 'Could not read this marketplace.'); }
  }, [api, setError]);
  useEffect(() => { setData(null); if (openId) loadPlugins(openId); else pluginsSeq.current.cancel(); setSearch(''); setCategory(''); setLimit(PAGE); setOpenReviews(''); }, [openId, loadPlugins]);
  // Hunt 59 (r1, item 1): an open id that is not in the list (the tab was just removed) moves to the first tab.
  useEffect(() => { const next = validOpenId(list, openId); if (next !== openId) setOpenId(next); }, [list, openId]);

  const add = async (value) => {
    const v = String(value || '').trim();
    if (!v || !api) return;
    setBusy('add');
    try {
      const r = await api.marketplaceAdd(v);
      if (!r || !r.ok) { if (setError) setError((r && r.error) || 'Could not add the marketplace'); return; }
      setSpec('');
      if (setNotice) setNotice(tfCount(r.marketplace.count, { one: 'Added {name}: {n} plugin. Nothing is installed until you pick one.', other: 'Added {name}: {n} plugins. Nothing is installed until you pick one.' }, { name: r.marketplace.name }));
      await load();
      setOpenId(r.marketplace.id);
    } finally { setBusy(''); }
  };
  const refresh = async (m) => {
    setBusy('refresh:' + m.id);
    try {
      const r = await api.marketplaceRefresh(m.id);
      if (!r || !r.ok) { if (setError) setError((r && r.error) || 'Could not refresh'); return; }
      // Item 52: Refresh also looks for newer versions of the plugins installed from it (nothing changes until Update).
      let c = null;
      try { if (api.marketplaceCheckUpdates) c = await api.marketplaceCheckUpdates(m.id); } catch (_) {}
      if (setNotice) setNotice(tfCount(r.marketplace.count, { one: '{name}: {n} plugin.', other: '{name}: {n} plugins.' }, { name: r.marketplace.name }) + updatesLine(c, { tf, tfCount }));
      await load(); if (m.id === openId) await loadPlugins(m.id); // another tab's refresh leaves this tab's cards alone
    } finally { setBusy(''); }
  };
  const remove = async (m) => {
    if (typeof window.confirm === 'function' && !window.confirm(`Remove the marketplace ${m.name}? Plugins you installed from it stay installed.`)) return;
    setBusy('remove:' + m.id);
    try {
      const r = await api.marketplaceRemove(m.id);
      if (!r || !r.ok) { if (setError) setError((r && r.error) || 'Could not remove'); return; }
      // Hunt 59 (r1, item 1): drop it from the list now, so the tab effect never re-opens the removed id.
      setList((l) => l.filter((x) => x.id !== m.id));
      if (openId === m.id) setOpenId('');
      await load();
    } finally { setBusy(''); }
  };
  const install = async (p) => {
    setBusy('install:' + p.name);
    try {
      let r = await api.marketplaceInstall(openId, p.name);
      // Another source already installed a plugin with this name: replace it only when the user says so.
      if (r && !r.ok && (r && r.needsConfirm && typeof window.confirm === 'function' && window.confirm(`${r.error || 'A plugin with this name is already installed from another source.'}\n\nReplace it with this one?`))) r = await api.marketplaceInstall(openId, p.name, { confirmOverwrite: true });
      if (!r || !r.ok) { if (setError) setError((r && r.error) || `Could not install ${p.title || p.name}`); return; }
      if (p.format === 'orca') {
        const added = orcaAddedSummary(r.plugin);
        const warn = r.plugin && r.plugin.warnings && r.plugin.warnings.length ? ` Skipped: ${r.plugin.warnings.join(' ')}` : '';
        if (setNotice) { const where = orcaWhereHint(r.plugin); setNotice((added ? tf('Installed {name}: {added}.', { name: p.title || p.name, added }) : tf('Installed {name}.', { name: p.title || p.name })) + (where ? ` ${where}` : '') + warn); }
        await orcaPluginsChanged();
        try { window.dispatchEvent(new CustomEvent('akron:orca-plugins-changed')); } catch (_) {}
      } else {
        const c = (r.pack && r.pack.counts) || {};
        const KINDS = { skills: ['{n} skill', '{n} skills'], agents: ['{n} agent', '{n} agents'], commands: ['{n} command', '{n} commands'] };
        const parts = ['skills', 'agents', 'commands'].filter((k) => c[k]).map((k) => tfCount(c[k], { one: KINDS[k][0], other: KINDS[k][1] }));
        if (setNotice) setNotice(parts.length ? tf('Installed {name}: {added}.', { name: p.name, added: parts.join(', ') }) : tf('Installed {name}.', { name: p.name }));
      }
      await loadPlugins(openId);
      if (onChanged) { try { await onChanged(); } catch (_) {} }
    } finally { setBusy(''); }
  };
  // Item 52: install the newer version of an installed plugin (its files only; settings stay).
  const update = async (p) => {
    if (!api.marketplaceUpdate) return;
    setBusy('update:' + p.name);
    try {
      const r = await api.marketplaceUpdate(openId, p.name);
      if (!r || !r.ok) { if (setError) setError((r && r.error) || `Could not update ${p.name}`); return; }
      if (setNotice) setNotice(`Updated ${p.name}.`);
      await loadPlugins(openId);
      if (onChanged) { try { await onChanged(); } catch (_) {} }
    } finally { setBusy(''); }
  };
  const updateAll = async () => {
    const list = ((data && data.plugins) || []).filter((p) => p.installed && p.update);
    if (!list.length || !api.marketplaceUpdate) return;
    const failed = [];
    for (const p of list) {
      setBusy('update:' + p.name);
      try { const r = await api.marketplaceUpdate(openId, p.name); if (!r || !r.ok) failed.push(p.name); } catch (_) { failed.push(p.name); }
    }
    setBusy('');
    if (failed.length && setError) setError(`Could not update ${failed.join(', ')}.`);
    else if (setNotice) setNotice(tfCount(list.length, { one: 'Updated {n} plugin.', other: 'Updated {n} plugins.' }));
    await loadPlugins(openId);
    if (onChanged) { try { await onChanged(); } catch (_) {} }
  };
  const uninstall = async (p) => {
    if (typeof window.confirm === 'function' && !window.confirm(`Remove ${p.name}? This deletes only the files Akron installed for it.`)) return;
    setBusy('remove:' + p.name);
    try {
      const r = p.format === 'orca' ? await api.orcaRemove(p.id) : await api.uninstallGitPlugin(p.id);
      if (!r || r.ok === false) { if (setError) setError((r && r.error) || `Could not remove ${p.name}`); return; }
      if (p.format === 'orca') {
        await orcaPluginsChanged();
        try { window.dispatchEvent(new CustomEvent('akron:orca-plugins-changed')); } catch (_) {}
      }
      if (setNotice) setNotice(`Removed ${p.name}.`);
      await loadPlugins(openId);
      if (onChanged) { try { await onChanged(); } catch (_) {} }
    } finally { setBusy(''); }
  };

  const outer = String(query || '').toLowerCase();
  const shown = useMemo(() => {
    const plugins = (data && data.plugins) || [];
    const q = `${outer} ${search}`.trim().toLowerCase();
    return plugins.filter((p) => (!category || p.category === category) && (!q || `${p.name} ${p.title || ''} ${p.description} ${p.category}`.toLowerCase().includes(q)));
  }, [data, outer, search, category]);

  const market = list.find((m) => m.id === openId) || null;
  const keyOf = useCallback((p) => (market ? reviewKey(market.url, p.name) : ''), [market]);
  const visibleKeys = useMemo(() => shown.slice(0, limit).map(keyOf).filter(Boolean), [shown, limit, keyOf]);
  const fetchRatings = useCallback(async (keys) => {
    if (!api || !api.reviewsSummary || !keys.length) return;
    try {
      const r = await api.reviewsSummary('plugin', keys);
      if (r && r.off) { setRatingsOff(true); return; }
      if (!r || !r.ok) return; // offline: the cards simply show no stars
      setRatings((prev) => { const next = { ...prev }; for (const k of keys) next[k] = r.items[k] || { average: null, count: 0 }; return next; });
    } catch (_) {}
  }, [api]);
  useEffect(() => {
    const missing = visibleKeys.filter((k) => !(k in ratings));
    for (let i = 0; i < missing.length; i += 100) fetchRatings(missing.slice(i, i + 100));
  }, [visibleKeys]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!api || !api.marketplaces) return null;
  const hasOfficial = official && list.some((m) => /claude-plugins-official/.test(m.url));

  return (
    <section className="cust-shelf" data-testid="claude-marketplaces">
      <div className="cust-shelf-head">
        <h2>Plugin marketplaces</h2>
        <span className="cust-shelf-sub">Add a Claude Code marketplace or an Orca catalog, then install the plugins you want: skills, agents and commands go into Akron only; Orca plugins bring their looks, terminal themes, fonts, syntaxes and icon themes; MCP servers stay off until you enable them. Akron never runs plugin code.</span>
      </div>
      <div className="mkt-add">
        <input className="mkt-input" value={spec} placeholder="owner/name or a git URL" aria-label="Marketplace repository" disabled={busy === 'add'}
          onChange={(e) => setSpec(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingEvent(e)) add(spec); }} />
        <button type="button" className="primary" disabled={busy === 'add' || !spec.trim()} onClick={() => add(spec)}>{busy === 'add' ? 'Adding…' : 'Add marketplace'}</button>
        {official && !hasOfficial && (
          <button type="button" className="cust-ghost-btn" disabled={busy === 'add'} onClick={() => add(official.spec)}>Add {official.label}</button>
        )}
        {orcaCatalogs.filter((c) => !list.some((m) => m.url.toLowerCase().includes(c.spec.toLowerCase()))).map((c) => (
          <button key={c.spec} type="button" className="cust-ghost-btn" disabled={busy === 'add'} onClick={() => add(c.spec)}>Add {c.label}</button>
        ))}
      </div>
      {!listLoaded && <LoadingState compact label="Loading marketplaces…" />}
      {listLoaded && listError && <ErrorState compact message={listError} onRetry={load} />}
      {listLoaded && !listError && !list.length && (
        <EmptyState
          compact
          className="mkt-empty"
          icon="Plugin"
          title="No marketplace yet."
          body={official ? `${official.label} lists hundreds of plugins.` : 'A marketplace is a catalogue of plugins you can install in one click.'}
          actionLabel={official && !hasOfficial ? `Add ${official.label}` : ''}
          onAction={official ? () => add(official.spec) : null}
        />
      )}
      {openId && !data && !pluginsError && <LoadingState compact label="Loading plugins…" />}
      {openId && !data && pluginsError && <ErrorState compact message={pluginsError} onRetry={() => loadPlugins(openId)} />}
      {list.length > 0 && (
        <div className="mkt-tabs" role="tablist" aria-label="Marketplaces">
          {list.map((m) => (
            <span key={m.id} className={'mkt-tab' + (openId === m.id ? ' on' : '')}>
              <button type="button" role="tab" aria-selected={openId === m.id} onClick={() => setOpenId(m.id)}>{m.name} <em>{m.count}</em></button>
              <button type="button" className="mkt-mini" title="Refresh" aria-label={`Refresh ${m.name}`} disabled={Boolean(busy)} onClick={() => refresh(m)}>{busy === 'refresh:' + m.id ? '…' : '↻'}</button>
              <button type="button" className="mkt-mini" title="Remove marketplace" aria-label={`Remove ${m.name}`} disabled={Boolean(busy)} onClick={() => remove(m)}>×</button>
            </span>
          ))}
        </div>
      )}
      {data && (
        <>
          <div className="mkt-filter">
            <input className="mkt-input" value={search} placeholder={`Search ${data.total} plugins`} aria-label="Search plugins" onChange={(e) => { setSearch(e.target.value); setLimit(PAGE); }} />
            <select className="mkt-select" value={category} aria-label="Category" onChange={(e) => { setCategory(e.target.value); setLimit(PAGE); }}>
              <option value="">All categories</option>
              {data.categories.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <span className="mkt-count">{shown.length} shown · {data.plugins.filter((p) => p.installed).length} installed{data.plugins.some((p) => p.update) ? ` · ${data.plugins.filter((p) => p.update).length} to update` : ''}</span>
            {data.plugins.some((p) => p.installed && p.update) && (
              <button type="button" className="cust-ghost-btn" data-testid="mkt-update-all" disabled={Boolean(busy)} onClick={updateAll}>Update all</button>
            )}
          </div>
          {!shown.length && <EmptyState compact className="mkt-empty" icon="Search" title="No plugins match." actionLabel="Clear filters" onAction={() => { setSearch(''); setCategory(''); }} />}
          <div className="cust-pack-grid">
            {shown.slice(0, limit).map((p) => {
              // The label follows what was clicked, not the state mid-reload (hand test 20:15: "Installing…" flashed after a removal).
              const isBusy = busy === 'install:' + p.name || busy === 'remove:' + p.name || busy === 'update:' + p.name;
              const removing = busy === 'remove:' + p.name;
              const blocked = p.format === 'orca' && !p.installed && p.installable === false;
              const orcaNote = p.format === 'orca' ? [p.execution, p.license ? `licence ${p.license}` : 'no licence listed', (p.supported || []).map((x) => ORCA_KINDS[x.kind] || x.kind).join(', ')].filter(Boolean).join(' · ') : '';
              return (
                <div key={p.name} className={'cust-pack-card' + (p.installed ? ' installed' : '')} data-testid="mkt-plugin">
                  <div className="cust-pack-top">
                    <div className="cust-card-copy">
                      <div className="cust-card-title-row">
                        <span className="cust-card-title">{p.title || p.name}</span>
                        {p.category && <span className="cust-pack-badge">{p.category}</span>}
                        {p.installed && p.update && <span className="cust-pack-badge" data-testid="mkt-update-ready">Update ready</span>}
                      </div>
                      <div className="cust-pack-desc">{p.description || 'No description.'}</div>
                      {!ratingsOff && keyOf(p) && api.reviewsSummary && (
                        <RatingBadge summary={ratings[keyOf(p)]} t={I18N} open={openReviews === keyOf(p)} onOpen={() => setOpenReviews((k) => (k === keyOf(p) ? '' : keyOf(p)))} />
                      )}
                    </div>
                    {p.installed && p.update && !removing && (
                      <button type="button" className="primary" data-testid="mkt-update" disabled={Boolean(busy)} onClick={() => update(p)}>
                        {busy === 'update:' + p.name ? 'Updating…' : 'Update'}
                      </button>
                    )}
                    <button type="button" className={p.installed ? 'cust-ghost-btn' : 'primary'} disabled={blocked || isBusy || /^(install|remove|update):/.test(busy)}
                      title={blocked ? p.refusal : undefined} onClick={() => (p.installed ? uninstall(p) : install(p))}>
                      {isBusy && busy !== 'update:' + p.name ? (removing ? 'Removing…' : 'Installing…') : (p.installed ? 'Uninstall' : (blocked ? 'Not supported yet' : 'Install'))}
                    </button>
                  </div>
                  <div className="cust-pack-note">{p.author ? `${p.author} · ` : ''}{KIND[p.kind] || p.kind}{p.version ? ` · v${p.version}` : ''}{orcaNote ? ` · ${orcaNote}` : ''}</div>
                  {p.format === 'orca' && (blocked || (p.unsupported || []).length > 0) && (
                    <div className="cust-pack-note" data-testid="orca-unsupported">
                      {blocked ? p.refusal : `Not supported yet: ${p.unsupported.map((u) => `${u.kind} (${u.reason})`).join(' ')}`}
                    </div>
                  )}
                  {!ratingsOff && openReviews && openReviews === keyOf(p) && (
                    <PluginReviews api={api} kind="plugin" itemKey={openReviews} t={I18N} title={p.title || p.name} onChanged={(k) => fetchRatings([k])} />
                  )}
                </div>
              );
            })}
          </div>
          {shown.length > limit && <button type="button" className="cust-ghost-btn mkt-more" onClick={() => setLimit((n) => n + PAGE)}>Show {Math.min(PAGE, shown.length - limit)} more</button>}
        </>
      )}
    </section>
  );
}

export default ClaudeMarketplaces;
