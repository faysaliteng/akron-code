'use strict';
// Item 66 (owner, 4 Dec 00:07: "do we have the Agent like orca have?"): the work a teammate owes you.
// Akron's own design, see docs/teardown/orca/09-bots-site-and-docs.md §4 for the gap list it answers.
//
// Each teammate keeps, in its own folder (<AUTOBOT_HOME>/teammates/<id>/):
//   work.json      numbered items: { next, items: [{ n, title, doneMeans, status, waitingOn, question,
//                  links, comments, workers, createdAt, updatedAt, closedAt }] }
//   activity.jsonl one line per event (item added or moved, asked you, answered, worker started or
//                  finished, linked, commented), newest last
//
// Statuses: needs-you (a question waits on you), in-progress, planned, waiting (on CI, a review, a
// deploy: with the reason), done. A question holds its item under "needs you" until it is answered;
// the answer goes back to the teammate's home chat as a message from you.
//
// Everything here is plain files the user can read. Nothing in it is ever an instruction to Akron:
// titles, comments and answers are shown and passed on as text.

const fs = require('fs');
const path = require('path');

const STATUSES = Object.freeze(['needs-you', 'in-progress', 'planned', 'waiting', 'done']);
const LINK_KINDS = Object.freeze(['branch', 'pr', 'worker', 'file', 'url', 'test']);
const MAX_ITEMS = 400;          // older closed items are dropped first
const MAX_ACTIVITY_BYTES = 512 * 1024;
const MAX_TITLE = 160;
const MAX_TEXT = 2000;
const MAX_OPTION = 60;

function teammatesRoot() {
  const h = process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(require('os').homedir(), '.autobot');
  return path.join(h, 'teammates');
}
function safeId(id) { return /^[a-z0-9-]{6,64}$/.test(String(id || '')); }
function dirOf(id) { return path.join(teammatesRoot(), String(id)); }
function exists(id) {
  if (!safeId(id)) return false;
  try { const m = JSON.parse(fs.readFileSync(path.join(dirOf(id), 'teammate.json'), 'utf8')); return Boolean(m && m.id === id && !m.removed); } catch (_) { return false; }
}

function clean(s, max) { return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max); }
function cleanBlock(s, max) { return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\r\n?/g, '\n').trim().slice(0, max); }

function writeAtomic(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, p);
}

function readWork(id) {
  try {
    const w = JSON.parse(fs.readFileSync(path.join(dirOf(id), 'work.json'), 'utf8'));
    if (w && Array.isArray(w.items) && Number.isInteger(w.next)) return w;
  } catch (_) {}
  return { next: 1, items: [] };
}

function saveWork(id, w) {
  // Keep the file bounded: drop the oldest closed items first, never an open one.
  if (w.items.length > MAX_ITEMS) {
    const closed = w.items.filter((i) => i.status === 'done').sort((a, b) => (a.closedAt || 0) - (b.closedAt || 0));
    const drop = new Set(closed.slice(0, w.items.length - MAX_ITEMS).map((i) => i.n));
    w.items = w.items.filter((i) => !drop.has(i.n));
  }
  writeAtomic(path.join(dirOf(id), 'work.json'), JSON.stringify(w, null, 2));
}

function log(id, ev) {
  const p = path.join(dirOf(id), 'activity.jsonl');
  const line = JSON.stringify({ t: Date.now(), ...ev }) + '\n';
  try {
    let size = 0;
    try { size = fs.statSync(p).size; } catch (_) {}
    if (size > MAX_ACTIVITY_BYTES) {
      // Keep the newest half.
      const all = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean);
      writeAtomic(p, all.slice(Math.floor(all.length / 2)).join('\n') + '\n');
    }
    fs.appendFileSync(p, line);
  } catch (_) {}
}

function activity(id, { n = null, limit = 200 } = {}) {
  if (!exists(id)) return [];
  let lines = [];
  try { lines = fs.readFileSync(path.join(dirOf(id), 'activity.jsonl'), 'utf8').split('\n').filter(Boolean); } catch (_) { return []; }
  const out = [];
  for (const l of lines) { try { const e = JSON.parse(l); if (n == null || e.n === n) out.push(e); } catch (_) {} }
  return out.slice(-Math.max(1, Math.min(2000, Number(limit) || 200)));
}

function find(w, n) { const k = Number(n); return w.items.find((i) => i.n === k) || null; }
function fail(error) { return { ok: false, error }; }

