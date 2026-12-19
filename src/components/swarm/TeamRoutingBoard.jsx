import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fmtTokens, fmtCost } from '../../utils/appHelpers.jsx';
import './teamRouting.css';
import { onActivateKey } from '../../utils/a11y.js';
import { isComposingEvent } from '../../utils/imeGuard.js';

const STATUS_LABEL = { pending: 'queued', running: 'running', done: 'done', error: 'failed', stopped: 'stopped', killed: 'killed', paused: 'stopped by you' };

// Akron's own check of a worker before it was marked done (electron/swarm-verify.js).
function VerifyChip({ verify }) {
  if (!verify || verify.ran === false) return null;
  if (verify.fixing) return <div className="tr-chip warn" title={verify.summary || ''}>checks failed · fixing</div>;
  if (verify.ok) return <div className="tr-chip ok" title={verify.summary || ''}>checks passed{verify.fixRound ? ' after a fix' : ''}</div>;
  return <div className="tr-chip bad" title={verify.summary || ''}>done with failed checks</div>;
}

// Saved swarms that stopped before they finished (electron/swarm-state.js): resume or forget.
function SavedRuns({ saved, busy, onResume, onDiscard }) {
  // A resume sent to the swarm's chat waits in that chat's queue until the chat is free (electron/swarm-resume.js).
  const list = (saved || []).filter((r) => r.resumable || r.queued);
  if (!list.length) return null;
  return (
    <div className="tr-saved" data-testid="team-routing-saved">
      <div className="tr-saved-head">Stopped swarms you can resume</div>
      {list.slice(0, 6).map((r) => (
        <div key={r.id} className="tr-saved-row">
          <div className="tr-saved-goal" title={r.goal}>
            <b>{r.goal ? r.goal.slice(0, 80) : r.id}</b>
            <span className="muted"> · {r.unfinished.length} of {r.tasks} unfinished{r.savedAt ? ' · ' + new Date(r.savedAt).toLocaleString() : ''}</span>
          </div>
          {r.queued
            ? <span className="tr-chip" title="The resume runs as this swarm's chat's next turn, with that chat's model and tools">waiting in its chat</span>
            : <button type="button" className="btn-mini" disabled={busy === r.id} onClick={() => onResume(r.id)} title="Continue this swarm from its saved plan: finished work is kept, unfinished workers continue">Resume</button>}
          <button type="button" className="btn-mini" disabled={busy === r.id} onClick={() => onDiscard(r)} title="Forget this saved swarm and remove the worktrees it kept">Forget</button>
        </div>
      ))}
    </div>
  );
}

function OverrideCell({ task, models, onSet }) {
  const [val, setVal] = useState(task.override || '');
  useEffect(() => { setVal(task.override || ''); }, [task.override]);
  const listId = 'tr-models-' + task.key;
  const dirty = (val || '') !== (task.override || '');
  return (
    <div className="tr-override">
      <input
        list={listId}
        value={val}
        placeholder="auto"
        title="Model override for this subtask — used on its retry and the next swarm that plans it"
        onChange={(e) => setVal(e.target.value)}
        onKeyDown={(e) => { if (isComposingEvent(e)) return; if (e.key === 'Enter') onSet(task.key, val.trim()); }}
      />
      <datalist id={listId}>{models.map((m) => <option key={m} value={m} />)}</datalist>
      {dirty && <button type="button" className="btn-mini" onClick={() => onSet(task.key, val.trim())}>Set</button>}
      {!dirty && task.override && <button type="button" className="btn-mini" onClick={() => onSet(task.key, '')} title="Clear override">Clear</button>}
    </div>
  );
}

