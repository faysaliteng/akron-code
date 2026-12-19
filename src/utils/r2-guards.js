// Hunt 59 (round 21, group r2): small pure helpers behind renderer fixes, kept free of React and
// the DOM so node tests can run them.
import { appLocale } from './intl.js';

// ---------------------------------------------------------------------------------------------
// Finding 1: the mind map. markmap-lib renders node text with markdown-it `html: true` and
// markmap-view writes it with `.html()`, so a MINDMAP.md, folder name or todo holding
// `<img onerror=…>` ran script in the renderer. Raw HTML is turned off at the parser and every
// node's HTML is sanitized again before it reaches the view.

const SAFE_TAGS = new Set(['a', 'b', 'strong', 'i', 'em', 's', 'del', 'code', 'mark', 'sub', 'sup', 'br', 'span', 'ins', 'kbd']);

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * A DOM-free fallback sanitizer: keeps the inline tags markdown-it emits (without attributes,
 * except a http(s)/mailto/relative href on <a>) and escapes every other tag as text.
 */
export function stripUnsafeHtml(html) {
  return String(html == null ? '' : html).replace(/<\/?([A-Za-z][\w-]*)([^>]*)>|<|>/g, (m, tag, attrs) => {
    if (!tag) return escapeHtml(m);
    const name = tag.toLowerCase();
    if (!SAFE_TAGS.has(name)) return escapeHtml(m);
    if (m.startsWith('</')) return `</${name}>`;
    if (name === 'a') {
      const href = /\bhref\s*=\s*"([^"]*)"/i.exec(attrs || '');
      const v = href ? href[1] : '';
      return v && !/^\s*(javascript|vbscript|data):/i.test(v) && !/[\s"'<>]/.test(v) ? `<a href="${v}">` : '<a>';
    }
    return `<${name}>`;
  });
}

/**
 * Transforms mind-map markdown with raw HTML disabled and every node's content sanitized.
 * `sanitize` is DOMPurify in the renderer; without one the DOM-free fallback above is used.
 */
export function safeMindmapTransform(transformer, markdown, sanitize) {
  try {
    if (transformer && transformer.md && typeof transformer.md.set === 'function') transformer.md.set({ html: false });
  } catch (_) {}
  const out = transformer.transform(String(markdown || ''));
  const clean = typeof sanitize === 'function' ? sanitize : stripUnsafeHtml;
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.content === 'string') node.content = String(clean(node.content) ?? '');
    if (Array.isArray(node.children)) node.children.forEach(walk);
  };
  walk(out && out.root);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Stale async answers (findings 4, 5, 11, 15 and others): a counter that tells an answer whether a
// newer request (or an unmount) superseded it.

export function createRequestGate() {
  let seq = 0;
  let dead = false;
  return {
    /** Starts a request; the returned function says whether this request is still the latest. */
    next() {
      const mine = ++seq;
      return () => !dead && mine === seq;
    },
    /** Invalidates every request in flight (a newer action, or an unmount). */
    bump() { seq += 1; },
    close() { dead = true; },
    get seq() { return seq; },
  };
}

// ---------------------------------------------------------------------------------------------
// Finding 2: Settings › Migration › Claude Code conversations. The row imported with `known: {}`,
// so main re-imported every session and the merge replaced the messages of chats the user had
// continued in Akron. `known` maps an imported chat's id to the source file time it was imported
// at; main skips files that have not changed since.

/** `known` for claudeImportRun/Scan from chats that exist (renderer list or database copies). */
export function claudeImportKnown(...lists) {
  const known = {};
  for (const list of lists) {
    for (const c of Array.isArray(list) ? list : []) {
      const f = c && c.importedFrom;
      if (!f || f.tool !== 'claude-code' || !c.id) continue;
      const t = Number(f.mtimeMs) || 0;
      if (!(c.id in known) || t > known[c.id]) known[c.id] = t;
    }
  }
  return known;
}

