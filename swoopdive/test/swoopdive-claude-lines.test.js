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
test('it can ask for time to think, and gives it back: from its next answer on, and the line itself presses nothing', async () => {
  const f = fake(['think hard\nclick Next\n', 'click Next\n', 'think fast\nclick Next\n', 'think hard\n', 'done Finished | It is finished.\n']); const page = (s) => ({ content: [{ type: 'text', text: 'Done.' }], screen: s, whole: false, rich: true }); const t = desk(['"Next" button 5,5', '"Finished" text 9,9']); let n = 0; const did = [];
  t.begin = () => ({ push(s) { did.push(s); }, end: async () => page(`Part ${++n} is new.`), drop: async () => {} }); const r = await make(f, t).run({ task: 'Win the game', onEvent() {} }); assert.equal(r.status, 'done', r.message); assert.deepEqual(did.map((s) => s.action), ['click', 'click', 'click']);
  assert.deepEqual(f.made[0].heard.map((m) => (m.type === 'user' ? 'asked' : m.request.settings.effortLevel)), ['asked', 'high', 'asked', 'asked', 'low', 'asked', 'high', 'asked']);
});
test('who asks for time to think hears once that a program can work it out; nobody else does', async () => {
  const job = async (first) => { const f = fake([first, 'program again 9 s with state = "b"\n', 'done Finished | It is finished.\n']); const t = desk(['"Finished" text 9,9']); t.plays = true; const did = []; let n = 0; t.begin = () => ({ push(s) { did.push(s); }, end: async () => ({ content: [{ type: 'text', text: 'Done.' }], screen: `Part ${++n} is new.`, whole: false, rich: true }), drop: async () => {} });
    const r = await make(f, t).run({ task: 'Find the best way through it', onEvent() {} }); assert.equal(r.status, 'done', r.message); return { did, told: JSON.stringify(f.made[0].heard).split('a small program works out for you').length - 1 }; };
  const src = 'program 9 s\nlet state = "a"\nreturn state\nend program\n'; const x = await job(`think hard\n${src}`); assert.equal(x.told, 1); assert.deepEqual(x.did.map((s) => [s.when, s.change || '', s.program]), [['program', '', 'let state = "a"\nreturn state'], ['program', 'state = "b"', 'let state = "a"\nreturn state']]); assert.equal((await job(src)).told, 0);
});
test('while a program of its own is at work it has the time to think, before and after it answers at once', async () => {
  const f = fake(['click Next\n', 'click Next\n', 'click Next\n', 'done Finished | It is finished.\n']); const page = (s) => ({ content: [{ type: 'text', text: 'Done.' }], screen: s, whole: false, rich: true }); const t = desk(['"Next" button 5,5']); let n = 0; t.playing = () => n === 1 || n === 2;
  t.begin = () => ({ push() {}, end: async () => page(`Part ${++n} is new.`), drop: async () => {} }); const r = await make(f, t).run({ task: 'Go through it', onEvent() {} }); assert.equal(r.status, 'done', r.message);
  assert.deepEqual(f.made[0].heard.map((m) => (m.type === 'user' ? 'asked' : m.request.settings.effortLevel)), ['asked', 'medium', 'asked', 'asked', 'low', 'asked']);
});
test('a program that has played is written once more in peace when all is done, and kept; the next job of the kind begins with it', async () => {
  const f = fake(['program 5 s\nnext()\nend program\n', 'done Finished | It is finished.\n', 'program keep | waits first\nwait(10)\nnext()\nend program\n']); const t = desk(['"Finished" text 9,9']); t.plays = true; t.film = () => 'What was there when: "a cat jumps": 1.00-1.80. Done: 1.95 press 2.'; const kept = []; const ends = () => { const l = []; let tell = null; const thought = new Promise((r) => { tell = r; }); return { l, thought, onEvent: (e) => { if (e.kind !== 'model_text') l.push(e.kind); if (e.kind === 'afterwards' && !e.on) tell(e); } }; }; const memory = { told: '', play: null, keep: () => ({ ok: false }), keepPlay: (p) => { kept.push(p); return { ok: true, item: { text: p.note, app: '' } }; } };
  const order = `Play the marble game to its end. Watch it closely, things come quickly and are gone in a second. ${'Every marble goes into the cup of its color before it falls off the edge. '.repeat(2)}`;
  const w = ends(); const r = await make(f, t).run({ task: order, memory, onEvent: w.onEvent }); assert.equal(r.status, 'done', r.message); assert.equal(kept.length, 0, 'the answer is there before it is thought over'); assert.deepEqual([(await w.thought).kept, w.l.filter((k) => ['ended', 'afterwards', 'usage'].includes(k)).slice(-3)], [1, ['ended', 'afterwards', 'afterwards']]); assert.deepEqual(kept, [{ source: 'wait(10)\nnext()', note: 'waits first' }]);
  const heard = f.made[0].heard; const asked = heard.filter((m) => m.type === 'user').map(text); assert.match(asked[asked.length - 1], /is the one you begin with/); assert.match(asked[asked.length - 1], /What was there when: "a cat jumps": 1\.00-1\.80\. Done: 1\.95 press 2\. Compare/, 'and with it when what was there, and when it pressed'); assert.equal(heard.filter((m) => m.type !== 'user').pop().request.settings.effortLevel, 'high');
  for (const [last, old, want] of [['It is all said.\n', null, 1], ['keep program | no\n', null, 0], ['keep program | good\n', null, 1], ['It is all said.\n', { source: 'next()', note: 'old' }, 0], ['It is all said.\n', { source: 'wait(9)', note: 'old' }, 1]]) {
    kept.length = 0; const f3 = fake(['program 5 s\nnext()\nend program\n', 'done Finished | It is finished.\n', last]); const t3 = desk(['"Finished" text 9,9']); t3.plays = true; const w3 = ends(); const r3 = await make(f3, t3).run({ task: order, memory: { ...memory, play: old }, onEvent: w3.onEvent }); assert.equal(r3.status, 'done', r3.message); await w3.thought;
    assert.equal(kept.length, want, `${last} ${JSON.stringify(old)}`); if (want) assert.deepEqual(kept[0], { source: 'next()', note: /good/.test(last) ? 'good' : old ? 'old' : '' });
  }
  const f2 = fake(['program again 9 s\n', 'done Finished | It is finished.\n']); const t2 = desk(['"Finished" text 9,9']); t2.plays = true; const r2 = await make(f2, t2).run({ task: order, memory: { ...memory, play: { source: 'wait(10)\nnext()', note: 'waits first' } }, onEvent() {} }); assert.equal(r2.status, 'done', r2.message);
  const f4 = fake(['program 9 s\nclick(1, 1)\nend program\n', 'program back 9 s\n', 'program again 9 s\n', 'done Finished | It is finished.\n']); const t4 = desk(['"Finished" text 9,9']); t4.plays = true; await make(f4, t4).run({ task: order, memory: { ...memory, play: { source: 'next()', note: '' } }, onEvent() {} });
  assert.deepEqual(t4.calls.filter(([n]) => n === 'swoopdive_steps').flatMap(([, x]) => x.steps).map((s) => s.program), ['click(1, 1)', 'next()', 'next()'], 'back to the kept one, and again is then that one');
  const steps = t2.calls.filter(([n]) => n === 'swoopdive_steps').flatMap(([, x]) => x.steps); assert.ok(steps.some((s) => s.program === 'wait(10)\nnext()' && s.ms === 9000), JSON.stringify(steps)); assert.match(f2.made[0].heard.filter((m) => m.type === 'user').map(text).join('\n'), /from it you kept this program of your own, with this note: "waits first"/);
});
test('a question that gets stuck goes to another process, with all that the first one knew', async () => {
  const f = fake(['click Next\n', () => {}, 'done Finished | It is finished.\n']); const t = desk(['"Next" button 5,5', '"Finished" text 9,9']); const t0 = Date.now(); const r = await make(f, t, { slowMs: 60 }).run({ task: 'Go on to the end' });
  assert.equal(r.status, 'done', r.message); assert.ok(Date.now() - t0 < 3000); assert.equal(f.made.length, 2); const said = f.made[1].heard.filter((m) => m.type === 'user').map(text); assert.equal(said.length, 1); assert.match(said[0], /Go on to the end/); assert.match(said[0], /The lines you wrote last:\nclick Next/); assert.match(said[0], /"Finished" text/); assert.ok(f.made[0].ended, 'the stuck one is closed');
  assert.equal(t.calls.filter(([n]) => n === 'swoopdive_steps').length, 1, 'nothing is done twice');
});
test('when the first one does begin after all, sooner than the second, it goes on with the job and the second is closed', async () => {
  const answer = (say, words) => { say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: words } } }); say({ type: 'result', subtype: 'success', result: words }); };
  const f = fake(['click Next\n', (c, say) => setTimeout(() => answer(say, 'done Finished | It is finished.\n'), 160), () => {}]); const t = desk(['"Next" button 5,5', '"Finished" text 9,9']); const d = make(f, t, { slowMs: 60 }); const r = await d.run({ task: 'Go on to the end' });
  assert.equal(r.status, 'done', r.message); const asked = (c) => c.heard.some((m) => m.type === 'user'); assert.ok(f.made.filter(asked).length >= 2, 'a second one was asked'); assert.ok(f.made.filter(asked).every((c) => c.ended), 'and none that was asked is left over');
  assert.ok(f.made.filter((c) => !c.ended).length <= 1, 'one that nobody asked may stand ready for the next job'); d.close(); assert.ok(f.made.every((c) => c.ended), 'and goes with the driver'); assert.equal(t.calls.filter(([n]) => n === 'swoopdive_steps').length, 1, 'nothing is done twice');
});
test('an answer that came too late is not carried out, and it is told so, since it remembers what it wrote', async () => {
  const f = fake([(c, say) => setTimeout(() => { say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'type hello\n' } } }); say({ type: 'result', subtype: 'success', result: 'type hello' }); }, 60), 'done Finished | It is finished.\n']); const t = desk(['"Name" field 5,5']); let n = 0;
  t.news = () => { const x = n++ ? null : { content: [{ type: 'text', text: 'Done.' }], screen: 'Screen 2, all of it:\n"Finished" text 9,9', whole: true, rich: true }; const done = new Promise((r) => setTimeout(() => r(x), 10)); return { done, quiet: () => done }; };
  const r = await make(f, t).run({ task: 'x' }); assert.equal(r.status, 'done', r.message); const said = f.made[0].heard.filter((m) => m.type === 'user').map(text); assert.equal(said.length, 2); assert.match(said[1], /not one line of it was carried out/); assert.match(said[1], /"Finished" text/); assert.equal(t.calls.filter(([k]) => k === 'swoopdive_steps').length, 0);
});
test('an answer that only makes ready what is to be done at a moment holds on the next screen as well; one that clicks does not', async () => {
  const order = 'Watch the film in the window. Press the key 1 when the door opens. Press the key 2 as soon as the lamp goes out. Press each of them once each time that it happens, do not press anything else, and go on like that until the film is over.';
  for (const [first, kept] of [['when seen the door opens always: key 1\nwhen seen the lamp goes out always: key 2\nlook\n', true], ['when blue 100 200 > 300 200 always: key a s d\nlook\n', true], ['click Next\n', false], ['type hello\n', false]]) {
    const f = fake([(c, say) => setTimeout(() => { for (const x of first.match(/[^\n]*\n/g)) say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: x } } }); say({ type: 'result', subtype: 'success', result: first }); }, 60), 'done Finished | It is finished.\n']); const t = desk(['"Name" field 5,5']); let n = 0;
    t.news = () => { const x = n++ ? null : { content: [{ type: 'text', text: 'Done.' }], screen: 'Screen 2, all of it:\n"Finished" text 9,9', whole: true, rich: true }; const done = new Promise((r) => setTimeout(() => r(x), 10)); return { done, quiet: () => done }; };
    await make(f, t).run({ task: order }); const said = f.made[0].heard.filter((m) => m.type === 'user').map(text); if (kept) { assert.doesNotMatch(said[1], /not one line of it was carried out/); if (/seen/.test(first)) assert.match(said[1], /when seen the door opens/); } else assert.match(said[1], /not one line of it was carried out/);
  }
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
test('a result that was never seen on the screen is not told as if it had been: the app hears what was missing', async () => {
  const f = fake(['click Next\n', 'done Finished | It is finished.\n']); const t = desk(['"Next" button 5,5', '"Nothing" text 9,9']); const call = t.call; t.call = async (name, a) => (name === 'swoopdive_finish' ? { content: [{ type: 'text', text: 'Job ended (done): Finished (not confirmed: Finished was not found on the screen) [1 actions, 0.1 s]' }] } : call(name, a));
  const seen = []; const r = await make(f, t).run({ task: 'Go on', onEvent: (e) => { if (e.kind === 'not_seen') seen.push(e.what); } }); assert.deepEqual([r.status, r.message, seen], ['done', 'It is finished.', ['Finished']]);
});

