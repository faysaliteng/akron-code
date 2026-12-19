'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46g: the saved usage history. Records are written per finished turn, sub-agent run and
// automation run to <AUTOBOT_HOME>/usage/YYYY-MM.jsonl (12 months kept), added up by day,
// project, model, sub-agent and MCP server, and shown in Settings → Usage history.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-usage-'));
process.env.AUTOBOT_HOME = HOME; // never ~/.autobot
const uh = require('../electron/usage-history');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const esm = (...p) => import(path.join(__dirname, '..', ...p));
const usageDir = path.join(HOME, 'usage');
const reset = () => fs.rmSync(usageDir, { recursive: true, force: true });

test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));

test('the history lives under AUTOBOT_HOME/usage, one file per local month', () => {
  assert.strictEqual(uh.dir(), usageDir);
  assert.strictEqual(uh.monthKey(new Date(2026, 0, 31, 23, 59).getTime()), '2026-01');
  assert.strictEqual(uh.monthKey(new Date(2026, 11, 1, 0, 0).getTime()), '2026-12');
  assert.strictEqual(uh.dayKey(new Date(2026, 11, 5, 8).getTime()), '2026-12-05');
});

test('providers are saved without the account; MCP servers and skills are read from tool names', () => {
  assert.strictEqual(uh.providerName('claude:me@example.com'), 'claude');
  assert.strictEqual(uh.providerName('oauth|cursor:user'), 'cursor');
  assert.strictEqual(uh.providerName('https://api.deepseek.com/v1'), 'deepseek');
  assert.strictEqual(uh.providerName('http://localhost:11434/v1'), 'local');
  assert.strictEqual(uh.providerName('me@example.com'), '');
  assert.strictEqual(uh.mcpServerOf('mcp__github__create_issue'), 'github');
  assert.strictEqual(uh.mcpServerOf('mcp__my_server__do_it'), 'my_server');
  assert.strictEqual(uh.mcpServerOf('mcp__skills__load_skill'), '');
  assert.strictEqual(uh.mcpServerOf('Bash'), '');
  assert.strictEqual(uh.skillOf('Skill', { skill: 'pdf' }), 'pdf');
  assert.strictEqual(uh.skillOf('load_skill', { name: 'docx' }), 'docx');
  assert.strictEqual(uh.skillOf('Read', { name: 'x' }), '');
});

test('MCP rows use the name the user knows: a connected server id maps to its name (46g on 1.7.54)', () => {
  const names = new Map([['stub_46g', 'stub-46g'], ['blank', '  ']]);
  const look = (id) => names.get(id);
  assert.strictEqual(uh.serverName('stub_46g', look), 'stub-46g');
  assert.strictEqual(uh.serverName('github', look), 'github'); // not connected now: the id stays
  assert.strictEqual(uh.serverName('blank', look), 'blank');
  assert.strictEqual(uh.serverName('', look), '');
  assert.strictEqual(uh.serverName('x', () => { throw new Error('no client'); }), 'x');
  // With a real client: a server connected as "stub-46g" is recorded under that name.
  const { MCPClient } = require('../electron/mcp');
  const c = new MCPClient();
  c.servers.set('stub_46g', { name: 'stub-46g' });
  assert.strictEqual(uh.serverName('stub_46g'), 'stub-46g');
  c.servers.clear();
});

test('fromUsage: per-model rows when the turn used several models, with an estimated cost', () => {
  const u = uh.fromUsage({
    total_tokens: 1500, prompt_tokens: 999, completion_tokens: 1,
    byModel: {
      a: { model: 'claude-sonnet-4-6', provider: 'claude:me@example.com', prompt: 1000, completion: 200, total: 1200, cacheRead: 400, cacheWrite: 0 },
      b: { model: 'deepseek-chat', provider: 'https://api.deepseek.com', prompt: 250, completion: 50, total: 300 },
    },
  }, 'fallback');
  assert.strictEqual(u.model, 'claude-sonnet-4-6');
  assert.strictEqual(u.provider, 'claude');
  assert.strictEqual(u.total, 1500);
  assert.strictEqual(u.input, 1250);
  assert.strictEqual(u.output, 250);
  assert.strictEqual(u.cacheRead, 400);
  assert.strictEqual(u.byModel.length, 2);
  assert.ok(u.cost > 0);
  const single = uh.fromUsage({ prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, provider: 'http://127.0.0.1:11434/v1' }, 'llama3.1');
  assert.deepStrictEqual([single.model, single.provider, single.total, single.cost, single.byModel], ['llama3.1', 'local', 120, 0, undefined]);
});

