'use strict';

const permissions = require('./permissions');
let auditLedger = null;
try { auditLedger = require('./audit-ledger'); } catch (_) {}

// Hunt 44: a write to config that runs later (permissions.protectedConfigTargets) is asked in a native box the
// main process draws, never with the chat card: page script cannot click it, the phone and the push relay never see
// it (their "approve" cannot answer it), and no "always allow" or conversation rule can be saved for it. Without a
// window (headless runs) nobody can answer, so it is refused.
function lineSafe(v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, n); }
// Hunt 45: the new text keeps its line breaks and tabs (a flattened script hid what it does); only other control,
// zero-width and bidi characters are dropped.
function blockSafe(v) {
  return String(v == null ? '' : v).replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g, '');
}
const CONFIG_DIALOG_CAP = 3000; // characters of the whole box text (ipc-confirm fits detail into 4000)
const asText = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
/** The sections of the change, in order: [{ label, text }]. Every edit of a MultiEdit, old and new text. */
function configWriteSections(toolName, a, targets) {
  const out = [];
  if ((targets || []).some((t) => t && t.shell) || (a.command != null && !a.content && !a.new_string && !a.patch)) {
    if (a.command != null) out.push({ label: 'Command', text: asText(a.command) });
    return out;
  }
  if (Array.isArray(a.edits)) {
    const n = a.edits.length;
    a.edits.forEach((e, i) => {
      const ed = e || {};
      if (ed.old_string != null) out.push({ label: `Edit ${i + 1} of ${n}${ed.replace_all ? ' (every match)' : ''}, replaces`, text: asText(ed.old_string) });
      out.push({ label: `Edit ${i + 1} of ${n}, new text`, text: asText(ed.new_string != null ? ed.new_string : '') });
    });
    if (!n) out.push({ label: 'Edits', text: '(none)' });
    return out;
  }
  if (a.new_string != null || a.old_string != null) {
    if (a.old_string != null) out.push({ label: `Replaces${a.replace_all ? ' (every match)' : ''}`, text: asText(a.old_string) });
    out.push({ label: 'New text', text: asText(a.new_string != null ? a.new_string : '') });
    return out;
  }
  const body = a.content != null ? a.content : (a.patch != null ? a.patch : (a.input != null ? a.input : (a.new_source != null ? a.new_source : (Array.isArray(a.cells) ? a.cells : null))));
  if (body != null) out.push({ label: a.patch != null || a.input != null ? 'Patch' : 'New text', text: asText(body) });
  return out;
}
function configWriteLines(toolName, args, targets) {
  const a = args || {};
  const head = ['The agent wants to change a file whose contents run later, outside any prompt:'];
  for (const t of targets.slice(0, 6)) head.push(`${toolName}: ${lineSafe(t.abs, 400)}`);
  if (targets.length > 6) head.push(`… and ${targets.length - 6} more files`);
  head.push(lineSafe(targets[0].reason, 300));
  const tail = 'Allow this one write? It is asked again next time.';
  const sections = configWriteSections(toolName, a, targets).map((x) => ({ label: x.label, text: blockSafe(x.text) }));
  const total = sections.reduce((n, x) => n + x.text.length, 0);
  // Room left for the text itself once the file list, labels and notes are counted.
  let room = Math.max(600, CONFIG_DIALOG_CAP - head.join('\n').length - tail.length - sections.length * 60 - 260);
  let hidden = 0;
  const body = [];
  for (const x of sections) {
    const label = `${x.label} (${x.text.length} characters):`;
    if (room <= 0) { hidden += x.text.length; body.push(`${label} NOT SHOWN`); continue; }
    let shown = x.text;
    if (shown.length > room) {
      let end = room;
      const c = shown.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end -= 1; // never split a surrogate pair
      shown = shown.slice(0, end);
      hidden += x.text.length - end;
    }
    room -= shown.length;
    body.push(`${label}\n${shown}${shown.length < x.text.length ? `\n… ${x.text.length - shown.length} more characters not shown` : ''}`);
  }
  const lines = head.slice();
  if (hidden > 0) {
    lines.splice(1, 0, `WARNING: this change is too long to show in full. ${hidden} of ${total} characters are NOT shown below. Choose Cancel unless you know what the rest says.`);
  }
  lines.push(...body);
  if (hidden > 0) lines.push(`… ${hidden} more characters not shown`);
  lines.push(tail);
  return lines;
}
// Hunt 45: the window the box is attached to must be one the user can see: a sheet on a hidden, minimized or
// off-screen window never shows and the run waited forever. None visible: the box is shown on its own.
function isOnScreen(electron, w) {
  let displays = null;
  try { displays = electron.screen && typeof electron.screen.getAllDisplays === 'function' ? electron.screen.getAllDisplays() : null; } catch (_) { displays = null; }
  if (!Array.isArray(displays) || !displays.length || typeof w.getBounds !== 'function') return true;
  let b;
  try { b = w.getBounds(); } catch (_) { return true; }
  if (!b) return true;
  return displays.some((d) => {
    const r = (d && (d.workArea || d.bounds)) || null;
    if (!r) return false;
    const ix = Math.min(b.x + b.width, r.x + r.width) - Math.max(b.x, r.x);
    const iy = Math.min(b.y + b.height, r.y + r.height) - Math.max(b.y, r.y);
    return ix >= 40 && iy >= 40; // at least a corner of it is on a display
  });
}
function visibleWindow(electron) {
  const BW = electron.BrowserWindow;
  const ok = (w) => {
    try {
      if (!w || w.isDestroyed()) return false;
      if (typeof w.isVisible === 'function' && !w.isVisible()) return false;
      if (typeof w.isMinimized === 'function' && w.isMinimized()) return false;
      return isOnScreen(electron, w);
    } catch (_) { return false; }
  };
  try {
    const f = BW.getFocusedWindow();
    if (ok(f)) return f;
    return (BW.getAllWindows() || []).find(ok) || null;
  } catch (_) { return null; }
}
async function nativeConfigConfirm({ lines, signal = null }) {
  let electron;
  try { electron = require('electron'); } catch (_) { return false; }
  const BW = electron && electron.BrowserWindow;
  if (!BW || typeof BW.getAllWindows !== 'function' || !electron.dialog) return false; // plain Node: fail closed
  const win = visibleWindow(electron);
  try {
    return (await require('./ipc-confirm').confirm(win ? { sender: win.webContents } : null, { kind: 'safety', lines, signal })) === true;
  } catch (_) {
    return false;
  }
}
const CONFIG_CONFIRM_TIMEOUT_MS = 10 * 60 * 1000;

