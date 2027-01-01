import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { TerminalPanel } from '../../ide/TerminalPanel.jsx';
import { AGENTS } from '../firstrun/firstRun.js';
import '../../ide/ide.css';
import '../../styles/agent-terminal.css';
import { tildePath } from '../../utils/homePath.js';
import { sendDesktopNotification } from '../../utils/appHelpers.jsx';
import {
  canResume, startCommand, promptTitle, pasteSequence, readyToPaste, tookGiven, heldMessageNote, behindNote, createTermStatus, statusNotice, STATUS_TEXT,
} from '../../utils/agentTermSession.js';

// Item 63 (owner, 2 Dec 20:07: "Orca have CLI also chat mode"): the Terminal surface.
// The chat area shows the chosen agent's own command-line screen, exactly as it
// ships, started in the chat's folder. Akron's chat is one click away.
export const CLI_AGENTS = AGENTS.filter((a) => a.runtime);

/** Shell-safe start command for an agent's binary (absolute path when Akron installed it). */
export function agentCommand(agent, runtimes = []) {
  if (!agent) return '';
  const row = (runtimes || []).find((r) => r && r.id === agent.runtime);
  if (!row || row.source === 'missing') return '';
  // The binary Akron manages (absolute), so PATH order never picks another copy.
  // (Windows: what Akron installed is on its PATH by name; a Codex that came with an editor is not. Its terminal is PowerShell.)
  if (row.source === 'editor' && /^[A-Za-z]:\\/.test(row.binPath || '')) return `& '${row.binPath.replace(/'/g, "''")}'`;
  const bin = row.binPath && /^\//.test(row.binPath) ? row.binPath : (row.bin || '');
  if (!bin) return '';
  return /^[\w@%+=:,./-]+$/.test(bin) ? bin : `'${bin.replace(/'/g, `'\\''`)}'`;
}

// Owner, 3 Dec 01:40: "send to agent from terminal is not working". The terminal beside the chat
// never passed a handler to TerminalPanel, so its "Send to Agent" button did nothing. The selection
// (or the recent output) now goes to the chat's agent as a message.
export function terminalSnippetPrompt(text, label = 'terminal', cwd = '') {
  const body = String(text || '').replace(/\s+$/, '');
  if (!body.trim()) return '';
  const clipped = body.length > 8000 ? '…\n' + body.slice(-8000) : body;
  const where = cwd ? ` in ${tildePath(String(cwd))}` : '';
  return `From my terminal (${label}${where}):\n\`\`\`text\n${clipped}\n\`\`\`\nLook at this and tell me what it shows and what to do next.`;
}

// "Continue in chat" (item 63): the agents whose own session files Akron can read back.
export const CONTINUE_IN_CHAT = new Set(['claude', 'chatgpt']);

/** The line shown when Continue in chat finds nothing to bring back. */
export function continueInChatError(r, label) {
  const why = r && r.reason;
  if (why === 'nothing_new') return `Nothing new from ${label} yet: give it a task in the terminal first.`;
  if (why === 'not_supported') return `${label} does not keep a session Akron can read back.`;
  return (r && r.error) ? `Could not read the ${label} session: ${String(r.error).split('\n')[0]}` : `Could not read the ${label} session.`;
}

