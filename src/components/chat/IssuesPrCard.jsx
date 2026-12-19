import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Icon } from '../Icon.jsx';
import { issuePrompt, checksLine, prFixPrompt, prBlockedReason, prNoteCount, autoMergeReady } from '../../utils/issuePrompt.js';
import { PrReviewList } from './PrReviewList.jsx';
import { createRequestSeq, dirGlyph } from '../../utils/r1-hunt59.js';
import { tfCount } from '../../utils/r1-i18n.js';

// Item 36 (Emdash, Cursor, Copilot, Devin): the branch's pull request with its
// CI checks and a Merge button, and the project's open issues, each one click
// away from an agent working on it. GitHub and GitLab, through the accounts in
// Settings → Git accounts (electron/git-flow.js).
export function IssuesPrCard({ cwd, gitInfo, setNotice, prBusy, onCreatePr }) {
  const [status, setStatus] = useState(null);
  const [issues, setIssues] = useState(null);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [merging, setMerging] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [autoMerge, setAutoMergeState] = useState(false);
  const autoTried = useRef('');
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const usable = Boolean(api && api.gitPrStatus && gitInfo && gitInfo.origin && gitInfo.account);

  // Hunt 59 (r1, item 5): every status read has a number; an answer that is not the newest one (the
  // chat, folder or branch changed while it was in flight) is dropped, and the status remembers the
  // folder it is for so Merge never acts on another project's pull request number.
  const seqRef = useRef(null);
  if (!seqRef.current) seqRef.current = createRequestSeq();
  const refresh = useCallback(() => {
    if (!usable) return void seqRef.current.cancel();
    const req = seqRef.current.next();
    const forCwd = cwd;
    api.gitPrStatus({ cwd: forCwd })
      .then((r) => { if (seqRef.current.isCurrent(req)) setStatus(r && r.ok ? { ...r, cwd: forCwd } : null); })
      .catch(() => { if (seqRef.current.isCurrent(req)) setStatus(null); });
  }, [usable, cwd, api]);
  useEffect(() => { setStatus(null); setIssues(null); setConfirmMerge(false); refresh(); }, [refresh, gitInfo && gitInfo.branch]);
  // Item 46b: watch the pull request while it is open: every 30 s while checks run, every 2 min
  // otherwise, and not while the window is hidden.
  const hasPr = Boolean(status && status.pr);
  const running = Boolean(status && status.summary && status.summary.overall === 'running');
  useEffect(() => {
    if (!usable || !hasPr) return undefined;
    const t = setInterval(() => { if (typeof document === 'undefined' || !document.hidden) refresh(); }, running ? 30000 : 120000);
    return () => clearInterval(t);
  }, [usable, hasPr, running, refresh]);
  const prKey = status && status.pr ? 'akron:automerge:' + status.pr.url : '';
  useEffect(() => { try { setAutoMergeState(Boolean(prKey && localStorage.getItem(prKey) === '1')); } catch (_) { setAutoMergeState(false); } }, [prKey]);
  const setAutoMerge = (on) => { setAutoMergeState(on); try { if (on) localStorage.setItem(prKey, '1'); else localStorage.removeItem(prKey); } catch (_) {} };
  useEffect(() => {
    if (!usable || !issuesOpen || issues) return undefined;
    let alive = true; // a folder change while the list loads drops the old folder's answer
    api.gitIssues({ cwd, limit: 15 }).then((r) => { if (alive) setIssues(r && r.ok ? r : { issues: [], error: (r && r.error) || 'Could not load issues.' }); }).catch((e) => { if (alive) setIssues({ issues: [], error: String((e && e.message) || e) }); });
    return () => { alive = false; };
  }, [usable, issuesOpen, issues, cwd, api]);
  // Item 46b: auto-merge once the checks are green (only while Akron is open; one try per state).
  const mergeRef = useRef(null);
  useEffect(() => {
    const p = status && status.pr;
    if (!usable || !autoMerge || !p || merging || status.cwd !== cwd || !autoMergeReady(status)) return;
    const sig = p.url + '|' + checksLine(status.summary);
    if (autoTried.current === sig) return;
    autoTried.current = sig;
    if (mergeRef.current) mergeRef.current(true);
  }, [usable, autoMerge, status, merging, cwd]);
  const host = gitInfo && gitInfo.origin && gitInfo.origin.host ? String(gitInfo.origin.host) : '';
  if (!usable) {
    // A GitHub or GitLab project without an account: say how to get the panel, once.
    if (!api || !api.gitPrStatus || !host || (gitInfo && gitInfo.account) || !/github|gitlab/i.test(host)) return null;
    return (
      <section className="env-sec env-compact" data-testid="issues-pr-card">
        <div className="env-sec-title">Pull request &amp; issues</div>
        <div className="env-crow">
          <Icon name="GitPullRequest" size={15} />
          <span className="env-crow-label muted">Sign in to {host} to see this branch's pull request, its checks and the open issues</span>
          <button type="button" className="env-pill" onClick={() => window.dispatchEvent(new CustomEvent('akron:open-settings', { detail: { section: 'git' } }))}>Sign in</button>
        </div>
      </section>
    );
  }

  // A status read for another folder is never shown (it is dropped on arrival; this is the backstop).
  const own = status && status.cwd === cwd ? status : null;
  const pr = own && own.pr;
  const sum = own && own.summary;
  const merge = async (auto) => {
    if (!pr || merging || !own) return;
    setMerging(true);
    try {
      const r = await api.gitMergePr({ cwd, number: pr.number, method: 'squash', sha: auto ? pr.sha : '' });
      setNotice && setNotice(r && r.ok ? '✅ ' + (auto ? 'Auto-merge: ' : '') + r.message : '❌ ' + (auto ? 'Auto-merge stopped: ' : '') + ((r && r.error) || 'Could not merge.'));
      if (auto && r && r.ok) setAutoMerge(false);
      setConfirmMerge(false);
      refresh();
    } finally { setMerging(false); }
  };
  mergeRef.current = merge;
  const fb = (own && own.feedback) || {};
  const feedbackCount = prNoteCount(fb);
  const canFix = Boolean(pr && ((sum && sum.overall === 'failed') || feedbackCount > 0));
  // Item 46b: "Fix with agent" sends what the checks and reviewers said to this chat's agent.
  const fixWithAgent = async () => {
    if (!pr || fixing || !api.gitPrFeedback) return;
    setFixing(true);
    try {
      const r = await api.gitPrFeedback({ cwd, number: pr.number });
      if (!r || !r.ok) { setNotice && setNotice('❌ ' + ((r && r.error) || 'Could not read the pull request.')); return; }
      const text = prFixPrompt(r);
      if (text) window.dispatchEvent(new CustomEvent('akron:start-chat', { detail: { text, here: true } }));
      else if (prBlockedReason(r)) setNotice && setNotice('⚠️ The checks did not run, so there is nothing for the agent to fix: ' + prBlockedReason(r));
    } finally { setFixing(false); }
  };
  const startOn = (issue) => {
    const text = issuePrompt(issue, issues && issues.host);
    if (text) window.dispatchEvent(new CustomEvent('akron:start-chat', { detail: { text } }));
  };

  return (
    <section className="env-sec env-compact" data-testid="issues-pr-card">
      <div className="env-sec-title">Pull request &amp; issues</div>
      {pr ? (
        <div className="env-crow" title={pr.title}>
          <Icon name="GitPullRequest" size={15} />
          <button type="button" className="env-crow-label env-linkish" onClick={() => api.openExternal && api.openExternal(pr.url)}>
            #{pr.number}{pr.draft ? ' (draft)' : ''} <span className="muted">· {checksLine(sum)}</span>
          </button>
          {sum && sum.overall === 'failed' && <span className="env-crow-val" style={{ color: 'var(--danger, #e5484d)' }}>checks failed</span>}
          {!confirmMerge
            ? <button type="button" className="env-pill" disabled={merging || pr.draft || (sum && sum.overall === 'running')} onClick={() => setConfirmMerge(true)} title={sum && sum.overall === 'running' ? 'Checks are still running' : 'Squash and merge'}>Merge</button>
            : <button type="button" className="env-pill accent" disabled={merging} onClick={() => merge(false)}>{merging ? 'Merging…' : `Merge #${pr.number}?`}</button>}
        </div>
      ) : null}
      {pr ? (
        <div className="env-crow pr-loop-row" data-testid="pr-loop-row">
          <Icon name="ArrowsClockwise" size={15} />
          <span className="env-crow-label muted">{feedbackCount ? tfCount(feedbackCount, { one: '{n} review note', other: '{n} review notes' }) : fb.changesRequested ? 'Changes requested: waiting for the reviewer' : (sum && sum.overall === 'running' ? 'Watching the checks' : 'Watching this pull request')}</span>
          {canFix && <button type="button" className="env-pill" disabled={fixing} onClick={fixWithAgent} title="Send the failing checks and review comments to this chat's agent; it fixes them on this branch and pushes">{fixing ? 'Reading…' : 'Fix with agent'}</button>}
          <label className="pr-auto" title="Squash-merge by itself once every check passes and nobody asks for changes (while Akron is open)">
            <input type="checkbox" checked={autoMerge} onChange={(e) => setAutoMerge(e.target.checked)} disabled={pr.draft} /> Auto-merge
          </label>
        </div>
      ) : (
        <div className="env-crow">
          <Icon name="GitPullRequest" size={15} />
          <span className="env-crow-label muted">No pull request for {gitInfo.branch}</span>
          <button type="button" className="env-pill" disabled={prBusy} onClick={onCreatePr}>{prBusy ? 'Opening…' : 'Create PR'}</button>
        </div>
      )}
      <PrReviewList cwd={cwd} setNotice={setNotice} />
      <button type="button" className="env-crow env-click" onClick={() => setIssuesOpen((v) => !v)} aria-expanded={issuesOpen}>
        <Icon name="Ticket" size={15} />
        <span className="env-crow-label">Open issues</span>
        <span className="env-crow-val muted">{issuesOpen ? '▾' : dirGlyph('collapsed')}</span>
      </button>
      {issuesOpen && (
        <div className="env-issues">
          {!issues && <div className="muted env-crow">Loading…</div>}
          {issues && issues.error && <div className="muted env-crow">{issues.error}</div>}
          {issues && !issues.error && !issues.issues.length && <div className="muted env-crow">No open issues.</div>}
          {issues && (issues.issues || []).map((it) => (
            <div key={it.number} className="env-crow" title={it.title}>
              <span className="env-crow-label">#{it.number} {it.title}</span>
              <button type="button" className="env-pill" onClick={() => startOn(it)}>Work on it</button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
