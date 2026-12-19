import React, { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../Icon.jsx';
import { CodeReviewPane } from '../CodeReviewPane.jsx';
import { createRequestSeq, dirGlyph } from '../../utils/r1-hunt59.js';

// Review someone else's pull request (electron/pr-review.js): the repository's open
// pull requests; one opens in the Review pane (CodeReviewPane, pull request mode)
// with "Check out in worktree", line comments and Approve / Request changes / Comment.
export function PrReviewList({ cwd, setNotice }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [open, setOpen] = useState(false);
  const [rawList, setList] = useState(null);
  const [active, setActive] = useState(null);
  // Hunt 59 (r1, item 6): a list read for another folder (still in flight when the folder changed)
  // is dropped, and a list is only drawn for the folder it was read in, so Review never opens
  // project A's pull request number against project B.
  const seqRef = useRef(null);
  if (!seqRef.current) seqRef.current = createRequestSeq();
  const load = useCallback(() => {
    if (!api || !api.prList) return;
    const req = seqRef.current.next();
    const forCwd = cwd;
    setList(null);
    api.prList({ cwd: forCwd })
      .then((r) => { if (seqRef.current.isCurrent(req)) setList(r && r.ok ? { ...r, cwd: forCwd } : { prs: [], cwd: forCwd, error: (r && r.error) || 'Could not load pull requests.' }); })
      .catch((e) => { if (seqRef.current.isCurrent(req)) setList({ prs: [], cwd: forCwd, error: String((e && e.message) || e) }); });
  }, [api, cwd]);
  const list = rawList && rawList.cwd === cwd ? rawList : null;
  useEffect(() => { seqRef.current.cancel(); setList(null); setActive(null); }, [cwd]);
  useEffect(() => { if (open && !list) load(); }, [open, list, load]);
  if (!api || !api.prList) return null;
  const mark = list && list.host === 'gitlab' ? '!' : '#';
  return (
    <>
      <button type="button" className="env-crow env-click" onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid="pr-review-toggle">
        <Icon name="GitPullRequest" size={15} />
        <span className="env-crow-label">Pull requests to review</span>
        <span className="env-crow-val muted">{open ? '▾' : dirGlyph('collapsed')}</span>
      </button>
      {open && (
        <div className="env-issues" data-testid="pr-review-list">
          {!list && <div className="muted env-crow">Loading…</div>}
          {list && list.error && <div className="muted env-crow">{list.error}</div>}
          {list && !list.error && !list.prs.length && <div className="muted env-crow">No open pull requests.</div>}
          {list && (list.prs || []).map((p) => (
            <div key={p.number} className="env-crow" title={`${p.title}\n${p.head} → ${p.base}`}>
              <span className="env-crow-label">
                {mark}{p.number} {p.title}
                <span className="muted"> · {p.author}{p.draft ? ' · draft' : ''}{p.fork ? ' · fork' : ''}</span>
              </span>
              <button type="button" className="env-pill" onClick={() => setActive({ ...p, cwd })}>Review</button>
            </div>
          ))}
          {list && <button type="button" className="env-crow env-click muted" onClick={load}><Icon name="ArrowsClockwise" size={13} /><span className="env-crow-label">Refresh</span></button>}
        </div>
      )}
      {active && active.cwd === cwd && <PrReviewModal cwd={cwd} pr={active} mark={mark} setNotice={setNotice} onClose={() => setActive(null)} />}
    </>
  );
}

function PrReviewModal({ cwd, pr, mark, setNotice, onClose }) {
  const api = window.autobot;
  const [files, setFiles] = useState({ loading: true, files: [], error: '' });
  const [wt, setWt] = useState(null); // { busy } | { path, message } | { error }
  useEffect(() => {
    let alive = true;
    api.prFiles({ cwd, number: pr.number })
      .then((r) => { if (alive) setFiles(r && r.ok ? { loading: false, files: r.files || [], error: '', truncated: r.truncated } : { loading: false, files: [], error: (r && r.error) || 'Could not load the files.' }); })
      .catch((e) => { if (alive) setFiles({ loading: false, files: [], error: String((e && e.message) || e) }); });
    return () => { alive = false; };
  }, [api, cwd, pr.number]);
  const checkout = async () => {
    setWt({ busy: true });
    const r = await api.prCheckout({ cwd, number: pr.number }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
    setWt(r && r.ok ? { path: r.path, message: r.message } : { error: (r && r.error) || 'Could not check out.' });
  };
  const submit = async (review) => {
    const r = await api.prPostReview({ cwd, number: pr.number, ...review }).catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
    if (setNotice) setNotice(r && r.ok ? '✅ ' + r.message : '❌ ' + ((r && r.error) || 'Could not post the review.'));
    return r;
  };
  return createPortal((
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal pr-review-modal" role="dialog" aria-modal="true" aria-label={`Review ${mark}${pr.number}`} data-testid="pr-review-modal">
        <div className="pr-review-head">
          <Icon name="GitPullRequest" size={16} />
          <div className="pr-review-title">
            <div className="pr-review-name">{mark}{pr.number} {pr.title}</div>
            <div className="muted pr-review-sub">{pr.author} · {pr.head} → {pr.base}{pr.fork ? ' · from a fork' : ''}{pr.draft ? ' · draft' : ''}{files.truncated ? ' · file list cut short by the host' : ''}</div>
          </div>
          {pr.url && <button type="button" className="env-pill" onClick={() => api.openExternal && api.openExternal(pr.url)}>Open on web</button>}
          <button type="button" className="env-pill" disabled={Boolean(wt && wt.busy)} onClick={checkout} title="Fetch this pull request into its own git worktree next to the project; your current checkout is not touched">
            {wt && wt.busy ? 'Checking out…' : wt && wt.path ? 'Update worktree' : 'Check out in worktree'}
          </button>
          <button type="button" className="icon-btn" onClick={onClose} title="Close"><Icon name="X" size={14} /></button>
        </div>
        {wt && (wt.path || wt.error) && (
          <div className="pr-review-wt muted">
            {wt.error ? <span style={{ color: 'var(--danger, #e5484d)' }}>{wt.error}</span> : <>
              <span>{wt.message}</span>
              {api.ideRevealInOS && <button type="button" className="env-pill" onClick={() => api.ideRevealInOS({ path: wt.path })}>Show folder</button>}
            </>}
          </div>
        )}
        <div className="pr-review-body">
          <CodeReviewPane
            cwd={cwd}
            Icon={Icon}
            onClose={onClose}
            pr={{ label: `${mark}${pr.number} · ${files.files.length} ${files.files.length === 1 ? 'file' : 'files'}`, files: files.files, loading: files.loading, error: files.error, onSubmit: submit }}
          />
        </div>
      </div>
    </div>
  ), document.body);
}