function withItem(id, n, fn) {
  if (!exists(id)) return fail('No such teammate.');
  const w = readWork(id);
  const it = find(w, n);
  if (!it) return fail(`There is no item #${Number(n) || n}.`);
  const r = fn(it, w);
  if (r && r.ok === false) return r;
  it.updatedAt = Date.now();
  saveWork(id, w);
  return { ok: true, item: it, ...(r && typeof r === 'object' ? r : {}) };
}

/** Add an item the teammate owes you. */
function addItem(id, { title, doneMeans = '', status = 'planned', by = 'teammate' } = {}) {
  if (!exists(id)) return fail('No such teammate.');
  const t = clean(title, MAX_TITLE);
  if (!t) return fail('An item needs a title.');
  const st = STATUSES.includes(status) && status !== 'needs-you' ? status : 'planned';
  const w = readWork(id);
  const now = Date.now();
  const it = { n: w.next, title: t, doneMeans: clean(doneMeans, 300), status: st, waitingOn: '', question: null, links: [], comments: [], workers: [], by: by === 'you' ? 'you' : 'teammate', createdAt: now, updatedAt: now, closedAt: st === 'done' ? now : 0 };
  w.next += 1;
  w.items.push(it);
  saveWork(id, w);
  log(id, { kind: 'added', n: it.n, text: it.title, by: it.by });
  return { ok: true, item: it };
}

/** Move an item: in-progress, planned, waiting (with the reason) or done. */
function moveItem(id, n, status, { reason = '' } = {}) {
  if (!STATUSES.includes(status)) return fail(`Unknown status. Use one of: ${STATUSES.join(', ')}.`);
  if (status === 'needs-you') return fail('Ask a question (teammate_ask) to put an item under "needs you".');
  return withItem(id, n, (it) => {
    if (it.question && !it.question.answeredAt && status !== 'done') return fail(`#${it.n} waits on your answer; it moves when you answer.`);
    if (status === 'waiting' && !clean(reason, 200)) return fail('Say what the item waits on (CI, a review, a deploy…).');
    const from = it.status;
    // Already there: nothing changes and the activity gets no "In progress → In progress" line
    // (hand test 4 Dec, F9: an answer moves the item back, then the teammate moved it again).
    if (from === status && (status !== 'waiting' || clean(reason, 200) === it.waitingOn)) return { from, unchanged: true };
    it.status = status;
    it.waitingOn = status === 'waiting' ? clean(reason, 200) : '';
    it.closedAt = status === 'done' ? Date.now() : 0;
    if (status === 'done' && it.question && !it.question.answeredAt) it.question = { ...it.question, withdrawnAt: Date.now() };
    log(id, { kind: 'moved', n: it.n, from, to: status, text: it.waitingOn || '' });
    return { from };
  });
}

/** Ask the user something about an item; it waits under "needs you" until answered. */
function ask(id, n, { question, options = [] } = {}) {
  const q = clean(question, 400);
  if (!q) return fail('Write the question.');
  const opts = (Array.isArray(options) ? options : []).map((o) => clean(typeof o === 'object' && o ? o.label : o, MAX_OPTION)).filter(Boolean);
  const uniq = [...new Set(opts)].slice(0, 4);
  if (uniq.length === 1) return fail('Give two to four answers to choose from, or none for a free answer.');
  return withItem(id, n, (it) => {
    if (it.status === 'done') return fail(`#${it.n} is done; open a new item instead.`);
    it.question = { text: q, options: uniq, askedAt: Date.now(), answeredAt: 0, answer: '', statusBefore: it.status };
    it.status = 'needs-you';
    log(id, { kind: 'asked', n: it.n, text: q, options: uniq });
  });
}

/**
 * The user's answer. Returns the message to send to the teammate's home chat, so the teammate
 * continues from it (the answer is the user's words, passed on as they are).
 */
function answer(id, n, text) {
  const a = cleanBlock(text, MAX_TEXT);
  if (!a) return fail('Write an answer or pick one.');
  return withItem(id, n, (it) => {
    if (!it.question || it.question.answeredAt) return fail(`#${it.n} has no open question.`);
    it.question = { ...it.question, answer: a, answeredAt: Date.now() };
    it.status = it.question.statusBefore && it.question.statusBefore !== 'needs-you' && it.question.statusBefore !== 'done' ? it.question.statusBefore : 'in-progress';
    if (it.status === 'planned') it.status = 'in-progress';
    log(id, { kind: 'answered', n: it.n, text: a, by: 'you' });
    return { message: `About #${it.n} (${it.title}), you asked: "${it.question.text}"\nMy answer: ${a}` };
  });
}

