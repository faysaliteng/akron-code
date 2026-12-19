import React, { useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import '../../styles/agent-hub.css';

// Item 57k: Sleep and Delete for a worktree, each checked first (electron/worktree-safety.js).
// The check lists what would be lost with the folder: changed files, new files, ignored files
// that cannot be made again. Nothing found: one more click. Something found: the list, and
// "anyway" only if you say so. The branch and its commits always stay.

function Findings({ c }) {
  const files = [...c.changed.map((f) => ['changed', f]), ...c.untracked.map((f) => ['new', f]), ...c.ignoredKeep.map((f) => ['ignored', f])];
  return (
    <div className="wt-check-body">
      {c.safe
        ? <div className="wt-check-ok"><Icon name="CheckCircle" size={12} /> Nothing would be lost. {c.ignoredRegen.length ? `${c.ignoredRegen.length} build or install folder${c.ignoredRegen.length === 1 ? '' : 's'} (node_modules, dist…) go and can be made again.` : ''}</div>
        : <ul className="wt-check-reasons">{c.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
      {files.length > 0 && (
        <ul className="wt-check-files">
          {files.slice(0, 8).map(([k, f]) => <li key={k + f}><span className={'wt-file-kind ' + k}>{k}</span><code>{f}</code></li>)}
          {files.length > 8 && <li className="muted">and {files.length - 8} more</li>}
        </ul>
      )}
      <div className="wt-check-branch muted">
        Branch {c.branch ? <code>{c.branch}</code> : '(detached HEAD)'} stays{c.unpushed ? `, with ${c.unpushed} commit${c.unpushed === 1 ? '' : 's'} not on any remote yet` : ''}.
      </div>
    </div>
  );
}

export function WorktreeActions({ path, onChanged, setMsg }) {
  const [pending, setPending] = useState(null); // { action: 'sleep' | 'delete', check }
  const [busy, setBusy] = useState(false);
  const api = typeof window !== 'undefined' ? window.autobot : null;
  if (!api || !api.worktreeCheck) return null;

  const ask = async (action) => {
    setBusy(true);
    try {
      const c = await api.worktreeCheck(path);
      if (!c || !c.ok) { setMsg && setMsg(`❌ ${(c && c.error) || 'Could not check this worktree'}`); return; }
      setPending({ action, check: c });
    } finally { setBusy(false); }
  };
  const run = async (force) => {
    if (!pending) return;
    setBusy(true);
    try {
      const fn = pending.action === 'sleep' ? api.worktreeSleep : api.worktreeSafeRemove;
      const r = await fn(path, { force });
      if (r && r.ok) {
        setMsg && setMsg(pending.action === 'sleep' ? `✅ ${path} is asleep; Wake puts it back.` : `✅ Removed ${path}; the branch stays.`);
        setPending(null);
        if (onChanged) onChanged();
      } else if (r && r.needsConfirm) setPending({ ...pending, check: r.check });
      else setMsg && setMsg(`❌ ${(r && r.error) || 'Failed'}`);
    } finally { setBusy(false); }
  };

  const c = pending && pending.check;
  const verb = pending && pending.action === 'sleep' ? 'Sleep' : 'Delete';
  return (
    <span className="wt-actions">
      <button type="button" className="btn-mini" disabled={busy} title="Remove the folder but keep the branch; Wake puts it back" onClick={() => ask('sleep')} data-testid="wt-sleep">
        <Icon name="Moon" size={11} /> Sleep
      </button>
      <button type="button" className="btn-mini" disabled={busy} title="Check what would be lost, then remove this worktree (the branch stays)" onClick={() => ask('delete')} data-testid="wt-delete">
        <Icon name="Trash" size={11} /> Delete
      </button>
      {c && (
        <div className="wt-check" role="dialog" aria-label={`${verb} worktree`} data-testid="wt-check">
          <div className="wt-check-head">{verb} <code>{c.path}</code>?</div>
          <Findings c={c} />
          <div className="wt-check-actions">
            {c.safe
              ? <button type="button" className="btn-mini primary" disabled={busy} onClick={() => run(false)}>{verb}</button>
              : (pending.action === 'sleep' && !c.branch)
                ? null
                : <button type="button" className="btn-mini danger" disabled={busy} onClick={() => run(true)}>{verb} anyway</button>}
            <button type="button" className="btn-mini" disabled={busy} onClick={() => setPending(null)}>Cancel</button>
          </div>
        </div>
      )}
    </span>
  );
}

/** Sleeping worktrees of this repository, each with Wake. */
export function SleepingWorktrees({ root, onWoke, setMsg }) {
  const [list, setList] = useState([]);
  const [busy, setBusy] = useState('');
  const api = typeof window !== 'undefined' ? window.autobot : null;
  // Hunt 59: answers are numbered; a late answer for the previous repository is dropped.
  const seqRef = useRef(0);
  useEffect(() => () => { seqRef.current += 1; }, []);
  const load = () => {
    const mine = ++seqRef.current;
    if (!(api && api.worktreeSleeping && root)) { setList([]); return; }
    api.worktreeSleeping(root).then((r) => { if (mine === seqRef.current) setList((r && r.list) || []); }).catch(() => {});
  };
  useEffect(() => { setList([]); load(); }, [root]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!list.length) return null;
  return (
    <div className="oc-group wt-sleeping" data-testid="wt-sleeping">
      {list.map((w) => (
        <div key={w.path} className="oc-row">
          <div className="oc-row-meta">
            <div className="oc-row-title"><Icon name="Moon" size={11} /> {w.branch} · asleep</div>
            <div className="oc-row-sub">{w.path}</div>
          </div>
          <div className="oc-row-ctrl">
            <button type="button" className="btn-mini" disabled={busy === w.path} onClick={async () => {
              setBusy(w.path);
              const r = await api.worktreeWake(w.path).catch((e) => ({ ok: false, error: String(e && e.message) }));
              setBusy('');
              if (r && r.ok) { setMsg && setMsg(`✅ ${w.branch} is back at ${r.path}`); load(); if (onWoke) onWoke(); }
              else setMsg && setMsg(`❌ ${(r && r.error) || 'Could not wake it'}`);
            }}>Wake</button>
          </div>
        </div>
      ))}
    </div>
  );
}
