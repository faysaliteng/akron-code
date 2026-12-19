// Item 69: the two bottom corners (status bar + sidebar foot). Pure helpers, no React, so the
// node:test suites (test/status-corners*.test.js) check every state the segments draw.
import { vendorOf, vendorName, orderWindows, liftText, memoryText } from '../../utils/statusBar.js';
import { localizedAgo } from '../../utils/r2-guards.js';

// ---------------------------------------------------------------- segments

/** Every segment the bar can show, in bar order. "Needs you" is not here: it always shows. */
export const SEGMENTS = [
  { id: 'usage', side: 'left', label: 'Plan usage', hint: 'One chip per signed-in agent' },
  { id: 'agents', side: 'right', label: 'Agents working', hint: 'Working now, or idle' },
  { id: 'keepAwake', side: 'right', label: 'Keep awake', hint: 'Off, while agents work, or always' },
  { id: 'resources', side: 'right', label: 'Memory and terminals', hint: "Akron's memory and terminal sessions" },
  { id: 'ports', side: 'right', label: 'Ports', hint: 'Dev servers by project' },
  { id: 'updates', side: 'right', label: 'Updates', hint: 'App, agent CLIs and plugins' },
];
const SEGMENT_IDS = SEGMENTS.map((s) => s.id);

/** The saved hidden list, cleaned: known ids only, once each, in bar order. */
export function normalizeHidden(hidden) {
  const set = new Set(Array.isArray(hidden) ? hidden.map(String) : []);
  return SEGMENT_IDS.filter((id) => set.has(id));
}

export function isSegmentVisible(settings, id) {
  return !normalizeHidden(settings && settings.statusBarHidden).includes(id);
}

/** The next hidden list after the user ticks or unticks one segment. */
export function toggleSegment(hidden, id) {
  const cur = normalizeHidden(hidden);
  if (!SEGMENT_IDS.includes(id)) return cur;
  return cur.includes(id) ? cur.filter((x) => x !== id) : normalizeHidden([...cur, id]);
}

/** The settings patch that saves it (Settings → Appearance writes the same key). */
export function segmentPatch(settings, id) {
  return { statusBarHidden: toggleSegment(settings && settings.statusBarHidden, id) };
}

// ---------------------------------------------------------------- usage chips

export const WARN_AT = 0.8;
export const CRIT_AT = 0.95;
/** A reading older than this is drawn with the "stale" mark (the figures may have moved since). */
export const STALE_MS = 6 * 60 * 60 * 1000;

/** 'ok' | 'warn' (amber, 80% or more) | 'crit' (red, 95% or more) | 'none' (no figure). */
export function usageLevel(used) {
  if (used == null || !Number.isFinite(Number(used))) return 'none';
  const u = Number(used);
  if (u >= CRIT_AT) return 'crit';
  if (u >= WARN_AT) return 'warn';
  return 'ok';
}

/** The fullest window of a row (a window at its limit counts as full); null when none has a figure. */
export function busiestWindow(row) {
  let best = null;
  let bestU = -1;
  for (const w of Array.isArray(row && row.windows) ? row.windows : []) {
    if (!w) continue;
    const u = w.status === 'rejected' ? 1 : (w.used == null ? null : Number(w.used));
    if (u == null || !Number.isFinite(u)) continue;
    if (u > bestU) { best = w; bestU = u; }
  }
  return best ? { ...best, used: Math.max(0, Math.min(1, bestU)) } : null;
}

/** '42%' used, or '58%' left when the user picked "Left". */
export function pctText(used, display = 'used') {
  if (used == null) return '--';
  const p = Math.round(Math.max(0, Math.min(1, Number(used))) * 100);
  return `${display === 'left' ? 100 - p : p}%`;
}

function agoText(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  const h = Math.round(m / 60);
  const english = m < 60 ? `${m} min ago` : h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
  return localizedAgo(Math.max(60000, ms), english); // in the UI's language (hunt 59)
}

/**
 * One chip: { key, vendor, name, used, text, level, state, mark, title }.
 * state: 'ok' | 'stale' | 'error' | 'nodata' | 'limit'. mark: 'before' (could not be read),
 * 'after' (stale), or ''. A row with no official figures says "no data", never a guess.
 */
