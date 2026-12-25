// Total tokens for one answer: the main agent, the swarm supervisor, every
// swarm worker and every other sub-agent. Hover shows tokens by model and
// provider; click opens the full breakdown (per model and per agent, with
// prompt / completion split and an estimated list-price cost).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, ModelLogo } from '../Icon.jsx';
import { estimateCostFor, isLocalProvider, fmtCost, rowCost } from '../../utils/appHelpers.jsx';
import { fmtNumber } from '../../utils/intl.js';

const fmt = (n) => {
  const v = Number(n) || 0;
  if (v >= 1e6) return (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(v >= 1e5 ? 0 : 1) + 'k';
  return String(v);
};
const int = (n) => fmtNumber(Math.round(Number(n) || 0));

/** "claude:me" -> "claude"; "https://api.deepseek.com/v1" -> "deepseek"; "cli" -> "cli". */
export function providerName(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    try {
      const host = new URL(s).hostname;
      if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(host)) return 'local';
      const parts = host.split('.');
      return parts.length >= 2 ? parts[parts.length - 2] : host;
    } catch (_) { return s; }
  }
  // A bare host from the agent loop ("127.0.0.1" read as "0" before): this computer (item 61).
  if (isLocalProvider(s)) return 'local';
  // "claude:me@example.com" / "oauth|cursor:user" -> the provider, never the account (it can hold an email).
  if (/^(oauth\|)?[a-z0-9_-]+:/i.test(s)) return s.replace(/^oauth\|/i, '').split(':')[0];
  if (s.includes('.') && !s.includes(' ')) {
    const parts = s.split('.');
    return parts.length >= 2 ? parts[parts.length - 2] : s;
  }
  return s.split(':')[0].split('|')[0];
}
// Subscription accounts are not billed per token; their cost is a list-price equivalent.
const SUBSCRIPTION = /^(claude|chatgpt|codex|cursor|antigravity|google|gemini|grok|kimi|copilot|zai|cli)$/i;
const billingOf = (prov) => (SUBSCRIPTION.test(prov) ? 'Subscription' : (prov === 'local' ? 'Local' : (prov ? 'API' : '')));

/** Pure: one row per agent that used tokens. */
export function agentUsage(m) {
  const out = [];
  const tu = m && m.turnUsage;
  if (tu && tu.total > 0) {
    const models = tu.byModel ? Object.values(tu.byModel) : [];
    const top = models.slice().sort((a, b) => b.total - a.total)[0];
    out.push({
      key: 'main', name: 'Main agent', role: 'main',
      model: (top && top.model) || (m && m.model) || '', provider: providerName(top && top.provider),
      prompt: tu.prompt || 0, completion: tu.completion || 0, total: tu.total,
      models: models.length,
      cost: models.length ? models.reduce((n, r) => n + rowCost(r), 0) : estimateCostFor(m && m.model, '', tu.prompt, tu.completion, tu.cached, tu.cacheWrite),
    });
  }
  const sup = m && m.swarmInfo && m.swarmInfo.supervisor;
  if (sup && sup.tokens > 0) {
    out.push({
      key: 'supervisor', name: 'Supervisor', role: 'supervisor',
      model: sup.model || '', provider: providerName(sup.provider || sup.oauthProvider),
      prompt: sup.prompt || 0, completion: sup.completion || 0, total: sup.tokens,
      cost: sup.costUsd || estimateCostFor(sup.model, sup.provider || sup.oauthProvider, sup.prompt, sup.completion),
    });
  }
  for (const a of (m && m.subAgents) || []) {
    if (!a || !(a.tokens > 0)) continue;
    out.push({
      key: 'w:' + a.key, name: a.name || a.key, role: a.jobRole || a.role || 'worker', tier: a.tier || '',
      model: a.model || '', provider: providerName(a.provider),
      prompt: a.prompt || 0, completion: a.completion || 0, total: a.tokens,
      status: a.status || '', ms: a.ms || 0,
      cost: a.costUsd || estimateCostFor(a.model, a.provider, a.prompt, a.completion),
    });
  }
  for (const s of Object.values((m && m.subUsage) || {})) {
    if (!s || !(s.total > 0)) continue;
    out.push({
      key: 's:' + s.name, name: s.name, role: 'sub-agent',
      model: s.model || '', provider: providerName(s.provider),
      prompt: s.prompt || 0, completion: s.completion || 0, total: s.total,
      cost: estimateCostFor(s.model, s.provider, s.prompt, s.completion),
    });
  }
  return out;
}

