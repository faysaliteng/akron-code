import React, { useState, useEffect, useMemo, useRef } from 'react';
import { rewindWarning } from '../utils/rewindResult.js';
import { isComposingEvent } from '../utils/imeGuard.js';
import { tf } from '../i18n-dom.js';
import { rewindFailureText } from '../utils/r0-hunt59.js';
import { useVoiceDictation } from '../voice';
import { createLiveAppend } from '../live-voice/live-insert.mjs';
import { DuetReviewPanel } from './DuetReviewPanel.jsx';
import { copyTextToClipboard } from '../utils/appHelpers.jsx';
import { isMarkdownPath, isHtmlPath } from '../utils/linkAndFileHelpers.js';
import {
  fallbackDiffsFromTools,
  dropGitUnchanged,
  dropCliPlanFiles,
  mergeDiffFiles,
  fillEmptyFromGit,
  groupDiffChunks,
  computeFoldSlice,
  findFoldForLine,
  buildSearchMatcher,
  extInfo,
} from '../review-helpers.mjs';

function highlightLine(text, matcher) {
  if (!matcher) return text;
  try {
    const parts = [];
    let last = 0;
    const rx = new RegExp(matcher.source, matcher.flags.includes('g') ? matcher.flags : matcher.flags + 'g');
    let m;
    while ((m = rx.exec(text)) !== null) {
      if (m[0].length === 0) { rx.lastIndex++; continue; }
      if (m.index > last) parts.push(text.slice(last, m.index));
      parts.push(<mark key={m.index + ':' + last} className="rv-hit">{m[0]}</mark>);
      last = m.index + m[0].length;
    }
    if (!parts.length) return text;
    if (last < text.length) parts.push(text.slice(last));
    return parts;
  } catch {
    return text;
  }
}

