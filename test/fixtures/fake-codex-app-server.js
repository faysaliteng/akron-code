'use strict';
// A stand-in for `codex app-server` (JSON-RPC over stdio) used by test/codex-app-server.test.js.
const fs = require('fs');
const log = process.env.FAKE_CODEX_LOG;
let buf = '';
let threadSeq = 0;
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (log) fs.appendFileSync(log, JSON.stringify({ pid: process.pid, method: m.method, params: m.params }) + '\n');
    if (m.method === 'initialize') send({ id: m.id, result: { userAgent: 'fake' } });
    else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: `thr-${process.pid}-${++threadSeq}` }, model: m.params.model, sandbox: { type: 'workspaceWrite', writableRoots: ['/from-config'], networkAccess: true } } });
    else if (m.method === 'model/list') send({ id: m.id, result: { data: [{ id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6-Luna', hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }, { id: 'old-hidden', model: 'old-hidden', displayName: 'Old', hidden: true, isDefault: false }], nextCursor: null } });
    else if (m.method === 'thread/resume') send({ id: m.id, result: { thread: { id: m.params.threadId } } });
    else if (m.method === 'turn/start') {
      const t = m.params.threadId;
      send({ id: m.id, result: { turn: { id: 'turn-1', status: 'inProgress', items: [] } } });
      const said = m.params.input[0].text;
      // "DIE" in the message: the process is killed mid-turn, before turn/completed.
      if (/\bDIE\b/.test(said)) {
        send({ method: 'item/agentMessage/delta', params: { threadId: t, turnId: 'turn-1', itemId: 'm1', delta: 'Working on it' } });
        setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50);
        continue;
      }
      send({ method: 'item/started', params: { threadId: t, turnId: 'turn-1', item: { type: 'commandExecution', id: 'c1', command: 'ls' } } });
      send({ method: 'item/completed', params: { threadId: t, turnId: 'turn-1', item: { type: 'commandExecution', id: 'c1', command: 'ls', aggregatedOutput: 'a.txt', exitCode: 0 } } });
      send({ method: 'item/started', params: { threadId: t, turnId: 'turn-1', item: { type: 'fileChange', id: 'f1', changes: [{ path: 'a.txt', kind: { type: 'update' }, diff: '' }] } } });
      send({ method: 'item/completed', params: { threadId: t, turnId: 'turn-1', item: { type: 'fileChange', id: 'f1', status: 'completed', changes: [{ path: 'a.txt', kind: { type: 'update' }, diff: '' }] } } });
      send({ method: 'item/started', params: { threadId: t, turnId: 'turn-1', item: { type: 'mcpToolCall', id: 'exec-m1', server: 'akron', tool: 'ext_browser', arguments: { action: 'open_tab', url: 'https://docs.python.org' } } } });
      send({ method: 'item/completed', params: { threadId: t, turnId: 'turn-1', item: { type: 'mcpToolCall', id: 'exec-m1', server: 'akron', tool: 'ext_browser', result: { content: [{ type: 'text', text: 'Opened tab 7' }] } } } });
      send({ method: 'item/agentMessage/delta', params: { threadId: t, turnId: 'turn-1', itemId: 'm1', delta: 'Got: ' } });
      send({ method: 'item/agentMessage/delta', params: { threadId: t, turnId: 'turn-1', itemId: 'm1', delta: said.slice(-20) } });
      // "FILL" in the message: the thread now holds 750 of a 1,000-token window (plan item 45).
      const full = /FILL/.test(said);
      send({ method: 'thread/tokenUsage/updated', params: { threadId: t, turnId: 'turn-1', tokenUsage: { last: { inputTokens: full ? 700 : 100, cachedInputTokens: 80, outputTokens: full ? 50 : 7, totalTokens: full ? 750 : 107 }, total: {}, modelContextWindow: process.env.FAKE_CODEX_WINDOW ? Number(process.env.FAKE_CODEX_WINDOW) : null } } });
      send({ method: 'turn/completed', params: { threadId: t, turn: { id: 'turn-1', status: 'completed', items: [] } } });
    } else if (m.method === 'thread/compact/start') {
      const t = m.params.threadId;
      send({ id: m.id, result: {} });
      setTimeout(() => {
        send({ method: 'turn/started', params: { threadId: t, turn: { id: 'turn-c', status: 'inProgress', items: [] } } });
        send({ method: 'item/completed', params: { threadId: t, turnId: 'turn-c', item: { type: 'contextCompaction', id: 'cc1' } } });
        send({ method: 'thread/compacted', params: { threadId: t, turnId: 'turn-c' } });
        send({ method: 'turn/completed', params: { threadId: t, turn: { id: 'turn-c', status: 'completed', items: [] } } });
      }, 150);
    } else if (m.id != null) send({ id: m.id, result: {} });
  }
});
