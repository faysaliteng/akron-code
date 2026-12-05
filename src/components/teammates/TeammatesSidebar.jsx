// Item 66 (a): teammates in the sidebar with their live state, their home chat and the worker chats
// they started listed under them. Akron's own design.
import React, { useState } from 'react';
import { Icon } from '../Icon.jsx';
import { Avatar, ago } from './TeammateHome.jsx';
import { checkinLines } from '../../utils/teammateInbox.js';

function stateLine(t, runningHome, runningWorkers, now, unread = false) {
  const w = t.work || {};
  if (t.paused) return 'Paused';
  if (w.needsYou) return `${w.needsYou} need${w.needsYou === 1 ? 's' : ''} you`;
  if (runningHome) return 'Working now';
  if (runningWorkers) return `${runningWorkers} worker${runningWorkers === 1 ? '' : 's'} running`;
  if (unread && t.lastCheckin) return t.lastCheckin.ok === false ? 'Check-in did not finish' : `New check-in${t.lastCheckin.line ? `: ${t.lastCheckin.line}` : ''}`;
  if (w.open) return `${w.open} open item${w.open === 1 ? '' : 's'}${w.lastAt ? ` · ${ago(w.lastAt, now)}` : ''}`;
  const ci = checkinLines(t, now);
  if (ci.last && !w.lastAt) return ci.last;
  return w.lastAt ? `Last seen ${ago(w.lastAt, now)}` : 'Ready';
}

export function TeammatesSidebar({ teammates = [], convs = [], activeId = '', running = new Set(), onOpenHome, onOpenConv, onOpenPage }) {
  const [folded, setFolded] = useState(() => { try { return localStorage.getItem('akron:tms-folded') === '1'; } catch (_) { return false; } });
  const [openWorkers, setOpenWorkers] = useState({});
  if (!teammates.length) return null;
  const now = Date.now();
  const toggle = () => { const v = !folded; setFolded(v); try { localStorage.setItem('akron:tms-folded', v ? '1' : '0'); } catch (_) {} };
  return (
    <section className="tms" aria-label="Teammates" data-testid="sidebar-teammates-list">
      <div className="tms-head">
        <button type="button" className="tms-fold" onClick={toggle} aria-expanded={!folded}>
          <Icon name={folded ? 'CaretRight' : 'CaretDown'} size={11} /><span>Teammates</span>
        </button>
        <button type="button" className="tms-all" onClick={onOpenPage} title="All teammates">All</button>
      </div>
      {!folded && (
        <ul className="tms-list">
          {teammates.map((t) => {
            const workers = convs.filter((c) => c && c.workerOf && c.workerOf.teammateId === t.id).sort((a, b) => (b.ts || 0) - (a.ts || 0));
            const runningWorkers = workers.filter((c) => running.has(c.id)).length;
            const runningHome = !!(t.convId && running.has(t.convId));
            const needs = (t.work && t.work.needsYou) || 0;
            const unread = !!(t.convId && convs.some((c) => c && c.id === t.convId && c.unread));
            const showW = openWorkers[t.id] !== undefined ? openWorkers[t.id] : runningWorkers > 0;
            return (
              <li key={t.id} className={'tms-mate' + (t.convId && activeId === t.convId ? ' on' : '') + (t.paused ? ' paused' : '')}>
                <div className="tms-row">
                  <button type="button" className="tms-open" onClick={() => onOpenHome(t)} title={`${t.name}: open its chat`}>
                    <Avatar name={t.name} seed={t.avatar ?? t.id} size={22} />
                    <span className="tms-text">
                      <span className="tms-name">{t.name}</span>
                      <span className={'tms-state' + (needs ? ' needs' : '')}>{stateLine(t, runningHome, runningWorkers, now, unread)}</span>
                    </span>
                    {(runningHome || runningWorkers > 0) && <span className="tmh-spin" aria-label="Working" />}
                    {unread && !needs && <span className="tms-unread" title="New check-in" aria-label="Unread" />}
                    {needs > 0 && <span className="tmp-needs" aria-hidden="true">{needs}</span>}{/* the state line already says "1 needs you" (F13) */}
                  </button>
                  {workers.length > 0 && (
                    <button type="button" className="tms-wtoggle" onClick={() => setOpenWorkers((m) => ({ ...m, [t.id]: !showW }))} aria-expanded={showW} title={showW ? 'Hide worker chats' : `Show ${workers.length} worker chat${workers.length === 1 ? '' : 's'}`}>
                      {workers.length}<Icon name={showW ? 'CaretDown' : 'CaretRight'} size={10} />
                    </button>
                  )}
                </div>
                {showW && workers.length > 0 && (
                  <ul className="tms-workers">
                    {workers.slice(0, 8).map((c) => (
                      <li key={c.id}>
                        <button type="button" className={'tms-worker' + (activeId === c.id ? ' on' : '')} onClick={() => onOpenConv(c.id)} title={c.workerOf.branch ? `Branch ${c.workerOf.branch}` : c.title}>
                          {running.has(c.id) ? <span className="tmh-spin" aria-label="Running" /> : <Icon name="GitBranch" size={11} />}
                          <span className="tms-wtitle">{c.title || 'Worker'}</span>
                          <span className="tmh-age">{ago(c.ts, now)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
