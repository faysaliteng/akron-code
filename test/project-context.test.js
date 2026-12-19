'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 29 (study 02 §9.6): a per-project memory store, one writer for preferences.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const pc = require('../electron/project-context');

const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pctx-'));
test.after(() => fs.rmSync(proj, { recursive: true, force: true }));

test('no store yet: a one-line rule only; with a store: rule, preferences, the end of notes, docs listed', () => {
  assert.match(pc.loadProjectContext(proj), /^Standing preferences for this project go in \.akron\/context\/preferences\.md: only you \(the main agent\) write it, short and factual, and before saving one ask the user whether it applies just this time or always\. Team workers never save preferences\.$/);
  const dir = pc.contextDir(proj);
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'preferences.md'), '- Use tabs, not spaces.\n- British spelling in the UI.');
  fs.writeFileSync(path.join(dir, 'notes.md'), 'x'.repeat(5000) + '\nLATEST: the checkout page is half done.');
  fs.writeFileSync(path.join(dir, 'docs', 'architecture.md'), '# arch');
  const t = pc.loadProjectContext(proj);
  assert.match(t, /preferences\.md:\n- Use tabs, not spaces\.\n- British spelling in the UI\./);
  assert.match(t, /notes\.md \(latest part\):\n…x+\nLATEST: the checkout page is half done\./);
  assert.ok(t.length < 3000 + 1200, 'notes keep only their end');
  assert.match(t, /docs\/: architecture\.md \(read one when it matters\)/);
});

test('paths: the store, its preferences file, and which tools edit', () => {
  assert.equal(pc.isPreferencesPath('.akron/context/preferences.md', proj), true);
  assert.equal(pc.isPreferencesPath(path.join(proj, '.akron', 'context', 'preferences.md'), proj), true);
  assert.equal(pc.isPreferencesPath('src/preferences.md', proj), false);
  assert.equal(pc.isContextPath('.akron/context/notes.md', proj), true);
  assert.equal(pc.editedPath('Write', { file_path: 'a.md' }), 'a.md');
  assert.equal(pc.editedPath('Read', { file_path: 'a.md' }), '');
});

async function withServer(fn) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push(JSON.parse(body || '{}'));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}/v1`, seen); } finally { try { srv.closeAllConnections(); } catch (_) {} await new Promise((r) => srv.close(r)); }
}

test('a real run: the main agent gets the project\'s preferences; a team worker does not', async () => {
  const { runAgent } = require('../electron/llm');
  await withServer(async (baseURL, seen) => {
    const provider = { baseURL, apiKey: 'k', model: 'llama3.1', contextWindow: 128000, routingMode: 'direct', supportsTools: false };
    await runAgent({ provider, messages: [{ role: 'user', content: 'Explain how the build step of this project works.' }], cwd: proj, maxSteps: 1, useMemory: false, emit: () => {} });
    const sys = String(seen[0].messages[0].content);
    assert.match(sys, /<project_context>[\s\S]*- Use tabs, not spaces\.[\s\S]*<\/project_context>/);
    seen.length = 0;
    await runAgent({ provider, messages: [{ role: 'user', content: 'do the subtask' }], cwd: proj, maxSteps: 1, useMemory: false, workerTurn: true, emit: () => {} });
    assert.ok(!/<project_context>/.test(String(seen[0].messages[0].content)), 'a team worker gets no project memory to write to');
  });
});

test('wired: a worker cannot write preferences; a change shows "Memory updated"', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /if \(ep && pc\.isPreferencesPath\(ep, currentCwd\)\) return \{ blocked: true, reason: 'Team workers never save preferences\./);
  assert.match(src, /emit\(\{ type: 'notice', text: `Memory updated: \$\{path\.basename\(ep\)\} \(\.akron\/context, this project\)`/);
  assert.match(src, /if \(!opts\.workerTurn\) \{\n\s+try \{\n\s+const pc = require\('\.\/project-context'\)\.loadProjectContext\(currentCwd\);/);
});
