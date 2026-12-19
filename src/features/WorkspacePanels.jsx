import React, { useState } from 'react';
import { countOf } from '../utils/plural.js';
import { fmtDateTime, fmtTime, fmtNumber } from '../utils/intl.js';
import { tf } from '../i18n-dom.js';
import { Icon } from '../components/Icon.jsx';
import { normalizeMcpToolEntry } from '../utils/sessionModelState.js';
import { ProjectMemorySection } from './ProjectMemorySection.jsx';
export { normalizeMcpToolEntry };

const makeUid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);

export function MemoryView({ memory, addMemory, convs = [], provider = null, onJumpToMessage, cwd = '', onMemoryChanged }) {
  const [curated, setCurated] = React.useState({ autoCurate: false, entries: [] });
  const [areaFilter, setAreaFilter] = React.useState('all');
  const [editingId, setEditingId] = React.useState(null);
  const [editDraft, setEditDraft] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState('');

  const refreshCurated = React.useCallback(async () => {
    try {
      if (window.autobot && window.autobot.getCuratedMemory) {
        const st = await window.autobot.getCuratedMemory();
        if (st && Array.isArray(st.entries)) setCurated(st);
      }
    } catch (_) {}
  }, []);

  React.useEffect(() => { refreshCurated(); }, [refreshCurated]);
  // Item 46e hand test (5 Dec): notes an agent saved with memory_add after the app started were not
  // on the page (the list was read once at start). Read it again each time the page opens.
  React.useEffect(() => { if (onMemoryChanged) onMemoryChanged(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Item 46e: Auto-Curate runs in the main process; show when it last ran and when it runs next.
  const [autoStatus, setAutoStatus] = React.useState(null);
  const refreshAuto = React.useCallback(async () => {
    try { if (window.autobot && window.autobot.autoCurateStatus) setAutoStatus(await window.autobot.autoCurateStatus()); } catch (_) {}
  }, []);
  React.useEffect(() => { refreshAuto(); }, [refreshAuto, curated.autoCurate]);
  const deleteNote = async (e, i) => {
    if (!window.autobot || !window.autobot.deleteMemoryEntry) return;
    const r = await window.autobot.deleteMemoryEntry({ index: i, ts: e.ts, content: e.content });
    setMsg(r && r.ok ? 'Note deleted.' : (r && r.error) || 'Not deleted.');
    if (onMemoryChanged) onMemoryChanged();
  };

  // Item 46e (code review, 5 Dec): "Clear Manual" called the full clear, so it also wiped every note an
  // agent remembered with memory_add, at one click and with no question. It now removes only the notes
  // added by hand (no category), after asking.
  const clearManual = async () => {
    if (!memory.some((e) => e && !e.category)) { setMsg('No hand-added notes to clear.'); return; }
    if (typeof window.confirm === 'function' && !window.confirm('Delete every hand-added note? Notes the agent remembered stay.')) return;
    if (window.autobot && window.autobot.clearMemory) await window.autobot.clearMemory({ manualOnly: true });
    setMsg('Hand-added notes cleared.');
    if (onMemoryChanged) onMemoryChanged();
  };

  const toggleAuto = async () => {
    if (!window.autobot || !window.autobot.setMemoryAutoCurate) return;
    const r = await window.autobot.setMemoryAutoCurate(!curated.autoCurate);
    if (r && r.state) setCurated(r.state);
  };

  const runCurate = async () => {
    if (!window.autobot || !window.autobot.curateMemory) return;
    setBusy(true); setMsg('');
    try {
      const r = await window.autobot.curateMemory({ convs, provider });
      if (r && r.state) setCurated(r.state);
      if (r && r.ok) setMsg(`Curated ${r.added || 0} new note(s), archived ${r.archived || 0}, rejected ${r.rejected || 0} unverified.`);
    } finally { setBusy(false); }
  };

  const saveEdit = async (id) => {
    if (!window.autobot || !window.autobot.updateCuratedMemory) return;
    const r = await window.autobot.updateCuratedMemory({ id, patch: { content: editDraft } });
    if (r && r.ok === false) { setMsg(r.error || 'Could not update note'); return; }
    setEditingId(null); setEditDraft('');
    await refreshCurated();
  };

  const forgetEntry = async (id) => {
    if (!window.autobot || !window.autobot.deleteCuratedMemory) return;
    await window.autobot.deleteCuratedMemory(id);
    await refreshCurated();
  };

  const activeCurated = (curated.entries || []).filter((e) => !e.archived && (areaFilter === 'all' || e.area === areaFilter));

  return (
    <div className="panel">
      <div className="panel-head"><h2>Long-term memory</h2>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" className="btn-mini primary" disabled={busy} onClick={runCurate}>{busy ? 'Curating…' : 'Curate Now'}</button>
          {/* A new note makes the last action's line ("Hand-added notes cleared.") stale, so it goes (46e round 6 on 1.7.53). */}
          <button type="button" className="btn-mini" onClick={() => { setMsg(''); addMemory(); }}>+ Add Manual</button>
          <button type="button" className="btn-mini" onClick={clearManual}>Clear Manual</button>
        </div>
      </div>

      <div className="oc-row" style={{ marginBottom: 10 }}>
        <div className="oc-row-meta">
          <div className="oc-row-title">Auto-Curate from My Messages (opt-in)</div>
          <div className="oc-row-sub">Reads only your own messages (ignores external tool/web output) and requires a verbatim quote for every fact. When on, it runs in the background at most every 6 hours, merges notes that replace older ones and prunes replaced notes after 90 days.</div>
          {curated.autoCurate && autoStatus && (
            <div className="oc-row-sub" data-testid="auto-curate-status">
              {/* Whole translatable sentences with the date and counts in the UI's language (hunt 59). */}
              {autoStatus.lastAuto
                ? <span>{tf('Last ran {when}: {chats} chats read, {added} added, {replaced} replaced, {pruned} pruned.', {
                  when: fmtDateTime(autoStatus.lastAuto.at),
                  chats: fmtNumber(autoStatus.lastAuto.chats),
                  added: fmtNumber(autoStatus.lastAuto.added),
                  replaced: fmtNumber(autoStatus.lastAuto.archived),
                  pruned: fmtNumber(autoStatus.lastAuto.pruned),
                })}</span>
                : <span>Has not run yet.</span>}
              {autoStatus.lastAuto && autoStatus.lastAuto.error ? <span> {autoStatus.lastAuto.error}</span> : null}
              {autoStatus.nextAt ? <span> {tf('Next run after {time}.', { time: fmtTime(autoStatus.nextAt) })}</span> : null}
            </div>
          )}
        </div>
        <div className="oc-row-ctrl">
          <button type="button" role="switch" aria-label="Auto-Curate from My Messages (opt-in)" aria-checked={!!curated.autoCurate} className={'oc-switch' + (curated.autoCurate ? ' on' : '')} onClick={toggleAuto}>
            <span className="oc-switch-knob" />
          </button>
        </div>
      </div>

      <div className="mc-filters" style={{ marginBottom: 10 }}>
        {['all', 'about', 'preferences', 'people', 'routines', 'lessons'].map((a) => (
          <button key={a} type="button" className={'mc-filter-pill' + (areaFilter === a ? ' on' : '')} onClick={() => setAreaFilter(a)}>
            {a === 'all' ? 'All Areas' : a}
          </button>
        ))}
      </div>

      {msg && <p className="muted" style={{ margin: '0 0 8px' }}>{msg}</p>}

      {activeCurated.map((e) => (
        <div key={e.id} className="memitem">
          <div className="mem-ts" style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span><strong>[{e.area}]</strong>{e.ts ? ` · ${fmtDateTime(e.ts)}` : ''}</span>
            <span style={{ display: 'inline-flex', gap: 6 }}>
              {e.convId && onJumpToMessage && (
                <button type="button" className="btn-mini" onClick={() => onJumpToMessage(e.convId, e.sourceMsgId)}>Jump</button>
              )}
              <button type="button" className="btn-mini" onClick={() => { setEditingId(e.id); setEditDraft(e.content); }}>Edit</button>
              <button type="button" className="btn-mini" onClick={() => forgetEntry(e.id)}>Forget</button>
            </span>
          </div>
          {editingId === e.id ? (
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
              <input aria-label="Edit entry" value={editDraft} onChange={(ev) => setEditDraft(ev.target.value)} style={{ flex: 1 }} />
              <button type="button" className="btn-mini primary" onClick={() => saveEdit(e.id)}>Save</button>
              <button type="button" className="btn-mini" onClick={() => setEditingId(null)}>Cancel</button>
            </div>
          ) : (
            <div style={{ marginTop: 4 }}>{e.content}</div>
          )}
          {e.quote && (
            <div className="muted" style={{ fontSize: 11, marginTop: 4, fontStyle: 'italic' }}>
              Quote: &ldquo;{e.quote}&rdquo;
            </div>
          )}
        </div>
      ))}

      {activeCurated.length === 0 && memory.length === 0 && (
        <p className="muted">Memory is empty. Click &ldquo;Curate Now&rdquo; to extract quote-verified facts from your messages, or add a note manually.</p>
      )}
      {/* The area pills sort curated facts only; saved notes (agent or hand-added) have no area, so under a
          pill they are left out with a line saying where they are, not shown as if they matched (46e round 4). */}
      {areaFilter !== 'all' && activeCurated.length === 0 && (
        <p className="muted" style={{ margin: '0 0 8px' }}>No curated facts in this area yet.</p>
      )}
      {areaFilter !== 'all' && memory.length > 0 && (
        <p className="muted" style={{ margin: '0 0 8px' }}>Saved notes are listed under All Areas.</p>
      )}
      {areaFilter === 'all' && memory.map((e, i) => (
        <div key={'legacy-' + i} className="memitem">
          <div className="mem-ts" style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span>{e.ts ? `${fmtDateTime(e.ts)} · ` : ''}{e.category ? e.category : 'manual'}</span>
            <button type="button" className="btn-mini" onClick={() => deleteNote(e, i)}>Delete</button>
          </div>
          <div>{e.content}</div>
        </div>
      ))}

      <ProjectMemorySection cwd={cwd} />
    </div>
  );
}

export function ProjectsView({ projects, setProjects, activeProject, setActiveProject, embedded = false }) {
  const [name, setName] = useState('');
  const [instructions, setInstructions] = useState('');

  const createProject = () => {
    const n = name.trim();
    if (!n) return;
    setProjects((ps) => [...ps, { id: makeUid(), name: n, instructions: instructions.trim(), ts: Date.now() }]);
    setName(''); setInstructions('');
  };
  const deleteProject = (id) => {
    setProjects((ps) => ps.filter((p) => p.id !== id));
    if (activeProject === id) setActiveProject(null);
  };
  const toggleProject = (id) => setActiveProject((cur) => (cur === id ? null : id));
  const updateInstructions = (id, val) => setProjects((ps) => ps.map((p) => (p.id === id ? { ...p, instructions: val } : p)));

  return (
    <div className={embedded ? 'prj-legacy-body' : 'panel'}>
      {!embedded && <h2>Projects</h2>}
      <p className="muted">{embedded ? 'Instruction sets added to every message while one is active (click one to turn it on).' : 'Projects bundle custom instructions that are automatically injected into every message while a project is active (toggle a project to activate it).'}</p>
      <div className="project-new">
        {/* On the Projects page these are instruction sets, not projects: "Project name" and
            "Create project" under an "Instruction sets" heading read as a second way to add a
            project (hand test 5 Dec). */}
        <input aria-label="Name" placeholder={embedded ? 'Name of the set (for example "Answer in German")' : 'Project name'} value={name} onChange={(e) => setName(e.target.value)} />
        <textarea aria-label="Custom instructions (injected into the system prompt)…" placeholder="Custom instructions (injected into the system prompt)…" rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        <button onClick={createProject} disabled={!name.trim()}>{embedded ? 'Create instruction set' : 'Create project'}</button>
      </div>
      {projects.map((p) => (
        <div key={p.id} className={'projectitem' + (activeProject === p.id ? ' active' : '')}>
          <div className="projectitem-head">
            <button className="project-toggle" onClick={() => toggleProject(p.id)} title={activeProject === p.id ? 'Active — click to deactivate' : 'Click to activate'}>
              <Icon name={activeProject === p.id ? 'Check' : 'Folder'} size={15} /> {p.name}
            </button>
            <button className="icon-btn" aria-label="Delete" title="Delete" onClick={() => deleteProject(p.id)}><Icon name="Trash" size={13} /></button>
          </div>
          <textarea aria-label="Instructions…" rows={2} placeholder="Instructions…" value={p.instructions} onChange={(e) => updateInstructions(p.id, e.target.value)} />
        </div>
      ))}
    </div>
  );
}

export function McpView({ mcpServers, mcpForm, setMcpForm, connectMcp, disconnectMcp }) {
  const transport = mcpForm.transport || 'stdio';
  const [expandedByServer, setExpandedByServer] = useState({});
  const [filterByServer, setFilterByServer] = useState({});
  const servers = Array.isArray(mcpServers) ? mcpServers : [];

  return (
    <div className="panel mcp-panel">
      <h2>MCP Servers</h2>
      <p className="muted">Connect external Model Context Protocol servers over stdio, SSE, or streamable-HTTP. Their tools become available to Akron Code automatically.</p>
      <div className="mcp-form">
        <select
          className="mcp-select"
          aria-label="MCP transport"
          value={transport}
          onChange={(e) => setMcpForm({ ...mcpForm, transport: e.target.value })}
        >
          <option value="stdio">stdio (local)</option>
          <option value="sse">sse</option>
          <option value="http">streamable-http</option>
        </select>
        {transport === 'stdio' ? (
          <>
            <input aria-label="Command (e.g. npx)"
              className="mcp-input mcp-input-cmd"
              placeholder="Command (e.g. npx)"
              value={mcpForm.command || ''}
              onChange={(e) => setMcpForm({ ...mcpForm, command: e.target.value })}
            />
            <input aria-label="Args (e.g. -y @modelcontextprotocol/server-filesystem .)"
              className="mcp-input mcp-input-args"
              placeholder="Args (e.g. -y @modelcontextprotocol/server-filesystem .)"
              value={mcpForm.args || ''}
              onChange={(e) => setMcpForm({ ...mcpForm, args: e.target.value })}
            />
          </>
        ) : (
          <input aria-label="Server URL (e.g. https://host/mcp or /sse)"
            className="mcp-input mcp-input-url"
            placeholder="Server URL (e.g. https://host/mcp or /sse)"
            value={mcpForm.url || ''}
            onChange={(e) => setMcpForm({ ...mcpForm, url: e.target.value })}
          />
        )}
        <button type="button" className="btn-mini primary mcp-connect-btn" onClick={connectMcp}>Connect</button>
      </div>
      {servers.length === 0 && (
        <p className="muted" style={{ marginTop: 8 }}>No MCP servers connected yet.</p>
      )}
      {servers.map((s, sIdx) => {
        const sid = String(s.serverId || s.name || sIdx);
        const tools = (Array.isArray(s.tools) ? s.tools : []).map(normalizeMcpToolEntry).filter((x) => x.name);
        const q = String(filterByServer[sid] || '').trim().toLowerCase();
        const filtered = q ? tools.filter((t) => t.name.toLowerCase().includes(q) || t.description.toLowerCase().includes(q)) : tools;
        const isLarge = tools.length > 24;
        const isExpanded = expandedByServer[sid] !== undefined ? !!expandedByServer[sid] : !isLarge;
        const visibleTools = isExpanded ? filtered : (isLarge ? [] : filtered.slice(0, 12));
        return (
          <div key={sid} className="mcpserver">
            <div className="mcpserver-head">
              <div className="mcpserver-meta">
                <span className={'mcpserver-dot ' + (s.connected === false ? 'off' : 'on')} />
                <b className="mcpserver-name">{s.name || sid}</b>
                {s.builtin && <span className="mcp-badge">Built-in</span>}
                <span className="mcp-count-pill">{tools.length} tool{tools.length === 1 ? '' : 's'}</span>
              </div>
              <div className="mcpserver-actions">
                {tools.length > 0 && (
                  <button
                    type="button"
                    className="btn-mini mcp-toggle-btn"
                    onClick={() => setExpandedByServer((m) => ({ ...m, [sid]: !isExpanded }))}
                  >
                    {isExpanded ? 'Hide tools' : `Inspect ${countOf(tools.length, 'tool')}`}
                  </button>
                )}
                {disconnectMcp && (
                  <button type="button" className="mcp-disconnect-btn" onClick={() => disconnectMcp(s.serverId)}>Disconnect</button>
                )}
              </div>
            </div>
            {isExpanded && tools.length > 16 && (
              <div className="mcp-filter-row">
                <input aria-label="Filter tools"
                  type="text"
                  className="mcp-filter-input"
                  placeholder={`Filter ${tools.length} tools in ${s.name || sid}…`}
                  value={filterByServer[sid] || ''}
                  onChange={(e) => setFilterByServer((m) => ({ ...m, [sid]: e.target.value }))}
                />
                {q && <span className="muted" style={{ margin: 0, fontSize: 11.5 }}>{filtered.length} match{filtered.length === 1 ? '' : 'es'}</span>}
              </div>
            )}
            {visibleTools.length > 0 && (
              <div className="mcp-tool-chips">
                {visibleTools.map((t, idx) => (
                  <span key={`${sid}:${t.name}:${idx}`} className="mcp-tool-chip" title={t.description || t.name}>{t.name}</span>
                ))}
              </div>
            )}
            {isExpanded && q && filtered.length === 0 && (
              <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>No tools match &ldquo;{filterByServer[sid]}&rdquo;.</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function NotebooksView({ notebooks, activeNotebook, notebookCells, setNotebookCells, openNotebook, newNotebook, saveActiveNotebook, deleteActiveNotebook }) {
  return (
    <div className="panel">
      <div className="panel-head"><h2>Notebooks</h2>
        <div><button onClick={newNotebook}>+ New</button> <button onClick={saveActiveNotebook} disabled={!activeNotebook}>Save</button> <button onClick={deleteActiveNotebook} disabled={!activeNotebook}>Delete</button></div>
      </div>
      <div className="notebook-layout">
        <div className="notebook-list">
          {notebooks.length === 0 && <p className="muted">No notebooks yet.</p>}
          {notebooks.map((n) => (
            <button key={n} className={'notebook-item ' + (n === activeNotebook ? 'on' : '')} onClick={() => openNotebook(n)}>{n}</button>
          ))}
        </div>
        <div className="notebook-editor">
          {!activeNotebook && <p className="muted">Select or create a notebook to edit cells.</p>}
          {activeNotebook && (
            <>
              <h3>{activeNotebook}</h3>
              {notebookCells.map((c, i) => (
                <div key={i} className="nbcell">
                  <div className="nbcell-head">
                    <input aria-label="Cell language" className="nblang" value={c.language || ''} placeholder="language (e.g. js, py, md)" onChange={(e) => setNotebookCells((cs) => cs.map((x, j) => (j === i ? { ...x, language: e.target.value } : x)))} />
                  </div>
                  <textarea aria-label="Cell source" className="nbsrc" value={c.source || ''} placeholder="cell source…" onChange={(e) => setNotebookCells((cs) => cs.map((x, j) => (j === i ? { ...x, source: e.target.value } : x)))} />
                </div>
              ))}
              <button className="nbadd" onClick={() => setNotebookCells((cs) => [...cs, { language: 'md', source: '' }])}>+ Add cell</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
