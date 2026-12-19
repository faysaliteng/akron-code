'use strict';
// Item 46g (Usage history breakdown): scripted rounds. Run events go through the real usage tap
// (electron/usage-history.js, the same tap main.js runs per turn), are written to the sealed
// AUTOBOT_HOME/usage/*.jsonl, read back through the real 'autobot:usageHistory' handler
// (electron/ipc/ipc-storage.js on a fake ipcMain), and shown by src/components/settings/UsageHistorySection.jsx.
// Usage: node scripts/dev/scripted-rounds/rounds-46g.js [out.md-rows]
const H = require('./harness');
const fs = require('fs');
const path = require('path');

const { assert } = H;
const uh = require('../../../electron/usage-history');
const ipc = H.fakeIpc();
const noop = () => {};
require('../../../electron/ipc/ipc-storage')({ ipcMain: ipc, app: { on: noop, whenReady: () => new Promise(noop), getPath: () => H.tmpDir('akron-46g-ud-') }, shell: {}, session: {} });
global.window = { autobot: { usageHistory: (q) => ipc.invoke('autobot:usageHistory', q) } };
const { UsageHistorySection } = H.load('src/components/settings/UsageHistorySection.jsx');

const reset = () => fs.rmSync(uh.dir(), { recursive: true, force: true });
const usage = (i, o, model = 'claude-sonnet-4-5') => ({ prompt_tokens: i, completion_tokens: o, total_tokens: i + o, model });
const rows = (v, label) => {
  const html = v.html;
  const start = html.indexOf(`aria-label="${label}"`);
  if (start < 0) return [];
  const tail = html.slice(start);
  const stop = tail.search(/<\/div><\/div><div class="uh-block">|<\/div><\/div><\/div>/);
  const body = stop > 0 ? tail.slice(0, stop + 6) : tail;
  return [...body.matchAll(/<div class="uh-tr" role="row">(.*?)<\/div>/g)].map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim());
};

async function show() {
  const v = H.mount(UsageHistorySection, {}); await v.settle();
  return v;
}

const R = [];
const add = (name, run) => R.push({ name, run });

