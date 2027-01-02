import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useVoiceDictation } from '../../voice';
import { ask, hasVoice } from '../../live-voice/client.js';
import { createLiveAppend } from '../../live-voice/live-insert.mjs';
import { voiceEngineOf, voiceLangOf } from '../../live-voice/settings.mjs';
import { useSwoopDiveListen } from '../../hooks/useSwoopDiveListen';
import { takeSettingsFocus } from '../../utils/settingsFocus.js';

/**
 * SwoopDive: Akron's own computer-use agent (macOS and Windows). Lives in Settings → Permissions & Privacy under
 * the SwoopDive toggle, and is the owner's hands-on console: a task (typed or spoken through
 * Akron's voice path), background or drive mode, Run / Stop / Resume, the live event log,
 * per-app grants and the audit trail. SwoopDive has one way of working: it streams the screen to a
 * realtime model and runs its commands as they arrive; without such a key it says so. The agent itself runs in the main process
 * (the swoopdive/ package); this panel only talks to it over `window.autobot.swoopdive`.
 */
const call = (op, payload) => (window.autobot && window.autobot.swoopdive ? window.autobot.swoopdive(op, payload || {}) : Promise.resolve({ ok: false, error: 'SwoopDive is not available in this window.' }));

function fmtTime(ms) { try { return new Date(ms).toLocaleTimeString(); } catch (_) { return ''; } }

/** Sits right above the SwoopDive switch: `/swoopdive` opens Settings here, not at the top of a very long page. */
export function SwoopDiveAnchor() {
  const ref = useRef(null);
  useEffect(() => {
    const timers = [];
    // Twice: the cards above it load their lists after the page is drawn and push it down.
    const go = () => { if (takeSettingsFocus('swoopdive')) for (const ms of [60, 700]) timers.push(setTimeout(() => { if (ref.current) ref.current.scrollIntoView({ block: 'start' }); }, ms)); };
    go();
    window.addEventListener('akron:settings-focus', go);
    return () => { window.removeEventListener('akron:settings-focus', go); timers.forEach(clearTimeout); };
  }, []);
  return <span ref={ref} data-testid="swoopdive-anchor" aria-hidden="true" />;
}

