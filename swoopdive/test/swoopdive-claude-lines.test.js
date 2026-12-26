'use strict';
require('./helpers/seal');
/** Jobs in the hand language through Claude Code: one process for the whole job, lines carried out while they are written. A made-up `claude` and made-up tools play their parts. */
const test = require('node:test'); const assert = require('node:assert'); const { EventEmitter } = require('node:events'); const fs = require('node:fs');
const { createClaudeDriver } = require('../src/claude-driver');

function fake(answers) {
  const made = []; let n = 0;
  const spawnFn = (cmd, args, opt) => {
    const c = new EventEmitter(); c.args = args; c.opt = opt; c.heard = []; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdout.setEncoding = c.stderr.setEncoding = () => {};
    const gone = () => { if (!c.dead) { c.dead = true; setImmediate(() => c.emit('close', 0)); } }; const say = (m) => { if (!c.dead) c.stdout.emit('data', `${JSON.stringify(m)}\n`); };
    const write = (l) => {
      const m = JSON.parse(l); c.heard.push(m); if (m.type !== 'user') return; const a = answers[Math.min(n++, answers.length - 1)];
      if (typeof a === 'function') return a(c, say, gone);
      setImmediate(() => { for (const x of a.match(/[^\n]*\n|[^\n]+$/g) || []) say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: x } } }); say({ type: 'result', subtype: 'success', result: a }); });
    };
    c.stdin = { on() {}, end() { c.ended = true; gone(); }, write }; c.kill = gone; const at = args.indexOf('--system-prompt-file'); c.rules = fs.readFileSync(args[at + 1], 'utf8'); made.push(c); return c;
  };
  return { made, spawnFn };
}
function desk(screens) {
  const calls = []; let n = 0; const next = () => { const s = screens[Math.min(n++, screens.length - 1)]; return { content: [{ type: 'text', text: 'Done.' }], screen: `Screen ${n}, all of it:\n${s}`, whole: true, rich: true }; };
  return { calls, news: () => ({ done: Promise.resolve(null), quiet: async () => null }), anew() {}, begin: (name) => { const c = [name, { steps: [] }]; calls.push(c); return { push: (s) => c[1].steps.push(s), end: async (a) => { c[1] = { ...a, steps: c[1].steps }; return next(); }, drop: async () => {} }; },
    call: async (name, a) => { calls.push([name, a]); return name === 'swoopdive_finish' ? { content: [{ type: 'text', text: 'Job ended (done): it is there. [1 actions, 0.1 s]' }] } : name === 'swoopdive_stop' ? { content: [{ type: 'text', text: 'Stopped.' }] } : next(); } };
}
const text = (m) => m.message.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n');
const make = (f, t, o = {}) => createClaudeDriver({ entry: { command: '/x/swoopdive' }, bin: '/x/bin/claude', spawnFn: f.spawnFn, tools: () => t, hands: 'lines', ...o });

