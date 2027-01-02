'use strict';
// Item 66: a teammate's check-in result lands in its own chat. A check-in is a read-only task in
// Akron's Automations (ipc-features-2.js syncCheckin); when it has run, the scheduler's "ran" event
// comes here (main.js). We apply any ```memory block in the reply (electron/teammate-memory.js),
// keep the result on the teammate (last check-in time and line), and put a message in the
// teammate's inbox (<teammate dir>/inbox.json). The window takes the inbox, adds the message to the
// teammate's chat and marks it unread (src/utils/teammateInbox.js); the inbox keeps the message
// when no window is open, so nothing is lost.

const fs = require('fs');
const path = require('path');

const INBOX_KEEP = 20;
const MAX_TEXT = 4000;

function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, p);
}

const inboxPath = (t) => path.join(t.dir, 'inbox.json');
function readInbox(t) { try { const v = JSON.parse(fs.readFileSync(inboxPath(t), 'utf8')); return Array.isArray(v) ? v : []; } catch (_) { return []; } }

/** The first line worth showing in a list: no markdown marks, at most 160 characters. */
function resultLine(text) {
  const lines = String(text || '').split('\n').map((l) => l.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, '').replace(/[*_`]+/g, '').trim()).filter(Boolean);
  const first = lines.find((l) => !/^check-?in\b[^a-z]*$/i.test(l)) || lines[0] || '';
  return first.length > 160 ? `${first.slice(0, 159)}…` : first;
}

function teammateForTask(taskId) {
  if (!taskId) return null;
  let list = [];
  try { list = require('./teammates').list(); } catch (_) { return null; }
  return list.find((t) => t.automationId && t.automationId === taskId) || null;
}

/**
 * Route one finished check-in to its teammate. `result` is the scheduler's run result
 * ({ ok, output, error, at, completedAt, convId, skippedByAttentionGate }).
 * Returns the inbox entry, or null when the task is not a teammate's check-in.
 */
function route(taskId, result = {}) {
  const t = teammateForTask(taskId);
  if (!t) return null;
  const r = result && typeof result === 'object' ? result : {};
  const ok = r.ok !== false;
  const raw = ok ? String(r.output || '').trim() : `The check-in did not finish: ${String(r.error || 'unknown error').slice(0, 500)}`;
  let text = raw;
  let memoryLine = '';
  if (ok) {
    try {
      const m = require('./teammate-memory').applyReply(t.id, raw, { source: 'checkin' });
      text = m.clean;
      memoryLine = m.line;
    } catch (_) {}
  }
  if (!text) text = r.skippedByAttentionGate ? 'Nothing needed a look this time.' : '(The check-in ended without a reply.)';
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n…(the rest is in Automations)`;
  const at = Number(r.completedAt) || Number(r.at) || Date.now();
  const line = resultLine(text);
  const entry = {
    id: `ci-${at.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    kind: 'checkin',
    at,
    ok,
    text,
    line,
    memoryLine,
    automationId: String(taskId),
    runConvId: String(r.convId || ''),
  };
  try { require('./teammates').recordCheckin(t.id, { at, ok, line, runConvId: entry.runConvId }); } catch (_) {}
  try { writeAtomic(inboxPath(t), JSON.stringify([...readInbox(t), entry].slice(-INBOX_KEEP), null, 2)); } catch (_) {}
  try { require('./teammate-events').emit(t.id, { kind: 'checkin', name: t.name, ok, line }); } catch (_) {}
  return entry;
}

/** The scheduler's event stream (main.js): only finished runs of a teammate's check-in matter. */
function onSchedulerEvent(evt) {
  if (!evt || evt.type !== 'ran' || !evt.taskId) return null;
  try { return route(evt.taskId, evt.result || {}); } catch (_) { return null; }
}

/**
 * The prompt a teammate's check-in runs with: its instructions and memory as they are now (the
 * automation's stored prompt is a copy from when the check-in was set up). '' for other tasks.
 */
function freshPrompt(task) {
  const t = teammateForTask(task && task.id);
  if (!t) return '';
  const T = require('./teammates');
  return `${T.directiveFor(t)}\n\n${T.checkinPrompt(t)}`;
}

/** The window takes the waiting messages; they leave the inbox. */
function takeInbox(id) {
  const t = require('./teammates').get(String(id || ''));
  if (!t) return [];
  const items = readInbox(t);
  if (items.length) { try { writeAtomic(inboxPath(t), '[]'); } catch (_) {} }
  return items;
}

module.exports = { route, onSchedulerEvent, takeInbox, freshPrompt, resultLine, teammateForTask, INBOX_KEEP };
