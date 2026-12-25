import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Icon } from '../Icon.jsx';
import { fmtNumber } from '../../utils/intl.js';

// One shared empty list: a fresh `[]` default on every render gave loadBudget a new identity each
// time and re-ran the scan on every keystroke in the instructions box (hunt 57 item 5).
const NONE = [];
const SCAN_DEBOUNCE_MS = 400;

export function ProjectSettingsPanel({ cwd, projects = NONE, setProjects, activeProject, setActiveProject, skills = NONE, mcpServers = NONE, setNotice }) {
  const [budget, setBudget] = useState(null);
  const [busy, setBusy] = useState(false);
  const seqRef = useRef(0); // only the newest scan's result is shown; older ones that land later are ignored
  const firstRef = useRef(true);
  useEffect(() => () => { seqRef.current += 1; }, []); // a scan that ends after unmount sets nothing

  const loadBudget = useCallback(async () => {
    const seq = ++seqRef.current;
    const current = () => seq === seqRef.current;
    setBusy(true);
    try {
      if (window.autobot && window.autobot.tokenBudget) {
        const res = await window.autobot.tokenBudget({
          cwd,
          projectRules: (Array.isArray(projects) ? projects : []).map((p) => ({
            id: p.id,
            name: p.name,
            content: p.instructions || '',
            pinned: p.id === activeProject,
          })),
          skills,
          mcpTools: mcpServers.map((s) => ({ name: s.name || s.id, server: s.name || s.id, description: s.command || s.url || '' })),
        });
        if (current()) setBudget(res);
      }
    } catch (_) {
    } finally {
      if (current()) setBusy(false);
    }
  }, [cwd, projects, activeProject, skills, mcpServers]);

  // The first scan runs at once; later ones (every keystroke in the instructions changes `projects`) wait
  // until typing pauses.
  useEffect(() => {
    const wait = firstRef.current ? 0 : SCAN_DEBOUNCE_MS;
    firstRef.current = false;
    const t = setTimeout(loadBudget, wait);
    return () => clearTimeout(t);
  }, [loadBudget]);

  const currentProj = (projects || []).find((p) => p.id === activeProject) || null;
  const globalPct = budget && budget.capTokens ? Math.min(100, Math.round((budget.globalTokens / budget.capTokens) * 100)) : 0;
  const projPct = budget && budget.capTokens ? Math.min(100 - globalPct, Math.round((budget.projectTokens / budget.capTokens) * 100)) : 0;

  return (
    <div className="settings-card" data-testid="project-settings-panel">
      <div className="settings-card-head" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <h3 style={{ margin: 0 }}><Icon name="Folder" size={14} /> Project Workspace &amp; 20,000-Token Customizations Budget</h3>
        <button type="button" className="btn-mini" disabled={busy} onClick={loadBudget}>
          <Icon name="Refresh" size={12} /> {busy ? 'Analyzing…' : 'Recalculate'}
        </button>
      </div>

      <p className="muted" style={{ marginTop: 6 }}>
        Active directory: <code>{cwd || '(not selected)'}</code>
        {currentProj ? <> · Active profile: <strong>{currentProj.name}</strong></> : null}
      </p>

      {budget && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginTop: 8 }}>
            <span>
              <strong>{fmtNumber(budget.activeTokens || 0)}</strong> / {fmtNumber(budget.capTokens || 20000)} active tokens
              {Number(budget.demotedCount || 0) > 0 && (
                <span className="token-badge-demoted" style={{ marginLeft: 8 }}>
                  {budget.demotedCount} auto-demoted to @path
                </span>
              )}
            </span>
            <span className="muted" style={{ margin: 0 }}>
              Global: {fmtNumber(budget.globalTokens || 0)} · Project: {fmtNumber(budget.projectTokens || 0)}
            </span>
          </div>

          <div className="token-budget-bar" title={`Global ${globalPct}% · Project ${projPct}%`}>
            <div className="token-budget-seg global" style={{ width: `${globalPct}%` }} />
            <div className="token-budget-seg project" style={{ width: `${projPct}%` }} />
          </div>

          <div className="ct-list" style={{ marginTop: 10 }}>
            {(budget.items || []).map((it) => (
              <div key={it.id} className="ct-row">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span className={'token-badge-scope ' + (it.scope === 'Global' ? 'global' : 'project')}>{it.scope}</span>
                  <span style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }} title={it.name}>{it.name}</span>
                  {/* The name comes first; the badge says "loaded by path" and keeps the full path for the hover
                      (hand test 3 Dec 00:34: the whole path in the badge squeezed every name to "a."). */}
                  {it.demoted && <span className="token-badge-demoted" title={`Loaded only when needed, from ${it.mentionRef}`}>by path</span>}
                </div>
                <span className="muted" style={{ margin: 0, flexShrink: 0 }}>
                  {fmtNumber(it.tokens || 0)} tok{it.demoted ? ' (16 active)' : ''}
                </span>
              </div>
            ))}
            {(!budget.items || budget.items.length === 0) && (
              <div className="muted" style={{ margin: 4 }}>No active customization rules, skills, or MCP schemas yet.</div>
            )}
          </div>
        </div>
      )}

      {currentProj && setProjects && (
        <div style={{ marginTop: 12 }}>
          <label>
            Project Instructions (<code>{currentProj.name}</code>)
            <textarea
              rows={3}
              value={currentProj.instructions || ''}
              onChange={(e) => {
                const val = e.target.value;
                setProjects((list) => (list || []).map((p) => (p.id === currentProj.id ? { ...p, instructions: val } : p)));
              }}
              style={{ width: '100%', marginTop: 5, fontFamily: 'var(--mono)', fontSize: 12, padding: 8, background: 'var(--bg-000)', color: 'var(--text-000)', border: '1px solid var(--border-strong)', borderRadius: 8 }}
            />
          </label>
          {setNotice && (
            <button type="button" className="btn-mini primary" style={{ marginTop: 6 }} onClick={() => setNotice(`Saved instructions for ${currentProj.name}`)}>
              Save Project Profile
            </button>
          )}
        </div>
      )}
    </div>
  );
}
