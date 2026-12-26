'use strict';
// Item 84 F4 (owner, 4 Dec 11:13: "why cursor and all other plans are not showing? only 3? grok
// not showing also.."; 11:2x: "also kimi zai and others .. all providers"). Plan usage listed only
// the three subscriptions whose CLI hands its limits to other programs (Claude, Codex, Antigravity,
// electron/plan-usage.js). Now every provider Akron has an account for gets a row:
//
//   Z.ai (API key)      the GLM Coding Plan's own figures: Z.ai's quota endpoint (the one its usage
//                       page reads), asked with the owner's own Z.ai API key. Percentages and resets
//                       only; Z.ai does not give absolute limits, so none are made up.
//   Kimi (API key)      the Moonshot platform's documented balance endpoint, with the owner's key.
//   everything else     (Grok, Cursor, Copilot, Kimi Code signed in through its CLI, Gemini…) a row
//                       that says where its limits are (inside its own window, /usage), plus "at its
//                       limit · lifts …" whenever Akron saw that provider hit a limit (limit-ledger).
//
// Checked 4 Dec: `grok usage --json` exists but answers "can't show your plan's usage here yet. Run
// /usage inside grok instead"; Cursor's and Copilot's CLIs have no usage command; Gemini's /stats is
// only inside its window. A CLI's own sign-in tokens are never read and no CLI's private endpoint is
// called (the boundary electron/plan-usage.js keeps): only keys the owner gave Akron are used,
// and only against that provider's own API.

const ZAI_HOSTS = { global: 'api.z.ai', cn: 'open.bigmodel.cn' };
const ZAI_QUOTA_PATH = '/api/monitor/usage/quota/limit';
const MOONSHOT_BALANCE_URL = 'https://api.moonshot.ai/v1/users/me/balance';
const EVERY_MS = 10 * 60000;
const AFTER_FAIL_MS = 60 * 60000;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined));
const toMs = (v) => { const n = num(v); if (!(n > 0)) return 0; return n < 1e12 ? n * 1000 : n; };

/**
 * Z.ai's quota reply → plan-usage windows. Its limits list carries, per window, a type, a unit and
 * a number: TOKENS_LIMIT unit 3 number 5 = the 5-hour window, TOKENS_LIMIT unit 6 number 1 = weekly,
 * TIME_LIMIT = tool calls (web search, reader) per month. `percentage` is 0–100.
 */
function zaiEntry(body, at = Date.now()) {
  const b = body && typeof body === 'object' ? body : null;
  if (!b || (b.success === false) || (b.code != null && Number(b.code) !== 200)) return null;
  const d = b.data && typeof b.data === 'object' ? b.data : null;
  const limits = d && Array.isArray(d.limits) ? d.limits : null;
  if (!limits) return null;
  const windows = [];
  for (const l of limits) {
    if (!l || typeof l !== 'object') continue;
    const pct = num(l.percentage);
    const resetAtMs = toMs(l.nextResetTime);
    let name = '';
    let key = '';
    if (l.type === 'TOKENS_LIMIT' && num(l.unit) === 3 && num(l.number) === 5) { name = '5-hour'; key = 'five_hour'; }
    else if (l.type === 'TOKENS_LIMIT' && num(l.unit) === 6 && num(l.number) === 1) { name = 'weekly'; key = 'seven_day'; }
    else if (l.type === 'TOKENS_LIMIT') { name = 'tokens'; key = `tokens_${num(l.unit) || 0}_${num(l.number) || 0}`; }
    else if (l.type === 'TIME_LIMIT') { name = 'tool calls (month)'; key = 'tools_month'; }
    else continue;
    if (pct == null && num(l.currentValue) == null) continue;
    const total = num(l.usage);
    const used = pct != null ? Math.max(0, Math.min(1, pct / 100)) : (total ? Math.max(0, Math.min(1, num(l.currentValue) / total)) : null);
    const w = { name, key, used, resetAtMs, status: used != null && used >= 1 ? 'rejected' : 'allowed' };
    if (key === 'tools_month' && total) w.detail = `${num(l.currentValue) || 0} of ${total}`;
    windows.push(w);
  }
  if (!windows.length) return null;
  const facts = {};
  if (typeof d.level === 'string' && d.level.trim()) facts.plan = `GLM Coding ${d.level.trim()[0].toUpperCase()}${d.level.trim().slice(1)}`;
  return { windows, facts, at };
}