/**
 * Keep the open copy of a chat instead of a Claude Code re-import: true when the open chat is longer,
 * newer, or holds a message the import did not make (imported ids are `<conv id>_<n>`), i.e. the user
 * continued it in Akron. Same rule as continuedLocally in electron/claude-import.js.
 */
export function keepLocalChat(local, incoming) {
  if (!local || !incoming || typeof local !== 'object') return false;
  const lm = Array.isArray(local.messages) ? local.messages : [];
  const im = Array.isArray(incoming.messages) ? incoming.messages : [];
  if (lm.length > im.length) return true;
  if ((Number(local.updatedAt) || 0) > (Number(incoming.updatedAt) || 0)) return true;
  const own = String(incoming.id || local.id || '') + '_';
  return lm.some((m) => m && typeof m.id === 'string' && m.id && !m.id.startsWith(own));
}

export const CLAUDE_IMPORT_SEEN_KEY = 'autobot:claudeImportSeen'; // the banner's record of checked files

// ---------------------------------------------------------------------------------------------
// IPC answers: many handlers answer `{ ok: false, error }` instead of throwing. A caller that only
// awaited them reported success for a failed action.

/** The error text of a failed IPC answer, or '' when it succeeded. */
export function ipcError(r) {
  if (r && typeof r === 'object' && r.ok === false) {
    if (r.error) return String(r.error);
    if (Array.isArray(r.errors) && r.errors.length) return r.errors.map(String).join('; ');
    return 'failed';
  }
  return '';
}

/** Throws on a `{ ok: false }` answer so one catch handles rejections and refusals alike. */
export function ipcOk(r) {
  const err = ipcError(r);
  if (err) throw new Error(err);
  return r;
}

// ---------------------------------------------------------------------------------------------
// Finding 3: Agent Changes. Rows are keyed by the absolute path (a dirty tab used to be stored under
// its bare file name, so two `index.js` collided and staging sent a name git could not find).

export function changeItems(cwd, gitStatus, tabs) {
  const map = new Map();
  const sep = cwd && String(cwd).includes('\\') ? '\\' : '/';
  const base = String(cwd || '').replace(/[\\/]+$/, '');
  const toAbs = (rel) => {
    if (!rel) return base;
    if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel)) return rel;
    return base ? `${base}${sep}${rel.replace(/[\\/]+/g, sep)}` : rel;
  };
  const relOf = (abs) => {
    const a = String(abs || '');
    if (base && (a === base || a.startsWith(base + sep) || a.startsWith(base + '/'))) return a.slice(base.length + 1) || a;
    return a;
  };
  const keyOf = (p) => String(p || '').replace(/\\/g, '/');
  if (gitStatus && gitStatus.isRepo) {
    for (const f of gitStatus.staged || []) {
      const abs = f.path || toAbs(f.relPath);
      map.set(keyOf(abs), { relPath: f.relPath || relOf(abs), path: abs, status: f.status || 'M', staged: true, untracked: false, dirty: false });
    }
    for (const f of gitStatus.unstaged || []) {
      const abs = f.path || toAbs(f.relPath);
      const prev = map.get(keyOf(abs));
      map.set(keyOf(abs), { relPath: f.relPath || relOf(abs), path: abs, status: f.status || 'M', staged: !!(prev && prev.staged), untracked: false, dirty: false });
    }
    for (const f of gitStatus.untracked || []) {
      const abs = f.path || toAbs(f.relPath);
      if (!map.has(keyOf(abs))) map.set(keyOf(abs), { relPath: f.relPath || relOf(abs), path: abs, status: 'U', staged: false, untracked: true, dirty: false });
    }
  }
  for (const t of Array.isArray(tabs) ? tabs : []) {
    if (!t || !t.dirty || !t.path) continue;
    const k = keyOf(t.path);
    const prev = map.get(k);
    map.set(k, {
      relPath: (prev && prev.relPath) || t.relPath || relOf(t.path),
      path: t.path,
      status: prev ? prev.status : 'M',
      staged: !!(prev && prev.staged),
      untracked: !!(prev && prev.untracked),
      dirty: true,
    });
  }
  return [...map.values()];
}

