#!/usr/bin/env node
// Mock OpenAI-compatible model server for hand-testing Akron Code with no AI account.
//
//   node scripts/dev/mock-llm.mjs                         # 127.0.0.1:8799
//   node scripts/dev/mock-llm.mjs --host 0.0.0.0 --port 8799   # reachable from a VM (10.0.2.2)
//
// It answers GET /v1/models and POST /v1/chat/completions (streamed and not, with tool calls)
// and reports token `usage` on every reply, with deterministic numbers:
//   prompt_tokens     = ceil(characters of the request's messages / 4)
//   completion_tokens = --completion-tokens (default 50)
// both multiplied by --usage-scale (default 1), so a short test run can show big numbers.
//
// It reads who is asking from the request and answers so the turn finishes:
//   main        the chat's own agent. "swarm" in the message -> calls Swarm; "sub-agent" /
//               "subagent" / "task tool" -> calls Task; "write a file" / "create a file" -> calls
//               Write (mock-llm-main.txt); "read the file <path>" -> calls Read on it; "use skill a, b" -> calls Skill for each; "call mcp <server>
//               <tool>" -> calls mcp__<server>__<tool>; anything else -> a short text reply. After a tool
//               result it answers with a final text.
//   subagent    a Task / Agent sub-agent started by the main agent above (its prompt carries the
//               [mock-llm sub-agent] marker): one short text reply.
//   plan        the Swarm Supervisor's plan (electron/swarm.js SUPERVISOR_PLAN_PROMPT): a JSON plan
//               with two subtasks, each owning one file under mock-swarm/.
//   worker      a Swarm worker (swarm.js workerPrompt): writes its owned file with Write and posts
//               one line to the swarm board when those tools are offered, then reports with the
//               REPORT / Files / Checks / Blockers footer the Supervisor reads.
//   review      the Supervisor's review / merge (SUPERVISOR_MERGE_PROMPT): the final answer.
//   preflight   "Reply with the single word: ok" -> "ok".
//   other       anything else Akron asks on the side (titles, summaries): a short text reply.
//
// One log line per request on stdout: number, role, what it answered, and the usage it reported.
// Plain Node 22, no dependencies. Never needs a key; any Authorization header is accepted.

import http from 'node:http';
import { pathToFileURL } from 'node:url';

export const MODELS = ['mock-frontier', 'mock-small'];
export const SUBAGENT_MARKER = '[mock-llm sub-agent]';

const DEFAULTS = { host: '127.0.0.1', port: 8799, completionTokens: 50, usageScale: 1, latencyMs: 250, chunkDelayMs: 20, quiet: false };

// ---------- reading the request ----------

/** The text of one message's content (a string, or an array of parts). */
export function textOf(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === 'string' ? p : (p && (p.text || p.content)) || '')).join('\n');
  }
  if (typeof content === 'object' && typeof content.text === 'string') return content.text;
  return '';
}

/** Characters the usage counts: every message's text plus its tool-call arguments. */
export function promptChars(messages) {
  let n = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m) continue;
    n += textOf(m.content).length;
    for (const tc of Array.isArray(m.tool_calls) ? m.tool_calls : []) {
      const fn = (tc && tc.function) || {};
      n += String(fn.name || '').length + String(typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || '')).length;
    }
  }
  return n;
}

/** The usage block a reply reports (deterministic: see the header). */
export function usageFor(messages, opts = {}) {
  const scale = Number(opts.usageScale) > 0 ? Number(opts.usageScale) : 1;
  const completion = Number(opts.completionTokens) >= 0 ? Number(opts.completionTokens) : DEFAULTS.completionTokens;
  const prompt_tokens = Math.ceil(promptChars(messages) / 4) * scale;
  const completion_tokens = completion * scale;
  return { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens };
}

/** Names of the tools the request offers. */
export function toolNames(body) {
  return (Array.isArray(body && body.tools) ? body.tools : [])
    .map((t) => (t && t.function && t.function.name) || (t && t.name) || '')
    .filter(Boolean);
}