/** Moonshot's balance reply → facts (no windows: a pay-as-you-go key has a balance, not a limit). */
function moonshotEntry(body, at = Date.now()) {
  const b = body && typeof body === 'object' ? body : null;
  const d = b && b.data && typeof b.data === 'object' ? b.data : null;
  if (!d || num(d.available_balance) == null) return null;
  const money = (n) => `$${num(n).toFixed(2)}`;
  const parts = [`${money(d.available_balance)} left`];
  if (num(d.voucher_balance) > 0) parts.push(`${money(d.voucher_balance)} of it vouchers`);
  return { windows: [], facts: { plan: 'API key', credits: parts.join(' · ') }, at };
}

async function getJson(url, headers, { fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { headers: { Accept: 'application/json', ...headers }, signal: ac.signal });
    if (!r || !r.ok) return null;
    return await r.json();
  } catch (_) { return null; } finally { clearTimeout(t); }
}

/** Z.ai: the raw key goes in Authorization with no "Bearer" (that is how Z.ai's endpoint reads it). */
async function fetchZai(apiKey, { host = ZAI_HOSTS.global, base = '', fetchImpl, now = Date.now() } = {}) {
  if (!apiKey) return null;
  const url = `${base || `https://${host}`}${ZAI_QUOTA_PATH}`;
  return zaiEntry(await getJson(url, { Authorization: apiKey, 'Accept-Language': 'en-US,en' }, { fetchImpl }), now);
}
async function fetchMoonshot(apiKey, { url = MOONSHOT_BALANCE_URL, fetchImpl, now = Date.now() } = {}) {
  if (!apiKey) return null;
  return moonshotEntry(await getJson(url, { Authorization: `Bearer ${apiKey}` }, { fetchImpl }), now);
}

// ---------- 84 F8 (owner, 4 Dec 11:38: "why all useage not showing ? no endpoints in cli?") ----------
// Checked 4 Dec against each provider's own source and docs (docs/test-rounds/item-84.md, F8):
//   Kimi Code   its open-source CLI's /usage asks GET <base>/usages (packages/oauth/src/managed-usage.ts);
//               a Kimi Code API key (sk-kimi-…) is answered there too. 5-hour, weekly and monthly.
//   Copilot     GitHub's documented billing API: /users/{login}/settings/billing/ai_credit/usage (monthly
//               plans, since June 2026) or …/premium_request/usage, with a token the owner made (Plan:
//               read) or the GitHub CLI's own sign-in once it has the "user" scope. Use only, no allowance.
//   Grok        its own `grok usage --json` (BillingConfig: creditUsagePercent, currentPeriod); on the
//               CLI's shell route it refuses ("can't show your plan's usage here yet"), so Akron asks it
//               every 10 minutes and shows the figures as soon as it answers.
const KIMI_CODE_USAGES_URL = 'https://api.kimi.com/coding/v1/usages';
const GITHUB_API = 'https://api.github.com';
const GITHUB_API_VERSION = '2026-03-10';
const dateMs = (v) => (typeof v === 'string' && v && !/^\d+$/.test(v) ? (Date.parse(v) || 0) : toMs(v));

/** Kimi Code's usages reply → windows (used_ratio is 0–1) and its extra-usage wallet. */
function kimiCodeEntry(body, at = Date.now()) {
  const u = body && typeof body === 'object' && body.usages && typeof body.usages === 'object' ? body.usages : null;
  if (!u) return null;
  const windows = [];
  for (const [field, name, key] of [['limit_5h', '5-hour', 'five_hour'], ['limit_7d', 'weekly', 'seven_day'], ['limit_month_total', 'month', 'month_total'], ['limit_month_code', 'month (code)', 'month_code']]) {
    const e = u[field];
    const r = e && typeof e === 'object' ? num(e.used_ratio) : undefined;
    if (r == null) continue;
    const used = Math.max(0, Math.min(1, r));
    windows.push({ name, key, used, resetAtMs: dateMs(e.reset_time), status: used >= 1 ? 'rejected' : 'allowed' });
  }
  if (!windows.length) return null;
  const facts = { plan: 'Kimi Code' };
  const w = body.boosterWallet && body.boosterWallet.balance;
  if (w && w.type === 'BOOSTER' && num(w.amountLeft) != null) facts.credits = `$${(num(w.amountLeft) / 1e8).toFixed(2)} extra usage left`; // fixed point: 1e6 per cent
  return { windows, facts, at };
}
async function fetchKimiCode(apiKey, { url = KIMI_CODE_USAGES_URL, fetchImpl, now = Date.now() } = {}) {
  if (!apiKey) return null;
  return kimiCodeEntry(await getJson(url, { Authorization: `Bearer ${apiKey}` }, { fetchImpl }), now);
}

