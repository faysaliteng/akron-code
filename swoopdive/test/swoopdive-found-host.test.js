'use strict';
/** Found by reading how a host (a chat program) uses the drivers: each of these went wrong once. */
const test = require('node:test'); const assert = require('node:assert'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const W = require('./helpers/world'); const { B, T, sleep } = W; const k = W(); const { createLineReader } = require('../src/hand-lines'); const { TEACH } = require('../src/line-driver');

test('host: a job whose first answer breaks off says that something was carried out already', async () => {
  const run = async (first) => { const w = k.screen([T('Cart', 200, 40), B('Alpha', 100, 100), B('Beta', 300, 100)]); const f = k.claude([(q, c, say, gone) => { if (first) say({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: first } } }); setTimeout(() => say({ type: 'result', subtype: 'error', is_error: true, result: 'Overloaded' }), 250); return null; }]); const told = []; const r = await k.claudeDriver(f, w.tools).run({ task: 'Press Alpha and Beta', app: 'Shop', onEvent: (e) => { if (e.kind === 'action') told.push(e.command); } }); return { w, r, told }; };
  const a = await run('click Alpha\nclick Beta\ncli'); assert.strictEqual(a.r.status, 'failed'); assert.strictEqual(a.r.code, 'live_error'); assert.deepStrictEqual(a.w.did.filter((x) => x[0] === 'click').map((x) => x[1]), ['Alpha']); assert.strictEqual(a.r.touched, true, 'a host must not begin this job again'); assert.deepStrictEqual([a.told.length, a.r.actions], [1, 1], a.told.join()); assert.match(a.told[0], /Alpha/);
  const b = await run(''); assert.strictEqual(b.r.touched, false, 'nothing was done: another way may take the job'); assert.strictEqual(b.r.code, 'live_error');
});

test('host: when the AI cannot be started the driver is free again and says so', async () => {
  const w = k.screen([B('Alpha', 100, 100)]); const d = k.createClaudeDriver({ entry: { command: '/x/swoopdive' }, bin: '/x/bin/claude', spawnFn: () => { throw new Error('spawn Unknown system error -86'); }, tools: () => w.tools, hands: 'lines' });
  const r = await d.run({ task: 'Press Alpha' }); assert.strictEqual(r.status, 'failed'); assert.strictEqual(r.code, 'live_error'); assert.strictEqual(r.touched, false); assert.strictEqual(d.busy(), false);
});

test('host: what the user says while the last lines are carried out is still done', async () => {
  const w = k.screen([T('Cart', 200, 40), B('Alpha', 100, 100), B('Beta', 300, 100)]); let d = null; const asked = [];
  w.onDid = (kind, hit) => { if (hit && hit.label === 'Alpha') { d.steer('and then Beta as well'); w.set([T('Ordered', 200, 40), B('Beta', 300, 100)]); } if (hit && hit.label === 'Beta') w.set([T('All sent', 200, 40)]); };
  const f = k.claude([(q) => { asked.push(q); return 'click Alpha\ndone Ordered | It is ordered.'; }, (q) => { asked.push(q); return /and then Beta/.test(q) ? 'click Beta\ndone All sent | Both are done.' : 'done Ordered | It is ordered.'; }, 'done All sent | Both are done.']);
  d = k.claudeDriver(f, w.tools); const r = await d.run({ task: 'Press Alpha', app: 'Shop' }); assert.ok(w.did.some((x) => x[1] === 'Beta'), JSON.stringify(asked.slice(1))); assert.strictEqual(r.message, 'Both are done.');
});

