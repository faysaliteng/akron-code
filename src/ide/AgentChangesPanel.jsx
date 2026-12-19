import React, { useMemo, useState } from 'react';
import { onActivateKey } from '../utils/a11y.js';
import { changeItems, ipcOk } from '../utils/r2-guards.js';
import { tf } from '../i18n-dom.js';

export function AgentChangesPanel({
  cwd,
  gitStatus,
  tabs = [],
  onOpenDiff,
  onSaveTab,
  onReloadFile,
  onRefreshGit,
  onNotify,
  Icon,
}) {
  const [busy, setBusy] = useState(false);

  // Keyed by the absolute path; see changeItems (hunt 59).
  const items = useMemo(() => changeItems(cwd, gitStatus, tabs), [cwd, gitStatus, tabs]);
  const say = (m) => { if (onNotify) onNotify(m); };
  const errText = (e) => (e && e.message) || String(e);

  // git runs at the repo root, so every git call gets absolute paths (relPath may be workspace-relative).
  const keepFile = async (it) => {
    setBusy(true);
    try {
      if (it.dirty && onSaveTab) await onSaveTab(it.path);
      if (gitStatus?.isRepo && window.autobot?.ideGitStage) {
        ipcOk(await window.autobot.ideGitStage({ cwd, files: [it.path] }));
      }
    } catch (e) {
      say(tf('Could not keep {name}: {error}', { name: it.relPath, error: errText(e) }));
    } finally {
      onRefreshGit && onRefreshGit();
      setBusy(false);
    }
  };

  // Hunt 59: the list is every uncommitted change in the folder, not only the agent's, so a discard of a
  // tracked file asks first too (it used to run at once and could throw away the user's own edits).
  const undoFile = async (it) => {
    const ask = it.untracked
      ? tf('Move {name} to the Trash?', { name: it.relPath })
      : tf('Discard the changes to {name}? This may include edits you made yourself.', { name: it.relPath });
    if (!window.confirm(ask)) return;
    setBusy(true);
    try {
      if (it.untracked && window.autobot?.ideDeleteEntry) {
        ipcOk(await window.autobot.ideDeleteEntry({ path: it.path }));
      } else if (gitStatus?.isRepo && window.autobot?.ideGitDiscard) {
        if (it.staged && window.autobot?.ideGitUnstage) {
          ipcOk(await window.autobot.ideGitUnstage({ cwd, files: [it.path] }));
        }
        ipcOk(await window.autobot.ideGitDiscard({ cwd, files: [it.path] }));
      }
      if (onReloadFile) await onReloadFile(it.path);
      say(tf('Reverted {name}', { name: it.relPath }));
    } catch (e) {
      say(tf('Could not undo {name}: {error}', { name: it.relPath, error: errText(e) }));
    } finally {
      onRefreshGit && onRefreshGit();
      setBusy(false);
    }
  };

  const keepAll = async () => {
    if (!items.length) return;
    setBusy(true);
    try {
      for (const t of tabs) {
        if (t.dirty && onSaveTab) await onSaveTab(t.path);
      }
      if (gitStatus?.isRepo && window.autobot?.ideGitStage) {
        ipcOk(await window.autobot.ideGitStage({ cwd, files: items.map((i) => i.path) }));
      }
      say(tf('Kept and staged {count} files.', { count: items.length }));
    } catch (e) {
      say(tf('Could not keep the changes: {error}', { error: errText(e) }));
    } finally {
      onRefreshGit && onRefreshGit();
      setBusy(false);
    }
  };

  const undoAll = async () => {
    if (!items.length) return;
    const untracked = items.filter((i) => i.untracked);
    const tracked = items.filter((i) => !i.untracked).map((i) => i.path);
    const ask = tf('Undo all {count} changed files? Changes to {tracked} tracked files are discarded and {untracked} new files move to the Trash. This may include edits you made yourself, not only the agent\'s.', { count: items.length, tracked: tracked.length, untracked: untracked.length });
    if (!window.confirm(ask)) return;
    setBusy(true);
    const failed = [];
    try {
      if (gitStatus?.isRepo && tracked.length) {
        if (window.autobot?.ideGitUnstage) ipcOk(await window.autobot.ideGitUnstage({ cwd, files: tracked }));
        if (window.autobot?.ideGitDiscard) ipcOk(await window.autobot.ideGitDiscard({ cwd, files: tracked }));
      }
      for (const u of untracked) {
        try { ipcOk(await window.autobot?.ideDeleteEntry?.({ path: u.path })); } catch (e) { failed.push(`${u.relPath}: ${errText(e)}`); }
      }
      for (const it of items) {
        if (onReloadFile) { try { await onReloadFile(it.path); } catch (_) {} }
      }
      if (failed.length) throw new Error(failed.join('; '));
      say(tf('Undid {count} file changes.', { count: items.length }));
    } catch (e) {
      say(tf('Could not undo the changes: {error}', { error: errText(e) }));
    } finally {
      onRefreshGit && onRefreshGit();
      setBusy(false);
    }
  };

  return (
    <div className="ide-panel ide-changes-panel">
      <div className="ide-panel-head">
        <span className="ide-panel-title">Agent Changes ({items.length})</span>
        <div className="ide-panel-actions">
          <button type="button" className="ide-icon-btn" title="Refresh Changes" onClick={onRefreshGit} disabled={busy}>
            <Icon name="Refresh" size={13} />
          </button>
        </div>
      </div>

      {items.length > 0 && (
        <div className="ide-changes-bulk">
          <button type="button" className="ide-primary-btn" onClick={keepAll} disabled={busy}>
            Keep All
          </button>
          <button type="button" className="ide-mini-action" onClick={undoAll} disabled={busy}>
            Undo All
          </button>
        </div>
      )}

      <div className="ide-tree-scroll">
        {items.length === 0 ? (
          <div className="ide-empty-note">No pending workspace or agent file changes.</div>
        ) : items.map((it) => (
          <div key={it.path} className="ide-change-row" role="button" tabIndex={0} onKeyDown={onActivateKey(() => onOpenDiff && onOpenDiff(it.path, it.relPath))} onClick={() => onOpenDiff && onOpenDiff(it.path, it.relPath)}>
            <span className={'ide-git-badge ' + (it.status || 'm').toLowerCase()}>{it.status}</span>
            <span className="ide-change-name" title={it.relPath}>{it.relPath}{it.dirty ? ' ●' : ''}</span>
            <div className="ide-change-btns" onClick={(e) => e.stopPropagation()}>
              <button type="button" className="ide-mini-action" title="Accept / Keep file" onClick={() => keepFile(it)} disabled={busy}>Keep</button>
              <button type="button" className="ide-mini-action" title="Undo / Discard file" onClick={() => undoFile(it)} disabled={busy}>Undo</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
