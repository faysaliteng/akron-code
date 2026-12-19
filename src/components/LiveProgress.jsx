import React, { useState, useEffect, useMemo } from 'react';
import { isScratchPath } from '../utils/workFolder.js';
import { inferTodoProgress } from '../utils/todoProgress.js';
import { liveMilestones } from '../utils/liveMilestones.js';
import { countOf } from '../utils/plural.js';
import { termTail } from '../utils/termTail.js';
import { textLines, lineDiff, fallbackDiffsFromTools, isCliPlanFile, shellDeletedPaths, shellCommandOf, SHELL_TOOL_NAMES } from '../review-helpers.mjs';

export { shellDeletedPaths };
import { setVisibleInterval, clearVisibleInterval } from '../utils/visibilityTimers.js';
import { onActivateKey } from '../utils/a11y.js';
import { rewindWarning } from '../utils/rewindResult.js';
import { rewindFailureText } from '../utils/r0-hunt59.js';
import { fmtNumber } from '../utils/intl.js';

function fmtSecs(secs) {
  const s = Math.max(0, Math.round(Number(secs) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem ? `${m}m ${rem}s` : `${m}m`;
}

function fixed1(n) {
  return fmtNumber(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function fmtBytesLabel(bytes) {
  const b = Number(bytes) || 0;
  if (!b) return '';
  // The decimal mark follows the UI language ("1,5 MB" in German), hunt 59.
  if (b >= 1024 * 1024) return fixed1(b / (1024 * 1024)) + ' MB';
  if (b >= 1024) return fixed1(b / 1024) + ' KB';
  return fmtNumber(b) + ' B';
}

function fmtElapsedPrecise(ms) {
  const m = Math.max(0, Number(ms) || 0);
  if (m < 60000) return fixed1(m / 1000) + 's';
  return fmtSecs(m / 1000);
}

const TOOL_VERBS = {
  Write: 'Writing',
  Edit: 'Editing',
  MultiEdit: 'Editing',
  StrReplace: 'Editing',
  Read: 'Reading',
  Bash: 'Running',
  Glob: 'Finding files',
  Grep: 'Searching',
  LS: 'Listing',
  WebFetch: 'Fetching',
  WebSearch: 'Searching web',
  Task: 'Delegating',
  Agent: 'Delegating',
  Swarm: 'Swarming',
};

function toolTargetHint(name, args, fallbackTarget) {
  if (fallbackTarget) return String(fallbackTarget);
  const a = args || {};
  const raw = a.file_path || a.path || a.filePath || a.filename || a.command || a.cmd || a.description || a.pattern || a.query || a.url || '';
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (s.includes('/') && !/\s/.test(s)) {
    const parts = s.replace(/\\/g, '/').split('/').filter(Boolean);
    return parts.slice(-2).join('/') || s;
  }
  return s.length > 72 ? s.slice(0, 69) + '…' : s;
}

export function LiveToolActivityCard({ tools = [], streamingTool = null, paused = false, waitingOk = null, describeTool, Icon }) {
  const [expanded, setExpanded] = useState(true);
  // A running Swarm already has its own live panel (supervisor + worker cards)
  // and tool row; a second "Orchestrating swarm…" card here only repeated it.
  const running = [...(tools || [])].reverse().find((t) => t && t.status === 'running' && t.name !== 'Swarm') || null;
  const active = Boolean(running || (streamingTool && streamingTool.name && streamingTool.name !== 'Swarm'));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || paused) return;
    const t = setVisibleInterval(() => setNow(Date.now()), 200);
    return () => clearVisibleInterval(t);
  }, [active, paused]);

  if (!active) return null;

  const toolName = (running && running.name) || (streamingTool && streamingTool.name) || 'Working';
  const sameToolStream = streamingTool && (!running || streamingTool.id === running.id || streamingTool.name === running.name)
    ? streamingTool
    : null;
  const d = describeTool && running ? describeTool(running.name, running.args) : null;
  // Item 81 F30: a call waiting on the Allow card has not run yet; say so, not "Running…".
  const verb = waitingOk ? waitingOk.label : ((d && d.verb) || TOOL_VERBS[toolName] || toolName);
  const target = (waitingOk && waitingOk.target) || (d && d.target) || toolTargetHint(toolName, running && running.args, sameToolStream && sameToolStream.target);

  const rawArgsContent = running && running.args
    ? (running.args.content || running.args.new_string || running.args.command || '')
    : '';
  const bytes = (sameToolStream && sameToolStream.bytes)
    || (running && running.liveBytes)
    || (rawArgsContent ? String(rawArgsContent).length : 0);
  const lines = (sameToolStream && sameToolStream.lines)
    || (running && running.liveLines)
    || (rawArgsContent ? countLines(rawArgsContent) : 0);
  const isShell = /^(bash|shell|sh|run_command|run_shell_command|exec|exec_command|execute|execute_command|run_terminal_cmd|terminal|local_shell)$/i.test(String(toolName));
  const fullCommand = isShell && running && running.args ? String(running.args.command || running.args.cmd || running.args.CommandLine || running.args.commandLine || '') : '';
  const output = (sameToolStream && sameToolStream.preview) || (running && running.livePreview) || '';
  // A command's own text is not its output: the box shows output (terminal-style), and the
  // command sits above it in full; other tools keep the text being written (a file's content).
  const preview = isShell ? termTail(output) : (output || (rawArgsContent ? String(rawArgsContent).slice(-480) : ''));
  // Owner, 7 Dec 2026: what a quiet command is doing ("No output for 2m 50s · …/Qwen4 4.2 GB, +31 MB/s · CPU 14%").
  const quietNote = (running && running.liveNote) || (sameToolStream && sameToolStream.note) || '';
  const startedAt = (running && running.startedAt) || (sameToolStream && sameToolStream.startedAt) || now;
  const elapsed = Math.max(0, now - startedAt);
  const kbLabel = fmtBytesLabel(bytes);

  return (
    <div className={'live-tool-card' + (waitingOk ? ' is-waiting' : '')} data-tool-name={toolName}>
      <div className="live-tool-head">
        <span className="live-tool-pulse" aria-hidden="true" />
        <span className="live-dots-loader" aria-hidden="true"><i /><i /><i /><i /></span>
        <div className="live-tool-main">
          <span className="activity-text live-tool-verb">{paused ? `${verb} (paused)` : (waitingOk ? verb : `${verb}…`)}</span>
          {target && <span className="live-tool-target" title={target}>{target}</span>}
        </div>
        <div className="live-tool-meta">
          {kbLabel && <span>{kbLabel}</span>}
          {lines > 0 && <span>{countOf(lines, 'line')}</span>}
          <span className="live-tool-time">{fmtElapsedPrecise(elapsed)}</span>
        </div>
        {(preview || fullCommand) && (
          <button
            type="button"
            className="live-tool-toggle"
            title={expanded ? 'Hide live output' : 'Show live output'}
            onClick={() => setExpanded((v) => !v)}
          >
            <Icon name={expanded ? 'CaretUp' : 'CaretDown'} size={12} />
          </button>
        )}
      </div>
      {expanded && fullCommand && fullCommand.length > 60 && (
        <div className="live-tool-command" title={fullCommand}><span className="td-prompt">$</span> {fullCommand.length > 900 ? fullCommand.slice(0, 900) + '…' : fullCommand}</div>
      )}
      {preview && expanded && (
        <div className="live-tool-preview">
          <pre>{preview}</pre>
        </div>
      )}
      {quietNote && !waitingOk && (
        <div className="live-tool-note" role="status">{quietNote}</div>
      )}
    </div>
  );
}

export function StickyLiveToolBar({ live, thinking, startedAt, paused, waitingOk = null, onJumpToLive, Icon }) {
  const [now, setNow] = useState(() => Date.now());
  const active = Boolean(live);
  useEffect(() => {
    if (!active || paused) return;
    const t = setVisibleInterval(() => setNow(Date.now()), 300);
    return () => clearVisibleInterval(t);
  }, [active, paused]);
  if (!active) return null;

  const tools = live.tools || [];
  const running = [...tools].reverse().find((t) => t && t.status === 'running');
  const st = live.streamingTool;
  const name = (running && running.name) || (st && st.name) || '';
  const verb = paused ? 'Paused' : (waitingOk ? waitingOk.label : (name ? (TOOL_VERBS[name] || name) + '…' : (thinking ? 'Thinking…' : 'Working…')));
  const target = (waitingOk && waitingOk.target) || (name ? toolTargetHint(name, running && running.args, st && st.target) : '');
  const bytes = (st && st.bytes) || (running && running.liveBytes) || 0;
  const kbLabel = fmtBytesLabel(bytes);
  const elapsed = startedAt ? Math.max(0, now - startedAt) : 0;

  return (
    // A button to jump to the live reply. Only the verb is a live region: the byte count and the
    // clock change every second and would be read out again and again.
    <div className={'sticky-live-bar' + (waitingOk ? ' is-waiting' : '')} onClick={onJumpToLive} role="button" tabIndex={0} onKeyDown={onActivateKey(() => onJumpToLive && onJumpToLive())}>
      <div className="sticky-live-left">
        <span className="live-tool-pulse" aria-hidden="true" />
        <span className="live-dots-loader" aria-hidden="true"><i /><i /><i /><i /></span>
        <span className="activity-text live-tool-verb" role="status" aria-live="polite">{verb}</span>
        {target && <span className="live-tool-target">{target}</span>}
        {kbLabel && <span className="live-tool-meta">{kbLabel}</span>}
        {elapsed > 0 && <span className="live-tool-meta">{fmtElapsedPrecise(elapsed)}</span>}
      </div>
      <span className="sticky-live-jump">
        <Icon name="ArrowDown" size={11} /> Jump to live
      </span>
    </div>
  );
}

export function countLines(s) {
  return textLines(s).length; // item 96: a final newline does not start another line
}

// Item 96 (hand test 4 Dec 21:11): an Edit that added one line read "+3 −2": every line of its old and new
// text was counted. Now only the lines that differ count, as git counts them (lines kept on both sides do not).
export function editDelta(oldText, newText) {
  let added = 0;
  let removed = 0;
  for (const op of lineDiff(oldText, newText)) {
    if (op.type === 'add') added++;
    else if (op.type === 'del') removed++;
  }
  return { added, removed };
}

// Per-row line delta, shared with WorkspaceViews.jsx (which re-exports it).
export function toolDelta(t) {
  // A change that failed or was declined changed nothing (4 Dec: a denied Write showed "+2 −0").
  if (t && t.status === 'error') return { added: 0, removed: 0 };
  if (t && t.args && isCliPlanFile(t.args.file_path || t.args.path)) return { added: 0, removed: 0 }; // item 95 F9: a CLI's plan file
  // Item 96: the CLI's own patch, when it sent one, is the real change (a Write over an existing file included).
  const pl = t && t.lines;
  if (pl && Number.isFinite(pl.added) && Number.isFinite(pl.removed)) return { added: pl.added, removed: pl.removed };
  const a = (t && t.args) || {};
  const name = String((t && t.name) || '');
  if (name === 'Write' && a.content != null) return { added: countLines(a.content), removed: 0 };
  if (name === 'Edit' || name === 'MultiEdit' || name === 'StrReplace') {
    if (Array.isArray(a.edits)) {
      let added = 0;
      let removed = 0;
      for (const e of a.edits) {
        const d = editDelta(e && (e.old_string ?? e.old_str), e && (e.new_string ?? e.new_str));
        removed += d.removed;
        added += d.added;
      }
      return { added, removed };
    }
    return editDelta(a.old_string ?? a.old_str, a.new_string ?? a.new_str);
  }
  return { added: 0, removed: 0 };
}

// Files a subscription CLI writes for its own bookkeeping (Claude Code's plan
// mode saves plans to ~/.claude/plans/*.md). They are not project changes.
// A CLI's plan files and its scratch helpers (hand test 3 Dec 00:05: Outputs listed the scratchpad's make.js) are not the user's changes.
const CLI_INTERNAL_PATH = { test: (p) => isCliPlanFile(p) || isScratchPath(p) };

// A file written again after the shell removed it still exists: the later write wins.
const writtenAfter = (tools, i, p) => tools.slice(i + 1).some((x) => x && x.status !== 'error' && /^(Write|Edit|MultiEdit|StrReplace)$/.test(String(x.name || '')) && String((x.args && (x.args.file_path || x.args.path)) || '') === p);

export function summarizeChangedFiles(tools = [], checkpoints = []) {
  const byPath = new Map();
  for (const t of tools || []) {
    if (!t) continue;
    const nm = String(t.name || '');
    if (nm !== 'Write' && nm !== 'Edit' && nm !== 'MultiEdit' && nm !== 'StrReplace') continue;
    if (t.status === 'error') continue; // failed or declined: the file was not changed
    const raw = (t.args && (t.args.file_path || t.args.path)) || '';
    if (!raw || CLI_INTERNAL_PATH.test(String(raw))) continue;
    const key = String(raw);
    const short = key.replace(/\\/g, '/').split('/').slice(-2).join('/') || key;
    const d = toolDelta(t);
    const prev = byPath.get(key) || { path: key, short, added: 0, removed: 0, status: nm === 'Write' && !t.lines ? 'added' : 'modified' }; // item 96: a Write with the CLI's patch counts changed an existing file
    prev.added += d.added;
    prev.removed += d.removed;
    if (t.status === 'running') prev.running = true;
    byPath.set(key, prev);
  }
  (tools || []).forEach((t, i) => {
    if (!t || t.status === 'error' || !SHELL_TOOL_NAMES.has(String(t.name || ''))) return;
    for (const raw of shellDeletedPaths(shellCommandOf(t.args))) {
      if (CLI_INTERNAL_PATH.test(raw) || writtenAfter(tools, i, raw)) continue;
      const short = raw.replace(/\\/g, '/').split('/').slice(-2).join('/') || raw;
      const prev = byPath.get(raw);
      if (prev && prev.status === 'added') { byPath.delete(raw); continue; }
      byPath.set(raw, { path: raw, short, added: 0, removed: prev ? prev.removed : 0, status: 'deleted' });
    }
  });
  for (const cp of checkpoints || []) {
    const raw = cp && cp.path ? String(cp.path) : '';
    if (!raw || CLI_INTERNAL_PATH.test(raw)) continue;
    const short = raw.replace(/\\/g, '/').split('/').slice(-2).join('/') || raw;
    const already = [...byPath.values()].some((f) => f.path === raw || raw.endsWith('/' + f.path) || raw.endsWith('\\' + f.path));
    if (!already) {
      byPath.set(raw, { path: raw, short, added: 0, removed: 0, status: cp.existed ? 'modified' : 'added' });
    }
  }
  // Item 96 F2: a file made in these calls counts the lines of its last content (written twice is not +6).
  const made = new Map(fallbackDiffsFromTools(tools || []).filter((f) => f.status === 'added').map((f) => [f.path, f]));
  for (const f of byPath.values()) {
    const g = f.status === 'added' && made.get(f.path);
    if (g) { f.added = g.added; f.removed = 0; }
  }
  const files = [...byPath.values()];
  const totalAdded = files.reduce((s, f) => s + f.added, 0);
  const totalRemoved = files.reduce((s, f) => s + f.removed, 0);
  return { files, totalAdded, totalRemoved };
}

export function LiveChecklistCard({ tools = [], subAgents = [], swarmInfo = null, streamingTool = null, streaming = false, durationMs = 0, Icon }) {
  const [open, setOpen] = useState(() => Boolean(streaming));
  useEffect(() => {
    setOpen(Boolean(streaming));
  }, [streaming]);

  const plan = useMemo(() => {
    // 1. Explicit TodoWrite checklist always wins.
    for (let i = (tools || []).length - 1; i >= 0; i--) {
      const t = tools[i];
      if (t && t.name === 'TodoWrite' && t.args && Array.isArray(t.args.todos) && t.args.todos.length) {
        return { explicit: true, items: inferTodoProgress(t.args.todos, tools.slice(i + 1)) };
      }
    }
    // 2. While streaming, steps from what the turn really did (src/utils/liveMilestones.js).
    const items = liveMilestones({ tools, subAgents, swarmInfo, streamingTool, streaming });
    return items ? { explicit: false, items } : null;
  }, [tools, subAgents, swarmInfo, streamingTool, streaming]);

  if (!plan || !plan.items.length) return null;

  // A step whose calls were all refused (item 81 F33) is finished too, though not ticked.
  const done = plan.items.filter((t) => ['completed', 'skipped'].includes(t.status || t.state)).length;
  const total = plan.items.length;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const secs = durationMs ? Math.max(1, Math.round(durationMs / 1000)) : 0;
  const streamSuffix = streaming && streamingTool && streamingTool.name
    ? ` · ${streamingTool.name}${streamingTool.bytes ? ` (${fmtBytesLabel(streamingTool.bytes)})` : ''}`
    : '';
  const ratioLabel = (!streaming && done === 0 && plan.explicit) ? countOf(total, 'step') : `${done}/${total} ${total === 1 ? 'step' : 'steps'}`;
  // The words are their own text nodes so the UI translator (whole-string catalog) can match them (hunt 59).
  const headText = streaming
    ? <>{'Progress'}{` · ${done}/${total} `}{total === 1 ? 'step' : 'steps'}{streamSuffix}</>
    : <>{'Worked for'}{` ${secs ? fmtSecs(secs) + ' · ' : ''}${ratioLabel}`}</>;

  return (
    <div className={'live-plan-card' + (streaming ? ' is-live' : '')}>
      <button type="button" className="live-plan-head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="live-plan-ico">
          <Icon name={streaming ? 'Spinner' : 'Checklist'} size={14} className={streaming ? 'spin' : ''} />
        </span>
        <span className="live-plan-title">{headText}</span>
        <span className="live-plan-bar" aria-hidden="true">
          <span className="live-plan-fill" style={{ width: `${pct}%` }} />
        </span>
        <span className="live-plan-ratio">{done}/{total}</span>
        <Icon name={open ? 'CaretUp' : 'CaretDown'} size={12} className="live-plan-caret" />
      </button>
      {open && (
        <div className="live-plan-list">
          {plan.items.map((item, idx) => {
            const st = item.status || item.state || 'pending';
            const label = item.content || item.activeForm || item.title || item.text || String(item);
            return (
              <div key={idx} className={'live-plan-row ' + st}>
                <span className="live-plan-mark">
                  {st === 'completed' ? <Icon name="CheckCircle" size={14} /> :
                    st === 'skipped' ? <Icon name="Prohibit" size={13} /> :
                    st === 'in_progress' ? <span className="live-dots-loader" aria-hidden="true"><i /><i /><i /><i /></span> :
                      <Icon name="Circle" size={13} />}
                </span>
                <span className="live-plan-text">{label}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function FilesChangedBar({
  tools = [],
  checkpoints = [],
  checkpointId = null,
  turnLabel = '',
  convId = null,
  subAgentCount = 0,
  taskCount = 0,
  onOpenReview,
  onOpenSubagents,
  onOpenRunLog,
  onRewindDone,
  streaming = false,
  Icon,
}) {
  const [rewinding, setRewinding] = useState(false);
  const [rewindMsg, setRewindMsg] = useState('');
  const summary = useMemo(() => summarizeChangedFiles(tools, checkpoints), [tools, checkpoints]);

  if (!summary.files.length && !subAgentCount && !taskCount) return null;

  const canRewind = Boolean(checkpointId && convId && window.autobot && window.autobot.rewind && !streaming);
  const handleRewind = async (e) => {
    e.stopPropagation();
    if (!canRewind || rewinding) return;
    // Rewind restores and deletes files in the working folder: one click must not do it (hunt 59).
    const n = summary.files.length;
    if (!window.confirm(n === 1 ? 'Rewind this turn? Its change to 1 file is undone in your working folder.' : `Rewind this turn? Its changes to ${n} files are undone in your working folder.`)) return;
    setRewinding(true);
    setRewindMsg('');
    try {
      const r = await window.autobot.rewind(convId, checkpointId);
      const failed = rewindFailureText(r);
      if (failed) { setRewindMsg(failed); return; }
      const rest = (r && r.restored) || 0;
      const rem = (r && r.removed) || 0;
      const warn = rewindWarning(r);
      setRewindMsg(warn ? `Restored ${rest}, removed ${rem}. ${warn}` : `Restored ${rest}, removed ${rem}`);
      // A partial rewind keeps its own warning: the parent's plain "Rewound" line would hide it.
      if (onRewindDone && !warn) onRewindDone(r);
    } catch (err) {
      setRewindMsg(String(err?.message || 'Rewind failed'));
    } finally {
      setRewinding(false);
    }
  };

  return (
    <div className="fcb-wrap">
      {summary.files.length > 0 && (
        <div className={'files-changed-bar' + (streaming ? ' is-live' : '')}>
          <div className="fcb-left">
            <span className="fcb-count">{summary.files.length} {summary.files.length === 1 ? 'file' : 'files'} changed</span>
            {(summary.totalAdded > 0 || summary.totalRemoved > 0) && (
              <span className="fcb-deltas">
                {/* Only the side that changed ("+296", not "+296 −0"): owner, 13 Dec, clean like opencode. */}
                {summary.totalAdded > 0 ? <span className="delta-add">+{summary.totalAdded}</span> : null}
                {summary.totalRemoved > 0 ? <span className="delta-del">−{summary.totalRemoved}</span> : null}
              </span>
            )}
            <Icon name="CaretRight" size={11} className="fcb-chev" />
            {(checkpoints && checkpoints.length > 0) && (
              <span className="fcb-cp-badge" title="File state checkpoint saved for safe rewind">
                <Icon name="History" size={11} /> Checkpoint
              </span>
            )}
            {rewindMsg && <span className="fcb-note">{rewindMsg}</span>}
          </div>
          <div className="fcb-actions">
            {canRewind && (
              <button type="button" className="fcb-btn" onClick={handleRewind} disabled={rewinding} title="Rewind files touched in this checkpoint">
                <Icon name="ArrowCounterClockwise" size={12} /> {rewinding ? 'Rewinding…' : 'Rewind'}
              </button>
            )}
            <button
              type="button"
              className="fcb-btn primary"
              onClick={() => onOpenReview && onOpenReview({ tools, checkpoints, checkpointId, turnLabel })}
              title="Open side-by-side Code Review with search & inline comments"
            >
              <Icon name="File" size={12} /> Review
            </button>
          </div>
        </div>
      )}
      {(subAgentCount > 0 || taskCount > 0) && (
        <div className="fcb-submeta">
          {subAgentCount > 0 && (
            <button type="button" className="fcb-meta-link" onClick={() => onOpenSubagents && onOpenSubagents()}>
              <Icon name="GitBranch" size={11} /> {subAgentCount} {subAgentCount === 1 ? 'subagent' : 'subagents'}
            </button>
          )}
          {taskCount > 0 && (
            <button type="button" className="fcb-meta-link" onClick={() => onOpenRunLog && onOpenRunLog()}>
              <span>{countOf(taskCount, 'background task')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
