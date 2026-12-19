'use strict';
// Item 46g: the saved usage history. The token chip under an answer shows one
// turn; this keeps one small record per finished turn, sub-agent run and
// automation run so Settings → Usage history can add them up by day, project,
// model, skill, sub-agent and MCP server.
//
//   <AUTOBOT_HOME>/usage/YYYY-MM.jsonl   one JSON record per line (local month)
//
// A record: { t, kind: 'turn'|'subagent'|'automation', conv, project, model,
// provider, input, output, cacheRead, cacheWrite, total, cost, subagent?,
// automation?, byModel?, mcp?: { server: calls }, skill?, skills? (when a run loaded more than one) }. No message text,
// no account names (a provider like "claude:me@example.com" is saved as
// "claude"). Writes are queued and appended after the turn, off the hot path;
// only the newest KEEP_MONTHS monthly files are kept.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const KEEP_MONTHS = 12;
const MAX_FILE_BYTES = 64 * 1024 * 1024; // a month that somehow grows past this stops growing
const FILE_RE = /^(\d{4})-(\d{2})\.jsonl$/;
const GROUPS = ['day', 'project', 'model', 'subagent', 'skill', 'mcp'];

function dir() {
  const base = process.env.AUTOBOT_HOME ? path.resolve(process.env.AUTOBOT_HOME) : path.join(os.homedir(), '.autobot');
  return path.join(base, 'usage');
}

const pad = (n) => String(n).padStart(2, '0');
function monthKey(t) { const d = new Date(Number(t) || Date.now()); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; }
function dayKey(t) { const d = new Date(Number(t) || Date.now()); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
const n = (v) => { const x = Number(v); return Number.isFinite(x) && x > 0 ? x : 0; };
const str = (v, max = 160) => String(v == null ? '' : v).slice(0, max);

/** "claude:me@x" -> "claude"; "https://api.deepseek.com/v1" -> "deepseek"; localhost -> "local". Never an account. */
function providerName(p) {
  const s = String(p || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) {
    try {
      const host = new URL(s).hostname;
      if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(host)) return 'local';
      const parts = host.split('.');
      return parts.length >= 2 ? parts[parts.length - 2] : host;
    } catch (_) { return ''; }
  }
  // A bare host from the agent loop ("127.0.0.1", "localhost:3001"): this computer (item 61).
  if (require('./usage-estimator').isLocalProvider(s)) return 'local';
  if (/^(oauth\|)?[a-z0-9_-]+:/i.test(s)) return s.replace(/^oauth\|/i, '').split(':')[0].slice(0, 40);
  if (s.includes('@')) return '';
  if (s.includes('.') && !s.includes(' ')) {
    const parts = s.split('.');
    return (parts.length >= 2 ? parts[parts.length - 2] : s).slice(0, 40);
  }
  return s.split(':')[0].split('|')[0].slice(0, 40);
}

function costOf(model, provider, u) {
  if (provider === 'local') return 0;
  try {
    return require('./usage-estimator').estimateCostUsd(model, {
      prompt_tokens: u.input, completion_tokens: u.output, cache_read_tokens: u.cacheRead, cache_write_tokens: u.cacheWrite,
    });
  } catch (_) { return null; }
}
const round6 = (v) => (v == null ? null : Math.round(v * 1e6) / 1e6);

/** Pure: an agent-loop usage object -> token fields, per model when it has byModel. */
// Several finished runs of one sub-agent (SubagentStop re-runs, a resumed agent) added into one record.
function mergeUsages(parts) {
  const sum = (k) => parts.reduce((a, r) => a + (r[k] || 0), 0);
  const big = parts.reduce((a, r) => (r.total > a.total ? r : a), parts[0]);
  const byModel = new Map();
  for (const r of parts) for (const m of (r.byModel || [r])) {
    const k = `${m.provider}|${m.model}`;
    const e = byModel.get(k) || { model: m.model, provider: m.provider, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 };
    for (const f of ['input', 'output', 'cacheRead', 'cacheWrite', 'total']) e[f] += m[f] || 0;
    e.cost = e.cost == null || m.cost == null ? null : round6(e.cost + m.cost);
    byModel.set(k, e);
  }
  return {
    model: big.model, provider: big.provider,
    input: sum('input'), output: sum('output'), cacheRead: sum('cacheRead'), cacheWrite: sum('cacheWrite'), total: sum('total'),
    cost: parts.some((r) => r.cost == null) ? null : round6(parts.reduce((a, r) => a + r.cost, 0)),
    byModel: byModel.size > 1 ? [...byModel.values()].sort((a, b) => b.total - a.total).slice(0, 12) : undefined,
  };
}