const RE_PLAN = /Decompose the user's goal into independent subtasks/;
const RE_REVIEW = /multi-agent team that has just\s+finished its subtasks/;
const RE_WORKER = /You are one worker on a multi-agent team/;
const RE_PREFLIGHT = /^\s*Reply with the single word: ok\s*$/i;

/** Who is asking: main | subagent | plan | worker | review | preflight | other. */
export function classifyRequest(body) {
  const msgs = Array.isArray(body && body.messages) ? body.messages : [];
  const users = msgs.filter((m) => m && m.role === 'user').map((m) => textOf(m.content));
  const firstUser = users[0] || '';
  if (RE_PLAN.test(firstUser)) return 'plan';
  if (RE_REVIEW.test(firstUser)) return 'review';
  if (RE_WORKER.test(firstUser)) return 'worker';
  if (users.length === 1 && RE_PREFLIGHT.test(firstUser)) return 'preflight';
  if (firstUser.includes(SUBAGENT_MARKER)) return 'subagent';
  // The chat's own agent always gets Akron's system prompt and a tool list.
  const sys = msgs.find((m) => m && m.role === 'system');
  if (sys && toolNames(body).length) return 'main';
  if (sys && /Akron Code/i.test(textOf(sys.content))) return 'main';
  return 'other';
}

// ---------- building the answer ----------

let callSeq = 0;
const callId = (name) => `call_mock_${name.replace(/[^a-z0-9]/gi, '').toLowerCase()}_${Date.now().toString(36)}_${++callSeq}`;
const toolCall = (name, args) => ({ id: callId(name), type: 'function', function: { name, arguments: JSON.stringify(args) } });

/** Index of the last user message, or -1. */
function lastUserIndex(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i] && msgs[i].role === 'user') return i;
  return -1;
}

/** Tool results after message index i. */
function toolResultsAfter(msgs, i) {
  return msgs.slice(i + 1).filter((m) => m && m.role === 'tool');
}

/** The file a worker owns ("You own these files/areas: a, b."), or ''. */
export function ownedFile(prompt) {
  const m = /You own these files\/areas:\s*([^\n]+?)\.\s*Do not modify/.exec(String(prompt || ''));
  if (!m) return '';
  return m[1].split(',').map((s) => s.trim()).filter(Boolean)[0] || '';
}

/** The mock Supervisor plan: two subtasks, each owning one file. */
export function mockPlan(goal) {
  const g = String(goal || 'the goal').replace(/\s+/g, ' ').trim().slice(0, 200);
  const part = (n) => ({
    id: 't' + n,
    title: `Mock part ${n}`,
    tier: 'heavy',
    role: 'coder',
    tools: ['read', 'edit'],
    owns: [`mock-swarm/part-${n}.txt`],
    prompt: `Create the file mock-swarm/part-${n}.txt with one line: "mock part ${n} for: ${g}". Do not touch any other file.`,
  });
  return {
    subtasks: [part(1), part(2)],
    synthesis: 'List both files and say each worker reported done.',
  };
}

