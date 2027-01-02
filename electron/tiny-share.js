'use strict';
// Item 11: send Akron Tiny's examples to akroncode.dev so a later training run
// (on rented GPU time, never on the website server) can learn from many users.
//
// Rules:
//   - A second switch, off by default: "Share my examples". Recording on this
//     computer (tiny-dataset.js) must be on too; sharing never records anything new.
//   - Only the records tiny-dataset already wrote, which had keys, emails, home
//     folders and phone numbers removed; the server redacts obvious keys again.
//   - Sent under the user's Akron account (device token), in batches of at most
//     200 records / 512 KB, at most every few hours, and never twice: a cursor per
//     file remembers how many lines went out.
//   - "Delete what I shared" removes everything this account sent and turns sharing off.
const fs = require('fs');
const path = require('path');
const ds = require('./tiny-dataset');

const BATCH = 200;
const BATCH_BYTES = 512 * 1024;
const MAX_BATCHES_PER_RUN = 10;
const EVERY_MS = 6 * 60 * 60 * 1000;

const file = () => path.join(ds.dir(), 'share.json');
function read() {
  try { const j = JSON.parse(fs.readFileSync(file(), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch (_) { return {}; }
}
function write(s) {
  fs.mkdirSync(ds.dir(), { recursive: true, mode: 0o700 });
  const tmp = file() + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file());
  return s;
}

function sampleFiles() {
  try { return fs.readdirSync(ds.dir()).filter((f) => /^samples-\d{4}-\d{2}\.jsonl$/.test(f)).sort(); } catch (_) { return []; }
}
function linesOf(name) {
  try { return fs.readFileSync(path.join(ds.dir(), name), 'utf8').split('\n').filter((l) => l.trim()); } catch (_) { return []; }
}

/** Records not sent yet, oldest first: [{ name, index, line }]. */
function pending(state = read()) {
  const cur = state.cursor || {};
  const out = [];
  for (const name of sampleFiles()) {
    const lines = linesOf(name);
    // Hunt 47: a file shorter than its cursor was cleared (or rewritten) since: it starts again at 0,
    // or every new example in it would wait behind the old count forever.
    let from = Number(cur[name]) || 0;
    if (from > lines.length) from = 0;
    for (let i = from; i < lines.length; i += 1) out.push({ name, index: i, line: lines[i] });
  }
  return out;
}

// Hunt 53: a sample recorded from a chat on a model served on this computer (tiny-dataset marks it
// `local: true`) never leaves this computer. The uploader steps over it (and moves the cursor on).
function isLocalSample(obj) { return Boolean(obj && obj.local === true); }
/**
 * What of a record is shared, or null. Requests only, which is what the router is trained on: a recap example holds the
 * reply as well, and a message sent into a running turn teaches it nothing. And only a request in the person's own
 * words (`own`, tiny-dataset.js): the text of a command can hold a file, an automation the event that started it. A record of
 * an older version does not say, so it stays here.
 */
function toShare(obj) {
  if (!obj || obj.kind !== 'turn' || obj.own !== true || isLocalSample(obj)) return null;
  const prompt = require('./user-words').plainWords(String(obj.prompt || ''));
  return prompt ? { ...obj, prompt } : null;
}
function shared(line) { try { return toShare(JSON.parse(line)); } catch (_) { return null; } }

function status() {
  const s = read();
  return {
    share: s.share === true,
    sharedTotal: Number(s.sharedTotal) || 0,
    serverStored: s.serverStored == null ? null : Number(s.serverStored),
    lastUploadAt: s.lastUploadAt || null,
    lastError: s.lastError || '',
    pending: s.share === true ? pending(s).filter((p) => shared(p.line)).length : 0,
  };
}

function setSharing(on) {
  const s = read();
  s.share = Boolean(on);
  // What is shared: the requests recorded on this computer, those already there included as far as they say that they
  // are the person's own words (toShare). The cursor makes sure each goes out once.
  write(s);
  return status();
}

// Merge only the fields this run changed into whatever is on disk now: settings or
// "Delete what I shared" may have changed the file while a request was in flight.
function patch(fields) {
  return write({ ...read(), ...fields });
}

let inflight = null;
/**
 * Send what is pending. deps.call(method, path, body) is license.authedCall (the
 * signed-in device's token); it throws with .status on HTTP errors.
 * One run at a time: a second call while one is going gets the same result, so the
 * same batch is never sent twice.
 */
function uploadNow(deps = {}) {
  if (inflight) return inflight;
  inflight = uploadRun(deps).finally(() => { inflight = null; });
  return inflight;
}

async function uploadRun(deps) {
  const s = read();
  if (s.share !== true) return { ok: false, skipped: 'sharing is off', ...status() };
  if (!ds.collecting()) return { ok: false, skipped: 'recording is off', ...status() };
  // Settings → Permissions & Privacy → Network & Privacy (and Local-only) can turn it off.
  if (typeof deps.allowed === 'function' && !deps.allowed()) {
    patch({ lastError: 'Turned off in Network & Privacy (or Local-only is on).' });
    return { ok: false, skipped: 'network off', ...status() };
  }
  if (typeof deps.call !== 'function' || (deps.signedIn && !deps.signedIn())) {
    patch({ lastError: 'Sign in to your Akron account to share.' });
    return { ok: false, error: 'not signed in', ...status() };
  }
  let sent = 0;
  let batches = 0;
  while (batches < MAX_BATCHES_PER_RUN) {
    const state = read();
    if (state.share !== true) break; // turned off while we were sending: stop
    const todo = pending(state);
    if (!todo.length) break;
    // Files whose cursor was past their end (pending() started them again at 0): their new cursor
    // replaces the stale one instead of losing to it in the Math.max below.
    const was = state.cursor || {};
    const restarted = new Set(todo.filter((p) => p.index < (Number(was[p.name]) || 0)).map((p) => p.name));
    const batch = [];
    let bytes = 0;
    const advance = {};
    for (const p of todo) {
      if (batch.length >= BATCH) break;
      const obj = shared(p.line);
      const size = Buffer.byteLength(p.line);
      if (obj && bytes + size > BATCH_BYTES && batch.length) break;
      if (obj && size <= 8192) { batch.push(obj); bytes += size; }
      advance[p.name] = p.index + 1; // unreadable or oversized lines are skipped, not retried forever
    }
    try {
      const r = batch.length ? await deps.call('POST', '/api/app/tiny/samples', { samples: batch }) : { accepted: 0 };
      const fresh = read(); // after the await: the file may have changed
      const cursor = { ...(fresh.cursor || {}) };
      for (const [name, v] of Object.entries(advance)) cursor[name] = restarted.has(name) ? v : Math.max(Number(cursor[name]) || 0, v);
      const accepted = Number(r.accepted) || 0;
      sent += accepted;
      patch({ cursor, sharedTotal: (Number(fresh.sharedTotal) || 0) + accepted, serverStored: r.stored == null ? fresh.serverStored : r.stored, lastUploadAt: new Date().toISOString(), lastError: r.full ? 'akroncode.dev has all it can keep from this account for now.' : '' });
      batches += 1;
      if (r.full) break;
    } catch (e) {
      const msg = e && e.status === 401 ? 'Signed out: sign in again to share.' : `Could not send (${(e && e.message) || 'network error'}). Akron tries again later.`;
      patch({ lastError: msg });
      return { ok: false, error: msg, sent, ...status() };
    }
  }
  return { ok: true, sent, ...status() };
}

/** Remove everything this account shared, and stop sharing. */
async function deleteShared(deps = {}) {
  if (typeof deps.call !== 'function') return { ok: false, error: 'not signed in', ...status() };
  const r = await deps.call('DELETE', '/api/app/tiny/samples');
  const s = read();
  // Nothing of this account is on the server any more: the panel says so (no "398 shared").
  // The cursor stays, so turning sharing on again sends only examples recorded after this.
  write({ ...s, share: false, serverStored: 0, sharedTotal: 0, lastUploadAt: null, lastError: '' });
  return { ok: true, deleted: Number(r && r.deleted) || 0, ...status() };
}

let timer = null;
/** Every few hours while the app runs, and once a few minutes after start. */
function startScheduler(deps, { firstMs = 3 * 60 * 1000, everyMs = EVERY_MS } = {}) {
  stopScheduler();
  const tick = () => { if (read().share === true) uploadNow(deps).catch(() => {}); };
  timer = setTimeout(function run() { tick(); timer = setTimeout(run, everyMs); if (timer.unref) timer.unref(); }, firstMs);
  if (timer.unref) timer.unref();
}
function stopScheduler() { if (timer) clearTimeout(timer); timer = null; }

module.exports = { BATCH, BATCH_BYTES, status, setSharing, pending, uploadNow, deleteShared, startScheduler, stopScheduler, isLocalSample };