test('tap: one record for the turn and one per sub-agent, with MCP calls (deduped) and the skill used', async () => {
  reset();
  const at = Date.now(); // a past month could be pruned the moment it is written
  const t = uh.tap({ convId: 'c1', kind: 'turn' });
  t.see({ type: 'cwd', dir: '/work/shop' });
  t.see({ type: 'usage', live: true, usage: { total_tokens: 999999 } }); // a running count is never saved
  t.see({ type: 'usage', usage: { total_tokens: 100, prompt_tokens: 80, completion_tokens: 20 }, model: 'gpt-5' });
  t.see({ type: 'tool', id: 't1', name: 'mcp__github__list_issues', args: {} });
  t.see({ type: 'tool', id: 't1', name: 'mcp__github__list_issues', args: { repo: 'x' } }); // the same call again, with args
  t.see({ type: 'tool', id: 't2', name: 'mcp__github__create_issue', args: {} });
  t.see({ type: 'tool', id: 't3', name: 'Skill', args: { skill: 'pdf' } });
  t.see({ type: 'tool', id: 's1', name: 'mcp__linear__search', subagent: 'Explore' });
  t.see({ type: 'usage', subagent: 'Explore', usage: { total_tokens: 40, prompt_tokens: 30, completion_tokens: 10, provider: 'claude:me@example.com' }, model: 'claude-haiku-4-5' });
  t.see({ type: 'usage', subrun: true, usage: { total_tokens: 5000 } }); // a swarm's running sum
  t.see({ type: 'swarm', phase: 'agent-usage', id: 'w1', tokens: 70, prompt: 50, completion: 20, costUsd: 0.01, model: 'kimi-k2', provider: 'kimi' });
  t.see({ type: 'delta', subagent: 'tester', agentId: 'w1', text: 'hi' });
  t.see({ type: 'done', usage: { total_tokens: 130, prompt_tokens: 100, completion_tokens: 30 } });
  const recs = t.finish({ cwd: '/work/shop', at });
  assert.deepStrictEqual(t.finish({ cwd: '/x' }), [], 'finishing twice writes nothing more');
  assert.strictEqual(recs.length, 3);
  const [main, sub, worker] = recs;
  assert.deepStrictEqual([main.kind, main.conv, main.project, main.total, main.input, main.output], ['turn', 'c1', '/work/shop', 130, 100, 30]);
  assert.deepStrictEqual(main.mcp, { github: 2 });
  assert.strictEqual(main.skill, 'pdf');
  assert.deepStrictEqual([sub.kind, sub.subagent, sub.model, sub.provider, sub.total], ['subagent', 'Explore', 'claude-haiku-4-5', 'claude', 40]);
  assert.deepStrictEqual(sub.mcp, { linear: 1 });
  assert.deepStrictEqual([worker.subagent, worker.total, worker.cost], ['tester', 70, 0.01]);
  assert.ok(!JSON.stringify(recs).includes('@'), 'no account names are saved');
  await uh.flush();
  const file = path.join(usageDir, `${uh.monthKey(at)}.jsonl`);
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(lines.length, 3);
  assert.strictEqual(lines[0].kind, 'turn');
});

test('tap: a run with no tokens writes nothing; an automation run is kind automation with its name', async () => {
  reset();
  const none = uh.tap({ convId: 'c0' });
  none.see({ type: 'usage', usage: { total_tokens: 0 } });
  assert.deepStrictEqual(none.finish({ cwd: '/p' }), []);
  const a = uh.tap({ convId: 'sched_1', kind: 'automation', automation: 'Nightly triage' });
  a.see({ type: 'done', usage: { total_tokens: 55, prompt_tokens: 50, completion_tokens: 5, model: 'deepseek-chat' } });
  const d = new Date(); const lastMonth = new Date(d.getFullYear(), d.getMonth() - 1, 3, 12).getTime();
  const [rec] = a.finish({ cwd: '/p', at: lastMonth });
  assert.deepStrictEqual([rec.kind, rec.automation, rec.model, rec.total], ['automation', 'Nightly triage', 'deepseek-chat', 55]);
  await uh.flush();
  assert.deepStrictEqual(fs.readdirSync(usageDir), [`${uh.monthKey(lastMonth)}.jsonl`], 'the record went to its own month');
});

