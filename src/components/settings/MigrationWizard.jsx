import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Icon } from '../Icon.jsx';
import { finishPrefsImport } from '../../utils/vscodePrefsImport.js';
import { claudeImportKnown, CLAUDE_IMPORT_SEEN_KEY } from '../../utils/r2-guards.js';
import { tf } from '../../i18n-dom.js';

// Claude Code conversations (claude-import.js), the same import as the banner
// on the empty chat, for when the banner was hidden.
// Hunt 59: the row used to import with `known: {}`, so every session came in again and replaced chats
// the user had continued in Akron. Like the banner, it now passes the chats that are already here
// (the open list when given, else the database copies of the scanned ids), so only new or changed
// Claude Code sessions are imported.
async function knownClaudeChats(convs, rows) {
  const fromList = claudeImportKnown(convs);
  const api = window.autobot;
  if (!api || typeof api.dbGetConv !== 'function' || !Array.isArray(rows)) return fromList;
  const fromDb = [];
  for (const r of rows) {
    if (!r || !r.id || Object.prototype.hasOwnProperty.call(fromList, r.id)) continue;
    try { const c = await api.dbGetConv(r.id); if (c) fromDb.push(c); } catch (_) {}
  }
  return claudeImportKnown(convs, fromDb);
}

function ClaudeConversationsRow({ setNotice, convs }) {
  const [rows, setRows] = useState(null);
  const [busy, setBusy] = useState(false);
  const convsRef = useRef(convs);
  convsRef.current = convs;
  useEffect(() => {
    let alive = true;
    if (window.autobot && window.autobot.claudeImportScan) {
      window.autobot.claudeImportScan(claudeImportKnown(convsRef.current)).then((r) => { if (alive) setRows(r && r.ok && Array.isArray(r.sessions) ? r.sessions : []); }).catch(() => { if (alive) setRows([]); });
    }
    return () => { alive = false; };
  }, []);
  if (!window.autobot || !window.autobot.claudeImportRun || rows === null) return null;
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const known = await knownClaudeChats(convsRef.current, rows);
      const r = await window.autobot.claudeImportRun({ known });
      if (r && r.ok) {
        try {
          const prev = JSON.parse(localStorage.getItem(CLAUDE_IMPORT_SEEN_KEY) || '{}');
          localStorage.setItem(CLAUDE_IMPORT_SEEN_KEY, JSON.stringify({ ...(prev && typeof prev === 'object' ? prev : {}), ...(r.seen || {}) }));
        } catch (_) {}
      }
      if (setNotice) {
        setNotice(r && r.ok
          ? (r.count ? tf('Imported {count} Claude Code conversations into Recents.', { count: r.count }) : 'Nothing new to import from Claude Code.')
          : tf('Could not import Claude Code conversations: {error}', { error: (r && r.error) || 'unknown error' }));
      }
    } catch (e) {
      if (setNotice) setNotice(tf('Could not import Claude Code conversations: {error}', { error: (e && e.message) || String(e) }));
    } finally { setBusy(false); }
  };
  return (
    <div className="settings-row" data-testid="cc-import-settings" style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '8px 0 12px' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600 }}>Claude Code conversations</div>
        <div className="muted" style={{ fontSize: 12 }}>{rows.length ? `${rows.length} session${rows.length === 1 ? '' : 's'} on this computer (${rows.reduce((a, r) => a + (r.turns || 0), 0)} turns). Imported chats continue in Akron; Claude Code's files are never changed.` : 'No Claude Code sessions found on this computer.'}</div>
      </div>
      <button type="button" className="btn-mini" disabled={busy || !rows.length} onClick={run}>{busy ? 'Importing…' : 'Import conversations'}</button>
    </div>
  );
}

// Item 46h: rows are grouped by the tool they come from; skills get their own group.
const SOURCE_LABELS = {
  cursor: 'Cursor',
  claude: 'Claude Code',
  vscode: 'VS Code',
  codex: 'Codex',
  windsurf: 'Windsurf / Devin Desktop',
  skills: 'Skills (copied into Akron, existing names kept)',
};
const groupOf = (it) => (it.kind === 'skills' ? 'skills' : it.source);
const shortList = (names, max = 12) => (names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : names.join(', '));

function ImportSummary({ result }) {
  const rows = (result && Array.isArray(result.summary)) ? result.summary : [];
  if (!rows.length) return null;
  return (
    <div className="ct-list" data-testid="migration-summary" style={{ marginTop: 8 }}>
      <div style={{ fontWeight: 600 }}>
        Added {result.addedCount || 0}, skipped {result.skippedCount || 0}. Source files were not changed.
      </div>
      {rows.map((r) => (
        <div key={r.id} className="muted" style={{ fontSize: 12, margin: '4px 0 0' }}>
          <strong>{r.label}</strong>
          {r.added.length ? ` · added: ${shortList(r.added)}` : ' · nothing new'}
          {r.skipped.length ? ` · skipped: ${shortList(r.skipped.map((x) => `${x.name} (${x.reason})`))}` : ''}
        </div>
      ))}
    </div>
  );
}

