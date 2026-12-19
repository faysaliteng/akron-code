import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AUDIT_KINDS, filterEvents, summarize, fmtTime, exportFilename } from './securityAudit.js';
import './security.css';
import { tr, tfCount } from '../../utils/r1-i18n.js';

function DecisionChip({ decision }) {
  if (!decision) return null;
  const cls = decision === 'deny' ? 'deny' : decision === 'allow' ? 'allow' : 'pending';
  const label = decision === 'prompted' ? 'asked' : decision;
  return <span className={'sa-chip sa-dec ' + cls}>{label}</span>;
}

function EventBody({ e }) {
  switch (e.kind) {
    case 'tool':
      return (
        <>
          <div className="sa-line">
            <code className="sa-tool">{e.tool}</code>
            <DecisionChip decision={e.decision} />
            {e.mode && e.mode !== 'unknown' && <span className="sa-chip mode" title="Permission mode">{e.mode}</span>}
            {e.isError && e.decision !== 'deny' && <span className="sa-chip err">error</span>}
            {typeof e.ms === 'number' && <span className="sa-meta">{e.ms < 1000 ? `${e.ms} ms` : `${(e.ms / 1000).toFixed(1)} s`}</span>}
          </div>
          {e.args && <div className="sa-args" title={e.args}>{e.args}</div>}
          {e.reason && <div className="sa-reason">{e.reason}</div>}
        </>
      );
    case 'permission':
      return (
        <>
          <div className="sa-line">
            <span>Permission prompt for</span> <code className="sa-tool">{e.tool}</code>
            <DecisionChip decision={e.decision} />
            {e.reason && e.decision !== 'prompted' && <span className="sa-meta">{e.reason}</span>}
          </div>
          {e.args && <div className="sa-args" title={e.args}>{e.args}</div>}
        </>
      );
    case 'policy':
      return (
        <div className="sa-line">
          <span>Policy blocked</span> {e.tool && <code className="sa-tool">{e.tool}</code>}
          <DecisionChip decision="deny" />
          <span className="sa-meta">{e.reason}</span>
        </div>
      );
    case 'network':
      return (
        <div className="sa-line">
          <span className="sa-domain">{e.domain}</span>
          {e.local && <span className="sa-chip mode">local</span>}
          <span className="sa-meta">via {e.via}</span>
        </div>
      );
    case 'redaction':
      return (
        <div className="sa-line">
          <span>{tfCount(e.total, { one: '{n} secret redacted', other: '{n} secrets redacted' })}</span>
          {Object.entries(e.counts || {}).map(([k, n]) => <span key={k} className="sa-chip red">{n}× {k.replace(/_/g, ' ')}</span>)}
          <span className="sa-meta">
            {e.where === 'tool-output' ? 'seen in output of' : 'in args of'} {e.tool || 'tool'} · value never stored
          </span>
        </div>
      );
    case 'quarantine':
      return (
        <>
          <div className="sa-line">
            <span>Untrusted content from</span> <code className="sa-tool">{e.source}</code>
            {e.domain && <span className="sa-domain">{e.domain}</span>}
            {e.suspicious ? <span className="sa-chip deny">injection signals</span> : <span className="sa-chip allow">quarantined</span>}
            <span className="sa-meta">{e.chars} chars · {e.tool}</span>
          </div>
          {Array.isArray(e.signals) && e.signals.length > 0 && (
            <div className="sa-signals">{e.signals.map((s) => <span key={s} className="sa-chip red">{s.replace(/_/g, ' ')}</span>)}</div>
          )}
        </>
      );
    default:
      return <div className="sa-line">{e.kind}</div>;
  }
}