function fromUsage(usage, fallbackModel) {
  const u = usage && typeof usage === 'object' ? usage : {};
  const rows = u.byModel && typeof u.byModel === 'object' ? Object.values(u.byModel).filter((r) => r && n(r.total) > 0) : [];
  if (rows.length) {
    const byModel = rows.map((r) => {
      const provider = providerName(r.provider);
      const row = { model: str(r.model || fallbackModel, 120), provider, input: n(r.prompt), output: n(r.completion), cacheRead: n(r.cacheRead), cacheWrite: n(r.cacheWrite), total: n(r.total) };
      // A CLI that priced its own calls (OpenCode) is believed over the list-price guess.
      row.cost = r.costReported ? round6(Number(r.costUsd) || 0) : round6(costOf(row.model, provider, row));
      return row;
    }).sort((a, b) => b.total - a.total);
    const sum = (k) => byModel.reduce((a, r) => a + r[k], 0);
    const costs = byModel.map((r) => r.cost);
    return {
      model: byModel[0].model, provider: byModel[0].provider,
      input: sum('input'), output: sum('output'), cacheRead: sum('cacheRead'), cacheWrite: sum('cacheWrite'), total: sum('total'),
      cost: costs.some((c) => c == null) ? null : round6(costs.reduce((a, c) => a + c, 0)),
      byModel: byModel.length > 1 ? byModel.slice(0, 12) : undefined,
    };
  }
  const input = n(u.prompt_tokens) || n(u.input_tokens);
  const output = n(u.completion_tokens) || n(u.output_tokens);
  const cacheRead = n(u.cache_read_tokens) || n(u.cache_read_input_tokens) || n(u.cached_prompt_tokens);
  const cacheWrite = n(u.cache_write_tokens) || n(u.cache_creation_input_tokens);
  const model = str(u.model || fallbackModel, 120);
  const provider = providerName(u.provider);
  const out = { model, provider, input, output, cacheRead, cacheWrite, total: n(u.total_tokens) || input + output };
  out.cost = round6(costOf(model, provider, out));
  return out;
}

/** Pure: a tool call's MCP server ("mcp__github__create_issue" -> "github"), or ''. Skills are not servers. */
function mcpServerOf(name) {
  const m = /^mcp__([^_].*?)__/.exec(String(name || ''));
  if (!m || m[1] === 'skills') return '';
  return m[1].slice(0, 60);
}
/**
 * The name the user knows for a connected MCP server id ("stub_46g" -> "stub-46g"), as Settings › MCP
 * Connectors shows it; the id itself when the server is not connected or has no name (46g, 5 Dec 1.7.54:
 * Usage said stub_46g where Connectors said stub-46g). `lookup` is for tests.
 */
function serverName(id, lookup) {
  if (!id) return '';
  try {
    const get = lookup || ((sid) => { const c = require('./mcp').getActiveMcpClient(); const e = c && c.servers && c.servers.get(sid); return e && e.name; });
    const name = get(id);
    return typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : id;
  } catch (_) { return id; }
}
/** Pure: the skill a tool call loads, or ''. Akron's own Skill tool reached through an MCP server counts too. */
function skillOf(name, args) {
  if (!/^(Skill|load_skill|mcp__[^_].*?__(Skill|load_skill))$/.test(String(name || ''))) return '';
  const a = args && typeof args === 'object' ? args : {};
  return str(a.skill || a.name || a.command, 80);
}