export function chipFor(row, now = Date.now(), display = 'used') {
  const r = row || {};
  const vendor = vendorOf(r);
  const name = vendorName(vendor);
  const plan = r.facts && r.facts.plan ? ` (${r.facts.plan})` : '';
  const base = { key: String(r.account || vendor), vendor, name };
  if (r.error || r.status === 'error') {
    return { ...base, used: null, text: '--', level: 'none', state: 'error', mark: 'before', title: `${name}${plan}: usage could not be read${r.error ? ` (${String(r.error).slice(0, 120)})` : ''}` };
  }
  const top = busiestWindow(r);
  if (!top) {
    const where = r.short || r.note || 'no official usage source';
    return { ...base, used: null, text: '--', level: 'none', state: 'nodata', mark: '', title: `${name}: no data (${where})` };
  }
  const limit = top.status === 'rejected';
  const lift = top.resetAtMs ? liftText(top.resetAtMs, now) : '';
  const age = Number(r.at) > 0 ? now - Number(r.at) : 0;
  const stale = !limit && age > STALE_MS;
  const what = limit ? 'at its limit' : `${pctText(top.used, 'used')} used`;
  const title = [`${name}${plan}: ${top.name || 'limit'} ${what}`, lift, stale ? `last read ${agoText(age)}` : ''].filter(Boolean).join(' · ');
  return {
    ...base,
    used: top.used,
    text: limit ? (display === 'left' ? '0%' : '100%') : pctText(top.used, display),
    level: limit ? 'crit' : usageLevel(top.used),
    state: limit ? 'limit' : stale ? 'stale' : 'ok',
    mark: stale ? 'after' : '',
    title,
  };
}

/** Chips for every row with figures (up to `max`), then the signed-in agents without figures. */
export function usageChips(rows, now = Date.now(), display = 'used', max = 6) {
  const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
  return list.slice(0, Math.max(0, max)).map((r) => chipFor(r, now, display));
}

/** Chips at 80% or more keep their place when the bar runs short of room. */
export function chipsForWidth(chips, room) {
  const all = Array.isArray(chips) ? chips : [];
  const n = Math.max(0, Number(room) || 0);
  if (all.length <= n) return all;
  const hot = all.filter((c) => c.level === 'warn' || c.level === 'crit');
  const rest = all.filter((c) => !hot.includes(c));
  const keep = new Set([...hot, ...rest].slice(0, Math.max(n, hot.length)));
  return all.filter((c) => keep.has(c));
}

/** Rows of the usage panel: one per agent, every window with its figure and when it lifts. */
export function usagePanelRows(rows, now = Date.now(), display = 'used') {
  return (Array.isArray(rows) ? rows : []).filter(Boolean).map((r) => {
    const chip = chipFor(r, now, display);
    const acct = String(r.account || '').split(':').slice(1).join(':');
    return {
      ...chip,
      account: acct && !/^(info|claude-cli|codex-cli|agy-cli)$/.test(acct) ? acct : '',
      plan: (r.facts && r.facts.plan) || '',
      note: r.info ? (r.note || r.short || '') : '',
      windows: orderWindows(r.windows).map((w) => ({
        name: w.name || 'limit',
        text: w.status === 'rejected' ? 'at its limit' : w.status === 'reset' ? 'reset' : (w.used == null ? '--' : pctText(w.used, display)),
        level: w.status === 'rejected' ? 'crit' : usageLevel(w.used),
        used: w.status === 'rejected' ? 1 : (w.used == null ? null : Number(w.used)),
        lift: w.resetAtMs ? liftText(w.resetAtMs, now) : '',
      })),
    };
  });
}

// ---------------------------------------------------------------- keep awake

export const KEEP_AWAKE_MODES = [
  { id: 'off', label: 'Off', hint: 'The computer sleeps as usual' },
  { id: 'agents', label: 'While agents work', hint: 'Awake only while an agent is working' },
  { id: 'always', label: 'Always', hint: 'Awake the whole time Akron is open' },
];

/** The mode from settings. "Always" is the existing "prevent sleep" switch in Settings → General. */
export function keepAwakeModeOf(settings) {
  const s = settings || {};
  if (s.preventSleep) return 'always';
  return s.keepAwakeMode === 'agents' ? 'agents' : 'off';
}

/** Settings patch for a mode; keeps preventSleep (read by the main process at start) in step. */
export function keepAwakePatch(mode) {
  const m = KEEP_AWAKE_MODES.some((x) => x.id === mode) ? mode : 'off';
  return { keepAwakeMode: m, preventSleep: m === 'always' };
}

/** Should the "while agents work" hold be on right now? */
export function holdAwakeNow(mode, running) {
  return mode === 'agents' && Number(running) > 0;
}

// ---------------------------------------------------------------- resources

export const MEM_WARN_BYTES = 3 * 1024 ** 3;
export const MEM_CRIT_BYTES = 6 * 1024 ** 3;

