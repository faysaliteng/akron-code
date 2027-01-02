'use strict';
/** Faults in the reading and carrying out of the AI's lines that were found by reading the drivers whole, each kept here as the case that showed it. */
const test = require('node:test'); const assert = require('node:assert'); const W = require('./helpers/world'); const { B, T, sleep } = W; const k = W();
const { readLine, createLineReader } = require('../src/hand-lines'); const clicked = (w) => w.did.filter((d) => d[0] === 'click').map((d) => d[1]); const typed = (w) => w.did.filter((d) => d[0] === 'type').map((d) => d[2].text).join('');
const SSE = { headers: { 'content-type': 'text/event-stream' } }; const enc = new TextEncoder(); const data = (j) => `data: ${JSON.stringify(j)}\n\n`; const stream = (parts) => new Response(new ReadableStream({ async start(c) { for (const p of parts) { c.enqueue(enc.encode(p)); await sleep(5); } c.close(); } }), SSE);
/** What a service of either format sends: pieces of text, then how the answer ended ('' = the line was closed without a word about it). */
const sent = { openai: (texts, stop) => [...texts.map((t) => data({ choices: [{ index: 0, delta: { content: t }, finish_reason: null }] })), ...(stop ? [data({ choices: [{ index: 0, delta: {}, finish_reason: stop }] }), 'data: [DONE]\n\n'] : [])],
  anthropic: (texts, stop) => [data({ type: 'message_start', message: {} }), data({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }), ...texts.map((t) => data({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } })), ...(stop ? [data({ type: 'content_block_stop', index: 0 }), data({ type: 'message_delta', delta: { stop_reason: stop } }), data({ type: 'message_stop' })] : [])] };
/** A job through a service whose answers are the given streams, the last one again and again. */
const drive = async (w, format, answers, task = 'write to Kim', o = {}) => { const asked = []; const events = []; const d = k.createChatDriver({ baseUrl: 'https://ai.example.org/v1', apiKey: 'svc_0123456789', model: 'm', format, tools: () => w.tools, hands: 'lines', retryMs: 1, fetchFn: async (u, q) => { asked.push(JSON.stringify(JSON.parse(q.body).messages)); const a = answers[Math.min(asked.length, answers.length) - 1]; return typeof a === 'function' ? a() : stream(a); }, ...o }); const r = await d.run({ task, onEvent: (e) => events.push(e) }); await w.tools.close(); return { r, asked, events }; };

for (const [format, long, end] of [['openai', 'length', 'stop'], ['anthropic', 'max_tokens', 'end_turn']]) test(`found: an answer that broke off in the middle of a line (${format}): the half line is not carried out, and the AI hears of it`, async () => {
  for (const stop of [long, '']) {
    const page = [B('Name', 100, 100), B('Send', 100, 200), T('A letter to a friend', 300, 50)]; const w = k.screen(page); w.onDid = (kind) => { if (kind === 'type') w.set([...page, T(`It says ${typed(w)}`, 300, 90)]); else w.touch(); };
    const { r, asked } = await drive(w, format, [sent[format](['click Name\n', 'type Dear Kim, how a'], stop), sent[format](['type Dear Kim, how are you?\n'], end), sent[format](['done It says Dear Kim, how are you? | It is written.'], end)]);
    assert.strictEqual(typed(w), 'Dear Kim, how are you?', stop || 'closed'); assert.strictEqual(r.status, 'done', r.message); assert.match(asked[1], /broke off/); assert.match(asked[1], /type Dear Kim, how a/);
  }
});
test('found: a last sentence that became too long is still the last sentence', async () => {
  const w = k.screen([B('Send', 100, 200), T('Order 77 confirmed', 300, 50)]); const { r, asked } = await drive(w, 'openai', [sent.openai(['done Order 77 confirmed | It is ordered, and it will be th'], 'length')]); assert.deepStrictEqual([r.status, r.message, asked.length], ['done', 'It is ordered, and it will be th', 1]);
});

/** Tools that only answer: what the steps bring is given, one after the other; `news` likewise. */
const desk = (ends, { news = [], start = 'Started.' } = {}) => { const d = { calls: [], begun: 0 }; const say = (t) => ({ content: [{ type: 'text', text: t }] }); const view = (n) => ({ screen: `Screen ${n}, all of it:\n"Pay" button 5,5`, whole: true, rich: true }); let n = 1;
  return Object.assign(d, { anew() {}, close: async () => {}, news: ({ ms } = {}) => (ms ? { done: Promise.resolve(news.shift() || null), quiet: async () => null } : { done: new Promise(() => {}), quiet: async () => null }), call: async (name, a) => { d.calls.push([name, a]); return name === 'swoopdive_start' ? { ...say(start), ...view(1) } : say('Stopped after 0 actions.'); }, begin: () => { d.begun++; const r = ends.shift(); const out = typeof r === 'string' ? { ...say(r), isError: !/^(?:Done|Job ended \(done\))/.test(r), ...(/^Job ended|^No job/.test(r) ? {} : view(++n)) } : r; return { push() {}, begun: () => 9, end: async () => out, drop: async () => out }; } }); };

test('found: a job that ended because the hands had to stop is not told as done, whatever sentence the AI had ready', async () => {
  for (const [status, why] of [['handover', 'A password prompt seems to have the keyboard. SwoopDive stops here: the keyboard is yours.'], ['denied', 'No grant for Shop.'], ['max_turns', 'Stopped after 900 s.']]) {
    const { r, asked } = await drive({ tools: desk([`Job ended (${status}): ${why} [2 actions, 1.0 s]`]) }, 'openai', [sent.openai(['click Pay\ndone Thank you | It is paid.\n'], 'stop')], 'pay it'); assert.deepStrictEqual([r.status, r.message, asked.length], ['failed', why, 1], status);
  }
});