test('only the newest 12 months are kept', async () => {
  reset();
  fs.mkdirSync(usageDir, { recursive: true });
  for (const k of ['2025-01', '2025-12', '2026-01', '2026-12']) fs.writeFileSync(path.join(usageDir, `${k}.jsonl`), '{}\n');
  fs.writeFileSync(path.join(usageDir, 'notes.txt'), 'not a month');
  const removed = await uh.prune(new Date(2026, 11, 5).getTime());
  assert.deepStrictEqual(removed.sort(), ['2025-01.jsonl', '2025-12.jsonl']);
  assert.deepStrictEqual(fs.readdirSync(usageDir).sort(), ['2026-01.jsonl', '2026-12.jsonl', 'notes.txt']);
  assert.strictEqual(uh.KEEP_MONTHS, 12);
});

test('summarize: totals, every day of the range (empty days at zero), and each group', () => {
  const from = new Date(2026, 11, 1).getTime();
  const to = new Date(2026, 11, 3, 23).getTime();
  const recs = [
    { t: new Date(2026, 11, 1, 9).getTime(), kind: 'turn', project: '/w/shop', model: 'gpt-5', provider: 'chatgpt', total: 100, input: 80, output: 20, cost: 0.5, mcp: { github: 2 } },
    { t: new Date(2026, 11, 1, 10).getTime(), kind: 'subagent', subagent: 'Explore', project: '/w/shop', model: 'claude-haiku-4-5', provider: 'claude', total: 40, input: 30, output: 10, cost: 0.1, mcp: { github: 1, linear: 1 } },
    { t: new Date(2026, 11, 3, 9).getTime(), kind: 'automation', automation: 'Nightly', project: '', model: 'x', provider: '', total: 60, input: 50, output: 10, cost: null,
      byModel: [{ model: 'gpt-5', provider: 'chatgpt', total: 50, input: 40, output: 10, cost: 0.2 }, { model: 'qwen', provider: 'local', total: 10, input: 10, output: 0, cost: 0 }] },
  ];
  const s = uh.summarize(recs, { from, to });
  assert.deepStrictEqual([s.totals.tokens, s.totals.runs, s.totals.turns, s.totals.subagentRuns, s.totals.automationRuns], [200, 3, 1, 1, 1]);
  assert.strictEqual(s.totals.costKnown, false, 'one run had no known cost');
  assert.strictEqual(s.totals.cost, 0.6);
  assert.deepStrictEqual(s.groups.day.map((d) => [d.key, d.tokens]), [['2026-12-01', 140], ['2026-12-02', 0], ['2026-12-03', 60]]);
  assert.deepStrictEqual(s.groups.project.map((p) => [p.key, p.name, p.tokens, p.runs]), [['/w/shop', 'shop', 140, 2], ['(no folder)', 'No project folder', 60, 1]]);
  const gpt = s.groups.model.find((m) => m.model === 'gpt-5');
  assert.deepStrictEqual([gpt.tokens, gpt.runs, gpt.cost], [150, 2, 0.7], 'a multi-model run counts per model');
  assert.ok(s.groups.model.some((m) => m.model === 'qwen' && m.provider === 'local'));
  assert.ok(!s.groups.model.some((m) => m.model === 'x'), 'the per-model rows replace the run\'s top model');
  assert.deepStrictEqual(s.groups.subagent.map((r) => [r.key, r.tokens]), [['Explore', 40]]);
  assert.deepStrictEqual(s.groups.mcp.map((r) => [r.key, r.calls, r.runs, r.tokens]), [['github', 3, 2, 140], ['linear', 1, 1, 40]]);
  const only = uh.summarize(recs, { from, to, groupBy: 'model' });
  assert.deepStrictEqual(Object.keys(only.groups), ['model']);
});

