// Item 46k: the chat's branch chip, beside its folder in the composer. It shows the branch the chat
// works on and opens a menu to move this chat to another worktree of the same repository, start a
// new worktree for it, or merge its branch back into the branch the main checkout is on. The merge
// itself happens in electron/worktree-merge.js: it refuses on uncommitted work and aborts a
// conflicting merge, so the main checkout never ends up half merged. Nothing is pushed.
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Icon } from '../Icon.jsx';
import { tildePath } from '../../utils/homePath.js';
import { useDismiss } from '../../utils/appHelpers.jsx';
import { createRequestSeq } from '../../utils/r1-hunt59.js';
import { tr as tf, tfCount } from '../../utils/r1-i18n.js';

const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');

/** The worktree a folder is in: the longest worktree path the folder starts with. */
export function currentWorktree(worktrees, cwd) {
  const c = norm(cwd);
  if (!c) return null;
  let best = null;
  for (const w of Array.isArray(worktrees) ? worktrees : []) {
    const p = norm(w && w.path);
    if (!p) continue;
    if ((c === p || c.startsWith(p + '/')) && (!best || p.length > norm(best.path).length)) best = w;
  }
  return best;
}

/** One line for the Merge row, from a merge preview. Hunt 59 (r1, item 17): whole templates, so the
 *  chip passes tf()/tfCount() and each language keeps its own sentence; without them, English. */
export function mergeSummary(p, t) {
  const fill = (tpl, v) => String(tpl).replace(/\{(\w+)\}/g, (m, k) => (v && v[k] != null ? String(v[k]) : m));
  const tr = (t && t.tf) || fill;
  const count = (t && t.tfCount) || ((n, forms, v) => fill(Number(n) === 1 ? forms.one : forms.other, { ...(v || {}), n }));
  if (!p) return tr('Checking…');
  if (!p.ok) return p.error || tr('Cannot merge from here.');
  if (p.blockers && p.blockers.length) return p.blockers[0];
  if (p.upToDate) return tr('Nothing to merge: {into} already has every commit of {branch}.', { into: p.into, branch: p.branch });
  const head = count(p.ahead, { one: '{n} commit from {branch} into {into}', other: '{n} commits from {branch} into {into}' }, { branch: p.branch, into: p.into });
  return head + (p.behind ? ' ' + tr('({into} is {behind} ahead; a merge commit joins them)', { into: p.into, behind: p.behind }) : '');
}

