import React, { useEffect, useRef, useState, useCallback } from 'react';
import { ensureMonaco, resolveMonacoTheme, monaco } from '../monacoSetup';
import { normalizeTypography, resolveMonoFontStack } from '../../typography.js';
import './scm.css';

const SIDE_KEY = 'akron.scm.diffSideBySide';

export function readSideBySide() {
  try { const v = window.localStorage.getItem(SIDE_KEY); return v == null ? true : v === '1'; } catch (_) { return true; }
}
function writeSideBySide(v) {
  try { window.localStorage.setItem(SIDE_KEY, v ? '1' : '0'); } catch (_) {}
}

export function editorFontOptions(typography) {
  const typo = normalizeTypography(typography);
  const size = typo.monoSize || 13.5;
  return { fontSize: size, lineHeight: Math.round(size * 1.55), fontFamily: resolveMonoFontStack(typo), fontLigatures: !!typo.ligatures };
}

/**
 * Read-only Source Control diff: mode 'staged' = HEAD <-> index, 'working' = index <-> working tree.
 * Uses the same Monaco diff editor as the editor's HEAD diff, with a side-by-side / inline toggle.
 */
export function ScmDiffView({ cwd, view, theme, typography, refreshKey, onClose, onOpenFile, onOpenEditableDiff, onRefreshGit, onNotify }) {
  const hostRef = useRef(null);
  const edRef = useRef(null);
  const [pair, setPair] = useState(null);
  const [error, setError] = useState('');
  const [sideBySide, setSideBySide] = useState(readSideBySide);
  const [changes, setChanges] = useState([]);
  const [idx, setIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const mode = view.mode === 'staged' ? 'staged' : 'working';

  const load = useCallback(async () => {
    if (!window.autobot?.ideScmDiffPair) { setError('Diff is not available in this build.'); return; }
    const r = await window.autobot.ideScmDiffPair({ cwd, path: view.path, mode });
    if (!r || !r.ok) { setError((r && r.error) || 'Could not read the diff.'); return; }
    setError('');
    // Same content (e.g. a status refresh for another file): keep the editor and its scroll position.
    setPair((prev) => (prev && prev.relPath === r.relPath && prev.original === r.original && prev.modified === r.modified && prev.binary === r.binary ? prev : r));
  }, [cwd, view.path, mode]);

  useEffect(() => { load(); }, [load, refreshKey]);

  // Create the diff editor once per view; update models when content changes.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !pair || pair.binary) return undefined;
    ensureMonaco();
    const lang = pair.language || 'plaintext';
    const orig = monaco.editor.createModel(pair.original || '', lang);
    const mod = monaco.editor.createModel(pair.modified || '', lang);
    const ded = monaco.editor.createDiffEditor(host, {
      inlineSuggest: { enabled: false },
      theme: resolveMonacoTheme(theme),
      automaticLayout: true,
      renderSideBySide: readSideBySide(),
      useInlineViewWhenSpaceIsLimited: true,
      readOnly: true,
      originalEditable: false,
      wordWrap: 'on',
      renderOverviewRuler: true,
      ...editorFontOptions(typography),
    });
    ded.setModel({ original: orig, modified: mod });
    edRef.current = ded;
    const sub = ded.onDidUpdateDiff(() => {
      try { setChanges(ded.getLineChanges() || []); } catch (_) {}
    });
    return () => {
      try { sub.dispose(); } catch (_) {}
      try { ded.dispose(); } catch (_) {}
      try { orig.dispose(); } catch (_) {}
      try { mod.dispose(); } catch (_) {}
      edRef.current = null;
      setChanges([]);
    };
  }, [pair, theme]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (edRef.current) { try { edRef.current.updateOptions({ renderSideBySide: sideBySide }); } catch (_) {} }
  }, [sideBySide]);

  const toggle = () => { setSideBySide((v) => { writeSideBySide(!v); return !v; }); };

  const go = (dir) => {
    const ded = edRef.current;
    if (!ded || !changes.length) return;
    const next = (idx + dir + changes.length) % changes.length;
    setIdx(next);
    const c = changes[next];
    try { ded.getModifiedEditor().revealLineInCenter(Math.max(1, c.modifiedStartLineNumber || c.originalStartLineNumber || 1)); } catch (_) {}
  };

  const stageToggle = async () => {
    if (!pair) return;
    setBusy(true);
    try {
      const fn = mode === 'staged' ? window.autobot.ideGitUnstage : window.autobot.ideGitStage;
      const r = await fn({ cwd, files: [pair.relPath] });
      if (r && r.ok === false) onNotify && onNotify('❌ ' + (r.error || 'Git failed'));
      onRefreshGit && onRefreshGit();
      await load();
    } finally { setBusy(false); }
  };

  const rel = (pair && pair.relPath) || view.relPath || view.path;
  const labels = mode === 'staged' ? 'HEAD ↔ Index (staged)' : 'Index ↔ Working Tree';
  return (
    <div className="scm-view">
      <div className="scm-head">
        <span className="scm-title" title={rel}>{rel}</span>
        <span className="scm-sub">{labels}{changes.length ? ` · ${Math.min(idx + 1, changes.length)}/${changes.length}` : ''}</span>
        <span className="scm-spacer" />
        <button type="button" className="ide-mini-action" onClick={() => go(-1)} disabled={!changes.length} title="Previous change">↑</button>
        <button type="button" className="ide-mini-action" onClick={() => go(1)} disabled={!changes.length} title="Next change">↓</button>
        <button type="button" className={'ide-mini-action' + (sideBySide ? '' : ' accent')} onClick={toggle} title="Toggle side-by-side / inline">
          {sideBySide ? 'Inline' : 'Side by side'}
        </button>
        <button type="button" className="ide-mini-action" disabled={busy || !pair} onClick={stageToggle}>
          {mode === 'staged' ? '− Unstage File' : '+ Stage File'}
        </button>
        {mode === 'working' && onOpenEditableDiff && pair && pair.modifiedExists && (
          <button type="button" className="ide-mini-action" onClick={() => onOpenEditableDiff(pair.path, pair.relPath)} title="Edit against HEAD with per-hunk accept (stage) / reject">Edit Hunks</button>
        )}
        <button type="button" className="ide-mini-action" onClick={() => onOpenFile && onOpenFile(pair ? pair.path : view.path)} disabled={pair ? !pair.modifiedExists && mode === 'working' : false}>Open File</button>
        <button type="button" className="ide-mini-action" onClick={onClose} title="Close diff">✕</button>
      </div>
      {error ? <div className="scm-error">{error}</div>
        : !pair ? <div className="scm-note">Loading diff…</div>
          : pair.binary ? <div className="scm-note">Binary file: no text diff.</div>
            : <div ref={hostRef} className="scm-host" />}
    </div>
  );
}
