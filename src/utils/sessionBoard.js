// Plan item 46a (with 57a): one board of every chat, team and background agent, as in Devin
// Desktop's Agent Command Center, Antigravity's Agent Manager and Copilot's Mission Control, in
// Akron's own design. Lanes follow the sidebar's status rule (sidebarView.statusOf), so a chat sits
// in the same place on the board and in the Recents "Status" grouping:
//   Needs you        waiting for an approval or an answer, or the last turn failed
//   Working          a turn is running (a team run shows its workers; background agents count)
//   Ready for review the last turn changed files
//   Done             the last turn answered without changing files
//   Idle             Done, and untouched for 12 hours (item 57a)
// Cost is the list price of the tokens each turn recorded (what a subscription covers is marked
// "in plan"); nothing here is estimated from message length.

import { statusOf } from '../components/sidebar/sidebarView.js';

export const LANES = [
  { id: 'blocked', label: 'Needs you' },
  { id: 'working', label: 'Working' },
  { id: 'review', label: 'Ready for review' },
  { id: 'done', label: 'Done' },
  { id: 'idle', label: 'Idle' },
];

// Item 57a: a Done chat nobody has touched for this long moves to the Idle lane, so Done shows
// what finished lately and Idle what is parked. Ready for review never goes idle by itself.
export const IDLE_AFTER_MS = 12 * 60 * 60 * 1000;

const SUBSCRIPTION_RE = /^(claude|chatgpt|codex|antigravity|agy|gemini|grok|kimi|zai|cursor|copilot)$/i;
const DONE_KEEP = 24; // the Done, Review and Idle lanes show the latest ones; the rest are counted

const lastOf = (c) => (c && Array.isArray(c.messages) && c.messages.length ? c.messages[c.messages.length - 1] : null);
const lastAssistant = (c) => {
  const list = c && Array.isArray(c.messages) ? c.messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) if (list[i] && list[i].role === 'assistant') return list[i];
  return null;
};
const textOf = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join(' ') : '');

const TEX_SYMBOLS = { times: '×', cdot: '·', div: '÷', pm: '±', le: '≤', leq: '≤', ge: '≥', geq: '≥', neq: '≠', ne: '≠', approx: '≈', to: '→', rightarrow: '→', infty: '∞', pi: 'π' };

/** Inline math as plain text: "$12 \\times 13 = 156$" → "12 × 13 = 156". Prices like "$5" stay. */
export function plainMath(text) {
  const tex = (m) => m
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '$1/$2')
    .replace(/\\([a-zA-Z]+)/g, (all, w) => (TEX_SYMBOLS[w] ? TEX_SYMBOLS[w] : all))
    .replace(/[{}]/g, '');
  return String(text || '')
    .replace(/\$\$([^$]+?)\$\$/g, (_, m) => tex(m))
    .replace(/\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)/g, (_, a, b) => tex(a || b))
    .replace(/\$(?=\S)([^$\n]+?)(?<=\S)\$(?!\d)/g, (all, m) => (/[\\^_=+{}]/.test(m) ? tex(m) : all));
}