const TRIGGERS = [
  { action: 'swarm', re: /\bswarm\b/i, tool: ['Swarm'] },
  { action: 'subagent', re: /\b(sub-?agents?|task tool|agent tool)\b/i, tool: ['Task', 'Agent'] },
  { action: 'write', re: /\b(write|create|make)\s+(?:a\s+|one\s+|the\s+)?(?:small\s+|test\s+)?file\b/i, tool: ['Write'] },
  // "read the file <path>": calls Read on that path (live project rules follow the files the agent reads).
  { action: 'read', re: /\bread\s+(?:the\s+)?file\s+([^\s`'"]+)/i, tool: ['Read'] },
  // "use skill <name>" (one or more, comma-separated): loads each with the Skill tool, for the Usage page's By skill.
  { action: 'skill', re: /\b(?:use|load)\s+(?:the\s+)?skills?\s+([\w.-]+(?:\s*,\s*[\w.-]+)*)/i, tool: ['Skill'] },
  // "call mcp <server> <tool>": calls mcp__<server>__<tool> when that server's tools are offered (By MCP server).
  { action: 'mcp', re: /\bcall\s+mcp\s+([\w-]+)\s+([\w-]+)/i, tool: [] },
];

/**
 * The answer for one request: { role, content, tool_calls, note }.
 * `note` is what the log line says it did.
 */
export function buildReply(body) {
  const msgs = Array.isArray(body && body.messages) ? body.messages : [];
  const role = classifyRequest(body);
  const tools = new Set(toolNames(body));
  const li = lastUserIndex(msgs);
  const lastUser = li >= 0 ? textOf(msgs[li].content) : '';
  const firstUser = textOf((msgs.find((m) => m && m.role === 'user') || {}).content);
  const results = toolResultsAfter(msgs, li);
  const text = (content, note) => ({ role, content, tool_calls: [], note: note || 'text' });
  const calls = (list, note) => ({ role, content: '', tool_calls: list, note: note || ('tool ' + list.map((c) => c.function.name).join('+')) });

  if (role === 'preflight') return text('ok');

  if (role === 'plan') {
    const goal = (/USER GOAL:\s*\n([\s\S]*?)(?:\n\nPROJECT FOLDER|$)/.exec(firstUser) || [])[1] || '';
    return text(JSON.stringify(mockPlan(goal)), 'plan (2 subtasks)');
  }

  if (role === 'review') {
    const files = (firstUser.match(/mock-swarm\/part-\d+\.txt/g) || []);
    const uniq = [...new Set(files)];
    return text(
      'The mock team finished both parts.\n\n'
      + '**Files**\n' + (uniq.length ? uniq.map((f) => `- \`${f}\``).join('\n') : '- (the workers reported no files)') + '\n\n'
      + 'Not checked: this answer comes from the mock model server (scripts/dev/mock-llm.mjs), not a real model.',
      'review (final answer)',
    );
  }

  if (role === 'worker') {
    const file = ownedFile(firstUser) || 'mock-swarm/part-x.txt';
    if (!msgs.some((m) => m && m.role === 'tool')) {
      const list = [];
      if (tools.has('Write')) list.push(toolCall('Write', { file_path: file, content: `mock worker output for ${file}\n` }));
      if (tools.has('swarm_post_message')) list.push(toolCall('swarm_post_message', { channel: 'general', text: `Writing ${file} (mock worker).` }));
      if (list.length) return calls(list);
    }
    const wrote = tools.has('Write') || msgs.some((m) => m && m.role === 'tool' && m.name === 'Write');
    return text(
      `Mock worker finished its part.\n\nREPORT\nFiles: ${wrote ? file : 'none'}\nChecks: none (mock model)\nBlockers: none`,
      'worker report',
    );
  }

  if (role === 'subagent') {
    return text('Sub-agent (mock) here: I looked at the task and it is done. Nothing else to report.', 'sub-agent reply');
  }

  if (role === 'main') {
    // A CLI agent (OpenCode) gets Akron's instructions and the request in one long user message,
    // request last; the instructions name Swarm, sub-agents and so on, so only its last paragraph is the ask.
    const ask = lastUser.length > 2000 ? lastUser.trim().split(/\n\s*\n/).pop() : lastUser;
    const trig = TRIGGERS.find((t) => t.re.test(ask));
    // MCP tools are usually deferred: load them with ToolSearch first, then call the one asked for.
    if (trig && trig.action === 'mcp') {
      const [, server, tool] = trig.re.exec(ask);
      // Akron connects "fs-demo" as fs_demo: compare server names in that id form.
      const idForm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      const srvOf = (n) => idForm((/^mcp__(.+?)__/.exec(n) || [])[1]);
      const mine = (n) => srvOf(n) === idForm(server);
      const want = `mcp__${server}__${tool}`;
      const exact = (n) => mine(n) && n.endsWith(`__${tool}`);
      const name = tools.has(want) ? want : ([...tools].find(exact) || [...tools].find(mine));
      const called = (n) => results.some((r) => r.name === n) || msgs.slice(li + 1).some((m) => m && Array.isArray(m.tool_calls) && m.tool_calls.some((c) => c && c.function && c.function.name === n));
      if (name && !called(name)) return calls([toolCall(name, {})]);
      // Akron's real flow: find_mcp_tools lists the deferred MCP tools, which are then called by exact name.
      if (!name && tools.has('find_mcp_tools')) {
        if (!called('find_mcp_tools')) return calls([toolCall('find_mcp_tools', { query: tool, server })]);
        const found = results.filter((r) => r.name === 'find_mcp_tools').map((r) => textOf(r.content)).join('\n');
        const listed = (found.match(/mcp__[A-Za-z0-9_-]+?__[A-Za-z0-9_-]+/g) || []).filter(mine);
        const pick = listed.find(exact) || listed[0];
        if (pick && !called(pick)) return calls([toolCall(pick, {})]);
        if (pick) return text(`Done (mock model). The ${pick} step finished; nothing else to do.`, 'final text after tool');
      }
      if (!name && tools.has('ToolSearch') && !called('ToolSearch')) return calls([toolCall('ToolSearch', { query: `mcp__${server}__` })]);
      if (!name) {
        const offered = [...new Set([...tools].map((n) => (/^mcp__(.+?)__/.exec(n) || [])[1]).filter(Boolean))];
        return text(`(mock model) No tool of the MCP server "${server}" was offered in this request. MCP servers offered: ${offered.join(', ') || 'none'}.`, 'text (no mcp tool)');
      }
    }
    if (results.length) {
      const names = [...new Set(results.map((r) => r.name).filter(Boolean))];
      return text(`Done (mock model). The ${names.join(', ') || 'tool'} step finished; nothing else to do.`, 'final text after tool');
    }
    if (trig && trig.action === 'skill' && tools.has('Skill')) {
      const names = trig.re.exec(ask)[1].split(/\s*,\s*/).filter(Boolean);
      return calls(names.map((n) => toolCall('Skill', { name: n })));
    }
    if (trig) {
      // OpenCode names its tools in lower case (write, task) and takes filePath, not file_path.
      const name = trig.tool.find((n) => tools.has(n)) || [...tools].find((t) => trig.tool.some((n) => n.toLowerCase() === t.toLowerCase()));
      if (!name) {
        return text(`(mock model) You asked for ${trig.action}, but this request did not offer the ${trig.tool.join(' / ')} tool${trig.action === 'swarm' ? ': turn Swarm on in the composer first' : ''}.`, `text (no ${trig.tool[0]} tool)`);
      }
      if (trig.action === 'swarm') {
        return calls([toolCall(name, { goal: lastUser.trim().slice(0, 600) || 'mock swarm goal' })]);
      }
      if (trig.action === 'subagent') {
        return calls([toolCall(name, { description: 'Mock sub-agent', prompt: `${SUBAGENT_MARKER} Look at the request and reply with one short line.\n\nRequest: ${lastUser.trim().slice(0, 400)}` })]);
      }
      if (trig.action === 'read') {
        return calls([toolCall(name, { file_path: trig.re.exec(ask)[1].replace(/[.,;:!?]+$/, '') })]);
      }
      // The path argument's name comes from the offered tool's schema (Akron: file_path; OpenCode 2.4: path).
      const def = (Array.isArray(body && body.tools) ? body.tools : []).find((t) => ((t && t.function && t.function.name) || (t && t.name)) === name);
      const props = Object.keys(((def && def.function && def.function.parameters) || (def && def.parameters) || (def && def.input_schema) || {}).properties || {});
      const key = ['file_path', 'filePath', 'path'].find((k) => props.includes(k)) || 'file_path';
      const where = { [key]: 'mock-llm-main.txt' };
      return calls([toolCall(name, { ...where, content: 'written by the mock model server\n' })]);
    }
    return text('Hello from the mock model server. Ask me to "write a file", "use a sub-agent", or (with Swarm on) "run a swarm".', 'text');
  }

  return text('Mock reply.', 'text (side request)');
}

