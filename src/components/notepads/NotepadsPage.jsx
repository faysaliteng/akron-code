import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { MarkdownBlock } from '../chat/StreamingMarkdown.jsx';
import { notepadNameFrom, notepadKey, filterNotepads } from './notepadsModel.mjs';
import { isComposingEvent } from '../../utils/imeGuard.js';
import { createRequestSeq, copyText } from '../../utils/r1-hunt59.js';
import { tr } from '../../utils/r1-i18n.js';
import '../../styles/notepads.css';

// Notepads (Cursor parity, 11 Dec 2026): reusable markdown notes kept by Akron, for this project and
// for every project (global). Make, rename, edit, delete and search them here; attach one to a
// message with @notepad:<name>; the agent reads them with the NotepadRead tool. Stored under Akron's
// data folder (electron/notepads.js). Edits save on their own a moment after typing stops.

const SAVE_AFTER_MS = 700;

export function NotepadsPage({ cwd = '', setNotice }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const [list, setList] = useState(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState(null); // search results from the main process (text matches)
  const [scopeTab, setScopeTab] = useState('all');
  const [sel, setSel] = useState(null); // { name, scope }
  const [text, setText] = useState('');
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState(false);
  const [creating, setCreating] = useState(null); // { name, scope }
  const [renaming, setRenaming] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');
  const saveTimer = useRef(null);
  const latest = useRef({ sel: null, text: '', dirty: false });
  latest.current = { sel, text, dirty };

  const load = useCallback(async () => {
    if (!api || !api.notepadsList) { setList([]); return; }
    const r = await api.notepadsList(cwd).catch(() => null);
    setList((r && r.notepads) || []);
  }, [api, cwd]);
  useEffect(() => { load(); }, [load]);

  // Text search runs in the main process (names and contents); short queries filter names here.
  useEffect(() => {
    const q = query.trim();
    if (!q || !api || !api.notepadsList) { setFound(null); return undefined; }
    let alive = true;
    const t = setTimeout(() => { api.notepadsList(cwd, q).then((r) => { if (alive) setFound((r && r.notepads) || []); }).catch(() => {}); }, 200);
    return () => { alive = false; clearTimeout(t); };
    // `list`: after a rename, delete or save the results are read again (a deleted notepad stayed in them, hunt 61).
  }, [api, cwd, query, list]);

  const flush = useCallback(async () => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    const { sel: s, text: body, dirty: d } = latest.current;
    if (!s || !d || !api || !api.notepadsSave) return true;
    // Save to the project the notepad was opened in, not whatever cwd is current now.
    const r = await api.notepadsSave({ name: s.name, scope: s.scope, cwd: s.cwd, content: body }).catch((e) => ({ ok: false, error: e && e.message }));
    if (!r || !r.ok) { setError((r && r.error) || 'Could not save the notepad.'); return false; }
    const cur = latest.current;
    const same = cur.sel && cur.sel.name === s.name && cur.sel.scope === s.scope && cur.sel.cwd === s.cwd;
    if (same) {
      if (cur.text === body) setDirty(false); // nothing typed during the save
      else if (!saveTimer.current) saveTimer.current = setTimeout(() => { flushRef.current(); }, SAVE_AFTER_MS); // typed during the save: save again
    }
    load();
    return true;
  }, [api, load]);
  const flushRef = useRef(flush);
  flushRef.current = flush;
  // Save what was typed when the page closes, then drop the selection when the project changes
  // (it belongs to the old project and must never be written into the new one).
  useEffect(() => () => {
    flushRef.current();
    if (openSeq.current) openSeq.current.cancel(); // an open still reading the old project's notepad is dropped
    setSel(null); setText(''); setDirty(false); setRenaming(''); setConfirmDelete(false);
  }, [cwd]);

  // Hunt 59 (r1, item 20): clicking A then B quickly opens B even when A's read answers last, and
  // text typed into the open notepad while the next one loads is saved before it is replaced.
  const openSeq = useRef(null);
  if (!openSeq.current) openSeq.current = createRequestSeq();
  const open = useCallback(async (n) => {
    const req = openSeq.current.next();
    if (!(await flush())) return; // the save failed: stay on this notepad, flush() already showed the error
    if (!openSeq.current.isCurrent(req)) return;
    setError(''); setRenaming(''); setConfirmDelete(false);
    const r = api && api.notepadsRead ? await api.notepadsRead({ name: n.name, scope: n.scope, cwd }).catch(() => null) : null;
    if (!openSeq.current.isCurrent(req)) return;
    if (!r || !r.ok) { setError((r && r.error) || 'Could not open the notepad.'); return; }
    if (latest.current.dirty) {
      if (!(await flush())) return; // typed during the read and that save failed: stay, with the error shown
      if (!openSeq.current.isCurrent(req)) return;
    }
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    setSel({ name: r.name, scope: r.scope, cwd });
    setText(r.content || '');
    setDirty(false);
  }, [api, cwd, flush]);

  const onType = (v) => {
    setText(v);
    setDirty(true);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { flush(); }, SAVE_AFTER_MS);
  };

  const create = async () => {
    const name = notepadNameFrom(creating && creating.name);
    if (!name) { setError('A name is 1 to 60 letters, digits, dots, dashes or underscores.'); return; }
    const r = await api.notepadsCreate({ name, scope: creating.scope, cwd, content: '' }).catch((e) => ({ ok: false, error: e && e.message }));
    if (!r || !r.ok) { setError((r && r.error) || 'Could not make the notepad.'); return; }
    setCreating(null); setError('');
    await load();
    open({ name: r.name, scope: r.scope });
  };

  const rename = async () => {
    const newName = notepadNameFrom(renaming);
    if (!sel || !newName) { setError('A name is 1 to 60 letters, digits, dots, dashes or underscores.'); return; }
    if (!(await flush())) return; // the save failed: keep the error and the unsaved text
    const r = await api.notepadsRename({ name: sel.name, scope: sel.scope, cwd, newName }).catch((e) => ({ ok: false, error: e && e.message }));
    if (!r || !r.ok) { setError((r && r.error) || 'Could not rename the notepad.'); return; }
    setSel({ name: r.name, scope: r.scope, cwd }); setRenaming(''); setError('');
    load();
  };

  const remove = async () => {
    if (!sel) return;
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    const r = await api.notepadsRemove({ name: sel.name, scope: sel.scope, cwd }).catch((e) => ({ ok: false, error: e && e.message }));
    if (!r || !r.ok) { setError((r && r.error) || 'Could not delete the notepad.'); return; }
    if (setNotice) setNotice(`Deleted notepad ${sel.name}`);
    setSel(null); setText(''); setDirty(false); setConfirmDelete(false);
    load();
  };

  const copyMention = () => {
    if (!sel) return;
    const token = '@notepad:' + sel.name;
    copyText(token).then((c) => { if (setNotice) setNotice(c.ok ? `Copied ${token}` : tr('Could not copy: {error}', { error: c.error })); });
  };

  const shown = useMemo(() => filterNotepads(found || list || [], { scope: scopeTab, query: found ? '' : query }), [found, list, scopeTab, query]);
  const noProject = !cwd;

  return (
    <div className="panel np-page" data-testid="notepads-page">
      <div className="prj-head">
        <h2>Notepads</h2>
        <button type="button" className="primary" onClick={() => { setCreating({ name: '', scope: noProject ? 'global' : 'project' }); setError(''); }} data-testid="notepad-new"><Icon name="Add" size={13} /> New notepad</button>
      </div>
      <p className="muted">Reusable notes in markdown: checklists, conventions, context you give the agent again and again. Mention one in a message with @notepad:name, or ask the agent to read it. Project notepads belong to this folder; global ones show in every project.</p>

      {creating && (
        <div className="np-create" data-testid="notepad-create">
          <input autoFocus value={creating.name} placeholder="release-checklist" aria-label="Notepad name" onChange={(e) => setCreating({ ...creating, name: e.target.value })} onKeyDown={(e) => { if (isComposingEvent(e)) return; if (e.key === 'Enter') create(); if (e.key === 'Escape') setCreating(null); }} />
          <select value={creating.scope} aria-label="Where the notepad belongs" onChange={(e) => setCreating({ ...creating, scope: e.target.value })}>
            <option value="project" disabled={noProject}>This project</option>
            <option value="global">Global</option>
          </select>
          <button type="button" className="primary" onClick={create}>Create</button>
          <button type="button" onClick={() => setCreating(null)}>Cancel</button>
        </div>
      )}
      {error && <div className="clone-err" role="alert">{error}</div>}

      <div className="np-body">
        <div className="np-list-col">
          <div className="np-search">
            <Icon name="Search" size={13} />
            <input value={query} placeholder="Search notepads" aria-label="Search notepads" onChange={(e) => setQuery(e.target.value)} data-testid="notepad-search" />
          </div>
          <div className="np-tabs" role="tablist" aria-label="Notepad scope">
            {[['all', 'All'], ['project', 'This project'], ['global', 'Global']].map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={scopeTab === id} className={scopeTab === id ? 'on' : ''} onClick={() => setScopeTab(id)}>{label}</button>
            ))}
          </div>
          <div className="np-list" role="listbox" aria-label="Notepads">
            {list === null && <div className="muted np-empty">Loading…</div>}
            {list !== null && shown.length === 0 && <div className="muted np-empty">{query.trim() ? 'No notepad matches.' : 'No notepads yet.'}</div>}
            {shown.map((n) => {
              const on = sel && notepadKey(sel) === notepadKey(n);
              return (
                <button key={notepadKey(n)} type="button" role="option" aria-selected={!!on} className={'np-row' + (on ? ' on' : '')} onClick={() => open(n)}>
                  <span className="np-row-head"><Icon name="Note" size={13} /><b data-no-i18n="">{n.name}</b><span className="np-scope">{n.scope === 'global' ? 'Global' : 'Project'}</span></span>
                  {(n.snippet || n.preview) ? <span className="np-row-sub" data-no-i18n="">{n.snippet || n.preview}</span> : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="np-editor-col">
          {!sel && <div className="muted np-empty">Pick a notepad, or make a new one.</div>}
          {sel && (
            <>
              <div className="np-editor-head">
                {renaming !== ''
                  ? (
                    <span className="np-rename">
                      <input autoFocus value={renaming} aria-label="New name" onChange={(e) => setRenaming(e.target.value)} onKeyDown={(e) => { if (isComposingEvent(e)) return; if (e.key === 'Enter') rename(); if (e.key === 'Escape') setRenaming(''); }} />
                      <button type="button" className="primary" onClick={rename}>Rename</button>
                      <button type="button" onClick={() => setRenaming('')}>Cancel</button>
                    </span>
                  )
                  : <b className="np-title" data-no-i18n="">@notepad:{sel.name}</b>}
                <span className="np-saved muted">{dirty ? 'Saving…' : 'Saved'}</span>
                <span className="np-actions">
                  <button type="button" className={preview ? 'on' : ''} onClick={() => setPreview((v) => !v)} aria-pressed={preview} title="Show the notepad as formatted markdown">{preview ? 'Edit' : 'Preview'}</button>
                  <button type="button" onClick={copyMention} title="Copy the @notepad mention">Copy mention</button>
                  <button type="button" onClick={() => { setRenaming(sel.name); setConfirmDelete(false); }}><Icon name="Edit" size={12} /> Rename</button>
                  <button type="button" className="danger" onClick={() => setConfirmDelete(true)} data-testid="notepad-delete"><Icon name="Trash" size={12} /> Delete</button>
                </span>
              </div>
              {confirmDelete && (
                <div className="np-confirm" role="alertdialog" aria-label="Delete notepad">
                  <span>Delete this notepad? This cannot be undone.</span>
                  <button type="button" className="danger" onClick={remove}>Delete</button>
                  <button type="button" onClick={() => setConfirmDelete(false)}>Keep it</button>
                </div>
              )}
              {preview
                ? <div className="np-preview"><MarkdownBlock text={text || '*(empty)*'} /></div>
                : <textarea className="np-text" value={text} spellCheck={false} aria-label="Notepad text (markdown)" placeholder="Write in markdown…" onChange={(e) => onType(e.target.value)} onBlur={() => flush()} data-testid="notepad-text" />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default NotepadsPage;