/** A comment on an item, from you or the teammate. */
function comment(id, n, { text, who = 'teammate' } = {}) {
  const c = cleanBlock(text, MAX_TEXT);
  if (!c) return fail('The comment is empty.');
  return withItem(id, n, (it) => {
    it.comments = [...(it.comments || []), { t: Date.now(), who: who === 'you' ? 'you' : 'teammate', text: c }].slice(-100);
    log(id, { kind: 'comment', n: it.n, text: c.slice(0, 200), by: who === 'you' ? 'you' : 'teammate' });
  });
}

/** Link a branch, PR, worker chat, file, URL or test result to an item. */
function link(id, n, { kind, label = '', ref = '' } = {}) {
  if (!LINK_KINDS.includes(kind)) return fail(`Unknown link kind. Use one of: ${LINK_KINDS.join(', ')}.`);
  const r = clean(ref, 500);
  if (!r) return fail('A link needs a ref (branch name, PR URL, path…).');
  if ((kind === 'pr' || kind === 'url') && !/^https:\/\//i.test(r)) return fail('PR and URL links must start with https://');
  return withItem(id, n, (it) => {
    const l = { kind, label: clean(label, 120) || r.slice(0, 120), ref: r, t: Date.now() };
    // The same link again (a worker links its branch, then the teammate does too): no second line (F10).
    if ((it.links || []).some((x) => x.kind === l.kind && x.ref === l.ref && x.label === l.label)) return { unchanged: true };
    it.links = [...(it.links || []).filter((x) => !(x.kind === l.kind && x.ref === l.ref)), l].slice(-40);
    log(id, { kind: 'linked', n: it.n, text: `${kind}: ${l.label}` });
  });
}

/** Record a worker that works on an item (state: running, done, failed, stopped). */
function workerUpdate(id, n, { workerId, state, branch = '', cwd = '', convId = '', summary = '', ms = 0 } = {}) {
  const wid = clean(workerId, 64);
  if (!/^[a-z0-9-]{4,64}$/i.test(wid)) return fail('Bad worker id.');
  if (!['running', 'done', 'failed', 'stopped'].includes(state)) return fail('Bad worker state.');
  return withItem(id, n, (it) => {
    const list = Array.isArray(it.workers) ? it.workers : [];
    const prev = list.find((x) => x.id === wid);
    const next = { ...(prev || { id: wid, startedAt: Date.now() }), state, ...(branch ? { branch: clean(branch, 200) } : {}), ...(cwd ? { cwd: String(cwd).slice(0, 1000) } : {}), ...(convId ? { convId: clean(convId, 80) } : {}), ...(summary ? { summary: cleanBlock(summary, 1200) } : {}), ...(ms ? { ms: Math.max(0, Math.round(Number(ms) || 0)) } : {}), ...(state !== 'running' ? { endedAt: Date.now() } : {}) };
    it.workers = [...list.filter((x) => x.id !== wid), next].slice(-20);
    if (state === 'running' && it.status === 'planned') it.status = 'in-progress';
    if (!prev && state === 'running') log(id, { kind: 'worker-started', n: it.n, text: next.branch || wid, worker: wid });
    else if (state !== 'running') log(id, { kind: `worker-${state}`, n: it.n, text: (summary || next.branch || wid).slice(0, 200), worker: wid, ms: next.ms || 0 });
    return { worker: next };
  });
}

/**
 * At app start nothing runs yet, so a worker still marked running was cut off when Akron closed or crashed. Its end
 * was never recorded: it counted as running for good, and after three of them the teammate could start no worker
 * any more ("3 workers are already running for you"; hunt 61). Returns how many were marked stopped.
 */
function stopLeftoverWorkers() {
  let ids = [];
  try { ids = fs.readdirSync(teammatesRoot()).filter(exists); } catch (_) { return 0; }
  let n = 0;
  for (const id of ids) {
    for (const it of readWork(id).items) {
      for (const w of Array.isArray(it.workers) ? it.workers : []) {
        if (w && w.state === 'running' && workerUpdate(id, it.n, { workerId: w.id, state: 'stopped', branch: w.branch || '' }).ok) n += 1;
      }
    }
  }
  return n;
}

/** Log how long a turn of the teammate worked (shown as an activity line). */
function worked(id, { ms, convId = '' } = {}) {
  if (!exists(id)) return fail('No such teammate.');
  const v = Math.max(0, Math.round(Number(ms) || 0));
  if (v < 1000) return { ok: true, skipped: true };
  log(id, { kind: 'worked', ms: v, convId: clean(convId, 80) });
  return { ok: true };
}

function listItems(id, { includeDone = true } = {}) {
  if (!exists(id)) return [];
  const w = readWork(id);
  return w.items.filter((i) => includeDone || i.status !== 'done').sort((a, b) => b.n - a.n);
}

function getItem(id, n) { if (!exists(id)) return null; return find(readWork(id), n); }

/** Counts and the last activity line, for the sidebar row and the panel header. */
function summary(id) {
  const base = { needsYou: 0, inProgress: 0, planned: 0, waiting: 0, done: 0, working: 0, open: 0, lastText: '', lastAt: 0 };
  if (!exists(id)) return base;
  const w = readWork(id);
  for (const it of w.items) {
    if (it.status === 'needs-you') base.needsYou += 1;
    else if (it.status === 'in-progress') base.inProgress += 1;
    else if (it.status === 'planned') base.planned += 1;
    else if (it.status === 'waiting') base.waiting += 1;
    else if (it.status === 'done') base.done += 1;
    for (const wk of it.workers || []) if (wk.state === 'running') base.working += 1;
  }
  base.open = w.items.length - base.done;
  const last = activity(id, { limit: 1 })[0];
  if (last) { base.lastText = describe(last); base.lastAt = last.t; }
  return base;
}

function fmtMs(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

const STATUS_LABEL = Object.freeze({ 'needs-you': 'Needs you', 'in-progress': 'In progress', planned: 'Planned', waiting: 'Waiting', done: 'Done' });

/** One plain line for an activity event (the chat's activity lines and the sidebar use it). */
function describe(e) {
  if (!e || typeof e !== 'object') return '';
  const n = e.n != null ? `#${e.n}` : '';
  switch (e.kind) {
    case 'added': return `Added ${n}: ${e.text || ''}`;
    case 'moved': return `${n} → ${STATUS_LABEL[e.to] || e.to}${e.text ? ` (${e.text})` : ''}`;
    case 'asked': return `Asked you about ${n}: ${e.text || ''}`;
    case 'answered': return `You answered ${n}: ${String(e.text || '').slice(0, 80)}`;
    case 'comment': return `${e.by === 'you' ? 'You commented' : 'Commented'} on ${n}: ${String(e.text || '').slice(0, 80)}`;
    case 'linked': return `Linked to ${n}: ${e.text || ''}`;
    case 'worker-started': return `Worker started on ${n}${e.text ? ` (${e.text})` : ''}`;
    case 'worker-done': return `Worker finished ${n}${e.ms ? ` in ${fmtMs(e.ms)}` : ''}`;
    case 'worker-failed': return `Worker on ${n} stopped with a problem`;
    case 'worker-stopped': return `Worker on ${n} was stopped`;
    case 'worked': return `Worked for ${fmtMs(e.ms)}`;
    default: return String(e.text || e.kind || '');
  }
}

/** What the teammate sees about its open work at the start of a turn (short). */
function briefFor(id, { max = 12 } = {}) {
  const open = listItems(id, { includeDone: false }).sort((a, b) => a.n - b.n).slice(0, max);
  if (!open.length) return '';
  const rows = open.map((i) => {
    const q = i.status === 'needs-you' && i.question ? ` — asked: "${i.question.text}"` : '';
    const wt = i.status === 'waiting' && i.waitingOn ? ` — waiting on ${i.waitingOn}` : '';
    const wk = (i.workers || []).filter((x) => x.state === 'running').length;
    return `#${i.n} [${STATUS_LABEL[i.status]}] ${i.title}${q}${wt}${wk ? ` — ${wk} worker${wk > 1 ? 's' : ''} running` : ''}`;
  });
  return `Your open items:\n${rows.join('\n')}`;
}

module.exports = {
  STATUSES, STATUS_LABEL, LINK_KINDS,
  addItem, moveItem, ask, answer, comment, link, workerUpdate, stopLeftoverWorkers, worked,
  listItems, getItem, activity, summary, describe, briefFor, fmtMs,
};