export function SecurityAuditDrawer({ open, onClose, events = [], convId = null, onClear, Icon }) {
  const [kinds, setKinds] = useState(() => new Set());
  const [query, setQuery] = useState('');
  const [sessionOnly, setSessionOnly] = useState(false);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (ev) => { if (ev.key === 'Escape') onClose && onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const visible = useMemo(
    () => filterEvents(events, { kinds, query, convId: sessionOnly ? convId : null }).slice().reverse(),
    [events, kinds, query, sessionOnly, convId],
  );
  const sum = useMemo(() => summarize(events), [events]);

  if (!open) return null;

  const toggleKind = (id) => setKinds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const doExport = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      app: 'Akron Code',
      filters: { kinds: [...kinds], query, convId: sessionOnly ? convId : null },
      summary: summarize(visible),
      events: visible.slice().reverse(),
    };
    try {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = exportFilename();
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (_) {}
  };

  const I = Icon || (() => null);
  const drawer = (
    <div className="sa-backdrop" onMouseDown={(ev) => { if (ev.target === ev.currentTarget && onClose) onClose(); }}>
      <aside className="sa-drawer" role="dialog" aria-modal="true" aria-label="Security and audit" data-testid="security-audit-drawer">
        <header className="sa-head">
          <div className="sa-title">
            <I name="LockShield" size={16} />
            <div>
              <h3>Security &amp; Audit</h3>
              <p className="muted">Live tool calls, network, redactions and quarantined content. Secret values are never recorded.</p>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} title="Close (Esc)"><I name="X" size={14} /></button>
        </header>

        <div className="sa-stats">
          {/* 46v (hand test 4 Dec 17:01): one call read "1 tool calls". */}
          <div className="sa-stat"><b>{sum.byKind.tool || 0}</b><span>{(sum.byKind.tool || 0) === 1 ? 'tool call' : 'tool calls'}</span></div>
          <div className={'sa-stat' + (sum.denied ? ' warn' : '')}><b>{sum.denied}</b><span>denied</span></div>
          <div className="sa-stat"><b>{sum.domains.length}</b><span>{sum.domains.length === 1 ? 'domain' : 'domains'}</span></div>
          <div className={'sa-stat' + (sum.redacted ? ' warn' : '')}><b>{sum.redacted}</b><span>redacted</span></div>
          <div className={'sa-stat' + (sum.suspicious ? ' bad' : '')}><b>{sum.byKind.quarantine || 0}</b><span>{sum.suspicious ? tr('quarantined · {n} flagged', { n: sum.suspicious }) : 'quarantined'}</span></div>
        </div>

        <div className="sa-controls">
          <input aria-label="Search tool, domain, signal…"
            className="sa-search"
            type="search"
            placeholder="Search tool, domain, signal…"
            value={query}
            onChange={(ev) => setQuery(ev.target.value)}
          />
          <div className="sa-kinds">
            {AUDIT_KINDS.map((k) => (
              <button
                key={k.id}
                type="button"
                className={'mc-filter-pill' + (kinds.has(k.id) ? ' on' : '')}
                onClick={() => toggleKind(k.id)}
              >
                {k.label} ({sum.byKind[k.id] || 0})
              </button>
            ))}
          </div>
          <div className="sa-actions">
            {convId && (
              <label className="sa-check">
                <input type="checkbox" checked={sessionOnly} onChange={(ev) => setSessionOnly(ev.target.checked)} /> This session only
              </label>
            )}
            <span className="sa-spacer" />
            <button type="button" className="btn-mini" onClick={doExport} disabled={!visible.length}>Export JSON</button>
            {onClear && <button type="button" className="btn-mini" onClick={onClear}>Clear</button>}
          </div>
        </div>

        {sum.domains.length > 0 && (
          <div className="sa-domains" title="Outbound domains seen this app session">
            {sum.domains.slice(0, 24).map((d) => (
              <button key={d} type="button" className="sa-chip mode" onClick={() => setQuery(d)}>{d}</button>
            ))}
          </div>
        )}

        <div className="sa-list">
          {visible.length === 0 ? (
            <div className="muted sa-empty">
              {events.length ? 'No events match these filters.' : 'No security events yet. They appear here as agents call tools.'}
            </div>
          ) : visible.slice(0, 600).map((e) => (
            <div key={e.id} className={'sa-row k-' + e.kind + (e.decision === 'deny' || e.suspicious ? ' flag' : '')}>
              <span className="sa-time">{fmtTime(e.ts)}</span>
              <span className={'sa-kind k-' + e.kind}>{e.kind}</span>
              <div className="sa-body">
                <EventBody e={e} />
                {e.subagent && <div className="sa-meta">agent: {e.subagent}</div>}
              </div>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
  return typeof document !== 'undefined' ? createPortal(drawer, document.body) : drawer;
}