// ---------- HTTP ----------

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

function chunksOf(s, n = 3) {
  const str = String(s || '');
  if (!str) return [];
  const size = Math.max(1, Math.ceil(str.length / n));
  const out = [];
  for (let i = 0; i < str.length; i += size) out.push(str.slice(i, i + size));
  return out;
}

async function sendStream(res, model, reply, usage, cfg) {
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const id = 'chatcmpl-mock-' + Date.now().toString(36);
  const created = Math.floor(Date.now() / 1000);
  const send = (obj) => res.write('data: ' + JSON.stringify({ id, object: 'chat.completion.chunk', created, model, ...obj }) + '\n\n');
  send({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
  for (const part of chunksOf(reply.content)) {
    await sleep(cfg.chunkDelayMs);
    send({ choices: [{ index: 0, delta: { content: part }, finish_reason: null }] });
  }
  reply.tool_calls.forEach((tc, index) => {
    // Name first, arguments in two fragments, as OpenAI streams them.
    const args = tc.function.arguments;
    const half = Math.ceil(args.length / 2);
    send({ choices: [{ index: 0, delta: { tool_calls: [{ index, id: tc.id, type: 'function', function: { name: tc.function.name, arguments: '' } }] }, finish_reason: null }] });
    send({ choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: args.slice(0, half) } }] }, finish_reason: null }] });
    send({ choices: [{ index: 0, delta: { tool_calls: [{ index, function: { arguments: args.slice(half) } }] }, finish_reason: null }] });
  });
  send({ choices: [{ index: 0, delta: {}, finish_reason: reply.tool_calls.length ? 'tool_calls' : 'stop' }] });
  // The usage chunk (what stream_options.include_usage asks for). Sent always: the point of this
  // server is that every reply reports usage.
  send({ choices: [], usage });
  res.write('data: [DONE]\n\n');
  res.end();
}

