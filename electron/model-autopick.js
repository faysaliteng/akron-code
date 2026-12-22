'use strict';
// Orchestrator & Swarm → "Pick best models (live test)".
//
// 1. Rank the pool by what each model is good at (capability, from its name),
//    moved within its tier by measured quality (model-quality.js).
// 2. Ping the strongest few per ACCOUNT, live, with the same adapter the agent
//    uses (a one-word reply; tiny). An account that is out of credit, rate
//    limited or signed out fails here, so it is never picked.
// 3. Assign the supervisor and the small / heavy / critical tiers from the
//    models that answered, per preset, spreading each tier across accounts.
// 4. DeepSeek V4.1 (the Auto router) may refine the ranking when its key is
//    saved; its answer is validated against the live list, else the built-in
//    ranking stands.
// Nothing changes until the user presses Apply in the UI.

const PRESETS = {
  quality: { label: 'Best quality', latencyWeight: 0.15 },
  balanced: { label: 'Balanced', latencyWeight: 0.45 },
  fast: { label: 'Fastest', latencyWeight: 0.9 },
  free: { label: 'Free only', latencyWeight: 0.45, freeOnly: true },
};

// Capability 0-100 from the model id. Coarse on purpose: tiers, not a leaderboard.
const RULES = [
  [/fable|opus(?!.*-low)|gpt-?6|\bo3\b|gpt-?5\.[4-9](?!.*mini)|gemini-4-(carbon|argon)-(high|xhigh)|gemini-pro-orchestrator|kimi-k3\.1-pro|glm-5\.[3-9](?!-flash)|grok-4\.[5-9]|deepseek-(reasoner|v4(\.\d)?-pro)/i, 92],
  [/opus.*-low|sonnet-5|gpt-?5(?!.*(mini|nano))|gemini-4-(carbon|argon|neon)|kimi-k3|glm-5|grok-4|deepseek-(chat|v4)|qwen3(\.\d)?-coder|codex/i, 80],
  [/sonnet|gemini-3|kimi-k2|glm-4\.[6-9]|grok|qwen3|nemotron.*ultra|gpt-oss-120b|mistral-large|llama-4/i, 68],
  [/haiku|flash|(?<!ge)mini|nano|lite|small|-low\b|glm-.*flash|gemma|phi|\b[1-9]b\b/i, 45],
];
function capability(model) {
  const m = String(model || '');
  for (const [re, score] of RULES) if (re.test(m)) return score;
  return 55;
}
// Measured quality (model-quality.js: verify passes/fails, reviewer findings, reverts, decayed over
// weeks) moves a model up to ±12 points within its tier. `quality` is a snapshot ({ adjustment(model) });
// null loads the saved one; false switches it off.
function qualitySnapshot(quality) {
  if (quality === false) return { adjustment: () => 0 };
  if (quality && typeof quality.adjustment === 'function') return quality;
  try { return require('./model-quality').snapshot(); } catch (_) { return { adjustment: () => 0 }; }
}
function rankedCapability(model, quality) {
  const q = Number(quality.adjustment(model)) || 0;
  return Math.max(0, Math.min(100, capability(model) + q));
}

function accountOf(r) {
  if (r.oauthProvider) return 'oauth|' + r.oauthProvider;
  const base = String(r.baseURL || '').replace(/\/+$/, '');
  return base ? base + '|' + String(r.apiKey || '').slice(-6) : String(r.model || '');
}
// Hunt 61: the same rule as the rescue order; a paid gateway on port 3001 of another host is not free.
const isFree = (r) => require('./rescue-order').isFreeRow(r);
const keyOf = (r) => accountOf(r) + '#' + String(r.model || '');

