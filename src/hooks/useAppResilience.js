import { useEffect, useRef } from 'react';
import { saveConvsJSON } from '../utils/appHelpers.jsx';
import { convSignature, changedConvs, unsavedChats } from '../utils/convStore.js';
import { useCrossWindowConvSync } from './useCrossWindowConvSync.js';

/**
 * Hunt 53 item 5: the live state a re-attached run starts from. The main process keeps no replay
 * buffer of a run, but the crash snapshot (usePersistLiveRuns, written every second and on
 * unload) holds the text and tool cards so far; a reload mid-turn used to restart the run empty,
 * so the earlier text and cards were lost and later toolResult events matched nothing. Pure.
 */
export function seedLiveFromSnapshot(snap, runId) {
  const empty = { content: '', tools: [], model: '', segments: [] };
  if (!snap || !runId || snap.runId !== runId || !snap.live || typeof snap.live !== 'object') return empty;
  const l = snap.live;
  const content = String(l.content || '');
  const tools = (Array.isArray(l.tools) ? l.tools : []).filter((t) => t && t.id).map((t) => ({ ...t }));
  const segments = [];
  // The snapshot keeps no interleaving: the cards come first, then the text, which the next
  // delta extends (the live view draws a run without segments the same way).
  if (tools.length) segments.push({ type: 'tools', ids: tools.map((t) => t.id) });
  if (content) segments.push({ type: 'text', text: content });
  return { content, tools, model: String(l.model || ''), segments };
}

