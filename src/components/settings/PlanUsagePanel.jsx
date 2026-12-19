import React, { useEffect, useState } from 'react';
import { ModelLogo } from '../ModelLogo.jsx';
import { VENDOR_MODEL, vendorOf, vendorName, liftText, orderWindows } from '../../utils/statusBar.js';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';
import { localizedAgo } from '../../utils/r2-guards.js';
import { fmtDateTime } from '../../utils/intl.js';
import { tf } from '../../i18n-dom.js';

// Item 84: every signed-in subscription's limits, as its own CLI reports them
// (electron/plan-usage.js): each window (5-hour, weekly, monthly, per model), how
// much is used and when it lifts, and the plan, credits or other facts the CLI
// gave. Nothing here is estimated: a provider whose CLI has said nothing shows that.

function ago(at, now) {
  const m = Math.max(0, Math.round((now - at) / 60000));
  const h = Math.round(m / 60);
  const english = m < 1 ? 'just now' : m < 60 ? `${m} min ago` : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
  return localizedAgo(now - at, english); // in the UI's language (hunt 59)
}

export function UsageWindowRow({ w, now }) {
  const pct = w.used == null ? null : Math.round(w.used * 100);
  const full = w.status === 'rejected';
  const state = full ? 'at its limit' : w.status === 'reset' ? 'reset' : (pct == null ? '' : `${pct}% used`);
  const hot = full || (pct || 0) >= 80;
  return (
    <div className={'pu-win' + (hot ? ' hot' : '')}>
      <span className="pu-win-name">{w.name}</span>
      <span className="pu-bar" aria-hidden="true"><span style={{ width: `${full ? 100 : Math.min(100, pct || 0)}%` }} /></span>
      <span className="pu-win-used">{state}</span>
      <span className="pu-win-lift">{w.status === 'reset' ? '' : liftText(w.resetAtMs, now)}</span>
    </div>
  );
}

export function PlanUsageRow({ row, now }) {
  const v = vendorOf(row);
  const f = row.facts || {};
  // Item 84 F4: a provider whose figures stay in its own window: where they are, and the limit
  // Akron saw it hit, if any (electron/plan-usage-more.js).
  if (row.info) {
    return (
      <div className="pu-row pu-row-info" data-testid={`plan-usage-${v}`}>
        <div className="pu-head">
          <ModelLogo model={VENDOR_MODEL[v] || v} size={14} />
          <b>{vendorName(v)}</b>
          {row.limit && <span className="pu-plan pu-hit">at its limit</span>}
        </div>
        {row.limit && <div className="pu-wins"><UsageWindowRow w={{ name: 'limit', used: 1, status: 'rejected', resetAtMs: row.limit.resetAtMs }} now={now} /></div>}
        <div className="pu-note">{row.note}</div>
      </div>
    );
  }
  return (
    <div className="pu-row" data-testid={`plan-usage-${v}`}>
      <div className="pu-head">
        <ModelLogo model={VENDOR_MODEL[v] || v} size={14} />
        <b>{vendorName(v)}</b>
        {f.plan && <span className="pu-plan">{f.plan}</span>}
        <span className="pu-asof" title={fmtDateTime(row.at)}>{tf('as of {when}', { when: ago(row.at, now) })}</span>
      </div>
      <div className="pu-wins">{orderWindows(row.windows).map((w) => <UsageWindowRow key={w.key || w.name} w={w} now={now} />)}</div>
      {f.credits && <div className="pu-fact">Credits: {f.credits}</div>}
      {f.use && <div className="pu-fact">This month: {f.use}</div>}
    </div>
  );
}

const EMPTY = {
  claude: 'No limits yet: Claude Code reports them during a chat turn.',
  chatgpt: 'No limits yet: Codex reports them during a chat turn.',
  antigravity: 'No limits yet: Akron asks agy for them every 10 minutes and after each Antigravity turn (agy has to be signed in).',
};
/** What a provider with no figures says: where they come from, or that its CLI keeps them to itself. */
export function usageEmptyText(vendor) {
  // Item 84 F3: not every CLI has a /usage command (Gemini's is /stats, some have none), so no command is named.
  return EMPTY[vendor] || 'This CLI shows its limits only in its own window. Akron tells you in the chat when a limit is hit.';
}

/** All rows, or one vendor's. `empty` shows when there is nothing for it. */
export function PlanUsageList({ vendor = '', empty = null, refreshMs = 30000 }) {
  const [rows, setRows] = useState(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let alive = true;
    const api = typeof window !== 'undefined' ? window.autobot : null;
    const load = () => { setNow(Date.now()); if (api && api.planUsage) api.planUsage().then((r) => { if (alive) setRows(Array.isArray(r) ? r : []); }).catch(() => { if (alive) setRows([]); }); };
    load();
    const t = setVisibleInterval(load, refreshMs);
    const off = api && api.onPlanUsageChanged ? api.onPlanUsageChanged(load) : null; // 84 F12: new figures at once
    return () => { alive = false; clearVisibleInterval(t); if (off) off(); };
  }, [refreshMs]);
  if (rows == null) return null;
  const shown = vendor ? rows.filter((r) => vendorOf(r) === vendor) : rows;
  if (!shown.length) return empty;
  return <div className="pu-list">{shown.map((r) => <PlanUsageRow key={r.account} row={r} now={now} />)}</div>;
}
