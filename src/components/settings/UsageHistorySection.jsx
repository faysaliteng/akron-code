// Settings → Usage history (item 46g): every finished turn, sub-agent run and
// automation run added up from the saved history (electron/usage-history.js,
// <AUTOBOT_HOME>/usage/YYYY-MM.jsonl, 12 months kept), by day, project, model,
// sub-agent, skill and MCP server. The token chip under an answer shows one turn; this
// shows where the tokens went over a week or a month.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { ModelLogo } from '../ModelLogo.jsx';
import { fmtCost } from '../../utils/appHelpers.jsx';
import { fmtNumber } from '../../utils/intl.js';
import { RANGES, rangeFor, fmtTokens, dayLabel, barScale, isEmptyHistory } from '../../utils/usageHistory.js';
import '../../styles/usage-history.css';

const api = () => (typeof window !== 'undefined' && window.autobot) || {};
const int = (v) => fmtNumber(Math.round(Number(v) || 0));
const costText = (r) => (r.costKnown === false && !(r.cost > 0) ? '—' : fmtCost(r.cost));

function DayChart({ days }) {
  const scale = barScale(days);
  const W = 100 / Math.max(1, days.length);
  const step = days.length > 14 ? Math.ceil(days.length / 8) : 1;
  return (
    <div className="uh-chart" data-testid="usage-history-chart">
      <svg className="uh-bars" viewBox="0 0 100 40" preserveAspectRatio="none" role="img" aria-label="Tokens per day">
        {days.map((d, i) => {
          const h = scale[i] > 0 ? Math.max(1.2, scale[i] * 38) : 0;
          return (
            <rect key={d.key} x={i * W + W * 0.15} width={W * 0.7} y={40 - h} height={h} rx="0.6" className={scale[i] > 0 ? 'uh-bar' : 'uh-bar zero'}>
              <title>{`${dayLabel(d.key)}: ${int(d.tokens)} tokens · ${costText(d)}`}</title>
            </rect>
          );
        })}
      </svg>
      <div className="uh-axis" aria-hidden="true">
        {days.map((d, i) => <span key={d.key} style={{ width: `${W}%` }}>{i % step === 0 ? dayLabel(d.key) : ''}</span>)}
      </div>
    </div>
  );
}