/** Pure: the skills a saved record loaded: `skills` (several) or the older single `skill`. */
function skillsOf(r) {
  const list = r && Array.isArray(r.skills) && r.skills.length ? r.skills : (r && r.skill ? [r.skill] : []);
  return [...new Set(list.map((x) => String(x)).filter(Boolean))];
}

/**
 * Pure: one MCP call however the CLI reports it, as { name: 'mcp__<server>__<tool>', args }.
 * Antigravity says call_mcp_tool { ServerName, ToolName, Arguments }; Codex exec says
 * mcp_tool_call { server, tool, arguments }. Anything else is returned as it came.
 */
function normalizeTool(name, args) {
  const a = args && typeof args === 'object' ? args : {};
  if (/^(call_mcp_tool|mcp_tool_call)$/.test(String(name || ''))) {
    const server = String(a.ServerName || a.serverName || a.server_name || a.server || '').trim();
    const tool = String(a.ToolName || a.toolName || a.tool_name || a.tool || '').trim();
    if (server && tool) return { name: `mcp__${server}__${tool}`, args: a.Arguments || a.arguments || a.args || {} };
  }
  return { name, args };
}

/**
 * Watches one run's events and, at finish(), queues one record for the run and
 * one per sub-agent that used tokens. `see` is cheap and never throws.
 */