test('found: a question that needed no step ends as done on the sign on the screen, not as stopped', async () => {
  const { createSign } = require('../src/badge'); for (const [answer, last] of [['done | It is Tuesday.\n', 'SwoopDive is done'], ['stop That cannot be seen here.\n', 'SwoopDive has stopped']]) {
    let it = ''; const sign = createSign({ show() {}, hide() {}, done: (_ms, t) => { it = t; } }); const d = desk([]); const call = d.call; d.call = async (name, a) => { if (name === 'swoopdive_stop' && !it) { sign.emit({ kind: 'ended', status: 'stopped', message: a.done === true ? 'Stopped (answered).' : 'Stopped (stopped by the client).' }); sign.hud.clear(); } return call(name, a); };
    await drive({ tools: d }, 'openai', [sent.openai([answer], 'stop')], 'what day is it?'); assert.strictEqual(it, last);
  }
  assert.match(require('fs').readFileSync(require.resolve('../src/mcp'), 'utf8'), /a\.done === true \? 'answered'/);
});
test('found: "done" twice over is not believed when the last step had failed and nothing that worked came after it', async () => {
  const no = 'Step 1 of 2 (later ones were not done): Not done: "File name" is not on the screen after 10312 ms. Picture 3, 1024×768 pixels.'; const open = '"poster" is not on the screen, so the job is still open.'; const over = 'Job ended (done): x [1 actions, 1.0 s]'; const said = (l) => l.map((t) => sent.openai([t], 'stop'));
  const tools = (steps, ends) => { const d = desk(steps); const call = d.call; d.call = async (name, a) => (name === 'swoopdive_finish' ? { content: [{ type: 'text', text: a.expect ? ends.shift() : over }] } : call(name, a)); return d; };
  const lie = await drive({ tools: tools([no], [open]) }, 'openai', said(['wait File name\nkey return\n', 'done poster | It is saved.\n'])); assert.strictEqual(lie.r.status, 'failed', lie.r.message); assert.match(lie.r.message, /not sure that this is done.*"File name" is not on the screen/); assert.doesNotMatch(lie.r.message, /Step \d|Picture \d|It is saved/); assert.match(lie.asked[3], /Nothing that worked came after it/);
  const other = await drive({ tools: tools([no, 'Done.'], [open]) }, 'openai', said(['wait File name\nkey return\n', 'done poster | It is saved.\n', 'click Save\n', 'done poster | It is saved.\n'])); assert.deepStrictEqual([other.r.status, other.r.message], ['done', 'It is saved.'], 'another way worked');
  const held = 'Step 2 of 2: Not done: The user wants to be asked before anything is sent or submitted, so this was not pressed.'; const asks = await drive({ tools: tools([held], [open]) }, 'openai', said(['click Reply\nclick Send\n', 'done poster | It is written. Shall I send it?\n'])); assert.deepStrictEqual([asks.r.status, asks.r.message], ['done', 'It is written. Shall I send it?'], 'what waits for a yes is no failure');
  for (const last of ['done It costs €240. Shall I buy it?\n', 'ask buy the lamp\ndone The order waits for you | It costs €240. Shall I buy it?\n']) { const t = tools([held], [open, open]); const x = await drive({ tools: t }, 'openai', said(['click Reply\nclick Pay\n', last])); assert.deepStrictEqual([x.r.status, x.r.message, t.calls.filter((c) => c[0] === 'swoopdive_finish').length], ['done', 'It costs €240. Shall I buy it?', 0], 'the question it was told to end with needs no proof on the screen'); }
  const not = await drive({ tools: tools([held], [open, open, open]) }, 'openai', said(['click Reply\nclick Pay\n', 'done Paid | It is bought.\n', 'done It costs €240. Shall I buy it?\n'])); assert.match(not.asked[2], /is not on the screen/, 'that something was done is looked at as before'); assert.strictEqual(not.r.message, 'It costs €240. Shall I buy it?');
});

