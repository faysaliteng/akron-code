import React, { useState, useEffect, useCallback } from 'react';
import { Icon } from '../Icon.jsx';
import '../../styles/desktop-recorder.css';
import { isComposingEvent } from '../../utils/imeGuard.js';
import { tr } from '../../utils/r1-i18n.js';
import { NumberDraftInput } from '../settings/EditorBehaviourCard.jsx';

// Plan item 46j: Record & Replay on the desktop. Show a workflow in any Mac app once
// (a shortcut at each step), review it, save it as a skill, and replay it.
// Main process: electron/ipc/ipc-desktop-skills.js, electron/desktop-recorder.js, electron/desktop-skills.js.

const api = () => (typeof window !== 'undefined' && window.autobot && window.autobot.desktopSkills ? window.autobot : null);
const keyLabel = (acc) => String(acc || '').replace('Control+Alt+Command+', '⌃⌥⌘ ').replace('Down', '↓').replace('Up', '↑');

function useWords(steps) {
  const [words, setWords] = useState([]);
  const [params, setParams] = useState([]);
  useEffect(() => {
    const a = api();
    if (!a || !Array.isArray(steps) || !steps.length) { setWords([]); setParams([]); return undefined; }
    let live = true;
    a.desktopSkills('preview', { steps }).then((r) => {
      if (!live || !r) return;
      setWords(Array.isArray(r.words) ? r.words : []);
      setParams(Array.isArray(r.params) ? r.params : []);
    }).catch(() => {});
    return () => { live = false; };
  }, [steps]);
  return { words, params };
}

