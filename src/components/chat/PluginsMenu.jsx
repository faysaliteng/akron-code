import React, { useEffect, useMemo, useState } from 'react';
import { countOf } from '../../utils/plural.js';
import { dirGlyph } from '../../utils/r1-hunt59.js';
import ConnectorLogo from '../../ConnectorLogo.jsx';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';

/**
 * Composer "+ → Plugins": installed plugins and connectors with an on/off switch,
 * Reconnect for ones that need attention, installed skill packs, search, and
 * "Manage plugins" (Customizations). Same shape as the Claude app's menu.
 */
export function usePluginsAttention() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const rows = (await window.autobot?.listPlugins?.({ installedOnly: true, limit: 500 })) || [];
        if (alive) setCount(rows.filter((r) => needsAttention(r)).length);
      } catch (_) {}
    };
    load();
    const t = setVisibleInterval(load, 60000);
    return () => { alive = false; clearVisibleInterval(t); };
  }, []);
  return count;
}

const needsAttention = (r) => r && r.installed && r.enabled !== false && r.type === 'connector' && (r.requiresSignIn || (!r.connected && r.auth !== 'none'));

export function PluginsMenu({ onBack, onManage, Icon }) {
  const [rows, setRows] = useState(null);
  const [packs, setPacks] = useState([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');

  const load = async () => {
    try {
      const list = (await window.autobot?.listPlugins?.({ installedOnly: true, limit: 500 })) || [];
      setRows(list);
    } catch (_) { setRows([]); }
    try {
      const r = await window.autobot?.repoPacksList?.();
      setPacks(((r && r.packs) || []).filter((p) => p.installed));
    } catch (_) {}
  };
  useEffect(() => { load(); }, []);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    const all = rows || [];
    return t ? all.filter((r) => (r.name + ' ' + (r.description || '') + ' ' + (r.category || '')).toLowerCase().includes(t)) : all;
  }, [rows, q]);
  const shownPacks = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? packs.filter((p) => (p.name + ' ' + (p.description || '')).toLowerCase().includes(t)) : packs;
  }, [packs, q]);

  const toggle = async (r) => {
    setBusy(r.id); setNote('');
    try {
      const next = r.enabled === false;
      const res = await window.autobot?.setPluginEnabled?.(r.id, next);
      if (res && res.ok === false) setNote(res.error || 'Could not change it');
      if (next) {
        const c = await window.autobot?.installPlugin?.(r.id);
        if (c && (c.needsAuth || c.connectError)) setNote(`${r.name}: ${c.connectError || 'needs sign-in'}`);
      }
    } catch (e) { setNote((e && e.message) || 'Could not change it'); }
    setBusy(''); load();
  };
  const reconnect = async (r) => {
    setBusy(r.id); setNote('');
    try {
      const c = await window.autobot?.installPlugin?.(r.id);
      if (c && c.needsAuth && window.autobot?.pluginAuthStart) await window.autobot.pluginAuthStart(r.id, {});
      else if (c && c.connectError) setNote(`${r.name}: ${c.connectError}`);
    } catch (e) { setNote((e && e.message) || 'Reconnect failed'); }
    setBusy(''); load();
  };

  return (
    <div className="plg-menu" role="menu">
      <div className="plg-head">
        <button type="button" className="plg-back" onClick={onBack} aria-label="Back">{Icon ? <Icon name="ArrowLeft" size={15} /> : '‹'}</button>
        <input aria-label="Search plugins" className="plg-search" placeholder="Search plugins" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      </div>
      <div className="plg-list">
        {rows == null && <div className="plg-empty">Loading…</div>}
        {rows && !shown.length && !shownPacks.length && <div className="plg-empty">{q ? 'No installed plugin matches.' : 'No plugins installed yet.'}</div>}
        {shown.map((r) => (
          <div key={r.id} className="plg-row">
            <ConnectorLogo id={r.id} name={r.name} url={r.endpoint && r.endpoint.url} type={r.type} size={20} />
            <span className="plg-name" title={r.description || r.name}>{r.name}</span>
            {needsAttention(r)
              ? <button type="button" className="plg-reconnect" disabled={busy === r.id} onClick={() => reconnect(r)}>{busy === r.id ? '…' : 'Reconnect'}</button>
              : (
                <button
                  type="button"
                  role="switch"
                  aria-checked={r.enabled !== false}
                  aria-label={(r.enabled !== false ? 'Turn off ' : 'Turn on ') + r.name}
                  className={'plg-switch' + (r.enabled !== false ? ' on' : '')}
                  disabled={busy === r.id}
                  onClick={() => toggle(r)}
                ><span /></button>
              )}
          </div>
        ))}
        {shownPacks.length > 0 && <div className="plg-sep" />}
        {shownPacks.map((p) => (
          <button key={p.id} type="button" className="plg-row plg-pack" onClick={onManage} title="Open in Customizations">
            {Icon ? <Icon name="Plugin" size={16} /> : null}
            <span className="plg-name">{p.name}<span className="plg-sub">{p.counts ? [p.counts.skills && countOf(p.counts.skills, 'skill'), p.counts.agents && countOf(p.counts.agents, 'agent'), p.counts.commands && countOf(p.counts.commands, 'command')].filter(Boolean).join(' · ') : 'Installed'}</span></span>
            <span className="plg-chev">{dirGlyph('next') /* points the reading direction (hunt 59, r1 item 18) */}</span>
          </button>
        ))}
      </div>
      {note && <div className="plg-note" role="status">{note}</div>}
      <button type="button" className="plg-manage" onClick={onManage}>
        {Icon ? <Icon name="Plugin" size={15} /> : null}<span>Manage plugins</span><span className="plg-ext">{dirGlyph('external')}</span>
      </button>
    </div>
  );
}