export function AgentTerminal({ cwd, agentId, convId = null, settings = null, takeDraft = null, giveBack = null, getSaid = null, onAgentChange, onSwitchToChat, onOpenAccounts, onSendToAgent, onContinueInChat, theme, Icon, inPane = false }) {
  const [runtimes, setRuntimes] = useState(null);
  const [run, setRun] = useState(0); // bump to restart the terminal
  const [fresh, setFresh] = useState(false); // "New session": do not reopen the chat's session
  const [installing, setInstalling] = useState('');
  const [pickOpen, setPickOpen] = useState(false);
  const pickRef = useRef(null);
  useEffect(() => {
    if (!pickOpen) return undefined;
    const close = (e) => { if (pickRef.current && !pickRef.current.contains(e.target)) setPickOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setPickOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [pickOpen]);
  const [installError, setInstallError] = useState('');
  // Where each agent's binary is, read from disk (fast); the full runtime list also asks
  // the network for new versions and is only the fallback for an older main process.
  const [looked, setLooked] = useState(false); // every agent has been looked for
  const loadRuntimes = async () => {
    const api = window.autobot || {};
    try {
      if (api.runtimeResolve) {
        // Each one as it arrives: a program that does not answer keeps only its own terminal waiting.
        await Promise.all(CLI_AGENTS.map(async (a) => {
          const r = await api.runtimeResolve(a.runtime).catch(() => null);
          const row = r && r.ok ? { id: a.runtime, bin: a.cli, binPath: r.bin, source: r.source, screenArgs: r.screenArgs || [] } : { id: a.runtime, source: 'missing' };
          setRuntimes((rows) => [...(rows || []).filter((x) => x && x.id !== a.runtime), row]);
        }));
        setLooked(true);
        return;
      }
      const r = api.runtimes ? await api.runtimes() : null;
      setRuntimes((r && r.runtimes) || []);
    } catch (_) { setRuntimes([]); }
    setLooked(true);
  };
  useEffect(() => { loadRuntimes(); }, []);
  // An agent Akron installs on demand (OpenCode, Cursor, Copilot): one click, Akron's own updater.
  const install = async (a) => {
    setInstalling(a.id); setInstallError('');
    try {
      const r = window.autobot && window.autobot.runtimesUpdate ? await window.autobot.runtimesUpdate(a.runtime, false) : null;
      if (r && r.ok === false) setInstallError(String(r.error || 'The download did not finish.').split('\n')[0]);
      await loadRuntimes();
      setRun((n) => n + 1);
    } catch (e) { setInstallError(String((e && e.message) || 'The download did not finish.').split('\n')[0]); } finally { setInstalling(''); }
  };
  const agent = CLI_AGENTS.find((a) => a.id === agentId) || CLI_AGENTS[0];
  const cmd = useMemo(() => agentCommand(agent, runtimes || []), [agent, runtimes]);
  const ready = looked || (runtimes || []).some((r) => r && r.id === agent.runtime);

  // "Continue in terminal": the session this chat used with this agent (Claude Code, Codex, OpenCode).
  const [resume, setResume] = useState(null); // null while asking
  useEffect(() => {
    let off = false;
    setResume(null);
    const api = window.autobot || {};
    if (!convId || !canResume(agent.id) || !api.cliResumeId) { setResume({ ok: false }); return undefined; }
    const said = ((getSaid && getSaid(convId)) || []).map((m) => ({ role: m.role, content: m.content })); // what its session missed goes along with the first message
    api.cliResumeId(convId, agent.id, said).then((r) => { if (!off) setResume(r || { ok: false }); }).catch(() => { if (!off) setResume({ ok: false }); });
    return () => { off = true; };
  }, [convId, agent.id]);

  // What this run starts with: the resume words, and a task typed in the chat's box (taken once).
  const [launch, setLaunch] = useState(null);
  const tookDraftRef = useRef(false);
  // What was written for the agent and has not reached it yet, by chat: Restart, New session and another agent take it along.
  const notInRef = useRef(new Map());
  const chatKey = convId || '';
  const giveBackRef = useRef(giveBack);
  giveBackRef.current = giveBack;
  const chatKeyRef = useRef(chatKey);
  chatKeyRef.current = chatKey;
  useEffect(() => () => { if (giveBackRef.current) for (const [chat, text] of notInRef.current) giveBackRef.current(chat, text); }, []); // closed, or another chat was opened: back into its own chat's box
  useEffect(() => {
    if (!ready || !cmd || resume === null) return;
    const resumeId = !fresh && resume.ok ? resume.sessionId : '';
    const dir = (resumeId && resume.cwd) || cwd || '';
    const key = `${agent.id}:${run}:${dir}:${resumeId}`;
    if (launch && launch.key === key) return;
    // Only when the terminal opens (not on Restart or a chat switch), so a half-typed chat message is not taken later.
    const prompt = (!tookDraftRef.current && takeDraft ? String(takeDraft() || '') : '') || notInRef.current.get(chatKey) || '';
    tookDraftRef.current = true;
    if (prompt) notInRef.current.set(chatKey, prompt);
    const plat = (typeof navigator !== 'undefined' && navigator.platform) || '';
    const missed = fresh ? {} : resume; // New session: on purpose without the chat
    const sc = startCommand({ bin: cmd, agentId: agent.id, resumeId, prompt, before: missed.before, platform: plat, screenArgs: ((runtimes || []).find((r) => r && r.id === agent.runtime) || {}).screenArgs });
    setLaunch({ key, dir, chat: chatKey, resumed: Boolean(resumeId), command: sc.command, paste: sc.paste, given: sc.paste ? '' : prompt, before: (sc.paste && missed.before) || '', note: missed.before && sc.paste ? '' : behindNote(missed.behind, agent.label), title: promptTitle(prompt) || agent.cli });
  }, [ready, cmd, resume, fresh, run, cwd, agent.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Akron's status for the agent's own screen, and a notification when it needs you or is done.
  const [status, setStatus] = useState('starting');
  const [backNote, setBackNote] = useState(''); // why Continue in chat brought nothing
  const [bringing, setBringing] = useState(false);
  const live = useRef({ pty: null, tracker: null, startedAt: 0, lastOut: 0, sawOut: false, paste: '', before: '' });
  const labelRef = useRef(agent.label);
  labelRef.current = agent.label;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const launchRef = useRef(launch);
  launchRef.current = launch;
  const statusRef = useRef('starting');
  const moveTo = useCallback((next) => {
    const prev = statusRef.current;
    if (prev === next) return;
    statusRef.current = next;
    setStatus(next);
    const n = statusNotice(prev, next, labelRef.current);
    if (n) sendDesktopNotification(n.kind, n.title, n.body, settingsRef.current, { convId });
  }, [convId]);
  // siNonce: the tab's shell-integration nonce; without it the tracker ignores the command marks
  // and the terminal could never read "Exited" / "Failed".
  const onStartTab = useCallback((id, siNonce = '') => {
    const l = launchRef.current || {};
    live.current = { pty: id, tracker: createTermStatus({ nonce: typeof siNonce === 'string' ? siNonce : '', command: l.command, resumed: l.resumed }), startedAt: Date.now(), waitFrom: Date.now(), lastOut: 0, sawOut: false, paste: l.paste || '', given: l.given || '', chat: l.chat || '', before: l.before || '', broughtTo: 0 };
    setBackNote(l.note || '');
    statusRef.current = 'starting';
    setStatus('starting');
  }, []);
  const onTyped = useCallback((id, data) => { const L = live.current; if (L.tracker && id === L.pty) L.tracker.typed(data); }, []);
  useEffect(() => {
    const api = window.autobot || {};
    const offData = api.onIdePtyData ? api.onIdePtyData((evt) => {
      const L = live.current;
      if (!evt || !L.tracker || evt.id !== L.pty) return;
      L.lastOut = Date.now(); L.sawOut = true;
      moveTo(L.tracker.feed(evt.data, L.lastOut));
    }) : () => {};
    const offExit = api.onIdePtyExit ? api.onIdePtyExit((evt) => {
      const L = live.current;
      if (evt && L.tracker && evt.id === L.pty) moveTo(L.tracker.exit(evt.exitCode || 0));
    }) : () => {};
    const iv = setInterval(() => {
      const L = live.current;
      if (!L.tracker) return;
      const now = Date.now();
      // A first prompt the CLI takes only in its input box: pasted once its screen is drawn and quiet.
      // Not into a question of its own (that would answer it) and not into the shell after it ended (that would run it).
      const hold = L.tracker.hold;
      if (hold === 'asks' || hold === 'starting') L.waitFrom = now; // the 20 s count from the program's own screen
      const held = L.paste || (L.given && hold === 'ended') ? heldMessageNote(hold === 'early' && now - L.startedAt < 3000 ? '' : hold, L.paste || L.given, labelRef.current) : '';
      if (held) { if (L.held !== held) { L.held = held; setBackNote(held); } if (hold === 'ended') { L.paste = ''; L.given = ''; } }
      // Given with the start line: nothing to paste, but to know when it is in.
      if (L.given && tookGiven({ hold, state: L.tracker.state, waitedMs: now - L.waitFrom, loading: L.tracker.loading })) { L.given = ''; notInRef.current.delete(L.chat); }
      if (L.paste && now - L.startedAt > 1500 && readyToPaste({ startedAt: L.waitFrom, lastOutputAt: L.lastOut, sawOutput: L.sawOut, now, quietMs: L.tracker.loading ? 5000 : 900, hold })) {
        const text = L.before + L.paste; const id = L.pty; L.paste = ''; notInRef.current.delete(L.chat);
        if (L.before) setResume((r) => (r && r.ok ? { ...r, behind: 0, before: '' } : r)); // this session knows them now, also after Restart; a new one would not
        if (L.held) { L.held = ''; setBackNote(''); }
        try { api.idePtyWrite({ id, data: pasteSequence(text) }); setTimeout(() => { try { api.idePtyWrite({ id, data: '\r' }); } catch (_) {} }, 80); } catch (_) {}
      }
      moveTo(L.tracker.tick(now));
    }, 500);
    return () => { offData(); offExit(); clearInterval(iv); };
  }, [moveTo]);

  // "Continue in chat": the turns since the terminal opened (or since the last time) join the chat.
  const continueInChat = async () => {
    const api = window.autobot || {};
    const L = live.current;
    if (!onContinueInChat || !api.cliTerminalTurns || !L.startedAt || bringing) return;
    setBringing(true); setBackNote('');
    try {
      const r = await api.cliTerminalTurns(agent.id, {
        sessionId: launch && launch.resumed && resume && resume.ok ? resume.sessionId : '',
        cwd: (launch && launch.dir) || cwd || '',
        since: L.startedAt,
        after: L.broughtTo || 0, // a second click brings only turns after the last one it brought
      });
      if (!r || !r.ok) { setBackNote(continueInChatError(r, agent.label)); return; }
      // The folder the terminal worked in: a chat made from it works there too (hand round 2, 1.7.58).
      const n = onContinueInChat({ messages: r.messages, sessionId: r.sessionId, agentId: agent.id, label: agent.label, cwd: r.cwd || (launch && launch.dir) || cwd || '' });
      if (n) L.broughtTo = Math.max(...r.messages.map((m) => Number(m.ts) || 0), L.broughtTo || 0);
    } catch (e) {
      setBackNote(continueInChatError({ error: (e && e.message) || String(e) }, agent.label));
    } finally { setBringing(false); }
  };
  const canBringBack = Boolean(onContinueInChat && CONTINUE_IN_CHAT.has(agent.id) && launch && cmd);

  return (
    <div className={'agent-term' + (inPane ? ' in-pane' : '')} data-testid="agent-terminal">
      <div className="agent-term-bar">
        {/* In the right pane (owner, 3 Dec 01:10: "the terminal should open on the right side, as in
            Orca") the chat stays beside it, so there is nothing to switch. */}
        {!inPane && (
          <div className="agent-term-seg" role="group" aria-label="How this chat looks">
            <button type="button" onClick={onSwitchToChat}>Chat</button>
            <button type="button" className="on" aria-pressed="true">Terminal</button>
          </div>
        )}
        {/* Akron's own menu, not a native <select> (hand test 21:15: a native popup cannot be
            driven like the rest of the app, and it looked unlike Akron's other menus). */}
        <div className="agent-term-pick" ref={pickRef}>
          <span>Agent</span>
          <button type="button" className="agent-term-pick-btn" aria-haspopup="menu" aria-expanded={pickOpen} aria-label="Agent in this terminal" onClick={() => setPickOpen((v) => !v)}>
            {agent.label} <span aria-hidden="true">▾</span>
          </button>
          {pickOpen && (
            <div className="agent-term-menu" role="menu">
              {CLI_AGENTS.map((a) => {
                const row = (runtimes || []).find((r) => r && r.id === a.runtime);
                const here = row && row.source && row.source !== 'missing';
                return (
                  <button key={a.id} type="button" role="menuitemradio" aria-checked={a.id === agent.id} className={a.id === agent.id ? 'on' : ''}
                    onClick={() => { setPickOpen(false); if (a.id !== agent.id) { if (onAgentChange) onAgentChange(a.id); setFresh(false); setRun((n) => n + 1); } }}>
                    <span>{a.label}</span>
                    <em>{!row && !looked ? '' : here ? (row.source === 'system' ? 'on this computer' : 'installed') : 'not installed'}</em>
                  </button>
                );
              })}
            </div>
          )}
        </div>
        {launch && cmd && <span className={'agent-term-status s-' + status} role="status" aria-live="polite" data-testid="agent-term-status"><i aria-hidden="true" />{STATUS_TEXT[status] || status}</span>}
        {launch && launch.resumed && <span className="agent-term-resumed" title="The terminal continues the session this chat used">Continues this chat</span>}
        <span className="agent-term-where" title={(launch && launch.dir) || cwd}>{(launch && launch.dir) || cwd ? tildePath(String((launch && launch.dir) || cwd)) : '~ (no folder chosen: your home folder)'}</span>
        {launch && launch.resumed && <button type="button" className="agent-term-btn" onClick={() => { setFresh(true); setRun((n) => n + 1); }} title="Start a new session instead of continuing this chat's">New session</button>}
        {canBringBack && <button type="button" className="agent-term-btn" data-testid="agent-term-continue-chat" disabled={bringing} onClick={continueInChat} title="Bring what you did here into the chat; the chat's next reply continues this session">{bringing ? 'Reading…' : 'Continue in chat'}</button>}
        <button type="button" className="agent-term-btn" onClick={() => setRun((n) => n + 1)} title="Start the agent again in a fresh terminal">Restart</button>
      </div>
      {backNote && <div className="agent-term-note" role="status">{backNote}<button type="button" aria-label="Dismiss" onClick={() => setBackNote('')}>×</button></div>}
      {(!ready || (cmd && !launch)) && <div className="agent-term-empty">Looking for {agent.label}…</div>}
      {ready && !cmd && (
        <div className="agent-term-empty">
          <p>{agent.label} is not installed on this computer yet.</p>
          <button type="button" className="primary" disabled={installing === agent.id} onClick={() => install(agent)}>{installing === agent.id ? `Installing ${agent.label}…` : `Install ${agent.label}`}</button>
          {installError && <p className="agent-term-err" role="alert">{installError}</p>}
          {onOpenAccounts && !agent.terminalOnly && <button type="button" className="cust-ghost-btn" onClick={onOpenAccounts}>Sign-ins and accounts</button>}
          {!inPane && <button type="button" className="cust-ghost-btn" onClick={onSwitchToChat}>Back to chat</button>}
        </div>
      )}
      {ready && cmd && launch && (
        <div className="agent-term-body">
          <TerminalPanel
            key={launch.key}
            cwd={launch.dir || undefined}
            theme={theme}
            Icon={Icon}
            initialCommand={launch.command}
            firstTabTitle={launch.title}
            onStartTab={onStartTab}
            onTyped={onTyped}
            onSendToAgent={onSendToAgent ? (txt, opts) => {
              const prompt = opts && opts.raw ? String(txt || '') : terminalSnippetPrompt(txt, agent.label, cwd);
              if (prompt) onSendToAgent(prompt);
            } : undefined}
          />
        </div>
      )}
    </div>
  );
}

export default AgentTerminal;