/** Plain one-line preview of a reply: no code fences, Markdown marks, TeX or the tool-actions note. */
export function previewText(text, max = 160) {
  const t = plainMath(String(text || '')
    .replace(/\n\n\[Tool actions taken in your previous turn[\s\S]*$/, '')
    .replace(/```[\s\S]*?```/g, ' [code] '))
    // Markdown marks only: an underscore inside a word ("build_output.txt") is part of a name (hunt 59 r4, item 12).
    .replace(/[*`#>]+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trim()}…`;
}

/**
 * List price of every turn the chat recorded. `estimate(model, prompt, completion, cacheRead,
 * cacheWrite)` is the app's price table (appHelpers.estimateCost), passed in.
 */
export function convCost(conv, estimate) {
  let usd = 0;
  let tokens = 0;
  let provider = '';
  const est = typeof estimate === 'function' ? estimate : () => 0;
  for (const m of (conv && Array.isArray(conv.messages) ? conv.messages : [])) {
    if (!m || m.role !== 'assistant' || !m.turnUsage) continue;
    const tu = m.turnUsage;
    tokens += Number(tu.total) || ((Number(tu.prompt) || 0) + (Number(tu.completion) || 0));
    const rows = tu.byModel && typeof tu.byModel === 'object' ? Object.values(tu.byModel) : [];
    if (rows.length > 1 || (rows[0] && rows[0].costReported)) usd += rows.reduce((n, r) => n + (r.costReported ? Number(r.costUsd) || 0 : Number(est(r.model, r.prompt, r.completion, r.cacheRead, r.cacheWrite)) || 0), 0);
    else usd += Number(est(m.model || (rows[0] && rows[0].model) || '', tu.prompt, tu.completion, tu.cached, tu.cacheWrite)) || 0;
    const p = (rows.length && rows[rows.length - 1].provider) || m.provider || '';
    if (p) provider = String(p);
  }
  return { usd, tokens, subscription: SUBSCRIPTION_RE.test(provider.split(':')[0]) };
}

/** Workers of a team run and background agents: from the live run, else from the last reply. */
export function agentsOf(conv, run) {
  const reply = lastAssistant(conv);
  let list = (run && Array.isArray(run.subAgents) && run.subAgents.length ? run.subAgents : null)
    || (reply && Array.isArray(reply.subAgents) && reply.subAgents.length ? reply.subAgents : null);
  if (!list) {
    // Workers a CLI agent started with its own Agent/Task tool are only in the turn's tool calls (3 Dec 21:37:
    // the side panel said "Agent Workers: 2 done", the board card said nothing). Same rule as the side panel,
    // read from this turn only: the live run while it works, else the last reply.
    const tools = run && run.streaming && run.live && Array.isArray(run.live.tools) ? run.live.tools : (reply && Array.isArray(reply.tools) ? reply.tools : []);
    list = [];
    tools.forEach((t, i) => {
      if (!t) return;
      const nm = String(t.name || '');
      const args = t.args || t.input || {};
      if (!(nm === 'Task' || nm === 'Agent' || nm === 'dispatch_agent')) return;
      list.push({
        key: String(t.id || 'agent-' + i),
        name: String(args.description || args.name || args.subagent_type || 'agent').slice(0, 48),
        status: t.status === 'running' ? 'running' : (t.isError ? 'error' : 'done'),
        background: Boolean(args.run_in_background),
      });
    });
  }
  let running = 0; let done = 0; let failed = 0; let background = 0;
  for (const a of list) {
    if (!a) continue;
    const s = String(a.status || '').toLowerCase();
    if (/^(error|failed|cancel)/.test(s)) failed += 1;
    else if (/^(done|complete|finished|success)/.test(s)) done += 1;
    else running += 1;
    if (a.background) background += 1;
  }
  return { total: list.length, running, done, failed, background, team: Boolean((run && run.swarmInfo) || (conv && conv.swarmInfo)) || list.some((a) => a && a.handle) };
}

const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
};

/** One card's facts. */
export function cardFor(conv, ctx = {}) {
  const { running = new Set(), waiting = new Set(), questions = new Set(), runs = {}, estimate, now = Date.now(), idleAfterMs = IDLE_AFTER_MS } = ctx;
  let status = statusOf(conv, { running, waiting: new Set([...waiting, ...questions]) });
  const run = runs && runs[conv.id];
  const last = lastOf(conv);
  const reply = lastAssistant(conv);
  const at = Math.max(Number(last && (last.ts || last.createdAt)) || 0, Number(conv.updatedAt) || 0, Number(conv.ts) || 0);
  if (status === 'done' && idleAfterMs > 0 && at && now - at >= idleAfterMs) status = 'idle';
  let state = { working: 'Working', review: 'Ready for review', done: 'Done', idle: 'Idle', other: 'Not started' }[status] || '';
  if (status === 'blocked') state = waiting.has(conv.id) ? 'Needs approval' : questions.has(conv.id) ? 'Has a question' : 'Last turn failed';
  const liveText = run && run.live && run.live.content ? run.live.content : '';
  const preview = previewText(liveText || (status === 'working' && last && last.role === 'user' ? '' : textOf(reply && reply.content)));
  // `at` is the last message's time: a chat's updatedAt is not moved when a turn finishes (3 Dec 21:18,
  // a reply a minute old read "4 h ago").
  return {
    id: conv.id,
    title: conv.title || 'Untitled',
    folder: conv.cwd ? String(conv.cwd).replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '',
    cwd: conv.cwd || '',
    status,
    state,
    model: (run && run.live && run.live.model) || (reply && reply.model) || conv.model || '',
    preview,
    asked: status === 'working' && last && last.role === 'user' ? previewText(textOf(last.content), 100) : '',
    cost: convCost(conv, estimate),
    agents: agentsOf(conv, run),
    startedAt: run && run.startedAt ? run.startedAt : 0,
    updatedAt: at,
    // A running turn says how long it has been running; the rest say when they last changed.
    when: status === 'working' && run && run.startedAt ? `running ${ago(now - run.startedAt).replace(' ago', '').replace('just now', 'under a minute')}` : (at ? ago(now - at) : ''),
  };
}

/**
 * Every lane's cards. Archived chats and sub-chats are left out (they have their own views); a chat
 * that never got a reply is counted, not shown. Done and Review keep the latest DONE_KEEP cards.
 */
export function buildBoard(convs, ctx = {}) {
  const lanes = Object.fromEntries(LANES.map((l) => [l.id, []]));
  let notStarted = 0;
  const list = (Array.isArray(convs) ? convs : []).filter((c) => c && c.id && !c.archived && !c.parentId);
  for (const c of list) {
    const card = cardFor(c, ctx);
    if (lanes[card.status]) lanes[card.status].push(card);
    else notStarted += 1;
  }
  // Totals over every chat on the board, before the Done and Review lanes are cut.
  const every = Object.values(lanes).flat();
  const total = every.reduce((n, c) => ({ usd: n.usd + c.cost.usd, tokens: n.tokens + c.cost.tokens }), { usd: 0, tokens: 0 });
  const agentsRunning = every.reduce((n, c) => n + c.agents.running, 0);
  const hidden = {};
  for (const id of Object.keys(lanes)) {
    lanes[id].sort((a, b) => b.updatedAt - a.updatedAt);
    if ((id === 'done' || id === 'review' || id === 'idle') && lanes[id].length > DONE_KEEP) {
      hidden[id] = lanes[id].length - DONE_KEEP;
      lanes[id] = lanes[id].slice(0, DONE_KEEP);
    }
  }
  return { lanes, hidden, notStarted, total, agentsRunning };
}
