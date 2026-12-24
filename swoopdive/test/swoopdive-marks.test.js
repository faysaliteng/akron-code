'use strict';
// Jobs over many things: what is done already is known and skipped, one closed door does not end the job, and the next job hears of it.
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { createMarks, readMark, wanted } = require('../src/marks'); const { createLineReader, readLine } = require('../src/hand-lines');
const { screen, claude, claudeDriver } = require('./helpers/world')();
const text = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n'); const DAY = 86400000;

test('marks: one thing has one mark, whatever its address looks like; the newest counts; a job of the same kind hears of it, another one days later does not', () => {
  let t = Date.UTC(2026, 11, 24); const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'marks-')), 'sub', 'marks.json'); const m = createMarks({ file, now: () => t });
  const job = 'Publish SwoopDive in directories'; assert.strictEqual(m.told(job), ''); m.add({ item: 'https://www.Uneed.best/', state: 'later', why: 'in its queue', job }); m.add({ item: 'uneed.best', state: 'done', job });
  const n = m.add({ item: 'SaaSHub', state: 'skip', why: 'takes no entries from AI agents', job }); assert.deepStrictEqual(n.counts, { done: 1, skipped: 1, later: 0 }); assert.strictEqual(m.list().length, 2);
  t += 3 * DAY; const again = createMarks({ file, now: () => t }); const told = again.told('Find 20 more directories for SwoopDive'); // another process
  assert.match(told, /Done already: "uneed\.best" \(2026-12-24\)/); assert.match(told, /Could not be done: "SaaSHub" \("takes no entries from AI agents", 2026-12-24\)/); assert.match(told, /without opening it and take the next one/);
  assert.strictEqual(again.told('Work out 63 times 27'), '', 'nothing to do with it'); t += 100 * DAY; assert.strictEqual(again.told(job), '', 'after three months it is forgotten');
  if (process.platform !== 'win32') assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600); assert.strictEqual(m.add({ item: '', state: 'done' }), null); assert.strictEqual(m.add({ item: 'x', state: 'perhaps' }), null);
  const cipher = { encrypt: (x) => Buffer.from(x).toString('base64'), decrypt: (x) => Buffer.from(x, 'base64').toString() }; const sealed = path.join(path.dirname(file), 'sealed.json'); createMarks({ file: sealed, cipher }).add({ item: 'Uneed', state: 'done', job });
  const rest = fs.readFileSync(sealed, 'utf8'); assert.match(rest, /^enc:/); assert.doesNotMatch(rest, /Uneed/); assert.strictEqual(createMarks({ file: sealed, cipher }).list()[0].item, 'Uneed'); createMarks({ file: sealed }).add({ item: 'B', state: 'done' }); assert.strictEqual(fs.readFileSync(sealed, 'utf8'), rest, 'a list that cannot be opened now is not written over');
  fs.writeFileSync(file, '{ broken'); assert.deepStrictEqual(createMarks({ file }).list(), []); fs.rmSync(path.dirname(path.dirname(file)), { recursive: true, force: true });
});
test('marks: the line and the JSON way of writing one', () => {
  assert.deepStrictEqual(readMark('skip SaaSHub | wants money'), { state: 'skipped', item: 'SaaSHub', why: 'wants money' }); assert.deepStrictEqual(readLine('mark done Uneed').mark, { state: 'done', item: 'Uneed' });
  assert.deepStrictEqual(readLine('{"action":"mark","item":"Fazier","state":"later","why":"waits for a mail"}').mark, { state: 'later', item: 'Fazier', why: 'waits for a mail' }); assert.strictEqual(readLine('mark my words'), null);
  const r = createLineReader(); r.feed('click Submit\nmark done Uneed\nclick Next\nmark skip B | paid\n', true); assert.deepStrictEqual(r.marks.map((k) => [k.item, k.after]), [['Uneed', 1], ['B', 2]]); assert.strictEqual(r.steps.length, 2);
});
test('marks: through the tools the start of the next job tells them, and a mark needs no step on the screen', async () => {
  const w = screen([{ kind: 'button', label: 'Submit', x: 200, y: 100 }], { inWords: false }); const t = w.tools;
  assert.doesNotMatch(text(await t.call('swoopdive_start', { task: 'Publish SwoopDive in directories', app: 'Shop' })), /From earlier jobs/);
  const m = await t.call('swoopdive_mark', { item: 'Uneed', state: 'done' }); assert.ok(!m.isError); assert.match(text(m), /Uneed is done\. So far 1 done, 0 skipped, 0 for later\. Go on with the next one/); assert.strictEqual((await t.call('swoopdive_mark', { item: 'Uneed' , state: 'maybe' })).isError, true);
  assert.deepStrictEqual(w.did, []); await t.call('swoopdive_stop', {}); assert.match(text(await t.call('swoopdive_start', { task: 'Go on with the directories for SwoopDive', app: 'Shop' })), /Done already: "Uneed"/); await t.call('swoopdive_stop', {}); await t.close();
});
test('marks: a job in lines marks what is through, not what was not done; a closed door is no end; the next job begins with the list', async () => {
  const page = (n) => [{ kind: 'text', label: `Place ${n}`, x: 200, y: 40 }, { kind: 'button', label: `Submit ${n}`, x: 200, y: 100 }]; const w = screen(page(1));
  w.onDid = (k, hit) => { if (k === 'click' && hit && hit.label === 'Submit 1') w.set([...page(2)]); if (k === 'click' && hit && hit.label === 'Submit 3') w.set([{ kind: 'text', label: 'Thank you, all sent', x: 200, y: 40 }]); };
  const c = claude([
    'click Submit 1\nmark done Place 1\nclick Nothing of that name\nmark done Place 9\n', () => { w.set(page(3)); return 'mark skip Place 2 | costs money\n'; }, 'click Submit 3\nmark done Place 3\n', 'done Thank you, all sent | Two are done, one costs money.\n',
    (q) => { c.second = q; return 'done | Nothing is left.\n'; },
  ]);
  const d = claudeDriver(c, w.tools); const events = []; const r = await d.run({ task: 'Submit the shop to every place in the list', onEvent: (e) => events.push(e) }); assert.strictEqual(r.status, 'done', JSON.stringify(r));
  assert.deepStrictEqual(w.tools.marks.list().map((m) => [m.item, m.state]).sort(), [['Place 1', 'done'], ['Place 2', 'skipped'], ['Place 3', 'done']], 'the one behind a line that failed is not marked');
  assert.ok(events.some((e) => e.kind === 'action' && e.command === 'mark skipped "Place 2" costs money')); await d.run({ task: 'Submit the shop to the places that are left' }); assert.match(c.second, /Done already: .*"Place 1"/); assert.match(c.second, /Could not be done: "Place 2"/); d.close(); await w.tools.close();
});
test('marks: a number was asked for: the job is not over before it is reached, and whoever finds no more is believed', async () => {
  assert.deepStrictEqual(['find 100 more places to publish', 'Find 5 directories', 'wait 30 seconds, then press Save', 'work out 63 times 27', 'fill in 12.50 dollars', 'order the 2 shirts', 'reply to all mails', 'open port 8080'].map(wanted), [100, 5, 0, 0, 0, 2, 0, 0]);
  const w = screen([{ kind: 'text', label: 'Places', x: 200, y: 40 }, { kind: 'button', label: 'Submit', x: 200, y: 100 }]); const said = [];
  const c = claude(['click Submit\nmark done Place 1\ndone Places | One is done.\n', (q) => { said.push(q); return 'click Submit\nmark done Place 2\ndone Places | Two are done.\n'; }, (q) => { said.push(q); return 'done Places | Two are done, there are no more.\n'; }]);
  const d = claudeDriver(c, w.tools); const r = await d.run({ task: 'Submit the shop to 3 places' }); assert.deepStrictEqual([r.status, r.message], ['done', 'Two are done, there are no more.']);
  assert.match(said[0], /3 were asked for, and 1 are marked as done/); assert.match(said[1], /3 were asked for, and 2 are marked as done/); assert.strictEqual(w.did.filter((x) => x[0] === 'click').length, 2); d.close(); await w.tools.close();
});