// A window reload (Cmd+R, View > Reload) wipes the renderer's run state while
// the main process keeps working; without this the reply was dropped and the
// queue started a second run on the same chat. Re-attach to runs still going,
// seeded with what the snapshot holds of the reply so far (item 5).
export function useReattachRuns({ startSessionRun, runsByConvRef }) {
  useEffect(() => {
    const api = window.autobot;
    if (!api || typeof api.activeRuns !== 'function') return;
    const snapshots = typeof api.liveRunsList === 'function'
      ? Promise.resolve().then(() => api.liveRunsList()).catch(() => readLiveRuns())
      : Promise.resolve(readLiveRuns());
    Promise.all([api.activeRuns(), snapshots]).then(([list, saved]) => {
      const snaps = saved && typeof saved === 'object' ? saved : {};
      for (const r of Array.isArray(list) ? list : []) {
        if (!r || !r.runId || !r.convId) continue;
        if (r.mine === false) continue; // started in another window: that window shows it
        const cur = runsByConvRef.current && runsByConvRef.current[r.convId];
        if (cur && cur.runId === r.runId) continue;
        startSessionRun(r.convId, r.runId, seedLiveFromSnapshot(snaps[r.convId], r.runId));
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per window load
  }, []);
}

// Chats are one localStorage entry: save in full, else a trimmed copy, and tell
// the user once instead of failing silently (see saveConvsJSON).
export function usePersistConvs(convs, setNotice, setConvs, streamingConvIds) {
  const warnedRef = useRef('');
  // Chats Akron's database holds (src/utils/convStore.js): only these may be cut to a stub here.
  const confirmedRef = useRef(new Set());
  const savedSigRef = useRef(null);
  // Other windows (split view, ⌘N) save the same list; merge theirs in.
  useCrossWindowConvSync(convs, setConvs || (() => {}), streamingConvIds);
  // What the database already has: every chat listed there counts as saved, and this window's chats
  // start from their current state (the first launch's migration and earlier saves put them there).
  useEffect(() => {
    const api = window.autobot || {};
    savedSigRef.current = new Map((Array.isArray(convs) ? convs : []).filter((c) => c && c.id).map((c) => [c.id, convSignature(c)]));
    if (typeof api.dbListConvs !== 'function') return;
    api.dbListConvs({ limit: 1000 }).then(async (rows) => {
      if (!Array.isArray(rows)) return;
      for (const r of rows) if (r && r.id) confirmedRef.current.add(String(r.id));
      if (typeof api.dbListTrash !== 'function') return;
      const trash = await api.dbListTrash(); if (!Array.isArray(trash)) return;
      for (const c of unsavedChats(Array.isArray(convs) ? convs : [], rows, trash)) {
        const has = confirmedRef.current.has(String(c.id)) ? await api.dbGetConv(c.id) : null;
        if (has && Array.isArray(has.messages) && has.messages.length >= c.messages.length) continue;
        const r = await api.dbUpsertConv(c); if (r && r.ok !== false && !r.kept) confirmedRef.current.add(c.id);
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per window
  }, []);
  // Every chat that changes goes to the database, not only the open one (a chat finishing in the
  // background was saved nowhere but here). Streaming chats are written once they finish.
  useEffect(() => {
    const api = window.autobot || {};
    if (typeof api.dbUpsertConv !== 'function' || !savedSigRef.current) return undefined;
    const t = setTimeout(() => {
      const busy = streamingConvIds instanceof Set ? streamingConvIds : new Set();
      for (const c of changedConvs(convs, savedSigRef.current, busy)) {
        const sig = convSignature(c);
        savedSigRef.current.set(c.id, sig);
        api.dbUpsertConv(c).then((r) => {
          if (!r || r.ok === false || r.kept) savedSigRef.current.delete(c.id); else confirmedRef.current.add(c.id);
        }).catch(() => { savedSigRef.current.delete(c.id); });
      }
    }, 1500);
    return () => clearTimeout(t);
  }, [convs, streamingConvIds]);
  useEffect(() => {
    const r = saveConvsJSON('autobot:convs', convs, { confirmed: confirmedRef.current });
    const state = !r.ok ? 'failed' : (r.slimmed ? 'slimmed' : (r.compacted ? 'compacted' : ''));
    if (state && warnedRef.current !== state) {
      warnedRef.current = state;
      setNotice(state === 'failed'
        ? 'Chats could not be saved: app storage is full. Delete or export large chats to keep new messages.'
        : state === 'slimmed'
          ? 'Storage is full: your older chats are kept in Akron\'s database and load in full when you open them.'
          : 'Storage is nearly full: large images and outputs in older messages were trimmed so your chats keep saving.');
    } else if (!state) warnedRef.current = '';
  }, [convs, setNotice]);
}

// ---- Crash-proof replies -------------------------------------------------------
// A reply being written lives only in renderer memory until it finishes. Keep a
// throttled snapshot of every in-flight reply so that, after Akron is quit,
// crashes or the Mac restarts mid-turn, the next start saves what was written so
// far as an "interrupted" message (with Retry) instead of silently dropping it.
const LIVE_KEY = 'autobot:liveRuns';
const WINDOW_ID = Math.random().toString(36).slice(2, 10);
const MAX_TEXT = 200000;
const MAX_RESULT = 2000;

function readLiveRuns() {
  try { const v = JSON.parse(localStorage.getItem(LIVE_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (_) { return {}; }
}
function writeLiveRuns(v) {
  try {
    if (!v || !Object.keys(v).length) localStorage.removeItem(LIVE_KEY);
    else localStorage.setItem(LIVE_KEY, JSON.stringify(v));
  } catch (_) {}
}

/** Compact, storable copy of one running reply (pure; exported for tests). */
export function snapshotRun(run, windowId = WINDOW_ID) {
  if (!run || !run.active || !run.runId) return null;
  const l = run.live || {};
  if (!l.content && !(l.tools && l.tools.length)) return null;
  return {
    windowId,
    runId: run.runId,
    startedAt: run.startedAt || 0,
    savedAt: Date.now(),
    live: {
      content: String(l.content || '').slice(-MAX_TEXT),
      model: l.model || '',
      tools: (l.tools || []).slice(-60).map((t) => ({ ...t, result: typeof t.result === 'string' ? t.result.slice(0, MAX_RESULT) : t.result, input: t.input && JSON.stringify(t.input).length > 4000 ? undefined : t.input })),
    },
  };
}

/**
 * Messages to add for replies that were cut off (pure; exported for tests).
 * saved: { convId: snapshot }, aliveRunIds: Set of runs the main process still runs.
 */
export function interruptedReplies(saved, aliveRunIds, convs, buildMessage) {
  const out = [];
  for (const [convId, snap] of Object.entries(saved || {})) {
    if (!snap || !snap.runId || aliveRunIds.has(snap.runId)) continue;
    const conv = (convs || []).find((c) => c.id === convId);
    if (!conv) continue;
    if ((conv.messages || []).some((m) => m && m.recoveredRunId === snap.runId)) continue;
    const msg = buildMessage({ ...snap, active: true, subAgents: [] }, 'Akron was closed or restarted while this reply was being written. What it wrote so far is kept above; press Retry to run it again.');
    // No segments were saved, so the message renders from its content (the text written so far + the note).
    if (msg) out.push({ convId, runId: snap.runId, msg: { ...msg, content: String(msg.content || '').replace('⚠️ **This reply failed:**', '⏸ **Interrupted:**'), segments: undefined, interrupted: true, recoveredRunId: snap.runId, ts: snap.savedAt || msg.ts, ...(snap.savedAt ? { completedAt: snap.savedAt, durationMs: snap.startedAt ? Math.max(0, snap.savedAt - snap.startedAt) : 0 } : {}) } });
  }
  return out;
}

const liveApi = () => (typeof window !== 'undefined' && window.autobot && typeof window.autobot.liveRunsPut === 'function' ? window.autobot : null);

function putMine(mine) {
  const api = liveApi();
  if (api) { api.liveRunsPut(WINDOW_ID, mine).catch(() => {}); return; }
  const all = readLiveRuns();
  for (const [k, v] of Object.entries(all)) if (v && v.windowId === WINDOW_ID && !mine[k]) delete all[k];
  writeLiveRuns({ ...all, ...mine });
}

/** "Keep computer awake" (a chat's menu) follows the chat's run, also while another chat is on screen (pure; exported for tests). */
export function awakeSteps(before, now, wants) {
  return [...before.filter((id) => !now.includes(id)).map((id) => [id, false]), ...now.filter((id) => !before.includes(id) && wants(id)).map((id) => [id, true])];
}

export function usePersistLiveRuns(runsByConv) {
  const awakeRef = useRef([]);
  const runningIds = Object.keys(runsByConv || {}).filter((id) => runsByConv[id] && runsByConv[id].active).sort();
  useEffect(() => {
    const api = window.autobot;
    const steps = awakeSteps(awakeRef.current, runningIds, (id) => { try { return localStorage.getItem('autobot:keepAwake:' + id) === '1'; } catch (_) { return false; } });
    awakeRef.current = runningIds;
    if (api && api.keepAwakeFor) for (const [id, on] of steps) api.keepAwakeFor(id, on).catch(() => {});
  }, [runningIds.join('\n')]); // eslint-disable-line react-hooks/exhaustive-deps
  const timerRef = useRef(null);
  const latestRef = useRef(runsByConv);
  latestRef.current = runsByConv;
  const flush = () => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    const mine = {};
    for (const [convId, run] of Object.entries(latestRef.current || {})) {
      const snap = snapshotRun(run);
      if (snap) mine[convId] = snap;
    }
    putMine(mine);
  };
  useEffect(() => {
    const anyRunning = Object.values(runsByConv || {}).some((r) => r && r.active);
    if (!anyRunning) { flush(); return undefined; }
    if (!timerRef.current) timerRef.current = setTimeout(flush, 1000);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runsByConv]);
  useEffect(() => {
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/**
 * Chats the database has but this window's saved list lost (localStorage is flushed
 * lazily, so a crash can drop the newest chat): only ones created after the newest
 * local chat, in the last two days, so a chat deleted long ago never comes back. Pure.
 */
export function chatsToRestore(dbRows, localConvs, now = Date.now()) {
  const local = Array.isArray(localConvs) ? localConvs : [];
  const ids = new Set(local.map((c) => c && c.id));
  const newest = local.reduce((m, c) => Math.max(m, Number(c && (c.createdAt || c.created_at)) || 0), 0);
  return (Array.isArray(dbRows) ? dbRows : []).filter((r) => r && r.id && !ids.has(r.id) && !r.archived
    && Number(r.created_at) > newest && now - Number(r.created_at) < 2 * 86400000);
}

export function useRecoverInterruptedRuns({ setConvs, buildMessage, convsRef, setActiveId }) {
  useEffect(() => {
    const api = window.autobot || {};
    (async () => {
      let saved = {};
      try { saved = typeof api.liveRunsList === 'function' ? (await api.liveRunsList()) || {} : readLiveRuns(); } catch (_) { saved = readLiveRuns(); }
      let restored = [];
      try {
        if (typeof api.dbListConvs === 'function' && typeof api.dbGetConv === 'function') {
          const rows = await api.dbListConvs({ limit: 60 });
          const want = chatsToRestore(rows, convsRef && convsRef.current);
          for (const r of want) { const c = await api.dbGetConv(r.id).catch(() => null); if (c && c.id && Array.isArray(c.messages)) restored.push(c); }
        }
      } catch (_) { restored = []; }
      if (!Object.keys(saved).length && !restored.length) return;
      let aliveIds = new Set();
      try { const list = typeof api.activeRuns === 'function' ? await api.activeRuns() : []; aliveIds = new Set((Array.isArray(list) ? list : []).map((r) => r && r.runId).filter(Boolean)); } catch (_) {}
      let recovered = [];
      setConvs((cs0) => {
        const have = new Set(cs0.map((c) => c.id));
        const cs = [...restored.filter((c) => !have.has(c.id)), ...cs0];
        recovered = interruptedReplies(saved, aliveIds, cs, buildMessage);
        if (!recovered.length && cs.length === cs0.length) return cs0;
        const byConv = new Map();
        for (const f of recovered) byConv.set(f.convId, [...(byConv.get(f.convId) || []), f.msg]);
        return cs.map((c) => (byConv.has(c.id) ? { ...c, messages: [...(c.messages || []), ...byConv.get(c.id)] } : c));
      });
      // Forget what was saved into a chat, and snapshots older than a week that found no chat.
      setTimeout(() => {
        // Nothing open (the active chat was lost with local storage): show the reply that came back.
        if (recovered.length && typeof setActiveId === 'function') setActiveId((cur) => cur || recovered[recovered.length - 1].convId);
        const old = Object.entries(saved).filter(([, v]) => v && !aliveIds.has(v.runId) && Date.now() - (Number(v.savedAt) || 0) > 7 * 86400000).map(([convId, v]) => ({ convId, runId: v.runId }));
        const pairs = [...recovered.map((f) => ({ convId: f.convId, runId: f.runId })), ...old];
        if (!pairs.length) return;
        if (typeof api.liveRunsDrop === 'function') api.liveRunsDrop(pairs).catch(() => {});
        else { const left = readLiveRuns(); for (const p of pairs) if (left[p.convId] && left[p.convId].runId === p.runId) delete left[p.convId]; writeLiveRuns(left); }
      }, 0);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per window load
  }, []);
}
