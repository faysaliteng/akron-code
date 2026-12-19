import React, { useState, useEffect, useCallback, useRef } from 'react';
import { fillUnedited } from '../r3-asyncGuards.js';
import { tf } from '../../i18n-dom.js';
import { pluralPick } from '../../utils/intl.js';
import { conflictKindLabel, hasConflictMarkers } from './merge-core.mjs';
import './scm.css';
import { onActivateKey } from '../../utils/a11y.js';

/** Unmerged paths (UU, AA, …) for the Source Control panel; refreshes with git status. */
export function useScmConflicts(cwd, gitStatus) {
  const [state, setState] = useState({ conflicts: [], operation: null });
  const refresh = useCallback(async () => {
    if (!cwd || !window.autobot?.ideScmConflicts) return;
    try {
      const r = await window.autobot.ideScmConflicts({ cwd });
      if (r && r.ok) setState({ conflicts: r.conflicts || [], operation: r.operation || null });
    } catch (_) {}
  }, [cwd]);
  useEffect(() => { refresh(); }, [refresh, gitStatus]);
  return { ...state, refresh };
}

/** "Merge Changes" section: conflicted files open the 3-way merge editor. */
export function MergeChangesSection({ cwd, conflicts, operation, onOpen, onResolved, onNotify }) {
  const [busy, setBusy] = useState('');
  if (!conflicts.length && !operation) return null;
  const stageAsIs = async (f) => {
    setBusy(f.relPath);
    try {
      const sides = await window.autobot.ideScmMergeSides({ cwd, path: f.path });
      if (sides && sides.ok && !sides.binary && hasConflictMarkers(sides.result || '')
        && !window.confirm(tf('{file} still has conflict markers. Mark it as resolved anyway?', { file: f.relPath }))) return;
      const r = await window.autobot.ideScmMarkResolved({ cwd, path: f.path, action: sides && sides.exists && !sides.exists.result ? 'rm' : 'add' });
      if (!r || !r.ok) onNotify && onNotify('❌ ' + ((r && r.error) || 'Could not mark as resolved'));
      onResolved && onResolved();
    } finally { setBusy(''); }
  };
  return (
    <>
      {operation && (
        <div className="scm-merge-banner">
          {tf(operation === 'merge' ? 'Merge in progress' : operation === 'rebase' ? 'Rebase in progress' : operation === 'cherry-pick' ? 'Cherry-pick in progress' : 'Revert in progress')}
          {' · ' + (conflicts.length
            ? tf(pluralPick(conflicts.length, { one: 'resolve {n} file, then commit.', other: 'resolve {n} files, then commit.' }), { n: conflicts.length })
            : tf('all conflicts resolved, commit to finish.'))}
        </div>
      )}
      {conflicts.length > 0 && (
        <>
          <div className="ide-git-section-head"><span>Merge Changes ({conflicts.length})</span></div>
          {conflicts.map((f) => (
            <div key={'mc:' + f.relPath} className="ide-git-row" role="button" tabIndex={0} onKeyDown={onActivateKey(() => onOpen && onOpen(f))} onClick={() => onOpen && onOpen(f)} title={`${f.relPath} · ${conflictKindLabel(f.status)}`}>
              <span className="ide-git-file">{f.relPath}</span>
              <span className={'ide-git-badge ' + String(f.status || 'uu').toLowerCase()}>{f.status === 'UU' ? 'C' : f.status}</span>
              <button type="button" className="ide-row-act" title="Mark as resolved (git add)" disabled={busy === f.relPath} onClick={(e) => { e.stopPropagation(); stageAsIs(f); }}>+</button>
            </div>
          ))}
        </>
      )}
    </>
  );
}

/** Create-PR flow with a generated title and body (editable before it is sent). */
export function PrComposer({ cwd, provider, orchestrator, remote, onDone, onNotify }) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [draft, setDraft] = useState(false);
  const [busy, setBusy] = useState('');
  const [hint, setHint] = useState('');
  // What the user typed while the summary was being generated is theirs: the answer fills only the
  // fields left untouched since the generation started.
  const edited = useRef({ title: false, body: false });
  const typed = useRef({ title: '', body: '' });
  typed.current = { title, body };

  const generate = useCallback(async () => {
    if (!window.autobot?.ideScmPrSummary) return;
    setBusy('ai');
    edited.current = { title: false, body: false };
    try {
      const r = await window.autobot.ideScmPrSummary({ cwd, provider, orchestrator });
      if (r && r.ok) {
        const next = fillUnedited(typed.current, edited.current, r);
        setTitle(next.title);
        setBody(next.body);
        const notes = [];
        if (r.base) notes.push(tf('compared with {base}', { base: r.base }));
        if (r.truncated) notes.push(tf('diff truncated to 20 KB'));
        if (r.omitted && r.omitted.length) notes.push(tf(pluralPick(r.omitted.length, { one: '{n} credential-like file not sent', other: '{n} credential-like files not sent' }), { n: r.omitted.length }));
        setHint(notes.join(' · '));
      } else onNotify && onNotify('❌ ' + ((r && r.error) || 'Could not generate a PR summary'));
    } finally { setBusy(''); }
  }, [cwd, provider, orchestrator, onNotify]);

  useEffect(() => { generate(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async () => {
    setBusy('create');
    try {
      const r = await window.autobot.gitCreatePr({ cwd, title: title.trim(), body, draft });
      if (r && r.ok) {
        onNotify && onNotify('✅ ' + (r.message || 'Pull request opened.'));
        if (r.url && window.autobot.openExternal) window.autobot.openExternal(r.url);
        onDone && onDone(r);
      } else onNotify && onNotify('❌ ' + ((r && r.error) || 'Could not create the pull request.'));
    } finally { setBusy(''); }
  };

  return (
    <div className="scm-pr">
      <div className="scm-pr-row">
        <strong style={{ fontSize: 11.5 }}>New pull request</strong>
        {remote && remote.branch && <span className="scm-hint">from {remote.branch}</span>}
      </div>
      <input aria-label="Title" type="text" value={title} placeholder={busy === 'ai' ? 'Generating title…' : 'Title'} onChange={(e) => { edited.current.title = true; setTitle(e.target.value); }} />
      <textarea aria-label="Description (markdown)" value={body} placeholder={busy === 'ai' ? 'Generating description…' : 'Description (markdown)'} onChange={(e) => { edited.current.body = true; setBody(e.target.value); }} />
      {hint && <div className="scm-hint">{hint}</div>}
      <div className="scm-pr-row">
        <button type="button" className="ide-mini-action scm-sparkle" disabled={!!busy} onClick={generate} title="Generate title and description from the branch diff">
          {busy === 'ai' ? '…' : '✨ Generate'}
        </button>
        <label><input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} /> Draft</label>
        <span className="scm-spacer" />
        <button type="button" className="ide-mini-action" onClick={() => onDone && onDone(null)}>Cancel</button>
        <button type="button" className="ide-primary-btn" disabled={!!busy || !title.trim()} onClick={create}>
          {busy === 'create' ? 'Creating…' : 'Create PR'}
        </button>
      </div>
    </div>
  );
}