test('found: a step that still waits for the user, and those after it, are not told as done', async () => {
  const still = { content: [{ type: 'text', text: 'Step 2 of 4 (later ones were not done): Still going: an approval dialog is waiting for the user, or they are using the mouse or keyboard. Call swoopdive_step with "look" to wait on.' }], waiting: true };
  const { r, asked, events } = await drive({ tools: desk([still, 'Done.', 'Job ended (done): Paid [1 actions, 1.0 s]']) }, 'openai', [['click Cart\nclick Pay\nclick Close\nclick Next\n', 'stop'], ['look\n', 'stop'], ['click Close\ndone Paid | It is paid.\n', 'stop']].map(([t, s]) => sent.openai([t], s)), 'pay it');
  const steps = events.filter((e) => e.kind === 'action').map((e) => `${e.ok ? 'done' : 'not done'}: ${e.command}`); assert.deepStrictEqual(steps.slice(0, 2), ['done: click Cart', 'not done: click Pay']); assert.doesNotMatch(steps.join('\n'), /done: click Next/); assert.match(asked[1], /Not finished yet: click Pay \([^)]*Still going/); assert.match(asked[1], /Nothing after it was done/); assert.strictEqual(r.status, 'done', r.message);
});
test('found: the same with an AI that calls functions, and with Claude Code', async () => {
  const text = 'Step 2 of 3 (later ones were not done): Still going: an approval dialog is waiting for the user. Call swoopdive_step with "look" to wait on.'; const steps = ['Cart', 'Pay', 'Next'].map((name) => ({ action: 'click', name })); const told = (events) => events.filter((e) => e.kind === 'action').map((e) => `${e.ok ? 'done' : 'not done'}: ${e.command}`);
  const call = (name, a) => data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name, arguments: JSON.stringify(a) } }] }, finish_reason: 'tool_calls' }] }); const tools = { close: async () => {}, call: async (name) => ({ content: [{ type: 'text', text: name === 'swoopdive_steps' ? text : 'Job ended (failed): x [1 actions, 1.0 s]' }], ...(name === 'swoopdive_steps' ? { waiting: true } : {}) }) };
  const one = await drive({ tools }, 'openai', [[call('swoopdive_steps', { steps })], [call('swoopdive_stop', {})], sent.openai(['Not paid.'], 'stop')], 'pay it', { hands: 'calls' }); assert.deepStrictEqual(told(one.events), ['done: click Cart', 'not done: click Pay']);
  const events = []; const f = k.claude([async (q, c) => { const say = (m) => c.stdout.emit('data', `${JSON.stringify(m)}\n`); say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__swoopdive__swoopdive_steps', input: { steps } }] } }); say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text }] }] } }); return 'Not paid yet.'; }]);
  await k.createClaudeDriver({ entry: { command: '/x/swoopdive' }, bin: '/x/bin/claude', spawnFn: f.spawnFn }).run({ task: 'pay it', onEvent: (e) => events.push(e) }); assert.deepStrictEqual(told(events), ['done: click Cart', 'not done: click Pay']);
});

test('found: the user stops the job while the computer waits for something to happen: it is over, and the AI is not asked on', async () => {
  const gone = { isError: true, content: [{ type: 'text', text: 'Job ended (stopped): Stopped (esc2). [1 actions, 1.0 s]' }] }; const nothing = { content: [{ type: 'text', text: 'Done.' }], screen: 'Screen 2: nothing is different from screen 1.', whole: false, rich: true };
  const d = desk([nothing], { news: [gone] }); const { r, asked } = await drive({ tools: new Proxy(d, { get: (o, k1) => (k1 === 'begin' ? () => (o.begun ? { push() {}, end: async () => ({ isError: true, content: [{ type: 'text', text: 'No job is running. Call swoopdive_start first.' }] }), drop: async () => ({ content: [] }) } : o.begin()) : o[k1]) }) }, 'openai', [sent.openai(['click Pay\n'], 'stop')], 'pay it');
  assert.deepStrictEqual([r.status, r.message, asked.length], ['stopped', 'You stopped it.', 1]);
  const e = desk([nothing, nothing, nothing, 'No job is running.'], {}); const call = e.call; e.call = async (name, a) => (name === 'swoopdive_step' ? gone : call(name, a)); const two = await drive({ tools: e }, 'openai', [sent.openai(['click Pay\n'], 'stop')], 'pay it'); assert.deepStrictEqual([two.r.status, two.asked.length], ['stopped', 3], 'also when it is seen while the whole screen is read again');
});

test('found: a number at the end of a name is no place on the screen', async () => {
  const page = [B('Reviews 1,284', 300, 200), B('12,045', 300, 260), B('Edit', 511, 300), B('Edit', 511, 340), T('Welcome to the shop', 300, 50)]; const run = async (line) => { const w = k.screen(page); w.onDid = () => w.touch(); const f = k.claude([`${line}\n`, 'stop x']); await k.claudeDriver(f, w.tools).run({ task: 'read the reviews' }); await w.tools.close(); return w.did.filter((d) => d[0] === 'click').map((d) => [d[1], d[2].x, d[2].y]); };
  assert.deepStrictEqual(await run('click Reviews 1,284'), [['Reviews 1,284', 300, 200]]); assert.deepStrictEqual(await run('click 12,045'), [['12,045', 300, 260]]); assert.deepStrictEqual(await run('click Edit 511,340'), [['Edit', 511, 340]], 'a name and its place');
  for (const name of ['Point (10, 12)', 'Range (10,12)', 'Photos (2023, 2024)', 'Meeting at 10 300']) { page[0] = B(name, 300, 200); assert.deepStrictEqual(await run(`click ${name}`), [[name, 300, 200]], name); } assert.deepStrictEqual(await run('click Edit (511, 340)'), [['Edit', 511, 340]], 'a name and its place in brackets');
});

test('found: a wait that only holds under a condition is left out at once when the condition does not hold', async () => {
  const page = [B('Next', 100, 100), T('Welcome to the shop', 300, 50)];
  for (const [line, most] of [['if Loading: wait gone Loading', 1200], ['if Loading: wait 9000', 1200], ['if Loading: react 300 300 x2', 1200]]) { const w = k.screen(page); w.onDid = () => w.touch(); const f = k.claude([`${line}\nclick Next\n`, 'stop x']); const t0 = Date.now(); await k.claudeDriver(f, w.tools).run({ task: 'go on' }); await w.tools.close(); const c = w.did.find((d) => d[0] === 'click'); assert.ok(c[3] - t0 < most, `${line}: ${c[3] - t0} ms`); }
  const w = k.screen(page); setTimeout(() => w.set([...page, B('Not now', 300, 200)]), 700); await w.tools.call('swoopdive_start', { task: 'x' }); await w.tools.call('swoopdive_steps', { steps: [{ action: 'click', name: 'Not now', if: 'Not now', ms: 3000 }] }); await w.tools.close(); assert.deepStrictEqual(clicked(w), ['Not now'], 'a click with ms still waits for what may come');
});

const one = (l) => { const x = readLine(l); return x && x.steps ? x.steps.map(({ fill, ...s }) => s) : x; };
test('found: a condition may have a colon in it, as many labels do', async () => {
  assert.deepStrictEqual(one('until Status: Ready: click Refresh'), [{ action: 'click', name: 'Refresh', until: 'Status: Ready' }]); assert.deepStrictEqual(one('if Error: Disk full: click OK'), [{ action: 'click', name: 'OK', if: 'Error: Disk full' }]); assert.deepStrictEqual(one('if Status: Open: click Close'), [{ action: 'click', name: 'Close', if: 'Status: Open' }]);
  assert.deepStrictEqual(one('if Name: type Dear Kim: click here'), [{ action: 'type', text: 'Dear Kim: click here', if: 'Name' }], 'the first action that fits'); assert.deepStrictEqual(one('if A: unless B: click C'), [{ action: 'click', name: 'C', unless: 'B', if: 'A' }]); assert.strictEqual(readLine('if it is there, then: maybe'), null);
  const page = (s) => [B('Refresh', 100, 100), B('Download', 100, 200), T(s, 300, 50), T('Your files', 300, 90)]; const w = k.screen(page('Status: Busy')); let n = 0; w.onDid = () => w.set(page(++n < 3 ? `Status: Busy ${n}` : 'Status: Ready')); const f = k.claude(['until Status: Ready: click Refresh\nclick Download\n', 'stop x']);
  await k.claudeDriver(f, w.tools).run({ task: 'download the file' }); await w.tools.close(); assert.deepStrictEqual(clicked(w), ['Refresh', 'Refresh', 'Refresh', 'Download'], 'the line is not left out, and the next one is not done too early');
});
test('found: the condition of a line is asked once, not again between its strokes', async () => {
  const run = async (line, page, after) => { const w = k.screen(page); w.onDid = (kind, hit) => { const p = after(kind, hit); if (p) w.set(p); else w.touch(); }; const f = k.claude([`${line}\nclick Done here\n`, 'stop x']); await k.claudeDriver(f, w.tools).run({ task: 'order it' }); await w.tools.close(); return w; };
  const rest = [B('Done here', 100, 300), T('Welcome to the shop', 300, 50)]; const shut = [B('Size', 100, 100), ...rest]; const open = [...shut, B('Large', 100, 160), B('Small', 100, 190)];
  assert.deepStrictEqual(clicked(await run('unless Large: pick Size = Large', shut, (kind, hit) => (hit && hit.label === 'Size' ? open : hit && hit.label === 'Large' ? shut : null))), ['Size', 'Large', 'Done here'], 'the list is open now, and shows the word');
  const form = [{ kind: 'field', role: 'AXTextField', label: 'Code', x: 100, y: 100 }, ...rest]; const f = await run('if Enter it: fill Code = 47', [...form, T('Enter it', 300, 100)], (kind) => (kind === 'click' ? form : null)); assert.strictEqual(typed(f), '47', 'the hint goes away as soon as the field is clicked');
  const no = await run('if Voucher: fill Code = 47', form, () => null); assert.deepStrictEqual([clicked(no), typed(no), no.did.length], [['Done here'], '', 1], 'and when it does not hold, no stroke is done');
});
test('found: steps written as JSON: several on one line, a list of them, their conditions, a text of several lines, a field told by its place', () => {
  assert.deepStrictEqual(one('{"action":"click","name":"A"} {"action":"type","text":"b } {"}'), [{ action: 'click', name: 'A' }, { action: 'type', text: 'b } {' }]); assert.deepStrictEqual(one('{"action":"click","name":"A"}, {"action":"key","combo":"tab"},'), [{ action: 'click', name: 'A' }, { action: 'key', combo: 'tab' }]);
  assert.deepStrictEqual(one('[{"action":"click","name":"A"},{"action":"click","name":"B"}]'), [{ action: 'click', name: 'A' }, { action: 'click', name: 'B' }]); for (const l of ['{"action":"click","name":"A"} and then', '{"action":"click"', '[1, 2]', '[Save]']) assert.strictEqual(readLine(l), null, l);
  assert.deepStrictEqual(one('{"action":"fill","name":"Code","value":"7","if":"Enter it"}').map((s) => s.if), ['Enter it', 'Enter it', 'Enter it']); assert.deepStrictEqual(one('{"action":"pick","name":"Size","value":"L","unless":"L"}').map((s) => s.unless), ['L', 'L']);
  assert.deepStrictEqual(one('{"action":"fill","name":"Comment","value":"one\\ntwo"}').map((s) => s.text || s.name || s.combo).filter((x) => !/\+a$/.test(x)), ['Comment', 'one\ntwo']); const f = one('{"action":"fill","x":100,"y":200,"value":7}'); assert.deepStrictEqual([f[0], f[2]], [{ action: 'click', x: 100, y: 200 }, { action: 'type', text: '7' }]);
});
test('found: a colon after the word of the action is no part of what is typed or clicked', () => {
  assert.deepStrictEqual(one('type: hello'), [{ action: 'type', text: 'hello' }]); assert.deepStrictEqual(one('click: Next'), [{ action: 'click', name: 'Next' }]); assert.deepStrictEqual(one('wait: 700'), [{ action: 'wait', ms: 700, full: true }]); assert.deepStrictEqual(one('Open: Notes'), [{ action: 'open', app: 'Notes' }]); assert.deepStrictEqual(one('fill: Name = Kim')[0], { action: 'click', name: 'Name' });
  assert.deepStrictEqual(readLine('done: Order 77 | It is ordered.').end, { how: 'done', proof: 'Order 77', say: 'It is ordered.' }); assert.strictEqual(readLine('stop: Sold out.').end.say, 'Sold out.'); assert.deepStrictEqual(one('type :)'), [{ action: 'type', text: ':)' }], 'this one is meant'); assert.deepStrictEqual(one('if Your name: type: Kim'), [{ action: 'type', text: 'Kim', if: 'Your name' }]); assert.strictEqual(readLine('note: Shop A 12.50').note, 'Shop A 12.50');
});
test('found: a sentence that begins like an action is not carried out: "Wait, the list is not there yet." waited ten seconds for these words', () => {
  for (const l of ['Wait, the list is not there yet.', 'Wait... it is loading', 'Wait… it is loading', 'Look, the order is there', 'Open. Now the form.', 'Click, then type']) assert.strictEqual(readLine(l), null, l);
  assert.deepStrictEqual(one('wait.'), [{ action: 'wait', ms: 1500 }]); assert.deepStrictEqual(one('look.'), [{ action: 'look' }]); assert.deepStrictEqual(one('type , and so on'), [{ action: 'type', text: ', and so on' }]); assert.strictEqual(readLine('Done. It is ordered.').end.how, 'done');
});
test('found: wait 3 is three seconds, not three thousandths, and wait 1.5 waits for no text', () => {
  const w = (l) => one(l)[0]; for (const [l, ms] of [['wait 3', 3000], ['wait 1.5', 1500], ['wait 0.5', 500], ['wait for 2 seconds', 2000], ['wait for 3', 3000], ['wait for 500 ms', 500], ['wait 700', 700], ['wait 100', 100], ['wait 2 s', 2000]]) assert.deepStrictEqual(w(l), { action: 'wait', ms, full: true }, l);
  assert.deepStrictEqual(w('wait 12.50'), { action: 'wait', text: '12.50', ms: 10000 }, 'a price is a text'); assert.deepStrictEqual(w('wait for 2 seats'), { action: 'wait', text: '2 seats', ms: 10000 });
});
test('found: a line set as code or in bold type is still that line', () => {
  for (const l of ['`click Next`', '**click Next**', '- `click Next`', '1. **click Next**', '``click Next``']) assert.deepStrictEqual(one(l), [{ action: 'click', name: 'Next' }], l);
  assert.deepStrictEqual(one('`type a * b`'), [{ action: 'type', text: 'a * b' }]); assert.deepStrictEqual(one('type `ls`'), [{ action: 'type', text: '`ls`' }]); assert.deepStrictEqual(readLine('`done Order 77 | It is ordered.`').end, { how: 'done', proof: 'Order 77', say: 'It is ordered.' }); assert.strictEqual(readLine('**Now the form is open**'), null);
  const r = createLineReader(); r.feed('done | In the terminal, type:\n`open .`\nand press Return.', true); assert.strictEqual(r.end.say, 'In the terminal, type:\n`open .`\nand press Return.', 'in an answer it belongs to what is told');
});
test('found: a place in brackets, or behind a name with "at", is a place and not a part of the name', () => {
  for (const l of ['click [511, 413]', 'click (511, 413)', 'click [511 413]', 'click at 511 413']) assert.deepStrictEqual(one(l), [{ action: 'click', x: 511, y: 413 }], l);
  for (const l of ['click Save at 511 413', 'click Save (511, 413)', 'click Save at (511, 413)', 'click "Save" [511, 413]', 'click Save 511,413']) assert.deepStrictEqual(one(l), [{ action: 'click', x: 511, y: 413, target: 'Save' }], l);
  for (const name of ['Meet at 10 30', 'Seats (12)', 'Row 7 8', 'Open [3]', 'Range (1, 2)']) assert.deepStrictEqual(one(`click ${name}`), [{ action: 'click', name }], name);
});
test('found: keys that no button is named after are pressed, not looked for on the screen', () => {
  for (const key of ['F5', 'space', 'backspace', 'pagedown', 'Enter', 'cmd+s']) assert.deepStrictEqual(one(`press ${key}`), [{ action: 'key', combo: key }], key); for (const name of ['Delete', 'Up', 'F', 'F500', 'Space Station']) assert.deepStrictEqual(one(`press ${name}`), [{ action: 'click', name }], name); assert.deepStrictEqual(one('click F5'), [{ action: 'click', name: 'F5' }]);
});
test('found: scroll 20 lines and drag Report.pdf to Archive are done, not left out', () => {
  assert.deepStrictEqual(one('scroll 20 lines'), [{ action: 'scroll', dy: 20 }]); assert.deepStrictEqual(one('scroll up 5 lines at 300 400'), [{ action: 'scroll', dy: -5, x: 300, y: 400 }]); assert.strictEqual(readLine('scroll far'), null);
  for (const l of ['drag Report.pdf to Archive', 'drag Report.pdf onto Archive', 'drag "Report.pdf" into "Archive"']) assert.deepStrictEqual(one(l), [{ action: 'drag', name: 'Report.pdf', onto: 'Archive' }], l); assert.deepStrictEqual(one('drag Report.pdf to 300 400'), [{ action: 'drag', name: 'Report.pdf', x2: 300, y2: 400 }]);
  assert.deepStrictEqual(one('drag Things to do > Archive'), [{ action: 'drag', name: 'Things to do', onto: 'Archive' }]); assert.strictEqual(readLine('drag Things to do to Archive'), null, 'which "to" is meant nobody knows'); assert.deepStrictEqual(one('drag 100 200 to 300 400'), [{ action: 'drag', x: 100, y: 200, x2: 300, y2: 400 }]); assert.strictEqual(readLine('drag here'), null);
});

test('found: a service that breaks off its answer with an error of its own is asked again, like after a broken connection', async () => {
  const busy = { anthropic: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, openai: { error: { code: 502, message: 'Provider disconnected' }, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] } };
  for (const [format, end] of [['openai', 'stop'], ['anthropic', 'end_turn']]) {
    const page = [B('Name', 100, 100), T('A letter to a friend', 300, 50)]; const w = k.screen(page); w.onDid = (kind) => { if (kind === 'type') w.set([...page, T(`It says ${typed(w)}`, 300, 90)]); else w.touch(); }; const last = [sent[format](['type Dear Kim\n'], end), sent[format](['done It says Dear Kim | It is written.'], end)];
    const { r, asked } = await drive(w, format, [[...sent[format](['click Name\n', 'type Dear'], ''), data(busy[format])], ...last]); assert.deepStrictEqual([r.status, r.message, typed(w), asked.length], ['done', 'It is written.', 'Dear Kim', 3], format);
    const v = k.screen([B('Name', 100, 100), T('It says Dear Kim', 300, 50)]); const two = await drive(v, format, [[...sent[format]([], ''), data(busy[format])], sent[format](['done It says Dear Kim | It is written.'], end)]); assert.deepStrictEqual([two.r.status, two.asked.length], ['done', 2], `${format}: before the first word`);
  }
  const poor = await drive(k.screen([B('Name', 100, 100)]), 'openai', [[...sent.openai(['click Name\n'], ''), data({ error: { type: 'invalid_request_error', message: 'Your credit is used up' } })]]); assert.deepStrictEqual([poor.r.status, poor.asked.length], ['failed', 1], 'what no second question would change'); assert.match(poor.r.message, /credit is used up/);
});

