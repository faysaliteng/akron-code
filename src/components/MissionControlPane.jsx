import React, { useState, useEffect, useMemo, useRef } from 'react';
import { TeamRoutingBoard } from './swarm/TeamRoutingBoard.jsx';
import { ModelLogo } from './ModelLogo.jsx';
import { estimateCost, fmtCost, fmtTokens } from '../utils/appHelpers.jsx';
import { LANES, buildBoard } from '../utils/sessionBoard.js';
import { createHealthPoller } from '../utils/healthPoller.js';
import { visibleTimers } from '../utils/visibilityTimers.js';
import { EmptyState } from './common/States.jsx';
import { tf } from '../i18n-dom.js';

// Plan item 46a: Mission Control is the session board. Every chat, team and background agent in
// lanes (Needs you · Working · Ready for review · Done · Idle, item 57a), with what each is doing, its cost so far,
// a reply box and one click to open it. The health monitor (zero tokens, polled only while the board
// is open) still marks a chat that looks stuck and offers Diagnose & Unstick.

const LANE_HINT = {
  blocked: 'Approvals, questions and failed turns',
  working: 'Turns running now, with their teams',
  review: 'Changed files to look at',
  done: 'Answered, nothing changed',
  idle: 'Done, untouched for 12 h or more',
};

function ReplyBox({ convId, onReply }) {
  const [text, setText] = useState('');
  const [sent, setSent] = useState('');
  const submit = (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || !onReply) return;
    // onReply says true when the chat is still working: the message waits in its queue.
    const queued = onReply(convId, t) === true;
    setText('');
    setSent(queued ? 'Queued for when this turn ends' : 'Sent');
    setTimeout(() => setSent(''), 2500);
  };
  return (
    <form className="sb-reply" onSubmit={submit}>
      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={sent || 'Reply…'}
        aria-label="Reply to this chat"
      />
      <button type="submit" className="btn-mini" disabled={!text.trim()}>Send</button>
    </form>
  );
}

function BoardCard({ card, health, onOpen, onReply, onUnstick, Icon }) {
  const stuck = health && (health.status === 'warn' || health.status === 'bad');
  const a = card.agents;
  const teamLine = a.total > 0
    ? [a.running ? tf('{n} working', { n: a.running }) : '', a.done ? tf('{n} done', { n: a.done }) : '', a.failed ? tf('{n} failed', { n: a.failed }) : ''].filter(Boolean).join(' · ')
    : '';
  return (
    <div className={'sb-card sb-' + card.status + (stuck ? ' stuck' : '')} data-testid="mc-session-card">
      <div className="sb-card-top">
        <button type="button" className="sb-title" onClick={() => onOpen && onOpen(card.id)} title={card.title ? `Open “${card.title}”` : 'Open this chat'}>{card.title}</button>
        <span className="sb-when">{card.when}</span>
      </div>
      <div className="sb-meta">
        {card.model && <ModelLogo model={card.model} size={12} />}
        {card.model && <span className="sb-model">{card.model}</span>}
        {card.folder && <span className="sb-folder" title={card.cwd}>{card.folder}</span>}
      </div>
      <div className="sb-pills">
        {/* The lane already says Ready for review or Done; a pill says which kind of "needs you", or pulses while working. */}
        {(card.status === 'blocked' || card.status === 'working') && <span className={'sb-state ' + card.status}>{card.status === 'working' && <span className="sb-pulse" />}{card.state}</span>}
        {stuck && <span className="sb-state stuck" title={health.diagnosis || ''}>Looks stuck</span>}
        {card.cost.tokens > 0 && (
          <span className="sb-cost" title={card.cost.subscription ? 'List price of these tokens; your subscription covers them' : 'At the list price of the models used'}>
            {fmtTokens(card.cost.tokens)} · ≈ {fmtCost(card.cost.usd)}{card.cost.subscription ? ' in plan' : ''}
          </span>
        )}
      </div>
      {card.asked && <div className="sb-asked">“{card.asked}”</div>}
      {card.preview && <div className="sb-preview">{card.preview}</div>}
      {teamLine && (
        <div className="sb-agents">
          <Icon name="Users" size={12} />
          <span>{a.team ? 'Team' : 'Agents'}: {teamLine}{a.background ? ` (${a.background} in the background)` : ''}</span>
        </div>
      )}
      <ReplyBox convId={card.id} onReply={onReply} />
      <div className="sb-foot">
        <button type="button" className="btn-mini" onClick={() => onOpen && onOpen(card.id)}>Open</button>
        {stuck && <button type="button" className="btn-mini primary" data-testid="mc-unstick-btn" onClick={() => onUnstick && onUnstick(card.id, health)}>Diagnose &amp; Unstick</button>}
      </div>
    </div>
  );
}