// Hand round 46g (5 Dec): an Antigravity automation loaded a skill through Akron's tool server and
// the record had neither the skill nor the server: Antigravity reports MCP calls as call_mcp_tool
// { ServerName, ToolName, Arguments }, and Codex exec dropped the server from mcp_tool_call.
test('MCP calls are counted however the CLI reports them (Antigravity, Codex exec, Claude)', async () => {
  assert.deepStrictEqual(uh.normalizeTool('call_mcp_tool', { ServerName: 'akron', ToolName: 'Skill', Arguments: { name: 'r5-hello' } }), { name: 'mcp__akron__Skill', args: { name: 'r5-hello' } });
  assert.deepStrictEqual(uh.normalizeTool('mcp_tool_call', { server: 'github', tool: 'create_issue', arguments: { t: 1 } }), { name: 'mcp__github__create_issue', args: { t: 1 } });
  assert.deepStrictEqual(uh.normalizeTool('call_mcp_tool', {}), { name: 'call_mcp_tool', args: {} }, 'no server named: left alone');
  assert.strictEqual(uh.skillOf('mcp__akron__Skill', { name: 'pdf' }), 'pdf', "Akron's Skill tool through the bridge is a skill load");
  reset();
  const tap = uh.tap({ convId: 'agy1', kind: 'automation', automation: 'Nightly' });
  tap.see({ type: 'tool', id: 'agy:4', name: 'call_mcp_tool', args: { ServerName: 'akron', ToolName: 'Skill', Arguments: { cwd: '/w', name: 'r5-hello' } } });
  tap.see({ type: 'tool', id: 'agy:4', name: 'call_mcp_tool', args: { ServerName: 'akron', ToolName: 'Skill', Arguments: { cwd: '/w', name: 'r5-hello' } } });
  tap.see({ type: 'tool', id: 'agy:6', name: 'call_mcp_tool', args: { ServerName: 'akron', ToolName: 'memory_list', Arguments: {} } });
  tap.see({ type: 'tool', id: 'cx1', name: 'mcp__linear__list_issues', args: {} });
  tap.see({ type: 'done', usage: { prompt_tokens: 90, completion_tokens: 10, total_tokens: 100, model: 'gemini-4-neon-high', provider: 'antigravity' } });
  const [rec] = tap.finish({ cwd: '/w' });
  assert.deepStrictEqual(rec.mcp, { akron: 2, linear: 1 }, 'the repeated announcement of agy:4 counts once');
  assert.strictEqual(rec.skill, 'r5-hello');
  const runner = read('electron', 'cli-runner.js');
  assert.match(runner, /it\.server && it\.tool \? `mcp__\$\{it\.server\}__\$\{it\.tool\}`/, 'Codex exec keeps the server in the tool name');
  await uh.flush();
  reset();
});

// Hand round 46g (5 Dec): the item asks for usage by skill too; records kept `skill` but the
// page had no skill breakdown, so a skill's tokens could not be seen anywhere.
test('summarize: usage by skill (runs that loaded the skill and their tokens)', () => {
  const from = new Date(2026, 11, 1).getTime();
  const to = new Date(2026, 11, 2, 23).getTime();
  const at = (h) => new Date(2026, 11, 1, h).getTime();
  const recs = [
    { t: at(9), kind: 'turn', model: 'm', total: 100, input: 90, output: 10, cost: 0.1, skill: 'pdf' },
    { t: at(10), kind: 'subagent', subagent: 'Explore', model: 'm', total: 30, input: 25, output: 5, cost: 0.03, skill: 'pdf' },
    { t: at(11), kind: 'automation', automation: 'Nightly', model: 'm', total: 50, input: 45, output: 5, cost: null, skill: 'docx' },
    { t: at(12), kind: 'turn', model: 'm', total: 70, input: 60, output: 10, cost: 0.07 },
  ];
  const s = uh.summarize(recs, { from, to });
  assert.ok(uh.GROUPS.includes('skill'));
  assert.deepStrictEqual(s.groups.skill.map((r) => [r.key, r.runs, r.tokens, r.cost, r.costKnown]), [['pdf', 2, 130, 0.13, true], ['docx', 1, 50, 0, false]]);
  assert.strictEqual(s.totals.tokens, 250, 'a run without a skill still counts in the totals');
  assert.deepStrictEqual(Object.keys(uh.summarize(recs, { from, to, groupBy: ['skill'] }).groups), ['skill']);
});

