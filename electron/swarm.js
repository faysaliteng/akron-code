'use strict';
// Supervisor-led multi-agent swarm with complexity-based model routing.
//
// This is the local equivalent of what the Example app/Claude Code do when a
// task is big enough to need a team: a *lead* model (the supervisor) reads the
// goal, splits it into independent subtasks, tags each subtask with a
// complexity tier, the host routes every subtask to the model tier that fits it
// (small/cheap for mechanical work, frontier for heavy or critical work), the
// subtasks run concurrently on *different* models, and finally the supervisor
// reviews the results and merges them into one answer.
//
// Nothing here imports llm.js. The caller injects `runAgent`, which keeps this
// module pure and testable, and avoids a require cycle.

const fs = require('fs');
const path = require('path');
const os = require('os');
const { gitRun, prepareLane, laneNote, releasePort, releaseLane } = require('./lanes');
const TIER_RANK = { small: 0, heavy: 1, critical: 2 };
const router = require('./orch-router');
const gate = require('./provider-gate');
const usageEstimator = require('./usage-estimator');
const modeCollab = require('./mode-collab');
const cliRunner = require('./cli-runner');
const swarmTools = require('./swarm-tools');
const swarmRouting = require('./swarm-routing'); // Team & Routing board (Mission Control)
const swarmSkills = require('./swarm-skills'); // matching installed skills/personas per subtask
const swarmRules = require('./swarm-rules'); // ~/.autobot/SWARM.md
const swarmCost = require('./swarm-cost'); // the optional dollar budget
const swarmState = require('./swarm-state'); // saved run state: resume a stopped worker or swarm
const TRANSCRIPT_SAVE_MS = Number(process.env.AKRON_SWARM_TRANSCRIPT_SAVE_MS) || 15000; // running transcript to disk (hard-kill safe)
const swarmControl = require('./swarm-control'); // the board's Stop / Resume for one worker
const swarmVerify = require('./swarm-verify'); // checks a worker's work before it is marked done

const TRIVIAL_CONVO_RE = /^(hi+|hello+|hey+|yo|sup|ping|test|ok|okay|thanks|thank you|thx|good\s+(?:morning|afternoon|evening)|how\s+are\s+you\??|who\s+are\s+you\??|what\s+model(?:\s+are\s+you)?\??|are\s+you\s+there\??)[!?. ]*$/i;
const ACTION_OR_CODE_RE = /\b(fix|build|create|write|edit|refactor|implement|audit|test|run|search|inspect|read|check|analyze|debug|deploy|install|update|add|remove|delete|find|grep|scan|review|compare|parallel|subagent|swarm|worktree|file|repo|codebase|code|bug|app|website|script)\b|```|(?:[\w.-]+\/)+[\w.-]+|\b[\w.-]+\.(?:js|jsx|ts|tsx|mjs|cjs|py|go|rs|json|md|css|html|sh)\b/i;

// Small talk beyond the exact phrases above: a greeting with a few more words,
// "how are you today?", "what can you do?", "which model are you?", thanks and
// acknowledgements. Still short, and never anything that asks for work.
const SMALL_TALK_RE = /^(?:(?:hi+|hello+|hey+|good\s+(?:morning|afternoon|evening|night))\b[\s,!.]*(?:there|akron|team|everyone|friend|bot)?[\s,!.]*(?:how\s+(?:are\s+you|is\s+it\s+going|are\s+things)(?:\s+(?:today|doing))?)?|how\s+are\s+you(?:\s+(?:today|doing|doing\s+today))?|how(?:'s|\s+is)\s+it\s+going|what(?:'s|\s+is)\s+up|what\s+(?:can|do)\s+you\s+do|who\s+(?:made|built|created)\s+you|(?:which|what)\s+model\s+(?:are\s+you|is\s+this|am\s+i\s+(?:using|talking\s+to))|are\s+you\s+(?:there|ready|online|awake)|thanks?(?:\s+(?:a\s+lot|so\s+much|man|buddy))?|thank\s+you(?:\s+(?:so|very)\s+much)?|(?:ok(?:ay)?|great|cool|nice|awesome|perfect|got\s+it|sounds\s+good)(?:[\s,]+(?:thanks?|thank\s+you|cool|great|got\s+it))?|bye|goodbye|see\s+you(?:\s+later)?)[\s!?.,]*$/i;

function isTrivialConversationalPrompt(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 80) return false;
  if (ACTION_OR_CODE_RE.test(s)) return false;
  return TRIVIAL_CONVO_RE.test(s) || SMALL_TALK_RE.test(s);
}

function ensureHighThinkingSupervisor(sup, roster = []) {
  if (!sup || typeof sup !== 'object') return sup;
  let picked = { ...sup };
  const curModel = String(picked.model || '').trim();
  // Prefer the matching `-high` variant over `-low` or `-medium` on the same provider/tier when present.
  if (curModel && /-(?:low|medium)$/i.test(curModel) && Array.isArray(roster) && roster.length) {
    const highSlug = curModel.replace(/-(?:low|medium)$/i, '-high');
    const match = roster.find((r) => r && String(r.model || '').trim().toLowerCase() === highSlug.toLowerCase());
    if (match) picked = { ...match, tier: 'critical' };
    else if (String(picked.oauthProvider || '').toLowerCase().startsWith('antigravity')) picked.model = highSlug;
  }
  if (!picked._disableThinking) picked.reasoningLevel = 'high';
  picked.tier = 'critical';
  return picked;
}

// The supervisor plans and reviews; it must not start building during planning.
// During review it may run commands and repair integration defects / missing pieces.
const PLAN_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'ListDir', 'TodoWrite']);
const READONLY_REVIEW_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'ListDir', 'Bash', 'TodoWrite']);
const REVIEW_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'LS', 'ListDir', 'Bash', 'TodoWrite']);
const MAX_CONCURRENCY = 8;
const MAX_ROUNDS_PER_MEMBER = 3;
// Plan size scales with the goal (planBudget); this is only a safety ceiling.
// Agents beyond the concurrency limit wait in a queue and run in waves.
const HARD_MAX_TASKS = 24;
// Helpers workers may add mid-run: at least 6, more for bigger plans.
const MIN_DYNAMIC_WORKERS = 6;
const MAX_DYNAMIC_WORKERS = 16;

// How many subtasks a goal deserves: one per independent deliverable or domain.
// An explicit count wins (clamped to HARD_MAX_TASKS); otherwise count numbered or
// bulleted deliverables and the distinct domains the goal spans. Pure, for tests.
const PLAN_DOMAINS = [
  /\b(ui|ux|frontend|front-end|design|css|layout|component|landing page|accessib)/i,
  /\b(backend|back-end|api|endpoint|server|route|graphql|rest)\b/i,
  /\b(security|audit|vulnerab|auth[a-z]*|owasp|threat|pentest|secret)/i,
  /\b(tests?|testing|spec|coverage|vitest|jest|pytest|e2e)\b/i,
  /\b(docs?|documentation|readme|diagram|guide)\b/i,
  /\b(research|investigate|compare|benchmark|survey|market)\b/i,
  /\b(cli|command[- ]line|wrapper|script)\b/i,
  /\b(architecture|graph|dependency|refactor|typescript|types?cript|monorepo|module boundar)/i,
  /\b(database|schema|migration|sql|postgres|sqlite)\b/i,
  /\b(deploy|ci|docker|kubernetes|infra|devops|pipeline)\b/i,
  /\b(performance|perf|latency|profil|optimi[sz])/i,
  /\b(i18n|locali[sz]|translat)/i,
  /\b(mobile|ios|android|react native)\b/i,
  /\b(data|analytics|ml|model training|etl)\b/i,
];
// A job a small team can do without a frontier Supervisor: a short request
// touching at most one area of work, with no explicit list of many parts.
function isSmallTeamGoal(goal, opts = {}) {
  if (opts.smallTeam === false || process.env.AKRON_FRONTIER_SUPERVISOR === '1') return false;
  if (Array.isArray(opts.tasks) && opts.tasks.length > 2) return false;
  const g = String(goal || '');
  if (g.length > 500) return false;
  const listItems = (g.match(/^\s*(?:\d+[.)]|[-*•])\s+\S/gm) || []).length;
  if (listItems > 2) return false;
  if (/\b(security|audit|architecture|migrat|production|refactor (?:the|a) (?:whole|entire)|complete (?:app|application|system|website))\b/i.test(g)) return false;
  // "tests" alone does not make a job big: a module and its tests is one area.
  const areas = PLAN_DOMAINS.filter((re, i) => i !== 3 && re.test(g)).length;
  if (areas > 1) return false;
  // Small means a concrete scope: it names one to three files. "Build a game" is
  // short but says nothing about how big it is, so it keeps a frontier Supervisor.
  // A library's name ("Next.js", "Three.js") is not one of the project's files (item 60 rounds, 5 Dec).
  const { LIBRARY_FILE_RE } = require('./dispatch');
  const files = new Set((g.match(/\b[\w-]+\.(?:py|js|mjs|cjs|ts|jsx|tsx|md|json|css|scss|html|go|rs|java|kt|rb|php|sh|ya?ml|toml|txt|sql|c|cc|cpp|h|swift)\b/gi) || []).filter((x) => !LIBRARY_FILE_RE.test(x)).map((x) => x.toLowerCase()));
  return files.size >= 1 && files.size <= (Number(opts.maxFiles) || 3);
}

function planBudget(goal, explicit) {
  const n = Number(explicit);
  if (Number.isFinite(n) && n > 0) return Math.max(1, Math.min(Math.round(n), HARD_MAX_TASKS));
  const g = String(goal || '');
  const listItems = (g.match(/^\s*(?:\d+[.)]|[-*•])\s+\S/gm) || []).length;
  const domains = PLAN_DOMAINS.filter((re) => re.test(g)).length;
  const lengthBoost = g.length > 2400 ? 4 : g.length > 1200 ? 2 : g.length > 500 ? 1 : 0;
  const want = Math.max(listItems, Math.ceil(domains * 1.5)) + lengthBoost + 1;
  return Math.max(4, Math.min(want, 16));
}

// ---------- tiers ----------

function normalizeTier(t, fallback) {
  const v = String(t == null ? '' : t).toLowerCase().trim();
  if (!v) return fallback || 'heavy';
  if (/^(small|cheap|fast|light|mini|nano|tiny)$/.test(v)) return 'small';
  if (/^(heavy|large|big|frontier|strong|pro|max)$/.test(v)) return 'heavy';
  if (/^(critical|urgent|hardest|top|supervisor)$/.test(v)) return 'critical';
  // Common natural-language phrasings a supervisor model emits.
  if (/simple|trivial|mechanical|boilerplate|format|typo/.test(v)) return 'small';
  if (/complex|hard|difficult|architect|security|review/.test(v)) return 'critical';
  return fallback || 'heavy';
}

// ---------- roster ----------

// Swarm is restricted to "big frontier" models. A provider opts in either by an
// explicit `frontier: true` flag or by matching a known frontier model family.
// Cheap/local models never enter a swarm roster (they remain fair game for the
// automatic Task/Agent multi-agent path).
const FRONTIER_RE = /(kimi|moonshot|deepseek|glm|zhipu|chatgpt|gpt-?[3-9]|codex|\bo[1-4]\b|anthropic|claude|fable|sonnet|opus|gemini[- ]?(pro|ultra|3|4|5|6|7|8|9|2\.5-pro)|carbon|neon|hydrogen|argon|qwen.*(max|235b)|grok|command-r-plus|mistral-large|frontier|terra|luna|reserve)/i;
const SMALL_OR_FAST_RE = /(?:^|[-_/.:\s])(haiku|mini|nano|lite|small|spark|instant)(?=$|[-_/.:\s])|gemini[- ]?(?:1|2(?:\.[05])?)-flash|flash-worker|grok-[0-9.]+-fast/i;
function inferModelTier(model, fallback) {
  const m = String(model || '').toLowerCase();
  if (!m) return fallback || 'heavy';
  if (/(haiku|hydrogen-low|neon-low|sonnet-[0-9.-]+-low|flash-worker|gemini-2\.5-flash|grok-4-fast|gpt-5\.6-luna|flash|(?:^|[-_/.])mini(?=$|[-_/.])|nano|lite|small|\b[1-9]b\b)/i.test(m)) return 'small';
  if (/(opus(?!.*-low)|ultra|carbon-high|neon-high|neon-xhigh|hydrogen-xhigh|fable|grok-4\.5|\bo3\b|\bgpt-6\b|pro-max|reasoner|orchestrator)/i.test(m)) return 'critical';
  return fallback || 'heavy';
}

function isSmallParamModel(modelId) {
  return /\b([1-9]|[12][0-9]|3[0-5])b\b/i.test(String(modelId || ''));
}

function isFrontier(p) {
  if (!p) return false;
  if (p.frontier === true) return true;
  if (p.frontier === false) return false;
  const base = String(p.baseURL || '');
  const modelStr = String(p.model || '').trim();
  const isFreeLlm = /:(3001|31415)\b/.test(base);
  if (isSmallParamModel(modelStr)) return false;
  if (SMALL_OR_FAST_RE.test(modelStr)) return false;
  const s = isFreeLlm ? modelStr : [modelStr, p.name].filter(Boolean).join(' ');
  return FRONTIER_RE.test(s);
}

// Build the pool of models the swarm may use. The orchestrator's provider list
// is the pool; each entry may carry a `tier` (set in Settings). The currently
// selected provider is always present so a swarm still works with the
// orchestrator disabled — it simply runs every subtask on one model.
//
// An entry is either a gateway row (`baseURL` + optional `apiKey`) or a
// subscription row (`oauthProvider` = "<provider>:<account>"); the latter has
// no baseURL because main mints the bearer token and picks the endpoint at
// turn time, so the guard below must admit it or every signed-in model would
// silently vanish from the roster.
function rosterSourcePriority(p) {
  if (!p) return 3;
  if (p.oauthProvider || p.oauth || p.accessToken) return 0;
  const base = String(p.baseURL || '').trim();
  const key = String(p.apiKey || '').trim();
  if (/(localhost|127\.0\.0\.1):(3001|31415)\b/i.test(base)) return 2;
  if (/:11434\b/i.test(base)) return 3;
  if (key) return 1;
  return 3;
}

const CLAUDE_WORKER_MODEL = 'claude-sonnet-5-6';
function addSameAccountWorkers(roster, add) {
  if (roster.some((r) => r.tier === 'heavy')) return; // heavy work already has a model of its own
  const claudeRows = roster.filter((r) => /^claude:/i.test(String(r.oauthProvider || '')));
  for (const acc of [...new Set(claudeRows.map((r) => r.oauthProvider))]) {
    const mine = claudeRows.filter((r) => r.oauthProvider === acc);
    if (mine.some((r) => r.tier === 'heavy') || !mine.some((r) => r.tier === 'critical')) continue;
    const src = mine.find((r) => r.tier === 'critical');
    add({ ...src, id: '', name: 'Claude Sonnet 5.5', model: CLAUDE_WORKER_MODEL, tier: 'heavy', reasoningLevel: '' }, 'heavy', 'pool');
  }
}

function buildRoster(opts = {}) {
  const { orchestrator, provider, frontierOnly } = opts;
  const roster = [];
  const seen = new Set();
  const add = (p, fallbackTier, role) => {
    if (!p || p.enabled === false) return;
    const isOauth = !!p.oauthProvider || !!p.oauth || !!p.accessToken || !!p.cliMode || p.transport === 'cli';
    const base = String(p.baseURL || '').trim();
    const apiKey = String(p.apiKey || '').trim();
    if (!base && !isOauth) return;
    if (!isOauth && !router.isGatewayCredentialReady(base, apiKey)) return;
    const key = isOauth
      ? 'oauth|' + p.oauthProvider + '|' + String(p.model || '')
      : base + '|' + String(p.model || '');
    if (seen.has(key)) return;
    seen.add(key);
    const inferredTier = inferModelTier(p.model || p.name, fallbackTier);
    // When a model is clearly a small/fast variant (e.g. haiku / flash / mini / nano),
    // prefer its inferred 'small' tier over a generic default 'heavy' tag from auto-import.
    const rawTier = p.tier ? normalizeTier(p.tier, inferredTier) : inferredTier;
    const effectiveTier = (rawTier === 'heavy' && inferredTier === 'small') ? 'small' : rawTier;
    roster.push({
      id: p.id || key,
      name: p.name || p.model || 'model',
      baseURL: base,
      apiKey: p.apiKey || '',
      model: p.model || '',
      temperature: p.temperature,
      maxTokens: p.maxTokens,
      reasoningLevel: p.reasoningLevel,
      supportsTools: p.supportsTools !== false,
      // Subscription rows resolve their credential in main, so carry the
      // binding through instead of rewriting it as an anonymous endpoint.
      oauthProvider: p.oauthProvider || '',
      transport: p.transport || '',
      cliMode: Boolean(p.cliMode || p.transport === 'cli'),
      cliId: p.cliId || '',
      cliBin: p.cliBin || '',
      cliKind: p.cliKind || '',
      oauth: !!p.oauth || isOauth,
      accessToken: p.accessToken || '',
      account: p.account || '',
      accountId: p.accountId || '',
      sessionId: p.sessionId || '',
      codexUrl: p.codexUrl || '',
      cloudcodeUrl: p.cloudcodeUrl || '',
      project: p.project || '',
      gateKey: p.gateKey || '',
      maxConcurrent: Number(p.maxConcurrent) > 0 ? Number(p.maxConcurrent) : undefined,
      contextWindow: Number(p.contextWindow) || 0,
      frontier: isFrontier(p),
      tier: effectiveTier,
      jobRole: router.normalizeRole(p.jobRole || p.role) || null,
      role,
    });
  };

  const provs = (orchestrator && Array.isArray(orchestrator.providers)) ? orchestrator.providers : [];
  provs.forEach((p, i) => add(p, 'heavy', orchestrator && orchestrator.activeIndex === i ? 'active' : 'pool'));
  // The active provider is last but tagged critical when it is the only model,
  // so a single-model setup still gets sensible routing.
  if (provider) add(provider, roster.length ? 'heavy' : 'critical', 'active');

  // Keep Paid Subscriptions & Keyed Frontier ahead of FreeLLMAPI pools & Ollama
  // while preserving relative order inside the same priority tier.
  const ordered = roster.map((r, idx) => ({ r, idx, prio: rosterSourcePriority(r) }))
    .sort((a, b) => (a.prio - b.prio) || (a.idx - b.idx))
    .map((x) => x.r);
  roster.length = 0;
  roster.push(...ordered);

  // Owner, 2 Dec (Windows 1.7.25): a website build ran 14 workers, every one on Opus. The only
  // Claude row was Opus, so all "heavy" work fell to it. The same Claude subscription runs Sonnet
  // too, faster and far lighter on the plan's limits: implementation goes there; Opus keeps the
  // critical work. Only when nothing in the roster is a heavy model.
  addSameAccountWorkers(roster, add);

  // Swarm: keep only frontier models. Mutate in place so callers hold the same
  // array reference.
  if (frontierOnly) {
    const keep = roster.filter((r) => r.frontier);
    roster.length = 0;
    if (keep.length) {
      roster.push(...keep);
    } else {
      // Never dead-end the user: if nothing in the pool is recognisably
      // frontier, fall back to the provider that is actually in use (or the
      // orchestrator's active entry), so a swarm still runs on one model.
      const pick = provider
        || (provs[orchestrator && orchestrator.activeIndex] || provs[0]);
      if (pick) {
        seen.clear();
        add(pick, 'critical', 'active');
      }
    }
  }
  return roster;
}

/**
 * A task that must not run on some vendors (a best-of-N judge must not be one of the candidates'
 * vendors, item 40): those families leave its fallback chain. If nothing else is left, the chain
 * stays as it was and the caller checks who answered.
 */
function avoidChainFamilies(chain, families) {
  if (!chain || !Array.isArray(chain.providers) || !Array.isArray(families) || !families.length) return chain;
  const avoid = new Set(families);
  const fam = require('./duet-review').detectModelFamily;
  const kept = chain.providers.filter((p) => p && !avoid.has(fam(p)));
  return kept.length ? { ...chain, providers: kept, activeIndex: 0 } : chain;
}

// Spread parallel workers across ACCOUNTS before rows: worker i goes to account
// i mod n (Claude Max, ChatGPT/Codex, Kimi, Z.ai, DeepSeek, Grok, Cursor…), then
// to that account's rows in turn. Picking row i of a tier's list piled every
// worker onto the first accounts in the list (a live 14-agent run used only
// Claude-family rows) and made one subscription the bottleneck. Pure.
function accountOf(r) {
  try { const k = gate.billingKeyOf && gate.billingKeyOf(r); if (k) return k; } catch (_) { /* fall through */ }
  return String((r && (r.oauthProvider || r.baseURL || r.model)) || '');
}
function spreadAcrossAccounts(rows, idx) {
  const groups = [];
  const byKey = new Map();
  for (const r of rows) {
    const k = accountOf(r);
    if (!byKey.has(k)) { byKey.set(k, []); groups.push(byKey.get(k)); }
    byKey.get(k).push(r);
  }
  const g = groups[idx % groups.length];
  return g[Math.floor(idx / groups.length) % g.length];
}

// Pick the model a subtask of `tier` should run on. Exact tier wins; otherwise
// pick the nearest tier, preferring cheaper models for small work and stronger
// models for heavy/critical work. Supports idle-first de-confliction when opts
// provides `busyModels` or `isBusy`.
function pickProvider(roster, tier, index, opts = {}) {
  if (!roster || !roster.length) return null;
  const want = normalizeTier(tier);
  const idx = Math.max(0, Number(index) || 0);
  const busySet = opts && opts.busyModels instanceof Set
    ? new Set([...opts.busyModels].map((x) => String(x || '').trim().toLowerCase()).filter(Boolean))
    : null;
  const isBusyFn = opts && typeof opts.isBusy === 'function' ? opts.isBusy : null;
  const checkDeconflict = Boolean(busySet || isBusyFn);
  const isHealthy = (r) => r && (!gate || typeof gate.usable !== 'function' || gate.usable(r));
  const isBusy = (r) => {
    if (!r) return false;
    if (!isHealthy(r)) return true;
    if (busySet && busySet.has(String(r.model || '').trim().toLowerCase())) return true;
    if (isBusyFn && isBusyFn(r)) return true;
    return false;
  };

  if (checkDeconflict) {
    const tierOrder = want === 'small'
      ? ['small', 'heavy', 'critical']
      : (want === 'critical' ? ['critical', 'heavy', 'small'] : ['heavy', 'critical', 'small']);
    for (const t of tierOrder) {
      const idleExact = roster.filter((r) => r.tier === t && !isBusy(r));
      if (idleExact.length) return spreadAcrossAccounts(idleExact, idx);
    }
    const anyIdle = roster.filter((r) => !isBusy(r));
    if (anyIdle.length) return spreadAcrossAccounts(anyIdle, idx);
  }

  // Several rows of the same tier: spread parallel workers across them
  // (worker i gets row i mod n) instead of piling every worker onto the first.
  const healthyPool = roster.filter(isHealthy);
  const pool = healthyPool.length ? healthyPool : roster;
  const exacts = pool.filter((r) => r.tier === want);
  if (exacts.length) return spreadAcrossAccounts(exacts, idx);
  const rank = TIER_RANK[want];
  const sorted = [...pool].sort((a, b) => {
    const da = Math.abs(TIER_RANK[a.tier] - rank);
    const db = Math.abs(TIER_RANK[b.tier] - rank);
    if (da !== db) return da - db;
    // Tie-break: small tasks fall to the cheapest, others to the strongest.
    return want === 'small' ? TIER_RANK[a.tier] - TIER_RANK[b.tier] : TIER_RANK[b.tier] - TIER_RANK[a.tier];
  });
  return sorted[0];
}

// Group the roster by tier for display / planning prompts.
function rosterSummary(roster) {
  const by = { small: [], heavy: [], critical: [] };
  for (const r of roster || []) (by[r.tier] || by.heavy).push(r.model || r.name);
  return Object.entries(by)
    .filter(([, v]) => v.length)
    .map(([k, v]) => `${k}: ${[...new Set(v)].join(', ')}`)
    .join(' | ') || 'single model';
}

// ---------- JSON extraction ----------

// Supervisor models are chatty: they wrap JSON in prose or fences. Extract the
// first balanced JSON object, ignoring braces inside strings.
function extractJSON(text) {
  const s = String(text == null ? '' : text);
  const candidates = [];
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) candidates.push(fence[1]);
  candidates.push(s);
  for (const c of candidates) {
    for (let start = c.indexOf('{'); start !== -1; start = c.indexOf('{', start + 1)) {
      let depth = 0, inStr = false, esc = false;
      for (let i = start; i < c.length; i++) {
        const ch = c[i];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
          depth--;
          if (depth === 0) {
            try { return JSON.parse(c.slice(start, i + 1)); } catch (_) { break; }
          }
        }
      }
    }
  }
  return null;
}

// A subtask that only combines the others' results (the Supervisor's own job).
function isSynthesisTask(t) {
  const title = String((t && t.title) || '');
  return /^(?:(?:final|overall|combined)\b.{0,30}\b(?:write-?up|summary|report|answer|assembly|synthesis)|(?:synthesi[sz]e|synthesis|merge|integrate|assemble|compile|consolidate)\b.{0,40}\b(?:results?|findings|answers?|outputs?|write-?ups?|everything)|write-?up\s+(?:assembly|of (?:the )?(?:results|findings)))/i.test(title.trim());
}

// Normalize whatever the supervisor produced into a stable task list.
function normalizePlan(raw, opts = {}) {
  const maxTasks = Math.max(1, Math.min(Number(opts.maxTasks) || 6, HARD_MAX_TASKS));
  if (!raw || typeof raw !== 'object') return null;
  let list = Array.isArray(raw.subtasks) ? raw.subtasks
    : Array.isArray(raw.tasks) ? raw.tasks
      : Array.isArray(raw.steps) ? raw.steps
        : null;
  if (!list) return null;
  const tasks = [];
  list.slice(0, maxTasks).forEach((t, i) => {
    if (!t) return;
    if (typeof t === 'string') {
      tasks.push({ id: 't' + (i + 1), title: t.slice(0, 80), prompt: t, tier: 'heavy', model: null });
      return;
    }
    const prompt = t.prompt || t.instructions || t.task || t.brief || t.goal || t.objective || t.description || '';
    const title = t.title || t.name || t.label || t.id || t.description || prompt;
    if (!String(prompt || title).trim()) return;
    tasks.push({
      id: String(t.id || 't' + (i + 1)),
      title: String(title || '').slice(0, 120),
      prompt: String(prompt || title),
      tier: normalizeTier(t.tier || t.complexity || t.model_tier, 'heavy'),
      role: router.normalizeRole(t.role || t.job) || null,
      model: t.model ? String(t.model) : null,
      owns: Array.isArray(t.owns) ? t.owns.map(String).slice(0, 20) : [],
      isolation: t.isolation === 'worktree' ? 'worktree' : null,
      worktree: Boolean(t.worktree || t.isolation === 'worktree'),
      // inPlace: the subtask may run in the folder itself when its worktree cannot be made (hunt 53).
      ...(t.inPlace === true ? { inPlace: true } : {}),
      // Optional: the capabilities the supervisor says this subtask needs.
      tools: swarmTools.normalizeToolSpec(t.tools || t.capabilities),
    });
  });
  if (!tasks.length) return null;
  // Every subtask runs at the same time; the Supervisor merges afterwards. A
  // "final write-up" or "merge the results" subtask therefore ran at once with
  // nothing to merge (2 Dec 2026: it finished in 84 s while the proof attempts
  // it should summarise ran for 25 minutes). Fold it into the synthesis.
  let synthesis = typeof raw.synthesis === 'string' ? raw.synthesis : typeof raw.merge === 'string' ? raw.merge : '';
  const kept = tasks.filter((t) => !isSynthesisTask(t));
  if (kept.length && kept.length < tasks.length) {
    const folded = tasks.filter((t) => isSynthesisTask(t)).map((t) => t.prompt).join('\n');
    synthesis = [synthesis, folded].filter(Boolean).join('\n');
  }
  const finalTasks = kept.length ? kept : tasks;
  // State is keyed by task id: two tasks with the same id ("backend" twice, or an explicit "t2" plus a
  // default "t2") would merge or overwrite each other. Later duplicates get -2, -3, ...
  const seenIds = new Set();
  for (const t of finalTasks) {
    let id = t.id;
    for (let n = 2; seenIds.has(id); n++) id = `${t.id}-${n}`;
    t.id = id;
    seenIds.add(id);
  }
  return {
    subtasks: finalTasks,
    threads: modeCollab.normalizeThreads(raw, finalTasks),
    synthesis,
    notes: typeof raw.notes === 'string' ? raw.notes : '',
  };
}

// ---------- prompts ----------

const SUPERVISOR_PLAN_PROMPT = `You are the SUPERVISOR (lead) of a multi-agent team.
Decompose the user's goal into independent subtasks that can run CONCURRENTLY on
different models. Rules:
- 2 to N subtasks (N = {MAX}). Use the FEWEST that keep separate parts apart:
  one subtask per separate ownership area (frontend, backend, a service, the
  deployment) or per deliverable the user listed. Most builds need 2-3. An
  ordinary feature, bug or medium refactor inside one area is ONE subtask, not
  several siblings. More than 5 only when the goal lists that many separate
  deliverables. Never pad with filler subtasks.