function tap({ convId = '', kind = 'turn', automation = '' } = {}) {
  let main = null; // last cumulative usage of the run itself
  let mainModel = '';
  const subs = new Map(); // name -> { usage, model }
  const swarm = new Map(); // agent id -> { tokens, prompt, completion, costUsd, model, provider }
  const swarmNames = new Map();
  const extras = new Map(); // owner ('' main, else sub-agent name) -> { mcp: {}, skills: [], seen: Set }
  let cwd = '';
  let done = false;
  const extraFor = (who) => { let e = extras.get(who); if (!e) { e = { mcp: {}, skills: [], seen: new Set() }; extras.set(who, e); } return e; };
  // Every skill a run loads counts (hand round 46g, 5 Dec: a turn that loaded two skills kept only the first).
  const addSkill = (ex, skill) => { if (skill && !ex.skills.includes(skill) && ex.skills.length < 20) ex.skills.push(skill); };

  function see(evt) {
    if (done || !evt || typeof evt !== 'object') return;
    try {
      const who = evt.subagent != null ? String(evt.subagent) : '';
      if (evt.agentId != null && who) swarmNames.set(String(evt.agentId), who);
      switch (evt.type) {
        case 'usage':
          if (!evt.usage || evt.live) return;
          if (who) {
            if (evt.agentId != null || evt.role === 'supervisor') return; // swarm agents report through 'agent-usage'
            // A new run of the same sub-agent (SubagentStop re-run, resumed agent) restarts its totals at 0:
            // fold the finished run into `prior` and start counting the new one.
            const prev = subs.get(who);
            const run = evt.subRun != null ? Number(evt.subRun) : null;
            // Both signals: run numbers restart at 0 for a second Task call (or a resume) under the same name.
            const restarted = prev && ((run != null && prev.run != null && run !== prev.run) || n(evt.usage.total_tokens) < n(prev.usage.total_tokens));
            const prior = prev ? (restarted ? prev.prior.concat([prev.usage]) : prev.prior) : [];
            subs.set(who, { usage: evt.usage, prior, run, model: evt.model || evt.usage.model || '' });
            return;
          }
          if (evt.subrun) return; // a swarm's running sum; its agents are counted one by one
          main = evt.usage; mainModel = evt.model || evt.usage.model || mainModel;
          return;
        case 'done':
          if (!who && evt.usage && n(evt.usage.total_tokens) > 0) { main = evt.usage; mainModel = evt.usage.model || mainModel; }
          return;
        case 'swarm':
          if (evt.phase === 'agent-usage' && evt.id != null) swarm.set(String(evt.id), { tokens: n(evt.tokens), prompt: n(evt.prompt), completion: n(evt.completion), costUsd: Number(evt.costUsd) || 0, model: evt.model || '', provider: evt.provider || '' });
          return;
        case 'tool': {
          const call = normalizeTool(evt.name, evt.args);
          const server = serverName(mcpServerOf(call.name));
          const skill = skillOf(call.name, call.args);
          if (!server && !skill) return;
          const owner = evt.agentId != null ? (who || 'swarm') : who;
          const ex = extraFor(owner);
          if (evt.id) {
            if (ex.seen.has(evt.id)) { addSkill(ex, skill); return; } // CLIs announce a call twice
            ex.seen.add(evt.id);
          }
          if (server) ex.mcp[server] = (ex.mcp[server] || 0) + 1;
          addSkill(ex, skill);
          return;
        }
        case 'cwd':
          if (evt.dir) cwd = String(evt.dir);
          return;
        default:
      }
    } catch (_) {}
  }

  function finish({ cwd: runCwd = '', at = Date.now() } = {}) {
    if (done) return [];
    done = true;
    const out = [];
    try {
      const base = { t: Number(at) || Date.now(), conv: str(convId, 120), project: str(runCwd || cwd, 400) };
      if (automation) base.automation = str(automation, 120);
      const withExtras = (rec, who) => {
        const ex = extras.get(who);
        if (ex) {
          if (Object.keys(ex.mcp).length) rec.mcp = ex.mcp;
          if (ex.skills.length) { rec.skill = ex.skills[0]; if (ex.skills.length > 1) rec.skills = ex.skills.slice(); }
        }
        return rec;
      };
      if (main) {
        const u = fromUsage(main, mainModel);
        if (u.total > 0) out.push(withExtras({ ...base, kind: kind === 'automation' ? 'automation' : 'turn', ...u }, ''));
      }
      for (const [name, s] of subs) {
        const parts = s.prior.concat([s.usage]).map((x) => fromUsage(x, s.model));
        const u = parts.length === 1 ? parts[0] : mergeUsages(parts);
        if (u.total > 0) out.push(withExtras({ ...base, kind: 'subagent', subagent: str(name, 120), ...u }, name));
      }
      for (const [id, a] of swarm) {
        if (!(a.tokens > 0)) continue;
        const name = id === 'supervisor' ? 'Supervisor' : (swarmNames.get(id) || `Swarm agent ${id}`);
        const provider = providerName(a.provider);
        const rec = { ...base, kind: 'subagent', subagent: str(name, 120), model: str(a.model, 120), provider, input: a.prompt, output: a.completion, cacheRead: 0, cacheWrite: 0, total: a.tokens };
        rec.cost = a.costUsd > 0 ? round6(a.costUsd) : round6(costOf(rec.model, provider, rec));
        out.push(withExtras(rec, name));
      }
      // Sub-agent MCP calls with no token report of their own still count, on the run's record.
      const owners = new Set(['', ...subs.keys(), ...[...swarm.keys()].map((id) => swarmNames.get(id) || '')]);
      const head = out[0];
      if (head) {
        for (const [who, ex] of extras) {
          if (owners.has(who)) continue;
          for (const [srv, c] of Object.entries(ex.mcp)) { head.mcp = head.mcp || {}; head.mcp[srv] = (head.mcp[srv] || 0) + c; }
          const have = skillsOf(head);
          for (const sk of ex.skills) if (!have.includes(sk)) have.push(sk);
          if (have.length) { head.skill = have[0]; if (have.length > 1) head.skills = have; }
        }
      }
    } catch (_) {}
    if (out.length) append(out);
    return out;
  }

  return { see, finish };
}

// ---- writing ---------------------------------------------------------------

let queue = [];
let flushing = null;
let timer = null;
let prunedMonth = '';

function append(records) {
  for (const r of Array.isArray(records) ? records : [records]) if (r && typeof r === 'object') queue.push(r);
  if (!timer && !flushing) timer = setTimeout(() => { timer = null; flush().catch(() => {}); }, 250);
  if (timer && typeof timer.unref === 'function') timer.unref();
}