function sendJson(res, status, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(s) });
  res.end(s);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { raw += c; if (raw.length > 64 * 1024 * 1024) reject(new Error('body too large')); });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

/**
 * Creates (does not start) the mock server. opts: completionTokens, usageScale, latencyMs,
 * chunkDelayMs, quiet, log (a function for the per-request line; default console.log).
 */
export function createMockServer(opts = {}) {
  const cfg = { ...DEFAULTS, ...opts };
  const log = typeof cfg.log === 'function' ? cfg.log : (line) => { if (!cfg.quiet) console.log(line); };
  let seq = 0;
  const stats = { requests: 0, byRole: {}, prompt_tokens: 0, completion_tokens: 0 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'GET' && (p === '/v1/models' || p === '/models')) {
        return sendJson(res, 200, { object: 'list', data: MODELS.map((id) => ({ id, object: 'model', created: 0, owned_by: 'mock-llm' })) });
      }
      if (req.method === 'GET' && (p === '/' || p === '/health' || p === '/v1')) {
        return sendJson(res, 200, { ok: true, server: 'akron mock-llm', models: MODELS, stats });
      }
      if (req.method === 'POST' && (p === '/v1/chat/completions' || p === '/chat/completions')) {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch (_) { return sendJson(res, 400, { error: { message: 'invalid JSON body', type: 'invalid_request_error', code: 400 } }); }
        if (!body || !Array.isArray(body.messages)) return sendJson(res, 400, { error: { message: 'messages is required', type: 'invalid_request_error', code: 400 } });
        const n = ++seq;
        const model = String(body.model || MODELS[0]);
        const reply = buildReply(body);
        const usage = usageFor(body.messages, cfg);
        stats.requests++;
        stats.byRole[reply.role] = (stats.byRole[reply.role] || 0) + 1;
        stats.prompt_tokens += usage.prompt_tokens;
        stats.completion_tokens += usage.completion_tokens;
        log(`[mock-llm] #${n} role=${reply.role} ${body.stream ? 'stream' : 'json'} tools=${toolNames(body).length} -> ${reply.note} | prompt=${usage.prompt_tokens} completion=${usage.completion_tokens} total=${usage.total_tokens}`);
        await sleep(cfg.latencyMs);
        if (body.stream) return await sendStream(res, model, reply, usage, cfg);
        const message = { role: 'assistant', content: reply.content || (reply.tool_calls.length ? null : '') };
        if (reply.tool_calls.length) message.tool_calls = reply.tool_calls;
        return sendJson(res, 200, {
          id: 'chatcmpl-mock-' + n,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model,
          choices: [{ index: 0, message, finish_reason: reply.tool_calls.length ? 'tool_calls' : 'stop' }],
          usage,
        });
      }
      return sendJson(res, 404, { error: { message: `mock-llm: no route ${req.method} ${p}`, type: 'not_found', code: 404 } });
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, { error: { message: String((e && e.message) || e), type: 'server_error', code: 500 } });
      else try { res.end(); } catch (_) { /* closed */ }
    }
  });
  server.stats = stats;
  return server;
}