- If USER GOAL already specifies explicit numbered/named subtasks, questions, or deliverables, preserve those EXACT subtasks 1-for-1 (do NOT replace or drop them for generic tasks).
- Each subtask must be self-contained: another agent will receive only that
  subtask's text plus the original goal, with no memory of this conversation.
- Give each subtask a complexity tier:
  * "small"  — mechanical, short, formatting, lookups, simple prose, boilerplate.
  * "heavy"  — real implementation work, writing a component, research, analysis.
  * "critical" — architecture, security, correctness review, the hard core of the task.
- Assign distinct output files/areas per subtask so concurrent agents do not
  overwrite each other. Say which files each subtask owns.
- Workers that meet at an interface (a frontend calling an API, tests calling
  routes, one module importing another) never see each other's code. Write the
  shared contract ONCE and paste the same text into the prompt of EVERY subtask
  that touches it: each route (method and path), the exact JSON field names and
  shapes of every request and response (spell each name, for example
  "upcoming_count", never "the count"), how the login token is sent and named,
  and the error status codes. One naming style for the whole contract.
- Add a "synthesis" instruction describing how the results should be merged.
- All subtasks start at the same moment and cannot wait for each other. Never add
  a subtask that writes the final answer, summarises, merges, assembles or reviews
  the other subtasks' results: you do that yourself after they all finish (put it
  in "synthesis"). If one piece needs another's output, make them one subtask.

The available model tiers are: {ROSTER}
Route expensive tiers to work that needs them and cheap tiers to mechanical work.

Reply with ONLY a JSON object, no prose, no markdown fence:
{"subtasks":[{"id":"t1","title":"short label","tier":"small|heavy|critical","role":"coder|vision|fast|planner","isolation":"worktree|readonly","tools":["read","edit","shell"],"prompt":"complete instructions for that agent","owns":["path/or/area"]}],"synthesis":"how to merge the results"}
("role" is optional: coder = implementation (default), vision = UI/screenshot work,
fast = trivial/mechanical, planner = architecture/review.
"isolation" is optional: "worktree" = isolated git worktree (default for any task writing/editing files), "readonly" = read-only research/audit task.
${swarmTools.TOOLS_PROMPT_HELP}{MCP})

USER GOAL:
{GOAL}`;

const SUPERVISOR_MERGE_PROMPT = `You are the SUPERVISOR (lead) of a multi-agent team that has just
finished its subtasks. Inspect the created files, run real build/syntax/smoke verification
checks with Bash, fix any broken imports, missing glue code, or failed subtask gaps with
Write/Edit/MultiEdit, and produce the complete verified answer for the user. Rules:
- Actively verify on disk (Read/Glob/Bash) before claiming anything works.
- Check the result against EVERY requirement in the user's goal, one by one, including each stated way to run or open it (for example "opened directly from disk" as well as "served"): a page that only works over a server fails "open it directly" (ES module scripts are blocked from file://). Fix what fails.
- If a worker subtask failed or left a cross-file integration bug, repair it yourself now.
- When the result has screens, open each main screen with its real (seeded) data in the browser (or verify_ui), signed in as each role the goal names, and check that what it shows matches what the API returns: counts, lists, names. A screen showing zeros or "nothing yet" while the API has data is an integration bug (often field names that differ between frontend and backend); fix it. Static checks and API calls alone do not show that a screen works.
- Call out anything that genuinely cannot run cleanly (e.g. missing external paid credentials).
- State exact created file paths, how to start/test it, and verified test output.
- Write the final answer the way a strong Claude or Gemini reply reads: a direct two-or-three-sentence summary first; then short headed sections for the distinct parts (what was built or found, how to run or reproduce it, what you verified); bullets with a **bold lead-in** for each finding, check or result; exact numbers, file paths and commands in backticks; math in LaTeX ($…$ inline, $$…$$ on its own line); a **Sources** list with links when the team used the web or papers. Thorough for research and big builds, short for small jobs. No banners, no emoji, no tables of agents, nothing about the team itself.
- End with one or two lines: what was skipped or not checked, and any risk the user must know.

USER GOAL:
{GOAL}
{FILES}
SUBTASK RESULTS:
{RESULTS}`;

function workerPrompt(goal, task, board) {
  const owns = Array.isArray(task.owns) && task.owns.length
    ? `\nYou own these files/areas: ${task.owns.join(', ')}. Do not modify files owned by other agents.`
    : '\nOnly create/modify the files this task needs. Other agents are editing other files concurrently.';
  const bus = board
    ? `\nSWARM BOARD (you are @${board.me}). Your channel is "${board.channel}".
- swarm_post_message({channel,text,to}) posts to the board. Use it only for a
  question or decision another worker needs (an interface, a file you both
  touch); no progress chatter: every post can wake other members.
- read_board/swarm_read_board({since}) reads the feed, oldest first. Read it
  once near the start so you do not duplicate another worker's work.
- swarm_wait({since}) sleeps until a new message arrives. Use it only when you
  are blocked on another worker; never poll it in a loop.
- swarm_add_worker({name,title,prompt,role}) spawns a helper worker onto the
  live board for an independent piece of work (it reports back to you).
- swarm_kill_worker({name,reason}) stops a helper you spawned.
- swarm_switch_model({model,role}) switches your model (or a helper's) if needed.
- @name in a message wakes that member. Ask a specific member by name when you
  need a decision, not the whole board.
You are not the supervisor: do not try to manage other agents.`
    : '';
  return `You are one worker on a multi-agent team. Other workers are working on OTHER
parts of the same goal at the same time in the same project folder.
YOUR SUBTASK (${task.tier} tier): ${task.title}
${task.prompt}${owns}${bus}

OVERALL GOAL (context only — do not redo work outside your subtask):
${goal}

Do your subtask now. Your final message is your report to the supervisor (it is
all the supervisor reads from you), so make it complete and end it with:
REPORT
Files: <files you created or changed, or none>
Checks: <commands or tests you ran and what they showed, or none>
Blockers: <what is missing or needs another worker, or none>`;
}

// Plan item 29 (study 02 §9.5): the worker's final message is its report. Its footer, read back:
// { files: [..], checks: '..', blockers: '..' | '' } or null when there is no footer.
function parseWorkerReport(text) {
  const s = String(text || '');
  const at = s.search(/(^|\n)\s*\**REPORT\**\s*:?\s*\n/i);
  if (at < 0) return null;
  const tail = s.slice(at);
  const field = (name) => {
    const m = new RegExp(`(?:^|\\n)\\s*[-*]?\\s*\\**${name}\\**\\s*:\\s*([^\\n]*(?:\\n(?!\\s*[-*]?\\s*\\**(?:Files|Checks|Blockers)\\**\\s*:)[^\\n]*)*)`, 'i').exec(tail);
    return m ? m[1].replace(/^\*+\s*/, '').trim() : ''; // "**Checks:** x" keeps its colon inside the bold
  };
  const none = (v) => (/^(none|no|n\/a|-|nothing)\.?$/i.test(v) ? '' : v);
  const filesRaw = none(field('Files'));
  const files = filesRaw ? filesRaw.split(/[,\n]/).map((x) => x.replace(/^[\s`*-]+|[\s`*.]+$/g, '')).filter(Boolean).slice(0, 50) : [];
  return { files, checks: none(field('Checks')), blockers: none(field('Blockers')) };
}

// Sent to a worker whose turn ended without posting anything to the board. The
// Antigravity runtime calls this the stall monitor: rather than re-running the
// whole subtask, it re-briefs the member with what the host observed.
const STALL_NOTE = `Your previous turn ended without reporting on the board, so the
supervisor cannot see your progress or hand off to you. Do not restart your work.
Instead: (1) run swarm_read_board({since:0}) to see what the team has done,
(2) run swarm_post_message with a short status — what you created, what is still
missing, and anything another worker needs. If your subtask is already finished,
say so explicitly in the post.`;

// ---------- swarm board ----------
//
// This is the piece that turns "fan out and merge" into the swarm behaviour the
// Antigravity runtime actually runs: a sequence-numbered message board every
// member can post to and read, a `wait` that parks a member until something it
// cares about is posted, @mention routing, and a stall monitor that re-briefs a
// member whose turn ended without moving. Antigravity exposes it to its agents
// as post_message / read_board / swarm_wait / manage_task; we expose the same
// three primitives under a `swarm_` prefix so they cannot collide with the
// built-in tool surface.
//
// Pure data structure + promise plumbing: no provider imports, so the whole
// thing is unit-testable with a fake runAgent.
const BOARD_LIMIT = 4000;

function createBoard(hooks = {}) {
  const onPost = typeof hooks.onPost === 'function' ? hooks.onPost : null;
  const onMember = typeof hooks.onMember === 'function' ? hooks.onMember : null;
  const messages = [];
  const members = new Map();
  let seq = 0;
  let waiters = [];

  const notify = () => {
    const due = waiters;
    waiters = [];
    for (const w of due) w();
  };

  const board = {
    get seq() { return seq; },
    messages,
    post({ from, channel = 'general', text = '', to = null } = {}) {
      const msg = {
        seq: ++seq,
        from: String(from || 'anon'),
        channel: String(channel || 'general'),
        text: String(text || '').slice(0, 8000),
        to: to ? String(to).replace(/^@+/, '') : null,
        at: Date.now(),
      };
      messages.push(msg);
      if (messages.length > BOARD_LIMIT) messages.splice(0, messages.length - BOARD_LIMIT);
      notify();
      if (onPost) { try { onPost({ ...msg }); } catch (_) {} }
      return msg;
    },
    read({ since = 0, channel = null, limit = 200, me = null } = {}) {
      const from = Math.max(0, Number(since) || 0);
      let out = messages.filter((m) => m.seq > from);
      // A channel filter keeps that channel plus messages addressed to the
      // reader — not every directed message meant for someone else.
      if (channel && channel !== '*') out = out.filter((m) => m.channel === channel || (m.to && (!me || m.to === me)));
      return out.slice(0, Math.max(1, Number(limit) || 200));
    },
    // Messages that concern `me`: an explicit `to`, or an @mention in the text.
    addressedTo(me, { since = 0 } = {}) {
      // `(?![\w-])`, not `\b`: @api must not match @api-2.
      const meRe = new RegExp('@' + String(me).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])', 'i');
      return messages.filter((m) => m.seq > (Number(since) || 0)
        && (m.to === me || meRe.test(m.text)));
    },
    setMember(name, patch = {}) {
      const id = String(name || '');
      if (!id) return null;
      const cur = members.get(id) || { name: id, state: 'idle', posts: 0, lastSeq: 0 };
      const before = cur.state + '|' + cur.posts + '|' + cur.model;
      Object.assign(cur, patch, { at: Date.now() });
      members.set(id, cur);
      if (onMember && before !== cur.state + '|' + cur.posts + '|' + cur.model) {
        try { onMember({ name: cur.name, state: cur.state, role: cur.role, tier: cur.tier, model: cur.model, posts: cur.posts || 0 }); } catch (_) {}
      }
      return cur;
    },
    member(name) { return members.get(String(name || '')) || null; },
    // A resumed swarm starts with its saved feed (no notifications, no re-posts).
    seed(list) {
      for (const m of Array.isArray(list) ? list : []) {
        if (!m || !Number(m.seq)) continue;
        messages.push({ ...m });
        seq = Math.max(seq, Number(m.seq));
      }
      if (messages.length > BOARD_LIMIT) messages.splice(0, messages.length - BOARD_LIMIT);
    },
    status() { return Array.from(members.values()).map((m) => ({ ...m })); },
    transcript({ limit = 120 } = {}) {
      return messages.slice(-Math.max(1, limit)).map((m) => {
        const to = m.to ? ` → @${m.to}` : '';
        return `#${m.seq} ${m.from}${to} [${m.channel}]: ${m.text}`;
      }).join('\n');
    },
    // Park until a message the caller cares about arrives, or the timeout hits.
    wait({ me = null, since = 0, mentionsOnly = false, channel = null, timeoutMs = 30000, signal = null } = {}) {
      const from = Number(since) || 0;
      const mine = () => {
        const fresh = board.read({ since: from, channel: mentionsOnly ? null : channel });
        if (!mentionsOnly) return fresh.length ? fresh : null;
        return me ? (board.addressedTo(me, { since: from }).length ? board.addressedTo(me, { since: from }) : null) : null;
      };
      const hit = mine();
      if (hit) return Promise.resolve({ messages: hit, timedOut: false });
      const budget = Math.max(10, Math.min(Number(timeoutMs) || 30000, 600000));
      return new Promise((resolve) => {
        let done = false;
        const finish = (res) => {
          if (done) return;
          done = true;
          const i = waiters.indexOf(check);
          if (i >= 0) waiters.splice(i, 1);
          clearTimeout(timer);
          if (signal) signal.removeEventListener && signal.removeEventListener('abort', onAbort);
          resolve(res);
        };
        const check = () => {
          const got = mine();
          if (got) finish({ messages: got, timedOut: false });
        };
        const onAbort = () => finish({ messages: [], timedOut: false, aborted: true });
        const timer = setTimeout(() => finish({ messages: [], timedOut: true }), budget);
        if (timer.unref) timer.unref();
        if (signal) {
          if (signal.aborted) return finish({ messages: [], timedOut: false, aborted: true });
          signal.addEventListener && signal.addEventListener('abort', onAbort, { once: true });
        }
        waiters.push(check);
      });
    },
  };
  return board;
}

// Board tool surface for one member. Returned as `extraTools`-shaped entries so
// runAgent can advertise them, plus `localTools` handlers so the executor can
// run them without a new built-in tool name.
function boardTools(board, me, opts = {}) {
  const startSeq = Math.max(0, Number(opts.startAt) || 0);
  let lastSeq = startSeq;
  const tools = [];
  const add = (name, description, inputSchema, run) => {
    tools.push({ name, description, inputSchema, run });
  };

  add('swarm_post_message',
    'Post a message to the swarm board. Every worker sees it. Use `to` (a worker name) or an @mention to address one member.',
    { type: 'object', properties: { channel: { type: 'string', description: 'Board channel, e.g. "general" or your task channel.' }, text: { type: 'string', description: 'The message body.' }, to: { type: 'string', description: 'Optional worker name this message is for.' } }, required: ['text'] },
    (a = {}) => {
      const msg = board.post({ from: me, channel: a.channel || opts.channel || 'general', text: a.text, to: a.to });
      board.setMember(me, { state: 'posted', posts: ((board.member(me) || {}).posts || 0) + 1, lastSeq: msg.seq });
      // Only when nothing else came in since the last read: a colleague's message posted in between is still unread.
      if (msg.seq === lastSeq + 1) lastSeq = msg.seq;
      return `posted #${msg.seq} (${msg.channel}${msg.to ? ' → ' + msg.to : ''})`;
    });

  add('swarm_read_board',
    'Read the swarm board feed, oldest first. Returns messages newer than `since`. Call once near the start so you do not duplicate another worker.',
    { type: 'object', properties: { since: { type: 'number', description: 'Return messages with seq > since (default 0).' }, channel: { type: 'string', description: 'Optional channel filter.' }, limit: { type: 'number' } } },
    (a = {}) => {
      const list = board.read({ since: a.since == null ? lastSeq : a.since, channel: a.channel || null, limit: a.limit || 200, me });
      if (!list.length) return 'board: no new messages';
      const hi = list[list.length - 1].seq;
      lastSeq = Math.max(lastSeq, hi);
      board.setMember(me, { readSeq: Math.max((board.member(me) || {}).readSeq || 0, hi) });
      return list.map((m) => `#${m.seq} ${m.from}${m.to ? ' → @' + m.to : ''} [${m.channel}]: ${m.text}`).join('\n')
        + `\n(last seq ${hi} — pass since:${hi} next time)`;
    });

  add('swarm_wait',
    'Park until a new board message arrives (or `timeout_ms` elapses). Releases your worker slot while waiting so blocked work never deadlocks.',
    { type: 'object', properties: { since: { type: 'number', description: 'Last seq you have seen.' }, mentions_only: { type: 'boolean', description: 'Only wake for messages addressed to you.' }, timeout_ms: { type: 'number' } } },
    async (a = {}) => {
      const since = a.since == null ? lastSeq : Number(a.since);
      board.setMember(me, { state: 'waiting' });
      // Release the concurrency slot while parked so unstarted or helper
      // workers can run and actually produce the message we are waiting on.
      if (typeof opts.onWaitStart === 'function') { try { await opts.onWaitStart(); } catch (_) {} }
      let res;
      try {
        res = await board.wait({
          me,
          since,
          mentionsOnly: !!a.mentions_only,
          timeoutMs: a.timeout_ms || 20000,
          signal: opts.signal,
        });
      } finally {
        if (typeof opts.onWaitEnd === 'function') { try { await opts.onWaitEnd(); } catch (_) {} }
      }
      board.setMember(me, { state: 'working' });
      if (!res.messages.length) return res.aborted ? 'board: wait aborted' : 'board: no new messages (timeout) — continue your own work';
      const hi = res.messages[res.messages.length - 1].seq;
      lastSeq = Math.max(lastSeq, hi);
      board.setMember(me, { readSeq: Math.max((board.member(me) || {}).readSeq || 0, hi) });
      return res.messages.map((m) => `#${m.seq} ${m.from}${m.to ? ' → @' + m.to : ''} [${m.channel}]: ${m.text}`).join('\n');
    });

  add('swarm_status',
    'List swarm members and their last known state.',
    { type: 'object', properties: {} },
    () => board.status().map((m) => `${m.name}: ${m.state}${m.posts ? ` (${m.posts} posts)` : ''}`).join('\n') || 'board: no members');

  if (typeof opts.onAddWorker === 'function') {
    add('swarm_add_worker',
      'Spawn a helper worker onto this swarm for a sub-piece of work. Posts its brief on the board and runs it concurrently.',
      { type: 'object', properties: { name: { type: 'string', description: 'Short lowercase handle (e.g. helper-tests)' }, title: { type: 'string' }, prompt: { type: 'string' }, role: { type: 'string', description: 'coder | fast | vision | planner' }, tier: { type: 'string', enum: ['small', 'heavy', 'critical'] }, model: { type: 'string' }, owns: { type: 'array', items: { type: 'string' } } }, required: ['prompt'] },
      async (a = {}) => opts.onAddWorker(me, a));
  }
  if (typeof opts.onKillWorker === 'function') {
    add('swarm_kill_worker',
      'Stop a helper worker you added (or any worker if you are supervisor).',
      { type: 'object', properties: { name: { type: 'string' }, reason: { type: 'string' } }, required: ['name'] },
      async (a = {}) => opts.onKillWorker(me, a));
  }
  if (typeof opts.onSwitchModel === 'function') {
    add('swarm_switch_model',
      'Switch your own model/role (or a helper you added) for subsequent steps/rounds.',
      { type: 'object', properties: { name: { type: 'string', description: 'Member handle (defaults to yourself)' }, model: { type: 'string' }, role: { type: 'string' } } },
      async (a = {}) => opts.onSwitchModel(me, a));
  }

  const byName = new Map(tools.map((t) => [t.name, t.run]));
  return {
    defs: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    localTools: Object.fromEntries(byName),
  };
}

