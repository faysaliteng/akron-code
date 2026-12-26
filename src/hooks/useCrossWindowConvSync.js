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

/** Cheap fingerprint of a message list, so a copied-but-unchanged array is not taken for an edit. */
function msgSig(msgs) {
  const f = msgs[0];
  const l = msgs[msgs.length - 1];
  const len = (m) => (m && typeof m.content === 'string' ? m.content.length : 0);
  return [msgs.length, f && f.id, len(f), l && l.id, len(l), l && Array.isArray(l.tools) ? l.tools.length : 0].join('|');
}

/** How far along a copy of a conversation is: more messages, then the newest timestamp. */
function progressOf(c) {
  const msgs = Array.isArray(c && c.messages) ? c.messages : [];
  const last = msgs[msgs.length - 1];
  const lastLen = last && typeof last.content === 'string' ? last.content.length : 0;
  return [msgs.length, Number((c && (c.updatedAt || c.ts)) || 0), lastLen];
}

/**
 * A copy of a chat carries `_rev`: the time its messages were last edited in some window (stamped by
 * this hook). It decides first, so a rewind or delete in one window is not undone by another window's
 * longer list. With no revision on either copy, or equal ones, the old order applies (more messages...).
 */
export function newer(a, b) {
  const ra = Number(a && a._rev) || 0;
  const rb = Number(b && b._rev) || 0;
  if (ra && rb && ra !== rb) return ra > rb;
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
/**
 * Hunt 43: a tombstone drops only the copy it was made for. A chat changed or re-created after the
 * deletion (restored, undone, or written again under the same id) is newer than its tombstone and stays.
 */
export function deadByTombstone(c, tombstones) {
  const at = Number(tombstones && c && tombstones[c.id]) || 0;
  if (!at) return false;
  const last = Math.max(Number(c._rev) || 0, Number(c.updatedAt) || 0, Number(c.ts) || 0);
  return !(last > at);
}

export function mergeConvLists(local, remote, tombstones = {}, busyIds = new Set()) {
  if (!Array.isArray(remote)) return null;
  const byId = new Map(remote.filter((c) => c && c.id).map((c) => [c.id, c]));
  let changed = false;
  const out = [];
  const seen = new Set();
  for (const c of local || []) {
    if (!c || !c.id) continue;
    seen.add(c.id);
    if (deadByTombstone(c, tombstones) && !busyIds.has(c.id)) { changed = true; continue; }
    const r = byId.get(c.id);
    // A conversation streaming in this window is owned here; never replace it.
    if (r && !busyIds.has(c.id) && newer(r, c)) { out.push(r); changed = true; } else out.push(c);
  }
  const added = remote.filter((c) => c && c.id && !seen.has(c.id) && !deadByTombstone(c, tombstones));
  if (added.length) changed = true;
  return changed ? [...added, ...out] : null;
}

/** The last open tab whose chat still exists, or null. Pure. */
export function lastOpenTab(tabs, convs) {
  const ids = new Set((convs || []).map((c) => c && c.id));
  return [...(tabs || [])].reverse().find((id) => ids.has(id)) || null;
}

/**
 * The chat to open when the one on screen left the list, or undefined to leave things as they are. Only a chat
 * that WAS listed counts: at start the open chat can come back from the database later, and a new chat's id is
 * set together with the chat. Pure.
 */
export function activeAfterRemoval(hadIds, convs, activeId, openTabIds) {
  if (!activeId || !hadIds || !hadIds.has(activeId)) return undefined;
  if ((convs || []).some((c) => c && c.id === activeId)) return undefined;
  return lastOpenTab(openTabIds, convs);
}

/** A chat deleted in another window (or any other way) does not stay open here: what was typed into it went nowhere. */
export function useActiveChatRemoved({ convs, activeId, setActiveId, openTabIds }) {
  const had = useRef(null);
  useEffect(() => {
    const next = activeAfterRemoval(had.current, convs, activeId, openTabIds);
    had.current = new Set((convs || []).map((c) => c && c.id).filter(Boolean));
    if (next !== undefined) setActiveId((cur) => (cur === activeId ? next : cur));
  }, [convs, activeId]); // eslint-disable-line react-hooks/exhaustive-deps -- the tabs are read as they are then
}

/**
 * @param {Array} convs current conversations of this window
 * @param {Function} setConvs state setter
 * @param {Set<string>} [busyIds] conversations streaming in this window
 */
export function useCrossWindowConvSync(convs, setConvs, busyIds) {
  const prevIds = useRef(null);
  const prevMsgs = useRef(null); // id -> { ref, sig } of the messages last seen
  const adopted = useRef(new WeakSet()); // message arrays that came from another window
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

  // Stamp a revision on each chat whose messages were changed here (not merged in from another window).
  useEffect(() => {
    const list = Array.isArray(convs) ? convs : [];
    const seen = new Map();
    const edited = [];
    for (const c of list) {
      if (!c || !c.id || !Array.isArray(c.messages)) continue;
      const sig = msgSig(c.messages);
      const before = prevMsgs.current && prevMsgs.current.get(c.id);
      if (before && before.ref !== c.messages && before.sig !== sig && !adopted.current.has(c.messages)) edited.push(c.id);
      seen.set(c.id, { ref: c.messages, sig });
    }
    prevMsgs.current = seen;
    if (!edited.length) return;
    const now = Date.now();
    setConvs((cur) => cur.map((c) => (c && edited.includes(c.id) ? { ...c, _rev: Math.max(now, (Number(c._rev) || 0) + 1) } : c)));
  }, [convs, setConvs]);

  // Merge what another window saved.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key !== CONVS_KEY || !e.newValue) return;
      let remote = null;
      try { remote = JSON.parse(e.newValue); } catch (_) { return; }
      const tomb = readTombstones();
      setConvs((cur) => {
        const merged = mergeConvLists(cur, remote, tomb, busyRef.current);
        if (!merged) return cur;
        const had = new Set((cur || []).map((c) => c && c.messages));
        for (const c of merged) if (c && Array.isArray(c.messages) && !had.has(c.messages)) adopted.current.add(c.messages);
        return merged;
      });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [setConvs]);
}
