// Item 46c: Specs, in the chat's side pane. A spec is requirements.md, design.md and tasks.md in the
// project's .akron/specs/<name>/ (electron/specs.js). Each file is shown and edited here; "Draft with
// agent" and "Review" send this chat's agent instructions for that one file (no code changes), and
// on Tasks "Implement next" / "Implement all" / a task's own button build them, the agent ticking
// each task in tasks.md, which this pane re-reads while it is open.
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Icon } from '../Icon.jsx';
import { specDraftPrompt, specReviewPrompt, specImplementPrompt, nextTask } from '../../utils/specPrompts.js';

const STEPS = [
  { id: 'requirements', label: 'Requirements' },
  { id: 'design', label: 'Design' },
  { id: 'tasks', label: 'Tasks' },
];

export function SpecsPane({ cwd, onSend, onOpenFile }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const usable = Boolean(api && api.specsList && cwd);
  const [list, setList] = useState(null);
  const [slug, setSlug] = useState('');
  const [spec, setSpec] = useState(null);
  const [step, setStep] = useState('requirements');
  const [draft, setDraft] = useState('');
  const [dirty, setDirty] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [idea, setIdea] = useState('');
  const [note, setNote] = useState('');
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  const loadList = useCallback(async () => {
    if (!usable) return;
    try { setList(await api.specsList(cwd)); } catch (e) { setList({ ok: false, error: String((e && e.message) || e), specs: [] }); }
  }, [usable, api, cwd]);
  // `poll` marks the 4 s re-read: a failed poll (the agent rewriting the file, a passing error) keeps
  // the spec open instead of closing it, and a draft typed while the read was in flight stays (the
  // dirty check is made again after the await; hunt 57 item 6).
  const loadSpec = useCallback(async (s, keepDraft, { poll = false } = {}) => {
    if (!usable || !s) { setSpec(null); return; }
    try {
      const r = await api.specsRead(cwd, s);
      if (!r || !r.ok) { if (poll) return; setSpec(null); setSlug(''); return; }
      setSpec(r);
      if (!keepDraft && !(poll && dirtyRef.current)) { setDraft(r.files[step] || ''); setDirty(false); }
    } catch (_) { if (!poll) setSpec(null); }
  }, [usable, api, cwd, step]);

  useEffect(() => { setSlug(''); setSpec(null); loadList(); }, [loadList]);
  useEffect(() => { if (slug) loadSpec(slug); }, [slug]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (spec) { setDraft(spec.files[step] || ''); setDirty(false); } }, [step]); // eslint-disable-line react-hooks/exhaustive-deps
  // The agent edits these files and ticks tasks: read them again every few seconds while the pane is
  // open and the file shown has no unsaved edits.
  useEffect(() => {
    if (!slug) return undefined;
    const t = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!dirtyRef.current) loadSpec(slug, false, { poll: true });
      loadList();
    }, 4000);
    return () => clearInterval(t);
  }, [slug, loadSpec, loadList]);

  if (!usable) return <div className="specs-pane"><p className="muted specs-empty">Open a project folder in this chat to keep specs with it.</p></div>;

  const send = (text, what) => {
    if (!text) return;
    onSend && onSend(text);
    setNote(`${what} sent to this chat's agent.`);
  };
  const save = async () => {
    if (!spec) return;
    const r = await api.specsWrite(cwd, spec.slug, `${step}.md`, draft);
    if (r && r.ok) { setDirty(false); setNote(`${step}.md saved.`); loadSpec(spec.slug, false); }
    else setNote((r && r.error) || 'Not saved.');
  };
  const create = async (e) => {
    e.preventDefault();
    const r = await api.specsCreate(cwd, { title, idea });
    if (!r || !r.ok) { setNote((r && r.error) || 'Not created.'); return; }
    setCreating(false); setTitle(''); setIdea(''); setStep('requirements');
    await loadList();
    setSlug(r.slug);
    setNote(`Created ${r.rel}. Draft the requirements with the agent, or write them yourself.`);
  };
  const toggle = async (t) => {
    const r = await api.specsSetTask(cwd, spec.slug, t.line, !t.done);
    if (r && r.ok) loadSpec(spec.slug, dirty); else setNote((r && r.error) || 'Not changed.');
  };

  // A step tab replaced the editor with the other file and dropped unsaved edits without a word
  // (code review of 46c, 5 Dec); it now asks to save or discard first, as "‹ Specs" does.
  const pickStep = (id) => {
    if (id === step) return;
    if (dirty) { setNote(`Save or discard your edits to ${step}.md first.`); return; }
    setStep(id);
  };
  const specs = (list && list.specs) || [];

  if (!spec) {
    return (
      <div className="specs-pane" data-testid="specs-pane">
        <div className="specs-head">
          <div>
            <div className="specs-title">Specs</div>
            <div className="specs-sub muted">Requirements, design and tasks as files in .akron/specs, built step by step with this chat's agent.</div>
          </div>
          {!creating && <button type="button" className="btn-mini primary" onClick={() => setCreating(true)}><Icon name="Plus" size={12} /> New spec</button>}
        </div>
        {creating && (
          <form className="specs-new" onSubmit={create}>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Name, e.g. CSV export" aria-label="Spec name" autoFocus />
            <textarea value={idea} onChange={(e) => setIdea(e.target.value)} placeholder="The idea in a few lines: what it should do and why" aria-label="The idea" rows={4} />
            <div className="specs-row">
              <button type="submit" className="btn-mini primary" disabled={!title.trim()}>Create</button>
              <button type="button" className="btn-mini" onClick={() => { setCreating(false); setTitle(''); setIdea(''); }}>Cancel</button>
            </div>
          </form>
        )}
        {list && list.error && <p className="muted specs-empty">{list.error}</p>}
        {list && !specs.length && !creating && <p className="muted specs-empty">No specs in this project yet.</p>}
        <div className="specs-list">
          {specs.map((s) => (
            <button key={s.slug} type="button" className="specs-item" onClick={() => { setStep('requirements'); setSlug(s.slug); }}>
              <Icon name="Checklist" size={15} />
              <span className="specs-item-main">
                <span className="specs-item-title">{s.title}</span>
                <span className="specs-item-sub muted">{s.tasks.total ? `${s.tasks.done} of ${s.tasks.total} tasks done` : 'No tasks yet'}</span>
              </span>
              {s.tasks.total > 0 && <span className="specs-bar" aria-hidden="true"><span style={{ width: `${Math.round((100 * s.tasks.done) / s.tasks.total)}%` }} /></span>}
            </button>
          ))}
        </div>
        {note && <p className="specs-note" role="status">{note}</p>}
      </div>
    );
  }

  const tasks = spec.tasks || [];
  const done = tasks.filter((t) => t.done).length;
  const nxt = nextTask(tasks);
  return (
    <div className="specs-pane" data-testid="specs-pane">
      <div className="specs-head">
        <button type="button" className="btn-mini" onClick={() => { if (dirty) { setNote(`Save or discard your edits to ${step}.md first.`); return; } setSlug(''); setSpec(null); setNote(''); loadList(); }} title="All specs">‹ Specs</button>
        <div className="specs-head-main">
          <div className="specs-title">{spec.title}</div>
          <div className="specs-sub muted">{spec.rel}{tasks.length ? ` · ${done} of ${tasks.length} tasks done` : ''}</div>
        </div>
      </div>
      <div className="specs-tabs" role="tablist">
        {STEPS.map((s) => (
          <button key={s.id} type="button" role="tab" aria-selected={step === s.id} className={'specs-tab' + (step === s.id ? ' on' : '')} onClick={() => pickStep(s.id)}>{s.label}</button>
        ))}
      </div>
      <div className="specs-actions">
        <button type="button" className="btn-mini" onClick={() => send(specDraftPrompt(spec, step), `Draft ${step}`)} title={`The agent writes ${step}.md (no code changes)`}><Icon name="Sparkles" size={12} /> Draft with agent</button>
        <button type="button" className="btn-mini" onClick={() => send(specReviewPrompt(spec, step), `Review ${step}`)} title={`The agent checks ${step}.md against the code and the earlier files and fixes it`}>Review</button>
        {step === 'tasks' && <button type="button" className="btn-mini primary" disabled={!nxt} onClick={() => send(specImplementPrompt(spec, nxt), 'Implement next task')} title={nxt ? nxt.text : 'Every task is done'}>Implement next</button>}
        {step === 'tasks' && <button type="button" className="btn-mini" disabled={!nxt} onClick={() => send(specImplementPrompt(spec, null), 'Implement all')}>Implement all</button>}
        <span className="specs-grow" />
        {onOpenFile && <button type="button" className="btn-mini" onClick={() => onOpenFile(`${spec.dir}/${step}.md`)} title="Open in the editor">Open</button>}
      </div>
      {step === 'tasks' && tasks.length > 0 && (
        <ul className="specs-tasks" data-testid="specs-tasks">
          {tasks.map((t) => (
            <li key={t.line} className={'specs-task' + (t.done ? ' done' : '')} style={{ paddingLeft: 4 + t.depth * 16 }}>
              <input type="checkbox" checked={t.done} onChange={() => toggle(t)} aria-label={t.text} />
              <span className="specs-task-text">{t.text}</span>
              {!t.done && <button type="button" className="btn-mini" onClick={() => send(specImplementPrompt(spec, t), 'Implement task')}>Implement</button>}
            </li>
          ))}
        </ul>
      )}
      <textarea className="specs-editor" value={draft} spellCheck={false} onChange={(e) => { setDraft(e.target.value); setDirty(true); }} aria-label={`${step}.md`} />
      <div className="specs-row">
        <button type="button" className="btn-mini primary" disabled={!dirty} onClick={save}>Save</button>
        {dirty && <button type="button" className="btn-mini" onClick={() => { setDraft(spec.files[step] || ''); setDirty(false); }}>Discard</button>}
        {note && <span className="specs-note" role="status">{note}</span>}
      </div>
    </div>
  );
}

export default SpecsPane;