export function SwoopDivePanel({ settings = null, setNotice = null }) {
  const [task, setTask] = useState('');
  const [app, setApp] = useState('');
  const [mode, setMode] = useState('drive');
  const [status, setStatus] = useState(null);
  const [events, setEvents] = useState([]);
  const [grants, setGrants] = useState([]);
  const [marks, setMarks] = useState([]); // what is dealt with already in jobs over many things
  const [memory, setMemory] = useState({ facts: [], ways: [], off: false }); // what it keeps for later jobs
  const [sends, setSends] = useState('auto'); // 'ask': before something goes out or costs money, it waits for a yes
  const [audit, setAudit] = useState([]);
  const [showAudit, setShowAudit] = useState(false);
  const [ptt, setPtt] = useState(false);
  const warmedAt = useRef(0);
  const [speak, setSpeak] = useState(false);
  const [answersSystem, setAnswersSystem] = useState(!settings || settings.deepdiveSystemQuestions !== false); // what is saved comes with the status
  const [listenOn, setListenOn] = useState(false);
  const [steerText, setSteerText] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const taskRef = useRef(null);
  const running = !!(status && status.loop && status.loop.running);
  const paused = !!(status && status.loop && status.loop.paused);
  const canLive = !!(status && status.live && status.live.any);

  const refresh = useCallback(async () => {
    const s = await call('status');
    // The push-to-talk box mirrors the main process: it stays registered across panel mounts.
    if (s && s.ok) { setStatus(s); setGrants(s.grants || []); setPtt(!!(s.voice && s.voice.ptt)); if (typeof s.answersComputer === 'boolean') setAnswersSystem(s.answersComputer); if (typeof s.speak === 'boolean') setSpeak(s.speak); }
    const m = await call('marks'); if (m && m.ok) setMarks(m.list || []);
    const k = await call('memory'); if (k && k.ok) setMemory({ facts: k.facts || [], ways: k.ways || [], off: !!k.off });
    const g = await call('sends'); if (g && g.ok) setSends(g.sends);
  }, []);
  const loadAudit = useCallback(async () => { const r = await call('audit', { limit: 25 }); if (r && r.ok) setAudit((r.entries || []).slice().reverse()); }, []);

  useEffect(() => { refresh(); }, [refresh]);
  // Pre-warm while the user is still typing or speaking: the helper, the first look and the live session (at most once every 20 s; no picture is sent).
  const warm = useCallback(() => {
    if (!status || !status.enabled || !status.supported || running) return;
    if (Date.now() - warmedAt.current < 20000) return;
    warmedAt.current = Date.now();
    call('warm', { app: app.trim() }).catch(() => {});
  }, [status, running, app]);
  useEffect(() => { if (status && status.enabled) warm(); }, [status && status.enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (task.trim()) warm(); }, [task]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving the panel lets go of the global push-to-talk key: a registered shortcut swallows that key in
  // every app, and with no panel there is nothing that shows it is on.
  useEffect(() => () => { call('voice', { action: 'ptt-off' }).catch(() => {}); }, []);
  useEffect(() => { if (showAudit) loadAudit(); }, [showAudit, loadAudit]);

  const [spokenTask] = useState(() => createLiveAppend(setTask));
  const voice = useVoiceDictation({
    engine: voiceEngineOf(settings),
    lang: voiceLangOf(settings),
    by: 'swoopdive',
    onLive: spokenTask.text,
    onTranscript: (t) => { spokenTask.end(t); call('voice', { action: 'listening', on: false }); },
    onError: (m) => { if (setNotice) setNotice(m, { kind: 'warning' }); call('voice', { action: 'listening', on: false }); },
  });
  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  // Listening while the agent works (full duplex): speech pauses the run at once, the words steer it.
  // While the screen is streamed to a realtime model, the microphone goes into the same session (PCM16, 16 kHz).
  const streamingRef = useRef(false);
  streamingRef.current = !!(status && status.live && status.live.streaming);
  const onAudio = useCallback((frame, rate) => {
    if (!streamingRef.current) return;
    const step = rate / 16000;
    const n = Math.floor(frame.length / step);
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) { const v = Math.max(-1, Math.min(1, frame[Math.floor(i * step)])); out[i] = v < 0 ? v * 32768 : v * 32767; }
    let bin = ''; const bytes = new Uint8Array(out.buffer);
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    call('audio', { pcm16: btoa(bin) }).catch(() => {});
  }, []);
  const listen = useSwoopDiveListen({
    engine: voiceEngineOf(settings),
    lang: voiceLangOf(settings),
    speaking, onAudio,
    onInterrupt: () => { call('interrupt', { why: 'you spoke' }).catch(() => {}); if (hasVoice()) ask('hush'); try { window.autobot && window.autobot.stopSpeak && window.autobot.stopSpeak(); } catch (_) {} },
    onUtterance: (t) => { call('steer', { text: t }).then((r) => { setEvents((l) => [...l.slice(-79), { at: Date.now(), type: 'swoopdive', kind: 'heard', text: t, action: r && r.action }]); }).catch(() => {}); },
    onError: (m) => { if (setNotice) setNotice(m, { kind: 'warning' }); },
  });
  const listenRef = useRef(listen);
  listenRef.current = listen;
  useEffect(() => { if (listenOn && listen.state === 'off') listen.start(); if (!listenOn && listen.state !== 'off') listen.stop(); }, [listenOn]); // eslint-disable-line react-hooks/exhaustive-deps

  // Events from the main process: the run's progress and the push-to-talk hotkey.
  useEffect(() => {
    if (!window.autobot || !window.autobot.onEvent) return undefined;
    return window.autobot.onEvent((evt) => {
      if (!evt) return;
      if (evt.type === 'swoopdive' && evt.kind === 'sends') { setSends(evt.sends); return; }
      if (evt.type === 'swoopdive' && evt.kind === 'noted') { refresh(); return; } // a correction became a note: the list below shows it
      if (evt.type === 'swoopdive' && ['waits', 'quiet', 'rests', 'agent', 'asks_first', 'rings'].includes(evt.kind)) return; // for the chats, and for the host alone
      if (evt.type === 'swoopdive') {
        if (!['frame', 'model_text', 'warm_closed'].includes(evt.kind) && !(evt.kind === 'paused' && evt.still)) setEvents((list) => [...list.slice(-79), { at: Date.now(), ...evt }]); // these have no line of their own
        if (evt.kind === 'ended' || evt.kind === 'action' || evt.kind === 'started' || evt.kind === 'paused' || evt.kind === 'resumed') refresh();
        if (evt.kind === 'ended' && showAudit) loadAudit();
        if (evt.kind === 'ended') { setListenOn(false); setSpeaking(false); }
        if (evt.kind === 'say') { setSpeaking(true); setTimeout(() => setSpeaking(false), Math.min(12000, 1500 + String(evt.text || '').length * 60)); }
      } else if (evt.type === 'swoopdive-ptt') {
        const v = voiceRef.current;
        if (evt.listening) { if (v.state === 'idle') v.start(); } else if (v.state === 'recording') v.stop();
      }
    });
  }, [refresh, loadAudit, showAudit]);


  const run = async () => {
    if (!task.trim()) { if (setNotice) setNotice('Tell SwoopDive what to do first.'); return; }
    const r = await call('run', { task: task.trim(), app: app.trim(), mode, speak });
    if (!r || !r.ok) {
      const why = (r && r.error) || 'SwoopDive could not start.';
      if (setNotice) setNotice(why, { kind: 'warning' }); // without a kind it showed a green tick
      setEvents((l) => [...l.slice(-79), { at: Date.now(), type: 'swoopdive', kind: 'ended', status: 'failed', message: why, pane: (r && r.pane) || '' }]); // it stays readable after the notice is gone
    }
    refresh();
  };
  const steer = async () => {
    const t = steerText.trim();
    if (!t) return;
    setSteerText('');
    const r = await call('steer', { text: t });
    setEvents((l) => [...l.slice(-79), { at: Date.now(), type: 'swoopdive', kind: 'heard', text: t, action: r && r.action }]);
  };
  useEffect(() => { if (settings && typeof settings.deepdiveSystemQuestions === 'boolean') setAnswersSystem(settings.deepdiveSystemQuestions); }, [settings && settings.deepdiveSystemQuestions]);
  const pickAnswersSystem = async (on) => {
    setAnswersSystem(on);
    try { await window.autobot.setSettings({ deepdiveSystemQuestions: on }); } catch (e) { setAnswersSystem(!on); if (setNotice) setNotice(String((e && e.message) || e), { kind: 'warning' }); }
  };
  const pickSpeak = async (on) => {
    setSpeak(on);
    try { await window.autobot.setSettings({ deepdiveSpeak: on }); } catch (e) { setSpeak(!on); if (setNotice) setNotice(String((e && e.message) || e), { kind: 'warning' }); }
  };
  const pickBackend = async (v) => {
    try { await window.autobot.setSettings({ deepdiveLiveBackend: v }); } catch (e) { if (setNotice) setNotice(String((e && e.message) || e), { kind: 'warning' }); }
    refresh();
  };
  const stop = async () => { await call('stop', { reason: 'user' }); refresh(); };
  const resume = async () => { await call('resume'); refresh(); };
  const see = async () => { const r = await call('see', {}); if (r && r.ok) { setEvents((l) => [...l.slice(-79), { at: Date.now(), type: 'swoopdive', kind: 'view', elements: r.elements.length, app: r.app }]); } else if (setNotice) setNotice((r && r.error) || 'Could not read the screen.'); };
  const togglePtt = async () => {
    if (ptt) { await call('voice', { action: 'ptt-off' }); setPtt(false); return; }
    const r = await call('voice', { action: 'ptt-on' });
    if (r && r.ok) setPtt(true); else if (setNotice) setNotice((r && r.error) || 'The push-to-talk key could not be registered.');
  };
  const holdStart = () => { if (voice.state === 'idle') { call('voice', { action: 'listening', on: true }); voice.start(); } };
  const holdEnd = () => { if (voice.state === 'recording') voice.stop(); };
  const pickSends = async (value) => { const r = await call('sends', { value }); if (r && r.ok) setSends(r.sends); else if (setNotice) setNotice((r && r.error) || 'That could not be saved.', { kind: 'warning' }); };
  const forget = async (payload) => { const r = await call('memory', payload); if (r && r.ok) setMemory({ facts: r.facts || [], ways: r.ways || [], off: !!r.off }); };
  const forgetMarks = async () => { const r = await call('marks', { action: 'clear' }); if (r && r.ok) setMarks(r.list || []); };
  const revoke = async (g) => { const r = await call('grants', { action: 'revoke', app: g.bundleId || g.name || g.key }); if (r && r.ok) setGrants(r.grants || []); };

  const helperOk = status && status.helper ? status.helper.available !== false : null;

  return (
    <div className="swoopdive-panel" data-testid="swoopdive-panel" data-running={running ? '1' : undefined} style={{ border: '1px solid var(--border, #2a3a35)', borderRadius: 8, padding: '10px 12px', margin: '6px 0 10px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong>SwoopDive</strong>
        <span className="muted" data-testid="swoopdive-state">
          {!status ? 'Checking…' : !status.supported ? 'Works on macOS and Windows' : running ? (paused ? 'Paused: let go of the mouse and it goes on' : 'Working') : canLive ? 'Ready' : 'Needs a live-video model'}
          {status && status.loop && status.loop.runId ? ` · ${status.loop.frames || 0} frames · ${status.loop.actions || 0} actions` : ''}
        </span>
        {running && status && status.live && status.live.streaming && <span data-testid="swoopdive-streaming" title="Your screen is being streamed to the realtime model for this task only" style={{ color: 'var(--danger, #e5484d)', fontWeight: 600 }}>● streaming screen</span>}
        {canLive && <span className="muted" data-no-i18n>{status.live.backend}{status.live.model ? ` · ${status.live.model}` : ''}</span>}
        {helperOk === false && <span className="muted">The native helper is not available.</span>}
      </div>
      {status && status.enabled && !canLive && <p data-testid="swoopdive-needs-key" style={{ margin: '6px 0' }}>A run from this page needs a live-video model: add an OpenAI or Gemini key. In a chat, SwoopDive works with the model you picked there.</p>}
      <p className="muted" style={{ margin: '6px 0' }}>While a task runs, SwoopDive sees your whole screen, sends its pictures to the realtime model and works with a pointer of its own in any app or browser. Your task is the permission: it does not ask at each step, waits 3 seconds before it pays or deletes for good something you did not name, and pays only when your own words ask for that. On a Mac you can go on working in other apps; clicking or typing in the app it works in pauses it. On Windows any click or key of yours pauses it. Escape twice stops it.</p>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 4, margin: '8px 0' }}>Before something goes out or costs money
        <select data-testid="swoopdive-sends-setting" value={sends} onChange={(e) => pickSends(e.target.value)} style={{ width: '100%', margin: 0 }}>
          <option value="auto">Auto: what you ask for is also sent, posted or bought</option>
          <option value="ask">Ask first: it stops, tells you what is ready, and waits for your yes</option>
        </select>
      </label>
      <textarea
        ref={taskRef}
        data-testid="swoopdive-task"
        aria-label="What should SwoopDive do? For example: open Notes and write a note titled Groceries with milk and eggs"
        value={task}
        onChange={(e) => setTask(e.target.value)}
        placeholder="What should SwoopDive do? For example: open Notes and write a note titled Groceries with milk and eggs"
        rows={2}
        style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical' }}
        disabled={running}
      />
      <div className="row" style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap', margin: '6px 0' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 180px', minWidth: 0 }}>App (optional)<input value={app} onChange={(e) => setApp(e.target.value)} placeholder="Notes" disabled={running} style={{ width: '100%', margin: 0, boxSizing: 'border-box' }} /></label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 180px', minWidth: 0 }}>Mode
          <select value={mode} onChange={(e) => setMode(e.target.value)} disabled={running} style={{ width: '100%', margin: 0 }}>
            <option value="drive">Drive: clicks and types</option>
            <option value="background">Background: only the app's own controls</option>
          </select>
        </label>
        {status && status.live && status.live.has && status.live.has.openai && status.live.has.gemini && (
          <label title="Which of your two keys SwoopDive uses. The pictures of your screen go to that company while a task runs." style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: '1 1 180px', minWidth: 0 }}>Live model
            <select data-testid="swoopdive-backend" value={status.live.backend === 'gemini' ? 'gemini' : 'openai'} onChange={(e) => pickBackend(e.target.value)} disabled={running} style={{ width: '100%', margin: 0 }}>
              <option value="openai" data-no-i18n>OpenAI</option>
              <option value="gemini" data-no-i18n>Gemini</option>
            </select>
          </label>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {!running && <button type="button" className="btn-mini" data-testid="swoopdive-run" onClick={run} disabled={!canLive}>Run SwoopDive</button>}
        {running && <button type="button" className="btn-mini" data-testid="swoopdive-stop" onClick={stop}>Stop SwoopDive</button>}
        {running && paused && mode === 'drive' && <button type="button" className="btn-mini" onClick={resume}>Resume</button>}
        <button type="button" className="btn-mini" data-testid="swoopdive-see" onClick={see} disabled={running}>Show element overlay</button>
        <button
          type="button"
          className={'btn-mini mic-btn' + (voice.state !== 'idle' ? ' ' + voice.state : '')}
          data-testid="swoopdive-talk"
          onMouseDown={holdStart}
          onMouseUp={holdEnd}
          onMouseLeave={holdEnd}
          onTouchStart={holdStart}
          onTouchEnd={holdEnd}
          disabled={running}
          title="Hold to talk; let go to transcribe into the task box"
        >
          {voice.state === 'recording' ? `Listening… ${voice.seconds}s` : voice.state === 'transcribing' ? 'Transcribing…' : 'Hold to talk'}
        </button>
        <label className="check" title="Control+Space anywhere: press to start listening, press again to stop"><input type="checkbox" checked={ptt} onChange={togglePtt} /> Push-to-talk key (⌃Space)</label>
        <label className="check" title="Keep the microphone open while SwoopDive works: speaking pauses it at once; 'stop' ends the run, 'wait' holds it, anything else steers the next step. Transcribed on this machine; nothing is recorded." data-testid="swoopdive-listen"><input type="checkbox" checked={listenOn} onChange={(e) => setListenOn(e.target.checked)} /> {listen.state === 'hearing' ? 'Hearing you…' : listen.state === 'transcribing' ? 'Understanding…' : 'Listen while working'}</label>
        <label className="check" title="Read SwoopDive's short replies aloud (on-device voice)."><input type="checkbox" checked={speak} onChange={(e) => pickSpeak(e.target.checked)} disabled={running} /> Speak replies</label>
      </div>
      <label className="check" style={{ marginTop: 6 }} title="Permissions and password windows of the system. On: SwoopDive works there as in any other window. Off: they stay yours, SwoopDive presses nothing there and waits for your answer when it can't go on without it." data-testid="swoopdive-system-questions"><input type="checkbox" checked={answersSystem} onChange={(e) => pickAnswersSystem(e.target.checked)} /> Let SwoopDive answer what the computer itself asks</label>
      {running && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }} data-testid="swoopdive-steer">
          <input value={steerText} onChange={(e) => setSteerText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') steer(); }} placeholder="Tell it something while it works: 'wait', 'stop', or 'use the second result'" style={{ flex: 1 }} aria-label="Tell SwoopDive something while it works" />
          <button type="button" className="btn-mini" onClick={steer}>Send</button>
        </div>
      )}
      {events.length > 0 && (
        <div data-testid="swoopdive-log" style={{ marginTop: 8, maxHeight: 160, overflow: 'auto', fontSize: 12, fontFamily: 'ui-monospace, Menlo, monospace', background: 'rgba(0,0,0,0.12)', borderRadius: 6, padding: '6px 8px' }}>
          {events.slice().reverse().map((e, i) => (
            <div key={i}>
              <span className="muted">{fmtTime(e.at)}</span>{' '}
              {e.kind === 'started' && <span><span>run started:</span> <span data-no-i18n>{e.task}</span>{e.app ? <> <span>in</span> <span data-no-i18n>{e.app}</span></> : null} <span>{e.background ? '(background)' : '(drive)'}</span></span>}
              {e.kind === 'turn' && <span><span>turn</span> <span data-no-i18n>{e.turn}</span>: <span data-no-i18n>{e.elements}</span> <span>elements</span>{e.app && e.app.name ? <> <span>in</span> <span data-no-i18n>{e.app.name}</span></> : null}{e.imageHeld ? <> <span>(image held: password field)</span></> : null}</span>}
              {e.kind === 'action' && <span><span data-no-i18n>{e.command}</span> · <span data-no-i18n>{e.ms}</span> ms{e.obsToCmdMs != null ? <> · <span title="observation → command: from the frame or view the command was based on to its arrival">see→cmd</span> <span data-no-i18n>{e.obsToCmdMs}</span> ms</> : null}{e.queueMs != null ? <> · <span title="queue wait: from arrival to the start of execution">wait</span> <span data-no-i18n>{e.queueMs}</span> ms</> : null}{e.under ? <> · <span data-no-i18n>{e.under}</span></> : null}</span>}
              {e.kind === 'nack' && <span><span>refused a stale command:</span> <span data-no-i18n>{e.command}</span> <span>(you acted after that frame)</span></span>}
              {e.kind === 'confirm_pill' && <span><span>about to:</span> <span data-no-i18n>{e.reason}</span> <span>(Esc twice to stop)</span></span>}
              {e.kind === 'warm' && <span><span>warmed in</span> <span data-no-i18n>{e.ms}</span> ms{e.view ? <> <span>(first view ready)</span></> : null}</span>}
              {e.kind === 'live' && e.ok && e.streaming === true && <span><span>live stream open:</span> <span data-no-i18n>{e.backend}</span></span>}
              {e.kind === 'live' && e.ok && e.streaming === false && <span>live stream closed</span>}
              {e.kind === 'confirm' && <span><span>asked you:</span> <span data-no-i18n>{e.command}</span> — <span>{e.reason}</span></span>}
              {e.kind === 'paused' && <span><span>paused:</span> <span>{e.reason}</span></span>}
              {e.kind === 'your_turn' && <span><span>your turn:</span> <span data-no-i18n>{e.what}</span></span>}
              {e.kind === 'resumed' && <span><span>resumed after</span> <span data-no-i18n>{e.afterMs}</span> ms</span>}
              {e.kind === 'say' && <span><span>says:</span> <span data-no-i18n>{e.text}</span></span>}
              {e.kind === 'heard' && <span><span>you said:</span> <span data-no-i18n>{e.text}</span>{e.action ? <> → <span>{e.action === 'stop' ? 'stopping' : e.action === 'hold' ? 'holding' : 'noted for the next step'}</span></> : null}</span>}
              {e.kind === 'judged' && <span><span>safety check</span> (<span data-no-i18n>{e.tier}</span>): <span data-no-i18n>{e.command}</span> → <span data-no-i18n>{e.verdict}</span>{e.reason ? <> — <span data-no-i18n>{e.reason}</span></> : null}</span>}
              {e.kind === 'steer' && e.action === 'stop' && <span>stopping at your word</span>}
              {e.kind === 'steer' && e.action === 'hold' && <span>holding at your word</span>}
              {e.kind === 'live' && !e.ok && <span><span>live mode unavailable:</span> <span data-no-i18n>{e.error}</span></span>}
              {e.kind === 'view' && <span><span>view:</span> <span data-no-i18n>{e.elements}</span> <span>elements</span>{e.app && e.app.name ? <> <span>in</span> <span data-no-i18n>{e.app.name}</span></> : null}</span>}
              {e.kind === 'ended' && <span><span>{e.status}</span>: <span>{e.message}</span> (<span data-no-i18n>{e.frames || 0}</span> <span>frames</span>, <span data-no-i18n>{e.actions || 0}</span> <span>actions</span>, <span data-no-i18n>{((e.ms || 0) / 1000).toFixed(1)}</span> s){e.timing && (e.timing.obsToCmdMs != null || e.timing.execMs != null) ? <span className="muted"> · <span>latency per step:</span> <span>see→cmd</span> <span data-no-i18n>{e.timing.obsToCmdMs == null ? '–' : e.timing.obsToCmdMs}</span> ms · <span>wait</span> <span data-no-i18n>{e.timing.queueMs == null ? '–' : e.timing.queueMs}</span> ms · <span>run</span> <span data-no-i18n>{e.timing.execMs == null ? '–' : e.timing.execMs}</span> ms</span> : null}</span>}
            </div>
          ))}
        </div>
      )}
      {events.length > 0 && events[events.length - 1].pane && (
        <button type="button" className="btn-mini" style={{ marginTop: 6 }} data-testid="swoopdive-privacy" onClick={() => call('privacy', { pane: events[events.length - 1].pane })}>Open System Settings</button>
      )}
      <details style={{ marginTop: 8 }} data-testid="swoopdive-memory">
        <summary><span className="muted">What it remembers for later jobs</span> <span className="muted" data-no-i18n>({memory.facts.length + memory.ways.length})</span></summary>
        <p className="muted" style={{ margin: '4px 0' }}>Things you told it, what it found out about your apps, and ways that worked. Passwords, codes and card numbers are never kept. It stays on this computer. What fits a job goes to the AI that does it.</p>
        {memory.off && <p className="muted" style={{ margin: '4px 0' }}>Memory is turned off in Settings → Memory, so nothing is added or used now.</p>}
        {memory.facts.length + memory.ways.length === 0 && <p className="muted" style={{ margin: '4px 0' }}>Nothing yet. In a chat with SwoopDive on, write “remember that …”.</p>}
        <div style={{ maxHeight: 200, overflow: 'auto', fontSize: 12 }}>
          {memory.facts.map((f) => <div key={f.id} className="swoopdive-kept"><span data-no-i18n>{f.app ? <b>{f.app}: </b> : null}{f.text}</span><button type="button" className="btn-mini" aria-label="Forget this" title="Forget this" onClick={() => forget({ action: 'drop', id: f.id })}>×</button></div>)}
          {memory.ways.map((w) => <div key={w.id} className="swoopdive-kept"><span><span className="muted">Knows the way:</span> <span data-no-i18n>{w.task}</span></span><button type="button" className="btn-mini" aria-label="Forget this" title="Forget this" onClick={() => forget({ action: 'drop', id: w.id })}>×</button></div>)}
        </div>
        {memory.facts.length + memory.ways.length > 0 && <button type="button" className="btn-mini" style={{ marginTop: 4 }} data-testid="swoopdive-memory-clear" onClick={() => forget({ action: 'clear' })}>Clear its memory</button>}
      </details>
      {marks.length > 0 && <details style={{ marginTop: 8 }} data-testid="swoopdive-marks">
        <summary><span className="muted">Already dealt with, so the next job skips it</span> <span className="muted" data-no-i18n>({marks.length})</span></summary>
        <div data-no-i18n style={{ maxHeight: 160, overflow: 'auto', fontSize: 12 }}>
          {marks.map((m) => <div key={m.item}>{m.state === 'done' ? '✓' : m.state === 'later' ? '…' : '–'} {m.item}{m.why ? <span className="muted"> · {m.why}</span> : null}</div>)}
        </div>
        <button type="button" className="btn-mini" style={{ marginTop: 4 }} onClick={forgetMarks}>Clear this list</button>
      </details>}
      {grants.length > 0 && <div style={{ marginTop: 8, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'baseline' }}>
        <span className="muted">App grants this session:</span>
        {grants.map((g) => (
          <span key={g.key} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <code>{g.name || g.key}</code> <span className="muted">{`${g.tier}${g.remembered ? ' · remembered' : ''}`}</span>
            <button type="button" className="btn-mini" onClick={() => revoke(g)}>Revoke</button>
          </span>
        ))}
      </div>}
      <div style={{ marginTop: 6 }}>
        <button type="button" className="btn-mini" data-testid="swoopdive-audit-btn" onClick={() => setShowAudit((v) => !v)}>{showAudit ? 'Hide audit trail' : 'Show audit trail'}</button>
        {showAudit && (
          <div data-testid="swoopdive-audit" style={{ marginTop: 6, maxHeight: 160, overflow: 'auto', fontSize: 12, fontFamily: 'ui-monospace, Menlo, monospace' }}>
            {audit.length === 0 && <div className="muted">No SwoopDive entries in the audit ledger yet.</div>}
            {audit.map((r) => (
              <div key={r.seq}>
                <span className="muted">#{r.seq} {String(r.ts || '').replace('T', ' ').slice(0, 19)}</span> {r.event.action} → <b>{r.event.decision}</b>
                {r.event.detail && r.event.detail.rule ? ` (${r.event.detail.rule})` : ''}
                {r.event.detail && r.event.detail.app ? ` · ${r.event.detail.app}` : ''}
                {r.event.detail && r.event.detail.reason ? ` · ${r.event.detail.reason}` : ''}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default SwoopDivePanel;
