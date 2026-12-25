#!/usr/bin/env node
'use strict';
// A made-up `codex` for test/hunt67-agents.test.js: `app-server` and `exec --json`, in the mood that FAKE_CODEX_MOOD
// names (a comma list). FAKE_CODEX_LOG gets one line for each request, with the process number.
const fs = require('fs');
const moods = (process.env.FAKE_CODEX_MOOD || '').split(',');
const has = (m) => moods.includes(m);
const log = (o) => fs.appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ pid: process.pid, ...o }) + '\n');
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const OLD = 'gpt-old';
const refused = (m) => JSON.stringify({ type: 'error', status: 400, error: { type: 'invalid_request_error', message: `The '${m}' model is not supported when using Codex with a ChatGPT account.` } });
const LIMIT = "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 5:05 PM.";
const args = process.argv.slice(2);

if (args[0] === 'exec') {
  const model = args.includes('-m') ? args[args.indexOf('-m') + 1] : '';
  log({ exec: model });
  const item = (id, type, more, t = 'item.completed') => send({ type: t, item: { id, type, ...more } });
  send({ type: 'thread.started', thread_id: 't' });
  if (has('refuses') && (model === OLD || !model)) { send({ type: 'error', message: refused(model) }); send({ type: 'turn.failed', error: { message: refused(model) } }); process.exitCode = 1; return; }
  if (has('limit')) { send({ type: 'turn.failed', error: { message: LIMIT } }); process.exitCode = 1; return; }
  if (has('reconnects')) send({ type: 'error', message: 'Reconnecting... 1/5' });
  item('1', 'agent_message', { text: 'First I look.' });
  item('2', 'web_search', { query: '' }, 'item.started');
  item('2', 'web_search', { query: 'weather in Paris' });
  item('3', 'file_change', { status: 'completed', changes: [{ path: 'a.txt', kind: 'add' }, { path: 'b.txt', kind: 'update' }] });
  item('4', 'mcp_tool_call', { server: 'x', tool: 'y', arguments: {} }, 'item.started');
  item('4', 'mcp_tool_call', { server: 'x', tool: 'y', status: 'completed', result: { content: [{ type: 'text', text: 'hi there' }] } });
  item('5', 'agent_message', { text: 'All done.' });
  send({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
  return;
}

if (has('stubborn')) process.on('SIGTERM', () => {});
const T = `th-${process.pid}`;
const ev = (method, params) => send({ jsonrpc: '2.0', method, params: { threadId: T, ...params } });
let model = '';
let n = 0;
let cur = '';
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('end', () => { if (!has('stubborn')) process.exit(0); });
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) on(JSON.parse(l)); } });
function on(m) {
  log({ method: m.method, model: m.params && m.params.model });
  const ok = (result) => send({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') return has('hangs-at-start') ? undefined : ok({});
  if (m.method === 'model/list') return ok({ data: has('one-model') ? [{ id: OLD, displayName: 'GPT-Old', isDefault: true }] : [{ id: OLD, displayName: 'GPT-Old' }, { id: 'gpt-side', displayName: 'GPT-Side' }, { id: 'gpt-new', displayName: 'GPT-New', isDefault: true }] });
  if (m.method === 'thread/start') { model = m.params.model; return ok({ thread: { id: T } }); }
  if (m.method === 'turn/interrupt') return undefined; // it does not listen
  if (m.method !== 'turn/start') return m.id != null ? ok({}) : undefined;
  const id = cur = `turn-${++n}`;
  ok({ turn: { id } });
  const said = m.params.input[0].text.trim().slice(-12); // the newest message, not the history before it
  const item = (type, more, method = 'item/completed') => ev(method, { turnId: id, item: { id: `${type}-${id}`, type, ...more } });
  const fail = (message, codexErrorInfo) => { ev('error', { turnId: id, willRetry: false, error: { message, codexErrorInfo } }); ev('turn/completed', { turn: { id, status: 'failed', error: { message, codexErrorInfo } } }); };
  item('userMessage', {}, 'item/started');
  if (has('refuses') && model === OLD) return fail(refused(model), 'badRequest');
  if (has('too-old') && model === OLD) return fail(JSON.stringify({ error: { message: `The '${model}' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again.` } }), 'badRequest');
  if (has('limit')) return fail(LIMIT, 'usageLimitExceeded');
  if (has('signed-out')) return fail('Your access token could not be refreshed. Please log out and sign in again.', 'unauthorized');
  item('agentMessage', { text: '' }, 'item/started');
  if (/SLOW/.test(said)) { const t = setInterval(() => { if (cur === id) ev('item/agentMessage/delta', { turnId: id, itemId: 'a', delta: 'tick ' }); else clearInterval(t); }, 40); return undefined; }
  if (/LATER/.test(said)) { let k = 0; const t = setInterval(() => { ev('item/agentMessage/delta', { turnId: id, itemId: 'a', delta: `${++k} ` }); if (k === 55) { clearInterval(t); ev('turn/completed', { turn: { id, status: 'completed' } }); } }, 50); return undefined; }
  item('webSearch', { query: '' }, 'item/started');
  item('webSearch', { query: 'weather in Paris' });
  ev('item/agentMessage/delta', { turnId: id, itemId: 'a', delta: `${model} answers` });
  ev('turn/completed', { turn: { id, status: 'completed' } });
  return undefined;
}