test('every AI is told where the passwords lie: in SwoopDive itself, and not in the browser', () => {
  const lines = require('../src/line-driver'); const text = Object.values(lines).filter((x) => typeof x === 'string').join('\n') + require('fs').readFileSync(require('path').join(__dirname, '../src/claude-driver.js'), 'utf8') + require('fs').readFileSync(require('path').join(__dirname, '../src/live-loop.js'), 'utf8');
  assert.strictEqual((text.match(/own password manager, which opens by itself in the password field/g) || []).length >= 2, true); assert.match(text, /unless the user names that one/);
});

test('the end is written as a sentence, in other words each time: what of it stands on the screen proves it, and nobody is asked again and again', async () => {
  const run = async (ends) => { const f = fake(['click Create\n', ...ends]); const page = '"Invite: contribute #4" text 9,9'; const t = desk(['"Create" button 5,5', page]); const has = (x) => page.toLowerCase().includes(String(x).toLowerCase()); t.shows = has; const was = t.call; const asked = [];
    t.call = async (name, a) => { if (name !== 'swoopdive_finish') return was(name, a); asked.push(a); return a.expect && !has(a.expect) ? { content: [{ type: 'text', text: `Not done yet: "${a.expect}" is not on the screen.` }], screen: page, whole: true, rich: true } : was(name, a); }; const r = await make(f, t).run({ task: 'Invite them' }); return { r, asked }; };
  const one = await run(['done Invite: contribute #4 is open in the project, so all three are sent: issues #9 and #128 went before.\n', 'done It is there | Never asked.\n']); assert.equal(one.r.status, 'done', one.r.message); assert.match(one.r.message, /all three are sent/); assert.deepEqual(one.asked.map((a) => a.expect), ['Invite: contribute #4']);
  const two = await run(['done All three of them have got their message from me now.\n', 'done The three messages are out and nothing is left to do.\n', 'done Everybody has been invited, that was the whole job.\n', 'done And once more.\n']); assert.equal(two.r.status, 'done', two.r.message); assert.equal(two.asked.length, 2, 'said twice, in whatever words, it is believed');
});
test('"done" is not passed on when nothing was done, because the lines that should have done it could not be read', async () => {
  const bad = '{"action":"picture","x":80,"y":\n\ndone The screenshot is pasted under the last line.\n'; const f = fake([bad, bad, bad, bad, bad]); const r = await make(f, desk(['"Text of the mail" text area 5,5'])).run({ task: 'Put a screenshot into the mail' });
  assert.equal(r.status, 'failed', r.message); assert.match(r.message, /^Nothing was done on the screen/); assert.match(r.message, /“The screenshot is pasted under the last line\.”/); const said = f.made[0].heard.filter((m) => m.type === 'user').map(text); assert.match(said[1], /nothing has been done on the screen in this job/); assert.match(said[1], /"action":"picture"/, 'it hears which line it was');
  const g = fake([bad, 'click Next\n', 'done Finished | It is there.\n']); const q = await make(g, desk(['"Next" button 5,5', '"Finished" text 9,9'])).run({ task: 'Put a screenshot into the mail' }); assert.equal(q.status, 'done', q.message); assert.match(q.message, /it is there/i, 'who then does it is through');
  const h = fake(['done | July was the best month.\n']); const z = await make(h, desk(['"July" text 5,5'])).run({ task: 'Which month was the best?' }); assert.equal(z.status, 'done'); assert.equal(z.message, 'July was the best month.', 'an answer that needs no hands is an answer');
});