/** Pure: rows by model + provider from every agent of the answer. */
export function usageBreakdown(m) {
  const rows = new Map();
  const add = (model, provider, r, extra = {}) => {
    if (!(r.total > 0)) return;
    const prov = providerName(provider);
    const k = (model || '?') + '|' + prov;
    const row = rows.get(k) || { model: model || '?', provider: prov, billing: billingOf(prov), total: 0, prompt: 0, completion: 0, cost: 0, agents: 0, calls: 0 };
    row.total += r.total;
    row.prompt += r.prompt || 0;
    row.completion += r.completion || 0;
    row.cost += r.cost != null ? r.cost : estimateCostFor(model, provider, r.prompt, r.completion, r.cacheRead, r.cacheWrite);
    row.agents += extra.agent ? 1 : 0;
    row.calls += extra.calls || 0;
    rows.set(k, row);
  };
  const tu = m && m.turnUsage;
  if (tu && tu.byModel && Object.keys(tu.byModel).length) {
    for (const r of Object.values(tu.byModel)) add(r.model, r.provider, { total: r.total, prompt: r.prompt, completion: r.completion, cacheRead: r.cacheRead, cacheWrite: r.cacheWrite, ...(r.costReported ? { cost: Number(r.costUsd) || 0 } : {}) }, { calls: r.calls });
  } else if (tu && tu.total > 0) {
    add(m.model, '', { total: tu.total, prompt: tu.prompt, completion: tu.completion });
  }
  for (const a of agentUsage(m)) {
    if (a.role === 'main') continue;
    add(a.model, a.provider, a, { agent: true });
  }
  const list = [...rows.values()].sort((a, b) => b.total - a.total);
  return {
    list,
    total: list.reduce((n, r) => n + r.total, 0),
    cost: list.reduce((n, r) => n + r.cost, 0),
  };
}