test('found: a job that has ended by itself does not stand in the way of the next one', async () => {
  const badge = { pointer() {}, move() {}, pulse() {}, show() {}, hide() {}, dim() {}, click() {}, pid: async () => 777 }; const text = (r) => r.content[0].text;
  const make = (idleMs) => { const w = k.screen([B('Next', 100, 100), T('Welcome to the shop', 300, 50)]); w.onDid = () => w.touch(); return [w, require('../src/mcp').createSwoopDiveTools({ createAgent: require('..').createAgent, badge, hostBundle: 'com.example.host', confirm: async () => true, vault: null, idleMs, agentOptions: w.parts })]; };
  const [w, a] = make(1200); await a.call('swoopdive_start', { task: 'one' }); await sleep(1700); const r = await a.call('swoopdive_start', { task: 'two' }); assert.ok(!r.isError, text(r)); assert.ok(!(await a.call('swoopdive_steps', { steps: [{ action: 'click', name: 'Next' }] })).isError); assert.deepStrictEqual(clicked(w), ['Next']); await a.close();
  const [, b] = make(60000); await b.call('swoopdive_start', { task: 'one' }); b.stop('esc2'); await sleep(100); const s = await b.call('swoopdive_start', { task: 'two' }); assert.match(text(s), /^Job ended \(stopped\)/, 'the AI hears once that the user stopped it'); assert.match(text(s), /Nothing of the new job/); assert.ok(!(await b.call('swoopdive_start', { task: 'two' })).isError); await b.close();
});

