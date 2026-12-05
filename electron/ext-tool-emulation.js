'use strict';
// Owner, 2 Dec 21:59: "I asked the Akron Browser Bot to open the akroncode website and all the
// demonstrations. It did it in Akron Code's internal browser, but it is supposed to work in the
// browser it is in, in the tab it is bound to." Cause: the Browser Bot runs its own agent loop on
// its bound tab and asks Akron Code Desktop (model "akron-default", bridge :8766) only for the
// next step, sending its tab tools. When the model behind it is a CLI (Claude Code, Codex…),
// Akron ran that CLI as its own agent: the extension's tools were dropped and a browsing prompt
// pulled in Akron's own browser tools, so it browsed in the desktop's built-in browser.
//
// Now the CLI answers as a plain model (one turn, its own tools off): the extension's tools are
// described in the prompt, the reply's ```tool blocks become OpenAI tool_calls, and the
// extension runs them on its own tab, as the standalone Browser Bot always did.

const { parseTextToolCalls } = require('./llm-helpers');

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
  return content == null ? '' : JSON.stringify(content);
}

function argsOf(raw) {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw || '{}')); } catch (_) { return {}; }
}

// Owner's Brave test, 3 Dec 01:30, "even with Opus 5.5 it is faking it": a CLI's instructions are
// capped at 12,000 characters (cli-runner formatMessagesPrompt), and the old block listed 38 tools
// with full JSON schemas (~25,000 characters) BEFORE the protocol. The cap cut it mid-list, so the
// model never saw how to call a tool, nor the Browser Bot's own instructions. It improvised in its
// native call format, which either stalled the stream for minutes or came back with invented
// results. Now: the protocol comes first, each tool is one short line, and the whole block is
// budgeted to fit (EMU_SYSTEM_BUDGET).
const EMU_SYSTEM_BUDGET = 11500;

function shortType(v) {
  if (!v || typeof v !== 'object') return 'any';
  if (Array.isArray(v.enum) && v.enum.length) return v.enum.slice(0, 14).join('|');
  if (v.type === 'array') {
    const it = v.items || {};
    if (it.type === 'object' && it.properties) return `{${Object.keys(it.properties).slice(0, 6).join(',')}}[]`;
    return `${shortType(it).split('|').length > 1 ? 'string' : shortType(it)}[]`;
  }
  if (Array.isArray(v.type)) return v.type.join('|');
  return String(v.type || 'any');
}

/** {properties, required} → "url*: string, tabId: number" (* = required). */
function argSignature(params) {
  const props = (params && params.properties) || {};
  const req = new Set((params && Array.isArray(params.required) && params.required) || []);
  return Object.keys(props).map((k) => `${k}${req.has(k) ? '*' : ''}: ${shortType(props[k])}`).join(', ');
}

function shortDescription(text, max = 170) {
  const d = String(text || '').replace(/\s+/g, ' ').trim();
  if (d.length <= max) return d;
  const cut = d.slice(0, max);
  const stop = cut.lastIndexOf('. ');
  return (stop > 60 ? cut.slice(0, stop + 1) : cut.replace(/\s+\S*$/, '') + '…');
}

const PROTOCOL_LINES = [
  'You are the model behind the Akron Browser Bot. The user is working in their own web browser. The tools below act on the tab the Browser Bot is bound to (and its tab group) in that browser.',
  'Use ONLY these tools to browse or act on pages. Never open, mention or use any other browser (no built-in, desktop or headless browser).',
  '',
  'HOW TO CALL A TOOL (text only; you have no native function calling here). Write exactly one fenced block:',
  '```tool',
  '{"name": "<tool_name>", "arguments": {<json arguments>}}',
  '```',
  'Rules:',
  '- ONE tool block per reply, valid JSON, nothing after it. Then STOP: the Browser Bot runs it in the user\'s tab and sends the outcome back as "TOOL RESULT <id>" in the next message.',
  '- Never write a result yourself, never guess one, never invent a page address you have not seen, and never say a tool is unavailable before you have called it.',
  '- Several page actions in one step: use browser_batch (if listed) inside that one block.',
  '- Only this ```tool format (no XML tags, no <invoke>).',
  '- When the task is done, reply normally without a tool block.',
];

/** The system block that tells a text-only model which tab tools exist and how to call them. */
function toolProtocol(tools, botInstructions = '') {
  const fns = (Array.isArray(tools) ? tools : []).map((t) => (t && (t.function || t)) || {}).filter((fn) => fn.name);
  const build = (descMax, maxArgs) => [...PROTOCOL_LINES, '', 'TOOLS (* = required argument):', ...fns.map((fn) => {
    const sig = argSignature(fn.parameters).split(', ');
    const args = sig.length > maxArgs ? [...sig.slice(0, maxArgs), '…'].join(', ') : sig.join(', ');
    const d = descMax ? `: ${shortDescription(fn.description, descMax)}` : '';
    return `- ${fn.name}(${args})${d}`;
  })].join('\n');
  // Every tool stays listed: shorter descriptions first, then fewer arguments shown, leaving
  // at least 30% of the budget for the Browser Bot's own instructions.
  let head = '';
  for (const [descMax, maxArgs] of [[170, 99], [110, 99], [60, 99], [0, 99], [0, 6], [0, 3]]) {
    head = build(descMax, maxArgs);
    if (head.length <= EMU_SYSTEM_BUDGET * 0.7) break;
  }
  const extra = String(botInstructions || '').trim();
  if (!extra) return head.slice(0, EMU_SYSTEM_BUDGET);
  const room = EMU_SYSTEM_BUDGET - head.length - 40;
  if (room < 400) return head.slice(0, EMU_SYSTEM_BUDGET);
  const body = extra.length > room ? extra.slice(0, room).replace(/\s+\S*$/, '') + '…' : extra;
  return `${head}\n\nTHE BROWSER BOT'S INSTRUCTIONS:\n${body}`;
}