function createPermissionGate({
  suggestSafeAllowRule = permissions.suggestSafeAllowRule,
  savePermissionRule = permissions.savePermissionRule,
  ruleMatches = permissions.ruleMatches,
  confirmConfigWrite = nativeConfigConfirm,
  protectedConfigTargets = permissions.protectedConfigTargets,
  grantConfigWrite = (paths) => require('./sandbox').grantConfigWrite(paths),
  configConfirmTimeoutMs = CONFIG_CONFIRM_TIMEOUT_MS,
} = {}) {
  let nextId = 1;
  // A random prefix per run: an id like 'p1' could be guessed or replayed from an earlier run (phone permission answers name it).
  const idTag = require('crypto').randomBytes(4).toString('hex');
  // id -> { id, runId, convId, toolName, args, cwd, suggestedRule, emit, resolve, settled, cleanupAbort }
  const pending = new Map();
  // convId -> Set<string> of scoped rules allowed for this conversation
  const sessionAllowByConv = new Map();

  function getSessionRules(convId) {
    if (!convId) return [];
    const set = sessionAllowByConv.get(convId);
    return set ? Array.from(set) : [];
  }

  function addSessionRule(convId, rule) {
    if (!convId || !rule) return false;
    let set = sessionAllowByConv.get(convId);
    if (!set) {
      set = new Set();
      sessionAllowByConv.set(convId, set);
    }
    set.add(rule);
    return true;
  }

  function checkConversationAllow(convId, toolName, args, cwd) {
    if (!convId) return null;
    const set = sessionAllowByConv.get(convId);
    if (!set || set.size === 0) return null;
    for (const rule of set) {
      try {
        // Hunt 43: a conversation rule GRANTS, so it matches with allow semantics: for Bash every simple command
        // covered and never past a write redirect (`echo:*` must not cover `echo hi >> ~/.zshrc`), for files the
        // real path in scope. The plain match is kept as a first filter (it is the injectable one in tests).
        if (!ruleMatches(rule, toolName, args || {}, cwd, { allow: true })) continue;
        if (typeof permissions.ruleCoversCall === 'function' && !permissions.ruleCoversCall(rule, toolName, args || {}, cwd)) continue;
        return rule;
      } catch (_) {}
    }
    return null;
  }

  // Hunt 43: the rule saved for "allow in this conversation" / "always allow" must cover the very call being
  // approved, so a page script cannot answer one prompt with `{ rule: 'Bash(curl:*)' }` (or any unrelated rule)
  // and have it saved to the user's settings.
  function ruleFitsEntry(rule, entry) {
    if (!rule) return false;
    try {
      if (typeof permissions.ruleCoversCall === 'function') return permissions.ruleCoversCall(rule, entry.toolName, entry.args || {}, entry.cwd);
      return Boolean(ruleMatches(rule, entry.toolName, entry.args || {}, entry.cwd, { allow: true }));
    } catch (_) {
      return false;
    }
  }

  function settleEntry(id, outcome, { emitCleared = true, reason = 'answered' } = {}) {
    const entry = pending.get(id);
    if (!entry || entry.settled) return false;
    entry.settled = true;
    pending.delete(id);
    if (typeof entry.cleanupAbort === 'function') {
      try { entry.cleanupAbort(); } catch (_) {}
    }
    if (emitCleared && typeof entry.emit === 'function') {
      try {
        entry.emit({
          type: 'permissionCleared',
          id: entry.id,
          runId: entry.runId || null,
          convId: entry.convId || null,
          reason,
        });
      } catch (_) {}
    }
    entry.resolve(outcome);
    return true;
  }

  function prompt({
    runId = null,
    convId = null,
    toolName,
    args = {},
    summary = '',
    cwd = null,
    signal = null,
    emit,
    toolUseId = null,
  }) {
    if (signal && signal.aborted) {
      return Promise.resolve({ allow: false, aborted: true, scope: 'once', rule: null, feedback: '' });
    }
    let cfgTargets = [];
    try { cfgTargets = typeof protectedConfigTargets === 'function' ? (protectedConfigTargets(toolName, args || {}, cwd) || []) : []; } catch (_) { cfgTargets = []; }
    if (cfgTargets.length) return promptConfigWrite({ runId, convId, toolName, args: args || {}, signal, emit, targets: cfgTargets });
    const id = `p${idTag}-${nextId++}`;
    const suggestedRule = suggestSafeAllowRule(toolName, args || {}, cwd);

    return new Promise((resolve) => {
      const entry = {
        id,
        runId,
        convId,
        toolName,
        args: args || {},
        cwd,
        summary: summary || '',
        suggestedRule,
        emit,
        resolve,
        settled: false,
        cleanupAbort: null,
      };

      if (signal && typeof signal.addEventListener === 'function') {
        const onAbort = () => {
          settleEntry(id, { allow: false, aborted: true, scope: 'once', rule: null, feedback: '' }, { emitCleared: true, reason: 'aborted' });
        };
        signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      pending.set(id, entry);
      if (typeof emit === 'function') {
        emit({
          type: 'permission',
          id,
          runId: runId || null,
          convId: convId || null,
          tool: toolName,
          args: args || {},
          summary: summary || '',
          suggestedRule,
          // The CLI call that waits (Claude Code's tool_use_id): the Agents tab marks its card (item 81 F29).
          toolUseId: toolUseId ? String(toolUseId) : null,
        });
      }
    });
  }

  // Hunt 44: the native-box path for a protected config write (see configWriteLines). One yes = one write.
  // Hunt 45: Stop answers "no" at once (and closes the box where Electron can; a later click is ignored), and a box
  // nobody answers is refused after 10 minutes. A shell command needs no pass (its writes never reach isWriteAllowed);
  // a file tool's pass is named in `configGrant` so the caller can revoke it when the call returns.
  async function promptConfigWrite({ runId, convId, toolName, args, signal, emit, targets }) {
    const denied = (extra = {}) => ({ allow: false, scope: 'once', rule: null, feedback: '', ...extra });
    if (typeof emit === 'function') {
      try { emit({ type: 'notice', runId: runId || null, convId: convId || null, text: `Approval needed in the Akron dialog: ${toolName} of ${targets.map((t) => t.abs).join(', ')}` }); } catch (_) {}
    }
    const box = typeof AbortController === 'function' ? new AbortController() : null;
    let onAbort = null;
    let timer = null;
    const aborted = new Promise((resolve) => {
      if (!signal || typeof signal.addEventListener !== 'function') return;
      onAbort = () => resolve('aborted');
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const ms = Number(configConfirmTimeoutMs);
    const timedOut = new Promise((resolve) => {
      if (!(ms > 0)) return;
      timer = setTimeout(() => resolve('timeout'), ms); // cleared as soon as the box is answered
    });
    let yes = false;
    let wasAborted = false;
    let wasTimedOut = false;
    try {
      const ask = Promise.resolve().then(() => confirmConfigWrite({ toolName, args, targets, lines: configWriteLines(toolName, args, targets), signal: box ? box.signal : null }));
      ask.catch(() => {});
      const r = await Promise.race([ask, aborted, timedOut]);
      if (r === 'aborted' || (signal && signal.aborted)) wasAborted = true;
      else if (r === 'timeout') wasTimedOut = true;
      else yes = r === true;
    } catch (_) {
      yes = false;
    } finally {
      if (onAbort && signal) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
      if (timer) clearTimeout(timer);
      if ((wasAborted || wasTimedOut) && box) { try { box.abort(); } catch (_) {} } // close the box if it still shows
    }
    const fileTargets = targets.filter((t) => !t.shell).map((t) => t.abs);
    if (yes && fileTargets.length) {
      try { grantConfigWrite(fileTargets); } catch (_) { yes = false; }
    }
    if (auditLedger && typeof auditLedger.appendAuditEntry === 'function') {
      try {
        auditLedger.appendAuditEntry({ type: 'permission_decision', convId: convId || null, tool: toolName, allow: yes, scope: 'once', rule: null, protectedConfig: targets.map((t) => t.abs).slice(0, 10), via: 'native-confirm', ...(wasTimedOut ? { timedOut: true } : {}) });
      } catch (_) {}
    }
    if (wasAborted) return denied({ aborted: true });
    if (wasTimedOut) return denied({ feedback: 'Nobody answered the Akron dialog for this write within 10 minutes, so it was not allowed.' });
    if (!yes) return denied({ feedback: 'The user did not allow this write in the Akron dialog (or no Akron window was open to ask in).' });
    return fileTargets.length ? { allow: true, scope: 'once', rule: null, feedback: '', configGrant: fileTargets } : { allow: true, scope: 'once', rule: null, feedback: '' };
  }

  function normalizePayload(payload) {
    if (typeof payload === 'boolean') {
      return { allow: payload, scope: 'once', feedback: '' };
    }
    if (payload && typeof payload === 'object') {
      const scope = (payload.scope === 'conversation' || payload.scope === 'always') ? payload.scope : 'once';
      return {
        allow: !!payload.allow,
        scope,
        rule: typeof payload.rule === 'string' ? payload.rule.trim() : null,
        feedback: typeof payload.feedback === 'string' ? payload.feedback.trim() : '',
      };
    }
    return { allow: false, scope: 'once', rule: null, feedback: '' };
  }

  function answer(id, payload) {
    const entry = pending.get(id);
    if (!entry || entry.settled) {
      return { ok: false, error: 'Permission request not found or already closed.' };
    }
    const norm = normalizePayload(payload);
    let appliedRule = null;
    if (norm.allow) {
      const explicitSafe = norm.rule && permissions.isSafeAllowRule && permissions.isSafeAllowRule(norm.rule) && ruleFitsEntry(norm.rule, entry) ? norm.rule : null;
      // The suggested rule is checked the same way (a fake or future suggester must not widen it either).
      const suggested = entry.suggestedRule && ruleFitsEntry(entry.suggestedRule, entry) ? entry.suggestedRule : null;
      const candidate = explicitSafe || suggested;
      if (norm.scope === 'conversation' && candidate && entry.convId) {
        addSessionRule(entry.convId, candidate);
        appliedRule = candidate;
      } else if (norm.scope === 'always' && candidate) {
        if (entry.convId) addSessionRule(entry.convId, candidate);
        try {
          const saved = savePermissionRule({ rule: candidate, list: 'allow' });
          if (saved && saved.ok) appliedRule = candidate;
        } catch (_) {}
      }
    }

    const outcome = {
      allow: norm.allow,
      scope: norm.scope,
      rule: appliedRule,
      feedback: norm.feedback,
    };
    if (auditLedger && typeof auditLedger.appendAuditEntry === 'function') {
      try {
        auditLedger.appendAuditEntry({
          type: 'permission_decision',
          id,
          convId: entry.convId || null,
          tool: entry.toolName,
          allow: norm.allow,
          scope: norm.scope,
          rule: appliedRule,
          feedback: norm.feedback ? norm.feedback.slice(0, 200) : '',
        });
      } catch (_) {}
    }
    settleEntry(id, outcome, { emitCleared: true, reason: norm.allow ? 'approved' : 'denied' });
    return { ok: true, id, ...outcome };
  }

  function clearRun(runId, reason = 'run_ended') {
    const clearedIds = [];
    for (const [id, entry] of Array.from(pending.entries())) {
      if (runId && entry.runId !== runId) continue;
      clearedIds.push(id);
      settleEntry(
        id,
        { allow: false, cleared: true, scope: 'once', rule: null, feedback: '' },
        { emitCleared: true, reason }
      );
    }
    return clearedIds;
  }

  function clearConversation(convId) {
    if (!convId) return [];
    sessionAllowByConv.delete(convId);
    const clearedIds = [];
    for (const [id, entry] of Array.from(pending.entries())) {
      if (entry.convId !== convId) continue;
      clearedIds.push(id);
      settleEntry(
        id,
        { allow: false, cleared: true, scope: 'once', rule: null, feedback: '' },
        { emitCleared: true, reason: 'conversation_closed' }
      );
    }
    return clearedIds;
  }

  function pendingCount(runId = null) {
    if (!runId) return pending.size;
    let n = 0;
    for (const entry of pending.values()) {
      if (entry.runId === runId) n++;
    }
    return n;
  }

  // Hunt 46: the asks still waiting, read-only, for a phone that was not connected when they were asked (it lost the
  // event). Only chat-card asks live here: a protected config write is asked in the native box and never listed.
  function listPending(convId = null) {
    const out = [];
    for (const entry of pending.values()) {
      if (entry.settled) continue;
      if (convId && entry.convId !== convId) continue;
      out.push({ id: entry.id, convId: entry.convId || null, tool: entry.toolName, summary: entry.summary || '', kind: 'permission' });
    }
    return out;
  }

  return {
    prompt,
    answer,
    listPending,
    clearRun,
    clearConversation,
    checkConversationAllow,
    getSessionRules,
    addSessionRule,
    pendingCount,
    _pending: pending,
  };
}

module.exports = { createPermissionGate, configWriteLines, nativeConfigConfirm, visibleWindow };
