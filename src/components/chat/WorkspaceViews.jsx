import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import DOMPurify from 'dompurify';
import { stayAtEnd } from '../../utils/stayAtEnd.js';
import hljs from 'highlight.js/lib/common';
import { Icon, ModelLogo } from '../Icon.jsx';
import { providerName } from './TokenUsageChip.jsx';
import ConnectorLogo from '../../ConnectorLogo.jsx';
import { ctxToastState } from '../../ctx-toast.mjs';
import { PlanList } from './PlanList.jsx';
import { LiveToolActivityCard, FilesChangedBar, summarizeChangedFiles, countLines, toolDelta } from '../LiveProgress.jsx';
import { PromptSuggestions } from './PromptSuggestions.jsx';
import { ArchivedHistory } from './ArchivedHistory.jsx';
import { CodeReviewPane } from '../CodeReviewPane.jsx';
import { SshHostDialog } from './SshHostDialog.jsx';
import { PaneControls, usePaneLayout } from './PaneControls.jsx';
import { ImageHoverPreview } from './ImageHoverPreview.jsx';
import { MissionControlPane } from '../MissionControlPane.jsx';
import { SecurityAuditButton } from '../security/SecurityAuditButton.jsx';
import { ProactiveDashboard } from '../ProactiveDashboard.jsx';
import { MediaDocCardList } from '../MediaDocCard.jsx';
import { ProjectsView, McpView } from '../../features/WorkspacePanels.jsx';
import { EnvPanel, ContextMeter } from './EnvPanelView.jsx';
import { shortModel } from '../sidebar/workspaceTree.js';
import { rewindWarning } from '../../utils/rewindResult.js';
import { rewindFailureText } from '../../utils/r0-hunt59.js';
import { tf } from '../../i18n-dom.js';
import { Avatar } from '../teammates/TeammateHome.jsx';
export { EnvPanel, ContextMeter };
import { MindMapView } from '../../ide/lazyViews.jsx'; // markmap loads on first use
import { StreamingMarkdown, MarkdownBlock } from './StreamingMarkdown.jsx';
import { isComposingEvent } from '../../utils/imeGuard.js';
import { applyWorkspaceResult } from '../../utils/workspaceResult.js';
import { canvasKind } from '../../utils/canvasTypes.js';
import { fmtTime, fmtDateTime, fmtNumber } from '../../utils/intl.js';
import { shortcutLabels, shortcutLabel, platformKeys } from '../../ide/shortcuts';
import {
  renderMarkdown, svgArtifactDoc, extractCodeBlocks, cleanErr, contextWindowFor, usedTokens, formatContextPct,
  useTicker, fmtElapsed, shortPath, describeTool, doneInWords, pastVerb, failedVerb, Logo, LinkPreviews, useDismiss,
  convToMarkdown, convToHtml, loadJSON, fmtInt, timeGreeting, copyTextToClipboard,
  fmtTokens,
} from '../../utils/appHelpers.jsx';
import { swarmHeadline, describeNow } from '../../utils/liveStatus.js';
import { teamPaneShouldOpen } from '../../utils/teamPane.js';
import { declinedResult } from '../../utils/agentTerminals.js';
import { lineDiff } from '../../review-helpers.mjs';
import { BLOCKED_RE, isBlockedRow, groupKind, describeGroup, backgroundTaskCount, tidySegments, foldThoughts } from '../../utils/toolGroup.js';
import { stripEchoedTrace } from '../../utils/traceSummary.js';
import { toolResultDisplay, isHelperCall, isHandbackCall, isListCall, foldHandbacks, liveLineCall, stepJustEnded } from '../../utils/toolResultText.js';
import { useWorkbenchHiddenRef } from '../KeepAlive.jsx';
import { visibleMatch } from '../../utils/visibleMatch.js';
import { shownMessage } from '../../hooks/useJumpToMessage.js';
import { useChatTail, useSteadyHandlers } from '../../hooks/useChatTail.js';
import { onActivateKey } from '../../utils/a11y.js';
import { EmptyState, ErrorState } from '../common/States.jsx';
import { ErrorBoundary } from '../common/ErrorBoundary.jsx';
import { EnvExecRows } from './EnvExecRows.jsx'; // dev containers + WSL in the environment picker (1.8.1)
import { envIcon } from '../../utils/envSwitch.js';
import { inPacks } from './MessagePack.jsx';
import { KeepPlace } from './KeepPlace.jsx';

export function RunActivity({ live, thinking, startedAt, swarmInfo = null, subAgents = null, waitingOk = null }) {
  const now = useTicker(Boolean(live), 500);
  const tools = (live && live.tools) || [];
  const segments = (live && live.segments) || [];
  // The agent's own list is no work to show here: it stands as the plan under the reply (PlanList).
  const running = tools.find((t) => t.status === 'running' && !isListCall(t.name));
  const stTool = live && live.streamingTool && !isListCall(live.streamingTool.name) ? live.streamingTool : null;
  // Plan/approval tools are bookkeeping: prefer real work, then the current phase.
  const work = tools.filter((t) => !isListCall(t.name) && t.name !== 'exitPlanMode');
  const last = running || work[work.length - 1] || null;
  const lastSeg = segments[segments.length - 1];
  // LiveToolActivityCard below the stream renders detailed target/bytes/timer
  // for active tool calls — suppress duplicate top-pill tool echoing so the UI
  // never shows two competing `browser_js…` pills at once.
  const liveCardVisible = Boolean(running || (stTool && stTool.name));
  let label = 'Thinking';
  let target = '';
  // A team run: say what the team is doing, not "Running tool…".
  const team = swarmInfo && swarmInfo.phase !== 'done' ? swarmHeadline(swarmInfo, subAgents) : null;
  if (waitingOk) {
    // Item 81 F30: the turn is held on the Allow card; nothing is running until it is answered.
    label = waitingOk.label;
    target = waitingOk.target;
  } else if (team) {
    label = team.label;
    target = team.target;
  } else if (live && live.wait && live.wait.text) {
    // Owner, 7 Dec 2026: "so user will not think like anything stuck". A retry wait or a compaction
    // said only "Thinking…"; say what it waits for, with the seconds left.
    const w = live.wait;
    label = w.phase === 'retry' ? 'Waiting to retry…' : w.phase === 'summarizing' ? 'Compacting…' : 'Waiting…';
    const left = w.untilMs ? Math.ceil((w.untilMs - now) / 1000) : 0;
    target = w.untilMs && left > 0 ? w.text.replace(/waiting \d+s before retrying/, `retrying in ${left}s`) : w.untilMs ? w.text.replace(/ — waiting \d+s before retrying/, ' — retrying now') : w.text;
    target = target.replace(/\s+/g, ' ').trim().slice(0, 120);
  } else if (liveCardVisible) {
    // The line below names the call, with its time ("Running… npm test 6 s"); saying it here too showed every command twice.
    label = 'Working…';
  } else if (lastSeg && lastSeg.type === 'text' && live && live.content) {
    label = 'Writing…';
  } else if (last) {
    const d = describeTool(last.name, last.args);
    label = 'Working…';
    target = d.target;
  } else if (thinking) {
    label = 'Thinking…';
    target = String(thinking).replace(/\s+/g, ' ').trim().slice(0, 80);
  } else {
    label = 'Thinking…';
  }
  const elapsed = startedAt ? Math.max(0, now - startedAt) : 0;
  return (
    <div className="activity" role="status" aria-live="polite">
      <span className="activity-spin"><Logo size={15} active /></span>
      <span className="activity-text">{label}</span>
      {target ? <span className={'activity-target' + (team ? ' plain' : '')}>{target}</span> : null}
      {elapsed ? <span className="activity-time">{fmtElapsed(elapsed)}</span> : null}
    </div>
  );
}

// ContextMeter moved to ./EnvPanelView.jsx (re-exported above)

// ---------- context pressure toast ----------
// The ring in the composer/Environment pane is easy to miss while typing, and
// running out of context mid-turn is the one failure a user cannot retry away.
// This is a small fixed toast at the bottom of the window that appears once the
// last turn's *context* size crosses the warm threshold, for every provider
// (the window comes from the model in the usage record, not from a hardcoded
// table). It never prints provider token-limit wording: it reports pressure and
// offers the same action the Environment pane does.
export function ContextLimitToast({ lastUsage, model, T, workbench = '' }) {
  const win = contextWindowFor(model);
  const used = usedTokens(lastUsage);
  // Dismissal is keyed to the tone, so hiding the 70 % warning does not
  // suppress the 90 % one — and a fresh conversation starts clean. The rule
  // lives in ./ctx-toast.mjs so it can be tested without a DOM.
  const [closedTone, setClosedTone] = useState(null);
  const [closedAt, setClosedAt] = useState(0);
  const seenAt = Number(lastUsage && lastUsage.at) || 0;
  const { tone, pct, visible } = ctxToastState({ used, win, closedTone, closedAt, seenAt });
  // Sit *above* the composer, never on top of it. The message box grows with
  // every line typed, so the offset is measured, not guessed: a fixed 18px
  // toast covered the bottom of the input on this very screen.
  const [lift, setLift] = useState(0);
  useEffect(() => {
    if (!visible) return;
    const measure = () => {
      const box = visibleMatch('.composer'); // not the hidden workbench's copy: that one has no size
      if (!box) { setLift(0); return; }
      const r = box.getBoundingClientRect();
      // Distance from the composer's top edge to the bottom of the window,
      // plus a 10px breather. 0 when the composer is not laid out yet.
      const next = Math.max(0, Math.round(window.innerHeight - r.top) + 10);
      setLift((cur) => (cur === next ? cur : next));
    };
    measure();
    window.addEventListener('resize', measure);
    const box = visibleMatch('.composer');
    const ro = box && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro) ro.observe(box);
    return () => {
      window.removeEventListener('resize', measure);
      if (ro) ro.disconnect();
    };
  }, [visible, workbench]); // Agent and IDE each have their own composer
  if (!visible) return null;
  const label = String(model || '').split('/').pop();
  return (
    <div className={'ctx-toast ' + tone} role="status" aria-live="polite" style={lift ? { bottom: lift } : undefined}>
      <span className="ctx-toast-ico"><Icon name={tone === 'hot' ? 'Warning' : 'Info'} size={15} /></span>
      <div className="ctx-toast-main">
        <div className="ctx-toast-title">
          {tone === 'hot'
            ? (T('ctx.hot') || 'Almost out of room in this conversation')
            : (T('ctx.warm') || 'This conversation is getting long')}
        </div>
        <div className="ctx-toast-sub">
          {pct}% of the window used{label ? ' · ' + label : ''}
        </div>
      </div>
      <button
        type="button"
        className="ctx-toast-x"
        title="Dismiss"
        aria-label="Dismiss"
        onClick={() => { setClosedTone(tone); setClosedAt(seenAt); }}
      ><Icon name="X" size={12} /></button>
    </div>
  );
}

// EnvPanel moved cleanly to src/components/chat/EnvPanelView.jsx (re-exported above)

// ---------- Mission Control (Swarm + Multi-agent dashboard) ----------
const MC_PHASES = [
  { id: 'planning', label: 'Plan' },
  { id: 'dispatch', label: 'Dispatch' },
  { id: 'wakeup', label: 'Coordinate' },
  { id: 'review', label: 'Review' },
  { id: 'done', label: 'Done' },
];

export function renderBoardText(text) {
  const s = String(text || '');
  const parts = s.split(/(@[a-z0-9][a-z0-9_-]*)/gi);
  return parts.map((p, i) => (
    /^@[a-z0-9]/i.test(p) ? <span key={i} className="mc-mention">{p}</span> : p
  ));
}

// What the chat shows of a team run: what happened, in plain lines, and a way
// to the right panel. The Environment tab lists the team (who, which model, what
// each is doing, tokens); the full board with cards, stages and messages is the
// Team tab. In the chat they filled the screen and pushed the answer away.
export function TeamNotes({ swarmInfo, subAgents, onOpen }) {
  const feed = (swarmInfo && Array.isArray(swarmInfo.feed)) ? swarmInfo.feed.slice(-3) : []; // the board on the right has the full feed
  const workers = (subAgents || []).filter((a) => a && a.role !== 'supervisor');
  return (
    <div className="team-notes" data-testid="team-notes">
      {feed.map((f, i) => <p key={String(f.at) + ':' + i} className="team-note">{f.text}</p>)}
      <button type="button" className="team-open" data-testid="team-open" onClick={onOpen}>
        {workers.length > 1 ? `Team of ${workers.length}` : 'Team'} <span aria-hidden="true">›</span>
      </button>
    </div>
  );
}

