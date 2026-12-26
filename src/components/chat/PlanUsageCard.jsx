import React, { useState, useEffect } from 'react';
import { Icon } from '../Icon.jsx';
import { ModelLogo } from '../ModelLogo.jsx';
import { VENDOR_MODEL, vendorOf, vendorName, compactLine, infoLine } from '../../utils/statusBar.js';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';
import { fmtDate, fmtTime } from '../../utils/intl.js';

// Item 37: how much of each subscription's limit is used, before you send work
// (electron/plan-usage.js; the figures come from the official CLIs' own
// rate-limit events). Shown only once a CLI has reported them.
export function usageLine(w, now = Date.now()) {
  const pct = w.used == null ? '' : `${Math.round(w.used * 100)}% used`;
  const at = w.resetAtMs && w.resetAtMs > now ? new Date(w.resetAtMs) : null;
  // A weekly reset is often days away: say the day when it is not today. The day and time follow the UI's
  // language (hunt 57 item 9: it was fixed to en-GB); test/limit-wait.test.js runs this body on its own,
  // without the module's imports, so the formatters are reached through typeof and fall back to en-GB.
  const weekday = (d) => (typeof fmtDate === 'function' ? fmtDate(d, { weekday: 'short' }) : d.toLocaleDateString('en-GB', { weekday: 'short' }));
  const clock = (d) => (typeof fmtTime === 'function' ? fmtTime(d) : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
  const day = at && at.toDateString() !== new Date(now).toDateString() ? `${weekday(at)} ` : '';
  const when = at ? `resets ${day}${clock(at)}` : '';
  const state = w.status === 'rejected' ? 'at its limit' : w.status === 'reset' ? 'reset' : '';
  return [w.name, state || pct, when].filter(Boolean).join(' · ');
}

export function PlanUsageCard({ refreshKey }) {
  const [rows, setRows] = useState([]);
  useEffect(() => {
    let alive = true;
    const api = window.autobot;
    const load = () => { if (api && api.planUsage) api.planUsage().then((r) => { if (alive && Array.isArray(r)) setRows(r); }).catch(() => {}); };
    load();
    // 84 F9 (hand test 12:01): the card asked once, so what Grok's and the GitHub CLI's checks found
    // seconds later showed only after the panel was reopened. It asks again every 30 s.
    const t = setVisibleInterval(load, 30000);
    const off = api && api.onPlanUsageChanged ? api.onPlanUsageChanged(load) : null; // 84 F12: new figures at once
    return () => { alive = false; clearVisibleInterval(t); if (off) off(); };
  }, [refreshKey]);
  if (!rows.length) return null;
  return (
    <section className="env-sec env-compact" data-testid="plan-usage">
      <div className="env-sec-title">Plan usage</div>
      {rows.slice(0, 10).map((r) => { // item 84: every provider with an account (F4: all of them, not only the three with figures)
        const hot = r.windows.some((w) => w.status === 'rejected' || (w.used || 0) >= 0.8);
        const v = vendorOf(r);
        const plain = r.info || !r.windows.length;
        const tip = r.info ? `${vendorName(v)}: ${r.note || ''}` : [`${vendorName(v)}${r.facts && r.facts.plan ? ` · ${r.facts.plan}` : ''}`, ...r.windows.map((w) => usageLine(w)), r.facts && r.facts.credits ? `Credits: ${r.facts.credits}` : '', r.facts && r.facts.use ? `This month: ${r.facts.use}` : ''].filter(Boolean).join('\n');
        return (
          <div key={r.account} className={'env-crow' + (r.info && !r.limit ? ' env-crow-info' : '')} data-vendor={v} data-testid={`env-usage-${v}`} title={tip}>
            {VENDOR_MODEL[v] ? <ModelLogo model={VENDOR_MODEL[v]} size={14} /> : <Icon name={hot ? 'UsageGaugeHigh' : 'UsageGaugeMiddle'} size={15} />}
            <span className="env-crow-label">{vendorName(v)}</span>
            <span className="env-crow-val" style={hot ? { color: 'var(--warn-ink, var(--warn, #f5a524))' } : undefined}>{plain ? infoLine(r) : compactLine(r)}</span>
          </div>
        );
      })}
    </section>
  );
}