add('One turn: 2 skills, 3 MCP calls on 2 servers (one CLI double-announce), a sub-agent with its own MCP call', async () => {
  reset();
  const t = uh.tap({ convId: 'c1' });
  t.see({ type: 'cwd', dir: '/tmp/proj-a' });
  t.see({ type: 'tool', id: 'a', name: 'Skill', args: { skill: 'pdf' } });
  t.see({ type: 'tool', id: 'b', name: 'load_skill', args: { name: 'docx' } });
  t.see({ type: 'tool', id: 'c', name: 'mcp__github__create_issue', args: {} });
  t.see({ type: 'tool', id: 'c', name: 'mcp__github__create_issue', args: {} });
  t.see({ type: 'tool', id: 'd', name: 'mcp__github__list_prs', args: {} });
  t.see({ type: 'tool', id: 'e', name: 'mcp__linear__search', args: {} });
  t.see({ type: 'tool', id: 'f', subagent: 'reviewer', name: 'mcp__linear__get', args: {} });
  t.see({ type: 'usage', subagent: 'reviewer', usage: usage(300, 50, 'claude-haiku-4-5') });
  t.see({ type: 'usage', usage: usage(1000, 200) });
  const recs = t.finish({});
  assert.strictEqual(recs.length, 2);
  const v = await show();
  assert.deepStrictEqual(rows(v, 'Usage by skill').map((r) => r.split(' ')[0]).sort(), ['docx', 'pdf']);
  const mcp = rows(v, 'Usage by MCP server');
  // linear: 1 call by the turn + 1 by the sub-agent (on the sub-agent's own record) = 2 calls, 2 runs, 1.2k + 350.
  // Equal calls sort by tokens, so linear comes first.
  assert.match(mcp[0], /^linear 2 2 1\.6k/, mcp.join(' / ')); assert.match(mcp[1], /^github 2 1 1\.2k/, mcp.join(' / '));
  assert.match(rows(v, 'Usage by sub-agent')[0], /^reviewer 1 350/);
  assert.match(v.text(), /1 turn · 1 sub-agent run · 0 automation runs/);
  v.unmount(); return 'skills pdf+docx; github 2 calls (double announce counted once); linear 2 calls over turn + sub-agent; reviewer 350';
});
add('Antigravity call_mcp_tool and Codex mcp_tool_call counted under their servers; Skill via MCP counted; unicode skill', async () => {
  reset();
  const t = uh.tap({ convId: 'c2' });
  t.see({ type: 'tool', id: '1', name: 'call_mcp_tool', args: { ServerName: 'figma', ToolName: 'get_file', Arguments: {} } });
  t.see({ type: 'tool', id: '2', name: 'mcp_tool_call', args: { server: 'figma', tool: 'export' } });
  t.see({ type: 'tool', id: '3', name: 'mcp__akron__Skill', args: { skill: 'отчёт-📊' } });
  t.see({ type: 'tool', id: '4', name: 'mcp__skills__x', args: {} });
  t.see({ type: 'done', usage: usage(10, 5, 'gemini-3-pro') });
  t.finish({ cwd: '/tmp/проект' });
  const v = await show();
  assert.deepStrictEqual(rows(v, 'Usage by skill').map((r) => r.split(' ')[0]), ['отчёт-📊']);
  const m = rows(v, 'Usage by MCP server');
  assert.ok(m.some((r) => /^figma 2 1 15/.test(r)), m.join(' / '));
  assert.ok(!m.some((r) => /^skills /.test(r)), 'mcp__skills__ is not a server');
  assert.match(rows(v, 'Usage by project')[0], /^проект/);
  assert.match(v.text(), /No sub-agents ran in this range\./);
  v.unmount(); return 'figma 2 calls; akron counted as server; skill shown';
});
add('Empty and zero: no records → empty view; a 0-token turn is not saved; a corrupt line is skipped', async () => {
  reset();
  let v = await show(); assert.match(v.text(), /No usage saved for this range yet\./); v.unmount();
  const t0 = uh.tap({ convId: 'z' }); t0.see({ type: 'tool', id: 'q', name: 'mcp__x__y' }); assert.deepStrictEqual(t0.finish({}), []);
  const t = uh.tap({ convId: 'c3' }); t.see({ type: 'usage', usage: usage(7, 3) }); t.see({ type: 'tool', id: 'k', name: 'Skill', args: { skill: 'csv' } }); t.finish({});
  await uh.flush();
  const file = path.join(uh.dir(), `${uh.monthKey(Date.now())}.jsonl`);
  fs.appendFileSync(file, '{"t": 12, "half-writ\n');
  v = await show();
  assert.match(v.text(), /1 turn · 0 sub-agent runs/); assert.deepStrictEqual(rows(v, 'Usage by skill').map((r) => r.split(' ')[0]), ['csv']);
  assert.match(v.text(), /No MCP server was called in this range\./);
  v.unmount(); return 'empty view, 0-token skipped, bad line skipped';
});
add('Range buttons: a record from 20 days ago shows in 30 days, not 7 days; month view by its own rule', async () => {
  reset();
  const now = Date.now();
  const t = uh.tap({ convId: 'old' }); t.see({ type: 'usage', usage: usage(500, 0) }); t.see({ type: 'tool', id: 'o', name: 'Skill', args: { skill: 'old-skill' } }); t.finish({ at: now - 20 * 86400000 });
  const t2 = uh.tap({ convId: 'new' }); t2.see({ type: 'usage', usage: usage(50, 0) }); t2.see({ type: 'tool', id: 'n', name: 'mcp__srv__a' }); t2.finish({ at: now });
  const v = await show();
  assert.deepStrictEqual(rows(v, 'Usage by skill'), []); assert.match(v.text(), /^.*Tokens 50 /);
  await v.click('30 days');
  assert.deepStrictEqual(rows(v, 'Usage by skill').map((r) => r.split(' ')[0]), ['old-skill']);
  assert.match(v.text(), /Tokens 550 /); assert.match(rows(v, 'Usage by MCP server')[0], /^srv 1 1 50/);
  await v.click('This month');
  const inMonth = new Date(now - 20 * 86400000).getMonth() === new Date(now).getMonth();
  assert.match(v.text(), inMonth ? /Tokens 550 / : /Tokens 50 /);
  v.unmount(); return `7d 50, 30d 550, month ${inMonth ? 550 : 50}`;
});
add('Concurrent: 40 turns finishing at once, 30 MCP servers, 3 swarm agents; table cut at 25 rows, totals exact', async () => {
  reset();
  const taps = Array.from({ length: 40 }, (_, i) => {
    const t = uh.tap({ convId: `p${i}` });
    t.see({ type: 'tool', id: `m${i}`, name: `mcp__srv${i % 30}__call`, args: {} });
    t.see({ type: 'tool', id: `s${i}`, name: 'Skill', args: { skill: `skill-${i % 3}` } });
    t.see({ type: 'usage', usage: usage(100, 10) });
    return t;
  });
  const sw = uh.tap({ convId: 'swarm' });
  for (const id of ['1', '2', 'supervisor']) sw.see({ type: 'swarm', phase: 'agent-usage', id, tokens: 1000, prompt: 900, completion: 100, model: 'gpt-5', provider: 'openai:me@example.com' });
  sw.see({ type: 'tool', id: 'x', agentId: '1', subagent: 'planner', name: 'mcp__srv0__call' });
  sw.see({ type: 'usage', subagent: 'planner', agentId: '1', usage: usage(1, 1) });
  await Promise.all([...taps, sw].map((t) => Promise.resolve().then(() => t.finish({}))));
  const v = await show();
  assert.match(v.text(), /Tokens 7,400 /); assert.match(v.text(), /40 turns · 3 sub-agent runs/);
  const m = rows(v, 'Usage by MCP server');
  assert.strictEqual(m.length, 25, 'cut at 25 rows');
  assert.match(m[0], /^srv0 3 3/);
  assert.deepStrictEqual(rows(v, 'Usage by skill').map((r) => r.split(' ').slice(0, 2).join(' ')).sort(), ['skill-0 14', 'skill-1 13', 'skill-2 13']);
  assert.ok(rows(v, 'Usage by sub-agent').some((r) => /^Supervisor /.test(r)) && rows(v, 'Usage by sub-agent').some((r) => /^planner /.test(r)));
  const saved = fs.readFileSync(path.join(uh.dir(), `${uh.monthKey(Date.now())}.jsonl`), 'utf8');
  assert.ok(!saved.includes('me@example.com'), 'no account names saved');
  v.unmount(); return '7,400 tokens, 25 of 30 servers shown, no account name saved';
});

if (require.main === module) {
  H.runRounds('46g', R, process.argv[2]).then((r) => { reset(); process.exit(r.pass === r.total ? 0 : 1); });
}
module.exports = R;
