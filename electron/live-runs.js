'use strict';
// Crash-proof replies: snapshots of replies still being written, kept by the main
// process in ~/.autobot/live-runs.json (atomic writes). The renderer's localStorage is
// flushed to disk lazily, so after a crash or force-quit it can miss the last seconds;
// a file written here survives a killed process. Each window owns its own entries.

const fs = require('fs');
const os = require('os');
const path = require('path');

const file = () => path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'live-runs.json');
let cache = null; // { [convId]: snapshot }

function load() {
  if (cache) return cache;
  try { const v = JSON.parse(fs.readFileSync(file(), 'utf8')); cache = v && typeof v === 'object' ? v : {}; } catch (_) { cache = {}; }
  return cache;
}

function save() {
  const f = file();
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (!Object.keys(cache).length) { try { fs.rmSync(f, { force: true }); } catch (_) {} return; }
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cache), { mode: 0o600 });
    fs.renameSync(tmp, f);
  } catch (_) {}
}

/** Replace one window's snapshots (entries: { convId: snapshot }). */
function put(windowId, entries) {
  const all = load();
  const wid = String(windowId || '');
  for (const [k, v] of Object.entries(all)) if (v && v.windowId === wid && !(entries && entries[k])) delete all[k];
  for (const [k, v] of Object.entries(entries || {})) {
    if (!v || typeof v !== 'object') continue;
    all[String(k)] = { ...v, windowId: wid };
  }
  save();
  return { ok: true };
}

function list() { return { ...load() }; }

/** Forget snapshots once their reply was saved into the chat (convId -> runId must match). */
function drop(pairs) {
  const all = load();
  for (const { convId, runId } of Array.isArray(pairs) ? pairs : []) {
    if (all[convId] && (!runId || all[convId].runId === runId)) delete all[convId];
  }
  save();
  return { ok: true };
}

function _reset() { cache = null; }

module.exports = { put, list, drop, _reset, file };
