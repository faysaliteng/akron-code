import React, { useEffect, useMemo, useState } from 'react';
import {
  KEY_COMMANDS, keyCommand, effectiveChord, defaultChord, chordLabel, eventChord, getKeybindingOverrides,
  subscribeKeybindings, saveKeybindings, findConflicts, conflictsFor, importVsCodeKeybindings,
} from '../../ide/keybindings.js';

// Settings › Shortcuts: every rebindable command with its chord. Change records the next key
// chord, Reset puts the default back, Remove leaves the command without a shortcut. Conflicts
// (two commands on one chord in the same place) are marked. VS Code's keybindings.json can be
// imported: the commands Akron has are mapped, the others are listed.
const GROUPS = [
  { scope: 'global', label: 'Anywhere' },
  { scope: 'agent', label: 'Agent view' },
  { scope: 'ide', label: 'IDE' },
  { scope: 'editor', label: 'Code editor' },
  { scope: 'terminal', label: 'Terminal' },
];
const FIXED = [
  { label: 'Slash actions & skills menu', kbd: '/' },
  { label: 'File & agent @mentions', kbd: '@' },
];
const MOD_ONLY = /^(Ctrl|Alt|Shift|Cmd)(\+(Ctrl|Alt|Shift|Cmd))*$/;

export function ShortcutsEditor({ setNotice }) {
  const [map, setMap] = useState(getKeybindingOverrides());
  const [recording, setRecording] = useState(null); // command id
  const [importResult, setImportResult] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => subscribeKeybindings((m) => setMap({ ...m })), []);

  const save = async (next, msg) => {
    try {
      const saved = await saveKeybindings(next);
      setMap(saved);
      if (msg && setNotice) setNotice(msg);
    } catch (e) {
      if (setNotice) setNotice(String((e && e.message) || e));
    }
  };

  // Recording: the next chord (with a modifier, or an F-key) becomes the command's shortcut.
  useEffect(() => {
    if (!recording) return undefined;
    const onKey = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) { setRecording(null); return; }
      const chord = eventChord(e);
      if (!chord || MOD_ONLY.test(chord)) return;
      const hasMod = /(^|\+)(Ctrl|Alt|Cmd)\+/.test(chord) || /^Shift\+F\d+$/.test(chord);
      if (!hasMod && !/^F\d{1,2}$/.test(chord)) { if (setNotice) setNotice('Use Ctrl, Alt or ⌘ with the key (or an F-key), so typing is never taken over.'); return; }
      const id = recording;
      setRecording(null);
      const clash = conflictsFor(id, chord, map);
      save({ ...map, [id]: chord }, clash.length
        ? `${chordLabel(chord)} is now also used by ${clash.map((c) => (keyCommand(c) || {}).label || c).join(', ')}. Change one of them.`
        : `${(keyCommand(id) || {}).label}: ${chordLabel(chord)}`);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [recording, map]); // eslint-disable-line react-hooks/exhaustive-deps

  const conflicts = useMemo(() => findConflicts(map), [map]);
  const clashing = useMemo(() => new Set(conflicts.flatMap((c) => c.ids)), [conflicts]);
  const changedCount = Object.keys(map).length;

  const reset = (id) => { const next = { ...map }; delete next[id]; save(next); };
  const remove = (id) => save({ ...map, [id]: null });
  const resetAll = () => {
    if (!changedCount) return;
    if (!window.confirm('Put every shortcut back to its default?')) return;
    save({}, 'Shortcuts reset to the defaults.');
  };

  const importVsCode = async (choose = false) => {
    if (!window.autobot || !window.autobot.keybindingsReadVsCode) return;
    setBusy(true);
    try {
      const r = await window.autobot.keybindingsReadVsCode({ choose });
      if (!r || r.canceled) return;
      if (!r.ok) { if (setNotice) setNotice(r.error || 'Could not read keybindings.json.'); if (r.notFound) setImportResult({ notFound: true }); return; }
      const res = importVsCodeKeybindings(r.entries);
      const next = { ...map, ...res.bindings };
      await save(next);
      setImportResult({ ...res, path: r.path });
      if (setNotice) setNotice(`Imported ${res.mapped.length} shortcut${res.mapped.length === 1 ? '' : 's'} from VS Code; ${res.unmapped.length} command${res.unmapped.length === 1 ? '' : 's'} Akron does not have.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="shortcuts-editor">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <h3 className="oc-sec-title" style={{ margin: 0 }}>Keyboard Shortcuts</h3>
        <div style={{ display: 'inline-flex', gap: 6 }}>
          <button type="button" className="btn-mini" disabled={busy} onClick={() => importVsCode(false)}>Import VS Code keybindings</button>
          <button type="button" className="btn-mini" disabled={!changedCount} onClick={resetAll}>Reset all</button>
        </div>
      </div>
      <p className="muted" style={{ margin: '6px 0 10px' }}>Click Change, then press the new keys. Esc cancels.</p>

      {conflicts.length > 0 && (
        <div className="oc-group" role="alert" style={{ padding: '10px 14px', marginBottom: 10, borderColor: 'var(--warning, #f59e0b)' }}>
          {conflicts.map((c) => (
            <div key={c.chord + c.ids.join()} className="oc-row-sub" style={{ marginTop: 0 }}>
              <span className="oc-kbd">{chordLabel(c.chord)}</span> {' '}is used by two commands in the same place: {c.ids.map((id) => (keyCommand(id) || {}).label || id).join(' and ')}.
            </div>
          ))}
        </div>
      )}

      {importResult && (
        <div className="oc-group" style={{ padding: '10px 14px', marginBottom: 10 }}>
          {importResult.notFound ? (
            <div className="oc-row-sub" style={{ marginTop: 0 }}>
              No VS Code keybindings.json was found. <button type="button" className="btn-mini" onClick={() => importVsCode(true)}>Choose the file…</button>
            </div>
          ) : (
            <>
              <div className="oc-row-title">From VS Code: {importResult.mapped.length} mapped</div>
              {importResult.mapped.length > 0 && (
                <div className="oc-row-sub">{importResult.mapped.map((m) => `${(keyCommand(m.id) || {}).label} ${chordLabel(m.chord)}`).join(' · ')}</div>
              )}
              {importResult.unmapped.length > 0 && (
                <details style={{ marginTop: 6 }}>
                  <summary className="oc-row-sub">Not in Akron ({importResult.unmapped.length})</summary>
                  <div className="oc-row-sub" data-no-i18n style={{ fontFamily: 'var(--mono)', wordBreak: 'break-all' }}>{importResult.unmapped.join(', ')}</div>
                </details>
              )}
              {importResult.removedIds && importResult.removedIds.length > 0 && (
                <div className="oc-row-sub">Shortcuts removed, as your keybindings.json removes them: <span data-no-i18n>{importResult.removedIds.map((id) => (keyCommand(id) || {}).label || id).join(', ')}</span></div>
              )}
              {importResult.unsupported.length > 0 && (
                <div className="oc-row-sub">Two-step or unknown keys left out: <span data-no-i18n>{importResult.unsupported.map((u) => `${u.command} (${u.key})`).join(', ')}</span></div>
              )}
              <button type="button" className="btn-mini" style={{ marginTop: 6 }} onClick={() => setImportResult(null)}>Close</button>
            </>
          )}
        </div>
      )}

      {GROUPS.map(({ scope, label: title }) => (
        <div key={scope} style={{ marginBottom: 12 }}>
          <div className="oc-row-sub" style={{ margin: '0 0 4px', fontWeight: 600 }}>{title}</div>
          <div className="oc-group">
            {KEY_COMMANDS.filter((c) => c.scope === scope).map((c) => {
              const chord = effectiveChord(c.id, undefined, map);
              const changed = Object.prototype.hasOwnProperty.call(map, c.id);
              const isRec = recording === c.id;
              return (
                <div key={c.id} className="oc-row" style={{ padding: '10px 18px' }}>
                  <div className="oc-row-meta">
                    <div className="oc-row-title">{c.label}</div>
                    {changed && <div className="oc-row-sub">Default: {chordLabel(defaultChord(c.id)) || 'None'}</div>}
                  </div>
                  <div className="oc-row-ctrl">
                    {isRec
                      ? <span className="oc-kbd" aria-live="polite">Press the keys…</span>
                      : <span className="oc-kbd" style={clashing.has(c.id) ? { borderColor: 'var(--warning, #f59e0b)' } : undefined}>{chord ? chordLabel(chord) : 'None'}</span>}
                    <button type="button" className="btn-mini" onClick={() => setRecording(isRec ? null : c.id)} aria-label={`Change the shortcut for ${c.label}`}>{isRec ? 'Cancel' : 'Change'}</button>
                    {changed && <button type="button" className="btn-mini" onClick={() => reset(c.id)}>Reset</button>}
                    {!changed && chord && <button type="button" className="btn-mini" onClick={() => remove(c.id)} title="No shortcut for this command">Remove</button>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}

      <div className="oc-group">
        {FIXED.map(({ label: title, kbd }) => (
          <div key={title} className="oc-row" style={{ padding: '10px 18px' }}>
            <div className="oc-row-meta"><div className="oc-row-title">{title}</div></div>
            <div className="oc-row-ctrl"><span className="oc-kbd">{kbd}</span></div>
          </div>
        ))}
      </div>
    </div>
  );
}
