import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Icon } from '../Icon.jsx';
import { fmtNumber } from '../../utils/intl.js';
import { tr } from '../../utils/r1-i18n.js';
import { createRequestSeq, agentsMdKey, agentsMdDraft } from '../../utils/r1-hunt59.js';

export function AgentsMdSection({ cwd, setNotice }) {
  const [scope, setScope] = useState('global');
  const [state, setState] = useState(null);
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  // Hunt 59 (r1, item 8): unsaved text is kept per file (global, and each workspace's), so switching
  // Global/Workspace or project and back brings the edit back instead of throwing it away. `slot` is
  // the file the editor shows now; a stale read (an earlier folder) is dropped.
  const stash = useRef(new Map());
  const slot = useRef(agentsMdKey(scope, cwd));
  const seqRef = useRef(null);
  if (!seqRef.current) seqRef.current = createRequestSeq();

  const applyLoaded = useCallback((res, activeScope, forCwd) => {
    if (!res || !res.ok) return;
    setState(res);
    const nextText = activeScope === 'project'
      ? (res.projectExists ? res.projectContent : res.defaultContent || '')
      : (res.globalContent || res.defaultContent || '');
    const key = agentsMdKey(activeScope, forCwd);
    const shown = agentsMdDraft(stash.current, key, nextText);
    slot.current = key;
    setDraft(shown.text);
    setDirty(shown.dirty);
  }, []);

  const load = useCallback(async (targetScope = scope) => {
    if (!window.autobot || !window.autobot.agentsMdGet) return;
    const req = seqRef.current.next();
    const forCwd = cwd || '';
    setBusy(true);
    try {
      const res = await window.autobot.agentsMdGet(forCwd);
      if (seqRef.current.isCurrent(req)) applyLoaded(res, targetScope, forCwd);
    } catch (_) {
    } finally {
      if (seqRef.current.isCurrent(req)) setBusy(false);
    }
  }, [cwd, scope, applyLoaded]);

  useEffect(() => {
    load(scope);
  }, [cwd]); // eslint-disable-line react-hooks/exhaustive-deps

  const switchScope = (nextScope) => {
    if (nextScope === scope) return;
    setScope(nextScope);
    setStatusMsg('');
    if (state) applyLoaded(state, nextScope, cwd || '');
    else load(nextScope);
  };

  // "Reload from Disk" is the one place an unsaved edit is thrown away on purpose: ask first.
  const reloadFromDisk = () => {
    if (dirty && typeof window.confirm === 'function' && !window.confirm(tr('Discard your unsaved changes and reload AGENTS.md from disk?'))) return;
    stash.current.delete(slot.current);
    load(scope);
  };

  const handleSave = async () => {
    if (!window.autobot || !window.autobot.agentsMdSave) return;
    setBusy(true);
    setStatusMsg('');
    try {
      const res = await window.autobot.agentsMdSave({ scope, cwd: cwd || '', content: draft });
      if (res && res.ok) {
        stash.current.delete(agentsMdKey(scope, cwd || ''));
        applyLoaded(res, scope, cwd || '');
        const msg = `Saved ${scope === 'project' ? 'workspace' : 'global'} AGENTS.md`;
        setStatusMsg(msg);
        if (setNotice) setNotice(msg);
      } else {
        setStatusMsg((res && res.error) || 'Failed to save AGENTS.md');
      }
    } catch (e) {
      setStatusMsg((e && e.message) || 'Failed to save AGENTS.md');
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    if (!window.autobot || !window.autobot.agentsMdReset) return;
    // Hunt 59 (r1): Reset overwrites the file with the built-in template, so it asks first.
    if (typeof window.confirm === 'function' && !window.confirm(tr(scope === 'project' ? 'Replace this workspace AGENTS.md with the built-in template? Your current text is lost.' : 'Replace the global AGENTS.md with the built-in template? Your current text is lost.'))) return;
    setBusy(true);
    setStatusMsg('');
    try {
      const res = await window.autobot.agentsMdReset({ scope, cwd: cwd || '' });
      if (res && res.ok) {
        stash.current.delete(agentsMdKey(scope, cwd || ''));
        applyLoaded(res, scope, cwd || '');
        const msg = `Reset ${scope === 'project' ? 'workspace' : 'global'} AGENTS.md to default`;
        setStatusMsg(msg);
        if (setNotice) setNotice(msg);
      } else {
        setStatusMsg((res && res.error) || 'Failed to reset AGENTS.md');
      }
    } catch (e) {
      setStatusMsg((e && e.message) || 'Failed to reset AGENTS.md');
    } finally {
      setBusy(false);
    }
  };

  const activePath = scope === 'project'
    ? (state && state.projectPath ? state.projectPath : (cwd ? `${cwd}/AGENTS.md` : 'No workspace open'))
    : (state && state.globalPath ? state.globalPath : '~/.autobot/AGENTS.md');
  // A final newline ends the last line; it does not start another ("3 lines" for a 2-line file, 46e round 17).
  const linesCount = draft ? draft.replace(/\r?\n$/, '').split(/\r?\n/).length : 0;
  const approxTokens = Math.ceil((draft || '').length / 4);

  return (
    <div className="settings-card" data-testid="agents-md-section">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }}><Icon name="File" size={14} /> Standing Agent Instructions (<code>AGENTS.md</code>)</h3>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className={'btn-mini' + (scope === 'global' ? ' primary' : '')}
            data-testid="agents-md-scope-global"
            onClick={() => switchScope('global')}
          >
            Global (All Sessions)
          </button>
          <button
            type="button"
            className={'btn-mini' + (scope === 'project' ? ' primary' : '')}
            data-testid="agents-md-scope-project"
            disabled={!cwd}
            title={cwd ? `Edit ${cwd}/AGENTS.md` : 'Open a workspace folder first'}
            onClick={() => switchScope('project')}
          >
            Workspace
          </button>
        </div>
      </div>

      <p className="muted" style={{ marginTop: 6 }}>
        Automatically injected into agent system context every session alongside <code>CLAUDE.md</code>. Edit your default standing rules below or restore the built-in template at any time.
      </p>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6, fontSize: 11.5 }}>
        <code style={{ opacity: 0.85, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={activePath}>{activePath}</code>
        <span className="muted" style={{ margin: 0, flexShrink: 0 }}>
          {linesCount} lines · ~{fmtNumber(approxTokens)} tokens{dirty ? ' · unsaved' : ''}
        </span>
      </div>

      <textarea aria-label="AGENTS.md"
        data-testid="agents-md-textarea"
        rows={16}
        value={draft}
        onChange={(e) => { const v = e.target.value; setDraft(v); setDirty(true); setStatusMsg(''); stash.current.set(slot.current, v); }}
        spellCheck={false}
        style={{
          width: '100%',
          fontFamily: 'var(--mono)',
          fontSize: 12,
          lineHeight: 1.5,
          padding: 10,
          background: 'var(--bg-000)',
          color: 'var(--text-000)',
          border: '1px solid var(--border-strong)',
          borderRadius: 8,
          resize: 'vertical',
        }}
      />

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            data-testid="agents-md-save-btn"
            className="btn-mini primary"
            disabled={busy || (scope === 'project' && !cwd)}
            onClick={handleSave}
          >
            <Icon name="Check" size={12} /> {busy ? 'Saving…' : 'Save AGENTS.md'}
          </button>
          <button
            type="button"
            data-testid="agents-md-reset-btn"
            className="btn-mini"
            disabled={busy || (scope === 'project' && !cwd)}
            onClick={handleReset}
          >
            <Icon name="Refresh" size={12} /> Reset to Default
          </button>
          <button
            type="button"
            className="btn-mini"
            disabled={busy}
            onClick={reloadFromDisk}
          >
            Reload from Disk
          </button>
        </div>
        {statusMsg && <span className="muted" style={{ margin: 0, color: 'var(--ok-ink, #10b981)' }}>{statusMsg}</span>}
      </div>
    </div>
  );
}