test('query reads only the asked range across monthly files and skips a broken line', async () => {
  reset();
  const now = Date.now();
  const day = 86400000;
  uh.append([
    { t: now - 3 * day, kind: 'turn', project: '/a', model: 'm', total: 10 },
    { t: now - 1 * day, kind: 'turn', project: '/a', model: 'm', total: 20 },
    { t: now - 60 * day, kind: 'turn', project: '/a', model: 'm', total: 999 },
  ]);
  await uh.flush();
  fs.appendFileSync(path.join(usageDir, `${uh.monthKey(now)}.jsonl`), '{"t": 17');
  const from = now - 5 * day;
  const r = await uh.query({ from, to: now, groupBy: ['day', 'project'] });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.totals.tokens, 30);
  assert.strictEqual(r.groups.day.length, 6);
  assert.strictEqual(r.groups.day[r.groups.day.length - 1].key, uh.dayKey(now));
  assert.deepStrictEqual(r.groups.project.map((p) => p.tokens), [30]);
  reset();
  const empty = await uh.query({ from: now - 7 * day });
  assert.deepStrictEqual([empty.ok, empty.totals.runs], [true, 0]);
});

test('page helpers: ranges, number format, bar scale and the empty state', async () => {
  const h = await esm('src', 'utils', 'usageHistory.js');
  const now = new Date(2026, 11, 5, 15, 30).getTime();
  assert.deepStrictEqual(h.RANGES.map((r) => r.id), ['7d', '30d', 'month']);
  assert.strictEqual(h.rangeFor('7d', now).from, new Date(2026, 10, 29).getTime());
  assert.strictEqual(h.rangeFor('30d', now).from, new Date(2026, 10, 6).getTime());
  assert.strictEqual(h.rangeFor('month', now).from, new Date(2026, 11, 1).getTime());
  assert.strictEqual(h.rangeFor('month', now).to, now);
  assert.deepStrictEqual([h.fmtTokens(950), h.fmtTokens(1500), h.fmtTokens(2_500_000)], ['950', '1.5k', '2.5M']);
  assert.deepStrictEqual(h.barScale([{ tokens: 0 }, { tokens: 50 }, { tokens: 100 }]), [0, 0.5, 1]);
  assert.deepStrictEqual(h.barScale([{ tokens: 0 }]), [0]);
  assert.strictEqual(h.isEmptyHistory({ totals: { runs: 0 } }), true);
  assert.strictEqual(h.isEmptyHistory({ totals: { runs: 2 } }), false);
});