export function CodeReviewPane({ convId, cwd, target, allTools = [], provider = null, orchestrator = null, onSendComment, onRewindDone, onOpenFile, onPreviewFile, onClose, voiceOpts = {}, Icon, pr = null }) {
  // pr: someone else's pull request (PrReviewList) — { label, files, loading, error, onSubmit({ event, body, comments }) }.
  // Its files replace the agent's changes; line notes become the review's inline comments.
  const [scope, setScope] = useState(target && (target.scope === 'all' ? 'all' : (target.checkpointId || target.turnLabel || (target.tools && target.tools.length))) ? (target.scope || 'turn') : 'all');
  const [rewindWarn, setRewindWarn] = useState('');
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(false);
  const [collapsed, setCollapsed] = useState({});
  const [expandedFolds, setExpandedFolds] = useState({});

  // Sub-header menus
  const [menuOpen, setMenuOpen] = useState(false);
  const [filesJumpOpen, setFilesJumpOpen] = useState(false);

  // Search bar state (Aa, ab, .*, 1 of N, ↑/↓, ×)
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [matchIdx, setMatchIdx] = useState(0);

  // Inline diff line comments
  const [draftAt, setDraftAt] = useState(null); // { key, file, fullPath, lineNum, code }
  const [draftText, setDraftText] = useState('');
  const [comments, setComments] = useState([]); // { id, key, file, lineNum, code, text }
  const [ctxMenu, setCtxMenu] = useState(null); // { x, y, file } | null
  const [reviewBody, setReviewBody] = useState('');
  const [reviewBusy, setReviewBusy] = useState('');

  const matchRefs = useRef(new Map());
  const fileRefs = useRef(new Map());
  const draftInputRef = useRef(null);
  const searchInputRef = useRef(null);
  const menuWrapRef = useRef(null);
  const jumpWrapRef = useRef(null);
  const paneRef = useRef(null);

  useEffect(() => {
    if (!onClose) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (searchOpen || draftAt || menuOpen || filesJumpOpen) return;
      if (document.querySelector('.modal-overlay')) return;
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT') && (!paneRef.current || !paneRef.current.contains(ae))) return;
      if (!paneRef.current || paneRef.current.contains(ae) || ae === document.body) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, searchOpen, draftAt, menuOpen, filesJumpOpen]);

  // The pane is mounted without a key, so a chat or project switch keeps this component alive. Drop everything that
  // belonged to the old chat (line notes, drafts, scope, files) so "Send notes" can never post project A's notes
  // into chat B. Declared before the target effect below, so a new target still wins for the scope.
  const scopeOwnerRef = useRef(`${convId || ''}\u0000${cwd || ''}`);
  useEffect(() => {
    const owner = `${convId || ''}\u0000${cwd || ''}`;
    if (scopeOwnerRef.current === owner) return;
    scopeOwnerRef.current = owner;
    setScope(target && (target.scope === 'all' ? 'all' : (target.checkpointId || target.turnLabel || (target.tools && target.tools.length))) ? (target.scope || 'turn') : 'all');
    setFiles([]);
    setCollapsed({});
    setExpandedFolds({});
    setDraftAt(null);
    setDraftText('');
    setComments([]);
    setCtxMenu(null);
    setReviewBody('');
    setReviewBusy('');
  }, [convId, cwd]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (target && target.scope) setScope(target.scope);
    else if (target && (target.checkpointId || target.turnLabel || (target.tools && target.tools.length))) setScope('turn');
  }, [target]);

  useEffect(() => {
    if (!menuOpen && !filesJumpOpen && !ctxMenu) return undefined;
    const onDocClick = (e) => {
      if (menuOpen && menuWrapRef.current && !menuWrapRef.current.contains(e.target)) setMenuOpen(false);
      if (filesJumpOpen && jumpWrapRef.current && !jumpWrapRef.current.contains(e.target)) setFilesJumpOpen(false);
      if (ctxMenu && (!e.target.closest || !e.target.closest('.rv-ctx-menu'))) setCtxMenu(null);
    };
    const onKey = (e) => { if (e.key !== 'Escape') return; if (ctxMenu) setCtxMenu(null); if (menuOpen) setMenuOpen(false); if (filesJumpOpen) setFilesJumpOpen(false); };
    window.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen, filesJumpOpen, ctxMenu]);

  const [spokenDraft] = useState(() => createLiveAppend(setDraftText));
  const commentVoice = useVoiceDictation({ engine: voiceOpts.engine, lang: voiceOpts.lang, by: 'review', onLive: spokenDraft.text, onTranscript: (t) => spokenDraft.end(t) });

  useEffect(() => {
    if (pr) { setFiles(Array.isArray(pr.files) ? pr.files : []); setLoading(Boolean(pr.loading)); return undefined; }
    let alive = true;
    const load = async () => {
      setLoading(true);
      try {
        const cpArg = scope === 'turn' ? (target?.checkpointId || 'latest') : 'all';
        const unwrapDiffList = (x) => (Array.isArray(x) ? x : (x && Array.isArray(x.files) ? x.files : []));
        let cpDiffs = [];
        if (convId && window.autobot && window.autobot.turnDiffs) {
          cpDiffs = unwrapDiffList(await window.autobot.turnDiffs(convId, cpArg, cwd).catch(() => []));
        }
        const toolDiffs = fallbackDiffsFromTools(scope === 'turn' && target?.tools?.length ? target.tools : allTools);
        let merged = mergeDiffFiles(cpDiffs, toolDiffs);

        if ((scope === 'all' || merged.length === 0) && window.autobot && window.autobot.gitDiffFiles && cwd) {
          const gitRes = await window.autobot.gitDiffFiles(cwd).catch(() => []);
          const gitDiffs = unwrapDiffList(gitRes);
          // Item 96 F2/F3: on All Changes the real diffs (checkpoints, then git) come first; the tools' guess only fills
          // gaps, and never for a file git calls unchanged.
          merged = scope === 'all' ? mergeDiffFiles(mergeDiffFiles(cpDiffs, gitDiffs), dropGitUnchanged(toolDiffs, gitRes && gitRes.repo)) : (gitDiffs.length ? gitDiffs : merged);
        } else if (merged.some((f) => f && !(f.lines && f.lines.length) && !f.added && !f.removed) && window.autobot && window.autobot.gitDiffFiles && cwd) {
          // A file the turn names without its content (Codex reports paths only) reads from git.
          merged = fillEmptyFromGit(merged, unwrapDiffList(await window.autobot.gitDiffFiles(cwd).catch(() => [])));
        }
        if (alive) setFiles(dropCliPlanFiles(merged)); // item 95 F9
      } finally {
        if (alive) setLoading(false);
      }
    };
    load();
    return () => { alive = false; };
  }, [convId, cwd, scope, target, allTools, pr]);

  const chunksByFile = useMemo(
    () => files.map((f) => groupDiffChunks(f.lines || [])),
    [files]
  );

  const matcher = useMemo(
    () => (searchOpen ? buildSearchMatcher(query, { matchCase, wholeWord, useRegex }) : null),
    [searchOpen, query, matchCase, wholeWord, useRegex]
  );

  const matchKeys = useMemo(() => {
    if (!matcher) return [];
    const out = [];
    files.forEach((f, fi) => {
      (f.lines || []).forEach((ln, li) => {
        matcher.lastIndex = 0;
        if (matcher.test(ln.text || '')) out.push(`${fi}:${li}`);
      });
    });
    return out;
  }, [files, matcher]);

  const ensureMatchVisible = (mk) => {
    if (!mk) return;
    const [fiStr, liStr] = String(mk).split(':');
    const fi = Number(fiStr);
    const li = Number(liStr);
    const file = files[fi];
    if (!file) return;
    if (collapsed[file.path]) {
      setCollapsed((c) => ({ ...c, [file.path]: false }));
    }
    const foldId = findFoldForLine(chunksByFile[fi] || [], li);
    if (foldId) {
      const fk = `${file.path}:${foldId}`;
      setExpandedFolds((prev) => (prev[fk] === true ? prev : { ...prev, [fk]: true }));
    }
    setTimeout(() => {
      const el = matchRefs.current.get(mk);
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 30);
  };

  useEffect(() => {
    setMatchIdx(0);
    if (matchKeys.length > 0) {
      ensureMatchVisible(matchKeys[0]);
    }
  }, [query, matchCase, wholeWord, useRegex, files.length]);

  const jumpMatch = (delta) => {
    if (!matchKeys.length) return;
    const next = (matchIdx + delta + matchKeys.length) % matchKeys.length;
    setMatchIdx(next);
    ensureMatchVisible(matchKeys[next]);
  };

  const totalAdded = files.reduce((s, f) => s + (f.added || 0), 0);
  const totalRemoved = files.reduce((s, f) => s + (f.removed || 0), 0);

  const openDraft = (key, file, line) => {
    setDraftAt({
      key,
      file: file.relPath || file.path,
      fullPath: file.path,
      lineNum: line.newLine || line.oldLine || 1,
      code: line.text || '',
      side: line.type === 'del' ? 'LEFT' : 'RIGHT', // for a pull request review
      line: line.type === 'del' ? line.oldLine : line.newLine,
    });
    setDraftText('');
    setTimeout(() => draftInputRef.current && draftInputRef.current.focus(), 20);
  };

  const commitComment = () => {
    const txt = draftText.trim();
    if (!txt || !draftAt) return;
    setComments((prev) => [...prev, { id: Date.now() + '_' + Math.random().toString(36).slice(2, 6), ...draftAt, text: txt }]);
    setDraftAt(null);
    setDraftText('');
  };

  const sendAllComments = () => {
    if (!comments.length || !onSendComment) return;
    if (scopeOwnerRef.current !== `${convId || ''}\u0000${cwd || ''}`) return; // notes of another chat are never sent
    const lines = comments.map((c, idx) => (
      `${idx + 1}. \`${c.file}:${c.lineNum}\` (\`${String(c.code || '').trim().slice(0, 80)}\`):\n   ${c.text}`
    )).join('\n');
    onSendComment(`Please address these inline code review comments:\n\n${lines}`);
    setComments([]);
  };

  const submitReview = async (event) => {
    if (!pr || !pr.onSubmit || reviewBusy) return;
    setReviewBusy(event);
    try {
      const r = await pr.onSubmit({ event, body: reviewBody, comments: comments.map((c) => ({ path: c.file, line: c.line || null, side: c.side || 'RIGHT', body: c.text })) });
      if (r && r.ok) { setComments([]); setReviewBody(''); }
    } finally { setReviewBusy(''); }
  };

  const handleRewind = async () => {
    if (!convId || !window.autobot || !window.autobot.rewind) return;
    const cpId = scope === 'turn' ? (target?.checkpointId || 'latest') : null;
    if (!cpId) return;
    // Rewind restores and deletes files in the working folder: ask first, and say so when it fails (hunt 59).
    if (!window.confirm(tf('Rewind this turn? Its changes to {n} file(s) are undone in your working folder.', { n: Array.isArray(files) ? files.length : 0 }))) return;
    let r = null;
    try {
      r = await window.autobot.rewind(convId, cpId);
    } catch (e) {
      setRewindWarn((e && e.message) || 'Rewind failed');
      return;
    }
    const failed = rewindFailureText(r);
    if (failed) { setRewindWarn(failed); return; }
    const warn = rewindWarning(r);
    setRewindWarn(warn);
    // A partial rewind keeps its own warning: the parent's plain "Rewound" line would hide it.
    if (onRewindDone && !warn) onRewindDone(r);
  };

  const expandFoldStep = (foldKey, dir, step = 10) => {
    setExpandedFolds((prev) => {
      const cur = prev[foldKey];
      if (cur === true) return prev;
      const top = Number(cur && cur.top) || 0;
      const bottom = Number(cur && cur.bottom) || 0;
      return {
        ...prev,
        [foldKey]: dir === 'top' ? { top: top + step, bottom } : { top, bottom: bottom + step },
      };
    });
  };

  const expandAllFolds = () => {
    const next = {};
    files.forEach((f, fi) => {
      (chunksByFile[fi] || []).forEach((ch) => {
        if (ch.kind === 'fold') next[`${f.path}:${ch.id}`] = true;
      });
    });
    setExpandedFolds(next);
    setMenuOpen(false);
  };

  const renderDiffLine = (ln, rowIdx, file, fi) => {
    const rowKey = `${file.path}:${rowIdx}`;
    const mk = `${fi}:${rowIdx}`;
    const lineComments = comments.filter((c) => c.key === rowKey);
    const isMatch = matchKeys[matchIdx] === mk;
    const lineNum = ln.newLine != null ? ln.newLine : (ln.oldLine != null ? ln.oldLine : '');
    return (
      <React.Fragment key={rowKey}>
        <div
          ref={(el) => { if (el) matchRefs.current.set(mk, el); else matchRefs.current.delete(mk); }}
          className={'rv-line ' + ln.type + (isMatch ? ' match-active' : '')}
        >
          <span className="rv-gutter">
            <span className="rv-ln">{lineNum}</span>
            <button
              type="button"
              className="rv-add-c"
              title="Add inline comment"
              aria-label={`Add comment on line ${lineNum || rowIdx + 1}`}
              onClick={() => openDraft(rowKey, file, ln)}
            >
              +
            </button>
          </span>
          <span className="rv-sign">{ln.type === 'add' ? '+' : ln.type === 'del' ? '−' : ' '}</span>
          <code className="rv-code">{highlightLine(ln.text, matcher)}</code>
        </div>
        {lineComments.map((c) => (
          <div key={c.id} className="rv-comment-card">
            <div className="rv-comment-meta">
              <span>Line {c.lineNum}</span>
              <button type="button" className="icon-btn" onClick={() => setComments((cs) => cs.filter((x) => x.id !== c.id))} title="Delete comment">
                <Icon name="Trash" size={12} />
              </button>
            </div>
            <div className="rv-comment-text">{c.text}</div>
          </div>
        ))}
        {draftAt && draftAt.key === rowKey && (
          <div className="rv-draft">
            <textarea aria-label="Leave a comment"
              ref={draftInputRef}
              rows={2}
              placeholder="Leave a comment"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commitComment(); }
                if (e.key === 'Escape') { e.preventDefault(); setDraftAt(null); }
              }}
            />
            <div className="rv-draft-foot">
              <button type="button" className="rv-draft-cancel" onClick={() => setDraftAt(null)}>Cancel</button>
              <div className="rv-draft-right">
                <button
                  type="button"
                  className={'icon-btn rv-mic' + (commentVoice.state !== 'idle' ? ' active' : '')}
                  title={commentVoice.state === 'recording' ? 'Listening. Click to stop.' : 'Voice typing'}
                  onClick={commentVoice.toggle}
                >
                  <Icon name={commentVoice.state === 'transcribing' ? 'Spinner' : 'Microphone'} size={14} className={commentVoice.state === 'transcribing' ? 'spin' : ''} />
                </button>
                <button type="button" className="rv-draft-submit" disabled={!draftText.trim()} onClick={commitComment}>
                  Add Comment
                </button>
              </div>
            </div>
          </div>
        )}
      </React.Fragment>
    );
  };

  return (
    <div className="rv-pane" ref={paneRef} tabIndex={-1}>
      {rewindWarn && (
        <div className="noticebar" role="alert">
          <span className="noticebar-text">{rewindWarn}</span>
          <button type="button" className="noticebar-x" title="Dismiss" aria-label="Dismiss" onClick={() => setRewindWarn('')}>×</button>
        </div>
      )}
      <div className="rv-subhead">
        <div className="rv-scope-bar">
          {pr ? (
            <span className="rv-scope-pill" title={pr.label}>{pr.label || 'Pull request'}</span>
          ) : scope === 'turn' ? (
            <>
              <span className="rv-scope-label">For Turn</span>
              <span className="rv-turn-chip" title={target?.turnLabel || 'Latest turn'}>
                <span className="rv-turn-chip-txt">{target?.turnLabel || 'latest turn'}</span>
                <button type="button" className="rv-turn-chip-x" onClick={() => setScope('all')} title="Clear turn filter (show All Changes)">
                  <Icon name="X" size={11} />
                </button>
              </span>
            </>
          ) : (
            <>
              <span className="rv-scope-pill">All Changes</span>
              {target && (
                <button type="button" className="rv-scope-switch" onClick={() => setScope('turn')}>
                  For Turn
                </button>
              )}
            </>
          )}
          {(totalAdded > 0 || totalRemoved > 0) && (
            <span className="rv-totals">
              <span className="delta-add">+{totalAdded}</span>
              <span className="delta-del">−{totalRemoved}</span>
            </span>
          )}
        </div>

        <div className="rv-head-right">
          <div className="rv-pop-wrap" ref={menuWrapRef}>
            <button
              type="button"
              className={'icon-btn' + (menuOpen ? ' active' : '')}
              onClick={() => { setFilesJumpOpen(false); setMenuOpen((v) => !v); }}
              title="Review options"
            >
              <Icon name="DotsVertical" size={14} />
            </button>
            {menuOpen && (
              <div className="rv-popover">
                <button type="button" className="rv-pop-item" onClick={expandAllFolds}>
                  <span>Expand all folds</span>
                </button>
                <button type="button" className="rv-pop-item" onClick={() => { setCollapsed({}); setMenuOpen(false); }}>
                  <span>Expand all files</span>
                </button>
                <button
                  type="button"
                  className="rv-pop-item"
                  onClick={() => {
                    const next = {};
                    files.forEach((f) => { next[f.path] = true; });
                    setCollapsed(next);
                    setMenuOpen(false);
                  }}
                >
                  <span>Collapse all files</span>
                </button>
                {/* Only with the turn on screen: on All Changes the button did nothing (hunt 61). */}
                {scope === 'turn' && target?.checkpointId && (
                  <button type="button" className="rv-pop-item" onClick={() => { setMenuOpen(false); handleRewind(); }}>
                    <Icon name="ArrowCounterClockwise" size={13} />
                    <span>Rewind this turn</span>
                  </button>
                )}
                {onClose && (
                  <button type="button" className="rv-pop-item" onClick={() => { setMenuOpen(false); onClose(); }}>
                    <Icon name="X" size={13} />
                    <span>Close Review</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            className={'icon-btn rv-search-toggle' + (searchOpen ? ' active' : '')}
            onClick={() => {
              setSearchOpen((v) => !v);
              setTimeout(() => searchInputRef.current && searchInputRef.current.focus(), 20);
            }}
            title="Search diffs"
          >
            <Icon name="Search" size={14} />
          </button>

          <div className="rv-pop-wrap" ref={jumpWrapRef}>
            <button
              type="button"
              className={'icon-btn' + (filesJumpOpen ? ' active' : '')}
              onClick={() => { setMenuOpen(false); setFilesJumpOpen((v) => !v); }}
              title="Changed files list"
            >
              <Icon name="ListBullet" size={14} />
            </button>
            {filesJumpOpen && (
              <div className="rv-popover rv-files-pop">
                <div className="rv-pop-head">Changed Files ({files.length})</div>
                {files.length === 0 ? (
                  <div className="rv-pop-empty">No changed files</div>
                ) : files.map((f, idx) => {
                  const base = (f.relPath || f.path || '').split('/').pop();
                  const info = extInfo(base);
                  return (
                    <button
                      key={f.path + ':jump:' + idx}
                      type="button"
                      className="rv-pop-item"
                      onClick={() => {
                        setCollapsed((c) => ({ ...c, [f.path]: false }));
                        setFilesJumpOpen(false);
                        setTimeout(() => {
                          const el = fileRefs.current.get(f.path);
                          if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
                        }, 20);
                      }}
                    >
                      <span className={'rv-ext ' + info.cls}>{info.label}</span>
                      <span className="rv-pop-file">{f.relPath || base}</span>
                      <span className="rv-pop-deltas">
                        <span className="delta-add">+{f.added || 0}</span>
                        <span className="delta-del">−{f.removed || 0}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {searchOpen && (
        <div className="rv-searchbar">
          <div className="rv-search-box">
            <input aria-label="Search diffs…"
              ref={searchInputRef}
              className="rv-search-in"
              placeholder="Search diffs…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (isComposingEvent(e)) return; // Enter picks an IME candidate (hunt 59)
                if (e.key === 'Enter') jumpMatch(e.shiftKey ? -1 : 1);
                if (e.key === 'Escape') setSearchOpen(false);
              }}
              autoFocus
            />
            <button type="button" className={'rv-opt' + (matchCase ? ' on' : '')} title="Match case" onClick={() => setMatchCase((v) => !v)}>Aa</button>
            <button type="button" className={'rv-opt' + (wholeWord ? ' on' : '')} title="Match whole word" onClick={() => setWholeWord((v) => !v)}>ab</button>
            <button type="button" className={'rv-opt' + (useRegex ? ' on' : '')} title="Use regular expression" onClick={() => setUseRegex((v) => !v)}>.*</button>
          </div>
          <span className="rv-match-count">
            {matchKeys.length ? tf('{i} of {n}', { i: matchIdx + 1, n: matchKeys.length }) : '0 results'}
          </span>
          <button type="button" className="icon-btn rv-nav-btn" onClick={() => jumpMatch(-1)} title="Previous match">
            <Icon name="ArrowUp" size={12} />
          </button>
          <button type="button" className="icon-btn rv-nav-btn" onClick={() => jumpMatch(1)} title="Next match">
            <Icon name="ArrowDown" size={12} />
          </button>
          <button type="button" className="icon-btn rv-nav-btn" onClick={() => { setSearchOpen(false); setQuery(''); }} title="Close search">
            <Icon name="X" size={12} />
          </button>
        </div>
      )}

      <div className="rv-body">
        {!pr && <DuetReviewPanel
          convId={convId}
          cwd={cwd}
          target={target}
          provider={provider}
          orchestrator={orchestrator}
          onSendComment={onSendComment}
          Icon={Icon}
        />}
        {pr && pr.error ? (
          <div className="env-empty">{pr.error}</div>
        ) : loading ? (
          <div className="env-empty"><Icon name="Spinner" size={14} className="spin" /> Loading diffs…</div>
        ) : files.length === 0 ? (
          pr ? <div className="env-empty">This pull request changes no files.</div> : <div className="env-empty">No file diffs recorded yet for this selection. Changes from tools or Git working tree appear here automatically.</div>
        ) : files.map((file, fi) => {
          const isCollapsed = !!collapsed[file.path];
          const chunks = chunksByFile[fi] || [];
          const fullNorm = String(file.path || '').replace(/\\/g, '/');
          const relNorm = String(file.relPath || fullNorm).replace(/\\/g, '/');
          const base = relNorm.split('/').pop() || fullNorm.split('/').pop();
          const dirPart = fullNorm.includes('/') ? fullNorm.split('/').slice(0, -1).join('/') : relNorm.split('/').slice(0, -1).join('/');
          const info = extInfo(base);

          return (
            <div
              key={file.path + ':' + fi}
              ref={(el) => { if (el) fileRefs.current.set(file.path, el); else fileRefs.current.delete(file.path); }}
              className="rv-file"
            >
              <button
                type="button"
                className="rv-file-head"
                title={fullNorm || relNorm}
                onClick={() => setCollapsed((c) => ({ ...c, [file.path]: !c[file.path] }))}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setCtxMenu({ x: e.clientX, y: e.clientY, file });
                }}
              >
                <span className={'rv-ext ' + info.cls}>{info.label}</span>
                <span className="rv-file-name">{base}</span>
                {dirPart && <span className="rv-file-dir">{dirPart}</span>}
                <span className="rv-file-right">
                  {file.status !== 'deleted' && (isMarkdownPath(file.path) || isHtmlPath(file.path)) && onPreviewFile && (
                    <span
                      role="button"
                      tabIndex={0}
                      className="rv-file-act"
                      title={`Preview ${base}`}
                      onClick={(e) => { e.stopPropagation(); onPreviewFile(file.path); }}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onPreviewFile(file.path); } }}
                    >
                      <Icon name="Eye" size={11} /> Preview
                    </span>
                  )}
                  {onOpenFile && file.status !== 'deleted' && (
                    <span
                      role="button"
                      tabIndex={0}
                      className="rv-file-act"
                      title={`Open ${base} in IDE Editor`}
                      onClick={(e) => { e.stopPropagation(); onOpenFile(file.path); }}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onOpenFile(file.path); } }}
                    >
                      <Icon name="Code" size={11} /> Open
                    </span>
                  )}
                  {file.status === 'deleted' && <span className="rv-file-deleted">Deleted</span>}
                  <span className="delta-add">+{file.added}</span>
                  <span className="delta-del">−{file.removed}</span>
                  <Icon name={isCollapsed ? 'CaretRight' : 'CaretDown'} size={12} />
                </span>
              </button>

              {!isCollapsed && (
                <div className="rv-lines">
                  {file.status === 'deleted' && !(file.lines && file.lines.length) && (
                    <div className="rv-deleted-note">This turn deleted the file. Git shows no change for it now (it was not tracked, or it has been put back), so there are no old lines to show.</div>
                  )}
                  {chunks.map((ch) => {
                    if (ch.kind === 'fold') {
                      const foldKey = `${file.path}:${ch.id}`;
                      const slice = computeFoldSlice(ch, expandedFolds[foldKey]);
                      return (
                        <React.Fragment key={ch.id}>
                          {slice.topLines.map(({ ln, rowIdx }) => renderDiffLine(ln, rowIdx, file, fi))}
                          {!slice.expanded && slice.remaining > 0 && (
                            <div className="rv-fold-bar">
                              <button
                                type="button"
                                className="rv-fold-all"
                                onClick={() => setExpandedFolds((e) => ({ ...e, [foldKey]: true }))}
                                title={`Expand all ${slice.remaining} hidden lines`}
                              >
                                +{slice.remaining} more lines
                              </button>
                              <div className="rv-fold-steps">
                                <button
                                  type="button"
                                  className="rv-fold-step"
                                  onClick={() => expandFoldStep(foldKey, 'top', 10)}
                                  title="Reveal next 10 lines downward"
                                >
                                  +10
                                </button>
                                <button
                                  type="button"
                                  className="rv-fold-step"
                                  onClick={() => expandFoldStep(foldKey, 'bottom', 10)}
                                  title="Reveal previous 10 lines upward"
                                >
                                  +10
                                </button>
                              </div>
                            </div>
                          )}
                          {slice.bottomLines.map(({ ln, rowIdx }) => renderDiffLine(ln, rowIdx, file, fi))}
                        </React.Fragment>
                      );
                    }
                    return renderDiffLine(ch.line, ch.idx, file, fi);
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {pr && (
        <div className="rv-foot rv-pr-review" data-testid="pr-review-foot">
          <textarea aria-label="Review summary"
            className="rv-pr-review-body"
            rows={2}
            placeholder={comments.length ? `Review summary (optional) · ${comments.length} line ${comments.length === 1 ? 'comment' : 'comments'} will be posted` : 'Review summary — or press + on a line to comment on it'}
            value={reviewBody}
            onChange={(e) => setReviewBody(e.target.value)}
          />
          <div className="rv-pr-review-actions">
            <button type="button" className="btn-mini" disabled={Boolean(reviewBusy) || (!reviewBody.trim() && !comments.length)} onClick={() => submitReview('COMMENT')}>{reviewBusy === 'COMMENT' ? 'Posting…' : 'Comment'}</button>
            <button type="button" className="btn-mini" disabled={Boolean(reviewBusy) || (!reviewBody.trim() && !comments.length)} onClick={() => submitReview('REQUEST_CHANGES')}>{reviewBusy === 'REQUEST_CHANGES' ? 'Posting…' : 'Request changes'}</button>
            <button type="button" className="btn-mini primary" disabled={Boolean(reviewBusy)} onClick={() => submitReview('APPROVE')}>{reviewBusy === 'APPROVE' ? 'Posting…' : 'Approve'}</button>
          </div>
        </div>
      )}

      {!pr && comments.length > 0 && (
        <div className="rv-foot">
          <span className="rv-foot-count">{tf(comments.length === 1 ? '{n} note on diff lines' : '{n} notes on diff lines', { n: comments.length })}</span>
          {/* Item 57b: every note goes to the agent in one message, with its file and line. */}
          <button type="button" className="btn-mini primary" onClick={sendAllComments} data-testid="rv-send-notes">
            <Icon name="ArrowBendUpRight" size={12} /> {tf(comments.length === 1 ? 'Send {n} note to the agent' : 'Send {n} notes to the agent', { n: comments.length })}
          </button>
        </div>
      )}

      {ctxMenu && ctxMenu.file && (
        <div
          className="rv-popover rv-ctx-menu"
          role="menu"
          style={{ position: 'fixed', left: Math.min(ctxMenu.x, window.innerWidth - 220), top: Math.min(ctxMenu.y, window.innerHeight - 170), zIndex: 9999 }}
        >
          {onPreviewFile && (
            <button type="button" className="rv-pop-item" role="menuitem" onClick={() => { const fp = ctxMenu.file.path; setCtxMenu(null); onPreviewFile(fp); }}>
              <Icon name="Eye" size={13} />
              <span>Preview Rendered File</span>
            </button>
          )}
          {onOpenFile && (
            <button type="button" className="rv-pop-item" role="menuitem" onClick={() => { const fp = ctxMenu.file.path; setCtxMenu(null); onOpenFile(fp); }}>
              <Icon name="Code" size={13} />
              <span>Open in IDE Editor</span>
            </button>
          )}
          <button type="button" className="rv-pop-item" role="menuitem" onClick={() => { const fp = ctxMenu.file.path; setCollapsed((c) => ({ ...c, [fp]: !c[fp] })); setCtxMenu(null); }}>
            <Icon name="CaretDown" size={13} />
            <span>{collapsed[ctxMenu.file.path] ? 'Expand Diff' : 'Collapse Diff'}</span>
          </button>
          <button type="button" className="rv-pop-item" role="menuitem" onClick={async () => { const fp = ctxMenu.file.path; setCtxMenu(null); try { await copyTextToClipboard(fp); } catch (_) {} }}>
            <Icon name="Copy" size={13} />
            <span>Copy File Path</span>
          </button>
        </div>
      )}
    </div>
  );
}