function StepEditor({ step, index, total, words, onChange, onDelete, onMove }) {
  const isType = step.action === 'type';
  const set = (patch) => onChange({ ...step, ...patch });
  const makeParam = () => set({ param: 'value', example: step.text, text: '{{value}}' });
  const unParam = () => { const { param, example, ...rest } = step; onChange({ ...rest, text: example || '' }); };
  return (
    <li className="dskr-step">
      <span className="dskr-num">{index + 1}</span>
      <div className="dskr-step-main">
        <div className="dskr-words">{words || step.action}</div>
        {isType && step.secret && <div className="dskr-note">Secret field: the text was not recorded. Akron asks for it at every replay.</div>}
        {isType && !step.secret && !step.param && (
          <div className="dskr-edit-row">
            <input className="cust-input" value={step.text || ''} onChange={(e) => set({ text: e.target.value })} aria-label={`Text typed in step ${index + 1}`} />
            <button type="button" className="cust-mini-btn" onClick={makeParam} title="Ask for this text each time the workflow runs">Make parameter</button>
          </div>
        )}
        {isType && !step.secret && step.param != null && (
          <div className="dskr-edit-row">
            <span className="dskr-brace">{'{{'}</span>
            <input className="cust-input dskr-param" value={step.param} onChange={(e) => set({ param: e.target.value, text: `{{${e.target.value}}}` })} aria-label={`Parameter name for step ${index + 1}`} />
            <span className="dskr-brace">{'}}'}</span>
            <span className="dskr-note">recorded as “{step.example || ''}”</span>
            <button type="button" className="cust-mini-btn" onClick={unParam}>Use fixed text</button>
          </div>
        )}
        {step.action === 'key' && (
          <div className="dskr-edit-row">
            <input className="cust-input dskr-param" value={step.keys || ''} placeholder="cmd+s" onChange={(e) => set({ keys: e.target.value })} aria-label={`Keys for step ${index + 1}`} />
          </div>
        )}
        {step.action === 'scroll' && (
          <div className="dskr-edit-row">
            <select className="cust-input dskr-param" value={step.direction || 'down'} onChange={(e) => set({ direction: e.target.value })} aria-label={`Scroll direction for step ${index + 1}`}>
              {['down', 'up', 'left', 'right'].map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
            <NumberDraftInput className="cust-input dskr-num-input" min={1} max={30} integer value={step.amount || 3} onCommit={(n) => set({ amount: n })} aria-label={`Scroll amount for step ${index + 1}`} />
          </div>
        )}
      </div>
      <div className="dskr-step-actions">
        <button type="button" className="icon-btn" title="Move up" disabled={index === 0} onClick={() => onMove(-1)}><Icon name="ChevronDown" size={13} style={{ transform: 'rotate(180deg)' }} /></button>
        <button type="button" className="icon-btn" title="Move down" disabled={index === total - 1} onClick={() => onMove(1)}><Icon name="ChevronDown" size={13} /></button>
        <button type="button" className="icon-btn" title="Delete step" onClick={onDelete}><Icon name="Trash" size={13} /></button>
      </div>
    </li>
  );
}

export function DesktopRecorderPanel({ setNotice, setError, onSaved }) {
  const [view, setView] = useState('list'); // list | recording | review | run
  const [info, setInfo] = useState({ macOnly: false, skills: [] });
  const [rec, setRec] = useState(null);
  const [draft, setDraft] = useState(null); // { title, description, steps, previousName }
  const [saveErr, setSaveErr] = useState('');
  const [manualKey, setManualKey] = useState('');
  const [runFor, setRunFor] = useState(null); // { skill, params: {}, secrets: {} }
  const [progress, setProgress] = useState(null);
  const [runMsg, setRunMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const recSteps = rec && Array.isArray(rec.steps) ? rec.steps : null;
  const recWords = useWords(view === 'recording' ? recSteps : null);
  const draftWords = useWords(view === 'review' && draft ? draft.steps : null);

  const reload = useCallback(async () => {
    const a = api();
    if (!a) return;
    try {
      const r = await a.desktopSkills('list');
      if (r && r.ok) setInfo({ macOnly: !!r.macOnly, skills: r.skills || [] });
    } catch (_) {}
  }, []);

  useEffect(() => {
    reload();
    const a = api();
    if (!a) return undefined;
    // A recording stopped with the shortcut while this panel was closed still opens its review.
    a.desktopRec('status').then((r) => { if (r && r.state) { setRec(r.state); if (r.state.recording || (r.state.steps && r.state.steps.length)) setView('recording'); } }).catch(() => {});
    if (!a.onDesktopRecorder) return undefined;
    return a.onDesktopRecorder((evt) => {
      if (evt.type === 'desktopRecorder' && evt.state) setRec(evt.state);
      if (evt.type === 'desktopReplay') {
        if (evt.done) setProgress(null);
        else setProgress({ index: evt.index, total: evt.total, words: evt.words });
      }
    });
  }, [reload]);

  // The ⌃⌥⌘S shortcut stops from inside another app: go to review when it does.
  useEffect(() => {
    if (view === 'recording' && rec && !rec.recording && rec.startedAt) {
      setDraft({ title: 'New desktop workflow', description: '', steps: rec.steps || [], previousName: '' });
      setSaveErr('');
      setView('review');
    }
  }, [rec, view]);

  const fail = (msg) => { if (setError) setError(msg); };
  const clearRecording = () => { const a = api(); if (a) a.desktopRec('clear').catch(() => {}); };

  const startRecording = async () => {
    const a = api();
    if (!a) return;
    setBusy(true);
    try {
      const r = await a.desktopRec('start');
      if (r && r.ok) { setRec(r.state); setView('recording'); } else fail((r && r.error) || 'Could not start recording.');
    } catch (e) {
      fail(errText(e, 'Could not start recording.'));
    } finally { setBusy(false); }
  };
  // Hunt 59 (r1, item 19): a rejected call shows its reason instead of nothing.
  const errText = (e, fallback) => String((e && e.message) || e || fallback);
  const call = async (fallback, ...args) => {
    const a = api();
    if (!a) return null;
    try {
      const r = await a.desktopRec(...args);
      if (r && r.ok === false) fail(r.error || fallback);
      return r;
    } catch (e) { fail(errText(e, fallback)); return null; }
  };
  const stopRecording = async () => { const r = await call(tr('Could not stop recording.'), 'stop'); if (r && r.state) setRec(r.state); };
  const captureIn = async (action) => { await call(tr('Could not capture the step.'), 'captureIn', { action, delayMs: 3000 }); };
  const addKey = async () => {
    if (!manualKey.trim()) return;
    const r = await call('Could not add the key.', 'addManual', { action: 'key', keys: manualKey.trim() });
    if (r && r.ok) setManualKey(''); else if (r && r.ok !== false) fail('Could not add the key.');
  };
  const addScroll = async (direction) => { await call(tr('Could not add the scroll.'), 'addManual', { action: 'scroll', direction, amount: 3 }); };
  const undoLast = async () => { await call(tr('Could not remove the last step.'), 'removeLast'); };

  const editStep = (i, next) => setDraft((d) => ({ ...d, steps: d.steps.map((s, j) => (j === i ? next : s)) }));
  const deleteStep = (i) => setDraft((d) => ({ ...d, steps: d.steps.filter((_, j) => j !== i) }));
  const moveStep = (i, delta) => setDraft((d) => {
    const steps = d.steps.slice();
    const j = i + delta;
    if (j < 0 || j >= steps.length) return d;
    [steps[i], steps[j]] = [steps[j], steps[i]];
    return { ...d, steps };
  });

  const save = async (overwrite = false) => {
    const a = api();
    if (!a || !draft) return;
    setBusy(true);
    setSaveErr('');
    try {
      const r = await a.desktopSkills('save', { title: draft.title, description: draft.description, steps: draft.steps, previousName: draft.previousName, overwrite: overwrite || !!draft.previousName });
      if (r && r.ok) {
        if (setNotice) setNotice(`Saved desktop workflow /${r.name}`);
        if (!draft.previousName) clearRecording();
        setDraft(null);
        setView('list');
        await reload();
        if (onSaved) onSaved();
      } else {
        setSaveErr((r && r.error) || 'Could not save.');
      }
    } catch (e) {
      setSaveErr(errText(e, 'Could not save.'));
    } finally { setBusy(false); }
  };

  const openSkill = async (name, mode) => {
    const a = api();
    if (!a) return;
    const r = await a.desktopSkills('load', { name }).catch((e) => ({ ok: false, error: errText(e, 'Could not open it.') }));
    if (!r || !r.ok) { fail((r && r.error) || 'Could not open it.'); return; }
    if (mode === 'edit') {
      setDraft({ title: r.skill.title, description: r.skill.description, steps: r.skill.steps, previousName: r.skill.name });
      setSaveErr('');
      setView('review');
    } else {
      setRunFor({ skill: r.skill, params: {}, secrets: {} });
      setRunMsg('');
      setView('run');
    }
  };
  const removeSkill = async (name) => {
    const a = api();
    if (!a) return;
    // Hunt 59 (r1): deleting a recorded workflow is one click on a trash icon, so it asks first.
    if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(tr('Delete the desktop workflow /{name}? This cannot be undone.', { name }))) return;
    const r = await a.desktopSkills('delete', { name }).catch((e) => ({ ok: false, error: errText(e, 'Could not delete it.') }));
    if (r && r.ok) { if (setNotice) setNotice(`Removed desktop workflow /${name}`); await reload(); if (onSaved) onSaved(); } else fail((r && r.error) || 'Could not delete it.');
  };
  const run = async () => {
    const a = api();
    if (!a || !runFor) return;
    setBusy(true);
    setRunMsg('');
    try {
      const r = await a.desktopSkills('run', { name: runFor.skill.name, params: runFor.params, secrets: runFor.secrets });
      setRunMsg(r && r.ok ? (r.summary || 'Done.') : ((r && r.error) || 'Replay failed.'));
    } catch (e) {
      setRunMsg(errText(e, 'Replay failed.'));
    } finally {
      setBusy(false);
      setProgress(null);
      setRunFor((rf) => (rf ? { ...rf, secrets: {} } : rf));
    }
  };

  if (info.macOnly) {
    return (
      <div className="dskr" data-testid="desktop-recorder">
        <div className="dskr-head"><strong>Desktop workflows</strong></div>
        <p className="dskr-note">Desktop Record &amp; Replay works on macOS only for now. It is not available on Windows or Linux yet.</p>
      </div>
    );
  }

  return (
    <div className="dskr" data-testid="desktop-recorder">
      {view === 'list' && (
        <>
          <div className="dskr-head">
            <strong>Desktop workflows</strong>
            <button type="button" className="cust-mini-btn primary-soft" disabled={busy} onClick={startRecording}>Record a desktop workflow</button>
          </div>
          <p className="dskr-note">Show Akron a workflow in any Mac app once and keep it as a skill the agent (or you) can replay. Akron asks before it reads or controls the screen.</p>
          {info.skills.length > 0 && (
            <ul className="dskr-list">
              {info.skills.map((s) => (
                <li key={s.name} className="dskr-saved">
                  <div className="dskr-step-main">
                    <code className="cust-mono">/{s.name}</code>
                    <span className="dskr-note">{s.steps} step{s.steps === 1 ? '' : 's'}{s.apps.length ? ` in ${s.apps.join(', ')}` : ''}{s.params.length ? ` · asks for ${s.params.map((p) => `{{${p.name}}}`).join(', ')}` : ''}{s.secrets ? ` · ${s.secrets} secret` : ''}</span>
                  </div>
                  <div className="dskr-step-actions">
                    <button type="button" className="cust-mini-btn" onClick={() => openSkill(s.name, 'run')}>Run</button>
                    <button type="button" className="cust-mini-btn" onClick={() => openSkill(s.name, 'edit')}>Edit</button>
                    <button type="button" className="icon-btn" title="Delete workflow" onClick={() => removeSkill(s.name)}><Icon name="Trash" size={13} /></button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {view === 'recording' && rec && (
        <>
          <div className="dskr-head">
            <strong><span className="dskr-dot" aria-hidden="true" />Recording a desktop workflow</strong>
            <button type="button" className="cust-mini-btn primary-soft" onClick={stopRecording}>Stop</button>
          </div>
          <p className="dskr-note">Akron cannot watch every click by itself, so it records a step when you ask: do the step in your app, then press a shortcut with the pointer over the control.</p>
          <ul className="dskr-keys">
            <li><kbd>{keyLabel(rec.shortcutKeys && rec.shortcutKeys.click)}</kbd> add a click on the control under the pointer</li>
            <li><kbd>{keyLabel(rec.shortcutKeys && rec.shortcutKeys.type)}</kbd> add the text now in the field you typed in (password fields are never recorded)</li>
            <li><kbd>{keyLabel(rec.shortcutKeys && rec.shortcutKeys.scrollDown)}</kbd> / <kbd>{keyLabel(rec.shortcutKeys && rec.shortcutKeys.scrollUp)}</kbd> add a scroll at the pointer</li>
            <li><kbd>{keyLabel(rec.shortcutKeys && rec.shortcutKeys.stop)}</kbd> stop recording</li>
          </ul>
          {rec.message && <div className="dskr-status" role="status">{rec.message}</div>}
          <div className="dskr-edit-row">
            <button type="button" className="cust-mini-btn" onClick={() => captureIn('click')} title="Switch to your app and point at the control within 3 seconds">Add click in 3 s</button>
            <button type="button" className="cust-mini-btn" onClick={() => captureIn('type')} title="Switch to your app with the field focused within 3 seconds">Add typed text in 3 s</button>
            <input className="cust-input dskr-param" value={manualKey} placeholder="cmd+s" onChange={(e) => setManualKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !isComposingEvent(e)) addKey(); }} aria-label="Key to add" />
            <button type="button" className="cust-mini-btn" onClick={addKey}>Add key</button>
            <button type="button" className="cust-mini-btn" onClick={() => addScroll('down')}>Add scroll down</button>
            <button type="button" className="cust-mini-btn" onClick={undoLast} disabled={!recSteps || !recSteps.length}>Undo last step</button>
          </div>
          <ol className="dskr-list">
            {(recSteps || []).map((s, i) => <li key={s.id || i} className="dskr-step"><span className="dskr-num">{i + 1}</span><div className="dskr-words">{recWords.words[i] || s.action}</div></li>)}
          </ol>
        </>
      )}

      {view === 'review' && draft && (
        <>
          <div className="dskr-head"><strong>{draft.previousName ? 'Edit desktop workflow' : 'Review the recorded workflow'}</strong></div>
          <div className="dskr-form">
            <input className="cust-input" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder="Name, e.g. Add a customer" aria-label="Workflow name" />
            <textarea className="cust-textarea" rows={2} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="What it does, in plain words (the agent reads this)" aria-label="Workflow description" />
          </div>
          {draft.steps.length === 0 ? <p className="dskr-note">No steps. Discard and record again.</p> : (
            <ol className="dskr-list">
              {draft.steps.map((s, i) => (
                <StepEditor key={s.id || i} step={s} index={i} total={draft.steps.length} words={draftWords.words[i]} onChange={(n) => editStep(i, n)} onDelete={() => deleteStep(i)} onMove={(d) => moveStep(i, d)} />
              ))}
            </ol>
          )}
          {draftWords.params.length > 0 && <p className="dskr-note">Asks for {draftWords.params.map((p) => `{{${p}}}`).join(', ')} each time it runs.</p>}
          {saveErr && <div className="dskr-error" role="alert">{saveErr}</div>}
          <div className="cust-editor-foot">
            <button type="button" className="cust-ghost-btn" onClick={() => { if (!draft.previousName) clearRecording(); setDraft(null); setView('list'); }}>{draft.previousName ? 'Cancel' : 'Discard'}</button>
            {saveErr && /already exists/i.test(saveErr) && <button type="button" className="cust-ghost-btn" onClick={() => save(true)}>Replace it</button>}
            <button type="button" className="primary" disabled={busy || !draft.steps.length || !String(draft.title || '').trim()} onClick={() => save(false)}>Save as skill</button>
          </div>
        </>
      )}

      {view === 'run' && runFor && (
        <>
          <div className="dskr-head"><strong>Run /{runFor.skill.name}</strong></div>
          {runFor.skill.params.map((p) => (
            <label key={p.name} className="dskr-field">
              <span>{`{{${p.name}}}`}</span>
              <input className="cust-input" value={runFor.params[p.name] || ''} placeholder={p.example || ''} onChange={(e) => setRunFor({ ...runFor, params: { ...runFor.params, [p.name]: e.target.value } })} />
            </label>
          ))}
          {runFor.skill.steps.map((s, i) => (s.secret ? (
            <label key={s.id} className="dskr-field">
              <span>Secret for step {i + 1}{s.element && s.element.name ? ` (${s.element.name})` : ''}</span>
              <input className="cust-input" type="password" autoComplete="off" value={runFor.secrets[s.id] || ''} onChange={(e) => setRunFor({ ...runFor, secrets: { ...runFor.secrets, [s.id]: e.target.value } })} />
            </label>
          ) : null))}
          <p className="dskr-note">Akron asks for full control of the computer first, then brings each app forward and finds every control by its accessibility name. It stops at the first step it cannot find. Secrets are typed once and never saved.</p>
          {progress && <div className="dskr-status" role="status">Step {progress.index + 1} of {progress.total}: {progress.words}</div>}
          {runMsg && <div className="dskr-status" role="status">{runMsg}</div>}
          <div className="cust-editor-foot">
            <button type="button" className="cust-ghost-btn" onClick={() => { setRunFor(null); setView('list'); }} disabled={busy}>Back</button>
            {busy && <button type="button" className="cust-ghost-btn" onClick={() => { const a = api(); if (a) a.desktopSkills('stopRun'); }}>Stop</button>}
            <button type="button" className="primary" disabled={busy} onClick={run}>Run</button>
          </div>
        </>
      )}
    </div>
  );
}

export default DesktopRecorderPanel;