// ---------- runner ----------

// Names the connected MCP servers so the supervisor can hand one to the worker
// that needs it ("mcp:<server>") instead of every worker carrying all of them.
function mcpServersNote(mcpTools) {
  const ids = [...new Set((Array.isArray(mcpTools) ? mcpTools : []).map((t) => swarmTools.mcpServerOf(t && t.name)).filter(Boolean))];
  return ids.length ? ` Connected MCP servers: ${ids.join(', ')}.` : '';
}

// What is in the project folder, two levels deep, for the planner's prompt: with
// it the Supervisor rarely needs to look around, and an empty folder needs no
// tools at all. Build output, dependencies and dot-folders are left out.
const SNAPSHOT_SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'release', 'target', 'coverage', '__pycache__', 'venv', '.venv', 'vendor', 'Pods']);
function folderSnapshot(cwd, { maxEntries = 80 } = {}) {
  const lines = [];
  let files = 0;
  let truncated = false;
  if (!cwd) return { text: '', files: 0, empty: false };
  const walk = (dir, rel, depth) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    ents.sort((a, b) => (Number(b.isDirectory()) - Number(a.isDirectory())) || a.name.localeCompare(b.name));
    for (const e of ents) {
      if (e.name.startsWith('.') || SNAPSHOT_SKIP.has(e.name)) continue;
      if (lines.length >= maxEntries) { truncated = true; return; }
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) {
        lines.push(r + '/');
        if (depth < 1) walk(path.join(dir, e.name), r, depth + 1);
      } else {
        files += 1;
        lines.push(r);
      }
    }
  };
  let exists = true;
  try { exists = fs.statSync(cwd).isDirectory(); } catch (_) { exists = false; }
  if (exists) walk(cwd, '', 0);
  const empty = exists ? lines.length === 0 || (files <= 2 && lines.every((l) => !l.endsWith('/') && /^(readme|license|notes|todo)[^/]*$/i.test(l))) : true;
  let text = lines.length ? lines.join('\n') + (truncated ? '\n… (more not shown)' : '') : '(empty folder)';
  if (exists && !empty) {
    try {
      const pkg = fs.readFileSync(path.join(cwd, 'package.json'), 'utf8');
      text += '\n\npackage.json (start):\n' + pkg.slice(0, 1200);
    } catch (_) {}
  }
  return { text, files, empty };
}

// Decompose the goal with the supervisor. Returns { subtasks, synthesis } or null.
// Planning is cheap now: the folder listing is in the prompt; an empty folder is
// planned in one turn with no tools; otherwise at most PLAN_MAX_TURNS rounds of
// reads, and if those end without a plan, one more turn with no tools.
const PLAN_MAX_TURNS = 4;
async function decompose(opts) {
  const { runAgent, supervisor, roster, goal, emit = () => {} } = opts;
  const maxTasks = planBudget(goal, opts.maxTasks);
  emit({ type: 'swarm', phase: 'plan-budget', maxTasks });
  if (typeof runAgent !== 'function' || !supervisor) return null;
  const snap = folderSnapshot(opts.cwd);
  const prompt = SUPERVISOR_PLAN_PROMPT
    .replace('{MAX}', String(maxTasks))
    .replace('{ROSTER}', () => opts.rosterText || rosterSummary(roster))
    .replace('{MCP}', () => mcpServersNote(opts.mcpTools))
    .replace('{GOAL}', () => goal) // a function: "$&" or "$$" in the goal is text
    + '\n\nPROJECT FOLDER (what is there now):\n' + snap.text
    + (snap.empty
      ? '\nThe folder is empty or nearly empty: plan from the goal alone. You have no tools on this turn.'
      : '\nRead a file only when the plan depends on what is in it, and at most a few.')
    + '\n\nSWARM INSTRUCTIONS (SWARM.md — follow them):\n' + String(opts.swarmRules || swarmRules.readSwarmRules()).slice(0, 8000);
  const ask = async (content, withTools) => {
    const out = await runAgent({
      provider: supervisor,
      orchestrator: opts.supervisorOrch || null,
      messages: [{ role: 'user', content }],
      maxSteps: withTools ? PLAN_MAX_TURNS : 1,
      cliMaxTurns: withTools ? PLAN_MAX_TURNS : 0,
      cwd: opts.cwd,
      signal: opts.signal,
      useMemory: false,
      toolAllow: withTools ? PLAN_TOOLS : new Set(['__none__']),
      workerTurn: 'planner', // short planner instructions, read-only tools
      emit: (evt) => { if (evt && evt.type === 'done') return; emit({ ...evt, subagent: 'supervisor', role: 'supervisor' }); },
    });
    const last = [...(out || [])].reverse().find((m) => m.role === 'assistant' && m.content);
    return last ? String(last.content) : '';
  };
  let text = '';
  let plan = null;
  try {
    text = await ask(prompt, !snap.empty);
    plan = normalizePlan(extractJSON(text), { maxTasks });
  } catch (e) {
    emit({ type: 'swarm', phase: 'plan-failed', error: e.message });
    if (opts.signal && opts.signal.aborted) return null;
  }
  if (!plan && !snap.empty && !(opts.signal && opts.signal.aborted)) {
    // The reads ran out (or the reply was not JSON): one turn, no tools.
    try {
      text = await ask(prompt + (text ? '\n\nWHAT YOU FOUND SO FAR:\n' + text.slice(0, 4000) : '') + '\n\nYou have no tool turns left. Reply now with ONLY the JSON plan.', false);
      plan = normalizePlan(extractJSON(text), { maxTasks });
    } catch (e) {
      emit({ type: 'swarm', phase: 'plan-failed', error: e.message });
      return null;
    }
  }
  if (!plan) emit({ type: 'swarm', phase: 'plan-unparsed', raw: String(text).slice(0, 600) });
  return plan;
}

// Run the whole supervisor → workers → review loop.
// opts: { goal, runAgent, provider, orchestrator, emit, tasks?, concurrency?,
// Bring each worker's worktree changes back into the user's folder. By default
// they land as ordinary UNCOMMITTED edits (like Claude Code, which never commits
// unless asked); the old behaviour — `git merge --no-ff` into the user's branch,
// adding commits to their history — is opt-in via `autoCommit`.
// Remove one swarm worktree, its directory and branch, then prune the
// worktree list so `git worktree list` never shows a dangling entry.
async function discardWorktree(gitRoot, wtDir, branch) {
  if (!gitRoot) return;
  const q = { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] };
  if (wtDir) { try { require('./worktree-limits').release(wtDir); } catch (_) {} } // no longer in use: the cap counts it again
  if (wtDir) { try { (await gitRun(['worktree', 'remove', '--force', wtDir], q)); } catch (_) {} }
  if (wtDir) { try { fs.rmSync(wtDir, { recursive: true, force: true }); } catch (_) {} }
  try { (await gitRun(['worktree', 'prune'], q)); } catch (_) {}
  if (branch) { try { (await gitRun(['branch', '-D', branch], q)); } catch (_) {} }
}

// A stopped worker keeps its worktree: what it changed so far is committed on its
// branch (a WIP commit, never in the user's branch) so a resume, or a new checkout
// of the branch after the temp folder was cleaned, has it. Null when nothing changed.
async function keepWorktree(info, workerName) {
  if (!info || !info.wtDir) return null;
  const q = { cwd: info.wtDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 };
  try {
    const st = String(await gitRun(['status', '--porcelain'], q)).trim();
    if (st) {
      await gitRun(['add', '-A'], q);
      await gitRun(['-c', 'user.name=Akron Swarm', '-c', 'user.email=swarm@akronlogic.com', 'commit', '-m', `swarm wip: ${workerName || 'worker'} (stopped)`, '--no-verify'], q);
    }
    const ahead = Number(String(await gitRun(['rev-list', '--count', `${info.baseHead}..HEAD`], q)).trim()) || 0;
    if (!ahead) return null;
    return { path: info.wtDir, branch: info.wtBranch, gitRoot: info.gitRoot, baseHead: info.baseHead };
  } catch (_) { return null; }
}

// The worktree of a worker being resumed: the kept folder when it is still there
// on its branch, else a fresh checkout of the branch (the temp folder may have been
// cleaned or the worktree reclaimed; the branch keeps the work).
async function reopenWorktree(prev) {
  const gitRoot = prev.gitRoot;
  const q = (cwd) => ({ cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
  let baseHead = prev.baseHead || '';
  if (!baseHead) { try { baseHead = String(await gitRun(['merge-base', 'HEAD', prev.branch], q(gitRoot))).trim(); } catch (_) {} }
  if (prev.path && fs.existsSync(prev.path)) {
    try {
      const head = String(await gitRun(['rev-parse', '--abbrev-ref', 'HEAD'], q(prev.path))).trim();
      if (head === prev.branch) return { gitRoot, wtDir: prev.path, wtBranch: prev.branch, baseHead, reused: true, resumed: true };
    } catch (_) {}
  }
  await gitRun(['rev-parse', '--verify', prev.branch], q(gitRoot)); // throws when the branch is gone
  try { await gitRun(['worktree', 'prune'], q(gitRoot)); } catch (_) {}
  const dir = path.join(os.tmpdir(), `akron-${String(prev.branch).replace(/[\\/]+/g, '-')}-r${Date.now().toString(36)}`);
  await gitRun(['worktree', 'add', dir, prev.branch], q(gitRoot));
  return { gitRoot, wtDir: dir, wtBranch: prev.branch, baseHead, reused: false, resumed: true };
}

// Worktrees kept by killed, timed-out or failed workers (settleWorkerWorktree, hunt 53): their work
// sits as a WIP commit on the swm-* branch, so the temp folder is removed when it is clean, the
// branch stays, and each is named for the person. A folder with uncommitted edits (the WIP commit
// did not happen) stays too, with its path. Nothing unmerged is deleted here. A branch a result still
// carries as its `worktree` is left to the run's own merge and resume handling. Returns what is left.
async function releaseKeptWorktrees(keptWorktrees, doneResults) {
  const live = new Set((doneResults || []).filter((r) => r && r.worktree && r.worktree.branch).map((r) => r.worktree.branch));
  const seen = new Set();
  const left = [];
  for (const k of keptWorktrees || []) {
    if (!k || !k.branch || live.has(k.branch) || seen.has(k.branch)) continue;
    seen.add(k.branch);
    let clean = true;
    if (k.path && fs.existsSync(k.path)) {
      try { clean = !String(await gitRun(['status', '--porcelain'], { cwd: k.path, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 })).trim(); } catch (_) { clean = false; }
    }
    if (clean && k.gitRoot && k.path) {
      const q = { cwd: k.gitRoot, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 };
      try { require('./worktree-limits').release(k.path); } catch (_) {}
      try { (await gitRun(['worktree', 'remove', '--force', k.path], q)); } catch (_) {}
      try { fs.rmSync(k.path, { recursive: true, force: true }); } catch (_) {}
      try { (await gitRun(['worktree', 'prune'], q)); } catch (_) {}
    }
    left.push({ taskId: k.taskId || '', worker: k.worker || '', branch: k.branch, path: clean ? '' : (k.path || '') });
  }
  return left;
}
const keptBranchesNotice = (left) => `Swarm: unmerged work of ${left.length} worker(s) is kept on its branch: ${left.map((k) => `${k.worker ? '@' + k.worker : k.taskId} on ${k.branch}${k.path ? ` (folder ${k.path} has uncommitted edits)` : ''}`).join('; ')}. Merge or delete these branches when you are done with them.`;

// What a worker's worktree becomes when the worker ends: a successful one keeps it for
// the reconcile step; an untouched one is discarded; an abandoned one that holds commits or
// edits is KEPT (WIP-committed on its branch), never `branch -D`, so a resume survives.
async function settleWorkerWorktree(info, workerName, { abandoned = false } = {}) {
  if (!info || !info.wtDir) return { kept: null, discarded: false };
  try { require('./worktree-limits').release(info.wtDir); } catch (_) {} // the worker ended: a finished worktree is not "in use"
  const q = { cwd: info.wtDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 };
  let hasWork = true; // unknown state counts as work: keeping is the safe side
  try {
    const st = String(await gitRun(['status', '--porcelain'], q)).trim();
    const ahead = Number(String(await gitRun(['rev-list', '--count', `${info.baseHead}..HEAD`], q)).trim()) || 0;
    hasWork = Boolean(st) || ahead > 0;
  } catch (_) {}
  if (!hasWork) { await discardWorktree(info.gitRoot, info.wtDir, info.wtBranch); return { kept: null, discarded: true }; }
  if (!abandoned) return { kept: null, discarded: false };
  const kept = await keepWorktree(info, workerName);
  // keepWorktree answers null only for no commits at all; the branch still exists then.
  return { kept: kept || { path: info.wtDir, branch: info.wtBranch, gitRoot: info.gitRoot, baseHead: info.baseHead }, discarded: false };
}

// The user's own git operation in progress in the checkout (a merge, rebase, cherry-pick, revert or
// bisect), by name; '' when there is none. Nothing of the Swarm's is merged into such a checkout.
async function inProgressGitOperation(gitRoot) {
  let gitDir = '';
  try { gitDir = String(await gitRun(['rev-parse', '--git-dir'], { cwd: gitRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 })).trim(); } catch (_) { return ''; }
  if (!gitDir) return '';
  const dir = path.resolve(gitRoot, gitDir);
  const marks = [['MERGE_HEAD', 'merge'], ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert'], ['BISECT_LOG', 'bisect']];
  for (const [f, what] of marks) { if (fs.existsSync(path.join(dir, f))) return what; }
  return '';
}

async function reconcileWorkerWorktrees(doneResults, rootCwd, emit, { autoCommit = false, resolver = null, shadowCheck = null } = {}) {
  // These git calls run synchronously on Electron's main process: a git that
  // never returns froze the whole app (a live 14-agent run hung 21 min in
  // `git apply` waiting on stdin). Every call here is time-limited.
  const out = { merged: [], conflicts: [], resolved: [] };
  // Only finished work merges: a worker the user paused (or a stopped one kept to
  // resume later) keeps its worktree and branch until it is resumed.
  const withWt = (doneResults || []).filter((r) => r && r.worktree && r.worktree.branch && r.worktree.path && !r.worktree.merged && (!r.status || r.status === 'done'));
  // Who changed each file so far, for the conflict resolver's prompt.
  const owners = new Map();
  const intentOf = (r) => ({ worker: r.name, title: r.title || '', summary: String(r.result || '').replace(/\n*\[Worktree[^\]]*\]/g, '').slice(0, 600) });
  const noteOwners = (r, files) => { for (const f of files) { if (!owners.has(f)) owners.set(f, []); owners.get(f).push(intentOf(r)); } };
  if (!withWt.length) return out;
  const gitRoot = withWt[0].worktree.gitRoot || rootCwd;
  if (!gitRoot || !fs.existsSync(gitRoot)) return out;
  // Hunt 53: with the user's own merge or rebase in progress our `git merge` refused to start, and the
  // `merge --abort` that followed cancelled the USER's merge. Nothing is merged into that checkout;
  // every worker branch is kept and named, to merge once the operation is finished or aborted.
  const busy = await inProgressGitOperation(gitRoot);
  if (busy) {
    for (const r of withWt) {
      const { branch, path: wtDir } = r.worktree;
      let files = [];
      try { files = String(await gitRun(['-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', `HEAD...${branch}`], { cwd: gitRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 })).split(/\r?\n/).filter(Boolean); } catch (_) {}
      out.conflicts.push({ worker: r.name, branch, path: wtDir, files, error: `the project has a ${busy} in progress; finish or abort it, then merge branch ${branch}` });
    }
    if (typeof emit === 'function') {
      emit({ type: 'swarm', phase: 'merge-skipped', reason: busy, branches: withWt.map((r) => r.worktree.branch) });
      emit({ type: 'notice', text: `Swarm: your project has a ${busy} in progress, so no worker change was merged into it. Finish or abort the ${busy}, then merge: ${withWt.map((r) => `${r.name} on branch ${r.worktree.branch}`).join('; ')}.` });
    }
    return out;
  }

  for (const r of withWt) {
    const { branch, path: wtDir } = r.worktree;
    let diffFiles = '';
    try {
      diffFiles = (await gitRun(['-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', `HEAD...${branch}`], {
        cwd: gitRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      })).trim();
    } catch (_) {
      continue;
    }
    if (!diffFiles) {
      try { require('./worktree-limits').release(wtDir); } catch (_) {}
      try { (await gitRun(['worktree', 'remove', '--force', wtDir], { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] })); } catch (_) {}
      try { fs.rmSync(wtDir, { recursive: true, force: true }); } catch (_) {}
      try { (await gitRun(['worktree', 'prune'], { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] })); } catch (_) {}
      try { (await gitRun(['branch', '-D', branch], { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] })); } catch (_) {}
      delete r.worktree;
      continue;
    }
    // The Database Impact Card (lanes-db.js): new migrations and schema changes are
    // named before they reach the user's checkout.
    try {
      const ldb = require('./lanes-db');
      const impact = ldb.dbImpact(diffFiles.split(/\r?\n/).filter(Boolean));
      const txt = ldb.impactText(r.name || branch, impact);
      if (txt && typeof emit === 'function') {
        emit({ type: 'swarm', phase: 'db_impact', worker: r.name, branch, migrations: impact.migrations, schema: impact.schema });
        emit({ type: 'notice', text: txt });
      }
    } catch (_) {}
    let ourMerge = false; // only a merge this run started is ever aborted
    try {
      if (autoCommit) {
        ourMerge = true;
        (await gitRun(['-c', 'user.name=Akron Swarm', '-c', 'user.email=swarm@akronlogic.com', 'merge', '--no-ff', '--no-edit', branch], {
          cwd: gitRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }));
      } else {
        // The worker's whole change as one patch, applied to the working tree
        // only (no index, no commit). A failure falls through to the per-file
        // fallback below, which also writes files without committing.
        const patch = (await gitRun(['diff', '--binary', `HEAD...${branch}`], {
          cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024,
        }));
        if (patch && patch.length) {
          // From a file, not stdin: a piped patch could leave git apply
          // blocked reading stdin forever.
          const tmpPatch = require('path').join(require('os').tmpdir(), `akron-swarm-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.patch`);
          fs.writeFileSync(tmpPatch, patch);
          try {
            (await gitRun(['apply', '--whitespace=nowarn', tmpPatch], { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] }));
          } finally {
            try { fs.rmSync(tmpPatch, { force: true }); } catch (_) {}
          }
        }
      }
      r.worktree.merged = true;
      out.merged.push({ worker: r.name, branch, files: diffFiles.split(/\r?\n/).filter(Boolean) });
      noteOwners(r, diffFiles.split(/\r?\n/).filter(Boolean));
      r.result = String(r.result || '').replace(/\n*\[Worktree preserved:[^\]]+\]/g, '') + (autoCommit
        ? `\n\n[Worktree merged into HEAD: branch=${branch}]`
        : `\n\n[Worktree changes applied to the workspace, not committed: branch=${branch}]`);
      try { require('./worktree-limits').release(wtDir); } catch (_) {}
      try { (await gitRun(['worktree', 'remove', '--force', wtDir], { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] })); } catch (_) {}
      try { fs.rmSync(wtDir, { recursive: true, force: true }); } catch (_) {}
      try { (await gitRun(['worktree', 'prune'], { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] })); } catch (_) {}
      try { (await gitRun(['branch', '-D', branch], { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] })); } catch (_) {}
      if (typeof emit === 'function') {
        emit({ type: 'swarm', phase: 'worktree_merged', worker: r.name, branch, files: out.merged[out.merged.length - 1].files });
      }
    } catch (mergeErr) {
      if (autoCommit && ourMerge) { try { (await gitRun(['merge', '--abort'], { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] })); } catch (_) {} }
      const errTxt = String((mergeErr && (mergeErr.stderr || mergeErr.message)) || mergeErr || '');
      const changedList = diffFiles.split(/\r?\n/).filter(Boolean);
      // No "write the worker's copy over the file" shortcut when git refuses because of local changes: it
      // replaced the user's own uncommitted edits and lost the worker's deletions (hunt, 12 Dec 2026). The
      // per-file 3-way merge below merges against what is on disk, so those edits are kept.
      // The same files changed by two workers: a real 3-way merge per file, then one
      // resolver turn for what still conflicts, each result checked before it is
      // kept (swarm-merge3.js). Only if that fails is the conflict left to the user.
      let m3 = null;
      try {
        m3 = await require('./swarm-merge3').mergeBranchFiles(gitRoot, {
          branch, files: changedList, resolver, shadowCheck, emit,
          intents: { ours: (rel) => owners.get(rel) || [], theirs: intentOf(r) },
        });
      } catch (e) { m3 = { ok: false, error: String((e && e.message) || e) }; }
      if (m3 && m3.ok) {
        if (autoCommit) {
          try {
            // Only these paths, literally (no globs): the user's other staged work is not swept into the commit.
            (await gitRun(['--literal-pathspecs', 'add', '-A', '--', ...changedList], { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] }));
            (await gitRun(['-c', 'core.quotepath=off', '-c', 'user.name=Akron Swarm', '-c', 'user.email=swarm@akronlogic.com', '--literal-pathspecs', 'commit', '--no-verify', '-m', `swarm: merge ${r.name || branch}`, '--', ...changedList], { cwd: gitRoot, stdio: ['ignore', 'pipe', 'pipe'] }));
          } catch (_) { /* left uncommitted: still in the working tree */ }
        }
        r.worktree.merged = true;
        out.merged.push({ worker: r.name, branch, files: changedList, ...(m3.resolved.length ? { resolved: m3.resolved } : {}), ...(m3.clean.length ? { threeWay: m3.clean } : {}) });
        if (m3.resolved.length || m3.clean.length) out.resolved.push({ worker: r.name, branch, threeWay: m3.clean, resolved: m3.resolved });
        noteOwners(r, changedList);
        r.result = String(r.result || '').replace(/\n*\[Worktree preserved:[^\]]+\]/g, '') + `\n\n[Worktree merged into workspace with a 3-way merge${m3.resolved.length ? ` (conflicts resolved in ${m3.resolved.join(', ')})` : ''}: branch=${branch}]`;
        await discardWorktree(gitRoot, wtDir, branch);
        if (typeof emit === 'function') {
          emit({ type: 'swarm', phase: 'worktree_merged', worker: r.name, branch, files: changedList, threeWay: m3.clean, resolved: m3.resolved });
          if (m3.resolved.length) emit({ type: 'notice', text: `Swarm: ${r.name} and another worker changed ${m3.resolved.join(', ')}; the conflict was resolved and checked automatically.` });
        }
        continue;
      }
      if (typeof emit === 'function') {
        emit({ type: 'swarm', phase: 'conflict-failed', worker: r.name, branch, error: String((m3 && m3.error) || '').slice(0, 300), restoreErrors: (m3 && m3.restoreErrors) || undefined });
        // Round 16: a rollback that could not put a file back is said first and in full, never cut off the end.
        if (m3 && Array.isArray(m3.restoreErrors) && m3.restoreErrors.length) {
          emit({ type: 'notice', text: `Swarm: WARNING: undoing ${r.name}'s failed merge could not restore ${m3.restoreErrors.length} file(s) in your project: ${m3.restoreErrors.slice(0, 6).map((x) => `${x.file} (${x.why})`).join('; ')}. Check them before continuing; the worker's branch ${branch} is kept at ${wtDir}.` });
        }
        // 11 Dec: without this the person only saw the worker as "done" (the conflict reached the
        // Supervisor's review prompt alone, and a run without a review never mentioned it).
        emit({ type: 'notice', text: `Swarm: ${r.name}'s change${changedList.length ? ` to ${changedList.slice(0, 6).join(', ')}` : ''} conflicts with another worker's and was NOT merged. Its branch ${branch} is kept at ${wtDir} for manual resolution.` });
      }
      out.conflicts.push({
        worker: r.name,
        branch,
        path: wtDir,
        files: changedList,
        error: (String((m3 && m3.error) || '') || errTxt).slice(0, 300),
        ...(m3 && Array.isArray(m3.restoreErrors) && m3.restoreErrors.length ? { restoreErrors: m3.restoreErrors } : {}),
      });
    }
  }
  return out;
}