// ---------------------------------------------------------------------------------------------
// Finding 5: project search. Replace All acts on the query in the box; it is allowed only while the
// results on screen were found for exactly that query and options.

export function searchKey({ cwd, query, isRegex, caseSensitive, includeGlob, excludeGlobs } = {}) {
  return JSON.stringify([String(cwd || ''), String(query || '').trim(), !!isRegex, !!caseSensitive, String(includeGlob || '').trim(), Array.isArray(excludeGlobs) ? excludeGlobs.map(String) : []]);
}

/** Whether Replace All may run: results exist and belong to the current query and options. */
export function canReplaceAll(results, currentKey) {
  return !!(results && results.key && results.key === currentKey && Array.isArray(results.matches) && results.matches.length > 0);
}

// ---------------------------------------------------------------------------------------------
// Finding 8: /reset deletes every chat and all memory. The confirmation template (filled with tf).
export function resetConfirmText(convs) {
  const n = Array.isArray(convs) ? convs.length : 0;
  return n === 1
    ? 'Delete your only conversation and clear all memory? This cannot be undone.'
    : 'Delete all {count} conversations and clear all memory? This cannot be undone.';
}

// ---------------------------------------------------------------------------------------------
// Finding 10: settings that arrive from another computer (settings sync). Adopting them must also
// move the "last sent" copy, or the save effect sees them as this window's own change, sends them
// back with a new time stamp, and the two computers echo each other.

/**
 * `{ next, sent }`: the settings after adopting the synced copy `s`, and the "last sent" copy
 * moved to match on the keys that were adopted (null stays null: nothing was sent yet).
 */
export function adoptSyncedSettings(prev, s, lastSent, { extract, normalizeTypography } = {}) {
  const ex = typeof extract === 'function' ? extract : (x) => ({ ...(x || {}) });
  const next = { ...prev, ...ex((s && s.uiSettings) || {}) };
  for (const k of ['theme', 'locale', 'editorPrefs', 'terminalPrefs', 'modelPicker']) if (s && s[k] !== undefined) next[k] = s[k];
  if (s && s.typography) next.typography = typeof normalizeTypography === 'function' ? normalizeTypography(s.typography) : s.typography;
  if (!lastSent) return { next, sent: lastSent };
  const full = ex(next);
  delete full._updatedAt;
  const before = prev ? ex(prev) : {};
  const sent = { ...lastSent };
  for (const k of Object.keys(full)) {
    if (JSON.stringify(full[k]) !== JSON.stringify(before[k])) sent[k] = full[k];
  }
  return { next, sent };
}

// ---------------------------------------------------------------------------------------------
// Finding 13: relative times were English-only ("5 min ago", "3h"). In English the existing wording
// stays; in any other UI language the time is written by Intl in that language.

export function isEnglishUi() {
  let l = '';
  try { l = String(appLocale() || ''); } catch (_) { l = ''; }
  return !l || /^en(-|$)/i.test(l);
}

function rtf(numeric) {
  try { return new Intl.RelativeTimeFormat(appLocale(), { style: 'short', numeric }); } catch (_) { return null; }
}

/** "vor 5 Min." / "il y a 3 h" for a time `deltaMs` ago (minutes, then hours below 48 h, then days). */
export function relativeAgoShort(deltaMs) {
  const s = Math.max(0, Math.round((Number(deltaMs) || 0) / 1000));
  const f = rtf(s < 60 ? 'auto' : 'always');
  if (!f) return '';
  if (s < 60) return f.format(0, 'second');
  const m = Math.round(s / 60);
  if (m < 60) return f.format(-m, 'minute');
  const h = Math.round(m / 60);
  if (h < 48) return f.format(-h, 'hour');
  return f.format(-Math.round(h / 24), 'day');
}

/** The caller's English text in English; the same moment in the UI's language otherwise. */
export function localizedAgo(deltaMs, english) {
  return isEnglishUi() ? String(english) : relativeAgoShort(deltaMs);
}