export function WorktreeChip({ cwd, onSwitch, streaming = false }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [list, setList] = useState(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { ok, text }
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const wrapRef = useRef(null);
  // Hunt 59 (r1, item 20): reads for an earlier folder (or an earlier preview) are dropped.
  const listSeq = useRef(null);
  if (!listSeq.current) listSeq.current = createRequestSeq();
  const previewSeq = useRef(null);
  if (!previewSeq.current) previewSeq.current = createRequestSeq();
  useDismiss(open, [wrapRef], () => { setOpen(false); setConfirm(false); setNewOpen(false); });

  const load = useCallback(async () => {
    const req = listSeq.current.next();
    if (!api || !api.worktreeList || !cwd) { setList(null); return null; }
    try {
      const r = await api.worktreeList(cwd);
      if (!listSeq.current.isCurrent(req)) return null;
      setList(r || null); return r;
    } catch (_) { if (listSeq.current.isCurrent(req)) setList(null); return null; }
  }, [api, cwd]);
  // Read again when a turn ends (the agent may have run `git init` or added a worktree)
  // and when the window gets focus (the user may have done it in a terminal).
  useEffect(() => { if (!streaming) load(); }, [load, streaming]);
  useEffect(() => {
    const onFocus = () => { load(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load]);

  const worktrees = (list && list.isRepo && list.worktrees) || [];
  const cur = currentWorktree(worktrees, cwd);
  const mainWt = worktrees.find((w) => w.main) || null;

  const refreshPreview = useCallback(async (dir) => {
    const req = previewSeq.current.next();
    setPreview(null);
    if (!api || !api.worktreeMergePreview || !dir) return;
    try {
      const p = await api.worktreeMergePreview(dir);
      if (previewSeq.current.isCurrent(req)) setPreview(p);
    } catch (e) { if (previewSeq.current.isCurrent(req)) setPreview({ ok: false, error: String((e && e.message) || e) }); }
  }, [api]);

  const toggle = async () => {
    const next = !open;
    setOpen(next); setConfirm(false); setNewOpen(false);
    if (next) {
      setResult(null);
      const r = await load();
      const c = currentWorktree((r && r.worktrees) || [], cwd);
      if (c && !c.main) refreshPreview(c.path); else { previewSeq.current.cancel(); setPreview(null); }
    }
  };

  const doMerge = async () => {
    if (!cur || !api || !api.worktreeMerge) return;
    setBusy(true);
    try {
      const r = await api.worktreeMerge(cur.path);
      if (r && r.ok && r.upToDate) setResult({ ok: true, text: tf('Nothing to merge: {into} already has every commit of {branch}.', { into: r.into, branch: r.branch }) });
      else if (r && r.ok) setResult({ ok: true, text: tfCount(r.commits, { one: 'Merged {n} commit from {branch} into {into}{commit}. Nothing was pushed; this worktree and its branch are kept.', other: 'Merged {n} commits from {branch} into {into}{commit}. Nothing was pushed; this worktree and its branch are kept.' }, { branch: r.branch, into: r.into, commit: r.commit ? ` (${r.commit})` : '' }) });
      else setResult({ ok: false, text: (r && r.error) || 'The merge did not run.', files: (r && r.files) || [] });
    } catch (e) {
      setResult({ ok: false, text: String((e && e.message) || e) });
    }
    setBusy(false); setConfirm(false);
    refreshPreview(cur.path);
  };

  const doCreate = async () => {
    const name = newName.trim();
    if (!name || !api || !api.worktreeAdd) return;
    setBusy(true);
    try {
      const r = await api.worktreeAdd(cwd, name);
      if (r && r.ok && r.path) { setNewOpen(false); setNewName(''); setOpen(false); onSwitch && onSwitch(r.path); }
      else setResult({ ok: false, text: (r && r.error) || 'The worktree was not created.' });
    } catch (e) { setResult({ ok: false, text: String((e && e.message) || e) }); }
    setBusy(false);
  };

  if (!cur) return null;
  const label = cur.branch || (cur.detached ? 'detached' : 'no branch');

  return (
    <div className="env-picker-wrap wt-chip" ref={wrapRef} data-testid="worktree-chip">
      <button type="button" className="env-picker-btn" onClick={toggle} title="This chat's branch: move it to another worktree, start a new one, or merge it into the main branch">
        <Icon name="GitBranch" size={12} />
        <span className="wt-chip-name">{label}</span>
        <Icon name="CaretDown" size={10} className="env-caret" />
      </button>
      {open && (
        <div className="env-menu wt-menu" role="menu">
          <div className="wt-menu-head">Worktrees of {tildePath(list.root || (mainWt && mainWt.path) || '')}</div>
          {worktrees.map((w) => {
            const on = w === cur;
            return (
              <button key={w.path} type="button" role="menuitemradio" aria-checked={on} className={'env-menu-row' + (on ? ' on' : '')}
                onClick={() => { if (!on) { setOpen(false); onSwitch && onSwitch(w.path); } }}
                title={on ? 'This chat works here' : `Move this chat to ${w.path}`}>
                <Icon name="GitBranch" size={14} />
                <div className="env-menu-row-meta">
                  <span className="env-menu-row-title">{w.branch || (w.detached ? 'detached' : '—')}{w.main ? ' · main checkout' : ''}</span>
                  <span className="env-menu-row-sub">{tildePath(w.path)}</span>
                </div>
                {on && <Icon name="Check" size={13} />}
              </button>
            );
          })}

          {newOpen ? (
            <form className="wt-new" onSubmit={(e) => { e.preventDefault(); doCreate(); }}>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New branch name" aria-label="New branch name" autoFocus disabled={busy} />
              <button type="submit" className="btn-mini primary" disabled={busy || !newName.trim()}>Create</button>
              <button type="button" className="btn-mini" onClick={() => { setNewOpen(false); setNewName(''); }} disabled={busy}>Cancel</button>
            </form>
          ) : (
            <button type="button" className="env-menu-row" onClick={() => { setNewOpen(true); setConfirm(false); }}>
              <Icon name="Plus" size={14} />
              <div className="env-menu-row-meta">
                <span className="env-menu-row-title">New worktree…</span>
                <span className="env-menu-row-sub">A new branch in its own folder; this chat moves there</span>
              </div>
            </button>
          )}

          {!cur.main && (
            <>
              <div className="wt-menu-sep" />
              {confirm ? (
                <div className="wt-confirm" data-testid="worktree-merge-confirm">
                  <span>Merge {preview && preview.ahead} commit{preview && preview.ahead === 1 ? '' : 's'} from <b>{preview && preview.branch}</b> into <b>{preview && preview.into}</b>? Nothing is pushed.</span>
                  <div className="wt-confirm-actions">
                    <button type="button" className="btn-mini primary" onClick={doMerge} disabled={busy}>{busy ? 'Merging…' : 'Merge'}</button>
                    <button type="button" className="btn-mini" onClick={() => setConfirm(false)} disabled={busy}>Cancel</button>
                  </div>
                </div>
              ) : (
                <button type="button" className="env-menu-row" data-testid="worktree-merge-row"
                  disabled={!preview || !preview.ok || !preview.canMerge}
                  onClick={() => { setResult(null); setConfirm(true); setNewOpen(false); }}>
                  <Icon name="GitMerge" size={14} />
                  <div className="env-menu-row-meta">
                    <span className="env-menu-row-title">Merge into {(preview && preview.into) || (mainWt && mainWt.branch) || 'main'}</span>
                    <span className="env-menu-row-sub wt-wrap">{mergeSummary(preview, { tf, tfCount })}</span>
                  </div>
                </button>
              )}
            </>
          )}

          {result && (
            <div className={'wt-result ' + (result.ok ? 'ok' : 'err')} role="status">
              <Icon name={result.ok ? 'Check' : 'Warning'} size={13} />
              <span>{result.text}{result.files && result.files.length > 1 ? ` (${result.files.slice(0, 4).join(', ')}${result.files.length > 4 ? ', …' : ''})` : ''}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default WorktreeChip;