function Table({ title, label, rows, first, extra, empty }) {
  return (
    <div className="uh-block">
      <h4>{title}</h4>
      {!rows.length ? <p className="uh-none">{empty}</p> : (
        <div className="uh-table" role="table" aria-label={label}>
          <div className="uh-tr th" role="row">
            <span role="columnheader">{first}</span>
            {extra && <span role="columnheader" className="n">{extra.head}</span>}
            <span role="columnheader" className="n">Runs</span>
            <span role="columnheader" className="n">Tokens</span>
            <span role="columnheader" className="n">Est. cost</span>
          </div>
          {rows.slice(0, 25).map((r) => (
            <div key={r.key} className="uh-tr" role="row">
              <span role="cell" className="uh-name" title={r.title || r.key}>{r.cell}</span>
              {extra && <span role="cell" className="n">{extra.cell(r)}</span>}
              <span role="cell" className="n">{int(r.runs)}</span>
              <span role="cell" className="n strong">{fmtTokens(r.tokens)}</span>
              <span role="cell" className="n">{costText(r)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function UsageHistorySection() {
  const [range, setRange] = useState('7d');
  const [res, setRes] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const seqRef = useRef(0); // hunt 61: a slow 12-month answer must not replace the range picked after it
  const load = useCallback(async (id) => {
    const mine = ++seqRef.current;
    if (!api().usageHistory) { setError('Usage history is available in the desktop app.'); return; }
    setLoading(true);
    setError('');
    try {
      const r = await api().usageHistory({ ...rangeFor(id), groupBy: ['day', 'project', 'model', 'subagent', 'skill', 'mcp'] });
      if (!r || !r.ok) throw new Error((r && r.error) || 'Could not read the usage history');
      if (mine === seqRef.current) setRes(r);
    } catch (e) {
      if (mine === seqRef.current) setError(String((e && e.message) || e));
    } finally {
      if (mine === seqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => { load(range); }, [range, load]);

  const t = (res && res.totals) || {};
  const g = (res && res.groups) || {};
  const projects = (g.project || []).map((r) => ({ ...r, title: r.key, cell: <><Icon name="Folder" size={12} /><span className="ellip">{r.name || r.key}</span></> }));
  const models = (g.model || []).map((r) => ({ ...r, title: r.provider ? `${r.model} · ${r.provider}` : r.model, cell: <><ModelLogo model={r.model} provider={r.provider} size={13} /><span className="ellip">{r.model}</span>{r.provider && <em>{r.provider}</em>}</> }));
  const subs = (g.subagent || []).map((r) => ({ ...r, cell: <span className="ellip">{r.key}</span> }));
  const skills = (g.skill || []).map((r) => ({ ...r, cell: <><Icon name="BookText" size={12} /><span className="ellip">{r.key}</span></> }));
  const mcp = (g.mcp || []).map((r) => ({ ...r, cell: <><Icon name="Connectors" size={12} /><span className="ellip">{r.key}</span></> }));

  return (
    <div className="settings-card uh" data-testid="usage-history">
      <div className="uh-head">
        <div>
          <h3><Icon name="Chart" size={14} /> Usage history</h3>
          <p className="muted">Tokens and estimated cost of every finished turn, sub-agent run and automation run on this computer.</p>
        </div>
        <div className="seg uh-range" role="group" aria-label="Range">
          {RANGES.map((r) => (
            <button key={r.id} type="button" className={range === r.id ? 'on' : ''} aria-pressed={range === r.id} onClick={() => setRange(r.id)}>{r.label}</button>
          ))}
        </div>
      </div>

      {error && <p className="uh-none">{error}</p>}
      {!error && !res && loading && <p className="uh-none">Reading the history…</p>}
      {!error && res && isEmptyHistory(res) && (
        <div className="uh-empty" data-testid="usage-history-empty">
          <Icon name="Chart" size={18} />
          <p>No usage saved for this range yet. Each answer adds to the history when it finishes, with its sub-agents and the MCP servers it called.</p>
        </div>
      )}
      {!error && res && !isEmptyHistory(res) && (
        <>
          <div className="uh-stats">
            <div><span>Tokens</span><b>{int(t.tokens)}</b></div>
            <div><span>Input</span><b>{int(t.input)}</b></div>
            <div><span>Output</span><b>{int(t.output)}</b></div>
            <div><span>Est. cost</span><b>{costText(t)}</b></div>
          </div>
          <p className="uh-count muted">
            {int(t.turns)} turn{t.turns === 1 ? '' : 's'} · {int(t.subagentRuns)} sub-agent run{t.subagentRuns === 1 ? '' : 's'} · {int(t.automationRuns)} automation run{t.automationRuns === 1 ? '' : 's'}
            {t.cacheRead > 0 ? ` · ${fmtTokens(t.cacheRead)} read from cache` : ''}
          </p>
          <DayChart days={g.day || []} />
          <div className="uh-grid">
            <Table title="By project" label="Usage by project" rows={projects} first="Project" empty="No project folders recorded." />
            <Table title="By model" label="Usage by model" rows={models} first="Model" empty="No models recorded." />
            <Table title="By sub-agent" label="Usage by sub-agent" rows={subs} first="Sub-agent" empty="No sub-agents ran in this range." />
            <Table title="By skill" label="Usage by skill" rows={skills} first="Skill" empty="No skill was used in this range." />
            <Table title="By MCP server" label="Usage by MCP server" rows={mcp} first="Server" extra={{ head: 'Calls', cell: (r) => int(r.calls) }} empty="No MCP server was called in this range." />
          </div>
          <p className="uh-note muted">Costs are estimates at public API list prices; subscription accounts are not billed per token, so for them it is what the same tokens would cost on the API. Skill and MCP rows count the turns that used the skill or called the server, and those turns' tokens. The last 12 months are kept.</p>
        </>
      )}
    </div>
  );
}

export default UsageHistorySection;
