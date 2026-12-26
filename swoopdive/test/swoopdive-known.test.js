'use strict';
require('./helpers/seal');
/** A known job begins while the AI is still asked: which orders and which steps, that everything else waits, and what happens when it is different this time. */
const test = require('node:test'); const assert = require('node:assert');
const { startFor, startOf, differs, leads } = require('../src/known'); const { createMemory } = require('../src/memory'); const { world, sleep } = { world: require('./helpers/world'), sleep: require('./helpers/world').sleep }; const { B, T } = require('./helpers/world');
const click = (name) => ({ action: 'click', name }); const open = (app) => ({ action: 'open', app }); const WAY = [open('Shop'), click('Reports'), click('Kim'), { action: 'type', text: '…' }, click('Send')];
const kept = (o = {}) => ({ id: 'w1', task: 'write the report for Kim in the shop', app: 'Shop', way: WAY, times: 2, sure: 2, missed: 0, slips: 0, ...o });

test('known: only the same order but for names and numbers counts as known', () => {
  for (const [a, b, gone] of [['write to Kim that I am late', 'write to Robin that I am late', ['robin']], ['show me 5 photos of Rome', 'show me 12 photos of Rome', ['12']], ['search for "red shoes" in the shop', 'search for "blue hats" in the shop', ['blue', 'hats']], ['今週の予定を見せて', '今週の予定を見せて', []], ['रिपोर्ट 3 खोलो और दिखाओ', 'रिपोर्ट 4 खोलो और दिखाओ', ['4']]]) assert.deepStrictEqual(differs(a, b), gone, a);
  for (const [a, b] of [['do not write to Kim today', 'write to Kim today'], ['yes', 'yes'], ['send it', 'send it'], ['delete the sales report', 'export the sales report'], ['export the sales report as PDF', 'export the costs report as PDF'], ['प्रिया को चिट्ठी लिखो', 'राहुल को चिट्ठी लिखो']]) assert.strictEqual(differs(a, b), null, a);
});

test('known: only steps that lead somewhere are done in advance; the first other one ends it', () => {
  for (const n of ['Inbox', 'Rechnungen', 'Kalender', 'New message', 'Reports 2026', 'रिपोर्ट', '予定表']) assert.ok(leads(n), n);
  for (const n of ['Send', 'Senden', 'भेजें', 'Pay now', 'Kaufen', 'Delete', 'Löschen', 'Close', 'Schließen', 'Save', 'Guardar', 'OK', 'Yes', 'Ja', 'Continue', 'Weiter', 'Suivant', 'Sign in', 'Anmelden', 'Call', 'Anrufen', 'Join', 'Accept', 'Aceptar', 'Подтвердить', '确认', '保存', 'বন্ধ করুন', 'बंद करें', 'إغلاق', 'Follow', 'Archive', 'Print', 'File > Close', 'Record', 'Upload', '', 'Sign out', 'Log Out', 'Go live', 'End meeting', 'Decline', 'Restart', 'Unlock', 'Deploy', 'Check in', 'Herunterfahren', 'Auflegen', 'Jetzt buchen', 'Freigeben', 'Raccrocher', 'Réserver', 'Colgar', 'Prenota', 'Bonifico', 'Отклонить', 'Забронировать', '登出', '预订', '拒绝', '振込', '予約', '거절', 'حجز', 'साइन आउट', 'বুক করুন']) assert.ok(!leads(n), n);
  const names = (way) => startOf(way).map((s) => s.app || s.name || s.combo || s.text); assert.deepStrictEqual(names(WAY), ['Shop', 'Reports', 'Kim']); assert.deepStrictEqual(names([click('Reports')]), [], 'it begins with an app or not at all');
  for (const s of [{ action: 'click', name: 'List', clicks: 2 }, { action: 'click', name: 'List', button: 'right' }, { action: 'click', name: 'List', hold: 'cmd' }, { action: 'click', name: 'List', if: 'x' }, { action: 'click', name: 'List', on: true }, { action: 'key', combo: 'cmd+w' }, { action: 'key', combo: 'return' }, { action: 'key', combo: 'escape' }, { action: 'type', text: 'hello' }, { action: 'type', text: 'example.com\n' }, open('https://a.example/out?user=1'), open('mailto:a@b.example'), { action: 'scroll', name: 'List' }, { action: 'click', name: 'List', press: 600 }]) assert.strictEqual(startOf([open('Shop'), s, click('Reports')]).length, 1, JSON.stringify(s));
  assert.deepStrictEqual(names([open('Safari'), { action: 'key', combo: 'cmd+l' }, { action: 'type', text: 'news.example.com\n' }, click('Reports')]), ['Safari', 'cmd+l', 'news.example.com\n', 'Reports']); assert.ok(startOf([open('Shop'), ...Array.from({ length: 20 }, (_, i) => click(`List ${i}`))]).length <= 6);
});