export function MissionControl({ subAgents, swarmInfo, swarmBoard, inline = false, onOpenSubagents }) {
  const anyActive = Boolean(
    (swarmInfo && swarmInfo.phase !== 'done')
    || (subAgents || []).some((a) => a.status === 'running' || a.status === 'working' || a.status === 'queued' || a.status === 'waiting')
  );
  const [collapsed, setCollapsed] = useState(() => Boolean(inline && !anyActive));
  const [expandedKey, setExpandedKey] = useState(null);
  const [showBoard, setShowBoard] = useState(true);
  const boardEndRef = useRef(null);
  const wasActiveRef = useRef(anyActive);
  useEffect(() => {
    if (inline && wasActiveRef.current && !anyActive) setCollapsed(true);
    wasActiveRef.current = anyActive;
  }, [inline, anyActive]);
  const normSlug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const now = useTicker(anyActive, 1000);

  useEffect(() => {
    if (showBoard && boardEndRef.current) {
      // Owner, 7 Dec 2026: "i scroll up and why it does not stay?". scrollIntoView also scrolled the whole chat
      // to the board on every post; only the board's own feed follows its newest post.
      const feed = boardEndRef.current.parentElement;
      if (feed) feed.scrollTop = feed.scrollHeight;
    }
  }, [swarmBoard && swarmBoard.length, showBoard]);

  const counts = { working: 0, waiting: 0, done: 0, err: 0 };
  for (const a of subAgents || []) {
    if (a.status === 'running' || a.status === 'working') counts.working++;
    else if (a.status === 'waiting') counts.waiting++;
    else if (a.status === 'done') counts.done++;
    else if (a.status === 'error') counts.err++;
  }
  const curPhase = (swarmInfo && swarmInfo.phase) || 'planning';
  const curIdx = MC_PHASES.findIndex((p) => p.id === curPhase);
  const postsCount = (swarmBoard && swarmBoard.length) || 0;

  return (
    <div className={'mc-panel' + (anyActive ? ' active' : '') + (inline ? ' inline' : '')}>
      <button type="button" className="mc-head" onClick={() => setCollapsed((v) => !v)} aria-expanded={!collapsed}>
        <span className="mc-head-ico"><Icon name="Orbit" size={15} /></span>
        <span className="mc-title">{swarmInfo ? 'Swarm Mission Control' : 'Agent Workers'}</span>
        <div className="mc-badges">
          {counts.working > 0 && <span className="mc-pill working">{counts.working} active</span>}
          {counts.waiting > 0 && <span className="mc-pill waiting">{counts.waiting} waiting</span>}
          {counts.done > 0 && <span className="mc-pill done">{counts.done} done</span>}
          {counts.err > 0 && <span className="mc-pill err">{counts.err} err</span>}
          {postsCount > 0 && <span className="mc-pill">{postsCount} board</span>}
          {swarmInfo && swarmInfo.preflight && (
            <span
              className={'mc-pill' + (swarmInfo.preflight.live < swarmInfo.preflight.checked ? ' waiting' : ' done')}
              title={'Pre-flight check (one request per account):\n' + (swarmInfo.preflight.accounts || []).map((x) => `${x.ok ? '✓' : '✗'} ${x.account} · ${x.model}${x.ok ? '' : ' — ' + (x.why || 'failed')}${x.cached ? ' (cached)' : ''}`).join('\n')}
            >
              {swarmInfo.preflight.live}/{swarmInfo.preflight.checked} accounts live
            </span>
          )}
          {(() => {
            const sup = (swarmInfo && swarmInfo.supervisor && swarmInfo.supervisor.tokens) || 0;
            const team = (subAgents || []).reduce((n, a) => n + ((a && a.tokens) || 0), 0) + sup;
            const cost = (subAgents || []).reduce((n, a) => n + ((a && a.costUsd) || 0), 0) + ((swarmInfo && swarmInfo.supervisor && swarmInfo.supervisor.costUsd) || 0);
            return team > 0 ? <span className="mc-pill mc-total" title={`${fmtNumber(team)} tokens across the team${cost ? ' · ~$' + cost.toFixed(2) : ''}`}>{fmtTokens(team)} tokens</span> : null;
          })()}
        </div>
        {inline && onOpenSubagents && (
          <span
            className="mc-open-pane"
            role="button"
            tabIndex={0}
            title="Open Subagents pane"
            onClick={(e) => { e.stopPropagation(); onOpenSubagents(); }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onOpenSubagents(); } }}
          >
            Details →
          </span>
        )}
        <Icon name={collapsed ? 'CaretRight' : 'CaretDown'} size={13} className="mc-caret" />
      </button>

      {!collapsed && (
        <div className="mc-body">
          {swarmInfo && (
            <div className="mc-phases">
              {MC_PHASES.map((ph, idx) => {
                const isDone = curPhase === 'done' ? true : idx < curIdx;
                const isActive = curPhase !== 'done' && idx === curIdx;
                return (
                  <div key={ph.id} className={'mc-phase' + (isDone ? ' done' : '') + (isActive ? ' active' : '')}>
                    <span className="mc-phase-dot" />
                    <span className="mc-phase-label">{ph.label}</span>
                    {ph.id === 'wakeup' && swarmInfo.wave > 0 && (
                      <span className="mc-phase-wave">w{swarmInfo.wave}</span>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {swarmInfo && Array.isArray(swarmInfo.feed) && swarmInfo.feed.length > 0 && (
            <div className="mc-feed" role="log" aria-live="polite" aria-label="What has happened so far">
              {swarmInfo.feed.slice(-6).map((f, i) => (
                <div key={f.at + ':' + i} className="mc-feed-line">
                  <span className="mc-feed-time">{fmtElapsed(Math.max(0, f.at - (swarmInfo.startedAt || f.at)))}</span>
                  <span className="mc-feed-text">{f.text}</span>
                </div>
              ))}
            </div>
          )}

          <div className={'mc-grid' + (!swarmInfo && (subAgents || []).length <= 1 ? ' single-worker' : '')}>
            {swarmInfo && swarmInfo.supervisor && (
              <div className={'mc-card supervisor ' + (swarmInfo.supervisorState || (curPhase === 'done' ? 'done' : 'running'))}>
                <div className="mc-card-top">
                  <span className={'mc-dot ' + (swarmInfo.supervisorState || (curPhase === 'done' ? 'done' : 'running'))} />
                  <span className="mc-card-name">Supervisor · @supervisor</span>
                  <span className="mc-role planner">planner</span>
                </div>
                <div className="mc-card-meta">
                  {swarmInfo.supervisor.model && <span className="mc-model" title={swarmInfo.supervisor.model + (swarmInfo.supervisor.provider ? ' · ' + providerName(swarmInfo.supervisor.provider) : '')}><ModelLogo model={swarmInfo.supervisor.model} provider={swarmInfo.supervisor.provider || swarmInfo.supervisor.oauthProvider || ''} size={12} /><span className="mc-model-name">{shortModel(swarmInfo.supervisor.model)}</span></span>}
                  <span className="mc-stat">{swarmInfo.supervisorState || curPhase}</span>
                  {swarmInfo.supervisor.tokens > 0 && <span className="mc-tokens" title={`${fmtNumber(swarmInfo.supervisor.tokens)} tokens (planning + review)${swarmInfo.supervisor.costUsd ? ' · ~$' + swarmInfo.supervisor.costUsd.toFixed(2) : ''}`}>{fmtTokens(swarmInfo.supervisor.tokens)} tok</span>}
                </div>
                {(curPhase === 'planning' || curPhase === 'review') && (
                  <div className="mc-action mc-now" title="What the Supervisor is doing right now">
                    <Icon name="Activity" size={11} />
                    <span>{describeNow(swarmInfo.supervisor.progress, 'running')}</span>
                    {swarmInfo.startedAt && curPhase === 'planning' ? <span className="mc-now-time">{fmtElapsed(Math.max(0, now - swarmInfo.startedAt))}</span> : null}
                  </div>
                )}
              </div>
            )}

            {(subAgents || []).map((a) => {
              const p = a.progress || {};
              const expanded = expandedKey === a.key;
              const roleClass = a.jobRole || a.tier || 'coder';
              const elapsedMs = a.ms != null ? a.ms : (a.startedAt ? Math.max(0, now - a.startedAt) : 0);
              // Item 89 F3: a card made from a helper's call has no @name (its handle is the card's key).
              const showHandle = a.handle && !a.fromCall && normSlug(a.handle) !== normSlug(a.name);
              return (
                <button
                  type="button"
                  key={a.key}
                  className={'mc-card ' + a.status + (a.role === 'supervisor' ? ' supervisor' : '')}
                  onClick={() => setExpandedKey(expanded ? null : a.key)}
                >
                  <div className="mc-card-top">
                    <span className={'mc-dot ' + a.status} />
                    <span className="mc-card-name" title={a.name}>
                      {a.name}{showHandle ? ` · @${a.handle}` : ''}
                    </span>
                    {a.taskKey && <span className="mc-task-key" data-testid="mc-task-key" title={`Tracked task #${a.taskKey} on the "swarm" board (TaskList team_name swarm)`}>#{a.taskKey}</span>}
                    <span className={'mc-role ' + roleClass}>{a.jobRole || a.tier || 'worker'}</span>
                  </div>
                  <div className="mc-card-meta">
                    {/* item 89 F1: the short name ('sonnet-5.5'), the full id in the tooltip; the whole id was cut to 'claude-sonnet-5-' */}
                    {a.model && <span className="mc-model" title={a.model + (a.provider ? ' · ' + providerName(a.provider) : '')}><ModelLogo model={a.model} provider={a.provider || ''} size={12} /><span className="mc-model-name">{shortModel(a.model)}</span></span>}
                    {a.failover && (
                      <span className="mc-failover" title={`Failover ${a.failover.from} → ${a.failover.to}: ${a.failover.reason || ''}`}>
                        ⇣ failover{a.failover.count > 1 ? ' ×' + a.failover.count : ''}
                      </span>
                    )}
                    {a.tokens > 0 && <span className="mc-tokens" title={`${fmtNumber(a.tokens)} tokens${a.costUsd ? ' · ~$' + a.costUsd.toFixed(2) : ''}`}>{fmtTokens(a.tokens)} tok</span>}
                    <span className="mc-stat">
                      {p.tools ? p.tools + 't' : ''}{p.tools && a.posts ? ' · ' : ''}{a.posts ? a.posts + 'p' : ''}
                      {(p.tools || a.posts) && elapsedMs ? ' · ' : ''}
                      {elapsedMs ? Math.round(elapsedMs / 1000) + 's' : ''}
                    </span>
                  </div>
                  {a.skills && ((a.skills.skills && a.skills.skills.length) || a.skills.persona) && (
                    <div className="mc-skills" title="Matched to this subtask from your installed plugins">
                      {a.skills.persona && <span className="mc-skill persona" title={a.skills.persona.pack ? 'Persona from ' + a.skills.persona.pack : 'Persona'}>{a.skills.persona.name}{a.skills.persona.pack ? <em> · {a.skills.persona.pack}</em> : null}</span>}
                      {(a.skills.skills || []).map((s) => <span key={s.name} className="mc-skill" title={s.pack ? 'Skill from ' + s.pack : 'Skill'}>{s.name}{s.pack && s.pack.toLowerCase() !== s.name.replace(/^\//, '').toLowerCase() ? <em> · {s.pack}</em> : null}</span>)}
                    </div>
                  )}
                  {(a.status === 'running' || a.status === 'working' || a.status === 'waiting' || a.status === 'queued') && (
                    <div className="mc-action mc-now" title="What this agent is doing right now">
                      <Icon name={(p.log || []).some((e) => e && !e.done) ? 'Wrench' : 'Activity'} size={11} />
                      <span>{describeNow(p, a.status)}</span>
                    </div>
                  )}
                  {expanded && (
                    <div className="mc-trace" onClick={(e) => e.stopPropagation()}>
                      {(p.log || []).slice(-12).map((item, idx) => (
                        <div key={idx} className={'mc-trace-item' + (item.isError ? ' err' : '')}>
                          <span className="mc-trace-name">{item.name}</span>
                          <span className="mc-trace-arg">{item.arg}</span>
                        </div>
                      ))}
                      {p.last && <div className="mc-trace-snip">{String(p.last).slice(-280)}</div>}
                      {!(p.log && p.log.length) && !p.last && <div className="muted" style={{ fontSize: 11 }}>Waiting for activity…</div>}
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {postsCount > 0 && (
            <div className="mc-board">
              <div className="mc-board-head">
                <span><Icon name="Chat" size={12} /> Shared Message Board ({postsCount})</span>
                <button type="button" className="btn-mini" onClick={() => setShowBoard((v) => !v)}>
                  {showBoard ? 'Hide' : 'Show'}
                </button>
              </div>
              {showBoard && (
                <div className="mc-board-feed">
                  {swarmBoard.map((m) => (
                    <div key={m.seq} className="mc-post">
                      <div className="mc-post-meta">
                        <span>#{m.seq}</span>
                        <span className="mc-post-from">@{m.from}</span>
                        {m.to && <span className="mc-post-to">→ @{m.to}</span>}
                        {m.channel && <span className="mc-post-chan">{m.channel}</span>}
                      </div>
                      <div className="mc-post-text">{renderBoardText(m.text)}</div>
                    </div>
                  ))}
                  <div ref={boardEndRef} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------- Run Log & Checkpoints (Replay Blueprint + Rewind) ----------
export function RunLogPanel({ convId }) {
  const [tab, setTab] = useState('replay'); // 'replay' | 'checkpoints'
  const [turns, setTurns] = useState([]);
  const [turnIdx, setTurnIdx] = useState(0);
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [checkpoints, setCheckpoints] = useState([]);
  const [rewindMsg, setRewindMsg] = useState('');
  useEffect(() => {
    if (!rewindMsg) return undefined;
    const t = setTimeout(() => setRewindMsg((cur) => (cur === rewindMsg ? '' : cur)), 5000);
    return () => clearTimeout(t);
  }, [rewindMsg]);

  const loadLog = useCallback(async () => {
    if (!convId || !window.autobot || !window.autobot.sessionLog) return;
    try {
      const r = await window.autobot.sessionLog(convId, { limit: 30 });
      const list = (r && Array.isArray(r.turns)) ? r.turns.slice().reverse() : [];
      setTurns(list);
      setTurnIdx(0);
      setStep(list[0] && list[0].events ? list[0].events.length : 0);
      setPlaying(false);
    } catch (_) { setTurns([]); }
  }, [convId]);

  const loadCps = useCallback(async () => {
    if (!convId || !window.autobot || !window.autobot.listCheckpoints) return;
    try {
      const list = await window.autobot.listCheckpoints(convId);
      setCheckpoints(Array.isArray(list) ? list.slice().reverse() : []);
    } catch (_) { setCheckpoints([]); }
  }, [convId]);

  useEffect(() => { loadLog(); loadCps(); }, [loadLog, loadCps]);

  const activeTurn = turns[turnIdx] || null;
  const events = (activeTurn && activeTurn.events) || [];
  useEffect(() => {
    if (!playing) return undefined;
    const t = setInterval(() => {
      setStep((s) => {
        if (s >= events.length) { setPlaying(false); return s; }
        return s + 1;
      });
    }, 450);
    return () => clearInterval(t);
  }, [playing, events.length]);

  const visible = events.slice(0, Math.max(1, step));
  const doRewind = async (id) => {
    if (!window.autobot || !window.autobot.rewind) return;
    // Asks first, like the chat's own Rewind: it also undoes every newer checkpoint (hunt 61).
    const n = new Set(checkpoints.slice(0, checkpoints.findIndex((c) => c.id === id) + 1).flatMap((c) => (c.files || []).map((f) => f.path))).size;
    if (!window.confirm(tf('Rewind this turn? Its changes to {n} file(s) are undone in your working folder.', { n }))) return;
    setRewindMsg('');
    try {
      const r = await window.autobot.rewind(convId, id);
      const failed = rewindFailureText(r);
      if (failed) { setRewindMsg(failed); return; }
      const rest = Array.isArray(r && r.restored) ? r.restored.length : (Number(r && r.restored) || 0);
      const rem = Array.isArray(r && r.removed) ? r.removed.length : (Number(r && r.removed) || 0);
      const warn = rewindWarning(r);
      setRewindMsg(`${warn ? 'Rewound with warnings' : 'Rewound'}: restored ${rest} file${rest === 1 ? '' : 's'}, removed ${rem}.${warn ? ' ' + warn : ''}`);
    } catch (e) { setRewindMsg('Rewind failed: ' + String((e && e.message) || e)); }
  };

  return (
    <div className="rl-panel">
      <div className="rl-tabs">
        <button type="button" className={'rl-tab' + (tab === 'replay' ? ' on' : '')} onClick={() => setTab('replay')}>Replay ({turns.length})</button>
        <button type="button" className={'rl-tab' + (tab === 'checkpoints' ? ' on' : '')} onClick={() => { setTab('checkpoints'); loadCps(); }}>Checkpoints ({checkpoints.length})</button>
        <button type="button" className="btn-mini" style={{ marginLeft: 'auto' }} onClick={() => { loadLog(); loadCps(); }}>
          <Icon name="Reload" size={12} /> Refresh
        </button>
      </div>

      {tab === 'replay' && (
        <>
          {turns.length === 0 ? (
            <div className="env-empty">No recorded runs yet for this conversation. Send a prompt to record an event-sourced trace.</div>
          ) : (
            <>
              <div className="rl-controls">
                <select aria-label="Turn"
                  className="rl-select"
                  value={turnIdx}
                  onChange={(e) => {
                    const idx = Number(e.target.value) || 0;
                    setTurnIdx(idx);
                    setPlaying(false);
                    setStep((turns[idx] && turns[idx].events && turns[idx].events.length) || 0);
                  }}
                >
                  {turns.map((t, i) => (
                    <option key={t.turnId || i} value={i}>
                      {t.startedAt ? fmtTime(t.startedAt) : 'Turn'} · {t.events.length} events
                    </option>
                  ))}
                </select>
                <button type="button" className="btn-mini" aria-label="Previous step" title="Previous step" onClick={() => { setPlaying(false); setStep((s) => Math.max(1, s - 1)); }}><Icon name="CaretLeft" size={12} /></button>
                <button type="button" className="btn-mini" aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause' : 'Play'} onClick={() => { if (step >= events.length) setStep(1); setPlaying((p) => !p); }}>
                  <Icon name={playing ? 'Pause' : 'Play'} size={12} />
                </button>
                <button type="button" className="btn-mini" aria-label="Next step" title="Next step" onClick={() => { setPlaying(false); setStep((s) => Math.min(events.length, s + 1)); }}><Icon name="CaretRight" size={12} /></button>
              </div>
              <div className="rl-scrubber">
                <input aria-label="Replay position" type="range" min={1} max={Math.max(1, events.length)} value={Math.min(Math.max(1, step), Math.max(1, events.length))} onChange={(e) => { setPlaying(false); setStep(Number(e.target.value)); }} />
                <span className="rl-step-count">{Math.min(step, events.length)} / {events.length}</span>
              </div>
              <div className="rl-timeline">
                {visible.map((ev, i) => (
                  <div key={i} className={'rl-ev' + (i === visible.length - 1 ? ' current' : '')}>
                    <div className="rl-ev-head">
                      <span className="rl-ev-time">+{((Number(ev.t) || 0) / 1000).toFixed(1)}s</span>
                      <span className={'rl-ev-type ' + (ev.type || '')}>{ev.type}</span>
                      {ev.subagent && <span className="mc-role coder">{ev.subagent}</span>}
                      {ev.name && <b>{ev.name}</b>}
                      {ev.phase && <b>{ev.phase}</b>}
                    </div>
                    {(ev.text || ev.reason || ev.message || ev.result || ev.args || ev.from) && (
                      <div className="rl-ev-body">
                        {ev.from ? `${ev.from} → ${ev.to}: ${ev.reason || ''}`
                          : ev.text || ev.message || ev.result || JSON.stringify(ev.args)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}

      {tab === 'checkpoints' && (
        <div className="rl-cp-list">
          {rewindMsg && (
            <div className="noticebar" style={{ borderRadius: 8, padding: '7px 10px' }}>
              <span className="noticebar-text">{rewindMsg}</span>
              <button type="button" className="noticebar-x" title="Dismiss" aria-label="Dismiss" onClick={() => setRewindMsg('')}><Icon name="X" size={12} /></button>
            </div>
          )}
          {checkpoints.length === 0 ? (
            <div className="env-empty">No file checkpoints recorded yet for this conversation.</div>
          ) : checkpoints.map((cp) => (
            <div key={cp.id} className="rl-cp-card">
              <div className="rl-cp-head">
                <b>{cp.at ? fmtDateTime(cp.at) : cp.id}</b>
                <button type="button" className="btn-mini" onClick={() => doRewind(cp.id)}>
                  <Icon name="ArrowCounterClockwise" size={12} /> Rewind here
                </button>
              </div>
              <div className="rl-cp-files">
                {(cp.files || []).slice(0, 6).map((f, j) => (
                  <span key={j}>{f.existed ? 'restore ' : 'remove '}{String(f.path || '').split('/').slice(-2).join('/')}</span>
                ))}
                {(cp.files || []).length > 6 && <span>+{cp.files.length - 6} more</span>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SegmentView({ segments, tools: raw, streaming, liveLine = false }) {
  const tools = foldHandbacks(raw); // item 93 F3: a helper's hand-back joins its Delegated row
  const below = liveLine ? liveLineCall(tools) : null; // the live line under the reply shows it
  const tidy = tidySegments(segments); // item 97: an empty thinking block does not split a run of calls
  // A finished reply in the normal view: all its thinking is one "Thought" line at the top (owner, 13 Dec).
  const list = streaming || transcriptView() !== 'normal' ? tidy : foldThoughts(tidy);
  const lastIdx = list.length - 1;
  return list.map((s, i) => {
    if (s.type === 'thinking') {
      const txt = s.text || '';
      if (!txt.trim()) return null;
      return <ThinkBlock key={'seg-th-' + i} text={txt} streaming={streaming && i === lastIdx} />;
    }
    if (s.type === 'tools') {
      const rows = (s.ids || []).map((id) => (tools || []).find((t) => t.id === id)).filter((t) => t && t !== below);
      if (!rows.length) return null;
      return <div className="tools" key={'seg-t-' + i}><ToolGroup rows={rows} streaming={streaming} /></div>;
    }
    const txt = stripEchoedTrace(s.text || ''); // a model's copy of Akron's tool-action note is not shown (13 Dec)
    if (!txt.trim()) return null;
    // The block still streaming is drawn piece by piece; finished ones are drawn once (StreamingMarkdown.jsx).
    if (streaming && i === lastIdx) return <StreamingMarkdown key={'seg-m-' + i} text={txt} />;
    return <MarkdownBlock key={'seg-m-' + i} className={'md' + (streaming ? ' streaming' : '')} text={txt} />;
  });
}

// ---------- Chat view ----------
// Jump to any of your earlier prompts in a long session (the Claude app's
// table of contents). Lists user turns; a click scrolls that turn into view.
function TurnOutline({ messages }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useDismiss(open, [ref], () => setOpen(false));
  const turns = useMemo(() => (messages || [])
    .filter((m) => m && m.role === 'user' && m.id)
    .map((m, i) => ({ id: m.id, n: i + 1, text: String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 90) || '(attachment)' })), [messages]);
  if (turns.length < 3) return null;
  const jump = (id) => {
    setOpen(false);
    const el = shownMessage(id);
    if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  return (
    <div className="turn-outline" ref={ref}>
      <button type="button" className={'icon-btn' + (open ? ' active' : '')} title={`Jump to a prompt (${turns.length})`} onClick={() => setOpen((v) => !v)}>
        <Icon name="ListNumbered" size={15} />
      </button>
      {open && (
        <div className="turn-outline-pop" role="menu">
          <div className="turn-outline-head">Prompts in this session</div>
          {turns.map((t) => (
            <button key={t.id} type="button" role="menuitem" className="turn-outline-item" onClick={() => jump(t.id)}>
              <span className="turn-outline-n">{t.n}</span>
              <span className="turn-outline-text">{t.text}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ChatViewInner({ MessageComponent, provider = null, renderLiveSegments, messages, live, thinking, paused, onScrollAway, subAgents, swarmInfo, swarmBoard, planMode, copyBlock, applyBlock, bottomRef, convId, cwd, copyMessage, editMessage, deleteMessage, retryMessage, forkFromMessage, shareFromMessage, conv, exportConv, T, runStartedAt, onToggleEnv, envOpen, onToggleRunLog, runLogOpen, reviewOpen, sessionPaneType, onOpenReview, onTogglePane, onOpenPlugins, onLearnSkill, onRenameConv, onPinConv, onArchiveConv, onSplitConv, onHandOffConv, onDeleteConv, setError, onPromptAction, onOpenInIde, onOpenMediaStudio, onConfigureMediaKey, uiSettings, welcomeExtra = null, onRestoreArchive, onOpenTerminal, teammate = null, waitingOk = null, drawAll = false }) {
  // A team run brings up the Environment tab (its Team section), once per run, but only
  // when the side pane is closed: a pane the user has open (the chat's terminals, where
  // the team shows too, Files, a Browser) stays (item 81 F5).
  const teamOpenedFor = useRef(null);
  const teamLive = Boolean(live && swarmInfo);
  useEffect(() => {
    if (!teamLive || !onTogglePane || teamOpenedFor.current === runStartedAt) return;
    teamOpenedFor.current = runStartedAt;
    if (!teamPaneShouldOpen(sessionPaneType)) return;
    onTogglePane('env');
  }, [teamLive, runStartedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const chatRootRef = useRef(null); // image hover preview listens here
  useEffect(() => stayAtEnd(chatRootRef.current), []);
  const from = useChatTail(convId, messages.length, drawAll); // a long chat opens with its last messages; the earlier ones follow
  const steady = useSteadyHandlers({ copyMessage, editMessage, deleteMessage, retryMessage, forkFromMessage, shareFromMessage, onOpenReview, onOpenSubagents: () => onTogglePane && onTogglePane('subagents'), onOpenRunLog: onToggleRunLog, onPromptAction, onOpenInIde, onOpenMediaStudio, onConfigureMediaKey });
  // "Today" and "5m ago" under a message change with the clock, not with its content.
  const clock = uiSettings && uiSettings.timestampFormat === 'relative' ? Math.floor(Date.now() / 60000) : new Date().toDateString();
  // A pane opened with "Open in new window" (PaneControls): show that pane here, full size.
  useEffect(() => {
    const show = () => { const t = document.documentElement.dataset.paneWindow; if (t && onTogglePane) onTogglePane(t); };
    show();
    window.addEventListener('akron:pane-window', show);
    return () => window.removeEventListener('akron:pane-window', show);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [moreOpen, setMoreOpen] = useState(false);
  const [auditAsk, setAuditAsk] = useState(0); // goes up when the menu asks for the Security & Audit drawer
  // Per-session "Keep computer awake": sleep is blocked while this session runs.
  const awakeKey = 'autobot:keepAwake:' + (convId || '');
  const [keepAwake, setKeepAwake] = useState(() => { try { return localStorage.getItem(awakeKey) === '1'; } catch (_) { return false; } });
  useEffect(() => { try { setKeepAwake(localStorage.getItem(awakeKey) === '1'); } catch (_) { setKeepAwake(false); } }, [awakeKey]);
  const running = Boolean(live);
  useEffect(() => {
    if (!convId || !window.autobot || !window.autobot.keepAwakeFor) return;
    // Not let go when another chat is opened: this one still runs. usePersistLiveRuns lets go when its run ends (hunt 61).
    window.autobot.keepAwakeFor(convId, keepAwake && running).catch(() => {});
  }, [convId, keepAwake, running]);
  const toggleKeepAwake = () => setKeepAwake((v) => { const n = !v; try { localStorage.setItem(awakeKey, n ? '1' : '0'); } catch (_) {} return n; });
  const inSplit = typeof document !== 'undefined' && /akron-split-(left|right)/.test(document.documentElement.className);
  // Claude-style single keys while the ⋮ menu is open.
  const wbHiddenRef = useWorkbenchHiddenRef();
  useEffect(() => {
    if (!moreOpen) return undefined;
    const onKey = (e) => {
      if (wbHiddenRef.current) return; // item 117: this view is mounted but hidden
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Typing "r" into a field or an IME while the menu is open must not rename / delete (hunt 57 item 14).
      if (isComposingEvent(e)) return;
      const tg = e.target;
      if (tg && tg.nodeType === 1 && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName))) return;
      const k = String(e.key || '').toLowerCase();
      const act = {
        r: () => { setRenameVal((conv && conv.title) || ''); setRenaming(true); },
        p: () => onPinConv && onPinConv(),
        a: () => onArchiveConv && onArchiveConv(),
        s: () => onSplitConv && onSplitConv(),
        d: () => onDeleteConv && onDeleteConv(),
      }[k];
      if (!act || (k !== 's' && !conv)) return;
      e.preventDefault();
      setMoreOpen(false);
      act();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moreOpen, conv, onPinConv, onArchiveConv, onSplitConv, onDeleteConv]);
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [subExpanded, setSubExpanded] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameVal, setRenameVal] = useState('');
  const moreRef = useRef(null);
  const overviewRef = useRef(null);
  useDismiss(moreOpen, [moreRef], () => setMoreOpen(false));
  useDismiss(overviewOpen, [overviewRef], () => { setOverviewOpen(false); setSubExpanded(false); });

  const allTools = useMemo(
    () => (messages || []).flatMap((m) => m.tools || []).concat((live && live.tools) || []),
    [messages, live]
  );
  const allCheckpoints = useMemo(
    () => (messages || []).flatMap((m) => m.checkpoints || []).concat((live && live.checkpoints) || []),
    [messages, live]
  );
  const changedSummary = useMemo(() => summarizeChangedFiles(allTools, allCheckpoints), [allTools, allCheckpoints]);
  const wsLeaf = String(cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'Akron Code';
  const subCount = (subAgents && subAgents.length) || 0;
  // Per-message footers: a reply shows its OWN sub-agents; background tasks are
  // chat-wide, so they show once, under the latest reply (they used to repeat on every reply).
  let lastAssistantIdx = -1;
  for (let k = (messages || []).length - 1; k >= 0; k--) { if (messages[k] && messages[k].role === 'assistant') { lastAssistantIdx = k; break; } }
  // Item 90: only work started with run_in_background (not every command, helper and checkpoint).
  // F1 (hand test 4 Dec, 18:17): while a turn runs its own bar shows the count, so the last reply does not.
  // F2 (hand test 4 Dec, 19:34): a call still on the Allow card is not counted until it starts.
  const bgTasksCount = backgroundTaskCount(allTools, waitingOk);

  const turnPrompts = useMemo(() => {
    const out = [];
    let lastUser = '';
    for (const m of messages || []) {
      if (m && m.role === 'user') {
        const line = String(m.content || '').split('\n').find((s) => s.trim()) || '';
        lastUser = line.trim().slice(0, 28);
      }
      out.push(lastUser);
    }
    return out;
  }, [messages]);
  // The list is made anew only when something in it changed. Beside the code editor this view is drawn again at every letter,
  // and in a chat of 2,000 messages going through all of them took three times as long as everything else.
  const tasksAtEnd = live ? 0 : bgTasksCount;
  const drawnMessages = useMemo(
    () => MessageComponent && inPacks(messages.map((m, i) => (i < from ? null : <ErrorBoundary key={m.id} scope="message"><MessageComponent m={m} convId={convId} cwd={cwd} idx={i} turnLabel={turnPrompts[i]} subAgentCount={Array.isArray(m.subAgents) ? m.subAgents.length : 0} taskCount={i === lastAssistantIdx ? tasksAtEnd : 0} uiSettings={uiSettings} clock={clock} {...steady} /></ErrorBoundary>)), from),
    [MessageComponent, messages, from, convId, cwd, turnPrompts, lastAssistantIdx, tasksAtEnd, uiSettings, clock, ...Object.values(steady)], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const liveTurnLabel = useMemo(() => {
    for (let i = (messages || []).length - 1; i >= 0; i--) {
      if (messages[i] && messages[i].role === 'user') {
        const line = String(messages[i].content || '').split('\n').find((s) => s.trim()) || '';
        return line.trim().slice(0, 28);
      }
    }
    return '';
  }, [messages]);

  return (
    <div
      className="chat"
      ref={chatRootRef}
      onClick={(e) => { copyBlock(e); applyBlock(e); }}
      onScroll={(e) => {
        if (!onScrollAway) return;
        const el = e.currentTarget;
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        onScrollAway(dist > 140);
      }}
    >
      {planMode && planMode.active && (
        <div className="planmode-banner" title={'The agent is read-only until you approve the plan. Plan file: ' + (planMode.file || 'PLAN.md')}>
          <Icon name="Clipboard" size={13} /> Plan mode · read-only · writes go to {planMode.file || 'PLAN.md'}
        </div>
      )}
      <div className="conv-toolbar">
        {renaming && conv ? (
          <input aria-label="Chat name"
            className="conv-rename-in"
            value={renameVal}
            autoFocus
            onChange={(e) => setRenameVal(e.target.value)}
            onBlur={() => { if (onRenameConv && renameVal.trim()) onRenameConv(renameVal.trim()); setRenaming(false); }}
            onKeyDown={(e) => {
              if (isComposingEvent(e)) return;
              if (e.key === 'Enter') { if (onRenameConv && renameVal.trim()) onRenameConv(renameVal.trim()); setRenaming(false); }
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
        ) : (
          <div className="conv-toolbar-title">
            {conv && conv.pinned && <Icon name="Pin" size={13} style={{ marginRight: 5, color: 'var(--accent-text)' }} />}
            {teammate && conv && conv.teammateId === teammate.id && <Avatar name={teammate.name} seed={teammate.avatar ?? teammate.id} size={18} />}
            <span className="conv-ws-leaf">{wsLeaf}</span>
            <span className="conv-crumb-slash">/</span>
            <span className="conv-title-text" dir="auto" title={(conv && conv.title) || 'New Conversation'}>{(conv && conv.title) || 'New Conversation'}</span>
          </div>
        )}
        <div className="conv-toolbar-right">
          {subCount > 0 && (
            <button
              type="button"
              className={'conv-subagents-pill' + (sessionPaneType === 'subagents' ? ' active' : '')}
              title={`${subCount} subagents — open Subagents visualization`}
              onClick={() => onTogglePane && onTogglePane('subagents')}
            >
              <Icon name="GitBranch" size={12} />
              <span>{subCount}</span>
            </button>
          )}

          <div className="conv-pop-wrap" ref={moreRef}>
            <button
              type="button"
              className={'icon-btn conv-env-btn' + (moreOpen ? ' active' : '')}
              title="Conversation actions — Rename, Pin, Archive, Split, Copy, Plugins"
              onClick={(e) => { e.stopPropagation(); setOverviewOpen(false); setMoreOpen((v) => !v); }}
            >
              <Icon name="DotsVertical" size={15} />
            </button>
            {moreOpen && (
              <div className="conv-popover" onClick={(e) => e.stopPropagation()}>
                {conv && (
                  <>
                    <button type="button" className="conv-pop-item" onClick={() => { setMoreOpen(false); setRenameVal(conv.title || ''); setRenaming(true); }}>
                      <Icon name="Edit" size={14} /> <span>Rename</span><kbd className="conv-pop-key">R</kbd>
                    </button>
                    <button type="button" className="conv-pop-item" onClick={() => { setMoreOpen(false); onPinConv && onPinConv(); }}>
                      <Icon name="Pin" size={14} /> <span>{conv.pinned ? 'Unpin' : 'Pin'}</span><kbd className="conv-pop-key">P</kbd>
                    </button>
                    <button type="button" className="conv-pop-item" onClick={() => { setMoreOpen(false); onArchiveConv && onArchiveConv(); }}>
                      <Icon name="Bookmark" size={14} /> <span>{conv.archived ? 'Unarchive' : 'Archive'}</span><kbd className="conv-pop-key">A</kbd>
                    </button>
                    <div className="conv-pop-sep" />
                  </>
                )}
                <button type="button" className="conv-pop-item" onClick={() => { setMoreOpen(false); onSplitConv && onSplitConv(); }}>
                  <Icon name="ArrowSplitRight" size={14} /> <span>Open in split view</span><kbd className="conv-pop-key">S</kbd>
                </button>
                {conv && onHandOffConv && (
                  <button type="button" className="conv-pop-item" onClick={() => { setMoreOpen(false); onHandOffConv(); }} title="Save this chat to a file in the project and start a new chat for another model from a short summary">
                    <Icon name="ArrowBendUpRight" size={14} /> <span>Hand off to another model</span>
                  </button>
                )}
                <button
                  type="button"
                  className="conv-pop-item"
                  onClick={() => {
                    setMoreOpen(false);
                    const payload = conv ? convToMarkdown(conv) : (cwd || '');
                    copyTextToClipboard(payload).catch(() => {});
                    setError && setError('✅ Copied to clipboard.');
                  }}
                >
                  <Icon name="Copy" size={14} /> <span>Copy</span>
                  <Icon name="CaretRight" size={12} className="conv-pop-chev" />
                </button>
                <button type="button" className="conv-pop-item" onClick={() => { setMoreOpen(false); onOpenPlugins && onOpenPlugins(); }}>
                  <Icon name="Plugin" size={14} /> <span>Plugins</span>
                  <Icon name="CaretRight" size={12} className="conv-pop-chev" />
                </button>
                <button type="button" className="conv-pop-item" onClick={() => { setMoreOpen(false); onLearnSkill && onLearnSkill(); }}>
                  <Icon name="Lightbulb" size={14} /> <span>Learn Skill (/learn)</span>
                </button>
                <button type="button" className="conv-pop-item" onClick={() => { setMoreOpen(false); onToggleEnv && onToggleEnv(); }}>
                  <Icon name="Settings" size={14} /> <span>Environment</span>
                </button>
                {onOpenTerminal && (
                  <button type="button" className="conv-pop-item" onClick={() => { setMoreOpen(false); onOpenTerminal(); }} title="Show this chat's agent in its own command-line screen">
                    <Icon name="CommandLine" size={14} /> <span>Open in terminal</span>
                  </button>
                )}
                <button type="button" className="conv-pop-item narrow-only" onClick={() => { setMoreOpen(false); setAuditAsk((n) => n + 1); }}>
                  <Icon name="LockShield" size={14} /> <span>Security & Audit</span>
                </button>
                <button type="button" className="conv-pop-item" onClick={toggleKeepAwake} title="Block system sleep while this session is running">
                  <Icon name="Laptop" size={14} /> <span>Keep computer awake</span>
                  <span className={'conv-pop-switch' + (keepAwake ? ' on' : '')} aria-hidden="true" />
                </button>
                {inSplit && window.autobot && window.autobot.closeSplit && (
                  <button type="button" className="conv-pop-item" onClick={() => { setMoreOpen(false); window.autobot.closeSplit(); }}>
                    <Icon name="SidebarRight" size={14} /> <span>Close split view</span>
                  </button>
                )}
                {conv && (
                  <>
                    <div className="conv-pop-sep" />
                    <button type="button" className="conv-pop-item danger" onClick={() => { setMoreOpen(false); onDeleteConv && onDeleteConv(); }}>
                      <Icon name="Trash" size={14} /> <span>Delete</span><kbd className="conv-pop-key">D</kbd>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="conv-pop-wrap" ref={overviewRef}>
            <button
              type="button"
              className={'icon-btn conv-env-btn conv-overview-btn' + (overviewOpen ? ' active' : '')}
              title="Overview — Review, Files, Terminal, Plugins, Subagents, Background Tasks"
              onClick={(e) => { e.stopPropagation(); setMoreOpen(false); setOverviewOpen((v) => !v); }}
            >
              <Icon name="BookText" size={15} />
              {(subCount > 0 || changedSummary.files.length > 0) && (
                <span className="conv-overview-badge">{subCount > 0 ? subCount : changedSummary.files.length}</span>
              )}
            </button>
            {overviewOpen && (
              <div className="conv-popover overview-pop" onClick={(e) => e.stopPropagation()}>
                <div className="conv-pop-head-row">
                  <span>Overview</span>
                  <button type="button" className="icon-btn" onClick={() => { setOverviewOpen(false); onToggleEnv && onToggleEnv(); }} title="Environment">
                    <Icon name="DotsVertical" size={13} />
                  </button>
                </div>
                <button type="button" className="conv-pop-item" onClick={() => { setOverviewOpen(false); onOpenReview && onOpenReview({ tools: allTools, checkpoints: allCheckpoints, checkpointId: (live && live.checkpointId) || 'latest', turnLabel: liveTurnLabel, scope: 'all' }); }}>
                  <Icon name="File" size={14} /> <span>Review</span>
                  {changedSummary.files.length > 0 && <span className="conv-pop-count">{changedSummary.files.length}</span>}
                </button>
                <button type="button" className="conv-pop-item" onClick={() => { setOverviewOpen(false); onTogglePane && onTogglePane('files'); }}>
                  <Icon name="Files" size={14} /> <span>Files</span>
                </button>
                <button type="button" className="conv-pop-item" onClick={() => { setOverviewOpen(false); onTogglePane && onTogglePane('terminal'); }}>
                  <Icon name="CommandLine" size={14} /> <span>Terminal</span>
                </button>
                <button type="button" className="conv-pop-item" onClick={() => { setOverviewOpen(false); onTogglePane && onTogglePane('mindmap'); }}>
                  <Icon name="Grid" size={14} /> <span>Mind Map</span>
                </button>
                <button type="button" className="conv-pop-item" onClick={() => { setOverviewOpen(false); onOpenPlugins && onOpenPlugins(); }}>
                  <Icon name="Plugin" size={14} /> <span>Plugins</span>
                  <Icon name="CaretRight" size={12} className="conv-pop-chev" />
                </button>
                <div className="conv-pop-sep" />
                <button
                  type="button"
                  className="conv-pop-item"
                  onClick={() => {
                    if (subCount > 0 && !subExpanded) {
                      setSubExpanded(true);
                    } else {
                      setOverviewOpen(false);
                      onTogglePane && onTogglePane('subagents');
                    }
                  }}
                >
                  <span>Subagents</span>
                  <span className="conv-pop-right">
                    <span className="conv-pop-num">{subCount}</span>
                    <Icon name={subExpanded ? 'CaretDown' : 'CaretRight'} size={12} className="conv-pop-chev-inline" />
                  </span>
                </button>
                {subExpanded && (
                  <div className="ov-sub-list">
                    {(subAgents || []).slice(0, 6).map((a) => (
                      <button
                        key={a.key}
                        type="button"
                        className="ov-sub-row"
                        onClick={() => { setOverviewOpen(false); onTogglePane && onTogglePane('subagents'); }}
                      >
                        <span className={'mc-dot ' + (a.status || 'done')} />
                        <span className="ov-sub-name">{a.name}</span>
                        {a.model && <span className="ov-sub-model">{a.model}</span>}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="ov-sub-open-all"
                      onClick={() => { setOverviewOpen(false); onTogglePane && onTogglePane('subagents'); }}
                    >
                      Open Subagents Panel ({subCount}) →
                    </button>
                  </div>
                )}
                <button type="button" className="conv-pop-item" onClick={() => { setOverviewOpen(false); onToggleRunLog && onToggleRunLog(); }}>
                  <span>Background Tasks</span>
                  <span className="conv-pop-right">
                    <span className="conv-pop-num">{bgTasksCount}</span>
                  </span>
                </button>
              </div>
            )}
          </div>

          <SecurityAuditButton convId={convId} Icon={Icon} ask={auditAsk} />
          <TurnOutline messages={messages} />
          <button
            type="button"
            className={'icon-btn conv-term-btn' + (sessionPaneType === 'terminal' ? ' active' : '')}
            title={sessionPaneType === 'terminal' ? 'Close the terminal' : "Open this chat's terminals on the right: each agent's live work, and your own"}
            aria-label="Terminal"
            aria-pressed={sessionPaneType === 'terminal'}
            data-testid="chat-terminal-btn"
            onClick={() => onTogglePane && onTogglePane(sessionPaneType === 'terminal' ? null : 'terminal')}
          >
            <Icon name="CommandLine" size={15} />
          </button>
          <button
            type="button"
            className={'icon-btn conv-env-btn' + (sessionPaneType ? ' active' : '')}
            title={sessionPaneType ? 'Toggle side pane' : 'Open side pane (Environment, Review, Subagents, Files)'}
            onClick={() => onTogglePane && onTogglePane()}
          >
            <Icon name="SidebarRight" size={15} />
          </button>
        </div>
      </div>
      {messages.length === 0 && !live && (
        <div className={'welcome' + (welcomeExtra ? ' has-quickstart' : '')}>
          <Logo size={56} />
          <h1>{timeGreeting()}</h1>
          <p className="muted">{T('welcome.prompt')}</p>
          {welcomeExtra}
        </div>
      )}
      {MessageComponent && conv && <ArchivedHistory conv={conv} MessageComponent={MessageComponent} onRestore={onRestoreArchive} messageProps={{ convId, cwd, uiSettings, copyMessage, editMessage, deleteMessage, retryMessage, forkFromMessage, shareFromMessage, onOpenReview, onPromptAction, onOpenInIde, onOpenMediaStudio, onConfigureMediaKey }} />}
      {drawnMessages}
      <KeepPlace box={chatRootRef} chat={convId} from={from} />{/* after them: their packs have grown before the place is set right */}
      {live && <div className="msg assistant">
        {(!uiSettings || uiSettings.showAvatars !== false) && <div className="avatar avatar-assistant"><Logo size={20} /></div>}
        <div className="body">
          <RunActivity live={live} thinking={thinking} startedAt={runStartedAt} swarmInfo={swarmInfo} subAgents={subAgents} waitingOk={waitingOk} />
          {Boolean((subAgents && subAgents.length > 0) || swarmInfo) && <TeamNotes swarmInfo={swarmInfo} subAgents={subAgents} onOpen={() => onTogglePane && onTogglePane('env')} />}
          {live.segments && live.segments.length > 0 ? (
            <SegmentView segments={live.segments} tools={live.tools} streaming liveLine />
          ) : (
            <>
              {live.tools.length > 0 && (
                <div className="tools">
                  <ToolGroup rows={live.tools.filter((t) => t !== liveLineCall(live.tools))} streaming />
                </div>
              )}
              {live.content ? <StreamingMarkdown text={live.content} /> : null}
            </>
          )}
          <LiveToolActivityCard tools={live.tools} streamingTool={live.streamingTool} paused={paused} waitingOk={waitingOk} ended={stepJustEnded(live)} describeTool={describeTool} Icon={Icon} />
          <PlanList tools={live.tools} live Icon={Icon} />
          <FilesChangedBar tools={live.tools} checkpoints={live.checkpoints} checkpointId={live.checkpointId} turnLabel={liveTurnLabel} convId={convId} subAgentCount={subCount} taskCount={bgTasksCount} onOpenReview={onOpenReview} onOpenSubagents={() => onTogglePane && onTogglePane('subagents')} onOpenRunLog={onToggleRunLog} streaming Icon={Icon} />
          {live.content === '' && live.tools.length === 0 && !thinking && <span className="cursor">▍</span>}
        </div>
      </div>}
      <PromptSuggestions provider={provider} messages={messages} enabled={Boolean(uiSettings && (uiSettings.promptSuggestions || uiSettings.summaryNextSteps))} withSummary={Boolean(uiSettings && uiSettings.summaryNextSteps)} busy={Boolean(live)} onPick={onPromptAction} />
      <div ref={bottomRef} />
      <ImageHoverPreview containerRef={chatRootRef} />
    </div>
  );
}

// A run is a sequence of steps: assistant text → tool rows → assistant text …
// Rendering that order (instead of "all tools, then one giant paragraph") is
// what makes a long agent run readable, and keeps separate steps from being
// glued into a single sentence.
// Example's transcript carries the model's reasoning as a collapsible block you
// can peek at, streaming live and folding to one line when done.
// Settings → Appearance → Default transcript view: normal | thinking | verbose.
function transcriptView() {
  try { return localStorage.getItem('autobot:transcriptView') || 'normal'; } catch (_) { return 'normal'; }
}

export function ThinkBlock({ text, streaming }) {
  const [open, setOpen] = useState(() => transcriptView() !== 'normal');
  const body = (text || '').slice(0, 24000);
  const preview = body.replace(/\s+/g, ' ').trim().slice(0, 88);
  return (
    <div className={'thinkblock' + (streaming ? ' streaming' : '')}>
      <button type="button" className="think-head" aria-expanded={open} onClick={() => setOpen(!open)} title={open ? 'Hide reasoning' : 'Show reasoning'}>
        <Icon name={streaming ? 'Spinner' : 'Sparkles'} size={13} className={streaming ? 'spin think-ico' : 'think-ico'} />
        <span className="think-verb">{streaming ? 'Thinking' : 'Thought'}</span>
        {!open && preview && <span className="think-preview">{preview}</span>}
        <Icon name={open ? 'CaretUp' : 'CaretRight'} size={12} className="think-caret" />
      </button>
      {open && <pre className="think-body">{body}</pre>}
    </div>
  );
}

export function ExportMenu({ conv, exportConv, T }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useDismiss(open, [ref], () => setOpen(false));
  return (
    <div className="export-wrap" ref={ref}>
      <button className="icon-btn" title={T('export.share')} onClick={() => setOpen(!open)}>
        <Icon name="Share" size={16} />
      </button>
      {open && (
        <div className="export-menu" onClick={(e) => e.stopPropagation()}>
          <div className="export-menu-head">{T('export.title')}</div>
          <button onClick={() => { setOpen(false); exportConv('html'); }}><Icon name="File" size={14} /> {T('export.html')} <span className="export-hint">{T('export.html.hint')}</span></button>
          <button onClick={() => { setOpen(false); exportConv('md'); }}><Icon name="FileAdd" size={14} /> {T('export.md')}</button>
          <button onClick={() => { setOpen(false); exportConv('json'); }}><Icon name="Code" size={14} /> {T('export.json')}</button>
        </div>
      )}
    </div>
  );
}

// ── Change accounting ──────────────────────────────────────────────────────
// Example summarises a run inline — "Ran 6 commands, read and edited
// opencode.json, 1 blocked +2 −2" — instead of dumping a column of tool JSON.
// The counters are derived from the args the model actually sent, so they can
// never drift from what hit disk.
// countLines / toolDelta live in LiveProgress.jsx (one copy); re-exported for existing importers.
export { countLines, toolDelta };

// BLOCKED_RE, isBlockedRow, groupKind and describeGroup live in src/utils/toolGroup.js (tested there).
export { BLOCKED_RE, isBlockedRow, groupKind, describeGroup };

export function DeltaChips({ added, removed }) {
  if (!added && !removed) return null;
  return (
    <span className="delta-chips" title={added + ' line(s) added, ' + removed + ' line(s) removed'}>
      {/* A zero side is noise ("+5 −0"): show only what changed (owner, 13 Dec: clean like opencode). */}
      {added ? <span className="delta-add">+{added}</span> : null}
      {removed ? <span className="delta-del">−{removed}</span> : null}
    </span>
  );
}

const clipText = (s, n) => {
  const t = String(s == null ? '' : s);
  return t.length > n ? t.slice(0, n) + '\n… ' + (t.length - n) + ' more characters' : t;
};

// An Edit rendered as the change it makes (− old / + new) rather than the JSON
// blob that encodes it. This is the difference between "the agent is working"
// and "I can see what it did".
export function DiffBlock({ oldText, newText, file }) {
  const MAX = 260;
  // Line by line, like the "+2 −1" on the row and the Review pane: lines that stay are not shown as removed and
  // added again. Of the unchanged lines, two stay on each side of a change.
  const ops = useMemo(() => lineDiff(oldText, newText), [oldText, newText]);
  const near = (i) => ops.slice(Math.max(0, i - 2), i + 3).some((o) => o.type !== 'ctx');
  const rows = [];
  ops.forEach((o, i) => { if (o.type !== 'ctx' || near(i)) rows.push({ ...o, i }); else if (rows.length && rows[rows.length - 1].type !== 'gap') rows.push({ type: 'gap', text: '⋯', i }); });
  if (rows.length && rows[rows.length - 1].type === 'gap') rows.pop();
  return (
    <div className="td-diff">
      {file ? <div className="td-file">{shortPath(file)}</div> : null}
      {rows.slice(0, MAX).map((o) => (
        <div key={o.i} className={'td-line ' + o.type}><span className="td-sign">{o.type === 'del' ? '−' : o.type === 'add' ? '+' : ' '}</span><span className="td-code">{o.text || ' '}</span></div>
      ))}
      {rows.length > MAX ? <div className="td-more">truncated for display — full text is in the file</div> : null}
    </div>
  );
}

export function ToolDetail({ t }) {
  const a = t.args || {};
  const name = String(t.name || '');
  // Item 93: a helper's report as its words (not the JSON blocks and frame Claude Code hands back).
  const out = toolResultDisplay(name, t.result, t); // item 93 F3: a SubagentHandback report on its Delegated row
  const body = [];
  if (name === 'Edit' || name === 'MultiEdit' || name === 'StrReplace') {
    const edits = Array.isArray(a.edits)
      ? a.edits
      : [{ old_string: a.old_string ?? a.old_str, new_string: a.new_string ?? a.new_str }];
    edits.forEach((e, i) => {
      body.push(
        <DiffBlock
          key={'e' + i}
          file={a.path || a.file_path}
          oldText={(e && (e.old_string ?? e.old_str)) ?? ''}
          newText={(e && (e.new_string ?? e.new_str)) ?? ''}
        />
      );
    });
  } else if (name === 'Write') {
    body.push(<DiffBlock key="w" file={a.path || a.file_path} oldText="" newText={a.content ?? ''} />);
  } else if (name === 'Bash') {
    body.push(
      <div key="c" className="td-cmd"><span className="td-prompt">$</span><span className="td-cmd-text">{clipText(a.command || a.cmd || '', 1200)}</span></div>
    );
  } else {
    const kv = Object.entries(a).filter(([, v]) => v != null && v !== '' && typeof v !== 'object');
    if (kv.length) {
      body.push(
        <dl key="kv" className="td-kv">
          {kv.slice(0, 12).map(([k, v]) => (
            <React.Fragment key={k}>
              <dt>{k}</dt>
              <dd>{clipText(v, 400)}</dd>
            </React.Fragment>
          ))}
        </dl>
      );
    }
  }
  return (
    <div className="tool-detail">
      {body}
      {/* 93 F1, F2: a helper's report is prose: it wraps and its Markdown is drawn as in the chat
          (renderMarkdown sanitizes); command output stays as it is, with its sideways scroll. */}
      {out ? (isHelperCall(name) || isHandbackCall(name)
        ? <MarkdownBlock className="tool-result is-report md" text={clipText(out, 6000)} />
        : <pre className="tool-result">{clipText(out, 6000)}</pre>) : null}
    </div>
  );
}

function ToolCardInner({ t }) {
  const [open, setOpen] = useState(false);
  const d = describeTool(t.name, t.args);
  const delta = toolDelta(t);
  const blocked = isBlockedRow(t);
  const status = t.status === 'error' ? 'error' : t.status === 'running' ? 'running' : 'done';
  let title = '';
  try { title = JSON.stringify(t.args || {}).slice(0, 400); } catch { title = ''; }
  return (
    <div className={'toolcard ' + status + (blocked ? ' blocked' : '')}>
      <div className="toolcard-head" onClick={() => setOpen(!open)} role="button" tabIndex={0} aria-expanded={open} onKeyDown={onActivateKey(() => setOpen(!open))}>
        <span className="tool-ico"><Icon name={d.icon} size={14} /></span>
        <span className="tool-name">{status === 'running' ? d.verb : status === 'error' ? failedVerb(d.verb, declinedResult(t.result || t.error)) : pastVerb(d.verb)}</span>
        {d.target ? <span className={'tool-args' + (d.words ? ' in-words' : '')} title={d.words ? d.target : title}>{d.target}</span> : <span className="tool-args" />}
        <DeltaChips added={delta.added} removed={delta.removed} />
        <span className="tool-state" title={status === 'error' ? 'Failed' : undefined}>
          {status === 'running' && <Icon name="Spinner" size={13} className="spin" />}
          {status === 'error' && <Icon name="Warning" size={13} />}
          {status === 'done' && <Icon name="Check" size={13} />}
        </span>
        <span className="caret"><Icon name={open ? 'CaretUp' : 'CaretRight'} size={11} /></span>
      </div>
      {open && <ToolDetail t={t} />}
    </div>
  );
}

// A run's tool calls collapse into one row you can open. Keeping every row
// expanded turned a 20-step run into a wall of cards and buried the answer.
function ToolGroupInner({ rows: raw, streaming }) {
  const rows = foldHandbacks(raw);
  const live = rows.some((t) => t.status === 'running');
  const [open, setOpen] = useState(() => transcriptView() === 'verbose');
  const info = describeGroup(rows, doneInWords);
  // Owner, 7 Dec 2026 ("you see how claude app updates all steps? must show like this"): while a
  // group runs, its one line names the step in progress, as in the Claude app; it reads
  // "Ran 6 commands" again when the step ends. Click to see every step.
  const cur = live && streaming ? [...rows].reverse().find((t) => t.status === 'running') : null;
  const curD = cur ? describeTool(cur.name, cur.args) : null;
  const headText = curD ? `${curD.verb}${curD.target ? ' ' + curD.target : ''}…` : info.text;
  if (!rows.length) return null; // nothing but its own list
  const onlyOne = rows.length === 1;
  // A single call is its own row — no summary header needed.
  if (onlyOne) return <ToolCard t={rows[0]} />;
  return (
    <div className={'toolgroup' + (live ? ' running' : '') + (open ? ' open' : '')}>
      <button type="button" className="toolgroup-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className="toolgroup-ico">
          {live ? <Icon name="Spinner" size={13} className="spin" /> : <Icon name="Wrench" size={13} />}
        </span>
        <span className="toolgroup-text" title={info.text}>{headText}{!live && info.failed > 0 ? <span className="toolgroup-failed">{info.failed === 1 ? 'one step did not work' : 'some steps did not work'}</span> : null}</span>
        <DeltaChips added={info.added} removed={info.removed} />
        {info.blocked > 0 ? <span className="toolgroup-blocked">{info.blocked} blocked</span> : null}
        <span className="toolgroup-count">{rows.length}</span>
        <span className="caret"><Icon name={open ? 'CaretUp' : 'CaretRight'} size={11} /></span>
      </button>
      {open && (
        <div className="toolgroup-rows">
          {rows.map((t) => <ToolCard key={t.id} t={t} />)}
        </div>
      )}
    </div>
  );
}

// ---------- Artifacts ----------
// Live interactive preview for artifact blocks (HTML/SVG/Mermaid/React/markdown),
// mirroring Claude Desktop's sandboxed artifact runtime. HTML/SVG/Mermaid render
// fully offline; React uses a sandboxed iframe with the app's own React (no CDN; JSX shows a
// "not available" message, since no JSX compiler ships with the app).
export function ArtifactPreview({ block }) {
  const lang = (block.lang || 'text').toLowerCase().trim();
  const code = block.code || '';
  const [mermaidSvg, setMermaidSvg] = useState('');
  const [mermaidErr, setMermaidErr] = useState('');
  // React / JSX / JS preview (hunt 43): the app's own React, no CDN; JSX gets a clear message.
  const isReact = lang === 'react' || lang === 'jsx' || lang === 'js';
  const reactPrep = useMemo(() => (isReact ? prepareReactArtifact(code) : null), [isReact, code]);
  const [reactLibs, setReactLibs] = useState(null);
  const [reactLibErr, setReactLibErr] = useState('');
  useEffect(() => {
    if (!isReact || !reactPrep || !reactPrep.ok || reactLibs) return undefined;
    let live = true;
    loadReactLibs().then((l) => { if (live) setReactLibs(l); }, (e) => { if (live) setReactLibErr(String((e && e.message) || e)); });
    return () => { live = false; };
  }, [isReact, reactPrep, reactLibs]);

  useEffect(() => {
    if (lang !== 'mermaid') return;
    let cancelled = false;
    setMermaidSvg('');
    setMermaidErr('');
    const id = 'mmd' + Math.random().toString(36).slice(2, 9);
    const isLightTheme = typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light';
    import('mermaid')
      .then((mod) => {
        const mermaid = mod.default || mod;
        if (cancelled) return;
        mermaid.initialize({ startOnLoad: false, theme: isLightTheme ? 'default' : 'dark', securityLevel: 'strict' });
        return mermaid.render(id, code);
      })
      .then((res) => {
        if (!cancelled && res && res.svg) setMermaidSvg(res.svg);
      })
      .catch((e) => {
        if (!cancelled) setMermaidErr(String((e && e.message) ? e.message : e));
      });
    return () => { cancelled = true; };
  }, [lang, code]);

  // Design canvas / slide deck: both are built by the main process (one source of
  // truth with the artifact window and print-to-PDF) and rendered in a sandbox.
  const canvasType = canvasKind(lang); // the same names (type keys and aliases) the main process builds a canvas for
  const isCanvas = !!canvasType;
  const [canvasDoc, setCanvasDoc] = useState('');
  const [canvasKey, setCanvasKey] = useState('');
  const [canvasTick, setCanvasTick] = useState(0);
  const canvasFrameRef = useRef(null);
  useEffect(() => {
    if (!isCanvas) return undefined;
    let live = true;
    setCanvasDoc('');
    const api = window.autobot;
    const p = api && api.artifactDocument
      ? api.artifactDocument({ name: block.label || '', language: lang, content: code })
      : Promise.resolve('');
    Promise.resolve(p)
      .then((h) => {
        if (!live || typeof h !== 'string') return;
        setCanvasDoc(h);
        // The document carries its own store key; the preview posts edits back
        // with that key so main writes the right slot.
        const m = /"key":"(canvas-[A-Za-z0-9-]+)"/.exec(h);
        setCanvasKey(m ? m[1] : '');
      })
      .catch(() => { /* leave the placeholder */ });
    return () => { live = false; };
  }, [isCanvas, lang, code, block.label, canvasTick]);

  // Edits made inside the preview (design artboards / slide deck) are posted to
  // the app window; persist them so the artifact window and every other surface
  // see one document.
  useEffect(() => {
    if (!isCanvas) return undefined;
    const onMsg = (ev) => {
      const d = ev && ev.data;
      if (!d || d.type !== 'helio:artifact-change' || !d.patch) return;
      // Only the preview iframe of this block may write; any other window is ignored.
      const frame = canvasFrameRef.current;
      if (!frame || !frame.contentWindow || ev.source !== frame.contentWindow) return;
      const api = window.autobot;
      if (!api || !api.artifactSave) return;
      const key = canvasKey;
      if (!key) return;
      try { api.artifactSave(key, d.patch).catch(() => {}); } catch (_) {}
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [isCanvas, canvasKey]);

  // A change made elsewhere (artifact window, another conversation) reloads this
  // preview from the store instead of drifting out of sync.
  useEffect(() => {
    if (!isCanvas) return undefined;
    const api = window.autobot;
    if (!api || !api.onArtifactSaved) return undefined;
    const off = api.onArtifactSaved((info) => {
      if (!canvasKey || !info || info.key !== canvasKey) return;
      setCanvasTick((n) => n + 1);
    });
    return typeof off === 'function' ? off : undefined;
  }, [isCanvas, canvasKey]);

  if (isCanvas) {
    if (!canvasDoc) return <div className="artifact-fallback muted">Building {canvasType === 'slides' ? 'deck' : 'canvas'}…</div>;
    return <iframe ref={canvasFrameRef} className="artifact-frame" title={lang + ' canvas'} sandbox="allow-scripts allow-modals allow-popups" srcDoc={canvasDoc} />;
  }
  if (lang === 'html' || lang === 'htm' || lang === 'xml') {
    return <iframe className="artifact-frame" title="artifact preview" sandbox="allow-scripts allow-forms allow-modals allow-popups" srcDoc={htmlArtifactDoc(code)} />;
  }
  if (lang === 'svg') {
    const clean = DOMPurify.sanitize(code, { USE_PROFILES: { svg: true, svgFilters: true } });
    return <iframe className="artifact-frame" title="artifact preview" sandbox="" srcDoc={svgArtifactDoc(clean)} />;
  }
  if (lang === 'mermaid') {
    if (mermaidErr) {
      return <div className="artifact-fallback"><p className="muted">Diagram render failed: {mermaidErr}</p><pre>{code}</pre></div>;
    }
    if (!mermaidSvg) return <div className="artifact-fallback muted">Rendering diagram…</div>;
    return <iframe className="artifact-frame artifact-mermaid" title="diagram preview" sandbox="" srcDoc={svgArtifactDoc(DOMPurify.sanitize(mermaidSvg, { USE_PROFILES: { svg: true, svgFilters: true } }))} />;
  }
  if (lang === 'markmap' || lang === 'mindmap') {
    const isLightTheme = typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light';
    return <MindMapView markdown={code} theme={isLightTheme ? 'light' : 'dark'} compact />;
  }
  if (isReact) {
    if (reactPrep && !reactPrep.ok) {
      return (
        <div className="artifact-fallback">
          <p className="muted">{reactPrep.jsx
            ? 'Live preview is not available for JSX: Akron does not include a JSX compiler, and the sandbox cannot load one from the web. Switch to Code to view the source (components written with React.createElement do preview).'
            : `Preview not available: ${reactPrep.error}`}</p>
        </div>
      );
    }
    if (reactLibErr) return <div className="artifact-fallback"><p className="muted">Preview not available: React could not be loaded ({reactLibErr}). Switch to Code to view the source.</p></div>;
    if (!reactLibs) return <div className="artifact-fallback muted">Loading React…</div>;
    return <iframe className="artifact-frame" title="artifact preview" sandbox="allow-scripts" srcDoc={reactIframeHtml(reactPrep.script, reactLibs)} />;
  }
  if (lang === 'markdown' || lang === 'md') {
    return <MarkdownBlock className="artifact-md md" text={code} />;
  }
  if (lang === 'text' || lang === 'txt') {
    return <pre className="artifact-plain">{code}</pre>;
  }
  return <div className="artifact-fallback"><p className="muted">No live preview for “{block.lang || 'text'}”. Switch to Code to view the source.</p></div>;
}

// ---------- Artifact sandboxes (hunt 43) ----------
// An srcdoc frame inherits the app window's CSP, which lets it connect to any http(s) address: a model's
// HTML artifact could fetch 127.0.0.1 ports with no click. Each artifact document now starts with its own
// CSP (both policies apply, so this only narrows): inline script and style, images, no network.
export const HTML_ARTIFACT_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";
export const REACT_ARTIFACT_CSP = HTML_ARTIFACT_CSP.replace("script-src 'unsafe-inline'", "script-src 'unsafe-inline' 'unsafe-eval'");

/** The HTML artifact with the CSP meta first in its head, before anything of the model's can run. */
export function htmlArtifactDoc(code, csp = HTML_ARTIFACT_CSP) {
  // The parser keeps this head; a <head>/<meta>/<script> of the model's that follows joins it (or the body)
  // after the CSP meta, so the policy governs every script in the document.
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"></head>${String(code == null ? '' : code)}`;
}

const REACT_IMPORT_RE = /^[ \t]*import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"];?[ \t]*$/gm;
// A React artifact runs as a plain script in the frame: React and ReactDOM are globals there. Imports of
// react / react-dom become local names, and exports become module.exports. Returns { script } or { error }.
export function reactModuleToScript(code) {
  let src = String(code == null ? '' : code);
  let bad = '';
  src = src.replace(/^[ \t]*import\s+['"][^'"]+\.css['"];?[ \t]*$/gm, '');
  src = src.replace(REACT_IMPORT_RE, (m, clause, from) => {
    const lib = /^react$/.test(from) ? 'React' : /^react-dom(?:\/client)?$/.test(from) ? 'ReactDOM' : '';
    if (!lib) { bad = bad || from; return m; }
    const out = [];
    const c = clause.trim();
    const ns = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(c);
    if (ns) return `const ${ns[1]} = ${lib};`;
    const def = /^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(c);
    if (def && def[1] !== lib) out.push(`const ${def[1]} = ${lib};`);
    const named = /\{([^}]*)\}/.exec(c);
    if (named) {
      const parts = named[1].split(',').map((x) => x.trim()).filter(Boolean)
        .map((x) => x.replace(/^type\s+/, '').replace(/\s+as\s+/, ': '));
      if (parts.length) out.push(`const { ${parts.join(', ')} } = ${lib};`);
    }
    return out.join(' ');
  });
  if (bad) return { error: `The preview can import only react and react-dom (this one imports "${bad}").` };
  if (/^[ \t]*import\s/m.test(src)) return { error: 'The preview can import only react and react-dom.' };
  let defName = '';
  src = src.replace(/^([ \t]*)export\s+default\s+((?:async\s+)?function\s*\*?\s*|class\s+)([A-Za-z_$][\w$]*)/m, (m, ind, kw, name) => { defName = name; return `${ind}${kw}${name}`; });
  src = src.replace(/^([ \t]*)export\s+default\s+/m, '$1module.exports.default = ');
  src = src.replace(/^([ \t]*)export\s*\{([^}]*)\};?/gm, (m, ind, list) => ind + list.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const [local, alias] = x.split(/\s+as\s+/);
    return `module.exports[${JSON.stringify((alias || local).trim())}] = ${local.trim()};`;
  }).join(' '));
  src = src.replace(/^([ \t]*)export\s+(?=(?:async\s+)?function\b|class\b|const\b|let\b|var\b)/gm, '$1');
  const tail = [
    defName ? `module.exports.default = ${defName};` : '',
    "if (!module.exports.default && typeof App !== 'undefined') module.exports.default = App;",
  ].filter(Boolean).join('\n');
  return { script: `${src}\n;${tail}\n` };
}

/**
 * Check a React artifact before running it. Akron bundles React but no JSX compiler, and the frame cannot
 * load one from the web (CSP), so JSX gets a clear "not available" message instead of a blank frame.
 * The script is only compiled here (new Function never calls it); it runs inside the sandbox.
 */
export function prepareReactArtifact(code) {
  const conv = reactModuleToScript(code);
  if (conv.error) return { ok: false, jsx: false, error: conv.error };
  try {
    // eslint-disable-next-line no-new-func
    new globalThis.Function('module', 'exports', 'require', 'React', 'ReactDOM', conv.script);
    return { ok: true, script: conv.script };
  } catch (e) {
    const jsx = /<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*)?\/?>|<>/.test(String(code || ''));
    return { ok: false, jsx, error: String((e && e.message) || e) };
  }
}

const scriptSafe = (js) => String(js || '').replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

/**
 * The sandboxed document for a React artifact: React and ReactDOM (the app's own copies, inlined: nothing
 * is fetched) and the component as a plain script (see prepareReactArtifact). `libs` is { react, reactDom }.
 */
export function reactIframeHtml(script, libs) {
  let b64 = '';
  try { b64 = btoa(unescape(encodeURIComponent(script))); } catch { b64 = btoa(script); }
  const L = libs || {};
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${REACT_ARTIFACT_CSP}">
<style>body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;margin:0;padding:16px;background:#fff;color:#111}.akron-err{color:#c00;white-space:pre-wrap;font-size:12px}</style>
<script>${scriptSafe(L.react)}<\/script>
<script>${scriptSafe(L.reactDom)}<\/script>
</head><body><div id="root"></div>
<script>
(function () {
  var root = document.getElementById('root');
  function show(msg) { var d = document.createElement('pre'); d.className = 'akron-err'; d.textContent = msg; root.replaceChildren(d); }
  if (!window.React || !window.ReactDOM) { show('React could not be loaded in the preview.'); return; }
  try {
    var src = decodeURIComponent(escape(atob('${b64}')));
    var module = { exports: {} };
    var req = function (n) { return /^react-dom/.test(String(n)) ? window.ReactDOM : window.React; };
    new Function('module', 'exports', 'require', 'React', 'ReactDOM', src).call(window, module, module.exports, req, window.React, window.ReactDOM);
    var App = module.exports.default || module.exports.App;
    if (typeof App !== 'function' && !(App && typeof App === 'object')) { show('No component found. Export one as default: export default function App() { ... }'); return; }
    window.ReactDOM.createRoot(root).render(window.React.createElement(App));
  } catch (e) { show('Render error: ' + (e && e.message ? e.message : e)); }
})();
<\/script></body></html>`;
}

// React and ReactDOM for the preview, read from the app's own node_modules (bundled as text, loaded once).
let reactLibsPromise = null;
export function loadReactLibs() {
  if (!reactLibsPromise) {
    reactLibsPromise = Promise.all([
      import('../../../node_modules/react/umd/react.production.min.js?raw'),
      import('../../../node_modules/react-dom/umd/react-dom.production.min.js?raw'),
    ]).then(([r, d]) => ({ react: r.default, reactDom: d.default }));
    reactLibsPromise.catch(() => { reactLibsPromise = null; });
  }
  return reactLibsPromise;
}
// ---------- end artifact sandboxes ----------

// ── Global search (Cmd/Ctrl+Shift+F) — Desktop transcript-search parity ──────
// Searches the conversation history in-memory (instant, no IPC) plus the
// project folder / notebooks / memory through the main process (ripgrep).
export function searchConversations(convs, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const c of convs || []) {
    const title = (c.title || '').toLowerCase();
    if (title.includes(q)) out.push({ kind: 'conv', convId: c.id, msgId: null, title: c.title || 'Untitled', text: c.title || '', ts: c.ts || 0 });
    for (const m of c.messages || []) {
      const text = String(m.content || '');
      const idx = text.toLowerCase().indexOf(q);
      if (idx >= 0) {
        const from = Math.max(0, idx - 70);
        out.push({ kind: 'conv', convId: c.id, msgId: m.id, role: m.role, title: c.title || 'Untitled', text: (from > 0 ? '…' : '') + text.slice(from, idx + 120).replace(/\s+/g, ' '), ts: m.ts || c.ts || 0 });
      }
    }
  }
  return out.sort((a, b) => (b.ts || 0) - (a.ts || 0));
}

export function SearchView({ convs, cwd, initialTab = 'search', provider = null, onOpenSessionLink, onOpenConv }) {
  const [tab, setTab] = useState(initialTab);
  const [q, setQ] = useState('');
  const [convHits, setConvHits] = useState([]);
  const [diskHits, setDiskHits] = useState([]);
  const [pastHits, setPastHits] = useState([]); // item 57g: saved sessions, full text, one row each
  const [busy, setBusy] = useState(false);
  const [searchErr, setSearchErr] = useState('');
  const [retryTick, setRetryTick] = useState(0);
  const [askQuestion, setAskQuestion] = useState('');
  const [askBusy, setAskBusy] = useState(false);
  const [askResult, setAskResult] = useState(null);
  const inputRef = useRef(null);
  useEffect(() => { setTab(initialTab || 'search'); }, [initialTab]);
  useEffect(() => { inputRef.current && inputRef.current.focus(); }, [tab]);
  useEffect(() => {
    setConvHits(searchConversations(convs, q));
    if (!q.trim()) { setDiskHits([]); setPastHits([]); setBusy(false); setSearchErr(''); return; } // a cancelled search never ends its own spinner
    let alive = true;
    setBusy(true);
    // Each search shows what it found as soon as it has it. The saved chats answer in a few ms; they used to stand back
    // until every file of the project had been searched too, in a large project most of a second.
    const word = q.trim();
    let open = 2;
    const done = () => { open -= 1; if (alive && !open) setBusy(false); };
    const soon = setTimeout(async () => {
      const r = window.autobot.sessionSearch && word.length >= 3 ? await window.autobot.sessionSearch(word, { limit: 15 }).catch(() => null) : null;
      if (alive) setPastHits((r && r.results) || []);
      done();
    }, 60);
    const t = setTimeout(async () => {
      try {
        const res = await window.autobot.searchAll({ query: word, cwd: cwd || '', limit: 60 });
        if (alive) { setDiskHits((res && res.hits) || []); setSearchErr(res && res.ok === false && res.error ? String(res.error) : ''); }
      } catch (e) { if (alive) { setDiskHits([]); setSearchErr((e && e.message) || 'Could not search files on disk.'); } }
      done();
    }, 220);
    return () => { alive = false; clearTimeout(soon); clearTimeout(t); };
  }, [q, convs, cwd, retryTick]);

  const runAskHistory = async () => {
    if (!askQuestion.trim() || !window.autobot || !window.autobot.askHistory) return;
    setAskBusy(true);
    try {
      const res = await window.autobot.askHistory({ question: askQuestion.trim(), provider });
      setAskResult(res);
    } catch (e) {
      setAskResult({ ok: false, error: (e && e.message) || 'Ask History failed' });
    } finally {
      setAskBusy(false);
    }
  };

  const total = convHits.length + diskHits.length + pastHits.length;
  return (
    <div className="searchview">
      <div className="ask-tabs">
        <button type="button" className={'mc-filter-pill' + (tab === 'search' ? ' on' : '')} onClick={() => setTab('search')}>Instant Search</button>
        <button type="button" className={'mc-filter-pill' + (tab === 'ask' ? ' on' : '')} onClick={() => setTab('ask')}>Ask History (SQLite FTS5)</button>
      </div>
      {tab === 'ask' ? (
        <div>
          <div className="search-bar">
            <Icon name="Search" size={16} />
            <input aria-label="Ask across past coding sessions"
              ref={inputRef}
              className="search-input"
              placeholder="Ask across past coding sessions (e.g. How did we fix OAuth callback?)"
              value={askQuestion}
              onChange={(e) => setAskQuestion(e.target.value)}
              onKeyDown={(e) => { if (e.nativeEvent.isComposing || e.keyCode === 229) return; if (e.key === 'Enter') runAskHistory(); }}
            />
            <button type="button" className="btn-mini primary" disabled={askBusy || !askQuestion.trim()} onClick={runAskHistory}>
              {askBusy ? 'Asking…' : 'Ask History'}
            </button>
          </div>
          {!askResult && <div className="search-empty">Searches indexed local JSONL session trajectories and cites clickable session:// step deep links.</div>}
          {askResult && !askResult.ok && <div className="duet-err">{askResult.error || 'Ask History failed.'}</div>}
          {askResult && askResult.ok && (
            <div className="ask-answer-box">
              <MarkdownBlock className="md" text={askResult.answer || ''} />
              {Array.isArray(askResult.citations) && askResult.citations.length > 0 && (
                <div className="ask-cite-list">
                  <div className="muted" style={{ fontSize: 11, fontWeight: 600 }}>Cited Session Steps</div>
                  {askResult.citations.map((c, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="ask-cite-btn"
                      onClick={() => (onOpenSessionLink ? onOpenSessionLink(c.deepLink) : onOpenConv(c.convId))}
                    >
                      <span className="search-hit-title">{c.label} · <code>{c.deepLink}</code></span>
                      <span className="search-hit-sub">{c.snippet}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="search-bar">
            <Icon name="Search" size={16} />
            <input aria-label="Search chats, files, notes, memory…" ref={inputRef} className="search-input" placeholder="Search chats, files, notes, memory…" value={q} onChange={(e) => setQ(e.target.value)} />
            {busy && <span className="search-busy" role="status">searching…</span>}
            <span className="search-count">{q.trim() ? total + ' result' + (total === 1 ? '' : 's') : ''}</span>
          </div>
          {!q.trim() && (
            <EmptyState
              className="search-empty"
              icon="Search"
              title="Search chats, files, notes, memory…"
              body="Type to search. Conversations are searched in memory; files, notebooks and memory on disk."
              actionLabel="Ask past sessions instead"
              onAction={() => setTab('ask')}
            />
          )}
          {q.trim() && !busy && searchErr && <ErrorState compact message={searchErr} onRetry={() => setRetryTick((n) => n + 1)} />}
          {q.trim() > '' && convHits.length > 0 && (
            <section className="search-group">
              <h4>Conversations</h4>
              {convHits.map((h, i) => (
                <button key={'c' + i} className="search-hit" onClick={() => onOpenConv(h.convId, h.msgId)}>
                  <span className="search-hit-title">{h.title}</span>
                  <span className="search-hit-sub">{h.role ? (h.role === 'user' ? 'you' : 'assistant') + ' · ' : ''}{h.text}</span>
                </button>
              ))}
            </section>
          )}
          {q.trim() > '' && pastHits.length > 0 && (
            <section className="search-group" data-testid="search-past-sessions">
              <h4>Past sessions (full text, also chats no longer loaded)</h4>
              {pastHits.map((h) => (
                <div key={'p' + h.convId} className="search-hit search-hit-past">
                  <button type="button" className="search-hit-open" onClick={() => onOpenConv(h.convId, h.msgId)} disabled={!(convs || []).some((c) => c && c.id === h.convId)} title="Open this chat">
                    <span className="search-hit-title">{h.title}{h.hits > 1 ? ` · ${h.hits} matches` : ''}</span>
                    <span className="search-hit-sub">{h.snippet}</span>
                  </button>
                  <button type="button" className="btn-mini" title="Start a new chat that picks up where this session stopped" onClick={() => window.dispatchEvent(new CustomEvent('akron:resume-session', { detail: { convId: h.convId } }))}>Resume in new chat</button>
                </div>
              ))}
            </section>
          )}
          {q.trim() > '' && diskHits.length > 0 && (
            <section className="search-group">
              <h4>Project files, notebooks &amp; memory</h4>
              {diskHits.map((h, i) => (
                <div key={'d' + i} className="search-hit search-hit-static">
                  <span className="search-hit-title">{h.kind === 'file' ? (h.rel || h.file) + ':' + h.line : h.kind === 'notebook' ? 'Notebook · ' + h.title : 'Memory'}</span>
                  <span className="search-hit-sub">{h.text}</span>
                </div>
              ))}
            </section>
          )}
          {q.trim() && !busy && total === 0 && (
            <EmptyState compact className="search-empty" icon="Search" title={<>No matches for “{q.trim()}”.</>} actionLabel="Clear search" onAction={() => setQ('')} />
          )}
        </>
      )}
    </div>
  );
}

export function ArtifactsView({ blocks, tools = [], cwd = '', onPromptAction, onOpenInIde, onOpenMediaStudio, onConfigureMediaKey }) {
  const [idx, setIdx] = useState(0);
  const [mode, setMode] = useState('preview'); // 'preview' | 'code'
  const block = blocks[idx];
  // Frame type manifests (🎨 Design / 📽️ Slides) come from main so the tab strip,
  // header and Open button use the same title/tint/icon as the artifact window.
  const langs = blocks.map((b) => String(b.lang || '').toLowerCase().trim());
  const typeMeta = useArtifactTypes(langs);
  const meta = block ? typeMeta[String(block.lang || '').toLowerCase().trim()] || null : null;
  // Tab labels read like Desktop: the explicit artifact name, else the frame
  // type ("Design"/"Slides"), else the fence language. A number is only added
  // when more than one artifact of that type exists, so the common case is a
  // clean "🎨 Design" instead of "🎨design #1".
  const tabLabels = useMemo(() => {
    const counts = {};
    for (const l of langs) counts[l] = (counts[l] || 0) + 1;
    const seen = {};
    return blocks.map((b) => {
      const l = String(b.lang || '').toLowerCase().trim();
      const mt = typeMeta[l];
      const base = b.label || (mt && mt.title) || b.lang || 'artifact';
      if ((counts[l] || 0) < 2) return base;
      seen[l] = (seen[l] || 0) + 1;
      return base + ' ' + seen[l];
    });
  }, [blocks, langs.join('|'), typeMeta]);
  let highlighted = '';
  if (block) {
    try {
      // No language: plain text, not a guess (item 38b).
      highlighted = block.lang && hljs.getLanguage(block.lang) ? hljs.highlight(block.code, { language: block.lang }).value : String(block.code || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    } catch {}
  }
  const canPreview = !!block && (['html', 'htm', 'xml', 'svg', 'mermaid', 'react', 'jsx', 'js', 'markdown', 'md', 'text', 'txt'].includes((block.lang || 'text').toLowerCase().trim()) || !!canvasKind(block.lang));
  return (
    <div className="panel artifacts">
      <h2>Artifacts</h2>
      <MediaDocCardList tools={tools} cwd={cwd} onPromptAction={onPromptAction} onOpenInIde={onOpenInIde} onOpenMediaStudio={onOpenMediaStudio} onConfigureMediaKey={onConfigureMediaKey} />
      {blocks.length === 0 && <p className="muted">No code artifacts yet. Ask Akron Code to write code and it will appear here.</p>}
      {blocks.length > 0 && (
        <>
          <div className="artifact-tabs">
            {blocks.map((b, i) => {
              const mt = typeMeta[String(b.lang || '').toLowerCase().trim()];
              return (
                <button key={i} className={i === idx ? 'on' : ''} onClick={() => { setIdx(i); setMode('preview'); }}
                  style={mt ? { '--artifact-tint': mt.tintColor } : undefined}
                  title={mt ? `${mt.title} · contract ${mt.contract}` : undefined}>
                  {mt && <span className="artifact-tab-emoji" aria-hidden="true">{mt.favicon}</span>}
                  {tabLabels[i]}
                </button>
              );
            })}
          </div>
          {block && (
            <div className="artifact-body">
              <div className="artifact-toolbar">
                {meta ? (
                  <div className="codeblock-head artifact-type-head" style={{ '--artifact-tint': meta.tintColor }}>
                    <span className="artifact-type-badge">
                      <Icon name={meta.icon || 'Artifacts'} size={14} />
                      {meta.title}
                    </span>
                    <span className="artifact-type-contract">contract {meta.contract}</span>
                    {meta.mcp && meta.mcp.length > 0 && (
                      <span className={meta.mcp.some((s) => s.available) ? 'artifact-cap on' : 'artifact-cap'} title={meta.mcp.some((s) => s.available) ? 'Save to Drive is available' : 'Connect Google Drive to save decks there'}>
                        {meta.mcp.some((s) => s.available) ? 'Drive ready' : 'Drive not connected'}
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="codeblock-head"><span>{block.lang}</span></div>
                )}
                <div className="artifact-toggle">
                  <button className={mode === 'preview' ? 'on' : ''} onClick={() => setMode('preview')} disabled={!canPreview}>Preview</button>
                  <button className={mode === 'code' ? 'on' : ''} onClick={() => setMode('code')}>Code</button>
                  <button className="copy-btn" data-code={encodeURIComponent(block.code)} onMouseDown={(e) => e.preventDefault()} onClick={(e) => { const btn = e.currentTarget; const c = decodeURIComponent(btn.dataset.code || ''); copyTextToClipboard(c).then((ok) => { if (!ok) return; btn.textContent = 'Copied!'; setTimeout(() => { btn.textContent = 'Copy'; }, 1200); }); }}>Copy</button>
                  <button onClick={() => window.autobot.openArtifactWindow({ name: block.label || '', language: block.lang, content: block.code })}>Open</button>
                  <button onClick={() => window.autobot.printToPdf({ defaultName: (block.label || 'artifact').replace(/[^\w.-]+/g, '_') + '.pdf', language: (block.lang || '').toLowerCase(), html: ['html', 'htm', 'svg'].includes((block.lang || '').toLowerCase()) ? block.code : undefined, content: block.code })}>PDF</button>
                  {block.path && onOpenInIde && <button data-testid="artifact-open-ide" title={block.path} onClick={() => onOpenInIde(block.path)}>Open in IDE</button>}
                </div>
              </div>
              {mode === 'code' || !canPreview ? (
                <pre><code className="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} /></pre>
              ) : (
                <ArtifactPreview block={block} />
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// Fetch frame type metadata once per distinct artifact language. Main resolves
// the manifest against the current install (flag overrides, connected MCP
// servers, local profile), so the badge never claims a capability that is off.
export function useArtifactTypes(langs) {
  const [map, setMap] = useState({});
  const seen = useRef({});
  const key = langs.filter(Boolean).join('|');
  useEffect(() => {
    const api = window.autobot;
    if (!api || !api.artifactType) return undefined;
    const want = key.split('|').filter(Boolean).filter((l) => !seen.current[l]);
    if (!want.length) return undefined;
    want.forEach((l) => { seen.current[l] = 'pending'; });
    let live = true;
    Promise.all(want.map((l) => Promise.resolve(api.artifactType({ language: l })).then((m) => [l, m]).catch(() => [l, null])))
      .then((pairs) => {
        if (!live) return;
        setMap((prev) => {
          const next = { ...prev };
          for (const [l, m] of pairs) { next[l] = m; seen.current[l] = m ? 'done' : 'none'; }
          return next;
        });
      });
    return () => { live = false; };
  }, [key]);
  return map;
}

// MemoryView extracted to src/features/WorkspacePanels.jsx

export { SKILL_SOURCE_LABELS, SKILL_SOURCE_ORDER, SkillsViewBody, PluginsViewBody, ExtensionsView, TerminalView } from './LibraryViews.jsx'; // moved out on 2 Dec 2026
export { AutomationsView as ScheduledViewBody, CADENCES } from '../AutomationsView.jsx';
// ---------- Claude Code (repo-aware) ----------
export function CodeView({ cwd, setCwd, permissions, setPermissions, T, convId }) {
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [diffOld, setDiffOld] = useState('');
  const [diffNew, setDiffNew] = useState('');
  const [diffRes, setDiffRes] = useState(null);

  const refresh = useCallback(async (dir) => {
    setLoading(true);
    try {
      const g = await window.autobot.gitInfo(dir || cwd || undefined);
      setInfo(g);
    } catch (e) {
      setInfo({ isRepo: false, error: String(e) });
    } finally {
      setLoading(false);
    }
  }, [cwd]);

  useEffect(() => { refresh(); }, [refresh]);

  const pickFolder = async () => {
    const id = convId !== undefined ? convId : loadJSON('autobot:activeId', null); // that key is shared by all windows
    const dir = await window.autobot.pickFolder();
    if (dir) {
      setCwd(dir, id || undefined); refresh(dir);
      if (id) window.autobot.setWorkspace(id, dir).then((r) => applyWorkspaceResult(r, (k) => { setCwd(k, id); refresh(k); })).catch(() => {});
    }
  };

  const runDiff = async () => {
    const d = await window.autobot.diff(diffOld, diffNew, 'edit');
    setDiffRes(d);
  };

  const counts = (info && info.counts) || {};

  return (
    <div className="panel code-panel">
      <div className="panel-head">
        <h2>{T('code.title')}</h2>
        <div className="code-head-actions">
          <button onClick={pickFolder}><Icon name="Folder" size={14} /> {T('code.openFolder')}</button>
          <button onClick={() => refresh()} disabled={loading}><Icon name="ArrowClockwise" size={14} /> {T('code.refresh')}</button>
        </div>
      </div>

      <div className="code-cwd muted">{cwd || '(no folder open)'}</div>

      <div className="code-perms">
        <span className="code-k">{T('code.permissions')}</span>
        <div className="seg seg-4">
          <button className={permissions === 'auto' ? 'on' : ''} onClick={() => setPermissions('auto')} title={T('code.permissions.autoHint')}>{T('code.permissions.auto')}</button>
          <button className={permissions === 'ask' ? 'on' : ''} onClick={() => setPermissions('ask')} title={T('code.permissions.askHint')}>{T('code.permissions.ask')}</button>
          <button className={permissions === 'acceptEdits' ? 'on' : ''} onClick={() => setPermissions('acceptEdits')} title={T('code.permissions.acceptEditsHint')}>{T('code.permissions.acceptEdits')}</button>
          <button className={permissions === 'plan' ? 'on' : ''} onClick={() => setPermissions('plan')} title={T('code.permissions.planHint')}>{T('code.permissions.plan')}</button>
          <button className={permissions === 'bypass' ? 'on' : ''} onClick={() => setPermissions('bypass')} title={T('perm.bypassDesc')}>{T('perm.bypass')}</button>
        </div>
      </div>
      <p className="muted code-perms-hint">{T('code.permissions.hint')}</p>

      {loading && <p className="muted">{T('code.loading')}</p>}

      {info && !info.isRepo && (
        <div className="code-norepo">
          <p><b>{T('code.noRepo')}</b></p>
          <p className="muted">{T('code.noRepo.hint')}</p>
        </div>
      )}

      {info && info.isRepo && (
        <div className="code-dash">
          <div className="code-row">
            <span className="code-k">{T('code.branch')}</span>
            <span className="code-v">
              <b>{info.branch}</b>
              {info.ahead > 0 && <span className="code-tag ahead">↑{info.ahead} {T('code.ahead')}</span>}
              {info.behind > 0 && <span className="code-tag behind">↓{info.behind} {T('code.behind')}</span>}
            </span>
          </div>
          {info.remote && (
            <div className="code-row"><span className="code-k">{T('code.remote')}</span><span className="code-v">{info.remote}</span></div>
          )}
          <div className="code-row">
            <span className="code-k">{T('code.changes')}</span>
            <span className="code-v">
              {counts.modified > 0 && <span className="code-chip m">{counts.modified} {T('code.modified')}</span>}
              {counts.added > 0 && <span className="code-chip a">{counts.added} {T('code.added')}</span>}
              {counts.deleted > 0 && <span className="code-chip d">{counts.deleted} {T('code.deleted')}</span>}
              {counts.untracked > 0 && <span className="code-chip u">{counts.untracked} {T('code.untracked')}</span>}
              {!counts.modified && !counts.added && !counts.deleted && !counts.untracked && <span className="muted">{T('code.clean')}</span>}
            </span>
          </div>

          {info.statusLines && info.statusLines.length > 0 && (
            <div className="code-status">
              <div className="code-k">{T('code.changes')}</div>
              <pre>{info.statusLines.join('\n')}</pre>
            </div>
          )}

          {info.commits && info.commits.length > 0 && (
            <div className="code-commits">
              <div className="code-k">{T('code.commits')}</div>
              <ul>
                {info.commits.map((c) => (
                  <li key={c.hash}><code>{c.hash.slice(0, 7)}</code> {c.message}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <div className="code-diff">
        <div className="code-k">{T('code.diff')}</div>
        <div className="code-diff-grid">
          <textarea aria-label="Old text" value={diffOld} onChange={(e) => setDiffOld(e.target.value)} placeholder="old text…" />
          <textarea aria-label="New text" value={diffNew} onChange={(e) => setDiffNew(e.target.value)} placeholder="new text…" />
        </div>
        <button onClick={runDiff}>{T('code.diff.run')}</button>
        {diffRes && (
          <div className="code-diff-out">
            {diffRes.hunks.map((h, i) => <div key={i} className={'diff-' + h.type}>{h.text}</div>)}
            <div className="muted">−{diffRes.removed} +{diffRes.added}</div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- Built-in Browser ----------
// `keys` is the chord in use (Settings › Shortcuts), read when the menu is drawn.
export const PANE_TAB_META = [
  { id: 'review', label: 'Review', icon: 'File', get keys() { return shortcutLabel('paneReview'); } },
  { id: 'doc', label: 'Preview', icon: 'Eye' },
  { id: 'subagents', label: 'Team', icon: 'GitBranch', get keys() { return shortcutLabel('paneSubagents'); } },
  { id: 'files', label: 'Files', icon: 'Files' },
  { id: 'terminal', label: 'Terminal', icon: 'CommandLine' },
  { id: 'browser', label: 'Browser', icon: 'Globe', get keys() { return shortcutLabel('paneBrowser'); } },
  { id: 'runlog', label: 'Background Tasks', icon: 'Activity', get keys() { return shortcutLabel('paneRunlog'); } },
  { id: 'sidechat', label: 'Side chat', icon: 'Chat', get keys() { return shortcutLabel('paneSideChat'); } },
  { id: 'env', label: 'Environment', icon: 'Laptop' },
  { id: 'specs', label: 'Specs', icon: 'Checklist' },
];

export function SubagentsPane({ subAgents = [], swarmInfo = null, swarmBoard = [] }) {
  const counts = { active: 0, done: 0, error: 0 };
  for (const a of subAgents) {
    if (a.status === 'running' || a.status === 'working' || a.status === 'waiting' || a.status === 'queued') counts.active++;
    else if (a.status === 'error') counts.error++;
    else counts.done++;
  }
  return (
    <div className="subagents-pane">
      <div className="sa-summary">
        <div className="sa-summary-title">
          <Icon name="GitBranch" size={15} />
          <span>Subagents</span>
          <span className="sa-count-pill">{subAgents.length}</span>
        </div>
        <div className="sa-summary-stats">
          {counts.active > 0 && <span className="mc-pill working">{counts.active} active</span>}
          {counts.done > 0 && <span className="mc-pill done">{counts.done} completed</span>}
          {counts.error > 0 && <span className="mc-pill err">{counts.error} error</span>}
        </div>
      </div>
      {subAgents.length === 0 && !swarmInfo ? (
        <div className="sa-empty">
          <Icon name="AgentsSimple" size={28} />
          <div className="sa-empty-title">No subagents yet in this turn</div>
          <div className="sa-empty-sub">When the agent delegates subtasks (`Task` / `Agent`) or starts a Swarm wave, every worker, model, failover, and board message appears here.</div>
        </div>
      ) : (
        <MissionControl subAgents={subAgents} swarmInfo={swarmInfo} swarmBoard={swarmBoard} />
      )}
    </div>
  );
}

// ---------- Session pane (Antigravity tabbed right pane) ----------
export function SessionPane({ icon, title, activeType, openTabs = [], onSelectTab, onCloseTab, badges = {}, width, onWidth, onHide, children }) {
  const dragRef = useRef(null);
  const startX = useRef(0);
  const startW = useRef(0);
  const [addOpen, setAddOpen] = useState(false);
  const addRef = useRef(null);
  useDismiss(addOpen, [addRef], () => setAddOpen(false));
  // The + stands near the window's edge when several tabs are open: its menu moves inside instead of being cut.
  const placeAddMenu = (menu) => { if (!menu) return; menu.style.marginInlineStart = '0px'; const r = menu.getBoundingClientRect(); const past = getComputedStyle(menu).direction === 'rtl' ? 8 - r.left : r.right - (window.innerWidth - 8); if (past > 0) menu.style.marginInlineStart = `${-Math.ceil(past)}px`; };
  const paneRef = useRef(null);
  const layout = usePaneLayout(paneRef);
  const vertical = layout.dock === 'top' || layout.dock === 'bottom';
  const [paneH, setPaneH] = useState(() => { try { return Number(localStorage.getItem('autobot:paneHeight')) || 340; } catch (_) { return 340; } });

  const onDragStart = (e) => {
    e.preventDefault();
    e.stopPropagation();
    startX.current = vertical ? e.clientY : e.clientX;
    startW.current = vertical ? paneH : width;
    // Its inner edge is on the other side when docked left, and once more when the page runs right to left.
    const mirrored = (layout.dock === 'left') !== (getComputedStyle(e.currentTarget).direction === 'rtl');
    const onMove = (ev) => {
      if (vertical) {
        const dy = ev.clientY - startX.current;
        const h = Math.max(180, Math.min(window.innerHeight - 220, startW.current + (layout.dock === 'top' ? dy : -dy)));
        setPaneH(h);
        try { localStorage.setItem('autobot:paneHeight', String(Math.round(h))); } catch (_) {}
        return;
      }
      const dx = startX.current - ev.clientX; // drag left widens, right narrows
      onWidth(Math.max(320, Math.min(900, startW.current + (mirrored ? -dx : dx))));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('pane-resizing', 'pane-resizing-v');
    };
    document.body.classList.add(vertical ? 'pane-resizing-v' : 'pane-resizing');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const tabIds = openTabs && openTabs.length ? openTabs : (activeType ? [activeType] : []);

  return (
    <div role="complementary" aria-label="Side pane" ref={paneRef} className={'session-pane dock-' + layout.dock + (layout.expanded ? ' is-expanded' : '')} style={layout.expanded ? undefined : (vertical ? { height: Math.max(160, Math.min(paneH, (typeof window !== 'undefined' ? window.innerHeight : 800) - 400)) } : { width })}>
      <div ref={dragRef} className="session-pane-divider" onMouseDown={onDragStart} title="Drag to resize" />
      <div className="session-pane-head">
        <div className="sp-tab-strip" role="tablist" aria-label="Side pane tabs">
          {tabIds.length > 0 ? tabIds.map((tid) => {
            const meta = PANE_TAB_META.find((m) => m.id === tid) || { id: tid, label: title, icon };
            const badge = badges[tid];
            return (
              <div
                key={tid}
                className={'sp-tab' + (tid === activeType ? ' on' : '')}
                role="tab"
                aria-selected={tid === activeType}
                tabIndex={tid === activeType ? 0 : -1}
                onKeyDown={onActivateKey(() => onSelectTab && onSelectTab(tid))}
                onClick={() => onSelectTab && onSelectTab(tid)}
                title={meta.label}
              >
                <Icon name={meta.icon} size={13} />
                <span className="sp-tab-label">{meta.label}</span>
                {badge > 0 && <span className="sp-tab-badge">{badge}</span>}
                <button
                  type="button"
                  className="sp-tab-x"
                  onClick={(e) => { e.stopPropagation(); if (onCloseTab) onCloseTab(tid); else if (onHide) onHide(); }}
                  title={'Close ' + meta.label}
                  aria-label={'Close ' + meta.label}
                >
                  <Icon name="X" size={11} />
                </button>
              </div>
            );
          }) : (
            <div className="sp-tab on">
              <Icon name={icon} size={14} />
              <span className="sp-tab-label">{title}</span>
              <button
                type="button"
                className="sp-tab-x"
                onClick={(e) => { e.stopPropagation(); if (onHide) onHide(); }}
                title={'Close ' + title}
                aria-label={'Close ' + title}
              >
                <Icon name="X" size={11} />
              </button>
            </div>
          )}
          <div className="sp-add-wrap" ref={addRef}>
            <button
              type="button"
              className={'icon-btn sp-add-btn' + (addOpen ? ' active' : '')}
              onClick={() => setAddOpen((v) => !v)}
              title="Open view tab (Review, Subagents, Files, Terminal, Browser)"
            >
              <Icon name="Add" size={14} />
            </button>
            {addOpen && (
              <div className="sp-add-menu" ref={placeAddMenu}>
                {PANE_TAB_META.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    className={'sp-add-item' + (m.id === activeType ? ' on' : '')}
                    onClick={() => { setAddOpen(false); onSelectTab && onSelectTab(m.id); }}
                  >
                    <Icon name={m.icon} size={13} />
                    <span>{m.label}</span>
                    {badges[m.id] > 0 && <span className="conv-pop-count">{badges[m.id]}</span>}
                    {m.keys && <kbd className="sp-add-keys">{platformKeys(m.keys)}</kbd>}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <PaneControls layout={layout} paneType={activeType} />
        <button type="button" className="icon-btn session-pane-hide" onClick={(e) => { e.stopPropagation(); onHide && onHide(); }} title={'Close ' + title} aria-label={'Close ' + title}><Icon name="X" size={15} /></button>
      </div>
      <div className="session-pane-body"><ErrorBoundary key={activeType || title}>{children}</ErrorBoundary></div>
    </div>
  );
}

// ---------- Subscription model list (Claude Max / ChatGPT / Antigravity / Grok) ----------
// A signed-in account can expose dozens of models — Antigravity returns 38 — which
// used to render as one flat, unscrollable column that buried the current pick.
// Group them by family, add a filter once the list gets long, cap the height with
// its own scroll, and scroll the active model into view on open.
export function ProvModelList({ list, picked, onPick, providerId = '' }) {
  const [q, setQ] = useState('');
  const boxRef = useRef(null);
  const selRef = useRef(null);

  // Grouping rule: the provider (this menu's account) is the ONLY shelf — the
  // same convention opencode uses. Sub-shelves by model family would re-slice a
  // single provider into Gemini/Claude/… headers, so instead every model in the
  // account renders in one natural-sorted list and the model's serving family
  // shows up as an inline tag only when the account mixes families.
  const famLabel = (g) => {
    const s = String(g || '').trim();
    if (!s) return '';
    const api = s.match(/^API_PROVIDER_([A-Za-z0-9_]+)$/);
    if (api) {
      const known = { openai: 'OpenAI', vertex: 'Vertex', anthropic: 'Anthropic', google: 'Google', azure: 'Azure' };
      return api[1].toLowerCase().split('_').filter(Boolean)
        .map((p) => known[p] || p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
    }
    return s.charAt(0).toUpperCase() + s.slice(1);
  };

  const { rows, total, mixed } = useMemo(() => {
    const query = q.trim().toLowerCase();
    const all = [];
    const fams = new Set();
    for (const raw of list || []) {
      const m = typeof raw === 'string' ? { id: raw, label: raw } : (raw || {});
      const id = String(m.id || '');
      if (!id) continue;
      const label = String(m.label || id);
      const fam = famLabel(m.group);
      if (fam) fams.add(fam);
      if (query && !(id.toLowerCase().includes(query) || label.toLowerCase().includes(query))) continue;
      all.push({ ...m, id, label, fam });
    }
    all.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }));
    return { rows: all, total: (list || []).length, mixed: fams.size > 1 };
  }, [list, q]);

  // Bring the selected model into view cleanly inside the list container without clipping the top row.
  useEffect(() => {
    const el = selRef.current, box = boxRef.current;
    if (!el || !box) return;
    const eb = el.getBoundingClientRect(), bb = box.getBoundingClientRect();
    if (eb.top < bb.top + 4) {
      box.scrollTop = Math.max(0, box.scrollTop - (bb.top - eb.top + 6));
    } else if (eb.bottom > bb.bottom - 4) {
      box.scrollTop += (eb.bottom - bb.bottom + 8);
    }
  }, [picked, total]);
  return (
    <div className="prov-models">
      {total > 12 && (
        <div className="prov-search">
          <Icon name="Search" size={12} />
          <input aria-label="Filter models…"
            className="prov-search-in"
            type="text"
            autoComplete="off"
            spellCheck={false}
            placeholder={`Filter ${total} models…`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {q && <button className="prov-search-x" onClick={() => setQ('')} title="Clear"><Icon name="X" size={11} /></button>}
        </div>
      )}
      <div className="prov-model-scroll" ref={boxRef}>
        {!total && <div className="prov-none">Loading models…</div>}
        {total > 0 && !rows.length && <div className="prov-none">No models match “{q}”.</div>}
        {rows.map((m) => {
          const on = picked === m.id;
          return (
            <button
              key={m.id}
              ref={on ? selRef : null}
              className={'model-opt prov-model' + (on ? ' on' : '')}
              title={m.id + (m.windowLabel ? ' · ' + m.windowLabel + ' context' : '')}
              onClick={() => onPick(m.id)}
            >
              <ModelLogo model={m.id} label={m.label} provider={m.fam || m.group || providerId} size={14} />
              <span className="model-opt-name">{m.label}</span>
              {m.tag && <span className="prov-model-tag">{m.tag}</span>}
              {mixed && m.fam && <span className="prov-model-fam">{m.fam}</span>}
              {on && <Icon name="Check" size={13} className="model-check" />}
              <span className="model-opt-prov">{m.windowLabel || ''}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ---------- Session model list (presets + locally-installed catalogs) ----------
// The FreeLLMAPI router alone contributes ~1050 installed models, and the menu
// used to render every one of them as a flat row in a 340 px box. Same shell as
// the subscription list: group by provider, filter when long, one capped scroll,
// and put the group holding the current pick first so it is visible on open.
const SESSION_SHELF_CAP = 6;

export function SessionModelList({ rows, isActive, renderRow }) {
  const [q, setQ] = useState('');
  const [expanded, setExpanded] = useState({});
  const [collapsedFams, setCollapsedFams] = useState({});
  const boxRef = useRef(null);
  const selRef = useRef(null);

  const groups = useMemo(() => {
    const query = q.trim().toLowerCase();
    const buckets = new Map();
    for (const r of rows || []) {
      if (query) {
        const hay = (String(r.label || '') + ' ' + String(r.model || '') + ' ' + String(r.prov || '') + ' ' + String((r.preset && r.preset.name) || '')).toLowerCase();
        if (!hay.includes(query)) continue;
      }
      const fam = String(r.prov || 'Other').replace(/\s*·\s*installed$/, '');
      if (!buckets.has(fam)) buckets.set(fam, { fam, installed: false, items: [] });
      const g = buckets.get(fam);
      if (/·\s*installed$/.test(String(r.prov || ''))) g.installed = true;
      g.items.push(r);
    }
    const list = Array.from(buckets.values());
    // Active group first, otherwise keep preset order (local → paid).
    const ai = list.findIndex((g) => g.items.some((r) => isActive(r)));
    if (ai > 0) list.unshift(list.splice(ai, 1)[0]);
    return list;
  }, [rows, q]);

  const total = (rows || []).length;
  const searching = !!q.trim();

  // A router catalog can be 1000+ models. Mounting all of them inside one
  // scroll box makes the shelf 35 000 px tall and the menu unusable, so each
  // shelf mounts a bounded slice — the current pick is pinned to the top of
  // its slice when it would otherwise fall outside it — and "Show all" opens
  // the rest on demand. A filter query lifts the cap.
  const shelf = (g) => {
    const cap = searching ? 400 : (expanded[g.fam] ? Infinity : SESSION_SHELF_CAP);
    if (!isFinite(cap) || g.items.length <= cap) return { shown: g.items, hidden: 0 };
    const ai = g.items.findIndex((r) => isActive(r));
    if (ai >= cap) {
      return { shown: [g.items[ai], ...g.items.slice(0, cap - 1)], hidden: g.items.length - cap, pinned: true };
    }
    return { shown: g.items.slice(0, cap), hidden: g.items.length - cap };
  };

  useEffect(() => {
    const el = selRef.current, box = boxRef.current;
    if (!el || !box) return;
    const eb = el.getBoundingClientRect(), bb = box.getBoundingClientRect();
    if (eb.top < bb.top || eb.bottom > bb.bottom) {
      box.scrollTop += (eb.top - bb.top) - (box.clientHeight - el.offsetHeight) / 2;
    }
  }, [q, total, expanded]);

  return (
    <>
      {total > 12 && (
        <div className="prov-search">
          <Icon name="Search" size={12} />
          <input aria-label="Filter models…"
            className="prov-search-in"
            type="text"
            autoComplete="off"
            spellCheck={false}
            placeholder={`Filter ${total} models…`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {q && <button className="prov-search-x" onClick={() => setQ('')} title="Clear"><Icon name="X" size={11} /></button>}
        </div>
      )}
      <div className="prov-model-scroll" ref={boxRef}>
        {total > 0 && !groups.length && <div className="prov-none">No models match “{q}”.</div>}
        {groups.map((g) => {
          const { shown, hidden, pinned } = shelf(g);
          const isCollapsed = !searching && !!collapsedFams[g.fam];
          return (
            <div key={g.fam} className="prov-fam">
              <button
                type="button"
                className="prov-fam-head"
                onClick={() => setCollapsedFams((c) => ({ ...c, [g.fam]: !c[g.fam] }))}
                aria-expanded={!isCollapsed}
              >
                <ModelLogo provider={g.fam} size={14} />
                <span className="prov-fam-name">{g.fam}</span>
                {g.installed && <span className="prov-model-tag">installed</span>}
                <span className="prov-fam-count">{g.items.length}</span>
                <Icon name={isCollapsed ? 'CaretDown' : 'CaretUp'} size={10} />
              </button>
              {!isCollapsed && shown.map((r) => {
                const active = isActive(r);
                const node = renderRow(r);
                if (!active) return node;
                return React.cloneElement(node, { ref: selRef });
              })}
              {!isCollapsed && hidden > 0 && (
                <button className="prov-more" onClick={() => setExpanded((e) => ({ ...e, [g.fam]: true }))}>
                  Show all {g.items.length} models{pinned ? ' · current pick pinned above' : ''}
                </button>
              )}
              {!isCollapsed && !hidden && expanded[g.fam] && g.items.length > SESSION_SHELF_CAP && !searching && (
                <button className="prov-more" onClick={() => setExpanded((e) => ({ ...e, [g.fam]: false }))}>
                  Show fewer
                </button>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

// ---------- Input bar (composer) — Example parity: model-selector pill bottom-left, attach + style + think + send right ----------
export const PERM_MODES = [
  { id: 'auto',        title: 'perm.auto',        desc: 'perm.autoDesc',        icon: 'LockOpen' },
  { id: 'ask',         title: 'perm.manual',      desc: 'perm.manualDesc',      icon: 'LockShield' },
  { id: 'acceptEdits', title: 'perm.acceptEdits', desc: 'perm.acceptEditsDesc', icon: 'Lock' },
  { id: 'plan',        title: 'perm.plan',        desc: 'perm.planDesc',        icon: 'Sliders' },
  { id: 'bypass',      title: 'perm.bypass',      desc: 'perm.bypassDesc',      icon: 'Keyboard' },
];
export const PERM_SHORT = { auto: 'perm.auto', ask: 'perm.manual', acceptEdits: 'perm.acceptEdits', plan: 'perm.plan', bypass: 'perm.bypass' };

export const BUILTIN_MENTION_AGENTS = [
  { name: 'verifier', kind: 'agent', description: 'Run independent tests & adversarial build verification' },
  { name: 'code-reviewer', kind: 'agent', description: 'Review pending changes for bugs, security & conventions' },
  { name: 'Explore', kind: 'agent', description: 'Fast codebase search & architecture trace subagent' },
  { name: 'Plan', kind: 'agent', description: 'Read-only planning & design subagent' },
];

export function EnvironmentPicker({ envState, onSwitchEnvironment, onOpenEnvironments }) {
  const [open, setOpen] = useState(false);
  const [sshOpen, setSshOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [execOpen, setExecOpen] = useState(''); // '' | 'container' | 'wsl' (EnvExecRows)
  const [sshQuery, setSshQuery] = useState('');
  const [sshDialog, setSshDialog] = useState(null); // null | { host } — host null = add new
  const wrapRef = useRef(null);
  useDismiss(open, [wrapRef], () => { setOpen(false); setSshOpen(false); setRemoteOpen(false); setExecOpen(''); });
  // Connecting goes through the dialog: it checks the host key and lets you pick the remote folder.
  const openSsh = (host) => { setOpen(false); setSshDialog({ host: host || null }); };

  const active = (envState && envState.active) || { kind: 'local', id: null, label: 'This Computer' };
  const isRemote = active.kind === 'ssh' || active.kind === 'remote';
  const nonLocal = active.kind !== 'local'; // SSH, remote, dev container or WSL
  const sshAll = [
    ...((envState && envState.sshConfigHosts) || []),
    ...((envState && envState.sshProfiles) || []),
  ];
  const sshFiltered = sshQuery.trim()
    ? sshAll.filter((h) => (`${h.name} ${h.host} ${h.username}`).toLowerCase().includes(sshQuery.trim().toLowerCase()))
    : sshAll;
  const remotes = (envState && envState.remoteProfiles) || [];

  return (
    <div className="env-picker-wrap" ref={wrapRef}>
      <button
        type="button"
        className={'env-picker-btn' + (nonLocal ? ' remote' : '')}
        onClick={() => { setOpen((v) => !v); setSshOpen(false); setRemoteOpen(false); setExecOpen(''); }}
        title="Switch execution environment (This Computer · SSH Host · Remote Server · Dev Container · WSL)"
      >
        <span className={'env-status-dot' + (nonLocal ? ' on' : '')} />
        <Icon name={envIcon(active.kind)} size={12} />
        <span>{active.label || 'This Computer'}</span>
        <Icon name="CaretDown" size={10} className="env-caret" />
      </button>

      {open && (
        <div className="env-menu" role="menu">
          <button
            type="button"
            className={'env-menu-row' + (active.kind === 'local' ? ' on' : '')}
            onClick={() => { onSwitchEnvironment && onSwitchEnvironment({ kind: 'local' }); setOpen(false); }}
          >
            <Icon name="Window" size={14} />
            <div className="env-menu-row-meta">
              <span className="env-menu-row-title">This Computer</span>
              <span className="env-menu-row-sub">Runs on this machine</span>
            </div>
            {active.kind === 'local' && <Icon name="Check" size={13} />}
          </button>

          <button
            type="button"
            className={'env-menu-row' + (active.kind === 'remote' || remoteOpen ? ' on' : '')}
            onClick={() => { setRemoteOpen((v) => !v); setSshOpen(false); setExecOpen(''); }}
          >
            <Icon name="Globe" size={14} />
            <div className="env-menu-row-meta">
              <span className="env-menu-row-title">Remote</span>
              <span className="env-menu-row-sub">{remotes.length ? `${remotes.length} configured server(s)` : 'Runs in a cloud environment'}</span>
            </div>
            <span style={{ opacity: 0.65 }}>›</span>
          </button>

          <button
            type="button"
            className={'env-menu-row' + (active.kind === 'ssh' || sshOpen ? ' on' : '')}
            onClick={() => { setSshOpen((v) => !v); setRemoteOpen(false); setExecOpen(''); }}
          >
            <Icon name="CommandLine" size={14} />
            <div className="env-menu-row-meta">
              <span className="env-menu-row-title">SSH Host</span>
              <span className="env-menu-row-sub">{sshAll.length ? `${sshAll.length} host(s) available` : 'Connect via SSH'}</span>
            </div>
            <span style={{ opacity: 0.65 }}>›</span>
          </button>

          <EnvExecRows
            envState={envState}
            openKind={execOpen}
            onToggle={(kind) => { setExecOpen((v) => (v === kind ? '' : kind)); setSshOpen(false); setRemoteOpen(false); }}
            onPick={(spec) => { setOpen(false); setExecOpen(''); if (onSwitchEnvironment) onSwitchEnvironment(spec); }}
            onOpenEnvironments={() => { setOpen(false); setExecOpen(''); if (onOpenEnvironments) onOpenEnvironments(); }}
          />

          {sshOpen && (
            <div className="env-flyout">
              <div className="env-flyout-search">
                <Icon name="Search" size={12} />
                <input aria-label="Search Hosts..."
                  value={sshQuery}
                  onChange={(e) => setSshQuery(e.target.value)}
                  placeholder="Search Hosts..."
                  autoFocus
                />
              </div>
              {sshFiltered.some((h) => h.source === 'ssh-config') && (
                <div className="env-flyout-sect">SSH Config</div>
              )}
              {sshFiltered.filter((h) => h.source === 'ssh-config').map((h) => (
                <button
                  key={h.id}
                  type="button"
                  className={'env-menu-row' + (active.kind === 'ssh' && active.id === h.id ? ' on' : '')}
                  onClick={() => openSsh(h)}
                >
                  <Icon name="CommandLine" size={13} />
                  <div className="env-menu-row-meta">
                    <span className="env-menu-row-title">{h.name}</span>
                    <span className="env-menu-row-sub">{h.username ? `${h.username}@` : ''}{h.host}</span>
                  </div>
                  {active.kind === 'ssh' && active.id === h.id && <Icon name="Check" size={12} />}
                </button>
              ))}
              {sshFiltered.some((h) => h.source !== 'ssh-config') && (
                <div className="env-flyout-sect">Saved Hosts</div>
              )}
              {sshFiltered.filter((h) => h.source !== 'ssh-config').map((h) => (
                <button
                  key={h.id}
                  type="button"
                  className={'env-menu-row' + (active.kind === 'ssh' && active.id === h.id ? ' on' : '')}
                  onClick={() => openSsh(h)}
                >
                  <Icon name="CommandLine" size={13} />
                  <div className="env-menu-row-meta">
                    <span className="env-menu-row-title">{h.name}</span>
                    <span className="env-menu-row-sub">{h.username ? `${h.username}@` : ''}{h.host}</span>
                  </div>
                  {active.kind === 'ssh' && active.id === h.id && <Icon name="Check" size={12} />}
                </button>
              ))}
              <div className="env-sep" />
              <button
                type="button"
                className="env-menu-row"
                onClick={() => openSsh(null)}
                data-testid="env-add-ssh"
              >
                <Icon name="Add" size={13} />
                <span className="env-menu-row-title">Add SSH / VPS Host…</span>
              </button>
            </div>
          )}

          {remoteOpen && (
            <div className="env-flyout">
              <div className="env-flyout-sect">Remote Servers</div>
              {remotes.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className={'env-menu-row' + (active.kind === 'remote' && active.id === r.id ? ' on' : '')}
                  onClick={() => { onSwitchEnvironment && onSwitchEnvironment({ kind: 'remote', id: r.id, cwd: r.remoteCwd || '' }); setOpen(false); }}
                >
                  <Icon name="Globe" size={13} />
                  <div className="env-menu-row-meta">
                    <span className="env-menu-row-title">{r.name}</span>
                    <span className="env-menu-row-sub">{r.url}</span>
                  </div>
                  {active.kind === 'remote' && active.id === r.id && <Icon name="Check" size={12} />}
                </button>
              ))}
              <div className="env-sep" />
              <button
                type="button"
                className="env-menu-row"
                onClick={() => { setOpen(false); onOpenEnvironments && onOpenEnvironments(); }}
              >
                <Icon name="Add" size={13} />
                <span className="env-menu-row-title">Connect to Remote Server...</span>
              </button>
            </div>
          )}
        </div>
      )}
      <SshHostDialog
        open={!!sshDialog}
        initialHost={sshDialog && sshDialog.host}
        onClose={() => setSshDialog(null)}
        onSwitchEnvironment={async (spec) => { if (onSwitchEnvironment) await onSwitchEnvironment(spec); }}
      />
    </div>
  );
}

export const ToolCard = React.memo(ToolCardInner);
export const ToolGroup = React.memo(ToolGroupInner);
export const ChatView = React.memo(ChatViewInner);
