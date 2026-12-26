import React, { useEffect, useRef, useState, useCallback } from 'react';
import { ensureMonaco, resolveMonacoTheme, monaco } from '../monacoSetup';
import { editorFontOptions } from './ScmDiffView.jsx';
import {
  parseConflicts,
  resolutionText,
  resolveAllConflicts,
  conflictLineRanges,
  buildAgentConflictPrompt,
  conflictKindLabel,
} from './merge-core.mjs';
import './scm.css';
import { tf } from '../../i18n-dom.js';
import { pluralPick } from '../../utils/intl.js';

/** "1 conflict left" / "3 conflicts left", in the UI's language with its own plural forms. */
const conflictsLeft = (n) => tf(pluralPick(n, { one: '{n} conflict left', other: '{n} conflicts left' }), { n });

function lineDecos(range, cls, gutter) {
  if (!range) return [];
  return [{
    range: new monaco.Range(range[0], 1, range[1], 1),
    options: { isWholeLine: true, className: cls, linesDecorationsClassName: gutter || undefined },
  }];
}

function decorationsFor(conflicts) {
  const out = [];
  for (const c of conflicts) {
    const r = conflictLineRanges(c);
    const marker = (ln) => (ln ? [{ range: new monaco.Range(ln, 1, ln, 1), options: { isWholeLine: true, className: 'scm-deco-marker' } }] : []);
    out.push(...marker(r.start), ...lineDecos(r.current, 'scm-deco-current', 'scm-deco-gutter-current'));
    out.push(...marker(r.baseMarker), ...lineDecos(r.base, 'scm-deco-base'));
    out.push(...marker(r.separator), ...lineDecos(r.incoming, 'scm-deco-incoming', 'scm-deco-gutter-incoming'), ...marker(r.end));
  }
  return out;
}

/**
 * 3-way merge editor: Current (ours, :2:) and Incoming (theirs, :3:) on top, editable
 * Result (the working file with conflict markers) below, per-hunk Accept Current /
 * Incoming / Both and "Resolve with Agent". Mark as Resolved writes the result and runs git add.
 */
