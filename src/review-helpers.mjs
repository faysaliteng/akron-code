// Pure helpers shared between CodeReviewPane, App UI, and Node unit tests.

// Lines as an editor counts them: a final newline ends the last line, it does not start another (item 96).
export function textLines(s) {
  const t = String(s == null ? '' : s);
  if (!t) return [];
  const l = t.split('\n');
  if (t.endsWith('\n')) l.pop();
  return l;
}

// Item 96 (hand test 4 Dec 21:11): an Edit that added one line read "+3 −2", and Review showed its kept line
// as removed and added again. The lines an edit keeps are context; only the lines that differ are − and +, as git shows them.
export function lineDiff(oldText, newText) {
  const a = textLines(oldText);
  const b = textLines(newText);
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e);
  const y = b.slice(s, b.length - e);
  const ops = a.slice(0, s).map((text) => ({ type: 'ctx', text }));
  if (x.length && y.length && x.length * y.length <= 250000) {
    const w = y.length + 1;
    const L = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) {
      for (let j = y.length - 1; j >= 0; j--) L[i * w + j] = x[i] === y[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    }
    let i = 0;
    let j = 0;
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) { ops.push({ type: 'ctx', text: x[i] }); i++; j++; }
      else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) ops.push({ type: 'del', text: x[i++] });
      else ops.push({ type: 'add', text: y[j++] });
    }
    while (i < x.length) ops.push({ type: 'del', text: x[i++] });
    while (j < y.length) ops.push({ type: 'add', text: y[j++] });
  } else {
    for (const text of x) ops.push({ type: 'del', text });
    for (const text of y) ops.push({ type: 'add', text });
  }
  for (const text of a.slice(a.length - e)) ops.push({ type: 'ctx', text });
  return ops;
}

// Item 95 F9 (hand test 4 Dec 22:02): in Plan, Claude Code saves its plan to ~/.claude/plans/*.md (outside the project);
// All Changes listed it "+32". Akron shows the plan on the Plan Approval card: a CLI's plan file is not a project change.
export function isCliPlanFile(p) { return /[\\/]\.claude[\\/]plans[\\/]/.test(String(p || '')); }
export function dropCliPlanFiles(diffs = []) { return (Array.isArray(diffs) ? diffs : []).filter((f) => !isCliPlanFile(f && (f.path || f.relPath))); }

