import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Icon } from '../Icon.jsx';
import { EmptyState, ErrorState, LoadingState } from '../common/States.jsx';
// Paths read shorter with the home folder as ~ (the full path stays in the tooltip).
import { tildePath } from '../../utils/homePath.js';
// Item 58 (a, d): New workspace… and drag to reorder.
import { NewWorkspacePanel } from './NewWorkspacePanel.jsx';
import { moveId } from '../../utils/projectSystem.js';
import { latestChatIn } from '../sidebar/workspaceTree.js';
import { isComposingEvent } from '../../utils/imeGuard.js';
import { tr, tfCount } from '../../utils/r1-i18n.js';
const PERMISSION_LABELS = [['', 'As in the composer'], ['ask', 'Ask before acting'], ['auto', 'Auto'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan first']];

// Item 58 (owner, 2 Dec 19:45: "we need a project system the same as Orca"), in our
// own design (docs/plans/project-system.md): add a project three ways, see where each
// lives, give it settings, hide or remove it (its files always stay), start a chat in it.
const WAYS = [
  { id: 'folder', label: 'Open a folder' },
  { id: 'clone', label: 'Clone a repository' },
  { id: 'new', label: 'Start a new project' },
];
const envText = (env) => Object.entries(env || {}).map(([k, v]) => `${k}=${v}`).join('\n');
const parseEnv = (text) => Object.fromEntries(String(text || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#') && l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
// The folder new projects and clones go into, remembered between visits.
const PARENT_KEY = 'autobot:projects:lastParent';
const lastParent = () => { try { return localStorage.getItem(PARENT_KEY) || ''; } catch (_) { return ''; } };
const rememberParent = (p) => { try { if (p) localStorage.setItem(PARENT_KEY, p); } catch (_) {} };
const baseName = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
// Windows folders are compared with `/` and without case (hunt 61: a chat folder inside a project was offered again).
const cmpDir = (p) => { const s = String(p || '').replace(/(.)[\\/]+$/, '$1'); return /^([a-z]:|\\\\)/i.test(s) ? s.replace(/\\/g, '/').toLowerCase() : s; };
/** A chat folder is already a project when it is the project's folder or inside it. */
export const coveredBy = (dir, projects) => projects.some((p) => { const d = cmpDir(dir); const root = cmpDir(p.path); return d === root || d.startsWith(root.replace(/\/+$/, '') + '/'); });

export function ProjectsPage({ onNewChatIn, convs = [], onSelectConv, setNotice, legacy, chatFolders = [], onChanged, focusWorkspace = '', onFocusDone }) {
  const api = typeof window !== 'undefined' ? window.autobot : null;
  // A worktree's "Open chat" opens its latest chat; only a worktree with no chat starts a new one.
  const openChatIn = (dir) => { const c = onSelectConv ? latestChatIn(convs, dir) : null; if (c) onSelectConv(c.id); else onNewChatIn(dir); };
  const [projects, setProjects] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [adding, setAdding] = useState(false);
  const [way, setWay] = useState('folder');
  const [form, setForm] = useState(() => ({ dir: '', url: '', parent: lastParent(), name: '', cloneName: '' }));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState(''); // Hunt 59 (r1, item 12): shown in the project's own settings panel
  const [openSettings, setOpenSettings] = useState('');
  const [draft, setDraft] = useState(null);
  const [showHidden, setShowHidden] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState('');
  const [suggestLimit, setSuggestLimit] = useState(5);
  const [existing, setExisting] = useState(null); // Set of chat folders still on disk
  const [workspaceFor, setWorkspaceFor] = useState(''); // project id whose New workspace… is open
  const [dragArmed, setDragArmed] = useState(''); // the row whose handle is held
  const [dragId, setDragId] = useState('');
  const [dropOn, setDropOn] = useState('');
  // The sidebar's "New workspace…" opens this page with that project's form open.
  useEffect(() => { if (focusWorkspace) { setWorkspaceFor(focusWorkspace); if (onFocusDone) onFocusDone(); } }, [focusWorkspace, onFocusDone]);
  const chatPathsKey = (chatFolders || []).map((f) => f && f.path).join('\n');
  useEffect(() => {
    let alive = true;
    const paths = chatPathsKey ? chatPathsKey.split('\n').slice(0, 400) : [];
    if (!api || !api.projectsExisting || !paths.length) { setExisting(null); return undefined; }
    api.projectsExisting(paths).then((r) => { if (alive && r && r.ok) setExisting(new Set(r.paths || [])); }).catch(() => {});
    return () => { alive = false; };
  }, [api, chatPathsKey]);

  const load = useCallback(async () => {
    if (!api || !api.projectsList) { setLoaded(true); return; }
    try {
      const r = await api.projectsList();
      if (r && r.ok) { setProjects(r.projects || []); if (onChanged) onChanged(r.projects || []); setLoadError(''); }
      else setLoadError((r && r.error) || 'Could not read your projects.');
    } catch (e) { setLoadError((e && e.message) || 'Could not read your projects.'); }
    setLoaded(true);
  }, [api, onChanged]);
  useEffect(() => { load(); }, [load]);

  const pick = async (key) => {
    try { const d = await api.pickFolder(); if (d) setForm((f) => ({ ...f, [key]: d })); } catch (_) {}
  };
  const submit = async () => {
    setError(''); setBusy('add');
    try {
      const parent = form.parent.trim();
      const r = way === 'folder' ? await api.projectsAddFolder(form.dir.trim())
        : way === 'clone' ? await api.projectsClone(form.url, parent, form.cloneName)
          : await api.projectsCreate(form.name, parent);
      if (!r || !r.ok) { setError((r && r.error) || 'That did not work.'); return; }
      if (way !== 'folder') rememberParent(parent);
      if (setNotice) setNotice(`Added ${r.project.name}`);
      setForm({ dir: '', url: '', parent: way !== 'folder' ? parent : form.parent, name: '', cloneName: '' });
      setAdding(false);
      await load();
    } finally { setBusy(''); }
  };
  const addChatFolder = async (dir) => {
    setBusy('chat:' + dir);
    try {
      const r = await api.projectsAddFolder(dir);
      if (!r || !r.ok) { if (setNotice) setNotice((r && r.error) || 'That did not work.'); return; }
      if (setNotice) setNotice(`Added ${r.project.name}`);
      await load();
    } finally { setBusy(''); }
  };
  const addAllChatFolders = async (dirs) => {
    setBusy('chat:all');
    let n = 0;
    try {
      for (const d of dirs) { const r = await api.projectsAddFolder(d); if (r && r.ok) n += 1; }
      if (setNotice) setNotice(tfCount(n, { one: 'Added {n} project', other: 'Added {n} projects' }));
      await load();
    } finally { setBusy(''); }
  };
  const act = async (fn, id, ...args) => { setBusy(`${fn}:${id}`); try { const r = await api[fn](id, ...args); if (r && r.ok === false && setNotice) setNotice(r.error); await load(); return r; } finally { setBusy(''); } };
  const openDraft = (p) => { setSaveError(''); setOpenSettings(openSettings === p.id ? '' : p.id); setDraft({ name: p.name, group: p.group || '', model: p.settings?.model || '', swarm: p.settings?.swarm == null ? '' : p.settings.swarm ? 'on' : 'off', setupScript: p.settings?.setupScript || '', env: envText(p.settings?.env), branchPrefix: p.settings?.branchPrefix || '', baseBranch: p.settings?.baseBranch || '', permissions: p.settings?.permissions || '' }); };
  const workspaceMade = async (r) => {
    setWorkspaceFor('');
    const bits = [`Workspace ${r.workspace.branch}`];
    if (r.port) bits.push(`port ${r.port}`);
    if (r.copied && r.copied.length) bits.push(tfCount(r.copied.length, { one: '{n} .env file copied', other: '{n} .env files copied' }));
    if (r.setup) bits.push(r.setup.ok ? 'setup script ran' : 'setup script failed (see the chat folder)');
    if (setNotice) setNotice(bits.join(' · '));
    await load();
    if (onNewChatIn) onNewChatIn(r.workspace.path);
  };
  // Drag a row by its handle onto another row: the dragged project takes that place.
  const dropRow = async (targetId) => {
    const from = dragId;
    setDragId(''); setDropOn(''); setDragArmed('');
    if (!from || from === targetId) return;
    const ids = moveId(projects.map((p) => p.id), from, targetId);
    setProjects((cur) => ids.map((id) => cur.find((p) => p.id === id)).filter(Boolean));
    try { await api.projectsReorder(ids); } catch (_) {}
    await load();
  };
  // Hunt 59 (r1, item 12): a refused rename (or group/settings save) shows its reason inside this
  // project's settings panel; before, the error went to the Add project panel, which is closed here.
  const saveDraft = async (p) => {
    setBusy('save:' + p.id); setSaveError('');
    const refused = (r) => r && r.ok === false;
    try {
      if (draft.name.trim() !== p.name) { const r = await api.projectsRename(p.id, draft.name); if (refused(r)) { setSaveError(r.error || tr('Could not rename the project.')); return; } }
      if ((draft.group || '') !== (p.group || '')) { const r = await api.projectsSetGroup(p.id, draft.group); if (refused(r)) { setSaveError(r.error || tr('Could not change the group.')); return; } }
      const r = await api.projectsSetSettings(p.id, { model: draft.model.trim(), swarm: draft.swarm === '' ? null : draft.swarm === 'on', setupScript: draft.setupScript, env: parseEnv(draft.env), branchPrefix: draft.branchPrefix.trim(), baseBranch: draft.baseBranch.trim(), permissions: draft.permissions || '' });
      if (refused(r)) { setSaveError(r.error || tr('Could not save the settings.')); return; }
      if (setNotice) setNotice(`Saved ${draft.name.trim() || p.name}`);
      setOpenSettings(''); setError('');
      await load();
    } catch (e) {
      setSaveError(String((e && e.message) || e));
    } finally { setBusy(''); }
  };

  const shown = projects.filter((p) => !p.hidden);
  const hidden = projects.filter((p) => p.hidden);
  const groups = useMemo(() => {
    const m = new Map();
    for (const p of shown) { const g = p.group || ''; if (!m.has(g)) m.set(g, []); m.get(g).push(p); }
    return [...m.entries()].sort((a, b) => (a[0] === '' ? -1 : b[0] === '' ? 1 : a[0].localeCompare(b[0])));
  }, [shown]);
  const canSubmit = way === 'folder' ? Boolean(form.dir.trim()) : way === 'clone' ? Boolean(form.url.trim() && form.parent.trim()) : Boolean(form.name.trim() && form.parent.trim());
  // Folders your chats already use that are not projects yet (most chats first).
  const fromChats = useMemo(() => (chatFolders || []).filter((f) => f && f.path && (!existing || existing.has(f.path)) && !coveredBy(f.path, projects)), [chatFolders, projects, existing]);
  const onEnter = (e) => { if (e.key === 'Enter' && !isComposingEvent(e) && canSubmit && busy !== 'add') submit(); };
  const parentField = (
    <div className="prj-pathfield">
      <input value={form.parent} placeholder="/Users/you/Projects" onChange={(e) => setForm({ ...form, parent: e.target.value })} onKeyDown={onEnter} aria-label="Put it in (folder path)" spellCheck={false} />
      <button type="button" className="cust-ghost-btn" onClick={() => pick('parent')}>Choose…</button>
    </div>
  );

  const row = (p) => (
    <div key={p.id} className={'prj-row' + (p.missing ? ' missing' : '') + (dragId === p.id ? ' dragging' : '') + (dropOn === p.id && dragId && dragId !== p.id ? ' drop-before' : '')} data-testid="project-row"
      draggable={dragArmed === p.id}
      onDragStart={(e) => { if (dragArmed !== p.id) return; setDragId(p.id); try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/akron-project', p.id); } catch (_) {} }}
      onDragEnd={() => { setDragId(''); setDropOn(''); setDragArmed(''); }}
      onDragOver={(e) => { if (!dragId) return; e.preventDefault(); if (dropOn !== p.id) setDropOn(p.id); }}
      onDrop={(e) => { if (!dragId) return; e.preventDefault(); dropRow(p.id); }}>
      <div className="prj-main">
        <span className="prj-drag" title="Drag to reorder" aria-label={`Drag ${p.name} to reorder`} onMouseDown={() => setDragArmed(p.id)} onMouseUp={() => { if (!dragId) setDragArmed(''); }}><Icon name="Reorder" size={13} /></span>
        <Icon name={p.git ? 'GitBranch' : 'Folder'} size={15} />
        <div className="prj-text">
          <div className="prj-name">{p.name}{p.git && <span className="prj-badge">git</span>}</div>
          <div className="prj-path" title={p.path}>{p.missing ? 'Folder not found: it was moved or deleted.' : tildePath(p.path)}</div>
        </div>
        <div className="prj-actions">
          {!p.missing && onNewChatIn && <button type="button" className="cust-ghost-btn" onClick={() => onNewChatIn(p.path)}><Icon name="Add" size={12} /> New chat</button>}
          {!p.missing && p.git && <button type="button" className="cust-ghost-btn" aria-expanded={workspaceFor === p.id} data-testid="project-new-workspace" onClick={() => setWorkspaceFor(workspaceFor === p.id ? '' : p.id)}><Icon name="GitBranch" size={12} /> New workspace…</button>}
          <button type="button" className="cust-ghost-btn" aria-expanded={openSettings === p.id} onClick={() => openDraft(p)}>Settings</button>
          <button type="button" className="cust-ghost-btn" disabled={busy === 'projectsSetHidden:' + p.id} onClick={() => act('projectsSetHidden', p.id, true)}>Hide</button>
          <button type="button" className="cust-ghost-btn" aria-expanded={confirmRemove === p.id} onClick={() => setConfirmRemove(confirmRemove === p.id ? '' : p.id)}>Remove</button>
        </div>
      </div>
      {Array.isArray(p.workspaces) && p.workspaces.length > 0 && (
        <div className="prj-ws-list" data-testid="project-workspaces">
          {p.workspaces.map((w) => (
            <div key={w.id || w.path} className="prj-ws">
              <Icon name="GitBranch" size={11} />
              <span className="prj-ws-branch" title={w.path}>{w.branch}</span>
              {w.port > 0 && <span className="prj-ws-port">:{w.port}</span>}
              {w.source && (w.source.kind === 'issue' || w.source.kind === 'pr') && <span className="muted small">{w.source.kind === 'pr' ? 'PR' : 'issue'} #{w.source.number}</span>}
              {onNewChatIn && <button type="button" className="cust-ghost-btn" onClick={() => openChatIn(w.path)}>Open chat</button>}
            </div>
          ))}
        </div>
      )}
      {workspaceFor === p.id && <NewWorkspacePanel project={p} onCreated={workspaceMade} onCancel={() => setWorkspaceFor('')} />}
      {confirmRemove === p.id && (
        <div className="prj-confirm" role="alertdialog" aria-label={`Remove ${p.name}`}>
          <span>Remove from Akron? Files stay: Akron forgets <b>{p.name}</b> and its settings; the folder and its chats are kept.</span>
          <button type="button" className="cust-ghost-btn" onClick={() => setConfirmRemove('')}>Cancel</button>
          <button type="button" className="cust-ghost-btn danger" onClick={async () => { setConfirmRemove(''); const r = await act('projectsRemove', p.id); if (r && r.ok && setNotice) setNotice(`Removed ${p.name} from Akron. Its files stay.`); }}>Remove</button>
        </div>
      )}
      {openSettings === p.id && draft && (
        <div className="prj-settings">
          <label>Name<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
          <label>Group<input value={draft.group} placeholder="No group" onChange={(e) => setDraft({ ...draft, group: e.target.value })} /></label>
          <label>Default model<input value={draft.model} placeholder="auto, or a model name (opus 5.5)" onChange={(e) => setDraft({ ...draft, model: e.target.value })} /></label>
          <label>Swarm<select value={draft.swarm} onChange={(e) => setDraft({ ...draft, swarm: e.target.value })}><option value="">As in Settings</option><option value="on">On</option><option value="off">Off</option></select></label>
          <label>Permissions for new chats<select value={draft.permissions} onChange={(e) => setDraft({ ...draft, permissions: e.target.value })}>{PERMISSION_LABELS.map(([v, l]) => <option key={v || 'none'} value={v}>{l}</option>)}</select></label>
          <label className="wide">Setup script (runs once in every new workspace)<textarea rows={2} value={draft.setupScript} placeholder="npm ci && cp .env.example .env" onChange={(e) => setDraft({ ...draft, setupScript: e.target.value })} /></label>
          <label className="wide">Environment variables (KEY=value, one per line)<textarea rows={2} value={draft.env} onChange={(e) => setDraft({ ...draft, env: e.target.value })} /></label>
          <label>Branch prefix<input value={draft.branchPrefix} placeholder="none" onChange={(e) => setDraft({ ...draft, branchPrefix: e.target.value })} /></label>
          <label>Base branch<input value={draft.baseBranch} placeholder="the default branch" onChange={(e) => setDraft({ ...draft, baseBranch: e.target.value })} /></label>
          {saveError && <div className="prj-error wide" role="alert" data-testid="project-save-error">{saveError}</div>}
          <div className="prj-settings-foot"><button type="button" className="primary" disabled={busy === 'save:' + p.id} onClick={() => saveDraft(p)}>{busy === 'save:' + p.id ? 'Saving…' : 'Save'}</button><button type="button" className="cust-ghost-btn" onClick={() => setOpenSettings('')}>Cancel</button></div>
        </div>
      )}
    </div>
  );

  return (
    <div className="panel prj-page" data-testid="projects-page">
      <div className="prj-head">
        <h2>Projects</h2>
        <button type="button" className="primary" onClick={() => { setAdding((v) => !v); setError(''); }} aria-expanded={adding}><Icon name="Add" size={13} /> Add project</button>
      </div>
      <p className="muted">The folders you work in. Akron keeps each project's settings; removing a project never deletes its files.</p>

      {adding && (
        <div className="prj-add" data-testid="project-add">
          <div className="prj-ways" role="tablist">
            {WAYS.map((w) => <button key={w.id} type="button" role="tab" aria-selected={way === w.id} className={way === w.id ? 'on' : ''} onClick={() => { setWay(w.id); setError(''); }}>{w.label}</button>)}
          </div>
          {way === 'folder' && (
            <div className="prj-fields col">
              <label className="prj-lbl">Folder</label>
              <div className="prj-pathfield">
                <input value={form.dir} placeholder="/Users/you/code/my-app" onChange={(e) => setForm({ ...form, dir: e.target.value })} onKeyDown={onEnter} aria-label="Folder path" spellCheck={false} />
                <button type="button" className="cust-ghost-btn" onClick={() => pick('dir')}>Choose…</button>
              </div>
              <span className="muted small">A folder inside a git repository adds the whole repository.</span>
            </div>
          )}
          {way === 'clone' && (
            <div className="prj-fields col">
              <label className="prj-lbl">Repository</label>
              <input placeholder="https://github.com/owner/repo.git" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} onKeyDown={onEnter} aria-label="Repository URL" spellCheck={false} />
              <label className="prj-lbl">Put it in</label>
              {parentField}
              <input placeholder="Folder name (optional)" value={form.cloneName} onChange={(e) => setForm({ ...form, cloneName: e.target.value })} onKeyDown={onEnter} aria-label="Folder name" />
            </div>
          )}
          {way === 'new' && (
            <div className="prj-fields col">
              <label className="prj-lbl">Name</label>
              <input placeholder="Project name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} onKeyDown={onEnter} aria-label="Project name" />
              <label className="prj-lbl">Put it in</label>
              {parentField}
              <span className="muted small">{form.name.trim() && form.parent.trim() && !/[\\/]/.test(form.name) && !['.', '..'].includes(form.name.trim()) ? `Akron makes ${form.parent.trim().replace(/\/+$/, '')}/${form.name.trim()}, starts git and makes a first commit with a README.` : 'Akron makes the folder, starts git and makes a first commit with a README.'}</span>
            </div>
          )}
          {error && <div className="prj-error" role="alert">{error}</div>}
          <div className="prj-settings-foot">
            <button type="button" className="primary" disabled={!canSubmit || busy === 'add'} onClick={submit}>{busy === 'add' ? (way === 'clone' ? 'Cloning…' : way === 'new' ? 'Creating…' : 'Adding…') : (way === 'clone' ? 'Clone' : way === 'new' ? 'Create' : 'Add')}</button>
            <button type="button" className="cust-ghost-btn" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </div>
      )}

      {!loaded && <LoadingState label="Loading projects…" skeleton={3} />}
      {loaded && loadError && <ErrorState message={loadError} onRetry={load} />}
      {loaded && !loadError && !projects.length && !adding && (
        <EmptyState
          className="prj-empty"
          icon="Folder"
          title="No projects yet."
          body={fromChats.length ? 'A project is a folder Akron works in: open a folder, clone a repository or start a new one, or add the folders your chats already use (below).' : 'A project is a folder Akron works in: open a folder, clone a repository or start a new one.'}
          actionLabel="Add your first project"
          onAction={() => setAdding(true)}
        />
      )}
      {groups.map(([g, list]) => (
        <section key={g || '_'} className="prj-group">
          {g && <div className="prj-group-title">{g}</div>}
          {list.map(row)}
        </section>
      ))}
      {hidden.length > 0 && (
        <div className="prj-hidden">
          <button type="button" className="cust-pack-link" aria-expanded={showHidden} onClick={() => setShowHidden((v) => !v)}>Hidden projects ({hidden.length})</button>
          {showHidden && hidden.map((p) => (
            <div key={p.id} className="prj-row hidden-row"><div className="prj-main"><Icon name="Folder" size={15} /><div className="prj-text"><div className="prj-name">{p.name}</div><div className="prj-path" title={p.path}>{tildePath(p.path)}</div></div><div className="prj-actions"><button type="button" className="cust-ghost-btn" onClick={() => act('projectsSetHidden', p.id, false)}>Show</button></div></div></div>
          ))}
        </div>
      )}
      {/* Your projects first; the folders chats use (and that still exist) come after. */}
      {fromChats.length > 0 && (
        <section className="prj-group prj-fromchats" data-testid="projects-from-chats">
          <div className="prj-group-head">
            <div className="prj-group-title">Folders your chats use ({fromChats.length})</div>
            {fromChats.length > 1 && <button type="button" className="cust-ghost-btn" disabled={Boolean(busy)} onClick={() => addAllChatFolders(fromChats.map((f) => f.path))}>{busy === 'chat:all' ? 'Adding…' : `Add all ${fromChats.length}`}</button>}
          </div>
          {fromChats.slice(0, suggestLimit).map((f) => (
            <div key={f.path} className="prj-row suggest">
              <div className="prj-main">
                <Icon name="Folder" size={15} />
                <div className="prj-text">
                  <div className="prj-name">{baseName(f.path)}<span className="prj-count">{f.count} chat{f.count === 1 ? '' : 's'}</span></div>
                  <div className="prj-path" title={f.path}>{tildePath(f.path)}</div>
                </div>
                <div className="prj-actions"><button type="button" className="cust-ghost-btn" disabled={Boolean(busy)} onClick={() => addChatFolder(f.path)}>{busy === 'chat:' + f.path ? 'Adding…' : 'Add'}</button></div>
              </div>
            </div>
          ))}
          {fromChats.length > suggestLimit && <button type="button" className="cust-ghost-btn prj-more" onClick={() => setSuggestLimit((n) => n + 10)}>Show {Math.min(10, fromChats.length - suggestLimit)} more</button>}
        </section>
      )}
      {legacy}
    </div>
  );
}

export default ProjectsPage;
