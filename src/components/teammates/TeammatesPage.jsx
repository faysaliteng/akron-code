import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Icon } from '../Icon.jsx';
import { EmptyState, ErrorState, LoadingState } from '../common/States.jsx';
import { TeammateBoard, TeammateActivity, Avatar, workLine, ago } from './TeammateHome.jsx';
import { editableFields, mergeDraft, draftChanges } from '../../utils/teammateDraft.js';
import { tildePath } from '../../utils/homePath.js';
import { checkinLines } from '../../utils/teammateInbox.js';

// Item 66 (owner, 2 Dec 20:18 and 4 Dec 00:07), in Akron's own design: a teammate is a named
// helper with its own instructions and memory, a home folder, a chat of its own and the work it
// owes you (numbered items with questions you answer by button). Only you can ask it.
const CHECKIN_LABEL = { off: 'No check-in', weekdays: 'Weekdays at 9:00', daily: 'Every day at 9:00' };
const EMPTY = { name: '', role: '', folder: '', checkin: 'off' };
const TABS = [['home', 'Home'], ['activity', 'Activity'], ['files', 'Instructions & memory']];
// Starting points (item 66 g): each fills the form; you change anything before you create it.
export const TEMPLATES = [
  { id: 'ci', label: 'CI watcher', name: 'Cass', checkin: 'weekdays', role: 'Watches the project\'s tests and CI. When something breaks, finds the cause, opens an item for it and hands the fix to a worker on its own branch. Tells me in a few lines what broke and what it did; asks before merging anything.' },
  { id: 'review', label: 'Review buddy', name: 'Rhea', checkin: 'off', role: 'Reviews my changes before I merge: bugs first, then missing tests, then simplifications. Lists each finding with the file and line, and asks me which ones to fix.' },
  { id: 'release', label: 'Release notes', name: 'Remy', checkin: 'off', role: 'Writes the release notes for the next version from the commits since the last tag: what is new, what is fixed, what changed for users. Plain words, no internal names. Asks me before publishing anything.' },
  { id: 'standup', label: 'Stand-up', name: 'Sol', checkin: 'weekdays', role: 'Each morning, reads what changed in the project since yesterday (commits, open items) and gives me a three-line stand-up: done, doing, blocked. Changes nothing.' },
  { id: 'docs', label: 'Docs helper', name: 'Dot', checkin: 'off', role: 'Keeps the README and docs in step with the code. When the code changes something users see, updates the docs on a branch of its own and shows me the change.' },
];