export function memoryLevel(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return 'none';
  if (n >= MEM_CRIT_BYTES) return 'crit';
  if (n >= MEM_WARN_BYTES) return 'warn';
  return 'ok';
}

/**
 * Terminal sessions from ide:ptyStatus plus the ids this window shows. Stray: no open window owns
 * it, or this window owns it but shows it nowhere (only once it is older than `graceMs`, so a
 * terminal still opening is not flagged).
 */
export function terminalSummary(sessions, shownIds, { firstSeen = new Map(), now = Date.now(), graceMs = 15000 } = {}) {
  const shown = new Set(Array.isArray(shownIds) ? shownIds : [...(shownIds || [])]);
  const list = (Array.isArray(sessions) ? sessions : []).filter((s) => s && s.id);
  const rows = list.map((s) => {
    if (!firstSeen.has(s.id)) firstSeen.set(s.id, now);
    const old = now - firstSeen.get(s.id) >= graceMs;
    const stray = old && (!s.owned || (s.mine && !shown.has(s.id)));
    return { id: s.id, cwd: s.cwd || '', shell: s.shell || 'shell', stray };
  });
  for (const id of [...firstSeen.keys()]) if (!list.some((s) => s.id === id)) firstSeen.delete(id);
  return { total: rows.length, stray: rows.filter((r) => r.stray).length, rows };
}

export function resourcesText(memBytes, terms) {
  return [memoryText(memBytes), terms && terms.total ? `${terms.total} term` : ''].filter(Boolean).join(' · ');
}

// ---------------------------------------------------------------- ports

/** Count of listening dev servers in the groups main sent (electron/status-ports.js). */
export function portCount(groups) {
  return (Array.isArray(groups) ? groups : []).reduce((n, g) => n + ((g && Array.isArray(g.ports)) ? g.ports.length : 0), 0);
}

/** The project list the bar asks about: named, unique, real folders only. */
export function projectList(projects) {
  const out = [];
  for (const p of Array.isArray(projects) ? projects : []) {
    const cwd = p && typeof p === 'object' ? String(p.cwd || p.path || '') : String(p || '');
    if (!cwd.trim() || out.some((x) => x.cwd === cwd)) continue;
    out.push({ name: (p && p.name) || cwd.split(/[\\/]/).filter(Boolean).pop() || cwd, cwd });
  }
  return out;
}

// ---------------------------------------------------------------- updates

/**
 * { count, items } from what is known: the app update (updateCheck / the scheduler's event),
 * agent CLIs with a newer version (runtimes()), and plugin updates from the last check.
 */
export function updatesSummary({ app = null, runtimes = [], plugins = null } = {}) {
  const items = [];
  if (app && (app.updateAvailable || app.latestVersion) && app.latestVersion) items.push({ kind: 'app', id: 'app', label: `Akron ${app.latestVersion}`, from: app.currentVersion || '' });
  for (const r of Array.isArray(runtimes) ? runtimes : []) {
    if (r && r.updateAvailable && r.source !== 'missing') items.push({ kind: 'cli', id: r.id, label: `${r.label || r.id} ${r.latest || ''}`.trim(), from: r.version || '' });
  }
  const pn = plugins ? (Number(plugins.gitPlugins) || 0) + (Number(plugins.lsp) || 0) : 0;
  if (pn > 0) items.push({ kind: 'plugins', id: 'plugins', label: `${pn} plugin and language server update${pn === 1 ? '' : 's'}`, from: '' });
  const count = items.reduce((n, it) => n + (it.kind === 'plugins' ? pn : 1), 0);
  return { count, items };
}

/** Is an optional connection on in Network & Privacy (netPolicyList)? Unknown policy: allowed. */
export function netAllowed(policy, id) {
  const list = policy && Array.isArray(policy.optional) ? policy.optional : null;
  if (!list) return true;
  const c = list.find((x) => x && x.id === id);
  return c ? c.on !== false : true;
}

/** Plugin counts from checkPluginAndDepUpdates({ apply: false }). */
export function pluginUpdateCounts(res) {
  if (!res || !res.ok) return null;
  const n = (x) => (x && Number.isFinite(Number(x.updatesAvailable)) ? Number(x.updatesAvailable) : 0);
  return { gitPlugins: n(res.gitPlugins), lsp: n(res.lsp) };
}

// ---------------------------------------------------------------- sidebar foot

/** Show current chat: why it is disabled, or '' when it can run. */
export function revealDisabledReason({ activeId, hasRow = true } = {}) {
  if (!activeId) return 'No chat is open';
  if (!hasRow) return 'The open chat is not in the sidebar list';
  return '';
}