test('one process for the whole job, the rules in a file, no tools for it, and each look only once', async () => {
  const f = fake(['click Next\n', 'done Finished | It is finished.\n']); const t = desk(['"Next" button 5,5', '"Finished" text 9,9']); const d = make(f, t); const seen = []; const r = await d.run({ task: 'Go on; rm -rf /', onEvent: (e) => seen.push(e.kind) });
  assert.equal(r.status, 'done', r.message); assert.equal(r.message, 'It is finished.'); assert.equal(f.made.length, 1); const c = f.made[0]; assert.equal(c.args[c.args.indexOf('--tools') + 1], ''); assert.ok(!c.args.join(' ').includes('rm -rf'), 'the job is on no command line'); assert.match(c.rules, /You write only lines like these/);
  const said = c.heard.filter((m) => m.type === 'user').map(text); assert.equal(said.length, 2); assert.match(said[0], /Go on; rm -rf/); assert.match(said[0], /"Next" button/); assert.doesNotMatch(said[1], /"Next" button|rm -rf/, 'what it knows is not said again'); assert.match(said[1], /"Finished" text/);
  assert.deepEqual(t.calls.find(([n]) => n === 'swoopdive_steps')[1].steps, [{ action: 'click', name: 'Next' }]); assert.ok(seen.includes('started') && seen.includes('ended')); assert.equal(d.busy(), false); assert.ok(c.ended);
});
test('a fault of Claude Code ends the job with a plain sentence, not with a fault of ours', async () => {
  const f = fake([(c, say) => setImmediate(() => say({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'API Error: overloaded' }))]); const r = await make(f, desk(['"Next" button 5,5'])).run({ task: 'x' });
  assert.equal(r.status, 'failed'); assert.doesNotMatch(r.message, /is not a function|undefined/); assert.ok(r.message.length > 5);
  const g = fake([(c, say, gone) => { c.stderr.emit('data', 'Please run /login'); gone(); }]); const q = await make(g, desk(['"Next" button 5,5'])).run({ task: 'x' }); assert.equal(q.status, 'failed'); assert.doesNotMatch(q.message, /is not a function|undefined/);
});
test('it thinks harder only when it wants to give up, and only until another page is there', async () => {
  const f = fake(['click Next\n', 'stop I cannot find the way.', 'click Next\n', 'click Next\n', 'done Finished | It is finished.\n']); const page = (s, whole) => ({ content: [{ type: 'text', text: 'Done.' }], screen: s, whole, rich: true }); const t = desk(['"Next" button 5,5']); let n = 0;
  t.begin = () => ({ push() {}, end: async () => [page('A part is new.', false), page('A part is new again.', false), page('Another page.', true)][n++], drop: async () => {} });
  const r = await make(f, t).run({ task: 'Go through it', onEvent() {} }); assert.equal(r.status, 'done', r.message); assert.equal(f.made.length, 1); assert.equal(f.made[0].args[f.made[0].args.indexOf('--effort') + 1], 'low');
  const all = f.made[0].heard.map((m) => (m.type === 'user' ? 'asked' : m.request.settings.effortLevel)); assert.deepEqual(all, ['asked', 'asked', 'high', 'asked', 'asked', 'low', 'asked']); assert.ok(f.made[0].heard.filter((m) => m.type !== 'user').every((m) => m.type === 'control_request' && m.request.subtype === 'apply_flag_settings'));
});
test('a question that gets stuck goes to another process, with all that the first one knew', async () => {
  const f = fake(['click Next\n', () => {}, 'done Finished | It is finished.\n']); const t = desk(['"Next" button 5,5', '"Finished" text 9,9']); const t0 = Date.now(); const r = await make(f, t, { slowMs: 60 }).run({ task: 'Go on to the end' });
  assert.equal(r.status, 'done', r.message); assert.ok(Date.now() - t0 < 3000); assert.equal(f.made.length, 2); const said = f.made[1].heard.filter((m) => m.type === 'user').map(text); assert.equal(said.length, 1); assert.match(said[0], /Go on to the end/); assert.match(said[0], /The lines you wrote last:\nclick Next/); assert.match(said[0], /"Finished" text/); assert.ok(f.made[0].ended, 'the stuck one is closed');
  assert.equal(t.calls.filter(([n]) => n === 'swoopdive_steps').length, 1, 'nothing is done twice');
});
test('when the first one does begin after all, sooner than the second, it goes on with the job and the second is closed', async () => {
  const answer = (say, words) => { say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: words } } }); say({ type: 'result', subtype: 'success', result: words }); };
  const f = fake(['click Next\n', (c, say) => setTimeout(() => answer(say, 'done Finished | It is finished.\n'), 160), () => {}]); const t = desk(['"Next" button 5,5', '"Finished" text 9,9']); const r = await make(f, t, { slowMs: 60 }).run({ task: 'Go on to the end' });
  assert.equal(r.status, 'done', r.message); assert.ok(f.made.length >= 2, 'a second one was asked'); assert.ok(f.made.every((c) => c.ended), 'and none is left over'); assert.equal(t.calls.filter(([n]) => n === 'swoopdive_steps').length, 1, 'nothing is done twice');
});
test('an answer that came too late is not carried out, and it is told so, since it remembers what it wrote', async () => {
  const f = fake([(c, say) => setTimeout(() => { say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'type hello\n' } } }); say({ type: 'result', subtype: 'success', result: 'type hello' }); }, 60), 'done Finished | It is finished.\n']); const t = desk(['"Name" field 5,5']); let n = 0;
  t.news = () => { const x = n++ ? null : { content: [{ type: 'text', text: 'Done.' }], screen: 'Screen 2, all of it:\n"Finished" text 9,9', whole: true, rich: true }; const done = new Promise((r) => setTimeout(() => r(x), 10)); return { done, quiet: () => done }; };
  const r = await make(f, t).run({ task: 'x' }); assert.equal(r.status, 'done', r.message); const said = f.made[0].heard.filter((m) => m.type === 'user').map(text); assert.equal(said.length, 2); assert.match(said[1], /not one line of it was carried out/); assert.match(said[1], /"Finished" text/); assert.equal(t.calls.filter(([k]) => k === 'swoopdive_steps').length, 0);
});
test('stop ends it at once, and a word in between reaches it with the next look', async () => {
  let d = null; const f = fake([(c, say) => { d.steer('take the blue one'); setImmediate(() => { say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'click Next\n' } } }); say({ type: 'result', subtype: 'success', result: 'click Next' }); }); }, () => { d.stop(); }]);
  const t = desk(['"Next" button 5,5', '"Other" button 6,6']); d = make(f, t); const r = await d.run({ task: 'x' }); assert.equal(r.status, 'stopped'); const said = f.made[0].heard.filter((m) => m.type === 'user').map(text); assert.match(said[1], /The user says now: take the blue one/); assert.equal(d.busy(), false);
});
test('who wants to be shown how it is done is served the other way', async () => {
  const f = fake([(c, say) => setImmediate(() => say({ type: 'result', subtype: 'success', result: 'Look here.' }))]); const d = make(f, desk(['"Next" button 5,5'])); let here = null; await d.run({ task: 'show me how to print', onEvent: (e) => { if (e.kind === 'started') here = d.here(); } }); assert.equal(here, false); assert.ok(f.made[0].args.includes('--allowedTools'));
});

