#!/usr/bin/env node
// A stand-in MCP server for evals/real/overhead.mjs. It advertises the tool
// list in the JSON file given as its argument (names, descriptions and input
// schemas copied from another tool's MCP server) so that Claude Code puts the
// same tool definitions into its prompt. Calls answer "ok"; nothing else runs.
//
//   node evals/real/mcp-stub.mjs <tools.json>
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export function normalizeTools(list) {
  return (Array.isArray(list) ? list : []).map((t) => ({
    name: t.name,
    description: t.description || '',
    inputSchema: t.inputSchema || t.input_schema || { type: 'object', properties: {} },
  }));
}

export function answer(msg, tools) {
  if (!msg || msg.id === undefined || msg.id === null) return null; // notification
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize':
      return ok({ protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'overhead-stub', version: '1.0.0' } });
    case 'tools/list': return ok({ tools });
    case 'tools/call': return ok({ content: [{ type: 'text', text: 'ok' }] });
    case 'ping': return ok({});
    default: return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found' } };
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const tools = normalizeTools(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')));
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch (_) { return; }
    const out = answer(msg, tools);
    if (out) process.stdout.write(JSON.stringify(out) + '\n');
  });
}