test('found: an answer written on the lines after "done Total |" is told, not lost', () => {
  const read = (t, parts = 1) => { const r = createLineReader(); for (let i = 1; i <= parts; i++) r.feed(t.slice(0, Math.ceil(t.length * i / parts)), i === parts); return r; };
  for (const n of [1, 7]) { assert.deepStrictEqual(read('done Total |\nThe total is 42.', n).end, { how: 'done', proof: 'Total', say: 'The total is 42.' }); assert.strictEqual(read('done |\nMercury\nVenus\nMars', n).end.say, 'Mercury\nVenus\nMars'); assert.deepStrictEqual(read('stop\nIt is sold out.', n).end, { how: 'stop', say: 'It is sold out.' }); }
  assert.strictEqual(read('done Total\nI have looked at the page.').end.say, '', 'without the bar nothing is announced'); const r = read('done Total |\nclick Next'); assert.deepStrictEqual([r.end.say, r.steps.length], ['', 0]);
});
test('found: a field whose name has an equals sign in it is filled with what is behind the one between spaces', () => {
  const f = (l) => one(l).map((s) => s.name || s.text); assert.deepStrictEqual(f('fill Filter (e.g. status=open) = status=closed'), ['Filter (e.g. status=open)', undefined, 'status=closed']); assert.deepStrictEqual(f('fill Search = a = b'), ['Search', undefined, 'a = b']); assert.deepStrictEqual(f('fill Name=Kim'), ['Name', undefined, 'Kim']); assert.deepStrictEqual(f('fill Code=a=b'), ['Code', undefined, 'a=b']);
  assert.deepStrictEqual(f('fill Formula ==SUM(A1)'), ['Formula', undefined, '=SUM(A1)']); assert.deepStrictEqual(f('fill A1 = =SUM(B1:B4)'), ['A1', undefined, '=SUM(B1:B4)']);
});

