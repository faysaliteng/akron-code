'use strict';
// How much of each subscription's limit is used (item 37; Orca, Emdash and
// Cloudroom show usage meters, docs/teardown/*/03).
//
// Only compliant sources: the official CLI's own output. Claude Code's
// stream-json `rate_limit_event` carries, per window, the fraction used and
// when it resets (`unifiedWindows.five_hour.utilization`, `resetsAt`). Item 84:
// Codex writes its own limits into its session log (`token_count` events,
// `payload.rate_limits`: primary/secondary windows, plan, credits), read from the
// newest logs' tails, and Akron's own Codex app-server sends the same figures
// (`account/rateLimits/updated`). Antigravity's `agy usage --json` (its status
// command) gives each 5-hour and weekly bucket. Akron keeps the latest figures per account, and the status
// bar, the Environment panel and Settings show them. No sign-in tokens are read,
// no private endpoint is called.

const fs = require('fs');
const os = require('os');
const path = require('path');

const latest = new Map(); // account -> { account, label, windows: [{ name, used, resetAtMs, status }], status, at }
let loaded = false;

// Item 50: the status bar shows the meters as soon as Akron starts, so the
// latest figures are kept in <AUTOBOT_HOME>/plan-usage.json (numbers only).
function file() {
  return path.join(process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot'), 'plan-usage.json');
}
function load() {
  if (loaded) return;
  loaded = true;
  try {
    const rows = JSON.parse(fs.readFileSync(file(), 'utf8'));
    for (const e of Array.isArray(rows) ? rows : []) {
      if (e && typeof e.account === 'string' && Array.isArray(e.windows) && !latest.has(e.account)) latest.set(e.account, e);
    }
  } catch (_) {}
}
const validRow = (e) => Boolean(e && typeof e.account === 'string' && Array.isArray(e.windows));
function readDisk() {
  try {
    const rows = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return Array.isArray(rows) ? rows.filter(validRow) : [];
  } catch (_) { return []; }
}
// Hunt 53: the file was rewritten in place (a reader in another process — the CLI, a second window —
// saw a partial file, read it as empty and then saved only its own memory over it) and `.slice(0, 20)`
// on insertion order kept the OLDEST accounts. Now: merge with what is on disk (the newest `at` per
// account wins), keep the 20 most recently updated, and write tmp + rename so a reader never sees a torn file.
function save() {
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const merged = new Map();
    for (const e of readDisk()) merged.set(e.account, e);
    for (const e of latest.values()) {
      const d = merged.get(e.account);
      if (!d || !(Number(d.at) > Number(e.at))) merged.set(e.account, e);
    }
    const rows = [...merged.values()].sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0)).slice(0, 20);
    const tmp = `${file()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rows));
    fs.renameSync(tmp, file());
  } catch (_) {}
}

const WINDOW_NAMES = { five_hour: '5-hour', seven_day: 'weekly', seven_day_opus: 'weekly (Opus)', seven_day_sonnet: 'weekly (Sonnet)', seven_day_overage_included: 'weekly (with extra usage)', session: 'session' };

function toMs(sec) {
  const n = Number(sec);
  if (!(n > 0)) return 0;
  return n < 1e12 ? n * 1000 : n;
}

/** Turn one rate_limit_event's info into windows (most used first). */
function windowsOf(info) {
  const i = info || {};
  const out = [];
  const uw = i.unifiedWindows && typeof i.unifiedWindows === 'object' ? i.unifiedWindows : {};
  for (const [key, w] of Object.entries(uw)) {
    if (!w || typeof w !== 'object') continue;
    const used = Number(w.utilization);
    out.push({ name: WINDOW_NAMES[key] || key.replace(/_/g, ' '), key, used: Number.isFinite(used) ? Math.max(0, Math.min(1, used)) : null, resetAtMs: toMs(w.resetsAt), status: String(w.status || '') });
  }
  if (!out.length && i.rateLimitType) {
    out.push({ name: WINDOW_NAMES[i.rateLimitType] || String(i.rateLimitType).replace(/_/g, ' '), key: String(i.rateLimitType), used: i.status === 'rejected' ? 1 : null, resetAtMs: toMs(i.resetsAt), status: String(i.status || '') });
  }
  return out.sort((a, b) => (b.used || 0) - (a.used || 0));
}

// 84 F12 (hand test 4 Dec, 15:59): the status bar asked when the window opened (stored figures) and
// then every 30 s, so agy's fresh answer, stored 8 s after the start, showed in the Environment panel
// while the bar kept the old ones for up to 30 s. A change of figures now tells the window at once
// (ipc-features-2.js sends `autobot:planUsageChanged`); the same figures again tell nobody.
const changeListeners = new Set();
function onChange(fn) { changeListeners.add(fn); return () => changeListeners.delete(fn); }
function notifyChanged() { for (const fn of changeListeners) { try { fn(); } catch (_) {} } }
const figuresOf = (e) => JSON.stringify([e.windows, e.facts || null, e.status || '']);

/** Keep one account's latest figures (any source). */
function recordEntry(account, { label = '', windows = [], facts = null, status = '', source = '', at = Date.now() } = {}) {
  const key = String(account || '').trim();
  // 84 F8: an entry with facts and no windows (a Moonshot key's balance, Copilot's use this month) is
  // kept too; before, it was dropped here, so a Moonshot balance never showed.
  const hasFacts = Boolean(facts && Object.keys(facts).length);
  if (!key || !Array.isArray(windows) || (!windows.length && !hasFacts)) return null;
  const entry = { account: key, label: label || key.split(':')[0], windows, status: String(status || ''), at, ...(facts && Object.keys(facts).length ? { facts } : {}), ...(source ? { source } : {}) };
  load();
  const before = latest.get(key);
  latest.set(key, entry);
  save();
  if (!before || figuresOf(before) !== figuresOf(entry)) notifyChanged();
  return entry;
}

function record(account, info, { label = '', now = Date.now() } = {}) {
  if (!info) return null;
  return recordEntry(account, { label, windows: windowsOf(info), status: String(info.status || ''), source: 'claude-code', at: now });
}

// ---------- Codex (item 84) ----------
const clamp01 = (n) => Math.max(0, Math.min(1, n));

/** A window's name and key from its length: 300 → 5-hour, 10080 → weekly, about 43200 → monthly. */
function windowFromMinutes(mins) {
  const m = Math.round(Number(mins) || 0);
  if (m === 300) return { name: '5-hour', key: 'five_hour' };
  if (m === 10080) return { name: 'weekly', key: 'seven_day' };
  if (m >= 40320 && m <= 44640) return { name: 'monthly', key: 'month' };
  if (m === 1440) return { name: 'daily', key: 'day' };
  if (m > 0 && m % 1440 === 0) return { name: `${m / 1440}-day`, key: `${m / 1440}_day` };
  if (m > 0 && m % 60 === 0) return { name: `${m / 60}-hour`, key: `${m / 60}_hour` };
  return { name: m > 0 ? `${m}-minute` : 'limit', key: m > 0 ? `${m}_minute` : 'limit' };
}

/** Codex's `rate_limits` object → windows and facts. */
function codexEntry(rl, at = Date.now()) {
  if (!rl || typeof rl !== 'object') return null;
  const reached = String(rl.rate_limit_reached_type || '');
  const windows = [];
  for (const slot of ['primary', 'secondary']) {
    const w = rl[slot];
    if (!w || typeof w !== 'object') continue;
    const used = Number(w.used_percent);
    const { name, key } = windowFromMinutes(w.window_minutes);
    const full = (reached && reached.includes(slot)) || (Number.isFinite(used) && used >= 100);
    windows.push({ name, key, used: Number.isFinite(used) ? clamp01(used / 100) : null, resetAtMs: toMs(w.resets_at), status: full ? 'rejected' : '', windowMinutes: Number(w.window_minutes) || 0 });
  }
  if (!windows.length) return null;
  const c = rl.credits && typeof rl.credits === 'object' ? rl.credits : null;
  const facts = {};
  if (rl.plan_type) facts.plan = String(rl.plan_type).slice(0, 40);
  if (c && c.unlimited) facts.credits = 'unlimited';
  else if (c && c.has_credits && c.balance != null) facts.credits = String(c.balance).slice(0, 20);
  return { windows: windows.sort((a, b) => (b.used || 0) - (a.used || 0)), facts, at };
}

/** The newest limits Codex wrote: the last `rate_limits` in the tails of its newest session logs. */
function readCodexLatest({ codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), maxFiles = 6, tailBytes = 256 * 1024 } = {}) {
  const root = path.join(codexHome, 'sessions');
  const kids = (d) => { try { return fs.readdirSync(d).filter((n) => /^\d+$/.test(n)).sort().reverse(); } catch (_) { return []; } };
  const files = [];
  outer: for (const y of kids(root)) for (const m of kids(path.join(root, y))) for (const d of kids(path.join(root, y, m))) {
    const dir = path.join(root, y, m, d);
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => /^rollout-.*\.jsonl$/.test(n)); } catch (_) {}
    for (const n of names) { try { files.push({ p: path.join(dir, n), t: fs.statSync(path.join(dir, n)).mtimeMs }); } catch (_) {} }
    if (files.length >= maxFiles) break outer;
  }
  let best = null;
  for (const f of files.sort((a, b) => b.t - a.t).slice(0, maxFiles)) {
    let text = '';
    try {
      const fd = fs.openSync(f.p, 'r');
      try {
        const size = fs.fstatSync(fd).size;
        const len = Math.min(size, tailBytes);
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, size - len);
        text = buf.toString('utf8');
      } finally { fs.closeSync(fd); }
    } catch (_) { continue; }
    const lines = text.split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"rate_limits"')) continue;
      let ev; try { ev = JSON.parse(lines[i]); } catch (_) { continue; }
      const e = codexEntry(ev && ev.payload && ev.payload.rate_limits, Date.parse(ev && ev.timestamp) || f.t);
      if (e) { if (!best || e.at > best.at) best = e; break; }
    }
  }
  return best;
}

const CODEX_ACCOUNT = 'chatgpt:codex-cli';
let codexReadAt = 0;
/** Take Codex's newest figures when they are newer than what is kept (at most once a minute). */
function refreshCodex({ now = Date.now(), codexHome = '', force = false } = {}) {
  if (process.env.AKRON_TEST && !codexHome) return null; // tests never read the owner's real ~/.codex
  if (!force && now - codexReadAt < 60000) return null;
  codexReadAt = now;
  let e = null;
  try { e = readCodexLatest(codexHome ? { codexHome } : {}); } catch (_) { e = null; }
  if (!e) return null;
  load();
  const have = latest.get(CODEX_ACCOUNT);
  if (have && have.at >= e.at) return have;
  return recordEntry(CODEX_ACCOUNT, { label: 'chatgpt', windows: e.windows, facts: e.facts, source: 'codex-log', at: e.at });
}

// ---------- Antigravity (item 84) ----------
// `agy usage --json` is the CLI's own status command (it spends no quota): groups of
// buckets, each with its window ('5h', 'weekly'), the fraction left and when it resets.
const AGY_ACCOUNT = 'antigravity:agy-cli';
const AGY_WINDOWS = { '5h': { name: '5-hour', key: 'five_hour' }, weekly: { name: 'weekly', key: 'seven_day' } };

function agyGroupName(g) {
  const n = String((g && g.name) || '').trim();
  if (/^gemini/i.test(n)) return 'Gemini';
  if (/claude|gpt/i.test(n)) return 'Claude and GPT';
  return n.replace(/\s*models?$/i, '').slice(0, 40);
}

/** `agy usage --json` output → windows (most used first), or null. */
function agyEntry(json, at = Date.now()) {
  const data = json && json.command && json.command.data ? json.command.data : json && json.data ? json.data : json;
  const groups = data && Array.isArray(data.groups) ? data.groups : [];
  const windows = [];
  for (const g of groups) {
    const gname = agyGroupName(g);
    for (const b of Array.isArray(g && g.buckets) ? g.buckets : []) {
      const left = Number(b && b.remaining_fraction);
      if (!Number.isFinite(left)) continue;
      const kind = AGY_WINDOWS[String(b.window || '')] || { name: String(b.window || 'limit'), key: String(b.window || 'limit') };
      const reset = Date.parse(b.reset_time);
      // An unused window reports its reset as 1970: no reset is known.
      const resetAtMs = Number.isFinite(reset) && reset > 946684800000 ? reset : 0;
      const used = clamp01(1 - left);
      windows.push({ name: gname ? `${kind.name} · ${gname}` : kind.name, key: String(b.id || `${kind.key}_${gname}`).slice(0, 60), kind: kind.key, used, resetAtMs, status: left <= 0 ? 'rejected' : '' });
    }
  }
  if (!windows.length) return null;
  return { windows: windows.sort((a, b) => (b.used || 0) - (a.used || 0)), facts: {}, at };
}

let agyReadAt = 0;
let agyFailures = 0;
let agyRunning = null;
let agyTurnSeen = false;
function noteAntigravityTurn() { agyTurnSeen = true; }

function runAgyUsage(bin, { timeoutMs = 20000 } = {}) {
  const { execFileOffThread } = require('./runtimes'); // on Windows the start of a program holds the thread that asks for it
  const env = { ...process.env };
  // An API key turns agy into API mode, where `usage` refuses (exit 2): the subscription is wanted here.
  delete env.GEMINI_API_KEY; delete env.GOOGLE_API_KEY;
  for (const k of Object.keys(env)) if (k.startsWith('CLAUDE')) delete env[k];
  return new Promise((resolve) => {
    execFileOffThread(bin, ['usage', '--json'], { env, timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(String(stdout || ''))); } catch (_) { resolve(null); }
    });
  });
}

async function agyBin() {
  const r = await require('./cli-runner').resolveCliBinary({ id: 'antigravity', cliId: 'antigravity-cli', oauthProvider: 'antigravity', kind: 'cli', transport: 'cli' });
  const bin = r && r.source !== 'missing' ? String(r.bin || '') : '';
  return /(^|[\\/])(agy|antigravity)(\.exe|\.cmd)?$/i.test(bin) ? bin : ''; // the old gemini CLI has no usage command
}

/**
 * Ask agy for its figures: every 10 minutes, a minute after an Antigravity turn, and
 * once an hour after it fails (not signed in, no agy). Never under tests unless a
 * runner is passed. Returns the in-flight promise or null.
 */
function refreshAntigravity({ now = Date.now(), force = false, run = null, resolveBin = null } = {}) {
  if (process.env.AKRON_TEST && !run) return null; // tests never start the real CLI
  if (agyRunning) return agyRunning;
  const gap = agyFailures ? 60 * 60000 : agyTurnSeen ? 60000 : 10 * 60000;
  if (!force && now - agyReadAt < gap) return null;
  agyReadAt = now;
  agyTurnSeen = false;
  agyRunning = (async () => {
    try {
      const bin = resolveBin ? await resolveBin() : await agyBin();
      if (!bin && !run) { agyFailures += 1; return null; }
      const json = run ? await run(bin) : await runAgyUsage(bin);
      const e = agyEntry(json, now);
      if (!e) { agyFailures += 1; return null; }
      agyFailures = 0;
      return recordEntry(AGY_ACCOUNT, { label: 'antigravity', windows: e.windows, facts: e.facts, source: 'agy-usage', at: e.at });
    } catch (_) { agyFailures += 1; return null; } finally { agyRunning = null; }
  })();
  return agyRunning;
}

// ---------- Codex app-server (item 84) ----------
/** The app-server's `account/rateLimits/updated` snapshot (camelCase) → the same shape as the log's. */
function codexSnapshotEntry(snap, at = Date.now()) {
  const s = snap && snap.rateLimits ? snap.rateLimits : snap;
  if (!s || typeof s !== 'object') return null;
  const slot = (w) => (w && typeof w === 'object' ? { used_percent: w.usedPercent, window_minutes: w.windowDurationMins, resets_at: w.resetsAt } : null);
  const c = s.credits && typeof s.credits === 'object' ? { has_credits: s.credits.hasCredits, unlimited: s.credits.unlimited, balance: s.credits.balance } : null;
  return codexEntry({ primary: slot(s.primary), secondary: slot(s.secondary), plan_type: s.planType, credits: c, rate_limit_reached_type: s.rateLimitReachedType }, at);
}
function recordCodexSnapshot(snap, { now = Date.now() } = {}) {
  const e = codexSnapshotEntry(snap, now);
  if (!e) return null;
  return recordEntry(CODEX_ACCOUNT, { label: 'chatgpt', windows: e.windows, facts: e.facts, source: 'codex-app-server', at: e.at });
}

// One subscription can be recorded under two names: a turn on the signed-in account
// ("claude:you_example.com") and a turn through the default CLI ("claude:claude-cli").
// Same vendor and the same reset times for every window: the same subscription (two
// accounts never share a reset to the second). Found by hand, 2 Dec 19:52.
function sameSubscription(a, b) {
  if (String(a.account).split(':')[0] !== String(b.account).split(':')[0]) return false;
  const resets = (e) => new Map(e.windows.filter((w) => w.resetAtMs && w.key).map((w) => [w.key, Math.round(w.resetAtMs / 60000)]));
  const ra = resets(a); const rb = resets(b);
  // The weekly window is the fingerprint: it resets at the same minute for both names of
  // one subscription, while a 5-hour window restarts and moves (hand test, 20:09).
  for (const k of ['seven_day', 'seven_day_opus', 'seven_day_sonnet']) {
    if (ra.has(k) && rb.has(k)) return ra.get(k) === rb.get(k);
  }
  const shared = [...ra.keys()].filter((k) => rb.has(k));
  return shared.length > 0 && shared.every((k) => ra.get(k) === rb.get(k));
}

/** Everything known, freshest first; one row per subscription; a window whose reset has passed shows as reset. */
function list(now = Date.now()) {
  load();
  try { refreshCodex({ now }); } catch (_) {}
  try { refreshAntigravity({ now }); } catch (_) {}
  const rows = [];
  const vendor = (e) => String(e.account).split(':')[0];
  const allPassed = (e) => e.windows.every((w) => w.resetAtMs && w.resetAtMs <= now);
  for (const e of [...latest.values()].sort((a, b) => b.at - a.at)) {
    if (rows.some((r) => sameSubscription(r, e))) continue;
    // An older row of the same vendor whose every window has already reset is last week's
    // copy of a subscription seen since (owner's screenshot 4 Dec 10:01: "claude · weekly ·
    // reset · resets Thu 18:00" under the live claude row): not shown.
    if (allPassed(e) && rows.some((r) => vendor(r) === vendor(e))) continue;
    rows.push(e);
  }
  return rows.map((e) => ({
    ...e,
    // A passed reset reads "reset", with no time (the time is in the past).
    windows: e.windows.map((w) => (w.resetAtMs && w.resetAtMs <= now ? { ...w, used: 0, status: 'reset', resetAtMs: 0, resetWasAtMs: w.resetAtMs } : w)),
  }));
}

// 84 F13 (hand test 4 Dec, 16:49): the rows came freshest first, so the status bar's meters and the
// Plan usage card changed places whenever a reading arrived (Claude first at 16:47:05, Antigravity
// first at 16:49:17 while a Claude turn ran, Claude first again at 16:49:30). Shown in one fixed
// order: Claude, Antigravity, Codex, then the rest by name; two accounts of one vendor stay freshest first.
const VENDOR_RANK = ['claude', 'antigravity', 'gemini', 'chatgpt', 'codex', 'openai'];
function displayOrder(rows) {
  const vendor = (r) => String((r && r.account) || '').split(':')[0].toLowerCase();
  const rank = (v) => { const i = VENDOR_RANK.indexOf(v); return i === -1 ? VENDOR_RANK.length : i; };
  return (Array.isArray(rows) ? rows : []).map((r, i) => ({ r, i, v: vendor(r) })).sort((a, b) => (
    (rank(a.v) - rank(b.v)) || (rank(a.v) === VENDOR_RANK.length ? a.v.localeCompare(b.v) : 0) || (a.i - b.i)
  )).map((x) => x.r);
}

function _reset() { latest.clear(); loaded = true; codexReadAt = 0; agyReadAt = 0; agyFailures = 0; agyRunning = null; agyTurnSeen = false; }
function _reload() { latest.clear(); loaded = false; }

module.exports = { record, recordEntry, onChange, notifyChanged, list, displayOrder, windowsOf, sameSubscription, WINDOW_NAMES, file, windowFromMinutes, codexEntry, readCodexLatest, refreshCodex, CODEX_ACCOUNT, agyEntry, refreshAntigravity, noteAntigravityTurn, AGY_ACCOUNT, codexSnapshotEntry, recordCodexSnapshot, _reset, _reload };