export function TeammatesPage({ onOpenChat, onAnswer, setNotice, onChanged, projects = [], tick = 0, focusId = '', unreadIds = null }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [list, setList] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [selId, setSelId] = useState(focusId || '');
  const [tab, setTab] = useState('home');
  const [draft, setDraft] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const listSeqRef = useRef(0);
  useEffect(() => () => { listSeqRef.current += 1; }, []);
  const load = useCallback(async () => {
    if (!api || !api.teammatesList) { setLoaded(true); return; }
    const mine = ++listSeqRef.current; // an older answer never replaces a newer list (hunt 59)
    try {
      const r = await api.teammatesList();
      if (mine !== listSeqRef.current) return;
      if (r && r.ok) { setList(r.teammates || []); if (onChanged) onChanged(r.teammates || []); setLoadError(''); }
      else setLoadError((r && r.error) || 'Could not read your teammates.');
    } catch (e) { if (mine !== listSeqRef.current) return; setLoadError((e && e.message) || 'Could not read your teammates.'); }
    setLoaded(true);
  }, [api, onChanged]);
  useEffect(() => { load(); }, [load, tick]);
  useEffect(() => { if (focusId) { setSelId(focusId); setTab('home'); setCreating(false); } }, [focusId]);
  // Keep a selection while there are teammates.
  useEffect(() => { if (loaded && list.length && !list.some((t) => t.id === selId) && !creating) setSelId(list[0].id); }, [loaded, list, selId, creating]);

  const sel = list.find((t) => t.id === selId) || null;
  // The "Instructions & memory" form. It fills once the chosen teammate is in the list (F15: opened
  // from the sidebar, the page chose it before the list loaded and the tab stayed empty). When the
  // files change underneath (the teammate saved a lesson), fields you have not touched take the new
  // text, and Save sends only what you changed, so it never writes back old memory (F16).
  const selFields = editableFields(sel);
  const selSig = selFields ? JSON.stringify(selFields) : '';
  const baseRef = useRef({ key: '', fields: null });
  useEffect(() => {
    const key = sel ? sel.id : '';
    const prev = baseRef.current;
    baseRef.current = { key, fields: selFields };
    if (key !== prev.key) { setConfirmDelete(false); setError(''); setDraft(selFields); return; }
    setDraft((d) => mergeDraft(d, prev.fields, selFields));
  }, [sel ? sel.id : '', selSig]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickFolder = async (apply) => { try { const d = await api.pickFolder(); if (d) apply(d); } catch (_) {} };
  const create = async () => {
    setError(''); setBusy('create');
    try {
      const r = await api.teammatesCreate(form);
      if (!r || !r.ok) { setError((r && r.error) || 'That did not work.'); return; }
      if (setNotice) setNotice(`${r.teammate.name} joined your team${r.teammate.checkin !== 'off' ? ` (check-in ${CHECKIN_LABEL[r.teammate.checkin].toLowerCase()})` : ''}.`);
      // Reload first: the "keep a valid selection" effect would otherwise reset the choice to the first
      // teammate while the list does not have the new one yet (F5).
      await load();
      setForm(EMPTY); setCreating(false); setSelId(r.teammate.id); setTab('home');
    } finally { setBusy(''); }
  };
  const save = async (t) => {
    setBusy('save');
    try {
      const changes = draftChanges(draft, baseRef.current.fields);
      if (!Object.keys(changes).length) { if (setNotice) setNotice('Nothing changed.'); return; }
      const r = await api.teammatesUpdate(t.id, changes);
      if (!r || !r.ok) { setError((r && r.error) || 'That did not work.'); return; }
      if (setNotice) setNotice(`Saved ${r.teammate.name}.`);
      setError('');
      await load();
    } finally { setBusy(''); }
  };
  const act = async (fn, t, ...args) => {
    setBusy(fn);
    try {
      const r = await api[fn](t.id, ...args);
      if (r && r.ok === false && setNotice) setNotice(r.error);
      await load();
      return r;
    } finally { setBusy(''); }
  };
  const answer = async (t, item, text) => {
    if (!onAnswer) return false;
    const ok = await onAnswer(t, item, text);
    await load();
    return ok;
  };

  const projectFolders = (projects || []).filter((p) => p && p.path && !p.hidden).slice(0, 8);

  const createForm = (
    <div className="prj-add" data-testid="teammate-create">
      <div className="prj-fields col">
        <div className="tmp-templates" role="group" aria-label="Start from a template">
          <span className="prj-lbl">Start from</span>
          {TEMPLATES.map((tp) => <button key={tp.id} type="button" className={'tm-chip' + (form.template === tp.id ? ' on' : '')} onClick={() => setForm((f) => ({ ...f, template: tp.id, name: !f.name.trim() || TEMPLATES.some((x) => x.name === f.name) ? tp.name : f.name, role: tp.role, checkin: tp.checkin }))}>{tp.label}</button>)}
        </div>
        <label className="prj-lbl">Name</label>
        <input value={form.name} maxLength={64} placeholder="Rae" aria-label="Teammate name" onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <label className="prj-lbl">What they do</label>
        <textarea rows={3} value={form.role} maxLength={1000} placeholder="Keeps the shop's tests green and tells me what broke, in a few lines." aria-label="What they do" onChange={(e) => setForm({ ...form, role: e.target.value })} />
        <label className="prj-lbl">Home folder</label>
        <div className="prj-pathfield">
          <input value={form.folder} placeholder="/Users/you/code/shop (optional)" aria-label="Home folder" spellCheck={false} onChange={(e) => setForm({ ...form, folder: e.target.value })} />
          <button type="button" className="cust-ghost-btn" onClick={() => pickFolder((d) => setForm((f) => ({ ...f, folder: d })))}>Choose…</button>
        </div>
        {projectFolders.length > 0 && (
          <div className="tm-chips" aria-label="Your projects">
            {projectFolders.map((p) => <button key={p.id || p.path} type="button" className={'tm-chip' + (form.folder === p.path ? ' on' : '')} onClick={() => setForm({ ...form, folder: p.path })}>{p.name}</button>)}
          </div>
        )}
        <label className="prj-lbl">Check-in</label>
        <div className="seg-control" role="radiogroup" aria-label="Check-in">
          {Object.entries(CHECKIN_LABEL).map(([k, v]) => <button key={k} type="button" role="radio" aria-checked={form.checkin === k} className={'seg-btn' + (form.checkin === k ? ' on' : '')} onClick={() => setForm({ ...form, checkin: k })}>{v}</button>)}
        </div>
        <span className="muted small">A check-in looks around the home folder and tells you what needs you. It reads only and changes nothing.</span>
      </div>
      {error && <div className="prj-error" role="alert">{error}</div>}
      <div className="prj-settings-foot">
        <button type="button" className="primary" disabled={!form.name.trim() || busy === 'create'} onClick={create}>{busy === 'create' ? 'Creating…' : 'Create teammate'}</button>
        <button type="button" className="cust-ghost-btn" onClick={() => setCreating(false)}>Cancel</button>
      </div>
    </div>
  );

  return (
    <div className="panel tm-page tmp" data-testid="teammates-page">
      <div className="prj-head">
        <h2>Teammates</h2>
        <button type="button" className="primary" aria-expanded={creating} onClick={() => { setCreating((v) => !v); setError(''); }}><Icon name="Add" size={13} /> New teammate</button>
      </div>
      <p className="muted">Helpers with their own instructions, memory and home folder. Each keeps a list of the work it owes you, asks you when it needs a decision, and reports in its own chat. Only you can ask them; they run on your models and plans.</p>

      {creating && createForm}

      {!loaded && <LoadingState label="Loading teammates…" skeleton={3} />}
      {loaded && loadError && !list.length && <ErrorState message={loadError} onRetry={load} />}
      {loaded && !loadError && !list.length && !creating && (
        <EmptyState
          className="prj-empty"
          icon="Users"
          title="No teammates yet."
          body="A teammate is an agent with its own folder, instructions and memory: give it a name, say what it does, and pick a folder."
          actionLabel="Create your first teammate"
          onAction={() => setCreating(true)}
        />
      )}

      {list.length > 0 && (
        <div className="tmp-split">
          <nav className="tmp-roster" aria-label="Your teammates">
            {list.map((t) => {
              const w = t.work || {};
              const ci = checkinLines(t);
              const ciText = [ci.last && ci.result ? `${ci.last}: ${ci.result}` : ci.last, ci.next].filter(Boolean).join(' · ');
              return (
                <button key={t.id} type="button" className={'tmp-mate' + (t.id === selId ? ' on' : '') + (t.paused ? ' paused' : '')} aria-current={t.id === selId ? 'true' : undefined} onClick={() => { setSelId(t.id); setCreating(false); }} data-testid="teammate-row">
                  <Avatar name={t.name} seed={t.avatar ?? t.id} size={28} />
                  <span className="tmp-mate-text">
                    <span className="tmp-mate-name">{t.name}{t.paused && <span className="prj-badge">paused</span>}</span>
                    <span className="tmp-mate-last">{w.lastText || t.role || 'No work yet'}</span>
                    {ciText && <span className={'tmp-mate-checkin' + (ci.failed ? ' failed' : '')} title={ciText}>{ciText}</span>}
                  </span>
                  <span className="tmp-mate-badges">
                    {unreadIds && unreadIds.has(t.id) && <span className="tmp-unread" title="New check-in in its chat" aria-label="Unread" />}
                    {w.needsYou > 0 && <span className="tmp-needs" title={`${w.needsYou} need${w.needsYou === 1 ? 's' : ''} you`}>{w.needsYou}</span>}
                    {w.working > 0 && <span className="tmh-working" title={`${w.working} working`}><span className="tmh-spin" aria-hidden="true" />{w.working}</span>}
                    {w.lastAt > 0 && <span className="tmh-age">{ago(w.lastAt)}</span>}
                  </span>
                </button>
              );
            })}
          </nav>

          {sel && (
            <section className="tmp-detail" aria-label={sel.name}>
              <header className="tmp-head">
                <span className="tm-avatar-wrap">
                  <Avatar name={sel.name} seed={sel.avatar ?? sel.id} size={40} />
                  <button type="button" className="tm-avatar-roll" title={`Give ${sel.name} a new look`} aria-label={`Give ${sel.name} a new look`} disabled={busy === 'teammatesUpdate'} onClick={() => act('teammatesUpdate', sel, { avatar: 'new' })}><Icon name="ArrowsClockwise" size={11} /></button>
                </span>
                <div className="tmp-head-text">
                  <div className="tmp-name">{sel.name}{sel.paused && <span className="prj-badge">paused</span>}{sel.checkin !== 'off' && !sel.paused && <span className="prj-badge">{CHECKIN_LABEL[sel.checkin]}</span>}</div>
                  <div className="tm-role">{sel.role || 'No description yet.'}</div>
                  <div className="prj-path" title={sel.folder}>{sel.folder ? (sel.folderMissing ? 'Home folder not found: it was moved or deleted.' : tildePath(sel.folder)) : 'No home folder'}{workLine(sel.work) && <span className="tmp-workline"> · {workLine(sel.work)}</span>}</div>
                  {(() => {
                    const ci = checkinLines(sel);
                    if (!ci.last && !ci.next) return null;
                    return (
                      <div className={'tmp-checkin' + (ci.failed ? ' failed' : '')} data-testid="teammate-checkin-line">
                        {ci.last && <span>{ci.last}{ci.result ? ':' : ''}</span>}
                        {ci.result && <span className="tmp-checkin-result" title={ci.result}>{ci.result}</span>}
                        {ci.next && <span className="tmp-checkin-next">{ci.next}</span>}
                      </div>
                    );
                  })()}
                </div>
                <div className="prj-actions">
                  {onOpenChat && <button type="button" className="primary" onClick={() => onOpenChat(sel)}><Icon name="Chat" size={12} /> Open chat</button>}
                  <button type="button" className="cust-ghost-btn" disabled={busy === 'teammatesSetPaused'} onClick={() => act('teammatesSetPaused', sel, !sel.paused)}>{sel.paused ? 'Resume' : 'Pause'}</button>
                  <button type="button" className="cust-ghost-btn" aria-expanded={confirmDelete} onClick={() => setConfirmDelete((v) => !v)}>Delete</button>
                </div>
              </header>
              {confirmDelete && (
                <div className="prj-confirm" role="alertdialog" aria-label={`Delete ${sel.name}`}>
                  <span>Delete {sel.name} from Akron? Its folder with its instructions, memory and items stays on disk{sel.checkin !== 'off' ? ', and its check-in stops' : ''}.</span>
                  <button type="button" className="cust-ghost-btn" onClick={() => setConfirmDelete(false)}>Cancel</button>
                  <button type="button" className="cust-ghost-btn danger" onClick={async () => { setConfirmDelete(false); const r = await act('teammatesRemove', sel); if (r && r.ok && setNotice) setNotice(`Deleted ${sel.name} from Akron. Its folder stays.`); }}>Delete</button>
                </div>
              )}
              <div className="tmp-tabs" role="tablist" aria-label={`${sel.name} views`}>
                {TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={'tmp-tab' + (tab === k ? ' on' : '')} onClick={() => setTab(k)}>{label}{k === 'home' && sel.work && sel.work.needsYou > 0 && <span className="tmp-needs">{sel.work.needsYou}</span>}</button>)}
              </div>
              {/* Keyed by teammate (hunt 59): the add-item draft, folds and open cards belonged to the previous one. */}
              {tab === 'home' && <TeammateBoard key={sel.id} t={sel} tick={tick} onAnswer={answer} setNotice={setNotice} />}
              {tab === 'activity' && <TeammateActivity key={sel.id} t={sel} tick={tick} />}
              {tab === 'files' && draft && (
                <div className="prj-settings">
                  <label className="wide">Name<input value={draft.name} maxLength={64} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
                  <label className="wide">Home folder<input value={draft.folder} placeholder="No home folder" spellCheck={false} onChange={(e) => setDraft({ ...draft, folder: e.target.value })} /></label>
                  <label className="wide">Check-in
                    <span className="seg-control" role="radiogroup" aria-label="Check-in">
                      {Object.entries(CHECKIN_LABEL).map(([k, v]) => <button key={k} type="button" role="radio" aria-checked={draft.checkin === k} className={'seg-btn' + (draft.checkin === k ? ' on' : '')} onClick={() => setDraft({ ...draft, checkin: k })}>{v}</button>)}
                    </span>
                  </label>
                  <label className="wide">Instructions (SOUL.md: who it is and how it works)<textarea rows={7} value={draft.soul} onChange={(e) => setDraft({ ...draft, soul: e.target.value })} /></label>
                  <label className="wide">Memory (MEMORY.md: what it keeps between chats; it adds lessons itself)<textarea rows={5} value={draft.memory} onChange={(e) => setDraft({ ...draft, memory: e.target.value })} /></label>
                  {error && <div className="prj-error wide" role="alert">{error}</div>}
                  <div className="prj-settings-foot"><button type="button" className="primary" disabled={busy === 'save'} onClick={() => save(sel)}>{busy === 'save' ? 'Saving…' : 'Save'}</button></div>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}

export default TeammatesPage;
