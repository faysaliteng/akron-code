// Item 81 (owner, 4 Dec 05:00): "in the chat box 4 AI swarm is working, so on the right side if you
// open terminal then 4 different terminals with the exact input and output will show live … the user
// can interfere individually but the final result will come to the supervisor". One live, read-only
// terminal per agent working for this conversation, drawn from the same events as the chat
// (src/utils/agentTerminals.js), each with a box that steps in for that agent only.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import '../../styles/agent-live-terminals.css';
import {
  agentTerminalText, listAgentTerminals, subscribeAgentTerminals, noteAgentTerminal, seedAgentTerminal, seedTeamTerminals, chatTurns, agentCards,
  drawTables, wordWrap, waitingAgents,
} from '../../utils/agentTerminals.js';

const WORKING = new Set(['running', 'working', 'started', 'waiting', 'queued', 'planning', 'review', 'dispatch']);
const ENDED = new Set(['done', 'error', 'stopped', 'killed']);

function stateLabel(st) {
  if (!st) return '';
  if (st === 'asks') return 'needs your OK'; // item 81 F29: its call waits on the Allow card
  if (st === 'asks-answer') return 'needs your answer';
  if (WORKING.has(st)) return st === 'queued' ? 'waiting to start' : st === 'waiting' ? 'waiting' : 'working';
  if (st === 'done' || st === 'idle') return st === 'done' ? 'finished' : 'idle';
  return st; // error, stopped, killed
}

/** One read-only xterm showing an agent's output, live. */
function LiveTerm({ convId, agentKey, theme, onHasText }) {
  const hostRef = useRef(null);
  const hasTextRef = useRef(onHasText);
  hasTextRef.current = onHasText;
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return undefined;
    const isLight = theme === 'light';
    const term = new Terminal({
      disableStdin: true,
      cursorBlink: false,
      cursorStyle: 'bar',
      cursorInactiveStyle: 'none',
      fontSize: 12,
      lineHeight: 1.3,
      fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
      scrollback: 5000,
      theme: isLight
        ? { background: '#fafafa', foreground: '#18181b', cursor: '#fafafa', selectionBackground: '#05966933' }
        : { background: '#0e0e11', foreground: '#e4e4ea', cursor: '#0e0e11', selectionBackground: '#10b98133' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    // Tables in the agent's words are drawn at this card's width (item 81 F25) and lines break
    // between words (F27); when the width changes, the text is drawn again (once the resizing has
    // settled). A word still arriving is held a moment for the rest of it.
    const wrap = { col: 0, hold: '' };
    let holdTimer = null;
    const draw = (s) => {
      clearTimeout(holdTimer);
      const out = wordWrap(wrap, drawTables(s, term.cols), term.cols);
      if (wrap.hold) holdTimer = setTimeout(() => { holdTimer = null; term.write(wordWrap(wrap, '', term.cols, true)); }, 120);
      return out;
    };
    const drawAll = (s) => { clearTimeout(holdTimer); wrap.col = 0; wrap.hold = ''; return wordWrap(wrap, drawTables(s, term.cols), term.cols, true); };
    let cols = 0;
    let redrawTimer = null;
    const redraw = () => {
      redrawTimer = null;
      const all = agentTerminalText(convId, agentKey);
      if (all) { term.reset(); term.write(drawAll(all)); }
    };
    const refit = () => {
      try { if (el.clientWidth > 0 && el.clientHeight > 0) fit.fit(); } catch (_) {}
      if (cols && term.cols !== cols) { clearTimeout(redrawTimer); redrawTimer = setTimeout(redraw, 150); }
      cols = term.cols;
    };
    refit();
    const first = agentTerminalText(convId, agentKey);
    if (first) { term.write(drawAll(first)); if (hasTextRef.current) hasTextRef.current(true); }
    const off = subscribeAgentTerminals(convId, (k, s) => {
      if (k !== agentKey) return;
      if (s === null) { // the key was taken by the chat's next team run: draw it again from the start
        term.reset();
        const again = agentTerminalText(convId, agentKey);
        term.write(drawAll(again || ''));
        return;
      }
      term.write(draw(s));
      if (hasTextRef.current) hasTextRef.current(true);
    });
    let ro = null;
    try { ro = new ResizeObserver(() => refit()); ro.observe(el); } catch (_) {}
    return () => { off(); clearTimeout(redrawTimer); clearTimeout(holdTimer); if (ro) ro.disconnect(); try { term.dispose(); } catch (_) {} };
  }, [convId, agentKey, theme]);
  return <div className="agent-live-term" ref={hostRef} />;
}

function StepIn({ agent, runId, streaming, onSend, convId }) {
  const [text, setText] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const isMain = agent.key === 'main';
  // A card left "running" by a stopped turn takes no notes. The Supervisor waiting on its
  // workers ("supervising") does: its answer takes the note in (item 81 round 6).
  const working = Boolean(streaming) && (isMain || WORKING.has(agent.state) || agent.state === 'supervising');
  const canSend = working ? Boolean(runId) : isMain && Boolean(onSend);
  const placeholder = isMain
    ? (streaming ? `Tell ${agent.label} now (it reads it at its next step)…` : `Message ${agent.label}…`)
    : working ? `Note for ${agent.label} only…` : `${agent.label} is not working now`;
  const submit = async (e) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || busy || !canSend) return;
    setBusy(true); setMsg('');
    try {
      if (!working && isMain) {
        onSend(t);
        setText('');
      } else {
        const api = window.autobot || {};
        const r = api.steerAgent ? await api.steerAgent(runId, isMain ? 'main' : agent.steerTo, t) : await api.resume(runId, t);
        if (r && r.ok === false) setMsg(r.error || 'The note did not go.');
        else {
          // The chat's own agent says it in its terminal when the note arrives ('paused' event).
          if (!isMain) noteAgentTerminal(convId, agent.key, t, { label: `You, to ${agent.label}` });
          setText('');
        }
      }
    } catch (err) { setMsg(String((err && err.message) || err)); } finally { setBusy(false); }
  };
  return (
    <form className="agent-live-step" onSubmit={submit}>
      <input
        type="text"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={placeholder}
        disabled={!canSend || busy}
        aria-label={isMain ? `Message ${agent.label}` : `Note for ${agent.label}`}
        data-testid={`agent-step-${agent.key}`}
      />
      <button type="submit" disabled={!canSend || busy || !text.trim()}>{working ? 'Tell' : 'Send'}</button>
      {msg && <span className="agent-live-err" role="alert">{msg}</span>}
    </form>
  );
}

