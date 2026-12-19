// Hunt 59 (round 21, group r1): small pure helpers for renderer fixes, kept out of the JSX so they
// can be tested in Node. Nothing here touches React, the DOM translator or window.autobot directly.

/**
 * A request counter for async loads: `const id = seq.next()` before the await, then
 * `if (!seq.isCurrent(id)) return;` after it. A newer request, or `cancel()` (the folder changed,
 * the dialog closed), makes every older answer stale so it is dropped instead of drawn.
 */
export function createRequestSeq() {
  let n = 0;
  return {
    next() { n += 1; return n; },
    isCurrent(id) { return id === n; },
    cancel() { n += 1; },
    get current() { return n; },
  };
}

/** Item 1 (marketplaces): the tab to open. A removed or unknown id falls back to the first one. */
export function validOpenId(list, openId) {
  const arr = Array.isArray(list) ? list : [];
  if (openId && arr.some((m) => m && m.id === openId)) return openId;
  return arr.length && arr[0] ? arr[0].id || '' : '';
}

/** Item 2: plugin data belongs to one marketplace; show it only under that tab. */
export function dataFor(data, openId) {
  return data && openId && data.id === openId ? data : null;
}

/** Item 4: the details drawer reads the live catalog entry, not the copy that was clicked. */
export function liveEntry(pick, byId) {
  if (!pick) return null;
  const id = typeof pick === 'string' ? pick : pick.id;
  const live = byId && typeof byId.get === 'function' ? byId.get(id) : null;
  return live || (typeof pick === 'object' ? pick : null);
}

/**
 * Item 7 (activity inbox): every state change is diffed against the state just before it, a
 * moment later (the last message lands just after the run flag drops). A second change inside
 * that moment no longer cancels the first diff. `schedule(fn, ms)` returns a handle `cancel` takes.
 */
export function createDelayedDiffer({ delay = 400, diff, emit, schedule = setTimeout, cancel = clearTimeout } = {}) {
  const timers = new Set();
  return {
    push(prev, next) {
      const h = schedule(() => {
        timers.delete(h);
        const events = diff(prev, next) || [];
        if (events.length) emit(events);
      }, delay);
      timers.add(h);
    },
    dispose() { for (const h of timers) cancel(h); timers.clear(); },
    get pending() { return timers.size; },
  };
}

/** Item 8 (AGENTS.md): which draft slot an edit belongs to. */
export function agentsMdKey(scope, cwd) {
  return scope === 'project' ? 'project:' + String(cwd || '') : 'global';
}

/** Item 8: what the editor shows for a slot: the unsaved draft kept for it, else the file on disk. */
export function agentsMdDraft(stash, key, diskText) {
  if (stash && typeof stash.has === 'function' && stash.has(key)) return { text: stash.get(key), dirty: true };
  return { text: String(diskText || ''), dirty: false };
}

/** Item 13 (new workspace): issue and pull request each keep their own pick. */
export function workspacePick(picks, kind) {
  return (kind === 'issue' || kind === 'pr') && picks ? String(picks[kind] || '') : '';
}

export function canCreateWorkspace({ busy, src, kind, name, branch, picks, ghReady }) {
  if (busy || !src) return false;
  if (kind === 'new') return Boolean(String(name || '').trim());
  if (kind === 'branch') return Boolean(branch);
  return Boolean(ghReady && workspacePick(picks, kind));
}

/** Item 19: copy to the clipboard and say whether it worked (writeText rejects when it is refused). */
export async function copyText(text, clipboard) {
  const clip = clipboard || (typeof navigator !== 'undefined' ? navigator.clipboard : null);
  if (!clip || typeof clip.writeText !== 'function') return { ok: false, error: 'The clipboard is not available.' };
  try { await clip.writeText(String(text == null ? '' : text)); return { ok: true }; } catch (e) { return { ok: false, error: String((e && e.message) || e || 'Copy failed') }; }
}

/** Item 19: an IPC answer that failed (missing, ok:false or an error field). */
export function failedAnswer(r) {
  return !r || r.ok === false || Boolean(r.error && r.ok !== true);
}

/**
 * Item 19 (crash-report consent): the config to show after a save. A failed save puts back what
 * was there before the optimistic flip, so the box never shows a choice that was not stored.
 */
export function settleConfig(before, res) {
  if (!res || res.ok === false || !res.config) return { config: before, error: (res && res.error) || 'The setting was not saved.' };
  return { config: res.config, error: '' };
}

/** Item 9: the built-in browser's two cookie jars (BrowserPaneView: shared and isolated). */
export const BROWSER_PARTITIONS = ['persist:autobot', 'persist:autobot-isolated'];

/** Item 9: clear cookies, cache and storage of both jars; ok only when every jar was cleared. */
export async function clearBuiltInBrowser(api) {
  if (!api || typeof api.browserClearData !== 'function') return { ok: false, error: 'Clearing browser data is not available in this build.' };
  for (const p of BROWSER_PARTITIONS) {
    let r;
    try { r = await api.browserClearData(p); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) return { ok: false, error: (r && r.error) || 'Could not clear the browser data.' };
  }
  return { ok: true };
}

/** Item 20 (dev container log): a log line belongs to this card only when it is for its folder. */
export function logIsFor(event, cwd) {
  if (!event || !event.text) return false;
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return !event.folder || !cwd || norm(event.folder) === norm(cwd);
}

/** Item 18: arrows and disclosure triangles that point the reading direction. */
const GLYPHS = {
  next: ['›', '‹'],
  collapsed: ['▸', '◂'],
  external: ['↗', '↖'],
};
export function isRtl(doc) {
  try {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    return Boolean(d && d.documentElement && String(d.documentElement.dir || '').toLowerCase() === 'rtl');
  } catch (_) { return false; }
}
export function dirGlyph(name, doc) {
  const g = GLYPHS[name];
  if (!g) return '';
  return isRtl(doc) ? g[1] : g[0];
}

/** Item 20 (cache chip): the clock to count from when the timer (re)starts. */
export function freshNow(prevNow, nowMs) {
  return Math.max(Number(prevNow) || 0, Number(nowMs) || 0);
}
