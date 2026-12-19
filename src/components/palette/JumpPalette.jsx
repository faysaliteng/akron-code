import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { buildJumpItems, rankJump, prLookupTops, emptyNote, asksForKind, KIND_LABEL } from './jumpRank.js';
import '../../styles/agent-hub.css';
import { fmtDate } from '../../utils/intl.js';
import { isComposingEvent } from '../../utils/imeGuard.js';

// Item 57f + 57g: Cmd+J. Jump to any chat, branch, open pull request or local port; below them,
// a full-text search of every saved session (also ones no longer loaded) with "Resume in a new
// chat". Enter opens, Shift+Enter on a past session resumes it, Esc closes.
const KIND_ICON = { chat: 'Chat', branch: 'GitBranch', pr: 'GitPullRequest', port: 'Globe', session: 'History' };

const folderOf = (p) => String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
const day = (ms) => (ms ? fmtDate(ms, { month: 'short', day: 'numeric' }) : ''); // in the UI's language (hunt 59, r1 item 16)

export function JumpPalette({ convs = [], onClose, onOpenConv, onNewChat, onOpenUrl, onResume }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const [wsMap, setWsMap] = useState({});
  const [ports, setPorts] = useState([]);
  const [prs, setPrs] = useState([]);
  const [past, setPast] = useState({ q: '', results: [], busy: false });
  const inputRef = useRef(null);
  const listRef = useRef(null);
  useEffect(() => { if (inputRef.current) inputRef.current.focus(); }, []);

  const cwds = useMemo(() => [...new Set((convs || []).map((c) => c && c.cwd).filter(Boolean))].slice(0, 200), [convs]);

  // What git and the system know: fetched once each time the palette opens.
  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.autobot : null;
    if (!api) return undefined;
    let alive = true;
    (async () => {
      let map = {};
      if (api.gitWorkspaceMap && cwds.length) {
        try { const m = await api.gitWorkspaceMap({ cwds }); if (m && typeof m === 'object' && m.ok !== false) map = m; } catch (_) {}
        if (alive) setWsMap(map);
      }
      const folders = [...new Set([...cwds, ...Object.values(map).map((i) => i && i.top).filter(Boolean)])];
      if (api.jumpPorts && folders.length) api.jumpPorts(folders).then((r) => { if (alive && r && r.ok) setPorts(r.ports || []); }).catch(() => {});
      if (api.gitPrStatus) {
        for (const top of prLookupTops(map, convs)) {
          api.gitPrStatus({ cwd: top }).then((r) => {
            if (alive && r && r.ok && r.pr) setPrs((list) => (list.some((x) => x.top === top) ? list : [...list, { top, branch: r.branch, pr: r.pr, summary: r.summary }]));
          }).catch(() => {});
        }
      }
    })();
    return () => { alive = false; };
  }, []);

  // Past sessions: the session database's full-text index, a moment after typing stops.
  useEffect(() => {
    const term = q.trim();
    const api = typeof window !== 'undefined' ? window.autobot : null;
    if (term.length < 3 || !api || !api.sessionSearch) { setPast({ q: term, results: [], busy: false }); return undefined; }
    let alive = true;
    setPast((p) => ({ ...p, busy: true }));
    const t = setTimeout(() => {
      api.sessionSearch(term, { limit: 12 }).then((r) => { if (alive) setPast({ q: term, results: (r && r.results) || [], busy: false }); })
        .catch(() => { if (alive) setPast({ q: term, results: [], busy: false }); });
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [q]);

  const items = useMemo(() => buildJumpItems({ convs, wsMap, prs, ports }), [convs, wsMap, prs, ports]);
  const ranked = useMemo(() => rankJump(items, q, { limit: 40 }), [items, q]);
  const loaded = useMemo(() => new Set((convs || []).map((c) => c && c.id)), [convs]);
  const sessions = past.results.map((r) => ({ kind: 'session', key: 'session:' + r.convId, convId: r.convId, label: r.title, sub: [folderOf(r.cwd), day(r.updatedAt), r.hits > 1 ? `${r.hits} matches` : ''].filter(Boolean).join(' · '), snippet: r.snippet, loaded: loaded.has(r.convId) }));
  const rows = [...ranked, ...sessions];
  useEffect(() => { setSel(0); }, [q]);
  useEffect(() => {
    const el = listRef.current && listRef.current.querySelector('.jump-row.sel');
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  // The pointer picks a row only when it really moves. Rows that load or shift under a resting
  // pointer (past sessions arrive a moment later) must not steal the selection, or Enter opens
  // the row under the mouse instead of the best match (hand test 5 Dec).
  const lastPointer = useRef(null);
  const pointerMoved = (e) => {
    const p = lastPointer.current;
    lastPointer.current = { x: e.clientX, y: e.clientY };
    return Boolean(p) && (p.x !== e.clientX || p.y !== e.clientY);
  };

  const go = (it, { resume = false } = {}) => {
    if (!it) return;
    onClose();
    if (it.kind === 'session') {
      if (!resume && it.loaded) onOpenConv(it.convId);
      else onResume(it.convId);
    } else if (it.kind === 'chat') onOpenConv(it.convId);
    else if (it.kind === 'branch') { if (it.convId) onOpenConv(it.convId); else onNewChat(it.top); }
    else if (it.kind === 'pr' || it.kind === 'port') { if (it.url) onOpenUrl(it.url); }
  };

  // Hunt 59 (r1, item 20): the keys work wherever focus is inside the palette (a clicked or tabbed-to
  // row button too), not only in the search box. Enter on a focused button is that button's own
  // click; the arrows move the selection and give the search box its focus back.
  const onKeyDown = (e) => {
    if (isComposingEvent(e)) return;
    const onInput = e.target === inputRef.current;
    if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, rows.length - 1)); if (!onInput && inputRef.current) inputRef.current.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); if (!onInput && inputRef.current) inputRef.current.focus(); }
    else if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && onInput && rows[sel]) { e.preventDefault(); go(rows[sel], { resume: e.shiftKey }); }
  };

  const hint = (it) => (it.kind === 'session' ? (it.loaded ? 'Open' : 'Resume') : it.kind === 'branch' && !it.convId ? 'New chat here' : it.kind === 'pr' || it.kind === 'port' ? 'Open' : '');
  const renderRow = (it, i) => (
    <div key={it.key} className={'jump-row kind-' + it.kind + (i === sel ? ' sel' : '')} onMouseMove={(e) => pointerMoved(e) && setSel(i)} data-testid="jump-row">
      <button type="button" className="jump-row-main" onClick={() => go(it)}>
        <Icon name={KIND_ICON[it.kind] || 'Chat'} size={14} />
        <span className="jump-row-text">
          <span className="jump-row-label">{it.label}</span>
          {(it.snippet || it.sub) && <span className="jump-row-sub">{it.snippet || it.sub}</span>}
          {it.snippet && it.sub && <span className="jump-row-sub dim">{it.sub}</span>}
        </span>
        <span className="jump-kind">{KIND_LABEL[it.kind]}</span>
        {i === sel && hint(it) && <span className="jump-enter">{hint(it)} ↵</span>}
      </button>
      {it.kind === 'session' && (
        <button type="button" className="btn-mini jump-resume" title="Start a new chat that picks up where this session stopped" onClick={() => go(it, { resume: true })}>Resume in new chat</button>
      )}
    </div>
  );

  return (
    <div className="modal-overlay jump-overlay" onClick={onClose}>
      <div className="modal palette-modal jump-modal" role="dialog" aria-modal="true" aria-label="Jump to" onClick={(e) => e.stopPropagation()} onKeyDown={onKeyDown} data-testid="jump-palette">
        <div className="search-box">
          <Icon name="Search" size={16} />
          <input
            ref={inputRef}
            placeholder="Jump to a chat, branch, PR or port… (pr 12, :5173, branch fix)"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Jump to"
          />
        </div>
        <div className="palette-list jump-list" ref={listRef}>
          {/* Asking for a kind that has nothing ("#12", "ports") says so even when past sessions match
              the text: hand test 5 Dec, "#12" listed sessions holding "12" and never said there is no PR #12. */}
          {!ranked.length && asksForKind(q) && (sessions.length > 0 || past.busy) && <p className="muted jump-empty">{emptyNote(q)}</p>}
          {ranked.map((it, i) => renderRow(it, i))}
          {(sessions.length > 0 || past.busy) && (
            <div className="jump-group">Past sessions{past.busy ? ' · searching…' : ' · full text'}</div>
          )}
          {sessions.map((it, i) => renderRow(it, ranked.length + i))}
          {!rows.length && !past.busy && <p className="muted jump-empty">{emptyNote(q)}</p>}
        </div>
        <div className="jump-foot muted">↑↓ to move · ↵ to open · ⇧↵ resumes a past session in a new chat · esc to close</div>
      </div>
    </div>
  );
}