export function TeamRoutingBoard({ Icon }) {
  const api = typeof window !== 'undefined' && window.autobot ? window.autobot.swarmRouting : null;
  const [state, setState] = useState({ runs: [], overrides: [] });
  const [selected, setSelected] = useState(null);
  const [open, setOpen] = useState(true);
  const [saved, setSaved] = useState([]);
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const pending = useRef(null);
  const canControl = Boolean(api && typeof api.control === 'function');

  const refreshSaved = useCallback(async () => {
    if (!canControl) return;
    try {
      const res = await api.control('list');
      if (res && Array.isArray(res.runs)) setSaved(res.runs);
    } catch (_) {}
  }, [api, canControl]);

  const act = useCallback(async (action, payload, key) => {
    if (!canControl) return;
    setBusy(key || action);
    try {
      const res = await api.control(action, payload);
      setNote(res && (res.text || res.error) ? String(res.text || res.error) : '');
    } catch (e) {
      setNote(String((e && e.message) || e));
    } finally {
      setBusy('');
      refreshSaved();
    }
  }, [api, canControl, refreshSaved]);

  const refresh = useCallback(async () => {
    if (!api) return;
    try {
      const res = await api.state();
      if (res && Array.isArray(res.runs)) setState({ runs: res.runs, overrides: res.overrides || [] });
    } catch (_) {}
  }, [api]);

  useEffect(() => {
    if (!api) return undefined;
    refresh();
    refreshSaved();
    const off = typeof api.onUpdate === 'function'
      ? api.onUpdate((batch) => {
        // A run that started or ended changes what can be resumed.
        if (Array.isArray(batch) && batch.some((u) => u && u.type === 'run')) refreshSaved();
        if (pending.current) return;
        pending.current = setTimeout(() => { pending.current = null; refresh(); }, 150);
      })
      : null;
    return () => {
      if (off) off();
      if (pending.current) { clearTimeout(pending.current); pending.current = null; }
    };
  }, [api, refresh]);

  const run = useMemo(() => {
    const runs = state.runs || [];
    return runs.find((r) => r.id === selected) || runs[0] || null;
  }, [state, selected]);
  const models = useMemo(() => [...new Set(((run && run.roster) || []).map((r) => r.model).filter(Boolean))], [run]);

  const setOverride = useCallback(async (key, model) => {
    if (!api) return;
    try { await api.setOverride(key, model); } catch (_) {}
    refresh();
  }, [api, refresh]);

  if (!api) return null;
  const I = Icon || (() => null);
  const runningCount = run ? run.tasks.filter((t) => t.status === 'running').length : 0;
  const stateIdOf = (r) => (r && (r.resumeOf || r.id)) || '';
  const savedFor = run ? saved.find((x) => x.id === stateIdOf(run)) : null;
  const runLive = !!(run && run.status === 'running');
  const stopWorker = (t) => act('stop', { runId: run.id, stateId: stateIdOf(run), taskId: t.id }, 't:' + t.id);
  const resumeWorker = (t) => act('resume', { runId: run.id, stateId: stateIdOf(run), taskId: t.id }, 't:' + t.id);
  const resumeRun = (id) => act('resume-run', { stateId: id }, id);
  const discardRun = (r) => {
    const ok = typeof window === 'undefined' || !window.confirm
      || window.confirm(`Forget the saved swarm "${(r.goal || r.id).slice(0, 80)}"? The worktrees and branches its unfinished workers kept are deleted; this cannot be undone.`);
    if (ok) act('discard', { stateId: r.id }, r.id);
  };

  return (
    <section className="tr-board" data-testid="team-routing-board">
      <div className="tr-head" role="button" tabIndex={0} aria-expanded={open} onKeyDown={onActivateKey(() => setOpen((v) => !v))} onClick={() => setOpen((v) => !v)}>
        <I name="Users" size={14} />
        <h3>Team &amp; Routing</h3>
        {run && <span className="tr-chip">{run.status}{runningCount ? ` · ${runningCount} running` : ''}</span>}
        {run && run.reroutes.length > 0 && <span className="tr-chip warn">{run.reroutes.length} re-route{run.reroutes.length === 1 ? '' : 's'}</span>}
        <span className="tr-spacer" />
        {run && <span className="muted tr-num">{fmtTokens(run.totals.tokens)} tok · {fmtCost(run.totals.costUsd)}</span>}
        <I name={open ? 'CaretDown' : 'CaretRight'} size={12} />
      </div>
      {open && (
        <div className="tr-body">
          <SavedRuns saved={saved.filter((x) => !run || x.id !== stateIdOf(run))} busy={busy} onResume={resumeRun} onDiscard={discardRun} />
          {!run ? (
            <div className="tr-empty">No swarm has run in this app session yet. When one does, every subtask shows its tier, model, live tokens and cost here, and you can pin a model per subtask.</div>
          ) : (
            <>
              {state.runs.length > 1 && (
                <div className="tr-runs">
                  {state.runs.map((r) => (
                    <button key={r.id} type="button" className={'mc-filter-pill' + (run.id === r.id ? ' on' : '')} onClick={(e) => { e.stopPropagation(); setSelected(r.id); }} title={r.goal}>
                      {r.goal ? r.goal.slice(0, 32) : r.id} · {r.status}
                    </button>
                  ))}
                </div>
              )}
              <div className="tr-run-meta">
                <span>Goal: <b>{run.goal || '—'}</b></span>
                <span>Supervisor: <b className="tr-model">{run.supervisor || '—'}</b></span>
                <span>{run.tasks.length} subtask{run.tasks.length === 1 ? '' : 's'}</span>
                {run.resumeOf && <span className="tr-chip">resumed</span>}
                {!runLive && savedFor && savedFor.resumable && canControl && (
                  <button type="button" className="btn-mini" disabled={busy === savedFor.id} onClick={(e) => { e.stopPropagation(); resumeRun(savedFor.id); }} title="Continue this swarm from its saved plan">Resume swarm</button>
                )}
              </div>
              {note && <div className="tr-note" role="status">{note}</div>}
              <table className="tr-table">
                <thead>
                  <tr><th>Subtask</th><th>Tier</th><th>Model · provider</th><th>Status</th><th>Tokens</th><th>Cost</th><th>Override</th>{canControl && <th />}</tr>
                </thead>
                <tbody>
                  {run.tasks.map((t) => (
                    <tr key={t.id}>
                      <td className="tr-title">{t.title || t.id}{t.helper ? <span className="muted"> · helper</span> : null}</td>
                      <td><span className={'tr-tier ' + t.tier}>{t.tier}</span></td>
                      <td>
                        <div className="tr-model">{t.model || 'auto'}</div>
                        {t.provider && <div className="muted" style={{ fontSize: 11 }}>{t.provider}</div>}
                        {t.reroutedFrom && <div className="tr-reroute">re-routed from {t.reroutedFrom}</div>}
                      </td>
                      <td>
                        <span className="tr-status" title={t.error || ''}>
                          <span className={'tr-dot ' + t.status} />{STATUS_LABEL[t.status] || t.status}
                        </span>
                        {t.attempts > 1 && <div className="muted" style={{ fontSize: 11 }}>round {t.attempts}</div>}
                        <VerifyChip verify={t.verify} />
                      </td>
                      <td className="tr-num">{fmtTokens(t.tokens && t.tokens.total)}</td>
                      <td className="tr-num">{fmtCost(t.costUsd)}</td>
                      <td><OverrideCell task={t} models={models} onSet={setOverride} /></td>
                      {canControl && (
                        <td className="tr-actions">
                          {runLive && (t.status === 'running' || t.status === 'pending') && (
                            <button type="button" className="btn-mini" disabled={busy === 't:' + t.id} onClick={() => stopWorker(t)} title="Stop this worker; its worktree and work so far are kept">Stop</button>
                          )}
                          {(t.status === 'paused' || (t.resumable && t.status !== 'done' && t.status !== 'running')) && (runLive || (savedFor && savedFor.resumable)) && (
                            <button type="button" className="btn-mini" disabled={busy === 't:' + t.id} onClick={() => resumeWorker(t)} title="Continue this worker from its saved transcript and worktree">Resume</button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              {run.reroutes.length > 0 && (
                <div className="tr-log">
                  {run.reroutes.slice(-8).reverse().map((r, i) => (
                    <div key={i} className="tr-log-row" title={r.error || ''}>
                      ↻ <b>{r.worker || r.taskId}</b>: <code>{r.from || '?'}</code> → <code>{r.to}</code> ({r.reason === 'override' ? 'your override' : r.reason === 'fallback' ? `${r.tier} fallback after failure` : r.reason})
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
