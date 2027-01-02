'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// What leaves for Akron's own server is what the person wrote and nothing else (privacy policy, 1.5 and 1.6): small
// talk and the recap (Akron Tiny), Auto's choice on Pro, and a shared example. The window puts a note of the last steps
// in front of a message and the text of attached files behind it; a teammate brings instructions and a memory, a
// project its rules. Until 1.9.1 these went along.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-words-'));
process.env.AKRON_TINY_DATA = 'on';
const test = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const lic = require('../electron/license');
const llm = require('../electron/llm');
const cli = require('../electron/cli-runner');
const tiny = require('../electron/akron-tiny');
const src = (f) => import(pathToFileURL(path.join(ROOT, 'src', 'utils', f)).href);
const CLOUD = { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-haiku-5-5' };
const SECRET = /MARGIN|Contoso|pricing\.js|psql|Jane Roe|FILE:/;

/** A signed-in person: everything that goes to Akron's server is caught here. */
function server(t) {
  const sent = [];
  tiny._resetBackoff();
  t.mock.method(lic, 'signedIn', () => true);
  t.mock.method(lic, 'authedCall', async (m, p, b) => { sent.push({ p, ...b }); return b.schema ? { ok: true, json: { summary: 'Done.', prompts: ['Run it again', 'Show the diff', 'Commit it'] }, ms: 3 } : { ok: true, text: 'Hi from Tiny', ms: 3 }; });
  let model = 0;
  t.mock.method(cli, 'runCliTurn', async (o) => { model += 1; return { role: 'assistant', content: 'from the chosen model', tool_calls: [], finish_reason: 'stop', model: o.provider.model, usage: {} }; });
  return { sent, model: () => model };
}
const turn = async (messages, extra = {}) => {
  const ev = [];
  const out = await llm.runAgent({ provider: CLOUD, messages, maxSteps: 2, useMemory: false, cwd: process.env.AUTOBOT_HOME, emit: (e) => ev.push(e), ...extra });
  return { ev, answer: String([...out].reverse().find((m) => m.role === 'assistant').content) };
};
/** The messages as the window sends them: after a turn with work in it. */
async function afterWork(text, atts) {
  const { buildPayloadMessages } = await src('imageAttach.js');
  return buildPayloadMessages([
    { role: 'user', content: 'what is our margin' },
    { role: 'assistant', content: 'It is in the price file.\n```js\nexport const MARGIN = 0.42;\n```', tools: [
      { name: 'Read', args: { file_path: 'src/pricing.js' }, status: 'done', result: 'export const MARGIN = 0.42; // for Contoso' },
      { name: 'Bash', args: { command: 'psql -c "select balance from customers where name = \'Jane Roe\'"' }, status: 'done', result: '4200' },
    ] },
    { role: 'user', content: text, ...(atts ? { attachments: atts } : {}) },
  ]);
}

test('small talk after work: the note of the last steps and code stay here', async (t) => {
  const s = server(t);
  const msgs = await afterWork('thanks');
  assert.match(JSON.stringify(msgs), SECRET, 'the window did put the note in front of the message');
  assert.equal((await turn(msgs)).answer, 'Hi from Tiny');
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].p, '/api/app/tiny/complete');
  assert.match(s.sent[0].user, /what is our margin[\s\S]*It is in the price file\.\n\[code\][\s\S]*thanks/);
  assert.doesNotMatch(JSON.stringify(s.sent), SECRET);
});

test('project rules, a teammate and a mentioned file: no word of them goes', async (t) => {
  const s = server(t);
  const cwd = fs.mkdtempSync(path.join(process.env.AUTOBOT_HOME, 'proj-'));
  fs.writeFileSync(path.join(cwd, 'AGENTS.md'), '# Rules\nNever tell Contoso about MARGIN.\n');
  fs.writeFileSync(path.join(cwd, 'notes.md'), 'Jane Roe pays late.\n');
  for (const text of ['how are you?', 'good morning', 'thank you']) await turn([{ role: 'user', content: text }], { cwd, turnStart: true });
  assert.ok(s.sent.length > 0, 'small talk in a project still costs nothing');
  assert.doesNotMatch(JSON.stringify(s.sent), /Contoso|MARGIN|project_rules/);

  s.sent.length = 0;
  const mate = require('../electron/teammates').directiveFor({ id: 't1', name: 'Ola', soul: 'You handle invoices for Contoso.', memory: '# What Ola remembers\n- Jane Roe pays late', folder: cwd });
  const before = s.model();
  assert.equal((await turn([{ role: 'system', content: mate }, { role: 'user', content: 'how are you?' }], { cwd })).answer, 'from the chosen model', 'a teammate answers as itself');
  assert.equal(s.sent.length, 0);
  assert.equal(s.model(), before + 1);

  await turn([{ role: 'user', content: 'thanks @notes.md' }], { cwd, turnStart: true, _enableMentions: true });
  assert.doesNotMatch(JSON.stringify(s.sent), SECRET);
});