/**
 * GitHub's billing usage report → this month's Copilot use. It gives use only: what the plan's
 * allowance covered (discount) and what was paid beyond it (net), never the allowance itself.
 */
function copilotEntry(body, at = Date.now()) {
  const items = body && Array.isArray(body.usageItems) ? body.usageItems : null;
  if (!items) return null;
  const mine = items.filter((i) => i && /copilot/i.test(`${i.product || ''} ${i.sku || ''}`));
  const by = new Map();
  for (const i of mine) {
    const unit = String(i.unitType || 'units').toLowerCase();
    const t = by.get(unit) || { gross: 0, paid: 0, money: 0 };
    t.gross += num(i.grossQuantity) || 0; t.paid += num(i.netQuantity) || 0; t.money += num(i.netAmount) || 0;
    by.set(unit, t);
  }
  const round = (n) => (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10);
  const parts = [];
  let short = '';
  for (const [unit, t] of by) {
    const what = /request/.test(unit) ? 'premium requests' : /credit/.test(unit) ? 'AI credits' : unit;
    if (!short) short = `${round(t.gross)} ${what} this month`;
    parts.push(`${round(t.gross)} ${what}${t.money > 0.004 ? ` · $${t.money.toFixed(2)} beyond the plan` : ''}`);
  }
  // `use`, not `credits`: this is what was used this month (Settings: "This month: …").
  return { windows: [], facts: { plan: 'GitHub billing', use: parts.length ? parts.join(' · ') : 'none used', useShort: short || 'none used this month' }, at };
}
function githubMonth(now) { const d = new Date(now); return `year=${d.getUTCFullYear()}&month=${d.getUTCMonth() + 1}`; }
async function fetchCopilotWithToken(token, { fetchImpl, now = Date.now(), base = GITHUB_API } = {}) {
  if (!token) return null;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': GITHUB_API_VERSION };
  const me = await getJson(`${base}/user`, headers, { fetchImpl });
  const login = me && typeof me.login === 'string' ? me.login : '';
  if (!/^[A-Za-z0-9-]{1,39}$/.test(login)) return null;
  for (const kind of ['ai_credit', 'premium_request']) {
    const e = copilotEntry(await getJson(`${base}/users/${login}/settings/billing/${kind}/usage?${githubMonth(now)}`, headers, { fetchImpl }), now);
    if (e) return e;
  }
  return null;
}

/** `grok usage --json` (a BillingConfig, maybe under `config`) → the billing period's window. */
function grokEntry(body, at = Date.now()) {
  const c = body && typeof body === 'object' ? (body.config && typeof body.config === 'object' ? body.config : body) : null;
  const pct = c ? num(c.creditUsagePercent) : undefined;
  if (pct == null) return null;
  const used = Math.max(0, Math.min(1, pct / 100));
  const p = c.currentPeriod && typeof c.currentPeriod === 'object' ? c.currentPeriod : {};
  return { windows: [{ name: 'month', key: 'billing_period', used, resetAtMs: dateMs(p.end), status: used >= 1 ? 'rejected' : 'allowed' }], facts: {}, at };
}

