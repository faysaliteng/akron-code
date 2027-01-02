import React, { useState, useMemo, useEffect, useRef } from 'react';
import { shortcutLabels } from './shortcuts';
import { isComposingEvent } from '../utils/imeGuard.js';
import { tf } from '../i18n-dom.js';
import { usePointerMoved } from '../hooks/usePointerMoved.js';

function flattenTree(nodes, out = []) {
  for (const n of nodes || []) {
    if (!n.isDir) out.push(n);
    if (Array.isArray(n.children)) flattenTree(n.children, out);
  }
  return out;
}

function fuzzyScore(text, query) {
  if (!query) return 1;
  const t = String(text || '').toLowerCase();
  const q = String(query || '').toLowerCase();
  if (!q) return 1;
  if (t.includes(q)) return 100 - t.indexOf(q);
  let qi = 0;
  let score = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) {
      qi++;
      score += 2;
    }
  }
  return qi === q.length ? score : -1;
}

export function QuickOpenModal({
  mode = 'files', // 'files' | 'symbols' | 'commands' | 'line'
  initialQuery = '',
  treeNodes = [],
  loadFiles = null, // a large project: the tree holds only a part, so every file is read when this opens
  symbols = [], // [{ name, kind, line, col }]
  commands = [], // [{ id, title, shortcut, run }]
  onSelectFile,
  onSelectSymbol,
  onGoToLine, // (line, col) for ':' queries
  onClose,
}) {
  const [query, setQuery] = useState(
    initialQuery || (mode === 'commands' ? '>' : mode === 'symbols' ? '@' : mode === 'line' ? ':' : '')
  );
  const [sel, setSel] = useState(0);
  const pointerMoved = usePointerMoved();
  const inputRef = useRef(null);
  const selRef = useRef(null); // the selected row: ArrowDown past the visible rows scrolls it into view (hunt 57 item 11)
  useEffect(() => {
    const el = selRef.current;
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  const sc = shortcutLabels();

  useEffect(() => {
    inputRef.current && inputRef.current.focus();
  }, [mode]);

  const [everyNode, setEveryNode] = useState(null);
  useEffect(() => {
    if (!loadFiles) return undefined;
    let gone = false;
    loadFiles().then((r) => { if (!gone && r) setEveryNode(r.nodes); }).catch(() => {});
    return () => { gone = true; };
  }, [loadFiles]);
  const allFiles = useMemo(() => flattenTree(everyNode || treeNodes), [everyNode, treeNodes]);

  const effectiveMode = query.startsWith('>')
    ? 'commands'
    : query.startsWith(':')
      ? 'line'
      : query.startsWith('@')
      ? 'symbols'
      : mode === 'symbols' && !query
        ? 'symbols'
        : mode === 'commands' && !query
          ? 'commands'
          : 'files';

  const cleanQuery = query.replace(/^[>@:]\s*/, '');

  const items = useMemo(() => {
    if (effectiveMode === 'line') {
      const m = /^(\d+)(?:[:,](\d+))?/.exec(cleanQuery);
      if (!m || !onGoToLine) return [];
      const line = Math.max(1, Number(m[1]));
      const col = m[2] ? Math.max(1, Number(m[2])) : 1;
      return [{ id: 'line', title: `Go to line ${line}${m[2] ? `, column ${col}` : ''}`, line, col }];
    }
    if (effectiveMode === 'commands') {
      return (commands || [])
        .map((c) => ({ ...c, score: fuzzyScore(c.title, cleanQuery) }))
        .filter((c) => c.score >= 0)
        .sort((a, b) => b.score - a.score); // no cap: every command is reachable
    }
    if (effectiveMode === 'symbols') {
      return (symbols || [])
        .map((s) => ({ ...s, score: fuzzyScore(s.name, cleanQuery) }))
        .filter((s) => s.score >= 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 60);
    }
    // Only what is shown is copied: in a project of 200,000 files a copy of each one at each letter was most of the wait.
    const scored = [];
    for (const f of allFiles) { const score = fuzzyScore(f.relPath || f.name, cleanQuery); if (score >= 0) scored.push([score, f]); }
    const hits = (cleanQuery ? scored.sort((a, b) => b[0] - a[0]) : scored).slice(0, 60).map(([score, f]) => ({ ...f, score }));
    // A full path (like VS Code): open that file even when it is outside the project.
    const raw = query.trim();
    if (/^(\/|[A-Za-z]:[\\/])/.test(raw) && /[^\\/]\.?[\w-]*$/.test(raw)) return [{ path: raw, name: raw.split(/[\\/]/).pop(), relPath: raw, score: 9999, outside: true }, ...hits];
    return hits;
  }, [effectiveMode, allFiles, symbols, commands, cleanQuery, onGoToLine]);

  useEffect(() => { setSel(0); }, [query, effectiveMode]);

  const pick = (item) => {
    if (!item) return;
    if (effectiveMode === 'line') {
      onClose && onClose();
      onGoToLine && onGoToLine(item.line, item.col);
      return;
    }
    if (effectiveMode === 'commands') {
      onClose && onClose();
      item.run && item.run();
      return;
    }
    if (effectiveMode === 'symbols') onSelectSymbol && onSelectSymbol(item);
    else onSelectFile && onSelectFile(item.path);
    onClose && onClose();
  };

  return (
    <div className="ide-quickopen-backdrop" onMouseDown={onClose}>
      <div className="ide-quickopen" role="dialog" aria-modal="true" aria-label="Search files" onMouseDown={(e) => e.stopPropagation()}>
        <input aria-label="Search files"
          ref={inputRef}
          className="ide-quickopen-in"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={tf('Search files ({shortcut}), type > for commands, @ for symbols, : for a line…', { shortcut: sc.quickOpen })}
          onKeyDown={(e) => {
            if (isComposingEvent(e)) return; // an IME is composing: Enter picks a candidate, arrows move in it
            if (e.key === 'Escape') { e.preventDefault(); onClose && onClose(); }
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => Math.min(i + 1, items.length - 1)); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => Math.max(i - 1, 0)); }
            if (e.key === 'Enter' && items[sel]) { e.preventDefault(); pick(items[sel]); }
          }}
        />
        <div className="ide-quickopen-list">
          {items.length === 0 ? (
            <div className="ide-empty-note">
              {effectiveMode === 'line'
                ? 'Type a line number (e.g. :42 or :42:7).'
                : effectiveMode === 'commands'
                ? 'No matching commands.'
                : effectiveMode === 'symbols'
                  ? 'No matching symbols in active file.'
                  : 'No matching files.'}
            </div>
          ) : items.map((it, idx) => (
            <button
              key={
                effectiveMode === 'commands' || effectiveMode === 'line'
                  ? `cmd:${it.id || it.title}:${idx}`
                  : effectiveMode === 'symbols'
                    ? `${it.name}:${it.line}:${idx}`
                    : it.path
              }
              type="button"
              className={'ide-quickopen-row' + (idx === sel ? ' on' : '') + (it.disabled ? ' disabled' : '')}
              ref={idx === sel ? selRef : undefined}
              data-no-i18n={effectiveMode === 'files' || effectiveMode === 'symbols' ? '' : undefined}
              onMouseMove={(e) => pointerMoved(e) && setSel(idx)}
              onClick={() => pick(it)}
            >
              <span className="ide-qo-main">{effectiveMode === 'commands' ? `> ${it.title}` : effectiveMode === 'line' ? it.title : it.name}</span>
              <span className="ide-qo-sub">
                {effectiveMode === 'line'
                  ? 'Enter'
                  : effectiveMode === 'commands'
                  ? (it.shortcut || 'Command')
                  : effectiveMode === 'symbols'
                    ? `${it.kind || 'symbol'} · L${it.line}`
                    : it.relPath}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