export function MigrationWizard({ cwd, setNotice, settings, setSettings, convs }) {
  const [scan, setScan] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);

  // The ticks as the next press will see them, even before React re-renders (46h round 27).
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const setTicks = (next) => { selectedRef.current = next; setSelected(next); };

  const runScan = useCallback(async ({ untick } = {}) => {
    setBusy(true);
    try {
      if (window.autobot && window.autobot.migrationScan) {
        const res = await window.autobot.migrationScan({ cwd });
        setScan(res);
        // Everything is ticked except a file Akron already reads in every chat (importing it does nothing),
        // and, right after an import, the rows it just imported: they are up to date now, so a second press
        // (a double click) has nothing ticked and cannot replace the first result with "Added 0".
        setTicks(new Set((res && res.items ? res.items : []).filter((i) => i.scope !== 'live' && !(untick && untick.has(i.id))).map((i) => i.id)));
      }
    } finally {
      setBusy(false);
    }
  }, [cwd]);

  useEffect(() => { runScan(); }, [runScan]);

  // A second press before React has re-rendered the button as disabled would import again and show
  // "Added 0", hiding what the first press added (46h window round 27).
  const importing = useRef(false);
  const applyImport = async () => {
    const ids = [...selectedRef.current];
    if (!scan || !scan.items || !scan.items.length || !ids.length || importing.current) return;
    importing.current = true;
    setBusy(true);
    try {
      if (window.autobot && window.autobot.migrationApply) {
        // The main process re-scans and imports these ids; MCP env values never pass through here.
        const raw = await window.autobot.migrationApply({ cwd, selectedIds: ids });
        // VS Code settings land in the same settings the Settings page writes (fonts, editor,
        // terminal, closest theme); values the user already changed in Akron are kept.
        const done = raw && raw.ok && settings ? finishPrefsImport(raw, settings) : { result: raw, changed: false };
        const res = done.result;
        if (done.changed && setSettings) {
          setSettings(done.settings);
          const ct = done.settings && done.settings.codeTheme;
          if (ct && ct !== settings.codeTheme) { try { localStorage.setItem('autobot:codeTheme', ct); document.documentElement.setAttribute('data-code-theme', ct); } catch (_) {} }
        }
        setResult(res);
        if (setNotice && res && res.ok) {
          setNotice(`Import done: ${res.addedCount || 0} added, ${res.skippedCount || 0} skipped. Source files were not changed.`);
        } else if (setNotice && res && res.error) {
          setNotice('Import failed: ' + res.error);
        }
        // Presses stay ignored until the rescan has unticked what was just imported.
        await runScan(res && res.ok ? { untick: new Set(ids) } : {});
      }
    } finally {
      importing.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="settings-card" data-testid="migration-wizard">
      <div className="settings-card-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <h3 style={{ margin: 0 }}><Icon name="Download" size={14} /> 1-Click Migration Importer (Cursor · Claude Code · VS Code · Codex · Windsurf)</h3>
        {/* A new scan can change the list, so the last import's result (about the old list) goes. */}
        <button type="button" className="btn-mini" disabled={busy} onClick={() => { setResult(null); runScan(); }}>
          <Icon name="Refresh" size={12} /> Rescan
        </button>
      </div>
      <p className="muted" style={{ marginTop: 6 }}>
        Strictly read-only scan of Cursor, Claude Code, VS Code, Codex and Windsurf / Devin Desktop: rules, MCP servers and skills. Imported MCP servers join Akron's MCP list (marked with the tool they came from); global rules go into Akron's global AGENTS.md and project rules into this project's AGENTS.md, each under its own heading; VS Code settings go into Appearance (fonts, editor, terminal and the closest theme), keeping anything you already changed; the ones Akron has no place for are listed. Source files are never modified; MCP server keys stay hidden.
      </p>

      <ClaudeConversationsRow setNotice={setNotice} convs={convs} />

      {scan && Array.isArray(scan.items) && scan.items.length > 0 ? (
        <div className="ct-list" style={{ marginTop: 8 }}>
          {[...new Set(scan.items.map(groupOf))].map((g) => (
            <div key={g} data-testid={`migration-group-${g}`} style={{ marginBottom: 6 }}>
              <div style={{ fontWeight: 600, fontSize: 12, margin: '6px 0 2px' }}>{SOURCE_LABELS[g] || g}</div>
              {scan.items.filter((it) => groupOf(it) === g).map((it) => {
                const on = selected.has(it.id);
                return (
                  <label key={it.id} className="ct-row" style={{ cursor: 'pointer', alignItems: 'flex-start' }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', width: '100%' }}>
                      <input
                        type="checkbox"
                        style={{ flex: '0 0 auto', width: 'auto', margin: '3px 0 0' }}
                        checked={on}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.target.checked) next.add(it.id);
                          else next.delete(it.id);
                          setTicks(next);
                        }}
                      />
                      <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                        <div>
                          <strong>{it.label}</strong> <span className="token-badge-scope project">{it.source}</span>
                        </div>
                        {Array.isArray(it.names) && it.names.length > 0 && (
                          <div style={{ margin: '2px 0 0', fontSize: 12 }}>{shortList(it.names, 20)}</div>
                        )}
                        {Array.isArray(it.notes) && it.notes.length > 0 && (
                          <div className="muted" style={{ margin: '2px 0 0', fontSize: 11 }}>{it.notes.join(' · ')}</div>
                        )}
                        <div className="muted" style={{ margin: '2px 0 0', fontSize: 11 }}>{it.path}</div>
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          ))}
        </div>
      ) : (
        <div className="muted" style={{ marginTop: 8 }}>No Cursor, Claude Code, VS Code, Codex or Windsurf setup or skills found on this computer.</div>
      )}

      <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
        <button
          type="button"
          className="btn-mini primary"
          disabled={busy || selected.size === 0}
          onClick={applyImport}
          data-testid="migration-import-btn"
        >
          <Icon name="Check" size={12} /> Import Selected ({selected.size})
        </button>
        {result && !result.ok && result.error && (
          <span className="muted" style={{ margin: 0 }}>Import failed: {result.error}</span>
        )}
      </div>
      {result && result.ok && <ImportSummary result={result} />}
    </div>
  );
}