// Strongest few per account are worth a live ping; probing all 70+ rows would
// cost minutes for no gain.
function candidates(rows, preset, perAccount = 4, quality = null) {
  const p = PRESETS[preset] || PRESETS.balanced;
  const q = qualitySnapshot(quality);
  const cap = (m) => rankedCapability(m, q);
  const seen = new Set();
  const byAcc = new Map();
  for (const r of rows || []) {
    if (!r || !r.model || r.enabled === false) continue;
    if (p.freeOnly && !isFree(r)) continue;
    const k = keyOf(r);
    if (seen.has(k)) continue;
    seen.add(k);
    const a = accountOf(r);
    if (!byAcc.has(a)) byAcc.set(a, []);
    byAcc.get(a).push(r);
  }
  const out = [];
  for (const list of byAcc.values()) {
    list.sort((x, y) => cap(y.model) - cap(x.model));
    // Keep the top few plus the fastest-looking small one so "small" has options.
    const top = list.slice(0, perAccount);
    const small = list.find((r) => capability(r.model) <= 45 && !top.includes(r));
    out.push(...top, ...(small ? [small] : []));
  }
  return out;
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

// Fixed rules (always enforced, also on DeepSeek's answer):
//  1. Supervisor = the most capable live model; speed only breaks ties.
//  2. Newest generation per family per account (claude-opus-5-5 over
//     claude-opus-4-6); older ones drop a tier.
//  3. Critical is scarce (~25% of live models, at least 1): most swarm work
//     is heavy, so a pile of critical models would leave workers queued on two.
//  4. At least one small model when two or more answered.
//  5. Flat-rate subscriptions go first for critical work; pay-per-token API
//     models are preferred for small, fast work.
const isSubscription = (x) => /^oauth\|/.test(String(x.account || ''));
function familyOf(model) {
  const m = String(model || '').toLowerCase().replace(/-(low|medium|high|xhigh|max|fast)$/, '');
  const fam = m.replace(/[-.]?\d+([-.]\d+)*/g, '').replace(/-+$/, '');
  // A run of 6+ digits is a snapshot date (claude-haiku-4-5-20251001), not a version: counting it made
  // every dated snapshot outrank a genuinely newer undated release (hunt 58).
  const ver = (m.match(/\d+/g) || []).filter((d) => d.length < 6).slice(0, 3).map(Number);
  const v = ver.length ? ver[0] + (ver[1] || 0) / 10 + (ver[2] || 0) / 100 : 0;
  return { fam, v };
}
function effectiveCapability(ok) {
  const best = new Map();
  for (const x of ok) {
    const { fam, v } = familyOf(x.model);
    const k = x.account + '#' + fam;
    if (!best.has(k) || v > best.get(k)) best.set(k, v);
  }
  const out = new Map();
  for (const x of ok) {
    const { fam, v } = familyOf(x.model);
    out.set(x.key, v < best.get(x.account + '#' + fam) ? x.capability - 14 : x.capability);
  }
  return out;
}

/** Pure: tiers + supervisor from live results, under the fixed rules. */
function assign(live, preset, forced = null) {
  const p = PRESETS[preset] || PRESETS.balanced;
  const ok = live.filter((x) => x.ok);
  if (!ok.length) return { supervisorKey: '', tiers: {} };
  const cap = effectiveCapability(ok);
  const maxMs = Math.max(...ok.map((x) => x.ms), 1);
  const speed = (x) => 100 * (1 - x.ms / maxMs);
  const workScore = (x) => (1 - p.latencyWeight) * cap.get(x.key) + p.latencyWeight * speed(x);
  const tiers = {};
  // Rule 1: supervisor by capability (speed breaks ties; must answer < 20 s).
  const bySkill = ok.slice().sort((a, b) => (cap.get(b.key) - cap.get(a.key)) || (isSubscription(b) - isSubscription(a)) || (a.ms - b.ms));
  let sup = (forced && forced.supervisorKey && ok.find((x) => x.key === forced.supervisorKey)) || bySkill.find((x) => x.ms < 20000) || bySkill[0];
  // Rule 3 + 5: a few critical models, strongest first, subscriptions before pay-per-token.
  const critCap = Math.max(1, Math.round(ok.length * 0.25));
  const wantCrit = forced && forced.tiers ? ok.filter((x) => forced.tiers[x.key] === 'critical') : [];
  const critPool = (wantCrit.length ? wantCrit : bySkill.filter((x) => cap.get(x.key) >= 85)).slice()
    .sort((a, b) => (cap.get(b.key) - cap.get(a.key)) || (isSubscription(b) - isSubscription(a)) || (a.ms - b.ms));
  const crit = new Set([sup.key, ...critPool.map((x) => x.key)].slice(0, Math.max(critCap, 1)));
  for (const x of ok) {
    if (crit.has(x.key)) tiers[x.key] = 'critical';
    else if (forced && forced.tiers && forced.tiers[x.key] && forced.tiers[x.key] !== 'critical') tiers[x.key] = forced.tiers[x.key];
    else tiers[x.key] = cap.get(x.key) <= 50 ? 'small' : 'heavy';
  }
  // Rule 4: at least one small; prefer a fast pay-per-token model (rule 5).
  if (ok.length > 1 && !ok.some((x) => tiers[x.key] === 'small')) {
    const cand = ok.filter((x) => tiers[x.key] !== 'critical').sort((a, b) => (isSubscription(a) - isSubscription(b)) || (a.ms - b.ms))[0];
    if (cand) tiers[cand.key] = 'small';
  }
  // Every non-critical tier keeps at least one heavy worker.
  if (ok.length > 2 && !ok.some((x) => tiers[x.key] === 'heavy')) {
    const cand = ok.filter((x) => tiers[x.key] === 'small').sort((a, b) => workScore(b) - workScore(a))[0];
    if (cand) tiers[cand.key] = 'heavy';
  }
  return { supervisorKey: sup.key, tiers };
}

function parseJsonLoose(text) {
  const t = String(text || '');
  const m = /\{[\s\S]*\}/.exec(t);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch (_) { return null; }
}

/**
 * @param {object} o
 * @param {object[]} o.rows       orchestrator.providers
 * @param {string}   [o.preset]   quality | balanced | fast | free
 * @param {(row)=>Promise<{ok:boolean,error?:string}>} o.ping   live one-word request
 * @param {(prompt:string)=>Promise<string>} [o.ask]           your own key's model (Auto-Switch Brain source; optional)
 * @param {string}   [o.askLabel]  who ranks through ask (default "DeepSeek V4.1")
 * @param {(req:object)=>Promise<{supervisor:string,tiers:object}>} [o.rank]  akroncode.dev's ranking when no key (optional)
 * @param {(evt)=>void} [o.onProgress]
 */
async function autopick({ rows, preset = 'balanced', ping, ask, rank, askLabel = '', rules = '', onProgress = () => {}, concurrency = 6, timeoutMs = 25000, quality = null } = {}) {
  const asker = String(askLabel || '').trim() || 'DeepSeek V4.1';
  const q = qualitySnapshot(quality);
  const cands = candidates(rows, preset, 4, q);
  let done = 0;
  const live = await pool(cands, concurrency, async (r) => {
    const t0 = Date.now();
    let res;
    try {
      res = await Promise.race([
        Promise.resolve(ping(r)),
        new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: `no reply in ${Math.round(timeoutMs / 1000)}s` }), timeoutMs)),
      ]);
    } catch (e) { res = { ok: false, error: String((e && e.message) || e) }; }
    const item = {
      key: keyOf(r), model: r.model, account: accountOf(r), provider: r.oauthProvider || r.baseURL || '',
      ok: !!(res && res.ok), ms: Date.now() - t0, error: res && !res.ok ? String(res.error || 'failed').slice(0, 160) : '',
      capability: rankedCapability(r.model, q),
      quality: Number(q.adjustment(r.model)) || 0,
    };
    done += 1;
    onProgress({ done, total: cands.length, item });
    return item;
  });
  let { supervisorKey, tiers } = assign(live, preset);
  let by = 'built-in ranking';
  let note = '';
  let needsKey = false;
  // No key of your own: akroncode.dev ranks them (owner, 2 Dec: "it is supposed to come from
  // akroncode.dev"). Only anonymous ids, model names and reply times leave this computer.
  if (typeof ask !== 'function' && typeof rank === 'function' && live.filter((x) => x.ok).length >= 2) {
    try {
      const ok = live.filter((x) => x.ok);
      const accounts = new Map();
      const idOf = new Map();
      const models = ok.slice(0, 40).map((x, i) => {
        if (!accounts.has(x.account)) accounts.set(x.account, `A${accounts.size + 1}`);
        idOf.set(`m${i + 1}`, x.key);
        return { id: `m${i + 1}`, model: x.model, account: accounts.get(x.account), sub: isSubscription(x), ms: x.ms, capability: x.capability };
      });
      const j = await rank({ preset, models, rules: String(rules || '').trim() });
      if (j && idOf.has(j.supervisor) && j.tiers && typeof j.tiers === 'object') {
        const t2 = {};
        for (const [id, v] of Object.entries(j.tiers)) if (idOf.has(id) && ['small', 'heavy', 'critical'].includes(v)) t2[idOf.get(id)] = v;
        ({ supervisorKey, tiers } = assign(live, preset, { supervisorKey: idOf.get(j.supervisor), tiers: t2 }));
        by = 'Akron (akroncode.dev)';
      } else note = 'Akron\'s ranking gave no usable answer; built-in ranking used';
    } catch (e) {
      // Item 46p: Akron's hosted ranking is Pro only; without Pro, accounts rank with their own key.
      if (e && (e.code === 'router_paid_only' || e.code === 'paid_plan_required')) {
        needsKey = true;
        note = 'Akron\'s hosted decision maker is part of Pro ($10/month or $96/year), so the built-in ranking was used. Add a key of your own in Settings → Orchestrator & Swarm → Auto-Switch Brain to rank with a model';
      } else note = 'Akron\'s ranking is unavailable (' + String((e && e.message) || e).slice(0, 80) + '); built-in ranking used';
    }
  }
  if (typeof ask === 'function' && live.some((x) => x.ok)) {
    try {
      // Hunt 58: only anonymous account labels leave the computer. The real account of an API-key row ends
      // in the key's last 6 characters, and the row key embeds it, so neither goes into the prompt.
      const labels = new Map();
      const keyOfId = new Map();
      const okList = live.filter((x) => x.ok).map((x) => {
        if (!labels.has(x.account)) labels.set(x.account, `${isSubscription(x) ? 'oauth' : 'api'}-A${labels.size + 1}`);
        const id = `${labels.get(x.account)}#${x.model}`;
        keyOfId.set(id, x.key);
        return { key: id, model: x.model, account: labels.get(x.account), ms: x.ms, capability: x.capability };
      });
      const prompt = `You assign models to roles for a multi-agent coding team. Preset: ${PRESETS[preset] ? PRESETS[preset].label : preset}.
Every model below answered a live test just now (ms = reply time). Pick ONE supervisor (strongest planner/reviewer) and give each model a tier:
critical = architecture, security, review; heavy = implementation; small = quick, cheap work. Spread each tier across different accounts when you can.
Fixed rules: the supervisor is the most capable model (speed only breaks ties); keep critical to about a quarter of the models; prefer the newest version of a model family; flat-rate subscriptions (account starts with oauth) for critical work, pay-per-token API models for small fast work.${String(rules || '').trim() ? `
PICKER INSTRUCTIONS (PICKER.md, follow them):
${String(rules).trim().slice(0, 6000)}` : ''}
Reply with JSON only: {"supervisor":"<key>","tiers":{"<key>":"small|heavy|critical"}}
MODELS: ${JSON.stringify(okList)}`;
      const j = parseJsonLoose(await ask(prompt));
      const valid = new Set(okList.map((x) => x.key));
      if (j && valid.has(j.supervisor) && j.tiers && typeof j.tiers === 'object') {
        const t2 = {};
        for (const [k, v] of Object.entries(j.tiers)) if (valid.has(k) && ['small', 'heavy', 'critical'].includes(v)) t2[keyOfId.get(k)] = v;
        if (Object.keys(t2).length >= Math.ceil(valid.size / 2)) {
          // DeepSeek's choice, with the fixed rules applied on top.
          ({ supervisorKey, tiers } = assign(live, preset, { supervisorKey: keyOfId.get(j.supervisor), tiers: t2 }));
          by = asker;
        } else note = `${asker} tiered too few models; built-in ranking used`;
      } else note = `${asker} gave no usable answer; built-in ranking used`;
    } catch (e) { note = `${asker} unavailable (` + String((e && e.message) || e).slice(0, 100) + '); built-in ranking used'; }
  }
  const results = live.map((x) => ({ ...x, tier: x.ok ? tiers[x.key] || 'heavy' : null, supervisor: x.key === supervisorKey }));
  return { ok: true, preset, by, note, ...(needsKey ? { needsKey: true } : {}), supervisorKey, tested: results.length, live: results.filter((x) => x.ok).length, results };
}

