import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fmtTokens, fmtCost } from '../../utils/appHelpers.jsx';
import './teamRouting.css';

const STATUS_LABEL = { pending: 'queued', running: 'running', done: 'done', error: 'failed', stopped: 'stopped', killed: 'killed' };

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
        onKeyDown={(e) => { if (e.key === 'Enter') onSet(task.key, val.trim()); }}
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
  const pending = useRef(null);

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
    const off = typeof api.onUpdate === 'function'
      ? api.onUpdate(() => {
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

  return (
    <section className="tr-board" data-testid="team-routing-board">
      <div className="tr-head" onClick={() => setOpen((v) => !v)}>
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
              </div>
              <table className="tr-table">
                <thead>
                  <tr><th>Subtask</th><th>Tier</th><th>Model · provider</th><th>Status</th><th>Tokens</th><th>Cost</th><th>Override</th></tr>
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
                      </td>
                      <td className="tr-num">{fmtTokens(t.tokens && t.tokens.total)}</td>
                      <td className="tr-num">{fmtCost(t.costUsd)}</td>
                      <td><OverrideCell task={t} models={models} onSet={setOverride} /></td>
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