test('host: an answer that was asked for as a list comes whole, over several lines', async () => {
  const r = createLineReader(); r.feed('done Orders | These are the orders:\n- Lamp, 12 €\n- Open shelf, 40 €\nclick Next\n\nThat is all.', true); assert.strictEqual(r.end.say, 'These are the orders:\n- Lamp, 12 €\n- Open shelf, 40 €\nThat is all.'); assert.deepStrictEqual(r.steps, []);
  const list = Array.from({ length: 60 }, (_, i) => `- Order number ${i + 1} for somebody`).join('\n'); const w = k.screen([T('Orders', 200, 40)]); const f = k.claude([`done | All of them:\n${list}`]); const o = await k.claudeDriver(f, w.tools).run({ task: 'List all the orders' }); assert.strictEqual(o.status, 'done'); assert.ok(o.message.endsWith('Order number 60 for somebody'), o.message.slice(-80));
});

test('host: only somebody who asks to be shown how it is done gets the lesson', () => {
  for (const t of ['Write a comment under the first post', 'Kommentiere den ersten Beitrag', 'Open Numbers and add a comment to cell B2', 'comment on it', 'Escribe como título Lista']) assert.ok(!TEACH.test(t), t);
  for (const t of ['Show me how to make a table', 'Comment faire un tableau ?', 'Montre-moi comment créer un dossier', '¿Cómo puedo hacer una tabla?', 'Zeig mir, wie das geht', 'Muéstrame cómo se hace']) assert.ok(TEACH.test(t), t);
});

test('host: the tokens are told while the job runs, not only at its end', async () => {
  const w = k.screen([T('Cart', 200, 40), B('Alpha', 100, 100)]); const seen = []; const f = k.claude([(q, c, say) => { say({ type: 'stream_event', event: { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 1 } } } }); say({ type: 'stream_event', event: { type: 'message_delta', delta: {}, usage: { output_tokens: 7 } } }); return 'done | Good.'; }]);
  const r = await k.claudeDriver(f, w.tools).run({ task: 'Say good', onEvent: (e) => { if (e.kind === 'usage') seen.push(e.used); } }); assert.strictEqual(r.status, 'done'); assert.deepStrictEqual(seen, [{ in: 100, cached: 90, written: 0, out: 7, asks: 1 }]);
});

test('host: a journal under the old name goes seven days after its last line', () => {
  const { folder } = require('../src/home'); const base = fs.mkdtempSync(path.join(os.tmpdir(), 'home-')); const old = path.join(base, 'was'); fs.mkdirSync(old); const put = (f, days) => { const p = path.join(old, f); fs.writeFileSync(p, '{}\n'); const t = (Date.now() - days * 86400000) / 1000; fs.utimesSync(p, t, t); return p; };
  const a = put('journal.jsonl', 2); const b = put('journal.jsonl.1', 9); const c = put('logins.json', 90); folder(base, { old: 'was' }); assert.ok(fs.existsSync(a)); assert.ok(!fs.existsSync(b)); assert.ok(fs.existsSync(c), 'what it remembers for the user stays');
});

test('host: a word of the user that came too late for the job is handed back', async () => {
  const w = k.screen([T('Cart', 200, 40), B('Alpha', 100, 100)]); let d = null; const f = k.claude([(q, c, say, gone) => { d.steer('and then the invoice'); gone(); return undefined; }, (q, c, say, gone) => { gone(); return undefined; }]);
  d = k.claudeDriver(f, w.tools); const r = await d.run({ task: 'Press Alpha' }); assert.strictEqual(r.status, 'failed'); assert.deepStrictEqual(r.unheard, ['and then the invoice']);
});

test('host: what was said before the job reaches it whole', async () => {
  const w = k.screen([T('Cart', 200, 40)]); const asked = []; const f = k.claude([(q) => { asked.push(q); return 'done Cart | Good.'; }]); const letter = Array.from({ length: 90 }, (_, i) => `Line ${i + 1} of the letter to the landlord.`).join('\n');
  await k.claudeDriver(f, w.tools).run({ task: 'Type that letter', context: `Said in this chat before:\nYou: ${letter}` }); assert.ok(asked[0].includes(letter.slice(-300)));
});