// Files a shell command deleted: a plain `rm` / `git rm` of named files (no globs, no -r, no
// chaining). Hand test 5 Dec: "Deleted oc-note.txt" by `rm` showed no "file changed" row and Review
// for that turn showed an unrelated file from git, so a deletion could pass unnoticed. Anything less
// plain is left alone rather than guessed at.
export const SHELL_TOOL_NAMES = new Set(['Bash', 'run_command', 'run_terminal_cmd', 'exec_command', 'shell']);
export function shellCommandOf(args) {
  const a = args || {};
  const c = a.command ?? a.cmd ?? a.CommandLine ?? '';
  if (Array.isArray(c)) return c.length === 3 && /^-l?c$/.test(String(c[1])) ? String(c[2]) : c.join(' '); // ["bash", "-lc", "rm x"]
  return String(c || '');
}
export function shellDeletedPaths(command) {
  const cmd = String(command || '').trim();
  if (!cmd || /[;&|`$<>*?(){}\n]/.test(cmd)) return [];
  const m = cmd.match(/^(?:git\s+)?rm\s+(.+)$/);
  if (!m) return [];
  const words = (m[1].match(/'[^']*'|"[^"]*"|\S+/g) || []).map((w) => w.replace(/^(['"])(.*)\1$/, '$2'));
  const out = [];
  let opts = true;
  for (const w of words) {
    if (opts && w === '--') { opts = false; continue; }
    if (opts && w.startsWith('-')) { if (/r|R/.test(w.replace(/^--?/, '')) && !/^--(force|cached|quiet)$/.test(w)) return []; continue; }
    out.push(w);
  }
  return out;
}


/** The last two parts of a path, "/" or "\\" separated ("C:\\proj\\src\\a.js" -> "src/a.js"). */
export function tailRelPath(p) {
  return String(p || '').replace(/\\/g, '/').split('/').filter(Boolean).slice(-2).join('/');
}

export function fallbackDiffsFromTools(tools = []) {
  const byPath = new Map();
  const asNewFile = (cur, content) => {
    cur.content = String(content == null ? '' : content);
    cur.lines = textLines(cur.content).map((txt, idx) => ({ type: 'add', oldLine: null, newLine: idx + 1, text: txt }));
    cur.added = cur.lines.length;
    cur.removed = 0;
  };
  for (const t of (Array.isArray(tools) ? tools : [])) {
    if (!t || t.status === 'error') continue; // a declined or failed change changed nothing
    const nm = String(t.name || '');
    if (SHELL_TOOL_NAMES.has(nm)) {
      for (const p of shellDeletedPaths(shellCommandOf(t.args))) {
        if (isCliPlanFile(p)) continue;
        const prev = byPath.get(p);
        if (prev && prev.status === 'added') { byPath.delete(p); continue; } // made and removed in one set: no change
        // Its old lines are not known here; Review fills them from git when git tracked the file.
        byPath.set(p, { path: p, relPath: tailRelPath(p), status: 'deleted', added: 0, removed: 0, lines: [] });
      }
      continue;
    }
    if (nm !== 'Write' && nm !== 'Edit' && nm !== 'MultiEdit' && nm !== 'StrReplace') continue;
    const a = t.args || {};
    const p = String(a.file_path || a.path || '');
    if (!p || isCliPlanFile(p)) continue;
    const prev = byPath.get(p);
    const cur = prev || {
      path: p,
      relPath: tailRelPath(p),
      status: nm === 'Write' && !Array.isArray(t.patch) && !t.lines ? 'added' : 'modified',
      added: 0,
      removed: 0,
      lines: [],
    };
    const edits = Array.isArray(a.edits)
      ? a.edits
      : [{ old_string: a.old_string ?? a.old_str ?? '', new_string: a.new_string ?? a.new_str ?? '', replace_all: a.replace_all }];
    // Item 96 F2: a file this set made is shown as its last content, all added (as git shows a new file),
    // not every write and edit stacked; a Write replaces it, an Edit is applied to it.
    if (cur.status === 'added' && (nm === 'Write' || typeof cur.content === 'string')) {
      if (nm === 'Write') asNewFile(cur, a.content);
      else {
        let text = cur.content;
        for (const e of edits) {
          const o = String(e?.old_string ?? e?.old_str ?? '');
          const n = String(e?.new_string ?? e?.new_str ?? '');
          if (o) text = e?.replace_all ? text.split(o).join(n) : text.replace(o, () => n);
        }
        asNewFile(cur, text);
      }
    } else if (Array.isArray(t.patch)) {
      // Item 96 F2: the CLI's own patch (Claude Code's structuredPatch) is the real change; draw its hunks.
      for (const h of t.patch) {
        let o = Number(h && h.oldStart) || 1;
        let n = Number(h && h.newStart) || 1;
        for (const raw of (h && Array.isArray(h.lines) ? h.lines : [])) {
          const l = String(raw);
          const c = l[0];
          if (c === '+') { cur.lines.push({ type: 'add', oldLine: null, newLine: n++, text: l.slice(1) }); cur.added++; }
          else if (c === '-') { cur.lines.push({ type: 'del', oldLine: o++, newLine: null, text: l.slice(1) }); cur.removed++; }
          else if (c === ' ') cur.lines.push({ type: 'ctx', oldLine: o++, newLine: n++, text: l.slice(1) });
        }
      }
    } else if (nm === 'Write') {
      textLines(a.content).forEach((txt, idx) => {
        cur.lines.push({ type: 'add', oldLine: null, newLine: idx + 1, text: txt });
        cur.added++;
      });
      if (t.lines && Number.isFinite(t.lines.added) && Number.isFinite(t.lines.removed)) { // a long patch left out: its counts still hold
        cur.added += t.lines.added - textLines(a.content).length;
        cur.removed += t.lines.removed;
      }
    } else {
      let o = 1;
      let n = 1;
      for (const e of edits) {
        for (const op of lineDiff(e?.old_string ?? e?.old_str ?? '', e?.new_string ?? e?.new_str ?? '')) {
          if (op.type === 'del') { cur.lines.push({ type: 'del', oldLine: o++, newLine: null, text: op.text }); cur.removed++; }
          else if (op.type === 'add') { cur.lines.push({ type: 'add', oldLine: null, newLine: n++, text: op.text }); cur.added++; }
          else cur.lines.push({ type: 'ctx', oldLine: o++, newLine: n++, text: op.text });
        }
      }
    }
    byPath.set(p, cur);
  }
  return [...byPath.values()].map(({ content, ...f }) => f);
}

// Item 96 F3 (hand test 4 Dec 21:44): README.md read "+1 −1" on All Changes after one turn added a line and the
// next took it out; git saw no change. Git sees every change in its folder: a file it calls unchanged is not shown from the tools' guess.
export function dropGitUnchanged(diffs = [], repo = null) {
  const list = Array.isArray(diffs) ? diffs : [];
  if (!repo || !repo.root || !Array.isArray(repo.changed)) return list;
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const root = norm(repo.root) + '/';
  const changed = new Set(repo.changed.map(norm));
  return list.filter((f) => { const p = norm(f && f.path); return !p.startsWith(root) || changed.has(p); });
}

// Hand test 5 Dec (1.7.47): a Codex CLI turn reports the file it wrote by path only, so "For Turn" showed
// heading.txt as "+0 −0" with nothing to read. A file the turn names but drew no lines for takes git's diff of
// that same file; files git sees that the turn did not touch stay out of the turn's list.
export function fillEmptyFromGit(files = [], gitDiffs = []) {
  const list = Array.isArray(files) ? files : [];
  const git = Array.isArray(gitDiffs) ? gitDiffs : [];
  if (!git.length) return list;
  const norm = (p) => String(p || '').replace(/\\/g, '/');
  return list.map((f) => {
    if (!f || (f.lines && f.lines.length) || f.added || f.removed) return f;
    const fp = norm(f.path);
    const fr = norm(f.relPath);
    const g = git.find((x) => {
      const xp = norm(x && x.path);
      const xr = norm(x && x.relPath);
      return (fp && xp === fp) || (xr && fp.endsWith('/' + xr)) || (fr && xp.endsWith('/' + fr));
    });
    return g && Array.isArray(g.lines) && g.lines.length ? { ...f, ...g, path: f.path || g.path } : f;
  });
}

export function mergeDiffFiles(primary = [], secondary = []) {
  const out = [];
  const byKey = new Map();
  const normKey = (f) => String(f?.path || f?.relPath || '').replace(/\\/g, '/');

  const ingest = (list, preferRicher) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!item || (!item.path && !item.relPath)) continue;
      const key = normKey(item);
      const existing = byKey.get(key)
        || out.find((x) => {
          const xp = normKey(x);
          const xr = String(x.relPath || '').replace(/\\/g, '/');
          const ir = String(item.relPath || '').replace(/\\/g, '/');
          return xp === key || (xr && ir && (xp.endsWith('/' + ir) || key.endsWith('/' + xr)));
        });
      if (!existing) {
        const copy = { ...item, lines: Array.isArray(item.lines) ? item.lines : [] };
        out.push(copy);
        byKey.set(key, copy);
      } else if (preferRicher && !(existing.lines?.length) && (item.lines?.length || 0) > 0) { // item 96: a real diff's lines win over the tools' guess
        const idx = out.indexOf(existing);
        const copy = { ...existing, ...item, lines: Array.isArray(item.lines) ? item.lines : existing.lines };
        if (idx >= 0) out[idx] = copy;
        byKey.set(key, copy);
      }
    }
  };

  ingest(primary, false);
  ingest(secondary, true);
  return out;
}

export function groupDiffChunks(lines = []) {
  const out = [];
  const CONTEXT = 3;
  const n = lines.length;
  const keep = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (lines[i].type !== 'ctx') {
      for (let k = Math.max(0, i - CONTEXT); k <= Math.min(n - 1, i + CONTEXT); k++) keep[k] = 1;
    }
  }
  let i = 0;
  while (i < n) {
    if (keep[i] || lines[i].type !== 'ctx') {
      out.push({ kind: 'line', idx: i, line: lines[i] });
      i++;
    } else {
      const start = i;
      while (i < n && !keep[i] && lines[i].type === 'ctx') i++;
      if (i - start <= 2) {
        for (let k = start; k < i; k++) out.push({ kind: 'line', idx: k, line: lines[k] });
      } else {
        out.push({ kind: 'fold', id: `fold-${start}-${i}`, start, end: i, count: i - start, lines: lines.slice(start, i) });
      }
    }
  }
  return out;
}

export function computeFoldSlice(fold, revealState) {
  const count = Number(fold?.count ?? fold?.lines?.length ?? 0);
  const start = Number(fold?.start ?? 0);
  const end = Number(fold?.end ?? start + count);
  const lines = Array.isArray(fold?.lines) ? fold.lines : [];
  if (revealState === true) {
    return {
      expanded: true,
      topLines: lines.map((ln, idx) => ({ ln, rowIdx: start + idx })),
      bottomLines: [],
      remaining: 0,
    };
  }
  const top = Math.min(count, Math.max(0, Number(revealState && revealState.top) || 0));
  const bottom = Math.min(count - top, Math.max(0, Number(revealState && revealState.bottom) || 0));
  const remaining = Math.max(0, count - top - bottom);
  if (remaining === 0) {
    return {
      expanded: true,
      topLines: lines.map((ln, idx) => ({ ln, rowIdx: start + idx })),
      bottomLines: [],
      remaining: 0,
    };
  }
  return {
    expanded: false,
    topLines: lines.slice(0, top).map((ln, idx) => ({ ln, rowIdx: start + idx })),
    bottomLines: bottom > 0 ? lines.slice(count - bottom).map((ln, idx) => ({ ln, rowIdx: end - bottom + idx })) : [],
    remaining,
  };
}

export function findFoldForLine(chunks = [], lineIdx) {
  for (const ch of chunks || []) {
    if (ch && ch.kind === 'fold' && lineIdx >= ch.start && lineIdx < ch.end) {
      return ch.id;
    }
  }
  return null;
}

export function buildSearchMatcher(query, { matchCase = false, wholeWord = false, useRegex = false } = {}) {
  const q = String(query || '').trim();
  if (!q) return null;
  try {
    let pat = useRegex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (wholeWord) pat = `\\b(?:${pat})\\b`;
    return new RegExp(pat, matchCase ? 'g' : 'gi');
  } catch {
    return null;
  }
}

export function extInfo(filePath) {
  const m = /\.([a-zA-Z0-9]+)$/.exec(String(filePath || ''));
  const ext = m ? m[1].toUpperCase().slice(0, 4) : 'FILE';
  const low = ext.toLowerCase();
  let cls = 'other';
  if (low === 'js' || low === 'mjs' || low === 'cjs') cls = 'js';
  else if (low === 'jsx' || low === 'ts' || low === 'tsx') cls = 'ts';
  else if (low === 'css' || low === 'scss') cls = 'css';
  else if (low === 'py') cls = 'py';
  else if (low === 'json' || low === 'yml' || low === 'yaml') cls = 'json';
  else if (low === 'md' || low === 'txt') cls = 'md';
  return { label: ext, cls };
}

export function deriveSubAgents(liveSubAgents = [], conv = null, messages = [], live = null) {
  const byKey = new Map();
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);

  const hasSwarmSup = Boolean(conv && conv.swarmInfo && conv.swarmInfo.supervisor);
  const upsert = (item) => {
    if (!item) return;
    if (hasSwarmSup && (item.key === 'supervisor' || item.role === 'supervisor')) return;
    const rawKey = String(item.key || item.handle || item.name || '');
    if (!rawKey) return;
    const k = (item.key && /^(?:t|h)\d+$/i.test(String(item.key)))
      ? String(item.key)
      : (norm(item.handle || item.name || item.key) || rawKey);
    const prev = byKey.get(k);
    if (!prev) {
      byKey.set(k, { ...item });
      return;
    }
    byKey.set(k, {
      ...prev,
      ...item,
      progress: item.progress && (item.progress.tools || item.progress.chars || item.progress.last)
        ? { ...(prev.progress || {}), ...item.progress }
        : (prev.progress || item.progress),
    });
  };

  for (const a of (conv && Array.isArray(conv.subAgents) ? conv.subAgents : [])) upsert(a);
  for (const m of messages || []) {
    if (m && Array.isArray(m.subAgents)) {
      for (const a of m.subAgents) upsert(a);
    }
  }
  for (const a of liveSubAgents || []) upsert(a);

  // Also infer subagent entries from recorded Task / Agent / Swarm spawn tool calls
  // so conversations reloaded from disk retain subagent counts and cards.
  const allTools = [];
  for (const m of messages || []) {
    if (m && Array.isArray(m.tools)) allTools.push(...m.tools);
  }
  if (live && Array.isArray(live.tools)) allTools.push(...live.tools);

  let helperN = 0;
  // Item 89 F2 (hand test 4 Dec, 14:28): a helper given the same task as an earlier one in the chat
  // ("Read package.json name and version") was taken for it and got no card: cards were keyed by the
  // task's words. The first call with those words keeps the key; another call gets "-2", "-3"; the
  // same call met twice (saved and live) is one card.
  const seenCalls = new Set();
  const claimed = new Map(); // a card's key → the call it stands for
  for (let i = 0; i < allTools.length; i++) {
    const t = allTools[i];
    if (!t) continue;
    const nm = String(t.name || '');
    const args = t.args || {};
    const isTask = nm === 'Task' || nm === 'Agent' || nm === 'dispatch_agent';
    const isSwarmSpawn = nm === 'Swarm' && (args.action === 'add' || args.action === 'spawn');
    if (!isTask && !isSwarmSpawn) continue;
    if (t.id && seenCalls.has(t.id)) continue;
    if (t.id) seenCalls.add(t.id);
    helperN += 1;
    // F22: until its call's words arrive, a helper is numbered among the helpers ("Helper 1"),
    // not by its place among every tool call of the chat ("subagent-17").
    const label = String(args.name || args.description || args.subagent_type || `Helper ${helperN}`).slice(0, 48);
    let k = norm(label || t.id || `tool-${i}`);
    if (t.id && claimed.has(k) && claimed.get(k) !== t.id) {
      let n = 2;
      while (byKey.has(`${k}-${n}`) || claimed.has(`${k}-${n}`)) n += 1;
      k = `${k}-${n}`;
    }
    if (!claimed.has(k)) claimed.set(k, t.id || '');
    if (byKey.has(k)) continue;
    // Item 89 (owner 4 Dec 12:14, "why agent workers not showing models"): the model the helper
    // really ran on (Claude Code names it on the helper's own messages), else the one its call
    // asked for; and from the call's result, its tokens, time and own calls. Before, a card had a
    // model only when the call named one, and always read "1t".
    const tot = t.agent && typeof t.agent === 'object' ? t.agent : null;
    const ownCalls = t.id ? allTools.filter((x) => x && x.parentId === t.id).length : 0;
    byKey.set(k, {
      key: String(t.id || k || `sub-${i}`),
      handle: k,
      // F3 (hand test 4 Dec, 14:39): `handle` here is only the card's key, not a name anyone can use; the
      // card showed it ("Count lines in tip.js · @count-lines-in-tip-js-2") when it differed from the task's words.
      fromCall: true,
      name: label,
      status: t.status === 'running' ? 'running' : (t.isError ? 'error' : 'done'),
      role: 'worker',
      jobRole: args.subagent_type || args.role || (tot && tot.type) || (isTask ? 'general-purpose' : 'coder'), // F20: Claude Code runs an Agent call with no type as general-purpose
      model: t.subModel || args.model || null,
      tokens: (tot && tot.tokens) || 0,
      ms: (tot && tot.ms) || t.ms || null,
      progress: {
        tools: tot && tot.tools != null ? tot.tools : ownCalls,
        chars: String(t.result || '').length,
        last: String(args.prompt || args.brief || t.result || '').slice(0, 240),
        log: [],
      },
    });
  }

  return [...byKey.values()];
}