test('where one thing has to be kept in sight it begins with lines at once: how programs are written is told only when it asks, and it never waits for the end', async () => {
  const f = fake(['click Start\nwait Results\n', 'follow 300 200 click at "Pick now"\n', 'how program\n', 'done Finished | It is finished.\n']); const t = desk(['"Finished" text 9,9']); t.plays = true; const did = []; let n = 0; t.begin = () => ({ push(s) { did.push(s); }, end: async () => ({ content: [{ type: 'text', text: 'Done.' }], screen: `Part ${++n} is new.`, whole: false, rich: true }), drop: async () => {} });
  const task = 'Click Start once. A coin is shown for a moment under one of several cards that look the same. Remember which card hides it and keep track of that card while they change places, and click it when they have come to rest.'; const r = await make(f, t).run({ task, onEvent() {} }); assert.equal(r.status, 'done', r.message);
  const asked = f.made[0].heard.filter((m) => m.type === 'user').map((m) => JSON.stringify(m)); const at = (s) => asked.findIndex((x) => x.includes(s)); assert.equal(at('begin at once'), 0); assert.equal(at('you may write a small program'), 3, 'only after it has asked');
  assert.deepEqual(did.map((s) => [s.action, s.text || '', s.ms && s.ms <= 1200 ? 'short' : '', s.cue || '']), [['click', '', '', ''], ['wait', '', 'short', ''], ['react', '', '', 'Pick now']]);
});