function AgentCard({ agent, convId, theme, runId, streaming, onSend, focused, onFocus, Icon, waits }) {
  const [hasText, setHasText] = useState(() => listAgentTerminals(convId).some((t) => t.key === agent.key && t.chars > 0));
  useEffect(() => { setHasText(listAgentTerminals(convId).some((t) => t.key === agent.key && t.chars > 0)); }, [convId, agent.key]);
  const live = agent.key === 'main' ? (streaming ? 'working' : 'idle') : agent.state;
  // While the turn runs, a card whose call waits for the person says so (item 81 F29).
  const st = waits && (agent.key === 'main' ? streaming : WORKING.has(live)) ? (waits === 'answer' ? 'asks-answer' : 'asks') : live;
  return (
    <section className={'agent-live' + (focused ? ' focused' : '')} data-testid={`agent-term-${agent.key}`} data-agent-key={agent.key} aria-label={`${agent.label}'s terminal`}>
      <header className="agent-live-head">
        <span className={'agent-live-dot ' + (WORKING.has(st) ? 'working' : /^asks/.test(st) ? 'asks' : st || 'idle')} aria-hidden="true" />
        <span className="agent-live-name" title={agent.label}>{agent.label}</span>
        {agent.role && <span className="agent-live-role">{agent.role}</span>}
        {agent.model && <span className="agent-live-model" title={agent.model}>{agent.model}</span>}
        <span className={'agent-live-state' + (/^asks/.test(st) ? ' asks' : '')}>{stateLabel(st)}</span>
        <button type="button" className="agent-live-btn" onClick={onFocus} title={focused ? 'Show every agent' : 'Show only this agent'} aria-label={focused ? 'Show every agent' : `Show only ${agent.label}`}>
          {Icon ? <Icon name={focused ? 'Collapse' : 'Expand'} size={12} /> : (focused ? '–' : '+')}
        </button>
      </header>
      <div className="agent-live-body">
        <LiveTerm convId={convId} agentKey={agent.key} theme={theme} onHasText={(v) => { if (v) setHasText(true); }} />
        {!hasText && (
          <div className="agent-live-empty">
            {agent.key === 'main'
              ? "Nothing yet. This chat's commands and their output show here as they run."
              : (ENDED.has(st) ? 'Nothing of its work was kept here: its report is in the chat.' : 'Nothing yet. Its commands and output show here as it works.')}
          </div>
        )}
      </div>
      {/* An agent of an earlier turn can take no note: no box (item 81 F16). */}
      {/* A card waiting for the person's OK still takes notes: the box gets its live state (F29). */}
      {!agent.earlier && !agent.noNotes && <StepIn agent={{ ...agent, state: /^asks/.test(st) ? live : st }} runId={runId} streaming={streaming} onSend={onSend} convId={convId} />}
    </section>
  );
}

