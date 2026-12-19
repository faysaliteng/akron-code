import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useVoiceDictation } from '../../voice';

/**
 * Deepdive: Akron's own computer-use agent (macOS first). Lives in Settings → Features under
 * the Deepdive toggle, and is the owner's hands-on console: a task (typed or spoken through
 * Akron's voice path), background or drive mode, Run / Stop / Resume, the live event log,
 * per-app grants and the audit trail. The agent itself runs in the main process
 * (electron/deepdive/*); this panel only talks to it over `window.autobot.deepdive`.
 */
const call = (op, payload) => (window.autobot && window.autobot.deepdive ? window.autobot.deepdive(op, payload || {}) : Promise.resolve({ ok: false, error: 'Deepdive is not available in this window.' }));

function fmtTime(ms) { try { return new Date(ms).toLocaleTimeString(); } catch (_) { return ''; } }

export function DeepdivePanel({ settings = null, setNotice = null }) {
  const [task, setTask] = useState('');
  const [app, setApp] = useState('');
  const [mode, setMode] = useState('background');
  const [withImage, setWithImage] = useState(false);
  const [status, setStatus] = useState(null);
  const [events, setEvents] = useState([]);
  const [grants, setGrants] = useState([]);
  const [audit, setAudit] = useState([]);
  const [showAudit, setShowAudit] = useState(false);
  const [ptt, setPtt] = useState(false);
  const taskRef = useRef(null);

  const refresh = useCallback(async () => {
    const s = await call('status');
    // The push-to-talk box mirrors the main process: it stays registered across panel mounts.
    if (s && s.ok) { setStatus(s); setGrants(s.grants || []); setPtt(!!(s.voice && s.voice.ptt)); }
  }, []);
  const loadAudit = useCallback(async () => { const r = await call('audit', { limit: 25 }); if (r && r.ok) setAudit((r.entries || []).slice().reverse()); }, []);

  useEffect(() => { refresh(); }, [refresh]);
  // Leaving the panel lets go of the global push-to-talk key: a registered shortcut swallows that key in
  // every app, and with no panel there is nothing that shows it is on.
  useEffect(() => () => { call('voice', { action: 'ptt-off' }).catch(() => {}); }, []);
  useEffect(() => { if (showAudit) loadAudit(); }, [showAudit, loadAudit]);

  const voice = useVoiceDictation({
    engine: (settings && settings.voiceEngine) || 'auto',
    lang: (settings && settings.voiceLang) || 'en-US',
    onTranscript: (t) => { setTask((prev) => (prev ? prev + ' ' + t : t)); call('voice', { action: 'listening', on: false }); },
    onError: (m) => { if (setNotice) setNotice(m); call('voice', { action: 'listening', on: false }); },
  });
  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  // Events from the main process: the run's progress and the push-to-talk hotkey.
  useEffect(() => {
    if (!window.autobot || !window.autobot.onEvent) return undefined;
    return window.autobot.onEvent((evt) => {
      if (!evt) return;
      if (evt.type === 'deepdive') {
        setEvents((list) => [...list.slice(-79), { at: Date.now(), ...evt }]);
        if (evt.kind === 'ended' || evt.kind === 'started' || evt.kind === 'paused' || evt.kind === 'resumed') refresh();
        if (evt.kind === 'ended' && showAudit) loadAudit();
      } else if (evt.type === 'deepdive-ptt') {
        const v = voiceRef.current;
        if (evt.listening) { if (v.state === 'idle') v.start(); } else if (v.state === 'recording') v.stop();
      }
    });
  }, [refresh, loadAudit, showAudit]);

  const running = !!(status && status.loop && status.loop.running);
  const paused = !!(status && status.loop && status.loop.paused);

  const run = async () => {
    if (!task.trim()) { if (setNotice) setNotice('Tell Deepdive what to do first.'); return; }
    const r = await call('run', { task: task.trim(), app: app.trim(), mode, withImage });
    if (!r || !r.ok) { if (setNotice) setNotice((r && r.error) || 'Deepdive could not start.'); }
    refresh();
  };
  const stop = async () => { await call('stop', { reason: 'user' }); refresh(); };
  const resume = async () => { await call('resume'); refresh(); };
  const see = async () => { const r = await call('see', {}); if (r && r.ok) { setEvents((l) => [...l.slice(-79), { at: Date.now(), type: 'deepdive', kind: 'view', elements: r.elements.length, app: r.app }]); } else if (setNotice) setNotice((r && r.error) || 'Could not read the screen.'); };
  const togglePtt = async () => {
    if (ptt) { await call('voice', { action: 'ptt-off' }); setPtt(false); return; }
    const r = await call('voice', { action: 'ptt-on' });
    if (r && r.ok) setPtt(true); else if (setNotice) setNotice((r && r.error) || 'The push-to-talk key could not be registered.');
  };
  const holdStart = () => { if (voice.state === 'idle') { call('voice', { action: 'listening', on: true }); voice.start(); } };
  const holdEnd = () => { if (voice.state === 'recording') voice.stop(); };
  const revoke = async (g) => { const r = await call('grants', { action: 'revoke', app: g.bundleId || g.name || g.key }); if (r && r.ok) setGrants(r.grants || []); };

  const helperOk = status && status.helper ? status.helper.available !== false : null;

  return (
    <div className="deepdive-panel" data-testid="deepdive-panel" style={{ border: '1px solid var(--border, #2a3a35)', borderRadius: 8, padding: '10px 12px', margin: '6px 0 10px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <strong>Deepdive</strong>
        <span className="muted" data-testid="deepdive-state">
          {!status ? 'Checking…' : !status.supported ? 'macOS only in this phase' : running ? (paused ? 'Paused: your turn' : 'Working') : 'Ready'}
          {status && status.loop && status.loop.runId ? ` · ${status.loop.turns || 0} turns · ${status.loop.actions || 0} actions` : ''}
        </span>
        {helperOk === false && <span className="muted">The native helper is not available.</span>}
      </div>
      <p className="muted" style={{ margin: '6px 0' }}>Deepdive reads the front app&apos;s controls as numbered elements, plans one command per line with your model, and acts on the elements. In background mode the pointer stays yours; moving the mouse or typing pauses it at once. Sending, paying, deleting, signing in and terminal lines ask you first.</p>
      <textarea
        ref={taskRef}
        data-testid="deepdive-task"
        aria-label="What should Deepdive do? For example: open Notes and write a note titled Groceries with milk and eggs"
        value={task}
        onChange={(e) => setTask(e.target.value)}
        placeholder="What should Deepdive do? For example: open Notes and write a note titled Groceries with milk and eggs"
        rows={2}
        style={{ width: '100%', boxSizing: 'border-box', resize: 'vertical' }}
        disabled={running}
      />
      <div className="row" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', margin: '6px 0' }}>
        <label>App (optional)<input value={app} onChange={(e) => setApp(e.target.value)} placeholder="Notes" disabled={running} style={{ marginLeft: 6, width: 120 }} /></label>
        <label>Mode
          <select value={mode} onChange={(e) => setMode(e.target.value)} disabled={running} style={{ marginLeft: 6 }}>
            <option value="background">Background: pointer stays yours</option>
            <option value="drive">Drive: moves the pointer</option>
          </select>
        </label>
        <label className="check" title="Also send a masked screenshot with every view. Password fields are blacked out; while one has focus no image is sent."><input type="checkbox" checked={withImage} onChange={(e) => setWithImage(e.target.checked)} disabled={running} /> Send screenshots too</label>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {!running && <button type="button" className="btn-mini" data-testid="deepdive-run" onClick={run}>Run Deepdive</button>}
        {running && <button type="button" className="btn-mini" data-testid="deepdive-stop" onClick={stop}>Stop Deepdive</button>}
        {running && paused && mode === 'drive' && <button type="button" className="btn-mini" onClick={resume}>Resume</button>}
        <button type="button" className="btn-mini" data-testid="deepdive-see" onClick={see} disabled={running}>Show element overlay</button>
        <button
          type="button"
          className={'btn-mini mic-btn' + (voice.state !== 'idle' ? ' ' + voice.state : '')}
          data-testid="deepdive-talk"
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
      </div>
      {events.length > 0 && (
        <div data-testid="deepdive-log" style={{ marginTop: 8, maxHeight: 160, overflow: 'auto', fontSize: 12, fontFamily: 'ui-monospace, Menlo, monospace', background: 'rgba(0,0,0,0.12)', borderRadius: 6, padding: '6px 8px' }}>
          {events.slice().reverse().map((e, i) => (
            <div key={i}>
              <span className="muted">{fmtTime(e.at)}</span>{' '}
              {e.kind === 'started' && <span><span>run started:</span> <span data-no-i18n>{e.task}</span>{e.app ? <> <span>in</span> <span data-no-i18n>{e.app}</span></> : null} <span>{e.mode === 'drive' ? '(drive)' : '(background)'}</span></span>}
              {e.kind === 'turn' && <span><span>turn</span> <span data-no-i18n>{e.turn}</span>: <span data-no-i18n>{e.elements}</span> <span>elements</span>{e.app && e.app.name ? <> <span>in</span> <span data-no-i18n>{e.app.name}</span></> : null}{e.imageHeld ? <> <span>(image held: password field)</span></> : null}</span>}
              {e.kind === 'action' && <span><span data-no-i18n>{e.command}</span> · <span data-no-i18n>{e.ms}</span> ms</span>}
              {e.kind === 'confirm' && <span><span>asked you:</span> <span data-no-i18n>{e.command}</span> — <span>{e.reason}</span></span>}
              {e.kind === 'paused' && <span><span>paused:</span> <span>{e.reason}</span></span>}
              {e.kind === 'resumed' && <span><span>resumed after</span> <span data-no-i18n>{e.afterMs}</span> ms</span>}
              {e.kind === 'say' && <span><span>says:</span> <span data-no-i18n>{e.text}</span></span>}
              {e.kind === 'view' && <span><span>view:</span> <span data-no-i18n>{e.elements}</span> <span>elements</span>{e.app && e.app.name ? <> <span>in</span> <span data-no-i18n>{e.app.name}</span></> : null}</span>}
              {e.kind === 'ended' && <span><span>{e.status}</span>: <span>{e.message}</span> (<span data-no-i18n>{e.turns}</span> <span>turns</span>, <span data-no-i18n>{e.actions}</span> <span>actions</span>, <span data-no-i18n>{e.interrupts}</span> <span>interrupts</span>)</span>}
            </div>
          ))}
        </div>
      )}
      <div style={{ marginTop: 8, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'baseline' }}>
        <span className="muted">App grants this session:</span>
        {grants.length === 0 && <span className="muted">none yet (Deepdive asks before its first action in an app)</span>}
        {grants.map((g) => (
          <span key={g.key} style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <code>{g.name || g.key}</code> <span className="muted">{`${g.tier}${g.remembered ? ' · remembered' : ''}`}</span>
            <button type="button" className="btn-mini" onClick={() => revoke(g)}>Revoke</button>
          </span>
        ))}
      </div>
      <div style={{ marginTop: 6 }}>
        <button type="button" className="btn-mini" data-testid="deepdive-audit-btn" onClick={() => setShowAudit((v) => !v)}>{showAudit ? 'Hide audit trail' : 'Show audit trail'}</button>
        {showAudit && (
          <div data-testid="deepdive-audit" style={{ marginTop: 6, maxHeight: 160, overflow: 'auto', fontSize: 12, fontFamily: 'ui-monospace, Menlo, monospace' }}>
            {audit.length === 0 && <div className="muted">No Deepdive entries in the audit ledger yet.</div>}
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

export default DeepdivePanel;