test('a step in the terminal says why it was not done', () => {
  const { told } = require('../src/claude-driver');
  assert.equal(told({ ok: true, command: 'press win+r' }, 7040), '   7.0 s  press win+r');
  assert.equal(told({ ok: false, command: 'press win+r', why: 'the window\n in front belongs to the lock screen' }, 7040), '   7.0 s  not done: press win+r (the window in front belongs to the lock screen)');
  assert.equal(told({ ok: false, command: 'click OK' }, 100), '   0.1 s  not done: click OK');
});

test('an answer that SwoopDive breaks off itself is told as such: the AI does not end the job because "the user interrupted"', async () => {
  // The first answer never comes to its end: the screen becomes another one meanwhile, and the answer is let go. The program says so with "interrupted by user".
  const slow = (c, say) => { const w = c.stdin.write; c.stdin.write = (l) => { const m = JSON.parse(l); if (m.type === 'control_request' && m.request.subtype === 'interrupt') { c.heard.push(m); c.stdin.write = w; setImmediate(() => say({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '[Request interrupted by user]' })); } else w(l); }; };
  const f = fake([slow, 'click Go on\n', 'done It is there | It is there.\n']); const t = desk(['"Next" button 5,5', '"Go on" button 7,7', '"It is there" text 9,9']); let n = 0;
  t.news = () => { const x = n++ ? null : { content: [{ type: 'text', text: 'Done.' }], screen: 'Screen 2, all of it:\n"Go on" button 7,7', whole: true, rich: true }; const done = new Promise((r) => setTimeout(() => r(x), 10)); return { done, quiet: () => done }; };
  const r = await make(f, t).run({ task: 'go on' }); assert.equal(r.status, 'done', r.message); const c = f.made[0]; assert.ok(c.heard.some((m) => m.type === 'control_request' && m.request.subtype === 'interrupt'), 'it was broken off');
  const said = c.heard.filter((m) => m.type === 'user').map(text); assert.match(said[1], /^\(SwoopDive broke off your last answer itself.*The user has not interrupted anything/, 'nobody interrupted'); assert.ok(said.slice(2).every((x) => !/broke off your last answer itself/.test(x)), 'told once');
});