/**
 * OpenAI-style messages (with tool_calls / role "tool") → a transcript a text-only model
 * understands, with the tool protocol (and the extension's own instructions, within budget)
 * as the one system message.
 */
function toTextTranscript(messages, tools) {
  const list = Array.isArray(messages) ? messages : [];
  const botInstructions = list.filter((m) => m && (m.role === 'system' || m.role === 'developer')).map((m) => textOf(m.content)).join('\n\n');
  const out = [{ role: 'system', content: toolProtocol(tools, botInstructions) }];
  const nameById = new Map();
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'system' || m.role === 'developer') continue;
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      const blocks = m.tool_calls.map((tc) => {
        const fn = (tc && tc.function) || {};
        if (tc && tc.id) nameById.set(tc.id, fn.name);
        return '```tool\n' + JSON.stringify({ name: fn.name, arguments: argsOf(fn.arguments) }) + '\n```';
      });
      out.push({ role: 'assistant', content: [textOf(m.content), ...blocks].filter(Boolean).join('\n') });
      continue;
    }
    if (m.role === 'tool') {
      const id = m.tool_call_id || '';
      const name = m.name || nameById.get(id) || '';
      const head = `TOOL RESULT ${id}${name ? ` (${name})` : ''}:`;
      if (Array.isArray(m.content) && m.content.some((p) => p && p.type === 'image_url')) {
        out.push({ role: 'user', content: [{ type: 'text', text: head }, ...m.content] });
      } else {
        out.push({ role: 'user', content: `${head}\n${textOf(m.content)}` });
      }
      continue;
    }
    out.push(m);
  }
  return out;
}

// Owner's Brave test, 3 Dec 01:10: Claude wrote its calls in its own format,
//   <invoke name="navigate"><parameter name="url">https://akroncode.dev</parameter></invoke>
// instead of ```tool blocks, so nothing reached the extension, and then it wrote the "results" itself
// ({"error": "Tool 'navigate' is not available in this environment."}) and gave up. Both formats are
// read now, and everything after the calls (made-up results) is dropped: real results come back from
// the extension in the next request.
function argValue(raw) {
  const v = String(raw == null ? '' : raw).trim();
  if (/^(true|false|null|-?\d+(\.\d+)?)$/.test(v) || /^[[{"]/.test(v)) { try { return JSON.parse(v); } catch (_) {} }
  return v;
}
function parseInvokeCalls(text) {
  const out = [];
  const re = /<(?:[\w-]+:)?invoke\s+name\s*=\s*"([^"]+)"\s*>([\s\S]*?)<\/(?:[\w-]+:)?invoke>/g;
  let m;
  while ((m = re.exec(text))) {
    const args = {};
    const pre = /<(?:[\w-]+:)?parameter\s+name\s*=\s*"([^"]+)"\s*>([\s\S]*?)<\/(?:[\w-]+:)?parameter>/g;
    let p;
    while ((p = pre.exec(m[2]))) args[p[1]] = argValue(p[2]);
    out.push({ name: m[1], args, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/** The reply's tool calls (```tool blocks or <invoke> tags) → OpenAI tool_calls (known tools only), and the text before them. */
function fromTextReply(content, tools) {
  const known = new Set((Array.isArray(tools) ? tools : []).map((t) => ((t && (t.function || t)) || {}).name).filter(Boolean));
  const text = String(content || '');
  let calls = parseTextToolCalls(text)
    .filter((c) => c && c.function && known.has(c.function.name))
    .map((c) => ({ name: c.function.name, arguments: typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments || {}) }));
  let firstAt = calls.length ? text.search(/```tool/) : -1;
  if (!calls.length) {
    const inv = parseInvokeCalls(text).filter((c) => known.has(c.name));
    calls = inv.map((c) => ({ name: c.name, arguments: JSON.stringify(c.args) }));
    firstAt = inv.length ? inv[0].start : -1;
  }
  // One call per reply: a model that cannot see results wrote 20 calls in a row on 3 Dec, the later
  // ones with page addresses it made up. Only the first is run; the model sees its result and goes on.
  calls = calls.slice(0, 1);
  const stamp = Date.now().toString(36);
  const toolCalls = calls.map((c, i) => ({ id: `call_ext_${stamp}_${i + 1}`, type: 'function', function: { name: c.name, arguments: c.arguments } }));
  // Keep only what the model said before its first call: anything after it is a guess at the results.
  const clean = toolCalls.length
    ? text.slice(0, Math.max(0, firstAt)).replace(/<\/?(?:[\w-]+:)?function_calls>/g, '').replace(/\n{3,}/g, '\n\n').trim()
    : text;
  return { content: clean, toolCalls };
}

module.exports = { toolProtocol, toTextTranscript, fromTextReply, parseInvokeCalls, argSignature, EMU_SYSTEM_BUDGET };
