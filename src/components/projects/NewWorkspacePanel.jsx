import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { tildePath } from '../../utils/homePath.js';
import { isComposingEvent } from '../../utils/imeGuard.js';
import { workspacePick, canCreateWorkspace } from '../../utils/r1-hunt59.js';
import '../../styles/projects-58.css';

// Item 58 (a): "New workspace…" in a project. A workspace is a git worktree with its own
// branch, dev-server port and private .env copy (electron/project-workspaces.js). It
// starts from a new branch, an existing branch, a GitHub issue or a pull request; the
// last two only when the GitHub CLI is installed and signed in (never a token here).
// When it is made, a new chat opens in it.
const KINDS = [
  { id: 'new', label: 'New branch' },
  { id: 'branch', label: 'Existing branch' },
  { id: 'issue', label: 'Issue' },
  { id: 'pr', label: 'Pull request' },
];

export function NewWorkspacePanel({ project, onCreated, onCancel }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [src, setSrc] = useState(null);
  const [loadErr, setLoadErr] = useState('');
  const [kind, setKind] = useState('new');
  const [name, setName] = useState('');
  const [base, setBase] = useState('');
  const [branch, setBranch] = useState('');
  // Hunt 59 (r1, item 13): the issue tab and the pull request tab each keep their own pick, so an
  // issue number picked on one tab never enables Create on the other.
  const [picks, setPicks] = useState({ issue: '', pr: '' });
  const number = workspacePick(picks, kind);
  const setNumber = (v) => setPicks((p) => ({ ...p, [kind]: String(v || '') }));
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    if (!api || !api.projectsWorkspaceSources) { setLoadErr('Not available in this build.'); return undefined; }
    api.projectsWorkspaceSources(project.id).then((r) => {
      if (!alive) return;
      if (!r || !r.ok) { setLoadErr((r && r.error) || 'Could not read the branches.'); return; }
      setSrc(r);
      setBase(r.base || '');
    }).catch((e) => { if (alive) setLoadErr(String((e && e.message) || e)); });
    return () => { alive = false; };
  }, [api, project.id]);

  const ghReady = Boolean(src && src.gh && src.gh.signedIn);
  const q = filter.trim().toLowerCase();
  const branches = useMemo(() => ((src && src.branches) || []).filter((b) => !q || b.name.toLowerCase().includes(q)).slice(0, 80), [src, q]);
  const issues = useMemo(() => ((src && src.issues) || []).filter((i) => !q || `#${i.number} ${i.title}`.toLowerCase().includes(q)), [src, q]);
  const prs = useMemo(() => ((src && src.prs) || []).filter((i) => !q || `#${i.number} ${i.title} ${i.headRefName || ''}`.toLowerCase().includes(q)), [src, q]);
  const prefix = (src && src.prefix) || '';
  const preview = kind === 'new' && name.trim() ? `${prefix ? prefix.replace(/\/+$/, '') + '/' : ''}${name.trim().replace(/[^\w./-]+/g, '-')}` : '';

  const canCreate = canCreateWorkspace({ busy, src, kind, name, branch, picks, ghReady });
  const create = async () => {
    if (!canCreate) return;
    setBusy(true); setError('');
    try {
      const opts = kind === 'new' ? { kind, name: name.trim(), base: base.trim() } : kind === 'branch' ? { kind, branch } : { kind, number: Number(number), base: base.trim() };
      const r = await api.projectsNewWorkspace(project.id, opts);
      if (!r || !r.ok) { setError((r && r.error) || 'That did not work.'); return; }
      if (onCreated) onCreated(r);
    } catch (e) { setError(String((e && e.message) || e)); } finally { setBusy(false); }
  };

  const pickList = (items, render, selected, onPick, empty) => (
    <div className="nws-list" role="listbox">
      {items.length ? items.map((it) => render(it, selected, onPick)) : <div className="muted small nws-empty">{empty}</div>}
    </div>
  );

  return (
    <div className="nws" data-testid="new-workspace">
      <div className="nws-head">
        <Icon name="GitBranch" size={14} />
        <b>New workspace in {project.name}</b>
        <span className="muted small">a worktree with its own branch, port and .env</span>
      </div>
      {loadErr && <div className="prj-error" role="alert">{loadErr}</div>}
      {!src && !loadErr && <div className="muted small">Reading branches…</div>}
      {src && (
        <>
          <div className="prj-ways" role="tablist">
            {KINDS.map((k) => {
              const off = (k.id === 'issue' || k.id === 'pr') && !ghReady;
              return <button key={k.id} type="button" role="tab" aria-selected={kind === k.id} className={kind === k.id ? 'on' : ''} disabled={off} title={off ? (src.gh && src.gh.note) || 'Needs the GitHub CLI' : ''} onClick={() => { setKind(k.id); setError(''); setFilter(''); }}>{k.label}</button>;
            })}
          </div>
          {!ghReady && src.gh && src.gh.note && <div className="muted small">{src.gh.note}</div>}

          {kind === 'new' && (
            <div className="prj-fields col">
              <label className="prj-lbl">Branch name</label>
              <input autoFocus value={name} placeholder="fix-login" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingEvent(e)) create(); }} aria-label="Branch name" spellCheck={false} />
              {preview && <span className="muted small">Branch <code>{preview}</code></span>}
            </div>
          )}
          {(kind === 'branch' || kind === 'issue' || kind === 'pr') && (
            <input className="nws-filter" value={filter} placeholder={kind === 'branch' ? 'Search branches' : kind === 'issue' ? 'Search issues' : 'Search pull requests'} onChange={(e) => setFilter(e.target.value)} aria-label="Search" spellCheck={false} />
          )}
          {kind === 'branch' && pickList(branches, (b, sel, pick) => (
            <button key={b.name} type="button" role="option" aria-selected={sel === b.name} className={'nws-item' + (sel === b.name ? ' on' : '')} disabled={Boolean(b.checkedOutAt)} title={b.checkedOutAt ? `Checked out in ${b.checkedOutAt}` : b.name} onClick={() => pick(b.name)}>
              <Icon name="GitBranch" size={12} /><span className="nws-item-main">{b.name}</span>
              {b.remote && <span className="prj-badge">remote</span>}
              {b.checkedOutAt && <span className="muted small">in use</span>}
            </button>
          ), branch, setBranch, 'No branches match.')}
          {kind === 'issue' && pickList(issues, (i, sel, pick) => (
            <button key={i.number} type="button" role="option" aria-selected={String(sel) === String(i.number)} className={'nws-item' + (String(sel) === String(i.number) ? ' on' : '')} onClick={() => pick(String(i.number))}>
              <span className="nws-num">#{i.number}</span><span className="nws-item-main">{i.title}</span>
            </button>
          ), number, setNumber, 'No open issues.')}
          {kind === 'pr' && pickList(prs, (i, sel, pick) => (
            <button key={i.number} type="button" role="option" aria-selected={String(sel) === String(i.number)} className={'nws-item' + (String(sel) === String(i.number) ? ' on' : '')} onClick={() => pick(String(i.number))}>
              <span className="nws-num">#{i.number}</span><span className="nws-item-main">{i.title}</span>{i.headRefName && <span className="muted small">{i.headRefName}</span>}
            </button>
          ), number, setNumber, 'No open pull requests.')}

          {(kind === 'new' || kind === 'issue') && (
            <div className="prj-fields">
              <label className="prj-lbl nws-inline">From</label>
              <input value={base} placeholder="HEAD (the current commit)" onChange={(e) => setBase(e.target.value)} aria-label="Base branch" spellCheck={false} list={`nws-bases-${project.id}`} />
              <datalist id={`nws-bases-${project.id}`}>{(src.branches || []).slice(0, 60).map((b) => <option key={b.name} value={b.name} />)}</datalist>
            </div>
          )}
          <div className="muted small nws-note">
            Port {src.nextPort ? <b>{src.nextPort}</b> : 'none free'} · the project's .env files are copied in · opens a new chat there · folder <span title={project.path}>{tildePath(project.path.replace(/\/+$/, ''))}-worktrees/…</span>
          </div>
          {error && <div className="prj-error" role="alert">{error}</div>}
          <div className="prj-settings-foot">
            <button type="button" className="primary" disabled={!canCreate} onClick={create}>{busy ? 'Creating…' : 'Create and open chat'}</button>
            <button type="button" className="cust-ghost-btn" onClick={onCancel}>Cancel</button>
          </div>
        </>
      )}
    </div>
  );
}

export default NewWorkspacePanel;