test('found: what was done before the AI declined in the middle of its answer is told and counted, so that nobody does it a second time', async () => {
  for (const [format, stop] of [['openai', 'content_filter'], ['anthropic', 'refusal']]) { const w = k.screen([B('Add', 100, 100), T('Welcome to the shop', 300, 50)]); w.onDid = () => w.touch(); const parts = sent[format](['click Add\n', 'click Next\n'], stop); const { r, events } = await drive(w, format, [() => new Response(new ReadableStream({ async start(c) { for (const [i, p] of parts.entries()) { c.enqueue(enc.encode(p)); if (i === parts.findIndex((q) => q.includes('click Next')) - 1) await sleep(900); } c.close(); } }), SSE)]);
    assert.deepStrictEqual(clicked(w), ['Add']); assert.strictEqual(r.status, 'failed'); assert.match(r.message, /declined/); assert.deepStrictEqual([r.actions, events.filter((e) => e.kind === 'action' && e.ok).map((e) => e.command)], [1, ['click Add']], format); }
});
test('found: the last words of a stream count too when no line end comes after them', async () => {
  const w = k.screen([B('Send', 100, 200), T('Order 77 confirmed', 300, 50)]); const { r, asked } = await drive(w, 'openai', [[data({ choices: [{ delta: { content: 'done Order 77 confirmed | It is ' } }] }), data({ choices: [{ delta: { content: 'ordered.' }, finish_reason: 'stop' }] }).trimEnd()]]); assert.deepStrictEqual([r.status, r.message, asked.length], ['done', 'It is ordered.', 1]);
});

test('found: a key that is pressed several times, and keys written with a space or a dash between them', async () => {
  const K = (combo) => ({ action: 'key', combo }); assert.deepStrictEqual(one('key tab x3'), [K('tab'), K('tab'), K('tab')]); assert.deepStrictEqual(one('key down x 2'), [K('down'), K('down')]); assert.deepStrictEqual(one('press Tab 2 times'), [K('Tab'), K('Tab')]); assert.strictEqual(one('key down x5000').length, 100);
  for (const l of ['key cmd c', 'key cmd-c', 'key cmd + c', 'press cmd c', 'press cmd+c']) assert.deepStrictEqual(one(l), [K('cmd+c')], l); for (const l of ['key ctrl-shift-t', 'key ctrl shift t', 'key ctrl+shift t', 'key ctrl shift-t']) assert.deepStrictEqual(one(l), [K('ctrl+shift+t')], l); assert.deepStrictEqual(one('key cmd+-'), [K('cmd+-')]); assert.deepStrictEqual(one('key down arrow'), [K('down arrow')]); assert.deepStrictEqual(one('key x'), [K('x')]); assert.deepStrictEqual(one('press Option A'), [{ action: 'click', name: 'Option A' }], 'an answer to a question');
  const w = k.screen([B('Send', 100, 200), T('A list of names', 300, 50)]); w.onDid = () => w.touch(); const f = k.claude(['key down x3\nkey return\n', 'stop x']); await k.claudeDriver(f, w.tools).run({ task: 'take the third' }); await w.tools.close(); assert.deepStrictEqual(w.did.filter((d) => d[0] === 'key').map((d) => d[2].combo), ['down', 'down', 'down', 'return']);
});
test('found: "click on Save" clicks Save, "look at 300 400" looks there', () => {
  for (const l of ['click on Save', 'double-click on Save', 'right click on "Save"', 'press on Save']) assert.strictEqual(one(l)[0].name, 'Save', l); assert.deepStrictEqual(one('click on 511 413'), [{ action: 'click', x: 511, y: 413 }]); assert.deepStrictEqual(one('look at 300 400'), [{ action: 'look', x: 300, y: 400 }]);
  for (const name of ['On hold', 'On', 'on', 'on air']) assert.deepStrictEqual(one(`click ${name}`), [{ action: 'click', name }], name);
});

test('found: after a field that could not be read nothing more of that answer is done: the form was sent without it', async () => {
  assert.deepStrictEqual(one('fill Name: Kim').map((s) => s.name || s.text), ['Name', undefined, 'Kim']); assert.deepStrictEqual(one('pick Size: L').map((s) => s.name), ['Size', 'L']); assert.deepStrictEqual(one('fill Start (hh:mm) = 10:30').map((s) => s.name || s.text), ['Start (hh:mm)', undefined, '10:30']); assert.strictEqual(readLine('fill Seats 5'), null);
  const page = [{ kind: 'field', role: 'AXTextField', label: 'Seats', value: '1', x: 100, y: 100 }, B('Book', 100, 200), T('Choose your seats', 300, 50)]; const w = k.screen(page); w.onDid = (kind, hit) => { if (hit && hit.label === 'Book') w.set([T(`Booked: ${typed(w) || 1}`, 300, 50), T('Thank you', 300, 90)]); else w.touch(); };
  const f = k.claude(['fill Seats 5\nclick Book\ndone Booked: 1 | It is booked.\n', 'fill Seats = 5\nclick Book\ndone Booked: 5 | It is booked.\n']); const r = await k.claudeDriver(f, w.tools).run({ task: 'book 5 seats' }); await w.tools.close();
  assert.deepStrictEqual([r.status, clicked(w), typed(w), f.asked.length], ['done', ['Seats', 'Book'], '5', 2]); assert.match(f.asked[1], /fill Seats 5/); assert.match(f.asked[1], /Nothing after it was done/);
  const e = createLineReader(); e.feed('click A\nPick the right one now.\nclick B\n', true); assert.strictEqual(e.steps.length, 2, 'a sentence in between stops nothing');
});

