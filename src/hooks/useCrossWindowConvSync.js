import { useEffect, useRef } from 'react';

// Every Akron window keeps the whole conversation list in localStorage under
// one key and saves it on change, so with two windows open (split view, ⌘N)
// the last writer silently erased the other window's new messages. Each
// window now merges what another window saved, and deletions travel as
// tombstones so a chat deleted in one window does not come back from the
// other's next save.

const CONVS_KEY = 'autobot:convs';
const TOMBSTONES_KEY = 'autobot:convTombstones';
const TOMBSTONE_TTL_MS = 7 * 24 * 3600 * 1000;

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

export function readTombstones(now = Date.now()) {
  const t = readJson(TOMBSTONES_KEY, {});
  const out = {};
  for (const [id, at] of Object.entries(t && typeof t === 'object' ? t : {})) {
    if (now - Number(at) < TOMBSTONE_TTL_MS) out[id] = Number(at);
  }
  return out;
}

function addTombstones(ids) {
  if (!ids.length) return;
  const t = readTombstones();
  const now = Date.now();
  for (const id of ids) t[id] = now;
  try { localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(t)); } catch (_) {}
}

/** A chat restored from "Recently deleted" must not be dropped again by another window's merge. */
export function removeTombstones(ids) {
  const list = (Array.isArray(ids) ? ids : []).map(String);
  if (!list.length) return;
  const t = readTombstones();
  let changed = false;
  for (const id of list) { if (t[id]) { delete t[id]; changed = true; } }
  if (changed) { try { localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(t)); } catch (_) {} }
}

/** How far along a copy of a conversation is: more messages, then the newest timestamp. */
function progressOf(c) {
  const msgs = Array.isArray(c && c.messages) ? c.messages : [];
  const last = msgs[msgs.length - 1];
  const lastLen = last && typeof last.content === 'string' ? last.content.length : 0;
  return [msgs.length, Number((c && (c.updatedAt || c.ts)) || 0), lastLen];
}

function newer(a, b) {
  const pa = progressOf(a);
  const pb = progressOf(b);
  for (let i = 0; i < pa.length; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return false;
}

/**
 * Merge another window's saved list into ours. Keeps our order, takes the
 * further-along copy of each conversation, adds conversations only the other
 * window has, and drops tombstoned ones. Returns null when nothing changes.
 */
export function mergeConvLists(local, remote, tombstones = {}, busyIds = new Set()) {
  if (!Array.isArray(remote)) return null;
  const byId = new Map(remote.filter((c) => c && c.id).map((c) => [c.id, c]));
  let changed = false;
  const out = [];
  const seen = new Set();
  for (const c of local || []) {
    if (!c || !c.id) continue;
    seen.add(c.id);
    if (tombstones[c.id] && !busyIds.has(c.id)) { changed = true; continue; }
    const r = byId.get(c.id);
    // A conversation streaming in this window is owned here; never replace it.
    if (r && !busyIds.has(c.id) && newer(r, c)) { out.push(r); changed = true; } else out.push(c);
  }
  const added = remote.filter((c) => c && c.id && !seen.has(c.id) && !tombstones[c.id]);
  if (added.length) changed = true;
  return changed ? [...added, ...out] : null;
}

/**
 * @param {Array} convs current conversations of this window
 * @param {Function} setConvs state setter
 * @param {Set<string>} [busyIds] conversations streaming in this window
 */
export function useCrossWindowConvSync(convs, setConvs, busyIds) {
  const prevIds = useRef(null);
  const busyRef = useRef(busyIds || new Set());
  busyRef.current = busyIds || new Set();

  // Record deletions made in this window as tombstones.
  useEffect(() => {
    const ids = new Set((convs || []).map((c) => c && c.id).filter(Boolean));
    if (prevIds.current) {
      const removed = [...prevIds.current].filter((id) => !ids.has(id));
      if (removed.length) addTombstones(removed);
    }
    prevIds.current = ids;
  }, [convs]);

  // Merge what another window saved.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key !== CONVS_KEY || !e.newValue) return;
      let remote = null;
      try { remote = JSON.parse(e.newValue); } catch (_) { return; }
      const tomb = readTombstones();
      setConvs((cur) => mergeConvLists(cur, remote, tomb, busyRef.current) || cur);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [setConvs]);
}
