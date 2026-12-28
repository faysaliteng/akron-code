// Rows of the panel beside the chat: the project's further folders, what the agent reads about the project every time
// (instructions, memory), and what this chat runs in the background, each with a button that stops it.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { tildePath } from '../../utils/homePath.js';
import { ProjectMemorySection } from '../../features/ProjectMemorySection.jsx';
import { setVisibleInterval, clearVisibleInterval } from '../../utils/visibilityTimers.js';

const api = () => (typeof window !== 'undefined' && window.autobot) || {};
const nameOf = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;

export function FolderRows({ cwd, setNotice }) {
  const [folders, setFolders] = useState([]);
  const [busy, setBusy] = useState(false);
  const usable = Boolean(cwd && api().extraFolders);
  const now = useRef(cwd); now.current = cwd;
  const take = useCallback((r, of) => { if (r && Array.isArray(r.folders) && of === now.current) setFolders(r.folders); }, []);
  useEffect(() => {
    setFolders([]);
    if (usable) api().extraFolders(cwd).then((r) => take(r, cwd)).catch(() => {});
  }, [usable, cwd, take]);
  if (!usable) return null;
  const act = async (call) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await call();
      take(r, cwd);
      if (r && !r.ok && setNotice) setNotice(r.error || 'That did not work.');
    } catch (e) { if (setNotice) setNotice(String((e && e.message) || e)); } finally { setBusy(false); }
  };
  return (
    <>
      {folders.map((f) => (
        <div key={f.path} className="env-crow" title={f.path} data-testid="env-extra-folder">
          <Icon name="Folder" size={15} />
          <span className="env-crow-label">{nameOf(f.path)}<span className="muted"> · {f.there ? tildePath(f.path) : 'not found'}</span></span>
          <button type="button" className="env-crow-act" disabled={busy} aria-label={`Remove ${nameOf(f.path)}`} onClick={() => act(() => api().extraFolderRemove(cwd, f.path))}>Remove</button>
        </div>
      ))}
      <button type="button" className="env-crow env-click" disabled={busy} data-testid="env-add-folder" title="The agent can read and change files in this folder too" onClick={() => act(() => api().extraFolderAdd(cwd))}>
        <Icon name="Add" size={15} /><span className="env-crow-label muted">Add a folder</span>
      </button>
    </>
  );
}

const KEPT = [
  { id: 'instructions', label: 'Instructions', icon: 'BookText', keys: ['agents', 'claude'] },
  { id: 'memory', label: 'Memory', icon: 'Memory', keys: ['memory', 'preferences', 'notes'] },
];
/** Two lines that open in place: read, change and save what the agent is told about this project. */
export function KeptRows({ cwd }) {
  const [open, setOpen] = useState('');
  const [files, setFiles] = useState([]);
  const usable = Boolean(cwd && api().projectMemoryList);
  useEffect(() => { setOpen(''); }, [cwd]);
  useEffect(() => {
    let alive = true;
    setFiles([]);
    if (usable) api().projectMemoryList(cwd).then((r) => { if (alive) setFiles((r && r.files) || []); }).catch(() => {});
    return () => { alive = false; };
  }, [usable, cwd, open]);
  if (!usable) return null;
  return (
    <section className="env-sec env-compact">
      {KEPT.map((k) => {
        const kept = files.filter((f) => k.keys.includes(f.key) && f.exists);
        const notes = kept.reduce((n, f) => n + ((f.bullets && f.bullets.length) || 0), 0);
        const isOpen = open === k.id;
        return (
          <React.Fragment key={k.id}>
            <button type="button" className="env-crow env-click" aria-expanded={isOpen} data-testid={`env-${k.id}`} onClick={() => setOpen(isOpen ? '' : k.id)}>
              <Icon name={k.icon} size={15} />
              <span className="env-crow-label">{k.label} <span className="muted">{isOpen ? '⌄' : '›'}</span></span>
              <span className="env-crow-val muted">{!kept.length ? 'None yet' : k.id === 'memory' && notes ? `${notes} note${notes === 1 ? '' : 's'}` : kept.map((f) => nameOf(f.rel)).join(', ')}</span>
            </button>
            {isOpen && <ProjectMemorySection cwd={cwd} only={k.keys} />}
          </React.Fragment>
        );
      })}
    </section>
  );
}

/** What the messages say about background work, put right by what really runs: a command in the background has its answer at once and still runs. */
export function mergeTasks(told, jobs) {
  const rest = jobs.map((j) => ({ id: j.id, label: String(j.label || j.kind).replace(/\s+/g, ' ').slice(0, 80), state: j.status === 'running' ? 'running' : j.status === 'completed' ? 'done' : j.status, stop: j.status === 'running', seconds: j.elapsedSeconds }));
  const ids = new Set(rest.map((j) => j.id));
  return [...told.filter((t) => ![...ids].some((id) => String(t.answer || '').includes(id))).map(({ answer, ...t }) => t), ...rest];
}
export function BackgroundTasks({ convId, told, live }) {
  const [jobs, setJobs] = useState([]);
  const now = useRef(convId); now.current = convId;
  const load = useCallback(() => {
    if (!convId || !api().bgList) return;
    api().bgList(convId).then((r) => { if (now.current === convId) setJobs(Array.isArray(r) ? r : []); }).catch(() => {});
  }, [convId]);
  const runs = jobs.some((j) => j.status === 'running');
  useEffect(() => { setJobs([]); }, [convId]);
  useEffect(() => { load(); }, [load, told.length, live]);
  useEffect(() => {
    if (!runs && !live) return undefined;
    const t = setVisibleInterval(load, 2000);
    return () => clearVisibleInterval(t);
  }, [load, runs, live]);
  const tasks = mergeTasks(told, jobs);
  if (!tasks.length) return null;
  const running = tasks.filter((t) => t.state === 'running');
  const count = (s) => tasks.filter((t) => t.state === s).length;
  const stoppable = running.filter((t) => t.stop);
  const stop = async (id) => { try { await (id ? api().bgStop(convId, id) : api().bgStopAll(convId)); } catch (_) { /* the list shows what still runs */ } load(); };
  return (
    <section className="env-sec env-compact" data-testid="env-background">
      <div className="env-sec-title">Background tasks{stoppable.length > 1 && <button type="button" className="env-crow-act env-title-act" data-testid="env-stop-all" onClick={() => stop('')}>Stop all</button>}</div>
      {running.slice(-12).map((t) => (
        <div key={t.id} className="env-crow">
          <span className="env-spin" aria-hidden="true" /><span className="env-crow-label" title={t.label}>{t.label}</span>
          {t.stop ? <button type="button" className="env-crow-act" aria-label={`Stop ${t.label}`} onClick={() => stop(t.id)}>Stop</button> : <span className="env-crow-val muted">running</span>}
        </div>
      ))}
      {tasks.length > running.length && (
        <div className="env-crow"><Icon name="Check" size={15} /><span className="env-crow-label">{[count('done') && `${count('done')} finished`, count('stopped') && `${count('stopped')} stopped`].filter(Boolean).join(', ')}</span>{count('failed') > 0 && <span className="env-crow-val env-bad">{count('failed')} failed</span>}</div>
      )}
    </section>
  );
}