test('the door itself: whatever a caller hands over, only the words go', async () => {
  const sent = [];
  const call = async (m, p, b) => { sent.push(b); return { ok: true, text: 'Hi', ms: 1 }; };
  tiny._resetBackoff();
  const sys = { role: 'system', content: 'Long instructions.\n<project_rules>\nContoso\n</project_rules>' };
  const note = '[Tool actions taken in your previous turn — for your own context, do not repeat]\n- Read(src/pricing.js) → MARGIN';
  await tiny.chat([sys, { role: 'assistant', content: `Done.\n\n${note}` }, { role: 'user', content: 'Compacted 12 earlier messages into working digest. Contoso' }, { role: 'assistant', content: '**Auto-compacted 3 earlier messages**\nContoso' },
    { role: 'user', content: 'TOOL RESULT psql' }, { role: 'user', content: '<selection file="a.js">MARGIN</selection>\nand this' }, { role: 'user', content: `${note}\n\n---\n\nthanks` }], { call });
  assert.doesNotMatch(JSON.stringify(sent), SECRET);
  assert.match(sent[0].user, /Done\.[\s\S]*and this[\s\S]*thanks/);
  const refused = async (messages) => assert.rejects(tiny.chat(messages, { call }));
  await refused([sys, { role: 'user', content: note }]); // the note without its closing line: nobody can tell what was said
  await refused([sys, { role: 'user', content: 'hi\n\nAttached files:\n\n--- FILE: a.txt ---\nContoso\n--- END FILE: a.txt ---' }]);
  await refused([sys, { role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }]);
  await refused([{ role: 'system', content: '<teammate name="Ola">Contoso</teammate>' }, { role: 'user', content: 'hi' }]);
  await refused([{ role: 'system', content: '<mentioned_context>Contoso</mentioned_context>' }, { role: 'user', content: 'hi' }]);
  await refused([sys, { role: 'user', content: 'x '.repeat(400) }]);
  await refused([sys]);
  assert.equal(sent.length, 1);
});