//         maxTasks?, maxSteps?, cwd?, signal?, critique?, supervisor? }
// Ask the DeepSeek Flash dispatcher (Settings → Auto router) which available
// frontier model should supervise this goal. Null without a key, on timeout,
// or when it names a model that is not usable now — the caller keeps its pick.
// Pre-flight: before a swarm dispatches, one model per account gets a one-word
// request (all accounts in parallel). "Signed in" is not "working": an account
// can be out of credit or rate limited and only a real request shows it. A
// failing account is marked dead (provider-gate) and left out of the roster, so
// workers only go to accounts that just answered. Cached 20 min per account.
const PREFLIGHT_TTL_MS = 20 * 60 * 1000;
const preflightCache = new Map(); // account -> { at, ok, why, model }
async function preflightRoster(roster, ping, { emit = () => {}, timeoutMs = 20000, now = Date.now } = {}) {
  const groups = new Map();
  for (const r of roster) {
    const k = accountOf(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const results = await Promise.all([...groups.entries()].map(async ([acc, rows]) => {
    const cached = preflightCache.get(acc);
    if (cached && now() - cached.at < PREFLIGHT_TTL_MS) return { acc, ...cached, cached: true };
    const probe = rows.slice().sort((a, b) => TIER_RANK[b.tier] - TIER_RANK[a.tier])[0];
    let ok = false; let why = '';
    try {
      const r = await Promise.race([
        Promise.resolve(ping(probe)),
        new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: `no reply in ${Math.round(timeoutMs / 1000)}s` }), timeoutMs)),
      ]);
      ok = !!(r && r.ok); why = r && !r.ok ? String(r.error || 'failed').slice(0, 160) : '';
    } catch (e) { why = String((e && e.message) || e).slice(0, 160); }
    const rec = { at: now(), ok, why, model: probe.model };
    preflightCache.set(acc, rec);
    if (!ok) { try { gate.markAccountDead(probe, 'pre-flight: ' + why, 20 * 60 * 1000); } catch (_) { /* ignore */ } }
    return { acc, ...rec };
  }));
  const dead = new Set(results.filter((x) => !x.ok).map((x) => x.acc));
  const live = roster.filter((r) => !dead.has(accountOf(r)));
  emit({ type: 'swarm', phase: 'preflight', checked: results.length, live: results.filter((x) => x.ok).length,
    accounts: results.map((x) => ({ account: String(x.acc).replace(/^bill\|/, ''), ok: x.ok, model: x.model, why: x.why, cached: !!x.cached })) });
  // Nothing answered: keep the roster and let per-worker failover try.
  return live.length ? live : roster;
}

// Models the last live test (Settings → Pick best models) saw fail, within 2 h.
function recentlyFailedModels(now = Date.now()) {
  try {
    const p = require('path').join((process.env.AUTOBOT_HOME || require('path').join(require('os').homedir(), '.autobot')), 'model-autopick-last.json');
    const d = JSON.parse(require('fs').readFileSync(p, 'utf8'));
    if (!d || now - Number(d.at || 0) > 2 * 3600 * 1000) return new Set();
    return new Set((d.results || []).filter((x) => x && x.ok === false).map((x) => String(x.model || '').toLowerCase()));
  } catch (_) { return new Set(); }
}

// Auto (DeepSeek V4.1) picks the Swarm supervisor. It first judges the goal's
// size (planBudget), then chooses only from models that are healthy right now
// and did not fail the last live test: a complex goal gets the strongest
// critical model; a simple one doesn't burn it.
async function pickSupervisorWithDispatcher(goal, roster, opts = {}) {
  const cfg = opts.autoRouterConfig;
  if (!cfg || !cfg.hasKey || !Array.isArray(roster)) return null;
  const failed = opts.failedModels || recentlyFailedModels();
  const usable = roster.filter((r) => r && r.model && r.frontier
    && (!gate || typeof gate.usable !== 'function' || gate.usable(r))
    && !failed.has(String(r.model).toLowerCase()));
  if (usable.length < 2) return null;
  const parts = planBudget(goal);
  const complexity = parts >= 10 ? 'complex' : parts >= 6 ? 'medium' : 'simple';
  const preferred = complexity === 'simple'
    ? usable.filter((r) => r.tier !== 'critical')
    : usable.filter((r) => r.tier === 'critical');
  const pool = preferred.length >= 1 ? preferred : usable;
  const taskRouter = opts.taskRouter || require('./task-router');
  const out = await taskRouter.dispatchWithDeepSeekFlash({
    prompt: `Pick the PLANNER/SUPERVISOR model for a multi-agent swarm. It plans the work, assigns models and skills, and reviews every worker's result.
Task complexity: ${complexity} (about ${parts} independent parts). For complex work pick the strongest reasoning model; for simple work a strong but cheaper one is enough.
Choose ONLY from the available models (all answered recently and are healthy). Goal:
` + String(goal || '').slice(0, 4000),
    availableModels: pool.map((r) => r.model),
    autoRouterConfig: cfg,
    timeoutMs: 3500,
    signal: opts.signal || null,
    hydrateProvider: typeof opts.hydrateProvider === 'function' ? opts.hydrateProvider : null,
  });
  const id = String((out && (out.model || out.modelId)) || '').toLowerCase();
  const hit = id ? pool.find((r) => String(r.model).toLowerCase() === id) : null;
  // Off-list or no answer: null, so the caller's own supervisor choice stands.
  return hit || null;
}

