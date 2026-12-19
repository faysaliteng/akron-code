import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GitAccountsPanel, useGitAccounts } from '../components/GitAccounts.jsx';
import { isComposingEvent } from '../utils/imeGuard.js';

// Clone Repository (Explorer, Source Control): paste any git URL (GitHub,
// GitLab, Gitea, self-hosted…) or owner/repo, or pick one of your repositories, choose where it goes,
// and the clone opens in the IDE.

export function CloneDialog({ open, onClose, onCloned, Icon }) {
  const st = useGitAccounts();
  const signedIn = Boolean(st && (st.accounts || []).some((a) => a.hasApi));
  const [url, setUrl] = useState('');
  const [parent, setParent] = useState('');
  const [repos, setRepos] = useState([]);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const running = useRef(false); // synchronous guard: a second click or Enter never starts a second clone

  useEffect(() => {
    if (!open || !signedIn || !window.autobot || !window.autobot.gitRepos) return;
    window.autobot.gitRepos().then((r) => setRepos((r && r.repos) || [])).catch(() => {});
  }, [open, signedIn, st]); // eslint-disable-line react-hooks/exhaustive-deps

  // A fresh dialog never shows an old run's error.
  useEffect(() => { if (open && !running.current) setErr(''); }, [open]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return repos.filter((r) => !q || (r.host + '/' + r.fullName).toLowerCase().includes(q)).slice(0, 60);
  }, [repos, filter]);

  if (!open) return null;

  const pickParent = async () => {
    const d = window.autobot && window.autobot.pickFolder ? await window.autobot.pickFolder() : '';
    if (d) setParent(d);
  };
  const clone = async (u) => {
    const target = String(u || url).trim();
    if (!target || busy || running.current) return;
    running.current = true;
    setBusy(true); setErr('');
    let r;
    try { r = await window.autobot.gitClone({ url: target, parentDir: parent || undefined }); }
    catch (e) { r = { ok: false, error: (e && e.message) || 'Clone failed.' }; }
    finally { running.current = false; setBusy(false); }
    if (r && r.ok) {
      setUrl('');
      // The IDE may already show this path (re-clone into a folder that was deleted):
      // tell it the folder was replaced so the tree, git state and terminals reload.
      try { window.dispatchEvent(new CustomEvent('akron:workspace-replaced', { detail: { dir: r.path } })); } catch (_) {}
      onCloned && onCloned(r.path);
      onClose && onClose();
    }
    else setErr((r && r.error) || 'Clone failed.');
  };

  return (
    <div className="ide-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="ide-modal clone-dialog" role="dialog" aria-modal="true" aria-label="Clone Repository">
        <div className="clone-head">
          <b>Clone Repository</b>
          <button type="button" className="ide-icon-btn" title="Close" onClick={onClose} disabled={busy}>{Icon ? <Icon name="X" size={13} /> : '×'}</button>
        </div>
        <div className="clone-row">
          <input aria-label="Repository URL or path" autoFocus value={url} placeholder="https://host/owner/repo.git, git@host:owner/repo, owner/repo (GitHub) or a local path" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (isComposingEvent(e)) return; if (e.key === 'Enter') clone(); if (e.key === 'Escape' && !busy) onClose(); }} spellCheck={false} />
          <button type="button" className="ide-primary-btn" disabled={!url.trim() || busy} onClick={() => clone()}>{busy ? 'Cloning…' : 'Clone'}</button>
        </div>
        <div className="clone-dest">
          <span className="muted">Into</span>
          <code title={parent || '~/Akron Bot'}>{parent || '~/Akron Bot'}</code>
          <button type="button" className="ide-mini-action" onClick={pickParent} disabled={busy}>Change…</button>
        </div>
        {err && <div className="clone-err">{err}</div>}
        {signedIn ? (
          <>
            <input aria-label="Filter your repositories" className="clone-filter" value={filter} placeholder={`Your repositories (${repos.length})`} onChange={(e) => setFilter(e.target.value)} />
            <div className="clone-list">
              {shown.map((r) => (
                <button key={r.host + "/" + r.fullName} type="button" className="clone-item" disabled={busy} onClick={() => clone(r.url)} title={r.description || r.fullName}>
                  <span>{r.fullName}</span>
                  <span className="clone-host">{r.host}</span>
                  {r.private && <span className="clone-badge">private</span>}
                </button>
              ))}
              {!shown.length && <div className="muted clone-empty">{repos.length ? 'No match.' : 'Loading…'}</div>}
            </div>
          </>
        ) : (
          <div className="clone-signin"><div className="muted">Public repositories clone without signing in. Sign in to GitHub, GitLab or your git host to pick from your repositories and clone private ones.</div><GitAccountsPanel compact /></div>
        )}
      </div>
    </div>
  );
}