async function writeBatch(batch) {
  const d = dir();
  await fs.promises.mkdir(d, { recursive: true, mode: 0o700 });
  const byMonth = new Map();
  for (const r of batch) {
    let line;
    try { line = JSON.stringify(r); } catch (_) { continue; }
    if (!line || line.length > 16384) continue;
    const k = monthKey(r.t);
    byMonth.set(k, (byMonth.get(k) || '') + line + '\n');
  }
  for (const [k, text] of byMonth) {
    const f = path.join(d, `${k}.jsonl`);
    try { const st = await fs.promises.stat(f); if (st.size > MAX_FILE_BYTES) continue; } catch (_) {}
    await fs.promises.appendFile(f, text, { mode: 0o600 });
  }
  const nowMonth = monthKey(Date.now());
  if (prunedMonth !== nowMonth) { prunedMonth = nowMonth; await prune(); }
}

/** Writes everything queued. Resolves when it is on disk. */
async function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  while (flushing) await flushing;
  if (!queue.length) return;
  const batch = queue; queue = [];
  flushing = writeBatch(batch).catch(() => {}).finally(() => { flushing = null; });
  await flushing;
  if (queue.length) await flush();
}

/** On quit: what is still queued goes to disk at once. */
function flushSync() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!queue.length) return;
  const batch = queue; queue = [];
  try {
    fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
    for (const r of batch) {
      const line = JSON.stringify(r);
      if (line && line.length <= 16384) fs.appendFileSync(path.join(dir(), `${monthKey(r.t)}.jsonl`), line + '\n', { mode: 0o600 });
    }
  } catch (_) {}
}

/** Deletes monthly files older than the newest KEEP_MONTHS months (counted back from now). */
async function prune(now = Date.now(), keep = KEEP_MONTHS) {
  const d = new Date(Number(now) || Date.now());
  const cut = new Date(d.getFullYear(), d.getMonth() - (keep - 1), 1);
  const cutKey = `${cut.getFullYear()}-${pad(cut.getMonth() + 1)}`;
  let names = [];
  try { names = await fs.promises.readdir(dir()); } catch (_) { return []; }
  const removed = [];
  for (const name of names) {
    const m = FILE_RE.exec(name);
    if (!m || `${m[1]}-${m[2]}` >= cutKey) continue;
    try { await fs.promises.unlink(path.join(dir(), name)); removed.push(name); } catch (_) {}
  }
  return removed;
}

// ---- reading and grouping --------------------------------------------------

function monthsBetween(from, to) {
  const out = [];
  const a = new Date(from); const b = new Date(to);
  let y = a.getFullYear(); let m = a.getMonth();
  while (y < b.getFullYear() || (y === b.getFullYear() && m <= b.getMonth())) {
    out.push(`${y}-${pad(m + 1)}`);
    m += 1; if (m > 11) { m = 0; y += 1; }
    if (out.length > 240) break;
  }
  return out;
}

async function read(from, to) {
  await flush();
  const out = [];
  for (const k of monthsBetween(from, to)) {
    let text = '';
    try { text = await fs.promises.readFile(path.join(dir(), `${k}.jsonl`), 'utf8'); } catch (_) { continue; }
    for (const line of text.split('\n')) {
      if (!line) continue;
      let r;
      try { r = JSON.parse(line); } catch (_) { continue; } // a half-written line from a crash
      if (!r || typeof r !== 'object') continue;
      const t = Number(r.t);
      if (t >= from && t <= to) out.push(r);
    }
  }
  return out;
}

const emptyRow = (key) => ({ key, tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, costKnown: true, runs: 0 });
function addTo(row, r) {
  row.tokens += n(r.total); row.input += n(r.input); row.output += n(r.output);
  row.cacheRead += n(r.cacheRead); row.cacheWrite += n(r.cacheWrite);
  if (r.cost == null) row.costKnown = false; else row.cost += Number(r.cost) || 0;
  row.runs += 1;
}
const roundCost = (rows) => rows.map((r) => ({ ...r, cost: Math.round(r.cost * 1e6) / 1e6 }));
const byTokens = (a, b) => b.tokens - a.tokens || String(a.key).localeCompare(String(b.key));