export function MissionControlPane({
  convs = [],
  activeId,
  streaming,
  streamingConvId,
  streamingConvIds,
  waitingPermissionConvIds,
  waitingQuestionConvIds,
  runsByConv,
  onOpenSession,
  onReply,
  onSendQuickReply,
  onDiagnoseUnstick,
  onHealthSnapshot,
  onNewChat = null,
  Icon,
}) {
  const [healthMap, setHealthMap] = useState({});
  const [showRouting, setShowRouting] = useState(false);
  const mountedRef = useRef(true);
  const [now, setNow] = useState(Date.now());

  const running = useMemo(() => {
    const s = new Set(streamingConvIds && typeof streamingConvIds.forEach === 'function' ? streamingConvIds : []);
    if (streaming && streamingConvId) s.add(streamingConvId);
    else if (streaming && !streamingConvId && activeId) s.add(activeId);
    return s;
  }, [streaming, streamingConvId, streamingConvIds, activeId]);

  const board = useMemo(() => buildBoard(convs, {
    running,
    waiting: waitingPermissionConvIds || new Set(),
    questions: waitingQuestionConvIds || new Set(),
    runs: runsByConv || {},
    estimate: estimateCost,
    now,
  }), [convs, running, waitingPermissionConvIds, waitingQuestionConvIds, runsByConv, now]);

  // The health monitor reads the chats on the board (zero tokens; only while the board is open).
  const summaryList = useMemo(() => Object.values(board.lanes).flat().slice(0, 60).map((c) => {
    const conv = (convs || []).find((x) => x && x.id === c.id) || {};
    return { id: c.id, title: c.title, cwd: c.cwd, updatedAt: c.updatedAt, streaming: c.status === 'working', waitingApproval: c.state === 'Needs approval', messages: (conv.messages || []).slice(-16) };
  }), [board, convs]);

  // The poller is made once and reads the latest chats and callback through refs. Before, the refresh
  // set the clock, the clock rebuilt the board, the board made a new refresh and the effect ran it again,
  // without end: every pass sent 60 chats over IPC and swap grew to 89 GB (3 Dec, healthPoller.js).
  const summaryRef = useRef(summaryList);
  summaryRef.current = summaryList;
  const snapshotRef = useRef(onHealthSnapshot);
  snapshotRef.current = onHealthSnapshot;
  const pollerRef = useRef(null);
  useEffect(() => {
    mountedRef.current = true;
    if (!window.autobot || !window.autobot.allSessionsHealth) return () => { mountedRef.current = false; };
    const poller = createHealthPoller({
      fetchHealth: (summary) => window.autobot.allSessionsHealth(summary),
      getSummary: () => summaryRef.current,
      onResult: (res) => {
        if (!mountedRef.current) return;
        setHealthMap(res);
        if (snapshotRef.current) snapshotRef.current(res);
      },
      // Item 46r: no health checks for a board nobody can see; one runs at once when the window is back.
      timers: visibleTimers,
      intervalMs: 10000,
    });
    pollerRef.current = poller;
    poller.start();
    return () => { mountedRef.current = false; poller.stop(); pollerRef.current = null; };
  }, []);
  // "3 min ago" and "running 5 min" move on by themselves, on a slow clock of their own.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);
  const refresh = () => {
    setNow(Date.now());
    if (pollerRef.current) pollerRef.current.tick();
  };

  const reply = onReply || onSendQuickReply;
  const unstick = (cid, h) => {
    if (onDiagnoseUnstick) onDiagnoseUnstick(cid, h || {});
    else if (reply) reply(cid, (h && h.unstickDraft) || 'Stop and diagnose recent errors');
  };
  const nWorking = board.lanes.working.length;
  const nNeeds = board.lanes.blocked.length;

  return (
    <div className="panel sb-board" data-testid="mission-control-board">
      <div className="panel-head">
        <div>
          <h2>Mission Control</h2>
          <p className="muted sb-summary">
            Every chat, team and background agent.{' '}
            <span>{nNeeds === 1 ? tf('{n} needs you', { n: nNeeds }) : tf('{n} need you', { n: nNeeds })} · {tf('{n} working', { n: nWorking })}</span>
            {board.agentsRunning ? <> · <b>{board.agentsRunning}</b> agent{board.agentsRunning === 1 ? '' : 's'} running</> : null}
            {board.total.tokens > 0 ? <> · all chats: {fmtTokens(board.total.tokens)} tokens, ≈ {fmtCost(board.total.usd)} at list price</> : null}
          </p>
        </div>
        <div className="sb-head-actions">
          <button type="button" className={'btn-mini' + (showRouting ? ' on' : '')} onClick={() => setShowRouting((v) => !v)} aria-pressed={showRouting}>Team routing</button>
          <button type="button" className="btn-mini" onClick={refresh}><Icon name="Refresh" size={12} /> Refresh</button>
        </div>
      </div>

      {showRouting && <TeamRoutingBoard Icon={Icon} />}

      {convs.length === 0 && (
        <EmptyState
          icon="Grid"
          title="No chats yet"
          body="Mission Control shows every chat, team and background agent at a glance: what needs you, what is working and what is done."
          actionLabel={onNewChat ? 'Start a chat' : ''}
          onAction={onNewChat}
        />
      )}

      <div className="sb-lanes">
        {LANES.map((lane) => {
          const cards = board.lanes[lane.id] || [];
          return (
            <section key={lane.id} className={'sb-lane sb-lane-' + lane.id} aria-label={lane.label}>
              <header className="sb-lane-head">
                <span className="sb-lane-name">{lane.label}</span>
                <span className="sb-lane-count">{cards.length + (board.hidden[lane.id] || 0)}</span>
              </header>
              <div className="sb-lane-hint">{LANE_HINT[lane.id]}</div>
              {cards.length === 0 ? (
                <div className="sb-empty">{lane.id === 'blocked' ? 'Nothing needs you.' : lane.id === 'working' ? 'Nothing running.' : 'None yet.'}</div>
              ) : cards.map((card) => (
                <BoardCard key={card.id} card={card} health={healthMap[card.id]} onOpen={onOpenSession} onReply={reply} onUnstick={unstick} Icon={Icon} />
              ))}
              {board.hidden[lane.id] ? <div className="sb-more">and {board.hidden[lane.id]} older in Recents</div> : null}
            </section>
          );
        })}
      </div>
    </div>
  );
}
