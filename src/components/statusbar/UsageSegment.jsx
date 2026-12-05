import React, { useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { ModelLogo } from '../ModelLogo.jsx';
import { VENDOR_MODEL } from '../../utils/statusBar.js';
import { Popover, PopHead } from './Popover.jsx';
import { usagePanelRows } from './corners.js';

// Item 69 (b): one chip per signed-in agent on the left of the status bar: its logo, a thin bar
// and the busiest window's figure ("Used" or "Left"), amber from 80%, red from 95%. A warning
// mark before the logo: the figures could not be read; a dot after the number: they are old.
// "--" means no official source. Figures come only from what plan-usage already collects
// (the CLIs' own rate-limit events and usage commands, keys the owner pasted), never a CLI's stored sign-in.
export function UsageSegment({ rows, chips, now, display = 'used', onToggleDisplay, onRefresh, refreshing, onOpenAccounts, onOpenDetails }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef(null);
  const loading = rows == null;
  const panel = open ? usagePanelRows(rows || [], now, display) : [];
  return (
    <div className="sbc-usage" ref={anchor}>
      <button type="button" className="sb-item sbc-mode" onClick={onToggleDisplay} title={display === 'left' ? 'Showing what is left of each plan; click to show what is used' : 'Showing how much of each plan is used; click to show what is left'}>
        {display === 'left' ? 'Left' : 'Used'}
      </button>
      {loading && <span className="sb-item sbc-muted" aria-label="Reading plan usage">···</span>}
      {!loading && !chips.length && (
        <button type="button" className="sb-item sbc-muted" onClick={() => setOpen((v) => !v)} title="No signed-in agent has reported usage yet">no usage data</button>
      )}
      {chips.map((c) => (
        <button key={c.key} type="button" className={`sb-meter sbc-chip lvl-${c.level} st-${c.state}`} onClick={() => setOpen((v) => !v)} title={c.title} aria-label={`${c.name} ${c.text} ${display === 'left' ? 'left' : 'used'}${c.state === 'stale' ? ', not recent' : ''}${c.state === 'error' ? ', could not be read' : ''}${c.state === 'nodata' ? ', no data' : ''}`} aria-expanded={open}>
          {c.mark === 'before' && <Icon name="Warning" size={10} className="sbc-warn-mark" />}
          <ModelLogo model={VENDOR_MODEL[c.vendor] || c.vendor} size={11} />
          {c.used != null && <span className="sb-bar" aria-hidden="true"><span style={{ width: `${Math.round(c.used * 100)}%` }} /></span>}
          <span className="sb-text">{c.text}</span>
          {c.mark === 'after' && <span className="sbc-stale-dot" aria-hidden="true" />}
        </button>
      ))}
      <button type="button" className={'sb-item sbc-icon' + (refreshing ? ' sbc-spin' : '')} onClick={onRefresh} disabled={refreshing} title="Read plan usage again" aria-label="Read plan usage again">
        <Icon name="Refresh" size={11} />
      </button>
      <Popover open={open} anchorRef={anchor} onClose={() => setOpen(false)} label="Plan usage" className="sbc-pop-usage">
        <PopHead title="Plan usage">
          <button type="button" className="sbc-link" onClick={onToggleDisplay}>{display === 'left' ? 'Show used' : 'Show left'}</button>
        </PopHead>
        {!panel.length && <div className="sbc-empty">No signed-in agent has reported usage yet. Figures appear after an agent's first turn, from its own usage report.</div>}
        {panel.map((r) => (
          <div key={r.key} className="sbc-agent">
            <div className="sbc-agent-head">
              {r.mark === 'before' && <Icon name="Warning" size={11} className="sbc-warn-mark" />}
              <ModelLogo model={VENDOR_MODEL[r.vendor] || r.vendor} size={13} />
              <span className="sbc-agent-name">{r.name}</span>
              {r.plan && <span className="sbc-tag">{r.plan}</span>}
              {r.state === 'stale' && <span className="sbc-tag sbc-tag-stale" title={r.title}>not recent</span>}
              {r.account && <span className="sbc-agent-acct" title={r.account}>{r.account}</span>}
            </div>
            {r.windows.length ? r.windows.map((w, i) => (
              <div key={w.name + i} className={`sbc-win lvl-${w.level}`}>
                <span className="sbc-win-name">{w.name}</span>
                <span className="sb-bar" aria-hidden="true"><span style={{ width: `${Math.round((w.used || 0) * 100)}%` }} /></span>
                <span className="sbc-win-pct">{w.text}</span>
                <span className="sbc-win-lift">{w.lift}</span>
              </div>
            )) : <div className="sbc-win-none">{r.state === 'error' ? 'Could not be read.' : (r.note || 'No data: this agent has no official usage source Akron can read.')}</div>}
          </div>
        ))}
        <div className="sbc-pop-foot">
          <button type="button" className="sbc-btn" onClick={onRefresh} disabled={refreshing}><Icon name="Refresh" size={11} />{refreshing ? 'Reading…' : 'Refresh'}</button>
          {onOpenAccounts && <button type="button" className="sbc-btn" onClick={() => { setOpen(false); onOpenAccounts(); }}><Icon name="User" size={11} />Switch account</button>}
          {onOpenDetails && <button type="button" className="sbc-btn" onClick={() => { setOpen(false); onOpenDetails(); }}><Icon name="Activity" size={11} />Details</button>}
        </div>
      </Popover>
    </div>
  );
}