/** Pure: totals plus the asked groups over records already inside [from, to]. */
function summarize(records, { from, to, groupBy = GROUPS } = {}) {
  const want = new Set((Array.isArray(groupBy) ? groupBy : [groupBy]).filter((g) => GROUPS.includes(g)));
  const list = Array.isArray(records) ? records : [];
  const totals = { ...emptyRow('all'), turns: 0, subagentRuns: 0, automationRuns: 0 };
  const maps = { project: new Map(), model: new Map(), subagent: new Map(), skill: new Map(), mcp: new Map() };
  const days = new Map();
  if (want.has('day') && Number(from) > 0 && Number(to) >= Number(from)) {
    const d = new Date(Number(from)); d.setHours(0, 0, 0, 0);
    for (let i = 0; d.getTime() <= Number(to) && i < 400; i += 1) { days.set(dayKey(d.getTime()), emptyRow(dayKey(d.getTime()))); d.setDate(d.getDate() + 1); }
  }
  const get = (map, key, extra) => { let r = map.get(key); if (!r) { r = { ...emptyRow(key), ...(extra || {}) }; map.set(key, r); } return r; };
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    addTo(totals, r);
    if (r.kind === 'subagent') totals.subagentRuns += 1; else if (r.kind === 'automation') totals.automationRuns += 1; else totals.turns += 1;
    if (want.has('day')) addTo(get(days, dayKey(r.t)), r);
    if (want.has('project')) {
      const p = String(r.project || '');
      addTo(get(maps.project, p || '(no folder)', { name: p ? path.basename(p) || p : 'No project folder' }), r);
    }
    if (want.has('model')) {
      const rows = Array.isArray(r.byModel) && r.byModel.length ? r.byModel : [r];
      for (const m of rows) {
        const row = get(maps.model, `${m.model || '?'}|${m.provider || ''}`, { model: m.model || '?', provider: m.provider || '' });
        row.tokens += n(m.total); row.input += n(m.input); row.output += n(m.output);
        row.cacheRead += n(m.cacheRead); row.cacheWrite += n(m.cacheWrite);
        if (m.cost == null) row.costKnown = false; else row.cost += Number(m.cost) || 0;
        row.runs += 1;
      }
    }
    if (want.has('subagent') && r.kind === 'subagent') addTo(get(maps.subagent, String(r.subagent || 'Sub-agent'), { model: r.model || '' }), r);
    if (want.has('skill')) for (const sk of skillsOf(r)) addTo(get(maps.skill, sk), r); // the runs that loaded the skill, with their tokens
    if (want.has('mcp') && r.mcp && typeof r.mcp === 'object') {
      for (const [srv, c] of Object.entries(r.mcp)) {
        const row = get(maps.mcp, srv, { calls: 0 });
        row.calls += n(c);
        addTo(row, r);
      }
    }
  }
  const res = { from: Number(from) || 0, to: Number(to) || 0, totals: roundCost([totals])[0], groups: {} };
  if (want.has('day')) res.groups.day = roundCost([...days.values()].sort((a, b) => (a.key < b.key ? -1 : 1)));
  for (const g of ['project', 'model', 'subagent', 'skill']) if (want.has(g)) res.groups[g] = roundCost([...maps[g].values()].sort(byTokens));
  if (want.has('mcp')) res.groups.mcp = roundCost([...maps.mcp.values()].sort((a, b) => b.calls - a.calls || byTokens(a, b)));
  return res;
}

/** IPC entry: { from, to, groupBy } -> { ok, totals, groups }. */
async function query(q = {}) {
  const now = Date.now();
  const to = Number(q.to) > 0 ? Math.min(Number(q.to), now + 86400000) : now;
  let from = Number(q.from) > 0 ? Number(q.from) : to - 30 * 86400000;
  if (from > to) from = to;
  if (to - from > 400 * 86400000) from = to - 400 * 86400000;
  const records = await read(from, to);
  return { ok: true, ...summarize(records, { from, to, groupBy: q.groupBy || GROUPS }) };
}

module.exports = {
  KEEP_MONTHS, GROUPS,
  dir, monthKey, dayKey, providerName, fromUsage, mcpServerOf, serverName, skillOf, skillsOf, normalizeTool,
  tap, append, flush, flushSync, prune, read, summarize, query,
};