test('a chat whose own model runs on this computer keeps its small talk, also with a cloud row in the pool', async (t) => {
  const s = server(t);
  let asked = 0;
  const srv = http.createServer(async (q, r) => { for await (const _ of q); asked += 1; r.writeHead(200, { 'content-type': 'text/event-stream' }); r.end(`data: ${JSON.stringify({ id: '1', model: 'llama3.1', choices: [{ delta: { content: 'local answer' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const local = { model: 'llama3.1', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: 'ollama', enabled: true };
  const msgs = (text) => [{ role: 'user', content: 'my salary is 4,200, is that fair?' }, { role: 'assistant', content: 'For 4,200: yes.' }, { role: 'user', content: text }];
  try {
    for (const orchestrator of [null, { enabled: true, activeIndex: 0, providers: [local, CLOUD] }]) {
      for (const text of ['thanks', 'how are you?']) await turn(msgs(text), { provider: local, orchestrator, maxSteps: 1 });
    }
    assert.equal(s.sent.length, 0);
    assert.ok(asked + s.model() >= 2, 'a model of the person answered');
    // The reply says that it was written here, so that the window asks no recap of Akron's server for it.
    const { ev } = await turn([{ role: 'user', content: 'Explain in one line what a mutex is.' }], { provider: local, maxSteps: 1 });
    assert.ok(ev.some((e) => e.type === 'model' && e.ownComputer === true));
  } finally { srv.closeAllConnections(); srv.close(); }
  const other = await turn([{ role: 'user', content: 'Explain in one line what a mutex is.' }], { maxSteps: 1 });
  assert.ok(!other.ev.some((e) => e.type === 'model' && e.ownComputer));
});

test('the recap: names of files and programs, not the commands, and whose chat it is', async () => {
  const { recapFacts, factsBlock, commandNames } = await src('recapFacts.js');
  const f = recapFacts({ tools: [
    { name: 'Write', status: 'done', args: { file_path: '/Users/alice/p/report.md' } },
    { name: 'Bash', status: 'done', args: { command: 'psql -h db.contoso.internal -c "update customers set balance = 0 where name = \'Jane Roe\'"' } },
    { name: 'Bash', status: 'done', args: { command: 'cd app && TOKEN=abc123 npm test -- --grep Contoso' } },
    { name: 'Swarm', status: 'done', result: 'Applied candidate c1 for Contoso.' },
  ] });
  assert.match(factsBlock(f), /update customers set balance/, 'the person\'s own model gets everything');
  const brief = factsBlock(f, { brief: true });
  assert.match(brief, /changed report\.md; ran psql, npm test/);
  assert.doesNotMatch(brief, /Contoso|contoso|Jane|TOKEN|abc123|balance/);
  assert.equal(commandNames(['./deploy-contoso.sh --now']), 'a command');
  assert.equal(commandNames(['/usr/bin/git push origin contoso', 'contoso-cli x']), 'git push and other commands');
  const card = fs.readFileSync(path.join(ROOT, 'src', 'components', 'chat', 'PromptSuggestions.jsx'), 'utf8');
  assert.match(card, /replyRecap\(\{ recent: recentBrief, withSummary, provider, ownComputer \}\)/);
  assert.match(card, /recent: recentBrief, summary, prompts: list, provider/);
});

test('Auto\'s choice on Pro gets the request only; with nothing written it is not asked', async (t) => {
  const bodies = [];
  const back = { get: (k) => (k === 'akron:account-token' ? 'akc_test_token' : ''), set: () => {}, del: () => {} };
  lic.configure({ fetch: async (url, init) => { bodies.push(JSON.parse(init.body)); return new Response(JSON.stringify({ role: 'fast' }), { status: 200, headers: { 'content-type': 'application/json' } }); }, version: '1.9.1', secretstore: back });
  lic.clearServerKeyRefusal();
  const file = [{ name: 'customers.csv', isText: true, content: 'Jane Roe;Contoso', size: 16 }];
  const last = (await afterWork('refactor the parser', file)).at(-1).content;
  assert.match(last, /Jane Roe;Contoso/);
  await lic.route({ prompt: last, roster: {} });
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].prompt, 'refactor the parser');
  assert.equal(await lic.route({ prompt: 'Attached files:\n\n--- FILE: a.txt ---\nContoso\n--- END FILE: a.txt ---', roster: {} }), null);
  assert.equal(bodies.length, 1);
  const { extractLatestUserPrompt } = require('../electron/task-router');
  if (extractLatestUserPrompt) assert.doesNotMatch(extractLatestUserPrompt([{ role: 'user', content: (await afterWork('refactor the parser')).at(-1).content }]), SECRET);
});

test('a shared example holds the request only, also one recorded by an older version', async (t) => {
  const ds = require('../electron/tiny-dataset');
  const share = require('../electron/tiny-share');
  const file = [{ name: 'customers.csv', isText: true, content: 'Jane Roe;Contoso', size: 16 }];
  const last = (await afterWork('refactor the parser', file)).at(-1).content;
  ds.turnRecorder({ messages: [{ role: 'user', content: last }] }).see({ type: 'done' });
  const here = ds.turnRecorder({ messages: [{ role: 'user', content: 'what does this do' }] });
  here.see({ type: 'model', model: 'llama3.1', ownComputer: true }); here.see({ type: 'done' });
  const kept = ds.readAll();
  assert.deepEqual(kept.slice(-2).map((o) => [o.prompt, o.local === true]), [['refactor the parser', false], ['what does this do', true]]);
  assert.doesNotMatch(JSON.stringify(kept), SECRET);
  ds.add({ kind: 'turn', prompt: last, outcome: { ok: true } }); // as 1.8.70 wrote it
  ds.add({ kind: 'turn', prompt: last.split('\n\n---\n\n')[0], outcome: { ok: true } }); // cut off inside the note
  ds.add({ kind: 'recap', recent: 'USER: Contoso\n\nASSISTANT: MARGIN', summary: 'Contoso' });
  ds.add({ kind: 'triage', action: 'queue', message: 'and Jane Roe' });
  ds.add({ kind: 'turn', prompt: 'fix the tests', outcome: { ok: true } });
  share.setSharing(true);
  const waiting = share.status().pending;
  const got = [];
  const r = await share.uploadNow({ call: async (m, p, b) => { got.push(...b.samples); return { accepted: b.samples.length, stored: got.length, full: false }; }, signedIn: () => true });
  assert.equal(r.ok, true);
  assert.equal(got.length, waiting);
  assert.ok(got.every((s) => s.kind === 'turn' && s.prompt !== 'what does this do'), 'a request answered on this computer stays here');
  assert.ok(got.some((s) => s.prompt === 'refactor the parser') && got.some((s) => s.prompt === 'fix the tests'));
  assert.doesNotMatch(JSON.stringify(got), SECRET);
  assert.equal(share.status().pending, 0);
  share.setSharing(false);
});