// ---------- command line ----------

export function parseArgs(argv) {
  const out = { ...DEFAULTS };
  const num = (v, name) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} needs a number`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [k, inline] = a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    const val = () => (inline !== undefined ? inline : argv[++i]);
    if (k === '--host') out.host = String(val());
    else if (k === '--port') out.port = num(val(), 'port');
    else if (k === '--completion-tokens') out.completionTokens = num(val(), 'completion-tokens');
    else if (k === '--usage-scale') out.usageScale = num(val(), 'usage-scale') || 1;
    else if (k === '--latency-ms') out.latencyMs = num(val(), 'latency-ms');
    else if (k === '--chunk-delay-ms') out.chunkDelayMs = num(val(), 'chunk-delay-ms');
    else if (k === '--quiet') out.quiet = true;
    else if (k === '--help' || k === '-h') out.help = true;
    else throw new Error(`unknown option ${a} (try --help)`);
  }
  return out;
}

const HELP = `Akron mock OpenAI-compatible model server (no AI account needed)

  node scripts/dev/mock-llm.mjs [--host 127.0.0.1] [--port 8799]
                                [--completion-tokens 50] [--usage-scale 1]
                                [--latency-ms 250] [--chunk-delay-ms 20] [--quiet]

  --host 0.0.0.0     listen on every interface (a VM reaches this Mac at 10.0.2.2)
  --usage-scale N    multiply the reported token numbers (e.g. 1000 to see big counts)
  --latency-ms N     wait before each reply (raise it to watch a Swarm run in the UI)

Base URL for Akron: http://<host>:<port>/v1   Models: ${MODELS.join(', ')}   API key: none needed
See docs/dev/mock-llm.md.`;

async function main() {
  let cfg;
  try { cfg = parseArgs(process.argv.slice(2)); } catch (e) { console.error(String(e.message || e)); process.exit(2); }
  if (cfg.help) { console.log(HELP); return; }
  const server = createMockServer(cfg);
  server.on('error', (e) => { console.error(`[mock-llm] cannot listen on ${cfg.host}:${cfg.port}: ${e.message}`); process.exit(1); });
  server.listen(cfg.port, cfg.host, () => {
    const { port } = server.address();
    const shown = cfg.host === '0.0.0.0' || cfg.host === '::' ? '127.0.0.1' : cfg.host;
    console.log(`[mock-llm] listening on http://${cfg.host}:${port}  ->  Base URL http://${shown}:${port}/v1  (models: ${MODELS.join(', ')}; no key)`);
    if (cfg.host === '0.0.0.0' || cfg.host === '::') console.log(`[mock-llm] from a VM (QEMU user network): http://10.0.2.2:${port}/v1`);
  });
  const stop = () => { console.log(`[mock-llm] stopping: ${server.stats.requests} requests, ${server.stats.prompt_tokens} prompt + ${server.stats.completion_tokens} completion tokens reported`); server.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
