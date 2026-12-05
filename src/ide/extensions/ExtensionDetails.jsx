import React, { useEffect, useMemo, useState } from 'react';
import { setExtensionSettingLocal } from './extensionHost.js';

// Details under an installed extension in the Extensions view:
//   what Akron runs from it, its settings (contributes.configuration, with
//   defaults and the user's values), its commands (listed as needing an
//   extension host), and its languages / grammars / icon themes.

const plain = (s) => String(s || '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[`*_]/g, '');

function same(a, b) { try { return JSON.stringify(a) === JSON.stringify(b); } catch (_) { return a === b; } }

function SettingInput({ s, onSet }) {
  const t = Array.isArray(s.type) ? s.type[0] : s.type;
  const [draft, setDraft] = useState(null);
  if (t === 'boolean') return <input type="checkbox" checked={Boolean(s.value)} onChange={(e) => onSet(e.target.checked)} />;
  if (s.enum) {
    return (
      <select value={JSON.stringify(s.value)} onChange={(e) => onSet(JSON.parse(e.target.value))}>
        {s.enum.map((v, i) => <option key={JSON.stringify(v)} value={JSON.stringify(v)} title={plain(s.enumDescriptions && s.enumDescriptions[i])}>{String(v)}</option>)}
      </select>
    );
  }
  if (t === 'number' || t === 'integer' || t === 'string') {
    const shown = draft !== null ? draft : (s.value == null ? '' : String(s.value));
    const commit = () => {
      if (draft === null) return;
      let v = draft;
      if (t !== 'string') { v = t === 'integer' ? parseInt(draft, 10) : Number(draft); if (!Number.isFinite(v)) { setDraft(null); return; } }
      setDraft(null);
      if (!same(v, s.value)) onSet(v);
    };
    return <input type={t === 'string' ? 'text' : 'number'} value={shown} min={s.minimum ?? undefined} max={s.maximum ?? undefined} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setDraft(null); }} />;
  }
  // arrays / objects / mixed types: edit as JSON
  const shown = draft !== null ? draft : JSON.stringify(s.value, null, 1);
  let bad = false;
  if (draft !== null) { try { JSON.parse(draft); } catch (_) { bad = true; } }
  return (
    <textarea
      className={bad ? 'bad' : ''}
      rows={Math.min(6, String(shown).split('\n').length)}
      value={shown}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => { if (draft === null || bad) { setDraft(null); return; } const v = JSON.parse(draft); setDraft(null); if (!same(v, s.value)) onSet(v); }}
    />
  );
}

export function ExtensionDetails({ ext, onNotify }) {
  const [d, setD] = useState(null);
  const [filter, setFilter] = useState('');
  const [showAll, setShowAll] = useState(false);
  const a = window.autobot || {};
  const load = () => { if (a.ideExtDetails) a.ideExtDetails(ext.id).then((r) => setD(r && r.ok ? r : { error: (r && r.error) || 'Could not read the extension.' })); };
  useEffect(load, [ext.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const settings = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = (d && d.settings) || [];
    return q ? list.filter((s) => s.key.toLowerCase().includes(q) || plain(s.description).toLowerCase().includes(q)) : list;
  }, [d, filter]);

  if (!d) return <div className="ide-extd muted">Loading…</div>;
  if (d.error) return <div className="ide-extd muted">{d.error}</div>;

  const set = async (s, value, reset = false) => {
    const r = await a.ideExtSetSetting(s.key, value, reset);
    if (r && r.ok === false) { onNotify && onNotify('❌ ' + (r.error || 'Could not save the setting')); return; }
    setExtensionSettingLocal(s.key, reset ? s.default : value);
    load();
  };
  const shownSettings = showAll ? settings : settings.slice(0, 40);

  return (
    <div className="ide-extd">
      <div className={'ide-extd-status' + (d.code && !d.code.supported ? ' warn' : '')}>
        {d.code && !d.code.supported
          ? <>{d.code.label}. Akron applies its themes, languages, grammars, snippets, icons and settings; its JavaScript (language server, commands) is VS Code extension-host code and is not run.</>
          : d.code && d.code.runsCode ? 'Akron extension: its code runs only when "Allow code" is on.' : 'Declarative extension: everything it contributes works in Akron.'}
      </div>

      {(d.languages.length > 0 || d.grammars.length > 0 || d.iconThemes.length > 0 || d.themes.length > 0) && (
        <div className="ide-extd-sec">
          <div className="ide-extd-head">Contributes</div>
          {d.languages.length > 0 && <div className="ide-extd-line"><b>Languages</b> {d.languages.map((l) => `${(l.aliases && l.aliases[0]) || l.id}${l.extensions.length ? ' (' + l.extensions.slice(0, 4).join(' ') + ')' : ''}${l.configuration ? '' : ' — no configuration'}`).join(', ')}</div>}
          {d.grammars.length > 0 && <div className="ide-extd-line"><b>Grammars</b> {d.grammars.map((g) => g.scopeName + (g.injectTo.length ? ` → injects into ${g.injectTo.join(', ')}` : '') + (g.embedded ? ` (${g.embedded} embedded)` : '')).join('; ')}</div>}
          {d.iconThemes.length > 0 && <div className="ide-extd-line"><b>File icon themes</b> {d.iconThemes.map((t) => t.label).join(', ')} <span className="muted">— pick one under File Icon Theme</span></div>}
          {d.themes.length > 0 && <div className="ide-extd-line"><b>Color themes</b> {d.themes.join(', ')}</div>}
        </div>
      )}

      {d.settings.length > 0 && (
        <div className="ide-extd-sec">
          <div className="ide-extd-head">Settings <span className="muted">{d.settings.length}</span></div>
          {d.settings.length > 12 && <input className="ide-extd-filter" placeholder="Filter settings" value={filter} onChange={(e) => setFilter(e.target.value)} />}
          {shownSettings.map((s) => (
            <div key={s.key} className={'ide-extd-set' + (s.modified ? ' mod' : '')}>
              <div className="ide-extd-set-key" title={s.key}>
                <code>{s.key}</code>
                {s.modified && <button type="button" className="ide-extd-reset" title={'Reset to default: ' + JSON.stringify(s.default)} onClick={() => set(s, undefined, true)}>reset</button>}
              </div>
              {s.description && <div className="ide-extd-set-desc">{plain(s.description)}</div>}
              <div className="ide-extd-set-in"><SettingInput key={JSON.stringify(s.value)} s={s} onSet={(v) => set(s, v)} /></div>
            </div>
          ))}
          {!showAll && settings.length > shownSettings.length && <button type="button" className="ide-ext-btn" onClick={() => setShowAll(true)}>Show all {settings.length}</button>}
        </div>
      )}

      {d.commands.length > 0 && (
        <div className="ide-extd-sec">
          <div className="ide-extd-head">Commands <span className="muted">{d.commands.length} · need an extension host</span></div>
          {d.commands.slice(0, 60).map((c) => (
            <div key={c.command} className="ide-extd-cmd" title={c.command}>
              <span>{c.category ? c.category + ': ' : ''}{c.title}</span>
              <span className="ide-extd-tag">not supported</span>
            </div>
          ))}
          {d.commands.length > 60 && <div className="muted ide-extd-line">…and {d.commands.length - 60} more</div>}
        </div>
      )}
    </div>
  );
}
