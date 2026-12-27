// Item 46e: the project part of the Memory page. Lists what Akron keeps for the open project
// (electron/project-memory.js): preferences, work notes, remembered facts, AGENTS.md and CLAUDE.md.
// Each file can be opened, edited and saved; a note line in it can be deleted on its own.
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Icon } from '../components/Icon.jsx';

const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;

/** `only`: the keys of the files to show, without the heading (the panel beside the chat). */
export function ProjectMemorySection({ cwd, only = null }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  const usable = Boolean(api && api.projectMemoryList && cwd);
  const [data, setData] = useState(null);
  const [open, setOpen] = useState('');
  const [editing, setEditing] = useState('');
  const [draft, setDraft] = useState('');
  const [note, setNote] = useState('');

  // Hunt 59: loads are numbered; a late answer for the previous project never shows (or seeds an
  // edit draft) under the new one.
  const seqRef = useRef(0);
  useEffect(() => () => { seqRef.current += 1; }, []);
  const load = useCallback(async () => {
    if (!usable) return;
    const mine = ++seqRef.current;
    let next;
    try { next = await api.projectMemoryList(cwd); } catch (e) { next = { ok: false, error: String((e && e.message) || e), files: [] }; }
    if (mine === seqRef.current) setData(next);
  }, [usable, api, cwd]);
  useEffect(() => { setData(null); setOpen(''); setEditing(''); setNote(''); load(); }, [load]);

  if (!usable) {
    return (
      <div className="pmem" data-testid="project-memory">
        <div className="pmem-head"><Icon name="Folder" size={14} /><b>This project</b></div>
        <p className="muted pmem-empty">Open a chat with a project folder to see what Akron keeps for that project.</p>
      </div>
    );
  }
  const files = ((data && data.files) || []).filter((f) => !only || only.includes(f.key));
  const kept = files.filter((f) => f.exists);

  const save = async (f) => {
    let r;
    try { r = await api.projectMemoryWrite(cwd, f.key, draft); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (r && r.ok) { setEditing(''); setNote(`${f.rel} saved.`); load(); } else setNote((r && r.error) || 'Not saved.');
  };
  const removeLine = async (f, b) => {
    let r;
    try { r = await api.projectMemoryRemoveLine(cwd, f.key, b.line, b.text); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    setNote(r && r.ok ? `Deleted from ${f.rel}.` : (r && r.error) || 'Not deleted.');
    load();
  };

  return (
    <div className="pmem" data-testid="project-memory">
      {!only && <div className="pmem-head">
        <Icon name="Folder" size={14} />
        <b>This project</b>
        <span className="muted pmem-root" title={data && data.root}>{baseName(data && data.root)}</span>
        <span className="pmem-grow" />
        <span className="muted pmem-count">{kept.length ? `${kept.length} of ${files.length} files kept` : 'Nothing kept yet'}</span>
      </div>}
      {data && data.error && <p className="muted pmem-empty">{data.error}</p>}
      {files.map((f) => {
        const isOpen = open === f.key;
        const isEdit = editing === f.key;
        return (
          <div key={f.key} className={'pmem-file' + (f.exists ? '' : ' missing')}>
            <button type="button" className="pmem-file-head" aria-expanded={isOpen} onClick={() => { setOpen(isOpen ? '' : f.key); setEditing(''); }}>
              <Icon name={isOpen ? 'CaretDown' : 'CaretRight'} size={11} />
              <span className="pmem-label">{f.label}</span>
              {f.rel !== f.label && <code className="pmem-rel">{f.rel}</code>}
              <span className="pmem-grow" />
              <span className="muted pmem-meta">{f.exists ? (f.bullets.length ? `${f.bullets.length} note${f.bullets.length === 1 ? '' : 's'}` : (f.bytes < 1024 ? `${f.bytes} bytes` : `${Math.round(f.bytes / 1024)} KB`)) : 'not started'}</span>
            </button>
            {isOpen && (
              <div className="pmem-body">
                <p className="muted pmem-hint">{f.hint}</p>
                {isEdit ? (
                  <>
                    <textarea className="pmem-editor" value={draft} spellCheck={false} onChange={(e) => setDraft(e.target.value)} aria-label={f.rel} />
                    <div className="pmem-row">
                      <button type="button" className="btn-mini primary" onClick={() => save(f)}>Save</button>
                      <button type="button" className="btn-mini" onClick={() => setEditing('')}>Cancel</button>
                    </div>
                  </>
                ) : (
                  <>
                    {f.bullets.length > 0 ? (
                      <ul className="pmem-notes">
                        {f.bullets.map((b) => (
                          <li key={b.line}>
                            <span className="pmem-note-text">{b.text}</span>
                            <button type="button" className="icon-btn" title="Delete this note" aria-label={`Delete note: ${b.text}`} onClick={() => removeLine(f, b)}><Icon name="Trash" size={12} /></button>
                          </li>
                        ))}
                      </ul>
                    ) : f.exists ? (
                      <pre className="pmem-pre">{f.content.trim() || '(empty)'}</pre>
                    ) : null}
                    <div className="pmem-row">
                      <button type="button" className="btn-mini" onClick={() => { setEditing(f.key); setDraft(f.exists ? f.content : (f.key === 'memory' ? '# Project Memory\n\n' : '')); }}>{f.exists ? 'Edit' : 'Start this file'}</button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
      {note && <p className="pmem-note muted" role="status">{note}</p>}
    </div>
  );
}

export default ProjectMemorySection;