function UsageDetail({ m, onClose }) {
  const { list, total, cost } = useMemo(() => usageBreakdown(m), [m]);
  const agents = useMemo(() => agentUsage(m).sort((a, b) => b.total - a.total), [m]);
  const closeRef = useRef(null);
  useEffect(() => {
    if (closeRef.current) closeRef.current.focus();
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  const prompt = list.reduce((n, r) => n + r.prompt, 0);
  const completion = list.reduce((n, r) => n + r.completion, 0);
  const anySub = list.some((r) => r.billing === 'Subscription');
  return createPortal(
    <div className="token-detail-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="token-detail" role="dialog" aria-modal="true" aria-label="Token usage breakdown" data-testid="token-detail">
        <div className="token-detail-head">
          <div>
            <h3>Token usage</h3>
            <p className="muted">{agents.length} agent{agents.length === 1 ? '' : 's'} · {list.length} model{list.length === 1 ? '' : 's'}</p>
          </div>
          <button ref={closeRef} type="button" className="token-detail-x" aria-label="Close" onClick={onClose}><Icon name="X" size={14} /></button>
        </div>
        <div className="token-detail-stats">
          <div><span>Total</span><b>{int(total)}</b></div>
          <div><span>Prompt</span><b>{int(prompt)}</b></div>
          <div><span>Completion</span><b>{int(completion)}</b></div>
          <div><span>Est. cost</span><b>{fmtCost(cost)}</b></div>
        </div>

        <h4>By model &amp; provider</h4>
        <div className="token-table" role="table" aria-label="Tokens by model and provider">
          <div className="token-tr th" role="row">
            <span role="columnheader">Model</span><span role="columnheader">Provider</span>
            <span role="columnheader" className="n">Prompt</span><span role="columnheader" className="n">Completion</span>
            <span role="columnheader" className="n">Total</span><span role="columnheader" className="n">Est. cost</span>
          </div>
          {list.map((r) => (
            <div key={r.model + '|' + r.provider} className="token-tr" role="row">
              <span role="cell" className="token-td-model" title={r.model}>
                <ModelLogo model={r.model} provider={r.provider} size={14} />
                <span className="ellip">{r.model}</span>
              </span>
              <span role="cell" className="token-td-prov">
                {r.provider || '—'}
                {r.billing && <em className={'token-bill ' + r.billing.toLowerCase()}>{r.billing}</em>}
                {r.agents > 0 && <em className="token-agents">{r.agents} agent{r.agents === 1 ? '' : 's'}</em>}
              </span>
              <span role="cell" className="n">{int(r.prompt)}</span>
              <span role="cell" className="n">{int(r.completion)}</span>
              <span role="cell" className="n strong">{int(r.total)}<i className="token-share"><b style={{ width: `${Math.max(2, Math.round((r.total / Math.max(1, total)) * 100))}%` }} /></i></span>
              <span role="cell" className="n">{fmtCost(r.cost)}</span>
            </div>
          ))}
        </div>

        <h4>By agent</h4>
        <div className="token-table agents" role="table" aria-label="Tokens by agent">
          <div className="token-tr th" role="row">
            <span role="columnheader">Agent</span><span role="columnheader">Model</span>
            <span role="columnheader" className="n">Prompt</span><span role="columnheader" className="n">Completion</span>
            <span role="columnheader" className="n">Total</span><span role="columnheader" className="n">Est. cost</span>
          </div>
          {agents.map((a) => (
            <div key={a.key} className="token-tr" role="row">
              <span role="cell" className="token-td-agent" title={a.name}>
                <span className="ellip">{a.name}</span>
                <em className={'token-role ' + a.role}>{a.role}{a.tier ? ' · ' + a.tier : ''}</em>
              </span>
              <span role="cell" className="token-td-model" title={a.model + (a.provider ? ' · ' + a.provider : '')}>
                <ModelLogo model={a.model} provider={a.provider} size={14} />
                <span className="ellip">{a.model || '—'}</span>
                {a.provider && <em className="token-prov-s">{a.provider}</em>}
              </span>
              <span role="cell" className="n">{a.prompt ? int(a.prompt) : '—'}</span>
              <span role="cell" className="n">{a.completion ? int(a.completion) : '—'}</span>
              <span role="cell" className="n strong">{int(a.total)}</span>
              <span role="cell" className="n">{fmtCost(a.cost)}</span>
            </div>
          ))}
        </div>
        <p className="token-detail-note muted">
          Costs are estimates at public API list prices.{anySub ? ' Subscription accounts (Claude Max, Cursor, ChatGPT, Antigravity…) are not billed per token; for them the figure is what the same tokens would cost on the API.' : ''}
        </p>
      </div>
    </div>,
    document.body,
  );
}

const POP_W = 340;

/** `lead` stands before the chip and goes with it: a reply whose tokens nobody told left a "·" with nothing behind it. */
export function TokenUsageChip({ m, lead = null }) {
  const { list, total, cost } = useMemo(() => usageBreakdown(m), [m]);
  const [pos, setPos] = useState(null);
  const [detail, setDetail] = useState(false);
  const btnRef = useRef(null);
  if (!total) return null;
  // Float above the chip, kept inside the window (the chip often sits near the right edge).
  const show = () => {
    const el = btnRef.current;
    if (!el || typeof window === 'undefined') return;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const left = Math.max(12, Math.min(r.left + r.width / 2 - POP_W / 2, vw - POP_W - 12));
    const above = r.top > 260;
    setPos(above ? { left, bottom: (window.innerHeight || 700) - r.top + 8 } : { left, top: r.bottom + 8 });
  };
  const hide = () => setPos(null);
  return (<>
    {lead}
    <span className="token-chip-wrap" onMouseEnter={show} onMouseLeave={hide}>
      <button
        ref={btnRef}
        type="button"
        className="token-chip"
        aria-haspopup="dialog"
        aria-label={`${fmtNumber(total)} tokens used. Open the breakdown`}
        onClick={() => { hide(); setDetail(true); }}
        onFocus={show}
        onBlur={hide}
        data-testid="token-chip"
      >
        <Icon name="Token" size={11} /><span>{fmt(total)}<span className="rmeta-long"> tokens</span></span>
      </button>
      {pos && !detail && typeof document !== 'undefined' && createPortal(
        <div className="token-pop" role="tooltip" style={{ width: POP_W, ...pos }}>
          <div className="token-pop-head">
            <span>Tokens by model</span>
            <b>{fmtNumber(total)}</b>
          </div>
          <div className="token-pop-sub">{list.length} model{list.length === 1 ? '' : 's'} · est. {fmtCost(cost)}</div>
          <div className="token-pop-list">
            {list.map((r) => {
              const pct = Math.round((r.total / total) * 100);
              return (
                <div key={r.model + '|' + r.provider} className="token-pop-row">
                  <ModelLogo model={r.model} provider={r.provider} size={14} />
                  <div className="token-pop-main">
                    <div className="token-pop-line">
                      <span className="token-pop-model" title={r.model}>{r.model}</span>
                      <span className="token-pop-n">{fmt(r.total)}</span>
                    </div>
                    <div className="token-pop-line sub">
                      <span className="token-pop-prov">{r.provider || '—'}{r.agents ? ` · ${r.agents} agent${r.agents === 1 ? '' : 's'}` : ''}</span>
                      <span className="token-pop-pct">{pct}%</span>
                    </div>
                    <div className="token-pop-bar"><i style={{ width: `${Math.max(2, pct)}%` }} /></div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="token-pop-foot">Click for the full breakdown by agent</div>
        </div>,
        document.body,
      )}
      {detail && <UsageDetail m={m} onClose={() => setDetail(false)} />}
    </span>
  </>);
}

export default TokenUsageChip;