/** Pure: the orchestrator after Apply. Live models are ticked with their tier;
 *  models that failed the test are unticked (kept in the list); the supervisor
 *  becomes the active row. Untested rows are left as they were. */
function applyToOrchestrator(orch, pick) {
  const byKey = new Map((pick.results || []).map((x) => [x.key, x]));
  const providers = (orch && Array.isArray(orch.providers) ? orch.providers : []).map((r) => {
    const x = byKey.get(keyOf(r));
    if (!x) return r;
    return x.ok ? { ...r, enabled: true, tier: x.tier || r.tier } : { ...r, enabled: false };
  });
  const supIdx = providers.findIndex((r) => keyOf(r) === pick.supervisorKey);
  return { ...(orch || {}), enabled: true, providers, activeIndex: supIdx >= 0 ? supIdx : (orch && orch.activeIndex) || 0 };
}

// ~/.autobot/PICKER.md: the picker's own instructions (like AGENTS.md for the
// agent). DeepSeek V4.1 reads the whole file on every run; the fixed rules in
// assign() are enforced in code either way, so an edit can't produce a broken team.
const DEFAULT_PICKER_MD = `# Model picker instructions

These instructions brief the model picker (Settings → Orchestrator & Swarm →
Pick best models). DeepSeek V4.1 reads this whole file every time you press
Test & pick. Edit "Your preferences" freely; Reset to default restores this file.

## How the team is built (always enforced)
- Only models that answer the live test right now can be picked. An account that
  is out of credit, rate limited or signed out is left out.
- The supervisor plans, assigns and reviews everything: it is the most capable
  live model. Speed only breaks ties.
- critical (architecture, security, review) is kept to about a quarter of the
  models; most swarm work is heavy (implementation); small is quick, cheap work.
- The newest version of a model family wins on the same account
  (claude-opus-5-5 before claude-opus-4-6).
- Each tier is spread across different accounts, so no single subscription
  becomes the bottleneck.
- Flat-rate subscriptions (Claude Max, Cursor, ChatGPT, Antigravity…) go first
  for critical work; pay-per-token API models are preferred for small, fast work.

## Your preferences
- (example) Prefer Cursor models for coding subtasks.
- (example) Never use Opus for small work.
- (example) A verifier must run on a different provider than the hunters it checks.
`;
function pickerFile() {
  return process.env.AKRON_PICKER_MD || require('path').join(process.env.AUTOBOT_HOME || require('path').join(require('os').homedir(), '.autobot'), 'PICKER.md');
}
function readPickerRules() {
  try { return require('fs').readFileSync(pickerFile(), 'utf8'); } catch (_) { return DEFAULT_PICKER_MD; }
}
/** Save the instructions; null or '' restores the default. */
function writePickerRules(text) {
  const fs = require('fs');
  const file = pickerFile();
  fs.mkdirSync(require('path').dirname(file), { recursive: true });
  const body = text == null || !String(text).trim() ? DEFAULT_PICKER_MD : String(text).slice(0, 20000);
  fs.writeFileSync(file, body);
  return { ok: true, file, text: body, isDefault: body === DEFAULT_PICKER_MD };
}

module.exports = { rankedCapability, qualitySnapshot, autopick, assign, familyOf, readPickerRules, writePickerRules, pickerFile, DEFAULT_PICKER_MD, candidates, capability, applyToOrchestrator, keyOf, PRESETS };