export function MergeEditor({ cwd, view, theme, typography, onClose, onOpenFile, onRefreshGit, onNotify, onSendToAgent }) {
  const oursHost = useRef(null);
  const theirsHost = useRef(null);
  const resultHost = useRef(null);
  const eds = useRef({});
  const decoIds = useRef([]);
  const [sides, setSides] = useState(null);
  const [error, setError] = useState('');
  const [conflicts, setConflicts] = useState([]);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState('');
  // Read when the editors are built; later theme and font changes restyle them in place, so the
  // Result model (and the user's unsaved resolutions in it) is never rebuilt for them.
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const typographyRef = useRef(typography);
  typographyRef.current = typography;

  const load = useCallback(async () => {
    if (!window.autobot?.ideScmMergeSides) { setError('Merge editor is not available in this build.'); return; }
    const r = await window.autobot.ideScmMergeSides({ cwd, path: view.path });
    if (!r || !r.ok) { setError((r && r.error) || 'Could not read the conflict.'); return; }
    setError('');
    setSides({ ...r, loadedAt: Date.now() });
  }, [cwd, view.path]);

  useEffect(() => { load(); }, [load]);

  const textMerge = Boolean(sides && !sides.binary && sides.exists.result && sides.exists.ours && sides.exists.theirs);

  useEffect(() => {
    if (!textMerge || !oursHost.current || !theirsHost.current || !resultHost.current) return undefined;
    ensureMonaco();
    const lang = sides.language || 'plaintext';
    const common = { inlineSuggest: { enabled: false }, quickSuggestions: false, theme: resolveMonacoTheme(themeRef.current), automaticLayout: true, minimap: { enabled: false }, wordWrap: 'off', scrollBeyondLastLine: false, ...editorFontOptions(typographyRef.current) };
    const mOurs = monaco.editor.createModel(sides.ours || '', lang);
    const mTheirs = monaco.editor.createModel(sides.theirs || '', lang);
    const mResult = monaco.editor.createModel(sides.result || '', lang);
    const ours = monaco.editor.create(oursHost.current, { ...common, model: mOurs, readOnly: true });
    const theirs = monaco.editor.create(theirsHost.current, { ...common, model: mTheirs, readOnly: true });
    const result = monaco.editor.create(resultHost.current, { ...common, model: mResult, readOnly: false, glyphMargin: false });
    eds.current = { ours, theirs, result };
    const refresh = () => {
      const parsed = parseConflicts(mResult.getValue());
      setConflicts(parsed.conflicts);
      try { decoIds.current = result.deltaDecorations(decoIds.current, decorationsFor(parsed.conflicts)); } catch (_) {}
    };
    refresh();
    const first = parseConflicts(mResult.getValue()).conflicts[0];
    if (first) { try { result.revealLineInCenter(first.startLine); } catch (_) {} }
    const sub = mResult.onDidChangeContent(refresh);
    return () => {
      try { sub.dispose(); } catch (_) {}
      for (const ed of [ours, theirs, result]) { try { ed.dispose(); } catch (_) {} }
      for (const m of [mOurs, mTheirs, mResult]) { try { m.dispose(); } catch (_) {} }
      eds.current = {};
      decoIds.current = [];
    };
  }, [sides, textMerge]); // eslint-disable-line react-hooks/exhaustive-deps

  // Theme: Monaco themes are global, so this restyles all three editors without touching the models.
  useEffect(() => {
    if (!eds.current.result) return;
    try { monaco.editor.setTheme(resolveMonacoTheme(theme)); } catch (_) {}
  }, [theme]);

  // Font changes apply to the open editors at once, again without rebuilding them.
  useEffect(() => {
    const opts = editorFontOptions(typography);
    for (const ed of Object.values(eds.current)) { try { ed.updateOptions(opts); } catch (_) {} }
  }, [typography]);

  const model = () => eds.current.result && eds.current.result.getModel();

  const reveal = (c) => {
    setActive(c.index);
    try { eds.current.result.revealLineInCenter(c.startLine); eds.current.result.setPosition({ lineNumber: c.startLine, column: 1 }); } catch (_) {}
  };

  // Replace just this conflict block (keeps undo history and the cursor elsewhere).
  const accept = (c, choice) => {
    const m = model();
    if (!m) return;
    const { conflicts: now, eol } = parseConflicts(m.getValue());
    const seg = now.find((x) => x.index === c.index) || now[0];
    if (!seg) return;
    const text = resolutionText(seg, choice, eol);
    const lineCount = m.getLineCount();
    const range = seg.endLine < lineCount
      ? new monaco.Range(seg.startLine, 1, seg.endLine + 1, 1)
      : new monaco.Range(seg.startLine, 1, seg.endLine, m.getLineMaxColumn(seg.endLine));
    eds.current.result.pushUndoStop();
    m.pushEditOperations([], [{ range, text }], () => null);
    eds.current.result.pushUndoStop();
  };

  const acceptAll = (choice) => {
    const m = model();
    if (!m) return;
    eds.current.result.pushUndoStop();
    m.pushEditOperations([], [{ range: m.getFullModelRange(), text: resolveAllConflicts(m.getValue(), choice) }], () => null);
    eds.current.result.pushUndoStop();
  };

  const askAgent = (c) => {
    const m = model();
    const text = m ? m.getValue() : (sides && sides.result) || '';
    const prompt = buildAgentConflictPrompt({ relPath: (sides && sides.relPath) || view.relPath || view.path, text, index: c ? c.index : null });
    if (onSendToAgent) {
      onSendToAgent(prompt);
      onNotify && onNotify(tf('Sent the conflict to the agent. Press Reload here when it has edited the file.'));
    }
  };

  const markResolved = async (opts = {}) => {
    const m = model();
    const content = opts.action ? undefined : (m ? m.getValue(0, true) : undefined); // with the file's BOM, as in MonacoPane's modelText (hunt 61)
    if (content != null && parseConflicts(content).conflicts.length) {
      if (!window.confirm(tf('This file still has conflict markers. Mark it as resolved anyway?'))) return;
    }
    setBusy('resolve');
    try {
      const r = await window.autobot.ideScmMarkResolved({ cwd, path: view.path, content, action: opts.action });
      if (r && r.ok) {
        onNotify && onNotify('✅ ' + tf('Resolved {file}', { file: r.relPath }) + ' · ' + (r.remaining ? conflictsLeft(r.remaining) : tf('all conflicts resolved, ready to commit')));
        onRefreshGit && onRefreshGit();
        onClose && onClose();
      } else onNotify && onNotify('❌ ' + ((r && r.error) || 'Could not mark as resolved'));
    } finally { setBusy(''); }
  };

  const rel = (sides && sides.relPath) || view.relPath || view.path;
  const left = conflicts.length;
  return (
    <div className="scm-view">
      <div className="scm-head">
        <span className="scm-title" title={rel}>Merging {rel}</span>
        <span className="scm-sub">{sides ? conflictKindLabel(sides.status) : ''}{textMerge ? ' · ' + (left ? conflictsLeft(left) : tf('no conflicts left')) : ''}</span>
        <span className="scm-spacer" />
        {textMerge && left > 0 && (
          <>
            <button type="button" className="ide-mini-action" onClick={() => acceptAll('current')}>Accept All Current</button>
            <button type="button" className="ide-mini-action" onClick={() => acceptAll('incoming')}>Accept All Incoming</button>
            {onSendToAgent && <button type="button" className="ide-mini-action accent" onClick={() => askAgent(null)} title="Send every conflict hunk with context to the agent">✨ Resolve All with Agent</button>}
          </>
        )}
        <button type="button" className="ide-mini-action" onClick={load} title="Reload the file from disk (after the agent edits it)">Reload</button>
        <button type="button" className="ide-mini-action" onClick={() => onOpenFile && onOpenFile(sides ? sides.path : view.path)} disabled={sides ? !sides.exists.result : false}>Open File</button>
        {textMerge && (
          <button type="button" className="ide-primary-btn" disabled={!!busy} onClick={() => markResolved()} title="Save the result and git add it">
            {busy === 'resolve' ? 'Resolving…' : 'Mark as Resolved'}
          </button>
        )}
        <button type="button" className="ide-mini-action" onClick={onClose} title="Close merge editor">✕</button>
      </div>
      {error ? <div className="scm-error">{error}</div>
        : !sides ? <div className="scm-note">Loading conflict…</div>
          : !textMerge ? (
            <div>
              <div className="scm-note">
                {sides.binary ? 'Binary file conflict: pick one side.'
                  : !sides.exists.ours ? 'Deleted on the current branch, changed on the incoming one.'
                    : !sides.exists.theirs ? 'Changed on the current branch, deleted on the incoming one.'
                      : 'Pick how to resolve this file.'}
              </div>
              <div className="scm-side-choice">
                {sides.exists.ours && <button type="button" className="ide-mini-action" disabled={!!busy} onClick={() => markResolved({ action: 'ours' })}>Keep Current (ours)</button>}
                {sides.exists.theirs && <button type="button" className="ide-mini-action" disabled={!!busy} onClick={() => markResolved({ action: 'theirs' })}>Keep Incoming (theirs)</button>}
                {sides.exists.result && !sides.binary && <button type="button" className="ide-mini-action" disabled={!!busy} onClick={() => markResolved({ action: 'add' })}>Keep File As Is</button>}
                <button type="button" className="ide-mini-action" disabled={!!busy} onClick={() => { if (window.confirm(`Delete ${rel} and stage the deletion?`)) markResolved({ action: 'rm' }); }}>Delete File</button>
              </div>
            </div>
          ) : (
            <>
              <div className="scm-merge-top">
                <div className="scm-merge-pane">
                  <div className="scm-pane-label current">Current (ours){conflicts[0] && conflicts[0].currentLabel ? ` · ${conflicts[0].currentLabel}` : ''}</div>
                  <div ref={oursHost} className="scm-host" />
                </div>
                <div className="scm-merge-pane">
                  <div className="scm-pane-label incoming">Incoming (theirs){conflicts[0] && conflicts[0].incomingLabel ? ` · ${conflicts[0].incomingLabel}` : ''}</div>
                  <div ref={theirsHost} className="scm-host" />
                </div>
              </div>
              <div className="scm-merge-result">
                <div className="scm-pane-label result">Result (editable){sides.exists.base ? '' : ' · no common ancestor'}</div>
                <div className="scm-conflicts">
                  {!left && <div className="scm-ok">No conflict markers left. Review the result, then Mark as Resolved.</div>}
                  {conflicts.map((c) => (
                    <div key={c.index + ':' + c.startLine} className={'scm-conflict-row' + (c.index === active ? ' on' : '')}>
                      <button type="button" className="scm-conflict-name" onClick={() => reveal(c)} title="Show in result">#{c.index + 1} · lines {c.startLine}–{c.endLine}{c.base != null ? ' · diff3' : ''}</button>
                      <button type="button" className="ide-mini-action" onClick={() => accept(c, 'current')}>Accept Current</button>
                      <button type="button" className="ide-mini-action" onClick={() => accept(c, 'incoming')}>Accept Incoming</button>
                      <button type="button" className="ide-mini-action" onClick={() => accept(c, 'both')}>Accept Both</button>
                      {onSendToAgent && <button type="button" className="ide-mini-action accent" onClick={() => askAgent(c)}>✨ Resolve with Agent</button>}
                    </div>
                  ))}
                </div>
                <div ref={resultHost} className="scm-host" />
              </div>
            </>
          )}
    </div>
  );
}