/** Compact age for badges ("now", "5m", "3h", "2d" in English; "5 Min." etc. elsewhere). */
export function compactAgo(deltaMs, english) {
  if (isEnglishUi()) return String(english);
  const s = Math.max(0, Math.round((Number(deltaMs) || 0) / 1000));
  try {
    if (s < 45) return new Intl.RelativeTimeFormat(appLocale(), { numeric: 'auto' }).format(0, 'second');
    const [n, unit] = s < 3600 ? [Math.round(s / 60), 'minute'] : s < 86400 ? [Math.round(s / 3600), 'hour'] : [Math.round(s / 86400), 'day'];
    return new Intl.NumberFormat(appLocale(), { style: 'unit', unit, unitDisplay: 'narrow' }).format(n);
  } catch (_) { return String(english); }
}

// ---------------------------------------------------------------------------------------------
// Finding 14: status-bar popovers. `align` is logical ('left' = the anchor's start edge, 'right' =
// its end edge), `place: 'right'` opens beside the anchor on its end side; in a right-to-left UI both
// mirror. The panel is then kept inside the window on every edge.

/** `{ left, bottom }` in window pixels for a fixed panel of `width` × `height` next to `rect`. */
export function popoverPosition({ rect, vw, vh, width = 0, height = 0, align = 'left', place = 'above', rtl = false, margin = 8, gap = 6 }) {
  const r = rect || { left: 0, right: 0, top: 0, bottom: 0 };
  const w = Math.max(0, Number(width) || 0);
  const h = Math.max(0, Number(height) || 0);
  let left;
  let bottom;
  if (place === 'right') {
    left = rtl ? r.left - gap - w : r.right + gap;
    bottom = vh - r.bottom;
  } else {
    const atStart = align !== 'right';
    const alignLeftEdge = rtl ? !atStart : atStart;
    left = alignLeftEdge ? r.left : r.right - w;
    bottom = vh - r.top + gap;
  }
  const maxLeft = Math.max(margin, vw - w - margin);
  left = Math.min(Math.max(margin, left), maxLeft);
  const maxBottom = Math.max(margin, vh - h - margin);
  bottom = Math.min(Math.max(margin, bottom), maxBottom);
  return { left: Math.round(left), bottom: Math.round(bottom) };
}

// ---------------------------------------------------------------------------------------------
// Finding 17: a custom paid provider named like a built-in one ("OpenRouter") got the preset's id
// and replaced its address and key. A new custom provider always gets an id nothing else uses.

export function uniqueCustomProviderId(name, existingIds, fallback = () => 'custom-' + Date.now().toString(36)) {
  const base = String(name || 'custom-provider').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || fallback();
  const taken = new Set((Array.isArray(existingIds) ? existingIds : []).map((x) => String(x || '').toLowerCase()));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

// ---------------------------------------------------------------------------------------------
// Finding 18: the sync device name was 'Mac' on every computer.
export function thisDeviceName(platform) {
  let p = platform;
  if (p == null) {
    try { p = (typeof navigator !== 'undefined' && ((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform)) || ''; } catch (_) { p = ''; }
  }
  const s = String(p || '').toLowerCase();
  if (/^mac|darwin/.test(s)) return 'Mac';
  if (/^win/.test(s)) return 'Windows PC';
  if (/linux|x11|cros/.test(s)) return 'Linux computer';
  return 'Computer';
}

// ---------------------------------------------------------------------------------------------
// Finding 20: slash-command notes. A diff that holds ``` closed its fence early; chat titles with
// markdown characters broke the bold text around them.

/** A code fence longer than any backtick run inside `text`. */
export function fenceFor(text) {
  let longest = 0;
  for (const m of String(text || '').matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  return '`'.repeat(Math.max(3, longest + 1));
}

/** Text shown as-is inside markdown (titles in **bold**, list rows). */
export function mdInlineText(s) {
  return String(s == null ? '' : s).replace(/[\\`*_[\]<>#|~]/g, '\\$&').replace(/\s*\n\s*/g, ' ');
}