test('known: it went well twice in the same way, no miss, no word of the last time in a step, and the talk is not about another app', () => {
  const s = startFor('write the report for Robin in the shop', [kept()]); assert.deepStrictEqual(s.lines, ['open Shop', 'click Reports'], 'not the one whose name is another now'); assert.match(s.hint, /being done right now/); assert.strictEqual(startFor('write the report for Kim in the shop', [kept()]).lines.length, 3);
  for (const o of [{ sure: 1 }, { sure: undefined }, { missed: 1 }, { slips: 2 }, { way: [click('Reports')] }, { task: 'print the report for Kim in the shop' }]) assert.strictEqual(startFor('write the report for Kim in the shop', [kept(o)]), null, JSON.stringify(o));
  assert.strictEqual(startFor('answer the question from Kim', [kept({ task: 'answer the question from Kim' })], { last: 'Mail' }), null); assert.ok(startFor('write the report for Kim in the shop', [kept()], { last: 'Mail' }), 'the order names the app');
  const page = kept({ task: 'read the news on daily.example.com', way: [open('https://daily.example.com'), click('World')] }); assert.ok(startFor('read the news on daily.example.com', [page])); assert.strictEqual(startFor('read the news on other.example.com', [page]), null); assert.strictEqual(startFor('read the news to me today', [{ ...page, task: 'read the news to me today' }]), null, 'an address that does not stand in the order is for the AI');
  let file = null; const m = createMemory({ read: () => file && JSON.parse(file), write: (x) => { file = JSON.stringify(x); } }); const task = 'write the report for Kim in the shop'; const learn = (way) => m.learn({ task, way, ms: 100 }); learn(WAY); assert.strictEqual(m.starts(task), null); learn([open('Shop'), click('Lists'), click('Kim'), click('Next')]); assert.strictEqual(m.starts(task), null, 'twice well, but not in the same way'); learn([open('Shop'), click('Lists'), click('Kim'), click('Next')]); assert.strictEqual(m.starts(task).lines.length, 3);
  const id = m.starts(task).id; assert.strictEqual(m.slipped(id), false); learn([open('Shop'), click('Lists'), click('Kim'), click('Next')]); assert.ok(m.starts(task)); assert.strictEqual(m.slipped(id), true); learn([open('Shop'), click('Lists'), click('Kim'), click('Next')]); assert.strictEqual(m.starts(task), null, 'after two differences it waits for the AI'); assert.strictEqual(createMemory({ read: () => JSON.parse(file) }).starts(task), null, 'also after a new start');
});

/** The real tools and the real live loop on a made-up shop: Reports leads to a list, a name in it to a letter. */
function shop({ odd = null, slow = 0 } = {}) {
  const w = world().screen([B('Reports', 100, 60), B('Lists', 200, 60), T('Welcome', 400, 200)]); w.onDid = (k, hit) => { if (k !== 'click' || !hit) return; const to = { Reports: [B('Reports', 100, 60), B('Lists', 200, 60), T('All the reports', 400, 100), ...(odd || [B('Kim', 400, 160), B('Robin', 400, 200)])], Kim: [B('Reports', 100, 60), T('Letter to Kim', 400, 100), B('Green paper', 400, 200)], 'Green paper': [T('Letter to Kim', 400, 100), T('It is green now', 400, 200)] }[hit.label]; if (to) setTimeout(() => w.set(to), slow); }; return w;
}
const lab = (w) => w.did.filter((d) => d[0] === 'click').map((d) => d[1]); const known = (o = {}, x = {}) => () => { const s = startFor('write the report for Kim in the shop', [kept({ way: [open('Shop'), click('Reports'), click('Kim'), { action: 'type', text: '…' }, click('Green paper')], ...o })]); return s && { ...s, slipped: () => { x.slips = (x.slips || 0) + 1; } }; };
const TASK = 'write the report for Kim in the shop';