export function AgentTerminals({ convId, messages, runId, streaming, subAgents, swarmInfo, mainLabel, theme, onSend, Icon, pendingPermissions, pendingQuestions }) {
  // F4: an empty terminal starts from the chat's saved messages (before its xterm first draws).
  const savedCount = Array.isArray(messages) ? messages.length : 0;
  useMemo(() => { try { seedAgentTerminal(convId, messages); } catch (_) {} }, [convId, savedCount]); // eslint-disable-line react-hooks/exhaustive-deps
  // The team's terminals start from what the chat saved of each worker and the Supervisor
  // (not while a run feeds them live).
  useMemo(() => { if (!streaming) { try { seedTeamTerminals(convId, subAgents, swarmInfo); } catch (_) {} } }, [convId, subAgents, swarmInfo, streaming]);
  // Which saved agents answered the latest turn and which earlier ones; older team runs get their
  // own terminals from what the chat saved of them (item 81 F15).
  const turns = useMemo(() => (streaming ? null : chatTurns(messages)), [convId, savedCount, streaming]); // eslint-disable-line react-hooks/exhaustive-deps
  useMemo(() => { if (turns && turns.earlierTeams.length) { try { seedTeamTerminals(convId, turns.earlierTeams, null); } catch (_) {} } }, [convId, turns]);
  const [tick, setTick] = useState(0);
  const [focus, setFocus] = useState(null);
  // Back from one agent to all: the list comes back at that agent's card, not at the top (F17).
  const backTo = useRef('');
  const listRef = useRef(null);
  useEffect(() => {
    if (focus || !backTo.current || !listRef.current) return;
    const key = backTo.current;
    backTo.current = '';
    const el = [...listRef.current.querySelectorAll('[data-agent-key]')].find((n) => n.getAttribute('data-agent-key') === key);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' });
  }, [focus]);
  const [showEarlier, setShowEarlier] = useState(false);
  // A terminal that appears (a helper not on a card yet) redraws the list.
  useEffect(() => {
    if (!convId) return undefined;
    const known = new Set(listAgentTerminals(convId).map((t) => t.key));
    return subscribeAgentTerminals(convId, (k) => { if (!known.has(k)) { known.add(k); setTick((n) => n + 1); } });
  }, [convId]);
  useEffect(() => { setFocus(null); setShowEarlier(false); }, [convId]);

  // The agents of the turn being worked on, then those of earlier turns (folded): agentCards.
  const agents = useMemo(() => agentCards(convId, { subAgents, swarmInfo, turns, mainLabel }), [convId, subAgents, swarmInfo, turns, mainLabel, tick]);
  const waits = useMemo(() => waitingAgents(convId, { permissions: pendingPermissions, questions: pendingQuestions }), [convId, pendingPermissions, pendingQuestions, tick]);

  if (!convId) {
    return <div className="agent-live-none">Start or open a chat: its agents' terminals show here.</div>;
  }
  const all = [...agents.list, ...agents.earlier];
  const focused = focus && all.find((a) => a.key === focus);
  const card = (a) => (
    <AgentCard
      key={a.key}
      agent={a}
      convId={convId}
      theme={theme}
      runId={a.earlier ? null : runId}
      streaming={a.earlier ? false : streaming}
      onSend={a.earlier ? null : onSend}
      focused={focus === a.key}
      waits={a.earlier ? null : waits.get(a.key) || null}
      onFocus={() => setFocus((f) => { if (f === a.key) { backTo.current = a.key; return null; } return a.key; })}
      Icon={Icon}
    />
  );
  if (focused) {
    return <div className="agent-lives one" data-testid="agent-terminals">{card(focused)}</div>;
  }
  return (
    <div ref={listRef} className={'agent-lives' + (agents.list.length === 1 && !agents.earlier.length ? ' one' : '')} data-testid="agent-terminals">
      {agents.list.map(card)}
      {agents.earlier.length > 0 && (
        <button type="button" className="agent-lives-earlier" aria-expanded={showEarlier} onClick={() => setShowEarlier((v) => !v)} data-testid="agent-terminals-earlier">
          {Icon ? <Icon name={showEarlier ? 'CaretDown' : 'CaretRight'} size={12} /> : null}
          <span>Earlier in this chat</span>
          <span className="agent-lives-earlier-n">{agents.earlier.length}</span>
        </button>
      )}
      {showEarlier && agents.earlier.map(card)}
    </div>
  );
}

export default AgentTerminals;

/**
 * The conversation's Terminal panel: the agents' live terminals, and the user's own terminal
 * (item 81 e: it stays the user's). The user's terminal starts only when first opened, then stays
 * running while hidden, so switching back and forth never ends its session.
 */
export function ConversationTerminals({ convId, renderMine, ...agentProps }) {
  const [view, setView] = useState('agents');
  const [mineStarted, setMineStarted] = useState(false);
  const show = (v) => { if (v === 'mine') setMineStarted(true); setView(v); };
  return (
    <div className="conv-terms" data-testid="conv-terminals">
      <div className="conv-terms-tabs" role="tablist" aria-label="Terminals of this chat">
        <button type="button" role="tab" aria-selected={view === 'agents'} className={view === 'agents' ? 'on' : ''} onClick={() => show('agents')} data-testid="conv-terms-agents">Agents</button>
        <button type="button" role="tab" aria-selected={view === 'mine'} className={view === 'mine' ? 'on' : ''} onClick={() => show('mine')} data-testid="conv-terms-mine">Your terminal</button>
      </div>
      <div className="conv-terms-body" hidden={view !== 'agents'}>
        <AgentTerminals convId={convId} {...agentProps} />
      </div>
      {mineStarted && <div className="conv-terms-body" hidden={view !== 'mine'}>{renderMine()}</div>}
    </div>
  );
}