async function swarm(goal, opts = {}) {
  const { runAgent } = opts;
  if (typeof runAgent !== 'function') throw new Error('swarm requires a runAgent function');
  if (!goal || !String(goal).trim()) throw new Error('swarm requires a goal');
  const emit = opts.emit || (() => {});
  const started = Date.now();
  if (opts.cwd) cliRunner.ensureGeminiTrustedFolder(opts.cwd);
  const swarmUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, calls: 0, context_tokens: 0, model: '' };
  // Budget (Settings › Orchestrator & Swarm): tokens stop new workers; time also stops running ones.
  const budget = swarmBudget(opts.budget);
  // With no budget set, the cost guard's default ceiling applies (cost-guard.js).
  budget.tokens = require('./cost-guard').runBudgetTokens(budget.tokens);
  let budgetReason = '';
  let wrapUpAsked = '';
  // Dollar budget (optional): every call priced with usage-estimator; a warning at
  // 80%, and at 100% no new work starts (swarm-cost.js).
  const costMeter = swarmCost.createCostMeter({
    limitUsd: budget.usd,
    onWarn: (i) => {
      emit({ type: 'notice', text: `Swarm has spent ${i.text}: 80% of its dollar budget. At the limit no new worker starts.` });
      emit({ type: 'swarm', phase: 'budget-warn', spentUsd: i.spent, limitUsd: i.limit });
    },
    onLimit: (i) => budgetHit(`dollar budget reached (${i.text})`),
  });
  let callSeq = 0;
  let unsubscribeSteer = null;
  let unregisterControl = null;
  const budgetWorkers = { map: null }; // the run's workerName -> AbortController map, once created
  // The user's messages while the team works, from the very start (2 Dec 2026:
  // "stop and give me what you got" and "i said stop now" were shown in the chat
  // and reached nobody; a "stop" while the Supervisor planned was ignored too).
  // A stop request ends the planning or the workers now and the Supervisor
  // answers from what is done; anything else goes on the board and to the
  // Supervisor. `boardRef` is filled once the board exists.
  const userNotes = [];
  const steerNames = new Map(); // a worker's id (and title) in the window -> its name for notes (item 81)
  // Plan item 27: each note also reaches every running worker at its next step, with receipts.
  const steerHub = require('./steer-receipts').createSteerHub({ emit });
  const planStop = new AbortController();
  const boardRef = { board: null };
  const budgetHit = (why) => {
    if (budgetReason) return;
    budgetReason = why;
    emit({ type: 'notice', text: `Swarm ${why} — no new workers start; finished work is kept.` });
    emit({ type: 'swarm', phase: 'budget', reason: why, tokens: swarmUsage.total_tokens, ms: Date.now() - started });
    // Any budget (tokens, dollars, time, stop) ends the running workers too, not only the unstarted ones.
    for (const ac of (budgetWorkers.map ? budgetWorkers.map.values() : [])) { try { ac.abort(); } catch (_) {} }
  };
  const checkTokenBudget = () => {
    if (budget.tokens > 0 && swarmUsage.total_tokens >= budget.tokens) budgetHit(`token budget reached (${swarmUsage.total_tokens.toLocaleString('en-US')} of ${budget.tokens.toLocaleString('en-US')} tokens)`);
  };
  const timeBudgetTimer = budget.minutes > 0 ? setTimeout(() => {
    budgetHit(`time budget reached (${budget.minutes} min)`);
    for (const ac of (budgetWorkers.map ? budgetWorkers.map.values() : [])) { try { ac.abort(); } catch (_) {} }
  }, budget.minutes * 60000) : null;
  if (timeBudgetTimer && typeof timeBudgetTimer.unref === 'function') timeBudgetTimer.unref();
  unsubscribeSteer = opts.steer && typeof opts.steer.onSteer === 'function' ? opts.steer.onSteer((note, meta) => {
    const text = String(note || '').trim();
    if (!text) return;
    const to = meta && meta.to ? String(meta.to) : '';
    if (to) {
      // Item 81: typed into one agent's terminal, for that agent only. The window names a worker
      // by its id; the Supervisor takes it in its answer.
      if (to === 'supervisor') {
        userNotes.push(`(to the Supervisor) ${text}`);
        emit({ type: 'steer_receipt', state: 'queued', to: 'supervisor', key: 'supervisor', text: text.slice(0, 300) });
        emit({ type: 'notice', text: 'Your note for the Supervisor is kept: its answer takes it in.' });
        return;
      }
      const worker = steerNames.get(to) || to;
      userNotes.push(`(to @${worker}) ${text}`);
      steerHub.add(text, { to: worker, key: to });
      if (boardRef.board) { try { boardRef.board.post({ from: 'user', channel: 'general', to: worker, text }); } catch (_) {} }
      return;
    }
    userNotes.push(text);
    if (isUserStop(text)) {
      wrapUpAsked = text;
      budgetHit('stopped by you');
      try { planStop.abort(); } catch (_) {}
      for (const ac of (budgetWorkers.map ? budgetWorkers.map.values() : [])) { try { ac.abort(); } catch (_) {} }
      emit({ type: 'notice', text: 'Stopping the team: the Supervisor writes the answer from what is done so far.' });
    } else {
      steerHub.add(text);
      if (boardRef.board) { try { boardRef.board.post({ from: 'user', channel: 'general', text }); } catch (_) {} }
    }
  }) : null;
  try {
  const trackedRunAgent = async (agentOpts = {}) => {
    const callerEmit = typeof agentOpts.emit === 'function' ? agentOpts.emit : () => {};
    let memberLastUsage = null;
    let memberLastModel = '';
    const callKey = 'c' + (++callSeq);
    const counted = { prompt: 0, completion: 0, total: 0 }; // already added to swarmUsage live
    const addLive = (u) => {
      const n = usageEstimator.normalizeCallUsage(u);
      if (!n) return;
      const dp = Math.max(0, (n.prompt_tokens || 0) - counted.prompt);
      const dc = Math.max(0, (n.completion_tokens || 0) - counted.completion);
      const dt = Math.max(0, (n.total_tokens || 0) - counted.total);
      counted.prompt += dp; counted.completion += dc; counted.total += dt;
      swarmUsage.prompt_tokens += dp; swarmUsage.completion_tokens += dc; swarmUsage.total_tokens += dt;
      if (dt) checkTokenBudget();
    };
    let out;
    try {
      out = await runAgent({
        ...agentOpts,
        emit: (evt) => {
          // A sub-swarm's usage events (subrun) are not this call's own usage; the live meter skips them too.
          if (evt && evt.type === 'usage' && evt.usage && !evt.subrun) { memberLastUsage = evt.usage; if (evt.model) memberLastModel = evt.model; addLive(evt.usage); }
          else if (evt && evt.type === 'done' && evt.usage && !evt.subrun) { memberLastUsage = evt.usage; if (evt.model) memberLastModel = evt.model; }
          // A call still running counts toward the dollar budget with its latest usage.
          if (evt && evt.type === 'usage' && evt.usage && !evt.subrun && costMeter.limit) costMeter.live(callKey, swarmCost.callCost(agentOpts.provider, evt.usage, evt.model));
          callerEmit(evt);
        },
      });
    } catch (e) {
      costMeter.settle(callKey, memberLastUsage ? swarmCost.callCost(agentOpts.provider, memberLastUsage, memberLastModel) : 0);
      throw e;
    }
    const lastU = memberLastUsage || (Array.isArray(out) ? ([...out].reverse().find((m) => m && m.usage) || {}).usage : null);
    costMeter.settle(callKey, lastU ? swarmCost.callCost(agentOpts.provider, lastU, memberLastModel || (lastU && lastU.model) || undefined) : 0);
    const normU = usageEstimator.normalizeCallUsage(lastU);
    if (normU) {
      // Whatever the per-event meter did not already count.
      swarmUsage.prompt_tokens += Math.max(0, (normU.prompt_tokens || 0) - counted.prompt);
      swarmUsage.completion_tokens += Math.max(0, (normU.completion_tokens || 0) - counted.completion);
      swarmUsage.total_tokens += Math.max(0, (normU.total_tokens || 0) - counted.total);
      swarmUsage.calls += Number(lastU && lastU.calls) || 1;
      const ctx = Number(lastU && lastU.context_tokens) || normU.prompt_tokens || 0;
      if (ctx > swarmUsage.context_tokens) swarmUsage.context_tokens = ctx;
      if (!swarmUsage.model && (lastU && lastU.model)) swarmUsage.model = lastU.model;
      emit({ type: 'usage', subrun: true, usage: { ...swarmUsage }, model: swarmUsage.model });
      checkTokenBudget();
      // The supervisor's own planning + review calls, for its Mission Control card.
      if (supervisor && agentOpts.provider === supervisor) {
        supUsage.total += normU.total_tokens || 0;
        supUsage.prompt += normU.prompt_tokens || 0;
        supUsage.completion += normU.completion_tokens || 0;
        supUsage.cost += usageEstimator.estimateCostUsd((lastU && lastU.model) || supervisor.model, normU, supervisor.oauthProvider ? '' : supervisor.baseURL) || 0;
        emit({ type: 'swarm', phase: 'agent-usage', id: 'supervisor', tokens: supUsage.total, prompt: supUsage.prompt, completion: supUsage.completion, costUsd: supUsage.cost, model: (lastU && lastU.model) || supervisor.model, provider: supervisor.oauthProvider || supervisor.baseURL || '' });
      }
    }
    return out;
  };
  const supUsage = { total: 0, prompt: 0, completion: 0, cost: 0 };
  // Role pools (FreeLLMAPI layout): supervisor on Planner, workers on Coder
  // (or the role/tier the plan asks for), each with its own downward failover
  // chain. Without pools the swarm keeps the frontier-only roster, but every
  // worker now gets a failover chain too instead of a single pinned model.
  const poolOrch = (opts.poolOrchestrator && router.poolsConfig(opts.poolOrchestrator))
    ? opts.poolOrchestrator
    : (opts.orchestrator && router.poolsActive(opts.orchestrator, opts.provider) ? opts.orchestrator : null);
  const poolBase = opts.provider || null;
  let roster;
  if (poolOrch) {
    const rawPoolRows = [];
    for (const r of router.ROLES) {
      for (const row of router.resolve(poolOrch, r, poolBase)) if (row.role === r) rawPoolRows.push({ ...row, jobRole: r });
    }
    const frontierPoolRows = rawPoolRows.filter((row) => isFrontier(row));
    roster = frontierPoolRows.length ? frontierPoolRows : rawPoolRows;
  } else {
    roster = buildRoster({ orchestrator: opts.orchestrator, provider: opts.provider, frontierOnly: true });
  }
  if (opts.filterConnectedCli === true && typeof router.filterConnectedCliRows === 'function') {
    const filteredRoster = router.filterConnectedCliRows(roster, { providerStatus: opts.providerStatus, strict: true });
    if (Array.isArray(filteredRoster) && filteredRoster.length) {
      roster = filteredRoster;
    }
  }

  // Never hand Swarm work (or supervision) to a subscription that is signed out.
  const { isSignedOutRow, currentAccounts } = require('./account-health');
  const swarmAccounts = Array.isArray(opts.oauthAccounts) ? opts.oauthAccounts : currentAccounts();
  {
    const live = roster.filter((r) => !isSignedOutRow(r, swarmAccounts));
    if (live.length) roster = live;
  }
  // Pre-flight: only accounts that answer right now get work (skipped in unit
  // tests unless asked for, and when there is nothing to choose between).
  const wantPreflight = opts.preflight === true || (opts.preflight !== false && !process.env.NODE_TEST_CONTEXT && !opts.tasks);
  if (wantPreflight && new Set(roster.map(accountOf)).size > 1) {
    const ping = typeof opts.preflightPing === 'function' ? opts.preflightPing : async (row) => {
      // Lean: the ping is asked with the short prompt and no tools. It used the full instructions,
      // about 6,300 input tokens per account on every Swarm start, counted nowhere (Windows check 5 Dec).
      const out = await runAgent({ provider: row, messages: [{ role: 'user', content: 'Reply with the single word: ok' }], maxSteps: 1, useMemory: false, leanTurn: true, nativeReplies: false, toolAllow: new Set(['__none__']), cwd: opts.cwd, signal: opts.signal });
      const last = Array.isArray(out) ? [...out].reverse().find((m) => m && m.role === 'assistant') : null;
      const text = last ? String(last.content || '') : '';
      return text && !/^(error|llm \d{3}|tool error)/i.test(text.trim()) ? { ok: true } : { ok: false, error: text.slice(0, 160) || 'no reply' };
    };
    roster = await preflightRoster(roster, ping, { emit });
  }
  const supHealthy = !opts.supervisor || !gate || typeof gate.usable !== 'function' || gate.usable(opts.supervisor);
  const pinnedSupervisor = opts.supervisor && !isSignedOutRow(opts.supervisor, swarmAccounts) && supHealthy ? opts.supervisor : null;
  if (opts.supervisor && !pinnedSupervisor) emit({ type: 'notice', text: `${opts.supervisor.model || 'The pinned supervisor'} is ${supHealthy ? 'not signed in' : 'not answering right now'} — another available model supervises this Swarm.` });

  // Track active swarm worker models so concurrent workers avoid colliding on the same model when idle ones exist.
  const activeSwarmModels = new Set();

  // A failover chain (an orchestrator object runAgent understands) for one job.
  const chainFor = (tier, index, roleHint, model, deconflict = false) => {
    if (poolOrch) {
      const role = router.normalizeRole(roleHint) || router.tierToRole(tier) || 'coder';
      const scoped = router.orchestratorFor(poolOrch, role, poolBase, { index, preferModel: model || undefined });
      if (scoped && Array.isArray(scoped.providers) && scoped.providers.length > 1) {
        const healthy = scoped.providers.filter((p) => gate.usable(p));
        const cooling = scoped.providers.filter((p) => !gate.usable(p));
        if (healthy.length && cooling.length) {
          return { ...scoped, providers: healthy.concat(cooling) };
        }
      }
      return scoped;
    }
    const base = (model && roster.find((r) => r.model === model))
      || (deconflict
        ? pickProvider(roster, tier, index, {
          busyModels: activeSwarmModels,
          isBusy: (r) => activeSwarmModels.has(String(r.model || '').toLowerCase()) || gate.inflight(r) > 0,
        })
        : pickProvider(roster, tier, index));
    if (!base) return null;
    if (deconflict && base.model) activeSwarmModels.add(String(base.model).toLowerCase());
    const rest = roster.filter((r) => r !== base);
    const orderedRest = [
      ...rest.filter((r) => gate.usable(r) && r.tier === base.tier),
      ...rest.filter((r) => gate.usable(r) && r.tier !== base.tier),
      ...rest.filter((r) => !gate.usable(r)),
    ];
    const providers = [base].concat(orderedRest);
    return { enabled: true, providers, activeIndex: 0, role: 'pinned' };
  };

  // Does the connection of `base` offer `model`? 'yes' / 'no' against what is known of it: the roster
  // rows of the same account, the row's own catalogue, and the vendor list of its subscription;
  // 'unknown' when the connection publishes no list at all (a bare keyed endpoint), where the pin
  // cannot be checked. A worker's swarm_switch_model pinned any string onto any connection (hunt 53).
  const modelOfferedBy = (base, model) => {
    const want = String(model || '').trim().toLowerCase();
    if (!want || !base || typeof base !== 'object') return 'no';
    const known = new Set();
    const acct = accountOf(base);
    const ownModel = String(base.model || '').trim().toLowerCase();
    for (const r of roster) if (r && accountOf(r) === acct && r.model && String(r.model).trim().toLowerCase() !== ownModel) known.add(String(r.model).trim().toLowerCase());
    for (const k of ['catalogModels', 'models']) {
      for (const m of (Array.isArray(base[k]) ? base[k] : [])) {
        const id = typeof m === 'string' ? m : (m && (m.id || m.model));
        if (id) known.add(String(id).trim().toLowerCase());
      }
    }
    const prov = String(base.oauthProvider || '').toLowerCase();
    if (prov) {
      try { for (const m of require('./task-router').VENDOR_MODELS_BY_PROVIDER[prov] || []) known.add(String(m).toLowerCase()); } catch (_) {}
      try {
        const spec = require('./provider-oauth').PROVIDERS[prov];
        for (const m of (spec && Array.isArray(spec.models) ? spec.models : [])) { const id = typeof m === 'string' ? m : (m && m.id); if (id) known.add(String(id).toLowerCase()); }
      } catch (_) {}
    }
    if (ownModel === want) return 'yes';
    if (!known.size) return 'unknown';
    return known.has(want) ? 'yes' : 'no';
  };

  const keyOf = (r) => (r && r.oauthProvider
    ? 'oauth|' + r.oauthProvider + '|' + String(r.model || '')
    : String((r && r.baseURL) || '') + '|' + String((r && r.model) || ''));

  // Supervisor: an explicit pin wins if frontier (or when roster has no frontier models);
  // otherwise upgrade to the strongest healthy Planner / frontier model with failover.
  // Supervisor thinking mode is ALWAYS forced to 'high' (+ `-high` variant when available).
  let supervisorOrch = null;
  let supervisor = null;
  const defaultSupOrch = chainFor('critical', 0, 'planner');
  if (pinnedSupervisor) {
    const frontierRoster = roster.filter((r) => r && r.frontier && (!gate || typeof gate.usable !== 'function' || gate.usable(r)));
    let chosenSup = pinnedSupervisor;
    if (!isFrontier(chosenSup) && frontierRoster.length) {
      chosenSup = (defaultSupOrch && defaultSupOrch.providers && defaultSupOrch.providers.find((r) => isFrontier(r)))
        || pickProvider(frontierRoster, 'critical', 0)
        || chosenSup;
    }
    supervisor = ensureHighThinkingSupervisor({ ...chosenSup, tier: 'critical' }, roster);
    const supRest = ((defaultSupOrch && Array.isArray(defaultSupOrch.providers)) ? defaultSupOrch.providers : roster)
      .filter((r) => keyOf(r) !== keyOf(supervisor));
    supervisorOrch = {
      enabled: true,
      activeIndex: 0,
      role: 'planner',
      providers: [supervisor, ...supRest],
    };
  } else {
    supervisorOrch = defaultSupOrch;
    supervisor = supervisorOrch ? ensureHighThinkingSupervisor({ ...supervisorOrch.providers[0], tier: 'critical' }, roster)
      : (opts.provider && !isSignedOutRow(opts.provider, swarmAccounts) ? ensureHighThinkingSupervisor({ ...opts.provider, tier: 'critical' }, roster)
        : (roster[0] ? ensureHighThinkingSupervisor({ ...roster[0], tier: 'critical' }, roster) : null));
    // Ignition: with a DeepSeek Flash dispatcher key saved, it chooses the
    // supervisor from the frontier models that are available right now.
    const picked = await pickSupervisorWithDispatcher(goal, roster, opts).catch(() => null);
    if (picked && keyOf(picked) !== keyOf(supervisor)) {
      supervisor = ensureHighThinkingSupervisor({ ...picked, tier: 'critical' }, roster);
      const rest = ((supervisorOrch && Array.isArray(supervisorOrch.providers)) ? supervisorOrch.providers : roster)
        .filter((r) => keyOf(r) !== keyOf(supervisor));
      supervisorOrch = { enabled: true, activeIndex: 0, role: 'planner', providers: [supervisor, ...rest] };
      const by = opts.autoRouterConfig && opts.autoRouterConfig.source === 'selected_model'
        ? `The Auto-router (${opts.autoRouterConfig.model})` : 'DeepSeek Flash';
      emit({ type: 'notice', text: `${by} picked ${supervisor.model} to supervise this Swarm.` });
    }
  }
  if (!supervisor) throw new Error('swarm has no model to run on (configure a provider or an orchestrator tier)');
  if (supervisorOrch && Array.isArray(supervisorOrch.providers)) {
    supervisorOrch = {
      ...supervisorOrch,
      providers: supervisorOrch.providers.map((p) => ensureHighThinkingSupervisor(p, roster)),
    };
  }
  // A small team job (short request, at most one kind of work: a module and its
  // tests, say) does not need a frontier model at high thinking to plan and
  // review it. Measured: a two-file job's Supervisor (Opus, high) used 129K of
  // the run's 266K tokens. A pinned Supervisor is always kept.
  const plannerPool = Boolean(opts.orchestrator && typeof router.poolsConfig === 'function' && router.poolsConfig(opts.orchestrator));
  // A mid-tier model for small jobs, only from accounts that passed the live
  // check above (roster) and are usable right now (not cooling or out of credit).
  const pickMidModel = () => {
    const ok = (r) => r && (!gate || typeof gate.usable !== 'function' || gate.usable(r)) && !isSignedOutRow(r, swarmAccounts);
    const midChain = chainFor('heavy', 0, 'coder');
    const fromChain = midChain && Array.isArray(midChain.providers) ? midChain.providers.find(ok) : null;
    const fromRoster = pickProvider(roster.filter(ok), 'heavy', 0);
    return fromChain || fromRoster || null;
  };
  if (!pinnedSupervisor && !plannerPool && isSmallTeamGoal(goal, opts)) {
    const mid = pickMidModel();
    if (mid && keyOf(mid) !== keyOf(supervisor)) {
      const was = supervisor.model;
      supervisor = ensureHighThinkingSupervisor({ ...mid }, roster); // the Supervisor always thinks at high
      const rest = ((supervisorOrch && Array.isArray(supervisorOrch.providers)) ? supervisorOrch.providers : roster).filter((r) => keyOf(r) !== keyOf(supervisor));
      supervisorOrch = { enabled: true, activeIndex: 0, role: 'planner', providers: [supervisor, ...rest] };
      emit({ type: 'notice', text: `Small team job: ${supervisor.model} supervises instead of ${was} (fewer tokens).` });
    }
  }
  const supKey = keyOf(supervisor);
  if (!roster.some((r) => keyOf(r) === supKey)) {
    roster.push({ ...supervisor, tier: 'critical', role: 'supervisor' });
  }

  if (opts.allowTrivialFastPath !== false && (!Array.isArray(opts.tasks) || !opts.tasks.length) && isTrivialConversationalPrompt(goal)) {
    const fastProv = typeof router.selectFastConversationalModel === 'function'
      ? router.selectFastConversationalModel(supervisor || opts.provider)
      : { ...(supervisor || opts.provider), _disableThinking: true };
    const out = await trackedRunAgent({
      provider: fastProv,
      orchestrator: supervisorOrch || opts.orchestrator || null,
      messages: [{ role: 'user', content: String(goal) }],
      maxSteps: 2,
      cliSingleTurn: true,
      fastTurn: true,
      cwd: opts.cwd,
      signal: opts.signal,
      emit,
    });
    const lastMsg = [...(out || [])].reverse().find((m) => m && m.role === 'assistant' && String(m.content || '').trim());
    const directAns = lastMsg ? String(lastMsg.content) : '';
    const fastMs = Date.now() - started;
    emit({ type: 'swarm', phase: 'done', ms: fastMs, fastPath: true, answer: directAns.slice(0, 4000) });
    return {
      supervisor: { model: fastProv ? fastProv.model : supervisor.model, baseURL: supervisor.baseURL, reasoningLevel: 'auto' },
      planSource: 'fast-path',
      pools: !!poolOrch,
      threads: [],
      tasks: [{ id: 't1', title: 'Direct reply', tier: 'small', model: fastProv ? fastProv.model : supervisor.model }],
      results: [{ id: 't1', name: 'direct', title: 'Direct reply', tier: 'small', model: fastProv ? fastProv.model : supervisor.model, status: 'done', ms: fastMs, result: directAns, round: 1 }],
      board: [],
      members: [],
      answer: directAns,
      reviewError: null,
      usage: swarmUsage.total_tokens > 0 ? { ...swarmUsage } : null,
      ms: fastMs,
      fastPath: true,
    };
  }

  const rosterText = poolOrch ? (router.summary(poolOrch, poolBase) || rosterSummary(roster)) : rosterSummary(roster);

  emit({
    type: 'swarm',
    phase: 'start',
    goal,
    pools: !!poolOrch,
    supervisor: { model: supervisor.model, baseURL: supervisor.baseURL, reasoningLevel: supervisor.reasoningLevel || 'high' },
    roster: roster.map((r) => ({ model: r.model, tier: r.tier, role: r.jobRole || undefined })),
  });
  const resumeState = opts.resume && typeof opts.resume === 'object' && Array.isArray(opts.resume.tasks) && opts.resume.tasks.length ? opts.resume : null;
  const routeRun = swarmRouting.startRun({ goal, supervisor: supervisor.model, roster, resumeOf: resumeState ? String(resumeState.id) : '' });
  // A per-subtask model override (Mission Control) pins that model at the head
  // of the subtask's failover chain, even when it is not a roster row.
  const pinOverride = (chain, ov) => {
    if (!ov || !chain || !Array.isArray(chain.providers) || !chain.providers.length) return chain;
    if (String(chain.providers[0].model || '').toLowerCase() === ov.toLowerCase()) return chain;
    const hit = chain.providers.find((p) => String(p.model || '').toLowerCase() === ov.toLowerCase());
    const pinned = hit || { ...chain.providers[0], model: ov, id: 'override:' + ov };
    return { ...chain, providers: [pinned].concat(chain.providers.filter((p) => p !== hit)), activeIndex: 0 };
  };

  // ---- 1. Plan ----
  let plan = null;
  let source = 'supervisor';
  if (resumeState) {
    // Resuming a stopped swarm: its saved plan, no new planning.
    plan = normalizePlan({ subtasks: resumeState.tasks, synthesis: resumeState.synthesis || '' }, { maxTasks: resumeState.tasks.length });
    if (plan) {
      source = 'resume';
      emit({ type: 'notice', text: `Resuming the stopped Swarm: finished work is kept; ${swarmState.unfinishedTasks(resumeState).length} unfinished worker(s) continue.` });
    }
  }
  if (!plan && Array.isArray(opts.tasks) && opts.tasks.length) {
    // A caller's explicit task list is kept whole (up to the safety ceiling).
    plan = normalizePlan({ subtasks: opts.tasks, synthesis: opts.synthesis }, { maxTasks: Math.max(opts.tasks.length, Number(opts.maxTasks) || 0) });
    source = 'caller';
  }
  if (!plan) {
    const planSignal = opts.signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([opts.signal, planStop.signal]) : (opts.signal || planStop.signal);
    try {
      plan = await decompose({
        runAgent: trackedRunAgent, supervisor, supervisorOrch, roster, rosterText, goal, emit,
        mcpTools: opts.mcpTools,
        maxTasks: opts.maxTasks, maxSteps: opts.maxSteps, cwd: opts.cwd, signal: planSignal,
      });
    } catch (e) { if (!wrapUpAsked) throw e; }
  }
  if (opts.signal && opts.signal.aborted) throw new Error('aborted');
  if (wrapUpAsked && source !== 'caller' && source !== 'resume') {
    // Stopped while the Supervisor was still planning: nothing was built.
    const ms = Date.now() - started;
    emit({ type: 'swarm', phase: 'done', ms, answer: 'Stopped before the team started: the plan was not finished and nothing was built or changed.' });
    return { answer: 'Stopped before the team started: the plan was not finished and nothing was built or changed. Send the request again (or a smaller part of it) when you want it done.', results: [], tasks: [], plan: null, budgetStop: budgetReason || 'stopped by you', ms };
  }
  if (!plan) {
    source = 'fallback';
    plan = { subtasks: [{ id: 't1', title: 'Complete the goal', prompt: goal, tier: 'heavy', model: null, owns: [] }], synthesis: '' };
  }

  // SWARM.md (enforced): a model the supervisor names must be in the roster and
  // healthy right now; otherwise the tier picks one.
  for (const t of plan.subtasks) {
    if (!t || !t.model) continue;
    const want = String(t.model).toLowerCase();
    const row = roster.find((r) => String(r.model || '').toLowerCase() === want);
    if (!row || (gate && typeof gate.usable === 'function' && !gate.usable(row))) {
      emit({ type: 'swarm', phase: 'model-rejected', taskId: t.id, model: t.model, reason: row ? 'not healthy right now' : 'not in the roster' });
      t.model = null;
    }
  }

  const planModel = new Map(plan.subtasks.map((t) => [String(t.id), t.model || null])); // as planned, for the saved state
  // Installed skills + agent personas, matched per subtask at launch (opts.assignSkills: false turns it off).
  const skillCatalog = opts.assignSkills === false ? null : (opts.skillCatalog || swarmSkills.loadCatalog(opts.cwd));
  const workerRulesText = swarmRules.workerSection(opts.swarmRules || swarmRules.readSwarmRules());

  // Count workers per job so each role's i-th worker starts i rows down its
  // pool when the pool asks to spread.
  const perRole = new Map();
  const tasks = plan.subtasks.map((t, i) => {
    const roleKey = poolOrch ? (router.normalizeRole(t.role) || router.tierToRole(t.tier) || 'coder') : normalizeTier(t.tier);
    const k = perRole.get(roleKey) || 0;
    perRole.set(roleKey, k + 1);
    const ov = swarmRouting.overrideFor(t);
    const chain = avoidChainFamilies(pinOverride(chainFor(t.tier, k, t.role, ov || t.model, true), ov), t.avoidFamilies);
    const provider = chain ? chain.providers[0] : (opts.provider || null);
    return {
      ...t,
      index: i,
      provider,
      chain,
      model: provider ? provider.model : null,
      tier: normalizeTier(t.tier, (provider && provider.tier) || 'heavy'),
      jobRole: poolOrch ? roleKey : null,
      ...(ov ? { overridden: ov } : {}),
    };
  });
  // SWARM.md (enforced): a verifier / critic runs on a different account than
  // the workers it checks (same domain), when another healthy account exists.
  for (const v of tasks) {
    if (!v.provider || v.overridden || !swarmRules.isVerifierTask(v)) continue;
    const vDomains = swarmSkills.taskDomains(String(v.title || ''));
    const checked = tasks.filter((w) => w !== v && w.provider && !swarmRules.isVerifierTask(w)
      && (!vDomains.length || swarmSkills.taskDomains(String(w.title || '')).some((d) => vDomains.includes(d))));
    const taken = new Set(checked.map((w) => accountOf(w.provider)));
    if (!taken.has(accountOf(v.provider))) continue;
    const healthy = (r) => !gate || typeof gate.usable !== 'function' || gate.usable(r);
    const alts = roster.filter((r) => r && healthy(r) && !taken.has(accountOf(r)));
    const alt = alts.find((r) => r.tier === v.tier) || alts.find((r) => TIER_RANK[r.tier] >= TIER_RANK[v.tier]) || alts[0];
    if (!alt) continue;
    emit({ type: 'swarm', phase: 'verifier-moved', taskId: v.id, from: v.provider.model, to: alt.model, reason: 'a verifier must not share an account with the work it checks' });
    v.provider = alt;
    v.model = alt.model;
    // Its failover chain stays off the checked accounts too.
    if (v.chain && Array.isArray(v.chain.providers)) v.chain = { ...v.chain, providers: [alt].concat(v.chain.providers.filter((p) => p !== alt && !taken.has(accountOf(p)))), activeIndex: 0 };
  }
  for (const t of tasks) {
    const rt = swarmRouting.upsertTask(routeRun, t.id, { title: t.title, tier: t.tier, model: t.model, providerRow: t.provider, status: 'pending' });
    if (rt && rt.taskKey) t.taskKey = rt.taskKey; // its tracked task on the board (team "swarm")
  }

  const planThreads = modeCollab.normalizeThreads(plan, tasks);
  const wtMode = opts.worktreeIsolation || 'auto';
  const disableWorktrees = wtMode === 'off' || wtMode === 'none' || opts.readOnly === true;
  const overlapWorktrees = wtMode === 'auto' ? modeCollab.detectOverlappingTasks(tasks) : new Set();
  for (const t of tasks) {
    if (disableWorktrees) {
      t.worktree = false;
      t.isolation = t.isolation || 'readonly';
    } else if (t.isolation === 'readonly') {
      t.worktree = false;
    } else if (wtMode === 'worktree' || wtMode === 'auto' || overlapWorktrees.has(t.id) || t.isolation === 'worktree') {
      t.worktree = true;
      t.isolation = 'worktree';
    }
  }

  emit({
    type: 'swarm',
    phase: 'planned',
    source,
    threads: planThreads,
    tasks: tasks.map((t) => ({ id: t.id, title: t.title, tier: t.tier, role: t.jobRole || undefined, model: t.model, isolation: t.isolation || undefined, taskKey: t.taskKey || undefined })),
  });

  // ---- 2. Dispatch ----
  // Every post and member state change is streamed to the UI live, so the
  // Mission Control panel shows the board as it happens (Antigravity's feed).
  const board = createBoard({
    onPost: (msg) => emit({ type: 'swarm', phase: 'board', msg }),
    onMember: (member) => emit({ type: 'swarm', phase: 'member', member }),
  });
  boardRef.board = board;
  // The plan is already made here; while workers run the supervisor watches them.
  board.setMember('supervisor', { state: 'supervising', role: 'supervisor', model: supervisor.model });
  const poolCap = poolOrch ? (router.roleLimit(poolOrch, 'coder') || MAX_CONCURRENCY) : MAX_CONCURRENCY;
  const limit = Math.max(1, Math.min(Number(opts.concurrency) || 4, poolCap, MAX_CONCURRENCY));
  const results = new Array(tasks.length);
  const rounds = new Map();
  const workerControllers = new Map(); // workerName -> AbortController
  budgetWorkers.map = workerControllers;
  const taskByWorker = new Map();
  const dynamicPromises = [];
  // A resumed swarm already holds helpers h1..hN: new ones continue after the highest, so they never overwrite a saved result.
  let dynamicCount = tasks.reduce((m, t) => { const x = /^h(\d+)$/.exec(String(t && t.id)); return x ? Math.max(m, Number(x[1])) : m; }, 0);

  // Concurrency semaphore so a worker parked in `swarm_wait` yields its slot
  // and lets unstarted or dynamically spawned helpers run without deadlocking.
  let activeSlots = 0;
  const slotWaiters = [];
  const acquireSlot = (sig) => {
    if (sig && sig.aborted) return Promise.reject(new Error('aborted'));
    if (activeSlots < limit) { activeSlots++; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      const w = {
        resolve: () => {
          if (sig) sig.removeEventListener('abort', onAb);
          activeSlots++;
          resolve();
        },
      };
      const onAb = () => {
        const idx = slotWaiters.indexOf(w);
        if (idx >= 0) slotWaiters.splice(idx, 1);
        reject(new Error('aborted'));
      };
      if (sig) sig.addEventListener('abort', onAb, { once: true });
      slotWaiters.push(w);
    });
  };
  const releaseSlot = () => {
    activeSlots = Math.max(0, activeSlots - 1);
    const next = slotWaiters.shift();
    if (next) next.resolve();
  };

  const usedNames = new Set(['supervisor']);
  const memberNameFor = (task) => {
    if (task.__worker) return task.__worker;
    const base = String(task.title || task.id || 'worker')
      .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'worker';
    let name = base;
    let n = 2;
    while (usedNames.has(name)) name = base + '-' + (n++);
    usedNames.add(name);
    task.__worker = name;
    return name;
  };
  tasks.forEach((t) => {
    const wn = memberNameFor(t);
    taskByWorker.set(wn, t);
    board.setMember(wn, { state: 'pending', role: 'worker', tier: t.tier, model: t.model });
  });

  // ---- Saved state, resume, and the board's Stop / Resume for one worker ----
  // The run is written to ~/.autobot/swarm-state as it goes (swarm-state.js), so a
  // stopped worker or a stopped swarm can be resumed, also after an app restart.
  const stateId = resumeState ? String(resumeState.id) : routeRun;
  const liveRows = new Map(); // taskId -> { status: 'running', worktree } while a worker runs
  const keptWorktrees = []; // worktrees kept by killed, timed-out or failed workers: released and named at the end (hunt 53)
  let noWorktreeNoted = false; // "not a git repository: workers edit the folder itself" is said once
  const resuming = new Set(); // task indexes the user resumed during this run
  let phase = 'dispatch'; // 'merging' once the workers are done: no more resumes in this run
  let stateSaved = false;
  const persist = (status = 'running') => {
    const res = {};
    tasks.forEach((t, i) => {
      const r = results[i] ? swarmState.packResult(results[i]) : (liveRows.get(String(t.id)) || null);
      if (r) res[String(t.id)] = r;
    });
    const ok = swarmState.save({
      id: stateId, version: 1, goal: String(goal), cwd: opts.cwd || '', status,
      startedAt: resumeState ? (resumeState.startedAt || started) : started,
      runId: routeRun, supervisorModel: supervisor.model, synthesis: (plan && plan.synthesis) || '',
      chat: opts.chat || (resumeState && resumeState.chat) || null, // its chat, model and mode: a resume runs there (swarm-resume.js)
      costUsd: costMeter.total(), tokens: swarmUsage.total_tokens,
      opts: { worktreeIsolation: opts.worktreeIsolation || null, critique: opts.critique !== false, concurrency: opts.concurrency || null, maxSteps: opts.maxSteps || 0, budget: { ...budget }, swarmAutoCommit: opts.swarmAutoCommit === true },
      tasks: tasks.map((t) => ({ id: t.id, title: t.title, prompt: t.prompt, tier: t.tier, role: t.role || null, model: planModel.get(String(t.id)) || null, owns: t.owns || [], isolation: t.isolation || null, worktree: t.worktree === true, tools: t.tools || null, ...(t.addedBy ? { addedBy: t.addedBy } : {}) })),
      results: res,
      board: board.messages.slice(-swarmState.BOARD_KEEP),
    });
    if (ok) stateSaved = true;
    return ok;
  };
  if (resumeState) {
    const saved = resumeState.results || {};
    const only = Array.isArray(opts.resumeTasks) && opts.resumeTasks.length ? new Set(opts.resumeTasks.map(String)) : null;
    tasks.forEach((t, i) => {
      const r = saved[String(t.id)];
      const wn = memberNameFor(t);
      const keep = r && (r.status === 'done' || (only && !only.has(String(t.id))) || (r.status === 'killed' && !only));
      if (keep) {
        // Finished (or not asked for): kept as it was. A finished worker whose
        // worktree was never merged (the run stopped first) merges below.
        t.__skip = true;
        const st = r.status === 'running' ? 'stopped' : r.status;
        results[i] = { ...r, id: String(t.id), name: wn, title: t.title, tier: t.tier, role: t.jobRole, model: r.model || t.model, status: st, round: r.round || 1, ms: r.ms || 0, result: r.result || '' };
        board.setMember(wn, { state: st === 'done' ? 'done' : 'stopped' });
        swarmRouting.upsertTask(routeRun, t.id, { status: st === 'stopped' && r.resumable ? 'paused' : st, ...(r.verify ? { verify: r.verify } : {}) });
      } else if (r) {
        t.__resumeFrom = { worktree: r.worktree || r.keptWorktree || null, transcript: r.transcript || '', result: r.result || '', reason: r.status === 'paused' ? 'stopped by you' : r.status === 'running' ? 'the run was interrupted' : r.status };
        rounds.set(wn, r.round || 1);
      }
    });
    if (Array.isArray(resumeState.board)) board.seed(resumeState.board);
  }
  const findTaskIdx = (key) => tasks.findIndex((t) => String(t.id) === key || memberNameFor(t) === key || (t.taskKey && t.taskKey === key) || swarmRouting.taskKey(t) === key);
  const stopWorker = (key) => {
    const i = findTaskIdx(String(key || ''));
    if (i < 0) return { ok: false, error: `No worker "${key}" in this swarm.` };
    const t = tasks[i];
    const wn = memberNameFor(t);
    const wc = workerControllers.get(wn);
    if (!wc) {
      if (results[i] || t.__started) return { ok: false, error: `@${wn} is not running${results[i] ? ` (${results[i].status})` : ''}.` };
      t.__userStopped = true; // not started yet: it will not start until resumed
      swarmRouting.upsertTask(routeRun, t.id, { status: 'paused' });
      return { ok: true, text: `@${wn} will not start (stopped by you).` };
    }
    t.__userStopped = true;
    try { wc.abort(); } catch (_) {}
    emit({ type: 'notice', text: `Stopping @${wn}: its worktree and its work so far are kept; Resume continues it.` });
    return { ok: true, text: `Stopping @${wn}.` };
  };
  const resumeWorker = (key) => {
    const i = findTaskIdx(String(key || ''));
    if (i < 0) return { ok: false, error: `No worker "${key}" in this swarm.` };
    const t = tasks[i];
    const wn = memberNameFor(t);
    if (workerControllers.has(wn) || resuming.has(i)) return { ok: false, error: `@${wn} is already running.` };
    if (phase !== 'dispatch' || (opts.signal && opts.signal.aborted)) return { ok: false, error: 'The team is merging its work now; resume this worker after the run ends.' };
    const r = results[i];
    if (!r) {
      if (t.__started) return { ok: false, error: `@${wn} is still stopping; try again in a moment.` };
      t.__userStopped = false; // never started: it starts in its turn
      swarmRouting.upsertTask(routeRun, t.id, { status: 'pending' });
      return { ok: true, text: `@${wn} will start in its turn.` };
    }
    if (r.status === 'done') return { ok: false, error: `@${wn} already finished.` };
    t.__userStopped = false;
    t.__resumeFrom = { worktree: r.worktree || r.keptWorktree || null, transcript: r.transcript || '', result: r.result || '', reason: r.status === 'paused' ? 'stopped by you' : r.status };
    resuming.add(i);
    const job = (async () => {
      try { await acquireSlot(opts.signal); } catch (_) { resuming.delete(i); return; }
      try {
        results[i] = await runOne(t, (rounds.get(wn) || 1) + 1, '');
        persist('running');
      } finally { releaseSlot(); resuming.delete(i); }
    })().catch(() => {});
    dynamicPromises.push(job);
    emit({ type: 'notice', text: `Resuming @${wn} from where it stopped.` });
    return { ok: true, text: `Resuming @${wn}.` };
  };
  unregisterControl = swarmControl.register(routeRun, { stateId, stopWorker, resumeWorker });
  persist('running');

  const onAddWorker = async (caller, a = {}) => {
    if (opts.signal && opts.signal.aborted) return 'Swarm stopped.';
    const helperCap = Math.min(MAX_DYNAMIC_WORKERS, Math.max(MIN_DYNAMIC_WORKERS, (plan && plan.subtasks ? plan.subtasks.length : 0)));
    if (dynamicCount >= helperCap) return `Helper limit reached (${helperCap} helpers max for this swarm).`;
    const prompt = String(a.prompt || a.brief || '').trim();
    if (!prompt) return 'Error: prompt required for swarm_add_worker.';
    dynamicCount++;
    const idx = tasks.length;
    const roleKey = poolOrch ? (router.normalizeRole(a.role) || router.tierToRole(a.tier) || 'coder') : normalizeTier(a.tier);
    const k = perRole.get(roleKey) || 0;
    perRole.set(roleKey, k + 1);
    const chain = chainFor(a.tier || 'heavy', k, a.role, a.model, true);
    const provider = chain ? chain.providers[0] : (opts.provider || null);
    const title = String(a.title || a.name || `helper-${dynamicCount}`).slice(0, 120);
    const newTask = {
      id: 'h' + dynamicCount,
      title,
      prompt,
      tier: normalizeTier(a.tier, (provider && provider.tier) || 'heavy'),
      role: a.role ? router.normalizeRole(a.role) : null,
      jobRole: poolOrch ? roleKey : null,
      model: provider ? provider.model : null,
      owns: Array.isArray(a.owns) ? a.owns.map(String).slice(0, 20) : [],
      addedBy: caller,
      index: idx,
      provider,
      chain,
      __worker: a.name ? (() => {
        const base = String(a.name).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'helper';
        let nm = base; let n = 2;
        while (usedNames.has(nm)) nm = base + '-' + (n++);
        usedNames.add(nm);
        return nm;
      })() : undefined,
    };
    const handle = memberNameFor(newTask);
    tasks.push(newTask);
    swarmRouting.upsertTask(routeRun, newTask.id, { title, tier: newTask.tier, model: newTask.model, providerRow: provider, status: 'pending', helper: true });
    results.push(null);
    taskByWorker.set(handle, newTask);
    board.setMember(handle, { state: 'pending', role: 'worker', tier: newTask.tier, model: newTask.model });
    board.post({ from: caller, to: handle, channel: String(newTask.id), text: `Assigned @${handle} (${title}): ${prompt.slice(0, 240)}` });
    const jobP = (async () => {
      await acquireSlot(opts.signal);
      try { results[idx] = await runOne(newTask, 1, `Spawned by @${caller}. Report back to @${caller} on the board when done.`); }
      finally { releaseSlot(); }
    })().catch(() => {});
    dynamicPromises.push(jobP);
    return `Spawned helper @${handle} (${newTask.id}, ${newTask.model || 'model'}). It is queued/running on the board.`;
  };

  const onKillWorker = (caller, a = {}) => {
    const target = String(a.name || '').replace(/^@+/, '').trim();
    if (!target || !taskByWorker.has(target)) return `No worker named "${target}".`;
    const t = taskByWorker.get(target);
    if (caller !== 'supervisor' && t.addedBy !== caller) {
      return `Permission denied: @${caller} can only kill helpers it spawned (not @${target}).`;
    }
    t.__killed = true;
    const wc = workerControllers.get(target);
    if (wc) { try { wc.abort(); } catch (_) {} }
    board.setMember(target, { state: 'killed', lastSeen: Date.now() });
    board.post({ from: caller, to: target, channel: 'general', text: `Killed @${target}${a.reason ? ': ' + a.reason : ''}` });
    return `Killed worker @${target}.`;
  };

  const onSwitchModel = (caller, a = {}) => {
    const target = String(a.name || caller).replace(/^@+/, '').trim();
    const t = taskByWorker.get(target);
    if (!t) return `No worker named "${target}".`;
    if (caller !== 'supervisor' && target !== caller && t.addedBy !== caller) {
      return `Permission denied: @${caller} cannot switch @${target}'s model.`;
    }
    let nextChain = chainFor(t.tier, t.index || 0, a.role || t.jobRole, a.model || null);
    let ignoredModel = '';
    if (a.model && (!nextChain || !nextChain.providers || !nextChain.providers.length || nextChain.providers[0].model !== a.model)) {
      const base = t.provider || opts.provider || supervisor;
      if (modelOfferedBy(base, a.model) === 'no') {
        // Not a model this connection is known to offer: the worker keeps its model (hunt 53).
        ignoredModel = String(a.model);
        const where = swarmRouting.providerLabel(base) || 'this connection';
        if (!a.role) return `Model "${ignoredModel}" is not offered by ${where}; @${target} stays on ${t.model || 'its model'}.`;
        nextChain = chainFor(t.tier, t.index || 0, a.role, null);
      } else {
        const pinned = { ...base, model: String(a.model), id: 'pinned:' + a.model };
        const tail = (nextChain && nextChain.providers ? nextChain.providers : []).filter((p) => p && p.model !== pinned.model);
        nextChain = { enabled: true, providers: [pinned].concat(tail), activeIndex: 0, role: 'pinned' };
      }
    }
    if (!nextChain || !nextChain.providers || !nextChain.providers.length) {
      return `No matching model/role found for "${a.model || a.role}".`;
    }
    t.chain = nextChain;
    t.provider = nextChain.providers[0];
    t.model = t.provider.model;
    if (a.role) t.jobRole = router.normalizeRole(a.role) || t.jobRole;
    board.setMember(target, { model: t.model });
    return `Switched @${target} to ${t.model}.${ignoredModel ? ` (Model "${ignoredModel}" is not offered by this connection and was ignored.)` : ''}`;
  };

  const runOne = async (task, round = 1, briefing = '') => {
    const name = task.title || task.id;
    const agentId = String(task.id);
    const p = task.provider || opts.provider;
    const workerName = memberNameFor(task);
    steerNames.set(agentId, workerName);
    if (name) steerNames.set(String(name), workerName);
    if (task.__killed) {
      return { id: agentId, name: workerName, title: task.title, tier: task.tier, role: task.jobRole, model: p ? p.model : null, baseURL: p ? p.baseURL : null, status: 'killed', ms: 0, result: '(killed)', round };
    }
    if (task.__userStopped) {
      // Stopped on the board before it started: it waits for Resume.
      board.setMember(workerName, { state: 'stopped', lastSeen: Date.now() });
      emit({ type: 'subagent', id: agentId, name: workerName, status: 'stopped', role: 'worker', tier: task.tier, model: p ? p.model : null, reason: 'stopped by you' });
      swarmRouting.upsertTask(routeRun, agentId, { status: 'paused' });
      return { id: agentId, name: workerName, title: task.title, tier: task.tier, role: task.jobRole, model: p ? p.model : null, baseURL: p ? p.baseURL : null, status: 'paused', ms: 0, result: '(stopped by you before it started)', round, resumable: true };
    }
    if (budgetReason) {
      emit({ type: 'subagent', id: agentId, name: workerName, status: 'stopped', role: 'worker', tier: task.tier, model: p ? p.model : null, reason: budgetReason });
      return { id: agentId, name: workerName, title: task.title, tier: task.tier, role: task.jobRole, model: p ? p.model : null, baseURL: p ? p.baseURL : null, status: 'stopped', ms: 0, result: `(not started — ${budgetReason})`, round };
    }
    rounds.set(workerName, round);
    task.__started = true;
    // Resuming a stopped worker: its earlier transcript and its kept worktree.
    const resumeFrom = task.__resumeFrom || null;
    task.__resumeFrom = null;
    const recorder = swarmState.transcriptRecorder();
    let lastTranscriptSave = 0;
    const fullTranscript = () => [resumeFrom && resumeFrom.transcript ? resumeFrom.transcript : '', recorder.text()].filter(Boolean).join('\n--- resumed ---\n');
    const channel = String(task.channel || task.id || 'general');
    const workerAc = new AbortController();
    const onParentAbort = () => workerAc.abort();
    if (opts.signal) {
      if (opts.signal.aborted) workerAc.abort();
      else opts.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    workerControllers.set(workerName, workerAc);
    let isParked = false;
    const bus = boardTools(board, workerName, {
      channel,
      signal: workerAc.signal,
      onWaitStart: () => { if (!isParked) { isParked = true; releaseSlot(); } },
      onWaitEnd: async () => {
        if (!isParked) return;
        try { await acquireSlot(workerAc.signal); isParked = false; }
        catch (e) { isParked = false; activeSlots++; throw e; }
      },
      onAddWorker,
      onKillWorker,
      onSwitchModel,
    });
    board.setMember(workerName, { state: 'working', role: 'worker', tier: task.tier, model: p ? p.model : null });
    const t0 = Date.now();
    let servedBy = p ? p.model : null;
    let subCwd = opts.cwd;
    let worktreeInfo = null;
    // A stall timer, not a deadline: every event from the worker (text, tool
    // calls, usage) re-arms it, so a busy worker is never killed — a fixed
    // 3-minute deadline cut live workers off mid-task. Only silence stops it.
    const workerTimeoutMs = Math.max(1000, Number(opts.workerTimeoutMs) || 6 * 60 * 1000);
    let lastArm = 0;
    let workerTimer = null;
    let workerTimedOut = false;
    let workerSucceeded = false; // only a finished worker's result carries its worktree
    let outcome = null; // the result object this call returns; `finally` adds the worktree it kept
    const armWorkerTimer = () => {
      if (workerTimer) clearTimeout(workerTimer);
      workerTimer = setTimeout(() => {
        workerTimedOut = true;
        try { workerAc.abort(); } catch (_) {}
      }, workerTimeoutMs);
      if (workerTimer.unref) workerTimer.unref();
    };
    const clearWorkerTimer = () => {
      if (workerTimer) { clearTimeout(workerTimer); workerTimer = null; }
    };
    const continueWt = task.__continueWorktree || null; // a follow-up round: round 1's unmerged worktree (hunt 53)
    task.__continueWorktree = null;
    const prevWt = resumeFrom && resumeFrom.worktree && resumeFrom.worktree.branch && resumeFrom.worktree.gitRoot ? resumeFrom.worktree
      : (continueWt && continueWt.branch && continueWt.gitRoot ? continueWt : null);
    if (prevWt && subCwd && opts.permissionMode !== 'plan') {
      // The worktree the worker kept when it was stopped (or a new checkout of its branch).
      try {
        const wt = await reopenWorktree(prevWt);
        const relSub = path.relative(wt.gitRoot, subCwd);
        subCwd = relSub && !relSub.startsWith('..') ? path.join(wt.wtDir, relSub) : wt.wtDir;
        cliRunner.ensureGeminiTrustedFolder(wt.wtDir);
        try { require('./worktree-limits').hold(wt.wtDir); } catch (_) {}
        worktreeInfo = wt;
      } catch (_) { worktreeInfo = null; }
    }
    // Hunt 53: when the worktree could not be made the worker silently ran in the user's own checkout,
    // beside the other workers. Now: not a git repository means there is nothing to isolate in (said
    // once); in a repository a failed worktree fails the worker, unless the task allows in-place work.
    let worktreeError = null;
    if (!worktreeInfo && (task.isolation === 'worktree' || task.worktree === true) && subCwd && opts.permissionMode !== 'plan') {
      let gitRoot = '';
      try { gitRoot = (await gitRun(['rev-parse', '--show-toplevel'], { cwd: subCwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim(); } catch (_) { gitRoot = ''; }
      if (!gitRoot) {
        if (!noWorktreeNoted) {
          noWorktreeNoted = true;
          emit({ type: 'swarm', phase: 'no-worktree', taskId: String(task.id), reason: 'not a git repository' });
        }
      } else try {
        const baseHead = (await gitRun(['rev-parse', 'HEAD'], { cwd: gitRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim();
        const slug = String(workerName || 'worker').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 28) || 'worker';
        const wtBranch = require('./branch-prefix').withBranchPrefix(`swm-${slug}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`, require('./branch-prefix').readPrefix(gitRoot));
        const wtDir = path.join(os.tmpdir(), `akron-${wtBranch.replace(/[\\/]+/g, '-')}`);
        // Over 25 Akron worktrees: reclaim old unused ones first (worktree-limits.js, plan item 29).
        try { await require('./worktree-limits').beforeCreate(os.tmpdir()); } catch (_) {}
        // A prepared spare worktree when one is ready (worktree-pool.js), else a fresh one.
        const taken = await require('./worktree-pool').take({ gitRoot, branch: wtBranch, base: baseHead, dir: wtDir });
        try { require('./worktree-limits').hold(taken.dir); } catch (_) {}
        const relSub = path.relative(gitRoot, subCwd);
        subCwd = relSub && !relSub.startsWith('..') ? path.join(taken.dir, relSub) : taken.dir;
        cliRunner.ensureGeminiTrustedFolder(taken.dir);
        if (subCwd !== taken.dir) cliRunner.ensureGeminiTrustedFolder(subCwd);
        worktreeInfo = { gitRoot, wtDir: taken.dir, wtBranch, baseHead, reused: taken.reused };
      } catch (e) {
        worktreeInfo = null;
        const why = String((e && (e.stderr || e.message)) || e || 'unknown error').split(/\r?\n/).find(Boolean) || 'unknown error';
        if (task.inPlace === true || opts.worktreeFallback === 'in-place') {
          emit({ type: 'swarm', phase: 'no-worktree', taskId: String(task.id), reason: why.slice(0, 300) });
        } else {
          worktreeError = new Error(`could not create a worktree for ${workerName} (${why.slice(0, 300)}); it did not run in your checkout`);
        }
      }
    }
    // Make the worktree runnable: dependencies, a private database and .env, its
    // own port, the project's setup hooks (see lanes.js).
    let lane = null;
    if (worktreeInfo) {
      try {
        lane = await prepareLane({ gitRoot: worktreeInfo.gitRoot, wtDir: worktreeInfo.wtDir, index: require('./lanes').nextLaneId(), runHooks: require('./git').runWorktreeHooks });
        emit({ type: 'swarm', phase: 'lane', taskId: String(task.id), port: lane.port, url: lane.url || '', linked: lane.linked, databases: lane.databases, postgres: lane.postgres && lane.postgres.name ? lane.postgres.name : '', redisDb: lane.redis && lane.redis.db ? lane.redis.db : 0, hooks: lane.hooks.length });
      } catch (_) { lane = null; }
    }
    // A verifier sees the finished work it checks: its targets' changed files are
    // copied in (from their branches) before it starts, and removed again after
    // if it left them untouched, so only its own work is committed. Without this
    // a verifier in its own worktree saw none of the hunters' reports (live run 4).
    const contextFiles = [];
    if (Array.isArray(task.__contextFrom) && task.__contextFrom.length) {
      const destRoot = worktreeInfo ? worktreeInfo.wtDir : null;
      for (const d of task.__contextFrom) {
        const r = results[d];
        const wt = r && r.worktree;
        if (!destRoot || !wt || !wt.branch || !wt.gitRoot) continue;
        try {
          const names = (await gitRun(['-c', 'core.quotePath=false', 'diff', '--name-only', `${wt.baseHead || 'HEAD'}..${wt.branch}`], { cwd: wt.gitRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 })).split(/\r?\n/).filter(Boolean);
          for (const rel of names.slice(0, 200)) {
            let buf;
            try { buf = (await gitRun(['cat-file', 'blob', `${wt.branch}:${rel}`], { cwd: wt.gitRoot, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 64 * 1024 * 1024 })); } catch (_) { continue; } // deleted upstream
            const abs = path.join(destRoot, rel);
            if (!abs.startsWith(destRoot + path.sep)) continue;
            const m3 = require('./swarm-merge3');
            try { m3.assertSafeWrite(destRoot, abs); } catch (_) { continue; } // a symlinked path component or one resolving outside the worktree: skipped
            const existed = fs.existsSync(abs);
            m3.mkdirTracked(path.dirname(abs), null);
            try { m3.assertSafeWrite(destRoot, abs); } catch (_) { continue; }
            fs.writeFileSync(abs, buf);
            contextFiles.push({ abs, rel, existed, hash: require('crypto').createHash('sha1').update(buf).digest('hex') });
          }
        } catch (_) { /* best effort: the verifier still has the brief */ }
      }
      if (contextFiles.length) emit({ type: 'swarm', phase: 'context-copied', taskId: String(task.id), files: contextFiles.map((f) => f.rel).slice(0, 40) });
    }
    const contextNote = contextFiles.length
      ? `THE FINISHED WORK YOU CHECK is already in your folder (copied from the workers you verify): ${contextFiles.map((f) => f.rel).slice(0, 30).join(', ')}. Read these files; do not wait for them.`
      : '';
    const dropUntouchedContext = async () => {
      for (const f of contextFiles) {
        try {
          if (!fs.existsSync(f.abs)) continue;
          const now = require('crypto').createHash('sha1').update(fs.readFileSync(f.abs)).digest('hex');
          if (now !== f.hash) continue; // the verifier changed it: its edit stays
          if (f.existed) (await gitRun(['checkout', '--', f.rel], { cwd: worktreeInfo.wtDir, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }));
          else fs.rmSync(f.abs, { force: true });
        } catch (_) { /* ignore */ }
      }
    };
    liveRows.set(agentId, { status: 'running', round, model: servedBy, ...(worktreeInfo ? { worktree: { path: worktreeInfo.wtDir, branch: worktreeInfo.wtBranch, gitRoot: worktreeInfo.gitRoot, baseHead: worktreeInfo.baseHead } } : {}), ...(resumeFrom && resumeFrom.transcript ? { transcript: resumeFrom.transcript } : {}) });
    persist('running');
    const workerTools = swarmTools.resolveWorkerTools(task.tools, { mcpTools: opts.mcpTools, builtinToolNames: opts.builtinToolNames });
    // The skills/persona that fit this subtask. A persona's `tools` list narrows the
    // worker's tools (board tools always stay; an unknown-only list is ignored).
    const skillBrief = skillCatalog ? swarmSkills.briefFor(swarmSkills.assignForTask(opts.isolatedWorkers === true ? { ...task, readOnly: true } : task, skillCatalog)) : null;
    let toolAllow = workerTools.toolAllow;
    if (skillBrief && skillBrief.toolScope && skillBrief.toolScopeApplies) {
      const known = Array.isArray(opts.builtinToolNames) && opts.builtinToolNames.length ? new Set(opts.builtinToolNames) : null;
      const scope = skillBrief.toolScope.filter((n) => !known || known.has(n));
      if (scope.length) {
        const boardNames = (bus.defs || []).map((d) => d && d.name).filter(Boolean);
        const base = toolAllow ? [...toolAllow].filter((n) => scope.includes(n)) : scope;
        toolAllow = new Set(base.concat(boardNames));
        skillBrief.summary.scopedTools = base;
      }
    }
    const skills = skillBrief && (skillBrief.summary.skills.length || skillBrief.summary.persona) ? skillBrief.summary : undefined;
    emit({ type: 'subagent', id: agentId, name, status: 'running', role: 'worker', jobRole: task.jobRole, tier: task.tier, model: servedBy, round, worktree: worktreeInfo ? worktreeInfo.wtBranch : undefined, tools: workerTools.summary || undefined, skills, task: String(task.prompt || task.title || '').slice(0, 1200) }); // task: the first lines of its terminal (item 81)
    if (round === 1 || round === undefined) emit({ type: 'swarm', phase: 'skills-assigned', id: agentId, name, title: task.title, ...(skills || { domains: skillBrief ? skillBrief.summary.domains : [], skills: [], persona: null }) });
    swarmRouting.upsertTask(routeRun, agentId, { title: task.title, tier: task.tier, model: servedBy, providerRow: p, status: 'running', attempts: round, error: '', skills: skills || null, worker: workerName });
    let usageKey = `${round}:${servedBy || ''}`;
    const resumeNote = resumeFrom ? swarmState.resumeBriefing({ transcript: resumeFrom.transcript, result: resumeFrom.result, worktree: worktreeInfo ? { branch: worktreeInfo.wtBranch } : null, reason: resumeFrom.reason }) : '';
    try {
      if (workerAc.signal.aborted) throw new Error('aborted');
      if (worktreeError) throw worktreeError;
      armWorkerTimer();
      let lastProgressAt = 0;
      let progressSnippet = '';
      const firstUserMsg = { role: 'user', content: workerPrompt(String(goal), task, (opts.isolatedWorkers === true || cliRunner.isCliProvider(p)) ? null : { me: workerName, channel }) + (lane && laneNote(lane) ? '\n\n' + laneNote(lane) : '') + (worktreeInfo ? '\n\n' + require('./worktree-limits').notice({ dir: subCwd, branch: worktreeInfo.wtBranch }) : '') + (resumeNote ? '\n\n' + resumeNote : '') + (briefing ? '\n\n' + briefing : '') + (contextNote ? '\n\n' + contextNote : '') + (skillBrief && skillBrief.text ? '\n\n' + skillBrief.text : '') + (workerRulesText ? '\n\n# Swarm rules for workers (SWARM.md)\n' + workerRulesText : '') };
      const workerCall = (messages) => trackedRunAgent({
        provider: p,
        orchestrator: task.chain || null,
        // A subscription-CLI worker runs its own tool set and cannot reach the
        // board tools; telling it to post only made it search for them.
        // opts.isolatedWorkers (security-audit preset): no board, so hunters and
        // verifiers cannot see each other's reasoning.
        messages,
        maxSteps: opts.maxSteps || 0,
        pauseController: steerHub.controllerFor(workerName, agentId), // the user's notes reach this worker at its next step (plan item 27)
        workerTurn: true, // compact instructions and coding tools only (llm.js WORKER_SYSTEM)
        // Per model call: generous; the stall timer above catches real hangs.
        timeoutMs: Math.max(workerTimeoutMs, 30 * 60 * 1000),
        cwd: subCwd,
        signal: workerAc.signal,
        useMemory: opts.useMemory,
        // The supervisor's per-task `tools` narrows what this worker is offered
        // (and can hand it one MCP server); untagged workers keep the default.
        extraTools: opts.isolatedWorkers === true ? workerTools.extraTools
          : (workerTools.extraTools.length ? bus.defs.concat(workerTools.extraTools) : bus.defs),
        ...(toolAllow ? { toolAllow } : {}),
        ...(opts.isolatedWorkers === true ? {} : { localTools: bus.localTools }),
        emit: (evt) => {
          if (!evt || evt.type === 'done') return;
          recorder.see(evt);
          // Keep the running transcript on disk (at most every 15 s, on tool steps): after a hard kill or a
          // crash the resume briefing still has what the worker did, not only its kept worktree.
          if ((evt.type === 'tool' || evt.type === 'toolResult') && liveRows.has(agentId)) {
            const t = Date.now();
            if (t - lastTranscriptSave > TRANSCRIPT_SAVE_MS) { lastTranscriptSave = t; liveRows.set(agentId, { ...liveRows.get(agentId), transcript: fullTranscript() }); persist('running'); }
          }
          // Progress re-arms the stall timer (at most once a second).
          { const t = Date.now(); if (t - lastArm > 1000) { lastArm = t; armWorkerTimer(); } }
          if (evt.type === 'orchestrator' && evt.to) {
            if (evt.to !== servedBy) swarmRouting.noteReroute(routeRun, { taskId: agentId, worker: workerName, from: evt.from || servedBy, to: evt.to, tier: task.tier, reason: 'provider failover', error: evt.reason });
            servedBy = evt.to;
          }
          else if (evt.type === 'usage' && evt.usage && !evt.subrun) {
            const tu = swarmRouting.setRoundUsage(routeRun, agentId, usageKey, evt.usage, servedBy, p && !p.oauthProvider ? p.baseURL : '');
            // Cost guard: one worker may not burn tokens without limit.
            const over = tu && !task.__costStopped ? require('./cost-guard').overWorker(tu.tokens.total) : null;
            if (over) {
              task.__costStopped = over;
              emit({ type: 'notice', text: `${workerName}: ${over}. The Supervisor continues with what is on disk.` });
              emit({ type: 'subagent', id: agentId, name: workerName, status: 'stopped', role: 'worker', tier: task.tier, model: servedBy, reason: over });
              try { workerAc.abort(); } catch (_) {}
            }
            if (tu) emit({ type: 'swarm', phase: 'agent-usage', id: agentId, tokens: tu.tokens.total, prompt: tu.tokens.prompt, completion: tu.tokens.completion, costUsd: tu.costUsd, model: servedBy, provider: (p && (p.oauthProvider || p.baseURL)) || '' });
          }
          else if (evt.type === 'model' && evt.model && !/^(auto|fast|smart|fusion|default|free|akron-.*)$/i.test(String(evt.model).trim())) {
            servedBy = evt.model;
          }
          if (evt.type === 'delta' || evt.type === 'text') {
            progressSnippet = (progressSnippet + String(evt.text || evt.delta || '')).slice(-140);
          } else if (evt.type === 'tool_start' || evt.type === 'tool') {
            if (evt.name) progressSnippet = `Running ${evt.name}…`;
          }
          const now = Date.now();
          if (progressSnippet && (now - lastProgressAt) >= 400) {
            lastProgressAt = now;
            emit({ type: 'subagent', id: agentId, name, status: 'running', role: 'worker', jobRole: task.jobRole, tier: task.tier, model: servedBy, round, progress: progressSnippet.replace(/\s+/g, ' ').trim() });
          }
          emit({ ...evt, subagent: name, agentId, tier: task.tier, model: servedBy });
        },
      });
      const textOf = (out) => {
        const last = [...(out || [])].reverse().find((m) => m.role === 'assistant' && String(m.content || '').trim());
        if (last && String(last.content || '').trim()) return String(last.content);
        const toolSteps = [];
        for (const m of (out || [])) {
          if (m && m.role === 'tool') {
            const snippet = String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 220);
            toolSteps.push(`- ${m.name || 'tool'}: ${snippet || '(ok)'}`);
          }
        }
        return toolSteps.length
          ? `Completed ${toolSteps.length} tool step(s):\n${toolSteps.slice(0, 8).join('\n')}`
          : '(worker finished with no text)';
      };
      const out = await workerCall([firstUserMsg]);
      let result = textOf(out);
      // Stopped on the board: a turn that ended on the abort is partial work, kept to resume.
      if (task.__userStopped && workerAc.signal.aborted) throw new Error('aborted');
      // ---- Verify before done (swarm-verify.js): Akron checks the worker's changed
      // files and their tests; one fix round on failure; a failure that remains is
      // shown on the board as done-with-failures.
      let verifyInfo = null;
      const verifyOn = opts.verifyWorkers !== false && opts.readOnly !== true && opts.permissionMode !== 'plan' && subCwd;
      if (verifyOn && !workerAc.signal.aborted) {
        clearWorkerTimer(); // the checks are not the worker going quiet; the fix round re-arms it
        const verifyFn = typeof opts.verifyWorker === 'function' ? opts.verifyWorker : swarmVerify.verifyWorker;
        const vTimeout = Math.max(5000, Number(opts.verifyTimeoutMs) || 90000);
        const filesNow = async () => swarmVerify.changedFiles({
          cwd: subCwd,
          worktree: worktreeInfo ? { dir: worktreeInfo.wtDir, baseHead: worktreeInfo.baseHead } : null,
          touched: recorder.touched(),
          reportFiles: (parseWorkerReport(result) || {}).files || [],
        });
        let v = null;
        let fixRound = false;
        try {
          v = await verifyFn({ cwd: subCwd, files: await filesNow(), timeoutMs: vTimeout });
          if (v && v.ran && !v.ok && !workerAc.signal.aborted && !budgetReason) {
            fixRound = true;
            emit({ type: 'swarm', phase: 'verify-failed', id: agentId, worker: workerName, summary: String(v.summary || '').slice(0, 600) });
            emit({ type: 'subagent', id: agentId, name, status: 'running', role: 'worker', jobRole: task.jobRole, tier: task.tier, model: servedBy, round, progress: 'Checks failed: one fix round…' });
            swarmRouting.upsertTask(routeRun, agentId, { verify: { ok: false, fixing: true, summary: String(v.summary || '').slice(0, 1200) } });
            usageKey = `${round}f:${servedBy || ''}`;
            armWorkerTimer();
            const fixOut = await workerCall([firstUserMsg, { role: 'assistant', content: result }, { role: 'user', content: swarmVerify.fixRoundPrompt(v) }]);
            const fixText = textOf(fixOut);
            if (fixText && fixText !== '(worker finished with no text)') result = fixText;
            if (task.__userStopped && workerAc.signal.aborted) throw new Error('aborted');
            v = await verifyFn({ cwd: subCwd, files: await filesNow(), timeoutMs: vTimeout });
          }
          if (task.__userStopped && workerAc.signal.aborted) throw new Error('aborted');
          if (v && v.ran) {
            verifyInfo = { ok: !!v.ok, ...(v.unverified ? { unverified: true } : {}), fixRound, files: (v.files || []).slice(0, 30), summary: String(v.summary || '').slice(0, 2000), checks: (v.checks || []).map((c) => ({ name: c.name, ok: !!c.ok, ...(c.timedOut ? { timedOut: true } : {}), ...(c.skipped ? { skipped: true } : {}) })) };
            emit({ type: 'swarm', phase: verifyInfo.ok ? 'verify-passed' : 'verify-still-failing', id: agentId, worker: workerName, fixRound });
            if (!verifyInfo.ok) emit({ type: 'notice', text: `${workerName}: Akron's checks still fail after one fix round; it is marked done with failures.` });
          }
        } catch (e) {
          if (workerAc.signal.aborted) throw e;
          verifyInfo = v && v.ran && !v.ok
            ? { ok: false, fixRound, summary: (String(v.summary || '') + `\n(fix round failed: ${String((e && e.message) || e).slice(0, 200)})`).slice(0, 2000), checks: (v.checks || []).map((c) => ({ name: c.name, ok: !!c.ok })) }
            : { ok: true, ran: false, summary: 'checks not run: ' + String((e && e.message) || e).slice(0, 200) };
        }
      }
      let preservedWorktree = null;
      if (worktreeInfo) {
        await dropUntouchedContext();
        let dirtyOrCommitted = false;
        try {
          let st = (await gitRun(['status', '--porcelain'], { cwd: worktreeInfo.wtDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim();
          if (st) {
            (await gitRun(['add', '-A'], { cwd: worktreeInfo.wtDir, stdio: ['ignore', 'pipe', 'pipe'] }));
            (await gitRun(['-c', 'user.name=Akron Swarm', '-c', 'user.email=swarm@akronlogic.com', 'commit', '-m', `swarm: ${workerName}`, '--no-verify'], {
              cwd: worktreeInfo.wtDir,
              stdio: ['ignore', 'pipe', 'pipe'],
            }));
          }
          const headCount = Number((await gitRun(['rev-list', '--count', `${worktreeInfo.baseHead}..HEAD`], { cwd: worktreeInfo.wtDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim()) || 0;
          st = (await gitRun(['status', '--porcelain'], { cwd: worktreeInfo.wtDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim();
          dirtyOrCommitted = Boolean(st) || headCount > 0;
        } catch (_) { dirtyOrCommitted = true; }
        if (dirtyOrCommitted) {
          preservedWorktree = { path: worktreeInfo.wtDir, branch: worktreeInfo.wtBranch, gitRoot: worktreeInfo.gitRoot, baseHead: worktreeInfo.baseHead };
          result += `\n\n[Worktree preserved: path=${worktreeInfo.wtDir}, branch=${worktreeInfo.wtBranch}]`;
          worktreeInfo = null;
        }
      }
      const ms = Date.now() - t0;
      board.setMember(workerName, { state: 'done', lastSeen: Date.now() });
      emit({ type: 'subagent', id: agentId, name, status: 'done', role: 'worker', jobRole: task.jobRole, tier: task.tier, model: servedBy, ms, round, ...(verifyInfo ? { verify: { ok: verifyInfo.ok, fixRound: !!verifyInfo.fixRound } } : {}) });
      swarmRouting.upsertTask(routeRun, agentId, { status: 'done', model: servedBy, ms, report: parseWorkerReport(result), branch: preservedWorktree ? preservedWorktree.branch : '', verify: verifyInfo || null });
      workerSucceeded = true;
      if (verifyInfo && verifyInfo.ok === false) result += `\n\n[Akron's checks still fail after one fix round:\n${verifyInfo.summary.slice(0, 1200)}]`;
      return (outcome = { id: agentId, name: workerName, title: task.title, tier: task.tier, role: task.jobRole, model: servedBy,
        baseURL: p ? p.baseURL : null, status: 'done', ms, result, round, ...(preservedWorktree ? { worktree: preservedWorktree } : {}), ...(parseWorkerReport(result) ? { report: parseWorkerReport(result) } : {}), ...(verifyInfo ? { verify: verifyInfo } : {}) });
    } catch (e) {
      const ms = Date.now() - t0;
      const killed = !!task.__killed;
      const aborted = !killed && ((workerAc.signal.aborted) || /abort/i.test(String(e && e.message)));
      const userStopped = !killed && !!task.__userStopped;
      // Interrupted (the user's stop, a budget, the run's stop) — not a failure: the
      // worktree is kept with a WIP commit and the transcript saved, to resume later.
      const interrupted = !killed && !workerTimedOut && (aborted || userStopped);
      let kept = null;
      if (interrupted && worktreeInfo) {
        await dropUntouchedContext();
        kept = await keepWorktree(worktreeInfo, workerName);
        if (kept) worktreeInfo = null;
      }
      const st = workerTimedOut ? 'error' : (killed ? 'killed' : (userStopped ? 'paused' : (aborted ? 'stopped' : 'error')));
      const transcript = interrupted ? fullTranscript() : '';
      const errText = workerTimedOut ? `Error: worker made no progress for ${Math.round(workerTimeoutMs / 1000)}s` : (killed ? '(killed)' : userStopped ? '(stopped by you — Resume on the Team & Routing board continues it)' : ('Error: ' + (e && e.message)));
      board.setMember(workerName, { state: st === 'paused' ? 'stopped' : st, lastSeen: Date.now() });
      emit({ type: 'subagent', id: agentId, name, status: st === 'paused' ? 'stopped' : st, role: 'worker', jobRole: task.jobRole, tier: task.tier, model: servedBy, ms, round, ...(userStopped ? { reason: 'stopped by you' } : { error: String((e && e.message) || e).slice(0, 300) }) });
      swarmRouting.upsertTask(routeRun, agentId, { status: userStopped ? 'paused' : st, ...(interrupted ? { resumable: true } : {}), model: servedBy, ms, error: userStopped ? '' : errText.slice(0, 300), ...(kept ? { branch: kept.branch } : {}) });
      return (outcome = { id: agentId, name: workerName, title: task.title, tier: task.tier, role: task.jobRole, model: servedBy,
        baseURL: p ? p.baseURL : null, status: st, ms, result: errText, round, ...(workerTimedOut ? { timedOut: true } : {}),
        ...(interrupted ? { resumable: true, transcript } : {}), ...(kept ? { worktree: kept } : {}) });
    } finally {
      liveRows.delete(agentId);
      clearWorkerTimer();
      steerHub.leave(workerName);
      if (worktreeInfo) {
        // Never discard a branch that holds work (WIP commits of a resumed worker, or finished
        // commits of one that timed out): keep it resumable and report it. Only an untouched
        // fresh worktree is removed. A finished worker's result carries its own worktree.
        const abandoned = !workerSucceeded || !!task.__killed || workerTimedOut || workerAc.signal.aborted || !!(opts.signal && opts.signal.aborted);
        try {
          const r = await settleWorkerWorktree(worktreeInfo, workerName, { abandoned });
          if (r && r.kept) {
            // Recorded on the result and for the run (hunt 53): until then a killed, timed-out or failed
            // worker's kept worktree was on no result, and the end of the run never saw it.
            keptWorktrees.push({ taskId: agentId, worker: workerName, ...r.kept });
            if (outcome && typeof outcome === 'object') outcome.keptWorktree = { ...r.kept };
            try { emit({ type: 'swarm', phase: 'worktree-kept', taskId: String(task.id), branch: r.kept.branch, path: r.kept.path }); } catch (_) {}
            try { swarmRouting.upsertTask(routeRun, agentId, { resumable: true, branch: r.kept.branch }); } catch (_) {}
          }
        } catch (_) {}
      }
      if (lane) releaseLane(lane).catch(() => {}); // port, lane address, Postgres copy
      if (p && p.model) activeSwarmModels.delete(String(p.model).toLowerCase());
      workerControllers.delete(workerName);
      if (opts.signal) opts.signal.removeEventListener('abort', onParentAbort);
    }
  };

  const pool = async (jobs, fn) => {
    await Promise.all(jobs.map(async (j) => {
      if (opts.signal && opts.signal.aborted) return;
      try { await acquireSlot(opts.signal); } catch (_) { return; }
      if (opts.signal && opts.signal.aborted) { releaseSlot(); return; }
      try { await fn(j); } finally { releaseSlot(); }
    }));
  };

  // Verifiers / critics run after the work they check (same domain; all other
  // work when the title names no domain). Started alongside it they only wait
  // and poll — one live verifier burned 1.3M tokens doing that — and judge
  // half-finished files. Each starts as soon as its own targets are done.
  const doneFlags = tasks.map(() => null);
  const finishedP = tasks.map((_, i) => new Promise((res) => { doneFlags[i] = res; }));
  const targetsOf = (v) => {
    const vd = swarmSkills.taskDomains(String(v.title || ''));
    return tasks.map((w, i) => ({ w, i })).filter(({ w }) => w !== v && !swarmRules.isVerifierTask(w)
      && (!vd.length || swarmSkills.taskDomains(String(w.title || '')).some((d) => vd.includes(d)))).map(({ i }) => i);
  };
  // Desktop workers share one screen, mouse and keyboard: each waits for the
  // previous one in plan order, so "type the text" finishes before "read it back".
  const desktopPrev = tasks.map(() => -1);
  let lastDesktop = -1;
  tasks.forEach((t, i) => {
    if (!swarmRules.drivesDesktop(t) || swarmRules.isVerifierTask(t)) return;
    desktopPrev[i] = lastDesktop;
    lastDesktop = i;
  });
  await Promise.all(tasks.map(async (t, i) => {
    if (t.__skip) { doneFlags[i](); return; } // resumed swarm: kept as it was
    if (desktopPrev[i] >= 0) {
      emit({ type: 'subagent', id: String(t.id), name: memberNameFor(t), status: 'queued', role: 'worker', tier: t.tier, model: t.model, waitingFor: [String(tasks[desktopPrev[i]].id)] });
      await finishedP[desktopPrev[i]];
    }
    if (swarmRules.isVerifierTask(t) && tasks.length > 1) {
      const deps = targetsOf(t);
      if (deps.length) {
        t.__contextFrom = deps;
        emit({ type: 'subagent', id: String(t.id), name: memberNameFor(t), status: 'queued', role: 'worker', tier: t.tier, model: t.model, waitingFor: deps.map((d) => String(tasks[d].id)) });
        await Promise.all(deps.map((d) => finishedP[d]));
      }
    }
    try {
      await pool([i], async (k) => { results[k] = await runOne(tasks[k], rounds.get(memberNameFor(tasks[k])) ? rounds.get(memberNameFor(tasks[k])) + 1 : 1); persist('running'); });
    } finally { doneFlags[i](); }
  }));
  while (dynamicPromises.length) {
    const batch = dynamicPromises.splice(0, dynamicPromises.length);
    await Promise.all(batch);
  }
  for (let i = 0; i < tasks.length; i++) {
    if (!results[i]) results[i] = { id: String(tasks[i].id), name: memberNameFor(tasks[i]), title: tasks[i].title, tier: tasks[i].tier, model: tasks[i].model, status: tasks[i].__killed ? 'killed' : 'stopped', ms: 0, result: '(not started — the swarm was stopped)', round: 0 };
  }

  // ---- 2a. Automatic failed-worker retry wave on alternate healthy models ----
  if (opts.retryFailed !== false && !(opts.signal && opts.signal.aborted)) {
    const failedIndices = [];
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (r && r.status === 'error' && !(tasks[i] && (tasks[i].__killed || tasks[i].__skip))) {
        failedIndices.push(i);
      }
    }
    if (failedIndices.length) {
      emit({ type: 'swarm', phase: 'retry', count: failedIndices.length, tasks: failedIndices.map((i) => tasks[i].id) });
      await pool(failedIndices, async (i) => {
        if (opts.signal && opts.signal.aborted) return;
        const task = tasks[i];
        const prevModelRaw = String((results[i] && results[i].model) || task.model || '').trim();
        // Retry once on the next model of the tier's fallback list (an override
        // set in Mission Control wins), and say so on the board and in the UI.
        const avoidFam = new Set(Array.isArray(task.avoidFamilies) ? task.avoidFamilies : []);
        const pick = swarmRouting.nextFallback(roster, task.tier, prevModelRaw, {
          isUsable: (c) => (!gate || typeof gate.usable !== 'function' || gate.usable(c)) && !avoidFam.has(require('./duet-review').detectModelFamily(c)),
          override: swarmRouting.overrideFor(task),
          base: task.provider,
        });
        const altBase = pick ? pick.row : null;
        const retryTask = { ...task };
        // Stop / Kill / cost-guard flags are set on the original task while the retry runs: share them.
        for (const flag of ['__killed', '__userStopped', '__costStopped']) {
          Object.defineProperty(retryTask, flag, { get: () => task[flag], set: (v) => { task[flag] = v; }, enumerable: true, configurable: true });
        }
        if (altBase) {
          const rest = roster.filter((c) => c !== altBase && String(c.model || '') !== String(altBase.model || '') && !avoidFam.has(require('./duet-review').detectModelFamily(c)));
          retryTask.provider = altBase;
          retryTask.model = altBase.model;
          retryTask.chain = { enabled: true, providers: [altBase].concat(rest), activeIndex: 0, role: 'retry' };
          board.setMember(memberNameFor(task), { model: altBase.model });
          const why = String((results[i] && results[i].result) || '').slice(0, 200);
          emit({ type: 'swarm', phase: 'reroute', taskId: String(task.id), worker: memberNameFor(task), from: prevModelRaw, to: altBase.model, tier: task.tier, reason: pick.reason, error: why });
          emit({ type: 'notice', text: `Swarm: "${task.title || task.id}" failed on ${prevModelRaw || 'its model'} — retrying on ${altBase.model} (${pick.reason === 'override' ? 'your override' : task.tier + ' fallback'}).` });
          swarmRouting.noteReroute(routeRun, { taskId: task.id, worker: memberNameFor(task), from: prevModelRaw, to: altBase.model, tier: task.tier, reason: pick.reason, error: why });
        }
        const recoveryBrief = `PREVIOUS ATTEMPT FAILED ON "${(results[i] && results[i].model) || 'unknown'}" WITH:\n${String((results[i] && results[i].result) || '').slice(0, 600)}\n\nRecover cleanly and complete the full subtask cleanly using tools.`;
        const retried = await runOne(retryTask, (rounds.get(memberNameFor(task)) || 1) + 1, recoveryBrief);
        if (retried && retried.status === 'done') {
          results[i] = retried;
        } else if (retried && results[i]) {
          results[i] = { ...retried, result: `${results[i].result}\n\n[Backup retry on ${(retried && retried.model) || 'alternate'} (${retried.status})]: ${String(retried.result || '').slice(0, 500)}` };
        }
      });
    }
  }

  // ---- 2b. Stall monitor + mention wake-ups (event waves) ----
  // Antigravity wakes a member whenever a post addresses it (by `to` or an
  // @mention) and re-briefs a member whose turn ended without reporting. Run
  // waves until nobody is addressed any more, bounded per member.
  if (opts.monitor !== false && opts.isolatedWorkers !== true) {
    const delivered = new Map(); // member -> last seq it was woken for
    for (let wave = 0; wave < MAX_ROUNDS_PER_MEMBER; wave++) {
      if (opts.signal && opts.signal.aborted) break;
      const byName = new Map();
      results.forEach((r, i) => { if (r) byName.set(r.name, i); });
      const redo = new Map();
      // Plan item 29: no stall wave. A worker that did not post is not re-run (a whole extra agent
      // round per quiet worker): its final message is its report. Only @mentions wake a member.
      for (const [who] of byName) {
        if (redo.has(who)) continue;
        if ((rounds.get(who) || 1) >= MAX_ROUNDS_PER_MEMBER) continue;
        const r = results[byName.get(who)];
        if (!r || r.status === 'stopped' || r.status === 'killed' || r.status === 'paused' || (tasks[byName.get(who)] && (tasks[byName.get(who)].__killed || tasks[byName.get(who)].__skip))) continue;
        const since = Math.max(delivered.get(who) || 0, (board.member(who) || {}).readSeq || 0);
        const msgs = board.addressedTo(who, { since }).filter((m) => m.from !== who);
        if (msgs.length) redo.set(who, { reason: 'mention', msgs });
      }
      if (!redo.size) break;
      emit({ type: 'swarm', phase: 'monitor', wave: wave + 1, stalled: [...redo].filter(([, w]) => w.reason === 'stall').map(([n]) => n), addressed: [...redo].filter(([, w]) => w.reason === 'mention').map(([n]) => n) });
      await pool([...redo.entries()], async ([who, why]) => {
        const idx = byName.get(who);
        if (idx == null) return;
        delivered.set(who, board.seq);
        const task = tasks[idx];
        const promptIntent = why.reason === 'stall'
          ? STALL_NOTE
          : 'A team member addressed you on the board:\n'
            + why.msgs.map((m) => `#${m.seq} ${m.from}: ${m.text}`).join('\n')
            + '\nAnswer them on the board and finish the part of your subtask that is still missing.';
        const prior = results[idx] && results[idx].result
          ? `\n\nYOUR PREVIOUS REPORT:\n${String(results[idx].result).slice(0, 4000)}` : '';
        // Round 1's unmerged worktree continues in this round: the worker reopens it, so one branch holds
        // both rounds and the end-of-run merge sees all of it. Hunt 53: the follow-up's result replaced
        // it, round 1's edits were never merged, and when round 2 changed nothing they were lost.
        const prevWt = results[idx] && results[idx].worktree && results[idx].worktree.branch && results[idx].worktree.gitRoot && !results[idx].worktree.merged ? results[idx].worktree : null;
        if (prevWt) task.__continueWorktree = prevWt;
        const again = await runOne(task, (rounds.get(who) || 1) + 1, promptIntent + prior);
        const sameBranch = (wt) => Boolean(prevWt && wt && wt.branch === prevWt.branch);
        if (again.status === 'done') {
          results[idx] = { ...again,
            result: (results[idx] && results[idx].result ? results[idx].result + '\n\n' : '') + again.result,
            ...(!again.worktree && prevWt ? { worktree: prevWt } : {}) };
          if (prevWt && again.worktree && !sameBranch(again.worktree)) keptWorktrees.push({ taskId: again.id, worker: who, ...prevWt });
        } else if (results[idx]) {
          results[idx] = { ...results[idx], result: results[idx].result + `\n\n(follow-up round ${again.round} ${again.status}: ${String(again.result).slice(0, 300)})` };
          if (again.worktree && again.worktree.branch && !sameBranch(again.worktree)) keptWorktrees.push({ taskId: again.id, worker: who, ...again.worktree });
        }
      });
    }
  }
  while (dynamicPromises.length) {
    const batch = dynamicPromises.splice(0, dynamicPromises.length);
    await Promise.all(batch);
  }

  phase = 'merging'; // a worker resumed from here on waits for the run's own resume
  const done = results.filter(Boolean);
  emit({ type: 'swarm', phase: 'dispatched', results: done.map((r) => ({ id: r.id, title: r.title, tier: r.tier, role: r.role, model: r.model, status: r.status, ms: r.ms })) });
  if (opts.signal && opts.signal.aborted) {
    swarmRouting.finishRun(routeRun, 'stopped');
    // Saved as stopped: resumable, worktrees kept. Unsaved, nothing could merge them.
    if (!persist('stopped')) {
      for (const r of done) if (r.worktree && r.worktree.path) discardWorktree(r.worktree.gitRoot || opts.cwd, r.worktree.path, r.worktree.branch);
    } else {
      emit({ type: 'notice', text: 'The Swarm was stopped. Its plan and work so far are saved: Resume on the Team & Routing board continues it.' });
    }
    try { const left = await releaseKeptWorktrees(keptWorktrees, done); if (left.length) emit({ type: 'notice', text: keptBranchesNotice(left) }); } catch (_) {}
    throw new Error('aborted');
  }

  // Two workers changed the same file: a real 3-way merge, then one resolver turn
  // on the Supervisor's model for what still conflicts (swarm-merge3.js).
  const conflictResolver = typeof opts.conflictResolver === 'function' ? opts.conflictResolver
    : opts.conflictResolver === false ? null
      : async ({ prompt, files }) => {
        emit({ type: 'subagent', id: 'supervisor-merge', name: 'supervisor (merge conflicts)', status: 'running', role: 'supervisor', tier: 'critical', model: supervisor.model, task: `Resolve conflicts in ${files.map((f) => f.path).join(', ')}` });
        try {
          const out = await trackedRunAgent({
            provider: supervisor,
            orchestrator: supervisorOrch,
            messages: [{ role: 'user', content: prompt }],
            maxSteps: 1,
            cliMaxTurns: 0,
            workerTurn: true,
            cwd: opts.cwd,
            signal: opts.signal,
            useMemory: false,
            toolAllow: new Set(['__none__']),
            emit: (evt) => { if (evt && evt.type === 'done') return; emit({ ...evt, subagent: 'supervisor (merge conflicts)', role: 'supervisor' }); },
          });
          const last = [...(out || [])].reverse().find((m) => m && m.role === 'assistant' && m.content);
          return last ? String(last.content) : '';
        } finally {
          emit({ type: 'subagent', id: 'supervisor-merge', name: 'supervisor (merge conflicts)', status: 'done', role: 'supervisor', tier: 'critical', model: supervisor.model });
        }
      };
  const wtRecon = opts.autoMergeWorktrees !== false && !(opts.signal && opts.signal.aborted)
    ? await reconcileWorkerWorktrees(done, opts.cwd, emit, { autoCommit: opts.swarmAutoCommit === true, resolver: conflictResolver })
    : { merged: [], conflicts: [], resolved: [] };

  // ---- 3. Supervisor review / merge ----
  let answer = '';
  let reviewError = null;
  if (opts.critique !== false) {
    board.setMember('supervisor', { state: 'reviewing' });
    emit({ type: 'subagent', id: 'supervisor', name: 'supervisor (review)', status: 'running', role: 'supervisor', tier: 'critical', model: supervisor.model });
    const report = done.map((r) => `### ${r.title} — ${r.role || r.tier} — ${r.model || 'model'} — ${r.status}${r.verify && r.verify.ok === false ? ' (Akron\'s checks failed)' : r.verify && r.verify.ok ? ' (Akron\'s checks passed)' : ''} (${r.ms}ms)\n${r.result}`).join('\n\n');
    const feed = board.messages.length ? board.transcript({ limit: 200 }) : '';
    const boardBlock = feed ? `\n\nSWARM BOARD (workers' own messages, oldest first):\n${feed}\n` : '';
    const envelopes = done.map((r) => ({ r, env: modeCollab.parseWorkerEnvelope(r.result) }));
    const touchedSet = new Set();
    const checksList = [];
    const wtBranches = [];
    for (const { r, env } of envelopes) {
      for (const f of env.files) touchedSet.add(f);
      for (const c of env.checks) checksList.push(`${r.name}: ${c}`);
      if (r.worktree && r.worktree.branch && !r.worktree.merged) wtBranches.push(`${r.name} -> ${r.worktree.branch} (${r.worktree.path})`);
    }
    const mergedNote = wtRecon.merged.length
      ? ` Auto-merged worktrees into HEAD: ${wtRecon.merged.map((m) => `${m.worker} (${m.files.join(', ')})`).join('; ')}.`
      : '';
    const resolvedNote = (wtRecon.resolved || []).length
      ? ` Same-file changes merged automatically (3-way${wtRecon.resolved.some((x) => x.resolved.length) ? ', conflicts resolved and checked' : ''}): ${wtRecon.resolved.map((x) => `${x.worker} (${[...x.threeWay, ...x.resolved].join(', ')})`).join('; ')}.`
      : '';
    const conflictNote = wtRecon.conflicts.length
      ? ` CONFLICTS NEED MANUAL RESOLUTION from worker branches: ${wtRecon.conflicts.map((c) => `${c.worker} branch ${c.branch} at ${c.path} [${c.files.join(', ')}]${c.restoreErrors && c.restoreErrors.length ? ` (WARNING: could not restore ${c.restoreErrors.map((x) => x.file).join(', ')} in the project)` : ''}`).join('; ')}.`
      : '';
    const files = touchedSet.size || wtRecon.merged.length || wtRecon.conflicts.length || done.some((r) => /\.(html?|css|js|jsx|tsx|ts|json|md|py)\b/i.test(r.result))
      ? `\nThe team reported creating/updating files${touchedSet.size ? ' (' + [...touchedSet].slice(0, 12).join(', ') + ')' : ''}.${mergedNote}${resolvedNote}${conflictNote}${wtBranches.length ? ' Preserved unmerged worker branches: ' + wtBranches.join('; ') + '.' : ''}${checksList.length ? ' Reported checks: ' + checksList.slice(0, 6).join('; ') + '.' : ''} Verify the key files exist (Read/Glob, or run the tests with Bash) and make sure the final answer names the entry file.\n` : '';
    try {
        const hasWorkerErrors = done.some((r) => r && r.status === 'error');
        // A preset may replace the review step (e.g. the security-audit coverage
        // critic: read-only tools, a JSON contract instead of a merged answer).
        const effectiveReviewTools = opts.reviewTools instanceof Set ? opts.reviewTools
          : (opts.readOnly === true || opts.permissionMode === 'plan')
            ? READONLY_REVIEW_TOOLS
            : ((opts.allowReviewRepair === true || hasWorkerErrors) ? REVIEW_TOOLS : READONLY_REVIEW_TOOLS);
        const reviewTemplate = typeof opts.reviewPrompt === 'string' && opts.reviewPrompt.includes('{RESULTS}')
          ? opts.reviewPrompt : SUPERVISOR_MERGE_PROMPT;
        // A plan of one or two tasks is checked and merged by a mid-tier model
        // (live and usable, thinking at high); bigger plans keep the Supervisor.
        let reviewer = supervisor;
        let reviewerOrch = supervisorOrch;
        const smallPlan = plan && Array.isArray(plan.subtasks) && plan.subtasks.length <= 2 && opts.smallTeam !== false && process.env.AKRON_FRONTIER_SUPERVISOR !== '1';
        if (smallPlan && !pinnedSupervisor && !plannerPool && !opts.reviewPrompt) {
          const mid = pickMidModel();
          if (mid && keyOf(mid) !== keyOf(supervisor)) {
            reviewer = ensureHighThinkingSupervisor({ ...mid }, roster);
            reviewerOrch = { enabled: true, activeIndex: 0, role: 'planner', providers: [reviewer, supervisor].concat(((supervisorOrch && supervisorOrch.providers) || []).filter((r) => keyOf(r) !== keyOf(reviewer) && keyOf(r) !== keyOf(supervisor))) };
            emit({ type: 'notice', text: `Small plan (${plan.subtasks.length} task${plan.subtasks.length === 1 ? '' : 's'}): ${reviewer.model} reviews the result.` });
          }
        }
        steerHub.finish(); // notes no worker took: the Supervisor's answer below takes them in
        const out = await trackedRunAgent({
          provider: reviewer,
          orchestrator: reviewerOrch,
          messages: [{
            role: 'user',
            content: reviewTemplate
              // Functions: "$$", "$&" or "$'" in a report (LaTeX, shell) is text, not a replacement pattern.
              .replace('{FILES}', () => files)
              .replace('{RESULTS}', () => report + boardBlock)
              .replace('{GOAL}', () => String(goal)) + (plan.synthesis ? `\n\nMERGE INSTRUCTION FROM THE PLAN: ${plan.synthesis}` : '')
              + (userNotes.length ? `\n\nTHE USER SAID WHILE THE TEAM WORKED (newest last; follow it):\n${userNotes.map((n) => '- ' + n).join('\n')}` : '')
              + (wrapUpAsked ? '\n\nThe user asked to stop now. Do not start new work or long checks: write the best complete answer from the finished and partial results above, say clearly what was not finished, and stop.' : ''),
          }],
          maxSteps: 40,
          workerTurn: true, // the review step checks and merges; it needs the coding tools, not the full instructions
          cwd: opts.cwd,
          signal: opts.signal,
          useMemory: false,
          toolAllow: effectiveReviewTools,
        emit: (evt) => { if (evt && evt.type === 'done') return; emit({ ...evt, subagent: 'supervisor', role: 'supervisor' }); },
      });
      const last = [...out].reverse().find((m) => m.role === 'assistant' && m.content);
      answer = last ? last.content : '';
    } catch (e) {
      if (opts.signal && opts.signal.aborted) throw e;
      reviewError = e.message;
    }
    board.setMember('supervisor', { state: reviewError ? 'error' : 'done' });
    emit({ type: 'subagent', id: 'supervisor', name: 'supervisor (review)', status: reviewError ? 'error' : 'done', role: 'supervisor', tier: 'critical', model: supervisor.model });
  }

  if (!answer) {
    answer = done.map((r) => `### ${r.title} (${r.role || r.tier} · ${r.model || 'model'})\n${r.result}`).join('\n\n');
  }
  // A worker change that could not be merged is said in the answer itself, whatever the review wrote.
  // (Only skipped when the review already said so: the "[Worktree preserved: …]" tag names the branch too.)
  const saidManual = /manual(ly)? resol|NOT MERGED/i.test(String(answer));
  const unmerged = (wtRecon.conflicts || []).filter((c) => !(saidManual && String(answer).includes(c.branch)));
  if (unmerged.length) {
    answer += `\n\nNOT MERGED, needs manual resolution: ${unmerged.map((c) => `${c.worker} (${(c.files || []).slice(0, 6).join(', ') || 'its changes'}) on branch ${c.branch} at ${c.path}`).join('; ')}.`;
  }

  if (!swarmUsage.model) swarmUsage.model = supervisor.model;
  // The run's final saved state: resumable while any worker is unfinished.
  const unfinished = done.filter((r) => r.status !== 'done');
  const resumable = unfinished.filter((r) => r.status !== 'killed');
  const finalState = resumable.length ? (budgetReason || wrapUpAsked || resumable.some((r) => r.status === 'paused') ? 'stopped' : 'partial') : 'done';
  persist(finalState);
  if (finalState === 'done') swarmState.remove(stateId); // nothing left to resume
  if (!stateSaved || finalState === 'done') {
    // Nothing can resume these: their worktrees would only be left behind.
    for (const r of done) if (r.status !== 'done' && r.worktree && r.worktree.path) discardWorktree(r.worktree.gitRoot || opts.cwd, r.worktree.path, r.worktree.branch);
  }
  // Worktrees kept by killed, timed-out or failed workers (hunt 53): temp folder released, branch kept and named.
  let keptBranches = [];
  try { keptBranches = await releaseKeptWorktrees(keptWorktrees, done); } catch (_) { keptBranches = []; }
  if (keptBranches.length) emit({ type: 'notice', text: keptBranchesNotice(keptBranches) });
  if (stateSaved && resumable.length) {
    const paused = resumable.filter((r) => r.status === 'paused').map((r) => '@' + r.name);
    emit({ type: 'notice', text: `${resumable.length} worker(s) did not finish${paused.length ? ` (${paused.join(', ')} stopped by you)` : ''}. Resume on the Team & Routing board continues them from where they stopped.` });
  }
  const summary = {
    supervisor: { model: supervisor.model, baseURL: supervisor.baseURL, reasoningLevel: supervisor.reasoningLevel || 'high' },
    planSource: source,
    pools: !!poolOrch,
    threads: planThreads,
    tasks: tasks.map(({ chain, provider, ...t }) => ({ ...t, model: t.model })),
    results: done,
    board: board.messages.map((m) => ({ ...m })),
    members: board.status(),
    answer: budgetReason ? `${answer}\n\n(Swarm stopped early: ${budgetReason}. Tasks that did not start are listed as stopped.)` : answer,
    budgetStop: budgetReason || undefined,
    reviewError,
    usage: swarmUsage.total_tokens > 0 ? { ...swarmUsage } : null,
    costUsd: costMeter.total(),
    runId: routeRun,
    stateId,
    resumable: stateSaved && resumable.length ? resumable.map((r) => r.id) : [],
    conflictsResolved: wtRecon.resolved || [],
    conflicts: (wtRecon.conflicts || []).map((c) => ({ ...c })),
    keptBranches,
    ms: Date.now() - started,
  };
  emit({ type: 'swarm', phase: 'done', ms: summary.ms, answer: summary.answer.slice(0, 4000) });
  swarmRouting.finishRun(routeRun, done.some((r) => r.status === 'error') || budgetReason || resumable.length ? 'partial' : 'done');
  return summary;
  } finally {
    if (timeBudgetTimer) clearTimeout(timeBudgetTimer);
    if (unsubscribeSteer) { try { unsubscribeSteer(); } catch (_) {} }
    if (unregisterControl) { try { unregisterControl(); } catch (_) {} }
  }
}

// "stop", "enough", "give me what you have", "wrap it up"…: the user wants the
// answer now, not more work.
// Only a part of the message that is itself the request counts: "the Stop button must be red" or "cancel the
// request on timeout" is a note about the work, and must not end the whole team.
const STOP_LEAD = /^(?:(?:ok(?:ay)?|hey|well|so|please|pls|now|just|no|but|i said|i say|i want (?:you|them|it|this) to|(?:you|we) (?:can|must|should|need to|have to)|can (?:you|we)|could you|let'?s|tell them to|everyone|everybody|all of you|guys|team)[\s:]+)+/;
const STOP_WHAT = String.raw`(?:it|them|this|that|now|here|please|pls|all|already|everything|everyone|everybody|working|work|immediately|right|at once|for now|today|(?:all |the |this |your )+(?:whole |entire )?(?:team|swarm|run|work|agents?|workers?|job|task|thing|process))`;
const STOP_WHY = String.raw`(?:\s+(?:because|since|cause|before|i|i'?ll|i'?m|we|you|it'?s)\b.*)?`;
const STOP_CLAUSE = new RegExp(String.raw`^(?:(?:stop|halt|cancel|abort)(?:\s+${STOP_WHAT})*${STOP_WHY}|(?:that'?s |this is |it'?s )?enough(?:\s+(?:now|already|for now|work|is enough))*${STOP_WHY}|wrap (?:it |this |things )?up(?:\s+(?:now|here|please|already))*|finish (?:now|up|it)(?:\s+(?:now|here|please))*|no more(?:\s+(?:work|changes|please|now))*)$`);
function isUserStop(text) {
  const s = String(text || '').toLowerCase().replace(/[‘’]/g, "'");
  if (/\bgive (?:me |us |e )?what(?:ever)? (?:you|u)(?:'ve)? (?:have|got|found)\b/.test(s)) return true;
  return s.split(/[.,;!?\n()–—]+|\s-\s|\b(?:and|then)\b/).some((c) => STOP_CLAUSE.test(c.trim().replace(STOP_LEAD, '').trim()));
}

/** { tokens, minutes, usd } from settings / tool args; 0 = no limit (pure; tested). */
function swarmBudget(b) {
  const o = b && typeof b === 'object' ? b : {};
  const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
  return { tokens: n(o.tokens), minutes: n(o.minutes), usd: swarmCost.usdLimit(o.usd) };
}

module.exports = {
  swarmBudget,
  pickSupervisorWithDispatcher,
  TIER_RANK, normalizeTier, ensureHighThinkingSupervisor, isTrivialConversationalPrompt, buildRoster, pickProvider, rosterSummary, isFrontier,
  extractJSON, normalizePlan, planBudget, spreadAcrossAccounts, recentlyFailedModels, preflightRoster, _preflightCache: preflightCache, HARD_MAX_TASKS, swarm, decompose, reconcileWorkerWorktrees, discardWorktree, settleWorkerWorktree, keepWorktree, releaseKeptWorktrees, inProgressGitOperation,
  createBoard, boardTools, STALL_NOTE, parseWorkerReport, PLAN_TOOLS, PLAN_MAX_TURNS, folderSnapshot, READONLY_REVIEW_TOOLS, REVIEW_TOOLS, MAX_CONCURRENCY,
  SUPERVISOR_PLAN_PROMPT, SUPERVISOR_MERGE_PROMPT, isSmallTeamGoal, isUserStop,
};