test('known: the hands are at work while the AI is still thinking; its lines come after that, and what it writes once more is left out', async () => {
  const w = shop(); const events = []; const f = world().claude([async (q) => { assert.match(q, /being done right now, while you read this: open Shop \/ click Reports \/ click Kim/); for (let i = 0; i < 200 && lab(w).length < 2; i++) await sleep(10); assert.deepStrictEqual(lab(w), ['Reports', 'Kim'], 'before a word of the answer'); return 'click Kim\nclick Green paper\ndone It is green now | The letter is green.'; }]);
  const r = await world().claudeDriver(f, w.tools).run({ task: TASK, known: known(), onEvent: (e) => events.push(e) }); assert.strictEqual(r.status, 'done', r.message); assert.deepStrictEqual(lab(w), ['Reports', 'Kim', 'Green paper']); assert.strictEqual(f.asked.length, 1); assert.deepStrictEqual(events.filter((e) => e.kind === 'action').map((e) => [e.command, !!e.known, e.ok]), [['open Shop', true, true], ['click Reports', true, true], ['click Kim', true, true], ['click Green paper', false, true]]);
  assert.deepStrictEqual(r.way.map((s) => s.app || s.name), ['Shop', 'Reports', 'Kim', 'Green paper'], 'the whole way is kept again'); assert.strictEqual(r.actions, 4);
});

test('known: at the first difference it stops, the answer for the other screen does not count, and the AI hears what was done', async () => {
  const w = shop({ odd: [B('Robin', 400, 200)] }); const x = {}; let broken = false; const f = world().claude([async (q, c) => { c.onControl = () => { broken = true; }; await sleep(6000); return 'click Green paper\nclick Robin\n'; }, (q) => { assert.match(q, /Done already, before you were asked, as the last times: open Shop \/ click Reports\. Then this one did not work: click Kim/); assert.match(q, /Robin/); return 'click Lists\ndone Welcome | x'; }, 'stop Kim is not in the list.', 'stop Kim is not in the list.']);
  const r = await world().claudeDriver(f, w.tools).run({ task: TASK, known: known({}, x) }); assert.ok(!lab(w).includes('Green paper') && !lab(w).includes('Robin'), lab(w).join()); assert.strictEqual(lab(w)[0], 'Reports'); assert.strictEqual(x.slips, 1); assert.ok(f.asked.length >= 2); assert.strictEqual(r.status, 'failed'); assert.ok(!r.way); void broken;
});

test('known: what would need a yes is refused in advance by the hands themselves, whatever the kept way calls it', async () => {
  for (const [name, more] of [['Reports', { label: 'Send the reports' }], ['Reports', { label: 'Reports: delete all' }]]) {
    const w = world().screen([B(more.label, 100, 60), T('Welcome', 400, 200)]); const f = world().claude(['stop That is another page.', 'stop That is another page.']); await world().claudeDriver(f, w.tools).run({ task: TASK, known: () => ({ id: 'x', steps: [open('Shop'), click(more.label)], lines: ['open Shop', `click ${more.label}`], hint: '(hint)' }) }); assert.deepStrictEqual(lab(w), [], name); assert.match(f.asked[1] || '', /not done in advance/);
  }
});

test('known: a stop ends it at once, and a question of the AI after it needs no proof on the screen', async () => {
  const w = shop({ slow: 400 }); const f = world().claude([async () => { await sleep(3000); return 'done | x'; }]); const d = world().claudeDriver(f, w.tools); const p = d.run({ task: TASK, known: known() }); for (let i = 0; i < 300 && !lab(w).length; i++) await sleep(5); d.stop(); const r = await p; assert.strictEqual(r.status, 'stopped'); assert.ok(!lab(w).includes('Kim'));
  const v = shop(); const g = world().claude(['done | Which report do you mean, the one of May or the one of June?']); const e = await world().claudeDriver(g, v.tools).run({ task: TASK, known: known() }); assert.deepStrictEqual([e.status, g.asked.length], ['done', 1]); assert.match(e.message, /May or the one of June/);
  const u = shop(); const h = world().claude(['done | The letter is written.', 'click Green paper\ndone It is green now | The letter is green.']); const k = await world().claudeDriver(h, u.tools).run({ task: TASK, known: known() }); assert.strictEqual(k.status, 'done'); assert.strictEqual(h.asked.length, 2, 'that it is done has to be seen');
});

test('known: not with files or words that came along, and without it everything is as before', async () => {
  const w = shop(); const f = world().claude([async (q) => { await sleep(300); assert.deepStrictEqual(lab(w), []); assert.doesNotMatch(q, /right now/); return 'stop no'; }, 'stop no']); await world().claudeDriver(f, w.tools).run({ task: TASK, known: known(), files: { text: 'A file.', own: true, pictures: [] } }); const v = shop(); const g = world().claude([async () => { await sleep(300); assert.deepStrictEqual(lab(v), []); return 'stop no'; }, 'stop no']); await world().claudeDriver(g, v.tools).run({ task: TASK, known: () => null });
});