test('wiring: chat turns and automations feed the history; IPC, preload and the Settings page reach it', () => {
  const main = read('electron', 'main.js');
  assert.ok(main.split('\n').length < 1600, 'main.js stays under its line cap');
  assert.match(main, /const usageTap = require\('\.\/usage-history'\)\.tap\(\{ convId, kind: 'turn' \}\);/);
  assert.match(main, /slog\.append\(evt\); usageTap\.see\(evt\);/);
  assert.match(main, /slog\.close\(\); usageTap\.finish\(\{ cwd: runCwd \}\);/);
  assert.match(main, /entry\.usageTap && entry\.usageTap\.finish\(\);[^\n]*require\('\.\/usage-history'\)\.flushSync\(\)/);
  const rt = read('electron', 'ipc', 'ipc-runtimes.js');
  assert.match(rt, /require\('\.\.\/usage-history'\)\.tap\(\{ convId, kind: 'automation'/);
  assert.match(rt, /recordScheduledEvent\(evt, trace\);\n\s+usageTap\.see\(evt\);/);
  assert.match(rt, /usageTap\.finish\(\{ cwd: taskCwd \}\);/);
  const ipc = read('electron', 'ipc', 'ipc-storage.js');
  assert.match(ipc, /ipcMain\.handle\('autobot:usageHistory'/);
  assert.match(ipc, /usageHistory\.query\(\{ from: o\.from, to: o\.to, groupBy: o\.groupBy \}\)/);
  assert.match(ipc, /app\.on\('will-quit', \(\) => usageHistory\.flushSync\(\)\)/);
  assert.match(read('electron', 'preload.js'), /usageHistory: \(q\) => ipcRenderer\.invoke\('autobot:usageHistory', q\),/);
  const app = read('src', 'App.jsx');
  assert.ok(app.split('\n').length < 3500, 'App.jsx stays under its line cap');
  assert.match(app, /\{ id: 'usage', group: 'models', label: 'Usage history', icon: 'Chart'/);
  const body = read('src', 'components', 'settings', 'SettingsModalBody.jsx');
  assert.match(body, /import \{ UsageHistorySection \} from '\.\/UsageHistorySection\.jsx';/);
  assert.match(body, /\{section === 'usage' && <UsageHistorySection \/>\}/);
  const page = read('src', 'components', 'settings', 'UsageHistorySection.jsx');
  assert.match(page, /api\(\)\.usageHistory\(\{ \.\.\.rangeFor\(id\), groupBy: \['day', 'project', 'model', 'subagent', 'skill', 'mcp'\] \}\)/);
  for (const t of ['By project', 'By model', 'By sub-agent', 'By skill', 'By MCP server']) assert.ok(page.includes(`title="${t}"`), t);
  assert.match(page, /rows=\{skills\} first="Skill" empty="No skill was used in this range\."/);
  assert.match(page, /data-testid="usage-history-empty"/);
  assert.match(page, /<svg className="uh-bars"/);
  assert.match(page, /import '\.\.\/\.\.\/styles\/usage-history\.css';/);
  assert.ok(!/from 'recharts'|from 'chart\.js'|from 'd3/.test(page), 'no chart library');
});

test('IPC: the handler answers a range query from the saved files', async () => {
  reset();
  uh.append({ t: Date.now() - 60000, kind: 'turn', project: '/w/app', model: 'gpt-5', total: 42 });
  const handlers = {};
  require('../electron/ipc/ipc-storage')({
    app: { getPath: () => HOME, whenReady: () => new Promise(() => {}), on() {} },
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, shell: {}, session: {},
  });
  const r = await handlers['autobot:usageHistory'](null, { from: Date.now() - 86400000, to: Date.now(), groupBy: ['project'] });
  assert.deepStrictEqual([r.ok, r.totals.tokens, r.groups.project[0].name], [true, 42, 'app']);
  const bad = await handlers['autobot:usageHistory'](null, 'nonsense');
  assert.strictEqual(bad.ok, true, 'a malformed query falls back to the last 30 days');
});

// Code review of 46g (5 Dec, 1.7.52): a turn that loaded two skills kept only the first in its record,
// so the second skill's runs and tokens were missing from "By skill".
test('every skill a run loads is counted in By skill, old one-skill records still count', async () => {
  reset();
  const tap = uh.tap({ convId: 'two-skills', kind: 'turn' });
  tap.see({ type: 'tool', id: 'k1', name: 'Skill', args: { skill: 'pdf' } });
  tap.see({ type: 'tool', id: 'k1', name: 'Skill', args: { skill: 'pdf' } });
  tap.see({ type: 'tool', id: 'k2', name: 'mcp__akron__Skill', args: { name: 'docx' } });
  tap.see({ type: 'tool', id: 'k3', name: 'Skill', args: { skill: 'pdf' } });
  tap.see({ type: 'tool', id: 'k4', name: 'Skill', args: { skill: 'xlsx' }, subagent: 'Helper' }); // a sub-agent with no token report of its own
  tap.see({ type: 'done', usage: { prompt_tokens: 90, completion_tokens: 10, total_tokens: 100 } });
  const [rec] = tap.finish({ cwd: '/w' });
  assert.strictEqual(rec.skill, 'pdf', 'the first skill stays in `skill` for older readers');
  assert.deepStrictEqual(rec.skills, ['pdf', 'docx', 'xlsx']);
  assert.deepStrictEqual(rec.mcp, { akron: 1 });
  assert.deepStrictEqual(uh.skillsOf({ skill: 'old' }), ['old']);
  assert.deepStrictEqual(uh.skillsOf({}), []);
  const from = Date.now() - 1000;
  const s = uh.summarize([rec, { t: Date.now(), kind: 'turn', model: 'm', total: 50, input: 40, output: 10, cost: 0.05, skill: 'pdf' }], { from, to: Date.now() + 1000, groupBy: ['skill'] });
  assert.deepStrictEqual(s.groups.skill.map((r) => [r.key, r.runs, r.tokens]), [['pdf', 2, 150], ['docx', 1, 100], ['xlsx', 1, 100]]);
  await uh.flush();
  reset();
});

test('fromUsage: a cost the CLI reported (OpenCode) wins over the estimate, 0 included', () => {
  const u = uh.fromUsage({ byModel: { a: { model: 'mock-frontier', provider: 'opencode', prompt: 10707000, completion: 50000, total: 10757000, costUsd: 0, costReported: true } } }, 'fallback');
  assert.strictEqual(u.cost, 0);
  const p = uh.fromUsage({ byModel: { a: { model: 'mock-frontier', provider: 'opencode', prompt: 100, completion: 10, total: 110, costUsd: 0.1234567, costReported: true } } }, 'fallback');
  assert.strictEqual(p.cost, 0.123457);
});
