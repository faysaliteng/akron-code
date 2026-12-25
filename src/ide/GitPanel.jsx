import React, { useState, useEffect, useCallback, useRef } from 'react';
import { GitAccountsPanel, useGitAccounts } from '../components/GitAccounts.jsx';
import { useScmConflicts, MergeChangesSection, PrComposer } from './scm/ScmPanelParts.jsx';
import { onActivateKey } from '../utils/a11y.js';
import { isComposingEvent } from '../utils/imeGuard.js';
import { EmptyState, ErrorState, LoadingState } from '../components/common/States.jsx';

export function GitPanel({
  cwd,
  gitStatus,
  onRefreshGit,
  onOpenDiff,
  onOpenScmView, // ({ kind: 'diff', mode: 'staged' | 'working', path, relPath } | { kind: 'merge', path, relPath })
  onNotify,
  onSwitchWorkspace,
  onClone,
  provider,
  orchestrator,
  Icon,
}) {
  const [commitMsg, setCommitMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [branches, setBranches] = useState([]);
  const [worktrees, setWorktrees] = useState([]);
  const [newBranch, setNewBranch] = useState('');
  const [showBranchAdd, setShowBranchAdd] = useState(false);
  const [remote, setRemote] = useState(null); // { origin, upstream, ahead, behind, isGitHub }
  const [showAccount, setShowAccount] = useState(false);
  const [pubPrivate, setPubPrivate] = useState(true);
  const accts = useGitAccounts();
  const apiAccts = ((accts && accts.accounts) || []).filter((a) => a.hasApi);
  const [pubHost, setPubHost] = useState('');
  const [prOpen, setPrOpen] = useState(false);
  const scmConflicts = useScmConflicts(gitStatus && gitStatus.isRepo ? cwd : null, gitStatus);

  // Only the answer for the folder that is open now may land (hunt 61: the last project's branches and remote stayed).
  const metaSeqRef = useRef(0);
  const loadMeta = useCallback(async () => {
    const mine = ++metaSeqRef.current;
    if (!cwd) return;
    try {
      const [br, wt] = await Promise.all([
        window.autobot.ideGitBranches({ cwd }),
        window.autobot.worktreeList(cwd),
      ]);
      if (mine !== metaSeqRef.current) return;
      if (br && br.branches) setBranches(br.branches);
      if (wt && wt.worktrees) setWorktrees(wt.worktrees);
      if (window.autobot.gitRemoteInfo) {
        const info = await window.autobot.gitRemoteInfo({ cwd });
        if (mine === metaSeqRef.current) setRemote(info);
      }
    } catch (_) {}
  }, [cwd]);

  useEffect(() => { loadMeta(); }, [loadMeta, gitStatus?.branch, gitStatus?.ahead, gitStatus?.behind]);
  // Opening Source Control always shows the current state (status can change outside the IDE).
  useEffect(() => { if (onRefreshGit) onRefreshGit(); }, [cwd]); // eslint-disable-line react-hooks/exhaustive-deps

  // Push / Pull / Sync / Fetch / Publish: one runner, one notice each.
  const remoteOp = async (kind, fn) => {
    setBusy(kind);
    try {
      const r = await fn();
      if (r && r.ok) onNotify && onNotify('✅ ' + (r.message || 'Done.'));
      else onNotify && onNotify('❌ ' + ((r && r.error) || kind + ' failed'));
      onRefreshGit && onRefreshGit();
      loadMeta();
    } finally { setBusy(''); }
  };

  if (!gitStatus) {
    return (
      <div className="ide-panel">
        <div className="ide-panel-head"><span className="ide-panel-title" title="Source Control">Source Control</span></div>
        <LoadingState compact label="Reading git status…" />
      </div>
    );
  }

  if (!gitStatus.isRepo) {
    return (
      <div className="ide-panel">
        <div className="ide-panel-head"><span className="ide-panel-title" title="Source Control">Source Control</span></div>
        {gitStatus.error && <ErrorState compact message={gitStatus.error} onRetry={onRefreshGit} />}
        <div className="ide-empty-note">This folder is not a Git repository yet.</div>
        <div className="ide-git-start">
          <button type="button" className="ide-primary-btn" disabled={!!busy || !cwd} onClick={() => remoteOp('init', () => window.autobot.gitInit({ cwd }))}>Initialize Repository</button>
          <button type="button" className="ide-mini-action" onClick={() => onClone && onClone()}>Clone Repository…</button>
        </div>
      </div>
    );
  }

  // A refused git call says why (hunt 61: a locked index or a denied file looked like a dead button).
  const said = (r, what) => { if (r && r.ok === false && onNotify) onNotify('❌ ' + (r.error || what)); };
  const stage = async (files) => {
    setBusy('stage');
    try {
      said(await window.autobot.ideGitStage({ cwd, files }), 'Git failed');
      onRefreshGit && onRefreshGit();
    } finally { setBusy(''); }
  };

  const unstage = async (files) => {
    setBusy('unstage');
    try {
      said(await window.autobot.ideGitUnstage({ cwd, files }), 'Git failed');
      onRefreshGit && onRefreshGit();
    } finally { setBusy(''); }
  };

  // Discard takes absolute paths (git runs at the repo root); untracked files get deleted.
  const discard = async (f) => {
    const ask = f.status === 'U' ? `Move ${f.relPath} to the Trash?` : `Discard changes to ${f.relPath}? This can't be undone.`;
    if (!window.confirm(ask)) return;
    const files = [f.path];
    setBusy('discard');
    try {
      said(await window.autobot.ideGitDiscard({ cwd, files }), 'Git failed');
      onRefreshGit && onRefreshGit();
    } finally { setBusy(''); }
  };

  const genCommitMsg = async () => {
    setBusy('ai');
    try {
      const gen = window.autobot.ideScmCommitMessage || window.autobot.ideGenerateCommitMsg;
      const r = await gen({ cwd, provider, orchestrator });
      if (r && r.ok && r.message) {
        setCommitMsg(r.message);
        if (r.omitted && r.omitted.length) onNotify && onNotify(`Commit message generated; ${r.omitted.length} credential-like file${r.omitted.length === 1 ? '' : 's'} not sent to the model.`);
      } else onNotify && onNotify('❌ ' + (r?.error || 'Could not generate commit message'));
    } finally { setBusy(''); }
  };

  const commit = async () => {
    if (!commitMsg.trim()) return;
    setBusy('commit');
    try {
      const r = await window.autobot.ideGitCommit({ cwd, message: commitMsg.trim() });
      if (r && r.ok) {
        setCommitMsg('');
        onNotify && onNotify('✅ Committed changes.');
        onRefreshGit && onRefreshGit();
      } else {
        onNotify && onNotify('❌ ' + (r?.error || 'Commit failed'));
      }
    } finally { setBusy(''); }
  };

  const switchBranch = async (branch, createNew = false) => {
    setBusy('branch');
    try {
      const r = await window.autobot.ideGitCheckout({ cwd, branch, createNew });
      if (r && r.ok) {
        setShowBranchAdd(false);
        setNewBranch('');
        onRefreshGit && onRefreshGit();
        loadMeta();
      } else {
        onNotify && onNotify('❌ ' + (r?.error || 'Checkout failed'));
      }
    } finally { setBusy(''); }
  };

  const conflictSet = new Set(scmConflicts.conflicts.map((f) => f.relPath));
  const staged = (gitStatus.staged || []).filter((f) => !conflictSet.has(f.relPath));
  const unstaged = [...(gitStatus.unstaged || []), ...(gitStatus.untracked || [])].filter((f) => !conflictSet.has(f.relPath));
  const openChange = (f, mode) => {
    if (onOpenScmView) onOpenScmView({ kind: 'diff', mode, path: f.path, relPath: f.relPath });
    else if (onOpenDiff) onOpenDiff(f.path, f.relPath);
  };
  const openConflict = (f) => {
    if (onOpenScmView) onOpenScmView({ kind: 'merge', path: f.path, relPath: f.relPath });
    else if (onOpenDiff) onOpenDiff(f.path, f.relPath);
  };

  return (
    <div className="ide-panel">
      <div className="ide-panel-head">
        <span className="ide-panel-title" title="Source Control">Source Control</span>
        <div className="ide-panel-actions">
          <button type="button" className="ide-icon-btn" title="New Branch" onClick={() => setShowBranchAdd((v) => !v)}>
            <Icon name="GitBranch" size={13} />
          </button>
          <button type="button" className={'ide-icon-btn' + (showAccount ? ' active' : '')} title={remote && remote.account ? `${remote.account.host}: @${remote.account.login}` : 'Git accounts (GitHub, GitLab, any host)'} onClick={() => setShowAccount((v) => !v)}>
            {remote && remote.account && remote.account.avatar ? <img className="gh-avatar tiny" src={remote.account.avatar} alt="" /> : <Icon name="User" size={13} />}
          </button>
          <button type="button" className="ide-icon-btn" title="Clone Repository…" onClick={() => onClone && onClone()}>
            <Icon name="Download" size={13} />
          </button>
          <button type="button" className="ide-icon-btn" title="Fetch" disabled={!!busy || !(remote && remote.origin)} onClick={() => remoteOp('fetch', () => window.autobot.gitFetch({ cwd }))}>
            <Icon name="ArrowsClockwise" size={13} />
          </button>
          <button type="button" className="ide-icon-btn" title="Refresh Git" onClick={() => { onRefreshGit && onRefreshGit(); loadMeta(); }}>
            <Icon name="Refresh" size={13} />
          </button>
        </div>
      </div>

      <div className="ide-git-bar">
        <select
          className="ide-git-select"
          value={gitStatus.branch || ''}
          onChange={(e) => switchBranch(e.target.value)}
          title="Switch Git branch"
        >
          {branches.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
          {/* A detached HEAD (or a branch made a moment ago) is not in the list: without its own entry the first branch looked checked out. */}
          {!branches.some((b) => b.name === gitStatus.branch) && <option value={gitStatus.branch || ''}>{gitStatus.branch}</option>}
        </select>
        {worktrees.length > 1 && (
          <select
            className="ide-git-select"
            value={(worktrees.find((w) => w.path === cwd || w.path === gitStatus.root) || { path: cwd }).path}
            onChange={(e) => onSwitchWorkspace && onSwitchWorkspace(e.target.value)}
            title="Switch Worktree"
          >
            {worktrees.map((w) => <option key={w.path} value={w.path}>{w.branch || w.path.split('/').pop()}</option>)}
          </select>
        )}
      </div>

      {showAccount && <div className="ide-git-account"><GitAccountsPanel compact onDone={() => setShowAccount(false)} /></div>}

      {remote && remote.origin ? (
        <div className="ide-git-sync">
          <button type="button" className="ide-mini-action" disabled={!!busy} title={'Pull from ' + (remote.upstream || remote.origin.name)} onClick={() => remoteOp('pull', () => window.autobot.gitPull({ cwd }))}>
            {busy === 'pull' ? '…' : '↓ Pull'}{remote.behind ? ' ' + remote.behind : ''}
          </button>
          <button type="button" className="ide-mini-action" disabled={!!busy} title={remote.upstream ? 'Push to ' + remote.upstream : 'Publish this branch to ' + remote.origin.name} onClick={() => remoteOp('push', () => window.autobot.gitPush({ cwd }))}>
            {busy === 'push' ? '…' : (remote.upstream ? '↑ Push' : '↑ Publish branch')}{remote.ahead ? ' ' + remote.ahead : ''}
          </button>
          <button type="button" className="ide-mini-action" disabled={!!busy || !remote.upstream} title="Pull, then push" onClick={() => remoteOp('sync', () => window.autobot.gitSync({ cwd }))}>
            {busy === 'sync' ? '…' : '⟳ Sync'}
          </button>
          {remote.branch && remote.branch !== 'HEAD' && (
            <button type="button" className={'ide-mini-action' + (prOpen ? ' accent' : '')} disabled={!!busy} title="Create a pull request with a generated title and description" onClick={() => setPrOpen((v) => !v)}>⇄ PR</button>
          )}
          <span className="ide-git-remote" title={remote.origin.url}>{remote.origin.url.replace(/^https:\/\/|^git@|\.git$/g, '').replace(':', '/')}</span>
        </div>
      ) : remote ? (
        <div className="ide-git-sync publish">
          {apiAccts.length ? (
            <>
              <button type="button" className="ide-primary-btn" disabled={!!busy} onClick={() => remoteOp('publish', () => window.autobot.gitPublish({ cwd, host: pubHost || apiAccts[0].host, isPrivate: pubPrivate }))}>{busy === 'publish' ? 'Publishing…' : 'Publish to'}</button>
              <select className="ide-git-select" value={pubHost || apiAccts[0].host} onChange={(e) => setPubHost(e.target.value)} title="Where to create the repository">
                {apiAccts.map((a) => <option key={a.host} value={a.host}>{a.host}{a.login ? ' (@' + a.login + ')' : ''}</option>)}
              </select>
              <label className="ide-git-private"><input type="checkbox" checked={pubPrivate} onChange={(e) => setPubPrivate(e.target.checked)} /> Private</label>
            </>
          ) : (
            <button type="button" className="ide-mini-action" onClick={() => setShowAccount(true)}>Sign in to GitHub, GitLab or your git host to publish this repository</button>
          )}
        </div>
      ) : null}

      {prOpen && remote && remote.origin && (
        <PrComposer cwd={cwd} provider={provider} orchestrator={orchestrator} remote={remote} onNotify={onNotify} onDone={(r) => { setPrOpen(false); if (r) loadMeta(); }} />
      )}

      {showBranchAdd && (
        <div className="ide-inline-prompt">
          <input aria-label="New branch name"
            autoFocus
            value={newBranch}
            placeholder="new-branch-name"
            onChange={(e) => setNewBranch(e.target.value)}
            onKeyDown={(e) => {
              if (isComposingEvent(e)) return;
              if (e.key === 'Enter' && newBranch.trim()) switchBranch(newBranch.trim(), true);
              if (e.key === 'Escape') setShowBranchAdd(false);
            }}
          />
          <button type="button" onClick={() => newBranch.trim() && switchBranch(newBranch.trim(), true)}>Create</button>
        </div>
      )}

      <div className="ide-git-commit-box">
        <textarea aria-label="Commit message…"
          rows={2}
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          placeholder="Commit message…"
        />
        <div className="ide-git-commit-actions">
          <button type="button" className="ide-mini-action scm-sparkle" onClick={genCommitMsg} disabled={!!busy || staged.length === 0} title={staged.length ? 'Generate a Conventional Commit message from the staged diff' : 'Stage changes to generate a commit message'}>
            {busy === 'ai' ? '…' : '✨'}
          </button>
          <button
            type="button"
            className="ide-primary-btn"
            disabled={!!busy || !commitMsg.trim() || (staged.length === 0 && !scmConflicts.operation) || scmConflicts.conflicts.length > 0}
            title={scmConflicts.conflicts.length ? 'Resolve the merge conflicts first' : undefined}
            onClick={commit}
          >
            Commit ({staged.length})
          </button>
        </div>
      </div>

      <div className="ide-tree-scroll">
        <MergeChangesSection
          cwd={cwd}
          conflicts={scmConflicts.conflicts}
          operation={scmConflicts.operation}
          onOpen={openConflict}
          onResolved={() => { scmConflicts.refresh(); onRefreshGit && onRefreshGit(); }}
          onNotify={onNotify}
        />
        <div className="ide-git-section-head">
          <span>Staged Changes ({staged.length})</span>
          {staged.length > 0 && (
            <button type="button" className="ide-mini-action" onClick={() => unstage(staged.map((f) => f.relPath))}>− All</button>
          )}
        </div>
        {staged.map((f) => (
          <div key={'st:' + f.relPath} className="ide-git-row" role="button" tabIndex={0} onKeyDown={onActivateKey(() => openChange(f, 'staged'))} onClick={() => openChange(f, 'staged')}>
            <span className="ide-git-file" title={f.relPath}>{f.relPath}</span>
            <span className={'ide-git-badge ' + (f.status || 'm').toLowerCase()}>{f.status || 'M'}</span>
            <button type="button" className="ide-row-act" title="Unstage" aria-label="Unstage" onClick={(e) => { e.stopPropagation(); unstage([f.relPath]); }}>−</button>
          </div>
        ))}

        <div className="ide-git-section-head">
          <span>Changes ({unstaged.length})</span>
          {unstaged.length > 0 && (
            <button type="button" className="ide-mini-action" onClick={() => stage(unstaged.map((f) => f.relPath))}>+ All</button>
          )}
        </div>
        {unstaged.map((f) => (
          <div key={'un:' + f.relPath} className="ide-git-row" role="button" tabIndex={0} onKeyDown={onActivateKey(() => openChange(f, 'working'))} onClick={() => openChange(f, 'working')}>
            <span className="ide-git-file" title={f.relPath}>{f.relPath}</span>
            <span className={'ide-git-badge ' + (f.status || 'm').toLowerCase()}>{f.status || 'M'}</span>
            <button type="button" className="ide-row-act" title="Discard" aria-label="Discard" onClick={(e) => { e.stopPropagation(); discard(f); }}>↺</button>
            <button type="button" className="ide-row-act" title="Stage" aria-label="Stage" onClick={(e) => { e.stopPropagation(); stage([f.relPath]); }}>+</button>
          </div>
        ))}
        {staged.length === 0 && unstaged.length === 0 && (
          <EmptyState compact icon="GitBranch" title="No changes" body="Edits you or the agent make in this folder show up here." actionLabel={onRefreshGit ? 'Refresh' : ''} onAction={onRefreshGit} />
        )}
      </div>
    </div>
  );
}