/** Run an official CLI with its own sign-in (no CLAUDE_* env); resolves { ok, stdout, stderr }. */
function runCli(bin, args, { timeoutMs = 20000 } = {}) {
  const { execFileOffThread } = require('./runtimes'); // on Windows the start of a program holds the thread that asks for it
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('CLAUDE')) delete env[k];
  return new Promise((resolve) => {
    execFileOffThread(bin, args, { env, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}
const parseJson = (s) => { try { return JSON.parse(s); } catch (_) { return null; } };

const cliState = { readAt: 0, running: null, grok: '', gh: '' }; // grok: '', 'refused', 'ok'; gh: '', 'scope', 'ok'

// Item 84 F11 (hand test 4 Dec, 14:06): after a start Copilot's row read "on github.com" until the
// first check came back, then "gh auth refresh -s user". What the CLIs last answered is kept beside
// the figures (<AUTOBOT_HOME>/plan-usage-cli.json, two words), so a row starts as it was left and the
// next check updates it.
const CLI_WORDS = { grok: ['', 'refused', 'ok'], gh: ['', 'scope', 'ok'] };
let cliLoaded = false;
function cliFile() {
  const fs = require('fs'); const os = require('os'); const path = require('path'); // eslint-disable-line global-require
  return { fs, path, file: path.join(process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot'), 'plan-usage-cli.json') };
}
function loadCli() {
  if (cliLoaded) return;
  cliLoaded = true;
  try {
    const { fs, file } = cliFile();
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const k of Object.keys(CLI_WORDS)) if (j && CLI_WORDS[k].includes(j[k])) cliState[k] = j[k];
  } catch (_) {}
}
function saveCli() {
  try {
    const { fs, path, file } = cliFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ grok: cliState.grok, gh: cliState.gh }));
  } catch (_) {}
}

/**
 * Ask the official CLIs every 10 minutes: `grok usage --json` when Grok is signed in, and `gh api`
 * (GitHub's documented billing usage, with the GitHub CLI's own sign-in) when Copilot is signed in
 * and no Copilot token was given. Never under tests unless `run` is passed.
 */
function refreshCliUsage({ record, changed = null, now = Date.now(), force = false, run = null, which = null, grok: askGrok = true, copilot: askGh = true, haveCopilotToken = false } = {}) {
  if (process.env.AKRON_TEST && !run) return null;
  loadCli();
  if (cliState.running) return cliState.running;
  if (!force && now - cliState.readAt < EVERY_MS) return null;
  cliState.readAt = now;
  const exec = run || runCli;
  const find = which || ((b) => require('./cli-runner').whichOnPath(b));
  const was = `${cliState.grok} ${cliState.gh}`;
  // Hunt 58: `running` is cleared on the returned promise, after it is stored. With neither grok nor gh on
  // PATH the body never awaits, so an inner `finally` ran BEFORE the assignment and left a settled promise in
  // `running` for good, which blocked every later refresh (force too) until a restart.
  const job = (async () => {
    let n = 0;
    try {
      const grok = askGrok ? find('grok') : '';
      if (grok) {
        const r = await exec(grok, ['usage', '--json']);
        const e = r.ok ? grokEntry(parseJson(r.stdout), now) : null;
        cliState.grok = e ? 'ok' : (/can't show your plan's usage here yet/i.test(r.stderr) ? 'refused' : '');
        if (e) { n += 1; record('grok:cli', { label: 'grok', windows: e.windows, facts: e.facts, source: 'grok-usage', at: e.at }); }
      }
      const tokenGiven = typeof haveCopilotToken === 'function' ? haveCopilotToken() : haveCopilotToken;
      if (tokenGiven) cliState.gh = ''; // the given token is used instead: the GitHub CLI's answer no longer applies
      const gh = askGh && !tokenGiven ? find('gh') : '';
      if (gh) {
        const who = await exec(gh, ['api', 'user', '--jq', '.login']);
        const login = who.ok ? who.stdout.trim() : '';
        if (/^[A-Za-z0-9-]{1,39}$/.test(login)) {
          let e = null; let scope = false;
          for (const kind of ['ai_credit', 'premium_request']) {
            const r = await exec(gh, ['api', '-H', `X-GitHub-Api-Version: ${GITHUB_API_VERSION}`, `/users/${login}/settings/billing/${kind}/usage?${githubMonth(now)}`]);
            if (/needs the "user" scope/i.test(r.stderr)) scope = true;
            e = r.ok ? copilotEntry(parseJson(r.stdout), now) : null;
            if (e) break;
          }
          cliState.gh = e ? 'ok' : (scope ? 'scope' : '');
          if (e) { n += 1; record('copilot:github', { label: 'copilot', windows: e.windows, facts: e.facts, source: 'github-billing', at: e.at }); }
        }
      }
      return n;
    } catch (_) { return n; } finally {
      saveCli();
      if (changed && `${cliState.grok} ${cliState.gh}` !== was) { try { changed(); } catch (_) {} } // 84 F12
    }
  })();
  cliState.running = job;
  job.then(() => { if (cliState.running === job) cliState.running = null; }, () => { if (cliState.running === job) cliState.running = null; });
  return job;
}

// ---------- the keyed providers, asked every 10 minutes ----------
const state = { readAt: 0, failures: 0, running: null };

/**
 * Ask each keyed provider for its figures and record them (plan-usage.js recordEntry), every 10
 * minutes (an hour after a failure). `keys()` lists { provider, account, apiKey }; never under
 * tests unless `fetchImpl` is passed.
 */
function refreshKeyed({ keys, record, now = Date.now(), force = false, fetchImpl = null, zaiBase = '', moonshotUrl = '' } = {}) {
  if (process.env.AKRON_TEST && !fetchImpl) return null; // tests never reach the real providers
  if (state.running) return state.running;
  const gap = state.failures ? AFTER_FAIL_MS : EVERY_MS;
  if (!force && now - state.readAt < gap) return null;
  state.readAt = now;
  const job = (async () => {
    let ok = 0; let tried = 0;
    try {
      const list = (await keys()) || [];
      for (const k of list) {
        if (!k || !k.apiKey) continue;
        tried += 1;
        const opts = { fetchImpl: fetchImpl || undefined, now };
        const e = k.provider === 'zai' ? await fetchZai(k.apiKey, { ...opts, base: zaiBase || process.env.AKRON_ZAI_QUOTA_BASE || '' })
          : k.provider === 'kimi' && /^sk-kimi-/.test(k.apiKey) ? await fetchKimiCode(k.apiKey, { ...opts, url: process.env.AKRON_KIMI_CODE_USAGES_URL || KIMI_CODE_USAGES_URL }) // a Kimi Code key (F8)
            : k.provider === 'kimi' ? await fetchMoonshot(k.apiKey, { ...opts, url: moonshotUrl || process.env.AKRON_MOONSHOT_BALANCE_URL || MOONSHOT_BALANCE_URL })
              : k.provider === 'copilot' ? await fetchCopilotWithToken(k.apiKey, { ...opts, base: process.env.AKRON_GITHUB_API || GITHUB_API }) // F8
                : null;
        if (!e) continue;
        ok += 1;
        record(`${k.provider}:${k.account || 'api-key'}`, { label: k.provider, windows: e.windows, facts: e.facts, source: `${k.provider}-api`, at: e.at });
      }
      state.failures = tried && !ok ? state.failures + 1 : 0;
      return ok;
    } catch (_) { state.failures += 1; return 0; }
  })();
  // Cleared after it is stored (the refreshCliUsage bug, hunt 58), so a body that never awaits cannot wedge it.
  state.running = job;
  job.then(() => { if (state.running === job) state.running = null; }, () => { if (state.running === job) state.running = null; });
  return job;
}

// ---------- every other provider: where its limits are ----------
const WHERE = {
  grok: 'Grok shows its plan limit inside grok: type /usage there.',
  cursor: "Cursor shows its limits only in Cursor's own app (Settings → Usage) and on cursor.com; its CLI gives no figures, and its usage API is for team admins only.",
  copilot: 'Copilot shows its use on github.com (Settings → Copilot). With the GitHub CLI signed in with the "user" permission, or a GitHub token with the "Plan" (read) permission in the GitHub key box under Copilot, this month\'s use shows here.',
  kimi: 'Kimi Code shows its 5-hour and weekly limits only inside kimi: type /usage there; its CLI gives them to no other program yet. A Kimi Code API key (sk‑kimi‑…) in Akron shows its 5-hour, weekly and monthly figures here, and a Moonshot platform key its balance.',
  gemini: 'Gemini CLI shows its usage only inside its own window: type /stats there; it gives no figures to other programs.',
  zai: 'Add your Z.ai API key in Settings → Models & Accounts and its 5-hour and weekly figures show here.',
  claude: 'No limits yet: Claude Code reports them during a chat turn.',
  chatgpt: 'No limits yet: Codex reports them during a chat turn.',
  antigravity: 'No limits yet: Akron asks agy for them every 10 minutes and after each Antigravity turn.',
};
/** What the CLIs answered last changes two notes (F8). F10 (hand test 12:02): plain text, so no
 *  backticks (they showed as they are), and no "in Settings" in a note that Settings shows. */
function noteFor(id) {
  loadCli();
  if (id === 'grok' && cliState.grok === 'refused') return 'Grok shows its plan limit only inside grok: type /usage there. Akron asks its "grok usage --json" command every 10 minutes; on this computer it still answers that it can\'t show plan usage here, and the figures show here as soon as it does.';
  if (id === 'copilot' && cliState.gh === 'scope') return 'Copilot\'s monthly use comes from GitHub\'s billing API, and the GitHub CLI\'s sign-in can\'t read it yet. Run "gh auth refresh -h github.com -s user" once in a terminal (it adds the "user" permission), or paste a GitHub token with the "Plan" (read) permission in the GitHub key box under Copilot.';
  return WHERE[id];
}
function shortFor(id) {
  loadCli();
  if (id === 'copilot' && cliState.gh === 'scope') return 'after one more GitHub sign-in';
  return WHERE_SHORT[id];
}

/** The same, short, for the narrow Environment panel. */
const WHERE_SHORT = {
  claude: 'after your next message',
  chatgpt: 'after your next message',
  antigravity: 'being asked for',
  grok: 'type /usage in Grok',
  cursor: "in Cursor's app",
  copilot: 'on github.com',
  kimi: 'type /usage in Kimi',
  gemini: 'type /stats in Gemini',
  zai: 'add a Z.ai key',
};

/** The limit Akron saw this provider hit, from the ledger (soonest reset first), or null. */
function limitOf(provider, ledger, now) {
  for (const e of Array.isArray(ledger) ? ledger : []) {
    const owner = String((e && (e.label || e.key)) || '').replace(/^bill\|/, '').split(/[:|]/)[0].toLowerCase();
    if (owner !== provider) continue;
    if (Number(e.resetAtMs) > 0 && Number(e.resetAtMs) <= now) continue;
    return { why: String(e.why || 'usage limit reached'), resetAtMs: Number(e.resetAtMs) || 0 };
  }
  return null;
}

/**
 * One row per provider with an account and no figures yet: { account: '<provider>:info', info: true,
 * label, note, limit, windows: [] }. `providers` is provider-oauth's status().providers.
 */
function infoRows({ providers = [], rows = [], ledger = [], now = Date.now() } = {}) {
  const have = new Set(rows.map((r) => String(r.account || '').split(':')[0].toLowerCase()));
  const out = [];
  for (const p of providers) {
    if (!p || !p.id) continue;
    const accts = Array.isArray(p.accounts) ? p.accounts : [];
    if (!accts.some((a) => a && !a.needsSignIn)) continue;
    if (have.has(p.id)) continue;
    const limit = limitOf(p.id, ledger, now);
    out.push({
      account: `${p.id}:info`,
      label: p.id,
      info: true,
      note: noteFor(p.id) || `${p.label || p.id} shows its limits only in its own window.`,
      short: shortFor(p.id) || 'shown only in its own app',
      windows: limit ? [{ name: 'limit', key: 'ledger', used: 1, status: 'rejected', resetAtMs: limit.resetAtMs }] : [],
      ...(limit ? { limit } : {}),
      at: now,
    });
  }
  return out;
}

function _reset() { state.readAt = 0; state.failures = 0; state.running = null; cliState.readAt = 0; cliState.running = null; cliState.grok = ''; cliState.gh = ''; cliLoaded = true; }

module.exports = { zaiEntry, moonshotEntry, kimiCodeEntry, copilotEntry, grokEntry, fetchZai, fetchMoonshot, fetchKimiCode, fetchCopilotWithToken, refreshKeyed, refreshCliUsage, infoRows, limitOf, noteFor, shortFor, WHERE, WHERE_SHORT, ZAI_QUOTA_PATH, MOONSHOT_BALANCE_URL, KIMI_CODE_USAGES_URL, GITHUB_API, _reset };