test('found: a service that sends the whole answer once more at the end of its stream: it is not done twice', async () => {
  const text = 'click Add\n'; const w = k.screen([B('Add', 100, 100), T('Welcome to the shop', 300, 50)]); w.onDid = () => w.set([B('Add', 100, 100), T('Welcome to the shop', 300, 50), T(`In the basket: ${clicked(w).length}`, 300, 90)]);
  const { r } = await drive(w, 'openai', [[data({ choices: [{ delta: { content: text } }] }), data({ choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }] })], sent.openai(['done In the basket: 1 | It is in the basket.'], 'stop')], 'put it in the basket'); assert.deepStrictEqual([r.status, clicked(w)], ['done', ['Add']]);
});
test('found: keys pressed several times under a condition go wherever the keyboard is, at once, not only into the field that was clicked before', async () => {
  const F = (label, x, y) => ({ kind: 'field', role: 'AXTextField', label, x, y }); const page = [F('Street', 100, 100), F('City', 100, 160), F('Size', 100, 220), T('Welcome to the shop', 300, 50)];
  for (const [go, to] of [['tab', 'Size'], ['shift+tab', 'Street']]) {
    const w = k.screen(page); const focus = (l) => { const c = page.find((p) => p.label === l); w.focus = { kind: 'field', role: 'AXTextField', label: l, value: '', frame: { x: c.x - 40, y: c.y - 12, w: 80, h: 24 } }; }; focus('Street'); w.onDid = (kind, hit, o) => { if (hit) focus(hit.label); if (o.combo === go) focus(to); w.touch(); };
    const f = k.claude([`click City\nkey ${go}\nif Size: key down x3\n`, 'stop x']); await k.claudeDriver(f, w.tools).run({ task: 'order it' }); await w.tools.close(); const keys = w.did.filter((d) => d[0] === 'key'); assert.deepStrictEqual(keys.map((d) => d[2].combo), [go, 'down', 'down', 'down'], f.asked[1]); assert.ok(keys[3][3] - keys[0][3] < 600, `${keys[3][3] - keys[0][3]} ms`);
  }
});
test('found: a service that begins its answer and then falls silent before the first word is asked again, and the job does not end', async () => {
  const begun = { openai: [data({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }), data({ choices: [{ index: 0, delta: { reasoning_content: 'hm' }, finish_reason: null }] })], anthropic: [data({ type: 'message_start', message: {} })] };
  for (const [format, end] of [['openai', 'stop'], ['anthropic', 'end_turn']]) {
    const w = k.screen([B('Send', 100, 200), T('Order 77 confirmed', 300, 50)]); let n = 0; const fetchFn = async (u, q) => (n++ ? stream(sent[format](['done Order 77 confirmed | It is ordered.'], end)) : new Response(new ReadableStream({ start(c) { q.signal.addEventListener('abort', () => c.error(q.signal.reason)); for (const p of begun[format]) c.enqueue(enc.encode(p)); } }), SSE));
    const { r } = await drive(w, format, [], 'write to Kim', { fetchFn, silentMs: 300 }); assert.deepStrictEqual([r.status, r.message, n], ['done', 'It is ordered.', 2], format);
  }
});
test('found: a call that comes only with the whole answer at the end of the stream is carried out', () => {
  const m = { text: '', calls: [], used: null }; const read = require('../src/formats').openai.read(m); const call = { id: 'c1', type: 'function', function: { name: 'swoopdive_start', arguments: '{"task":"x"}' } };
  read({ choices: [{ delta: { content: 'I begin.' }, finish_reason: null }] }); read({ choices: [{ message: { role: 'assistant', content: 'I begin.', tool_calls: [call] }, finish_reason: 'tool_calls' }] }); assert.deepStrictEqual(m.calls.map((c) => [c.name, c.args]), [['swoopdive_start', '{"task":"x"}']]);
});
test('found: after a step that waited for the user the end needs its proof, as after any other step', async () => {
  const still = { content: [{ type: 'text', text: 'Step 1 of 1: Still going: an approval dialog is waiting for the user. Call swoopdive_step with "look" to wait on.' }], waiting: true };
  const { asked } = await drive({ tools: desk([still, 'Done.']) }, 'openai', ['click Pay\n', 'look\n', 'done | It is paid.\n', 'stop x\n'].map((t) => sent.openai([t], 'stop')), 'pay it'); assert.match(asked[3] || '', /Before the \| belong the words/);
});
test('found: the user said yes, and the AI only asks once more: it is told so once and does it; a second question then stands', async () => {
  const { GO, LINES } = require('../src/sending'); const page = [B('Send', 100, 200), T('Hi Lena, I would love to come!', 300, 50)]; const again = 'done | It is filled in and still unsent. Shall I send it?';
  const go = async (answers, context) => { const w = k.screen(page); w.onDid = () => w.set([B('New mail', 100, 100), T('Your mail was sent', 300, 50)]); const f = k.claude(answers); const r = await k.claudeDriver(f, w.tools).run({ task: 'yes', context }); await w.tools.close(); return { r, f, w }; };
  const a = await go([again, 'click Send\ndone Your mail was sent | It is sent.'], GO('Shall I send it?')); assert.deepStrictEqual([a.r.status, a.r.message, clicked(a.w)], ['done', 'It is sent.', ['Send']]); assert.match(a.f.asked[0], /You had asked the user: “Shall I send it\?”/); assert.match(a.f.asked[1], /has said yes to this already/);
  const b = await go([again, 'done | The draft is gone. Which mail do you mean?'], GO('Shall I send it?')); assert.deepStrictEqual([b.r.status, b.r.message, clicked(b.w).length, b.f.asked.length], ['done', 'The draft is gone. Which mail do you mean?', 0, 2]);
  const c = await go([again], LINES.yes('send', 'Shall I send it?')); assert.deepStrictEqual([c.r.status, c.f.asked.length], ['done', 1], 'without a clear yes the question stands');
});

test('found: what lit up between two readings of the screen is told, also when the first of them brought no other words and the next one comes by itself', async () => {
  const lights = 'Meanwhile at 590,350, oldest first: gray 0.9 s, light gray 0.4 s, purple 0.9 s; now light gray'; const quiet = { content: [{ type: 'text', text: 'Done.' }], drawn: true, whole: false, rich: true, screen: `Screen 2: the words and controls are the same as on screen 1, but the picture has changed.\n\n${lights}` };
  for (const next of [{ screen: 'Screen 3, only what is different from screen 2:\n+ "Now click them" heading 5,9', whole: false }, { screen: 'Screen 3, all of it:\n"Now click them" heading 5,9', whole: true }]) {
    const d = desk([quiet, 'Job ended (done): Thank you']); const news = [{ content: [{ type: 'text', text: 'Done.' }], rich: true, brings: true, ...next }]; d.news = ({ ms } = {}) => ({ done: ms ? Promise.resolve(news.shift() || null) : new Promise(() => {}), quiet: async () => null });
    const { asked } = await drive({ tools: d }, 'openai', [sent.openai(['wait\nlook\n'], 'stop'), sent.openai(['done Now click them | It is over.\n'], 'stop')], 'remember the order');
    const second = JSON.parse(asked[1]).pop(); const heard = typeof second.content === 'string' ? second.content : second.content.map((x) => x.text || '').join('\n'); assert.ok(heard.includes(lights), heard); assert.ok(heard.includes('Now click them')); assert.ok(heard.indexOf(lights) < heard.indexOf('Now click them')); assert.strictEqual(heard.includes('Screen 2:'), !next.whole, 'the old words are not told beside a whole new screen');
  }
});
test('found: what came up and went between two questions is shown with the next one, once, where the order goes by such things', async () => {
  const step = () => ({ content: [{ type: 'text', text: 'Done.' }], screen: `Screen ${++n}, all of it:\n"Pay" button 5,${n}`, whole: true, rich: true, brings: true }); let n = 1; const long = 'Remember what each of the guests asks for, it is on the screen only for a short while, then put the plates where they belong. Take the latest wish of each of them, leave the others as they are, and press Pay when all of them have what they want.';
  for (const [task, shows] of [[long, 1], ['pay it', 0], [long.replace('Remember', 'Write down').replace('only for a short while', 'now'), 0]]) {
    n = 1; const since = []; let kept = 0; const d = desk([step(), step(), step(), 'Job ended (done): It is paid. [3 actions, 1.0 s]']); d.keepPast = (on) => { kept += on ? 1 : 0; return true; }; d.missed = async (t) => { since.push(t); return since.length === 1 ? { data: 'UEFTVA==', n: 2 } : null; }; const lines = ['click Pay', 'click Pay', 'click Pay'];
    const { asked } = await drive({ tools: d }, 'openai', [...lines, 'done | It is paid.'].map((x) => sent.openai([`${x}\n`], 'stop')), task); const has = asked.map((x) => (x.match(/UEFTVA==/g) || []).length);
    assert.strictEqual(kept, shows, task.slice(0, 20)); assert.strictEqual(since.length > 0, !!shows); assert.strictEqual(Math.max(...has), shows); if (shows) { assert.strictEqual(has[0], 0, 'before the first question nothing is missed'); assert.match(asked[has.indexOf(1)], /gone again: 2 pictures/); assert.ok(since.every((x, i) => !i || x >= since[i - 1])); }
  }
});
test('found: who asks for a picture twice gets the next ones without asking; who goes by words gets none', async () => {
  const pics = (t) => (t.match(/"type":"image_url"/g) || []).length; const pic = { type: 'image', data: 'QUJD', mimeType: 'image/jpeg' }; let n = 1; const step = (look) => () => ({ content: [{ type: 'text', text: 'Done.' }, pic], screen: `Screen ${++n}, all of it:\n"Pay" button 5,${n}`, whole: true, rich: true, brings: true, ...(look ? { look: true } : {}) });
  for (const [lines, more] of [[['click Pay', 'look', 'click Pay', 'look', 'click Pay'], 1], [Array(5).fill('click Pay'), 0]]) {
    n = 1; const d = desk([...lines.map((x) => step(x === 'look')()), 'Job ended (done): It is paid. [3 actions, 1.0 s]']); const { asked } = await drive({ tools: d }, 'openai', [...lines, 'done | It is paid.'].map((x) => sent.openai([`${x}\n`], 'stop')), 'pay it');
    const of = (i) => { const l = JSON.parse(asked[i]); return pics(JSON.stringify(l[l.length - 1])); }; assert.strictEqual(of(1), 0, 'the words say it all'); assert.strictEqual(of(5), more, lines.join());
  }
});

test('what is to be typed may stand in the line below the word, and is done only when it is there as a whole', () => {
  const answer = "click Post text\nkey cmd+end\ntype\nI'll post the photos tomorrow.\nask send\ndone tomorrow. | Post it?\n"; const typed = (r) => r.steps.filter((s) => s.action === 'type').map((s) => s.text);
  const all = createLineReader(); all.feed(answer, true); assert.deepEqual(typed(all), ["I'll post the photos tomorrow."]); assert.ok(!all.stuck); assert.equal(all.asks, 'send'); assert.ok(all.end);
  const live = createLineReader(); for (let i = 1; i <= answer.length; i++) { live.feed(answer.slice(0, i)); if (!answer.slice(0, i).includes('tomorrow.\n')) assert.deepEqual(typed(live), [], answer.slice(0, i)); } live.feed(answer, true); assert.deepEqual(live.steps, all.steps);
  const end = createLineReader(); end.feed('type:\n\\nHello there', true); assert.deepEqual(typed(end), ['\nHello there']);
  const none = createLineReader(); none.feed('type\nclick Save\n', true); assert.deepEqual(typed(none), [], 'a line for the hands is not typed');
});
