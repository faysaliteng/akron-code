'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 66: a check-in's result lands in the teammate's chat (electron/teammate-checkins.js and
// src/utils/teammateInbox.js): memory applied, last check-in kept, inbox taken once, unread mark,
// the "Memory updated" line after a turn, the list lines. Temp AUTOBOT_HOME only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tm-ci-'));
process.env.AUTOBOT_HOME = path.join(base, 'home');
const tm = require('../electron/teammates');
const CI = require('../electron/teammate-checkins');
const events = require('../electron/teammate-events');
test.after(() => { events.bind(null); fs.rmSync(base, { recursive: true, force: true }); });

const root = path.join(__dirname, '..');
// Bundled, not transformed alone: teammateInbox.js imports intl.js for its dates (hunt 59 r4, item 13).
function loadEsm(rel) {
  const code = require('esbuild').buildSync({ entryPoints: [path.join(root, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', loader: { '.js': 'jsx' }, jsx: 'transform', logLevel: 'silent' }).outputFiles[0].text;
  const out = path.join(base, `${path.basename(rel)}.cjs`);
  fs.writeFileSync(out, code);
  return require(out);
}
const inbox = loadEsm('src/utils/teammateInbox.js');

test('a check-in run is routed to its teammate: memory applied, result kept, inbox, event', () => {
  const t = tm.create({ name: 'Cass', checkin: 'weekdays' }).teammate;
  tm.update(t.id, { automationId: 'auto-cass-1' });
  const seen = [];
  events.bind((e) => seen.push(e));
  // Some other automation: not a teammate's, nothing happens.
  assert.strictEqual(CI.onSchedulerEvent({ type: 'ran', taskId: 'someone-else', result: { ok: true, output: 'x' } }), null);
  assert.strictEqual(CI.onSchedulerEvent({ type: 'started', taskId: 'auto-cass-1' }), null);
  const out = '## Check-in\n**2 tests fail** in `shop/cart.test.js`.\nNothing else needs you.\n\n```memory\nappend: Project\n- cart tests are flaky on Mondays\n```';
  const e = CI.onSchedulerEvent({ type: 'ran', taskId: 'auto-cass-1', result: { ok: true, output: out, at: 1000, completedAt: 5000, convId: 'sched_auto_1' } });
  assert.ok(e, 'routed');
  assert.strictEqual(e.kind, 'checkin');
  assert.strictEqual(e.ok, true);
  assert.strictEqual(e.at, 5000);
  assert.strictEqual(e.text, '## Check-in\n**2 tests fail** in `shop/cart.test.js`.\nNothing else needs you.', 'the block left the message');
  assert.strictEqual(e.line, '2 tests fail in shop/cart.test.js.', 'the first real line, no markdown, no "Check-in" heading');
  assert.strictEqual(e.memoryLine, 'Memory updated: 1 note added to Project.');
  assert.strictEqual(e.runConvId, 'sched_auto_1');
  const u = tm.get(t.id);
  assert.match(u.memory, /## Project\n- cart tests are flaky on Mondays\n$/);
  assert.deepStrictEqual(u.lastCheckin, { at: 5000, ok: true, line: '2 tests fail in shop/cart.test.js.', runConvId: 'sched_auto_1' });
  assert.ok(seen.some((x) => x.type === 'teammate-changed' && x.teammateId === t.id && x.kind === 'checkin' && x.name === 'Cass'));
  assert.ok(seen.some((x) => x.kind === 'memory'), 'the memory change is announced too');
  // A failed run is a message too, and the failure is kept.
  const f = CI.route('auto-cass-1', { ok: false, error: 'model unavailable', at: 9000 });
  assert.strictEqual(f.ok, false);
  assert.match(f.text, /^The check-in did not finish: model unavailable/);
  assert.strictEqual(tm.get(t.id).lastCheckin.ok, false);
  // The window takes the inbox once; after that it is empty.
  const items = CI.takeInbox(t.id);
  assert.deepStrictEqual(items.map((x) => x.at), [5000, 9000]);
  assert.deepStrictEqual(CI.takeInbox(t.id), []);
  assert.deepStrictEqual(CI.takeInbox('nope-nope'), []);
});

test('a check-in runs with the memory as it is now, not the copy from when it was set up', () => {
  const t = tm.create({ name: 'Dot' }).teammate;
  tm.update(t.id, { automationId: 'auto-dot' });
  assert.strictEqual(CI.freshPrompt({ id: 'other' }), '');
  require('../electron/teammate-memory').applyToTeammate(t.id, [{ mode: 'append', section: 'Docs', lines: ['README is the source of truth'] }]);
  const p = CI.freshPrompt({ id: 'auto-dot', prompt: 'old copy' });
  assert.match(p, /^<teammate name="Dot">/);
  assert.match(p, /README is the source of truth/);
  assert.match(p, /Check-in for Dot: .* Change nothing; read only\.$/);
  assert.match(fs.readFileSync(path.join(root, 'electron', 'ipc', 'ipc-runtimes.js'), 'utf8'), /require\('\.\.\/teammate-checkins'\)\.freshPrompt\(task\) \|\| taskPrompt/);
});

test('the inbox keeps at most 20 messages; an empty reply still says something', () => {
  const t = tm.create({ name: 'Sol' }).teammate;
  tm.update(t.id, { automationId: 'auto-sol' });
  for (let i = 0; i < 25; i += 1) CI.route('auto-sol', { ok: true, output: `run ${i}`, at: i + 1 });
  const items = CI.takeInbox(t.id);
  assert.strictEqual(items.length, CI.INBOX_KEEP);
  assert.strictEqual(items[0].text, 'run 5');
  assert.strictEqual(CI.route('auto-sol', { ok: true, output: '' }).text, '(The check-in ended without a reply.)');
  assert.strictEqual(CI.route('auto-sol', { ok: true, output: '', skippedByAttentionGate: true }).text, 'Nothing needed a look this time.');
});

test('the window: check-ins land once in the teammate\'s chat, marked unread', () => {
  const convs = [{ id: 'c1', title: 'Cass', teammateId: 'tm1', ts: 1, messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hi!' }] }, { id: 'c2', messages: [] }];
  const entries = [{ id: 'e2', kind: 'checkin', at: 20, ok: true, text: 'Second', memoryLine: 'Memory updated: 1 note added.' }, { id: 'e1', kind: 'checkin', at: 10, ok: false, text: 'First' }];
  let n = 0;
  const next = inbox.addCheckins(convs, 'c1', entries, { unread: true, makeId: () => `m${++n}` });
  const c = next.find((x) => x.id === 'c1');
  assert.strictEqual(c.unread, true);
  assert.strictEqual(c.ts, 20);
  assert.deepStrictEqual(c.messages.slice(2).map((m) => [m.id, m.role, m.content, m.checkin.ok, m.memoryNote || '']), [['m1', 'assistant', 'First', false, ''], ['m2', 'assistant', 'Second', true, 'Memory updated: 1 note added.']]);
  assert.strictEqual(next.find((x) => x.id === 'c2'), convs[1], 'other chats untouched');
  // The same entries again add nothing.
  assert.strictEqual(inbox.addCheckins(next, 'c1', entries), next);
  // While you are in the chat it is not marked unread.
  const viewing = inbox.addCheckins(convs, 'c1', [{ id: 'e9', kind: 'checkin', at: 5, text: 'x' }], { unread: false });
  assert.strictEqual(viewing.find((x) => x.id === 'c1').unread, undefined);
});

test('the window: after a turn the block leaves the reply and "Memory updated" shows under it', () => {
  const convs = [{ id: 'c1', messages: [{ role: 'user', content: 'note that I like tabs' }, { role: 'assistant', content: 'Noted.\n```memory\n- tabs\n```' }] }];
  assert.strictEqual(inbox.lastAssistantText(convs[0]), 'Noted.\n```memory\n- tabs\n```');
  const next = inbox.applyTurnMemory(convs, 'c1', { ok: true, found: true, clean: 'Noted.', memoryLines: ['Memory updated: 1 note added.'] });
  assert.deepStrictEqual(next[0].messages[1], { role: 'assistant', content: 'Noted.', memoryNote: 'Memory updated: 1 note added.' });
  assert.strictEqual(inbox.applyTurnMemory(next, 'c1', { ok: true, clean: null, memoryLines: [] }), next, 'nothing to change');
  // A turn that ended on the user's message (stopped before a reply) is left alone.
  const stopped = [{ id: 'c1', messages: [{ role: 'assistant', content: 'old' }, { role: 'user', content: 'go' }] }];
  assert.strictEqual(inbox.applyTurnMemory(stopped, 'c1', { clean: 'x', memoryLines: ['y'] }), stopped);
  assert.strictEqual(inbox.lastAssistantText(stopped[0]), '');
});

test('the list: last check-in with its result line, next check-in time', (ctx) => {
  // Times and day names follow the UI's language (intl.js reads <html lang>); these lines expect en-GB.
  const hadDoc = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const prevDoc = globalThis.document;
  globalThis.document = { documentElement: { lang: 'en-GB' } };
  ctx.after(() => { if (hadDoc) globalThis.document = prevDoc; else delete globalThis.document; });
  const now = new Date(2026, 11, 7, 12, 0).getTime(); // Monday noon
  const t = { checkin: 'weekdays', lastCheckin: { at: now - 3 * 3600e3, ok: true, line: '2 tests fail.' }, nextCheckinAt: new Date(2026, 11, 8, 9, 0).getTime() };
  assert.deepStrictEqual(inbox.checkinLines(t, now), { last: 'Checked in 3h ago', result: '2 tests fail.', next: 'Next check-in tomorrow 9:00', failed: false });
  assert.strictEqual(inbox.whenNext(new Date(2026, 11, 7, 18, 30).getTime(), now), 'today 18:30');
  assert.strictEqual(inbox.whenNext(new Date(2026, 11, 11, 9, 0).getTime(), now), 'Fri 9:00');
  assert.strictEqual(inbox.checkinLines({ ...t, paused: true }, now).next, 'Check-in paused');
  assert.deepStrictEqual(inbox.checkinLines({ checkin: 'off' }, now), { last: '', result: '', next: '', failed: false });
  assert.strictEqual(inbox.checkinLines({ checkin: 'daily', lastCheckin: { at: now, ok: false } }, now).failed, true);
});

test('wired: main routes scheduler runs, IPC and preload, the page, sidebar and chat show it', () => {
  const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
  assert.match(read('electron', 'main.js'), /require\('\.\/teammate-checkins'\)\.onSchedulerEvent\(evt\)/);
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  for (const ch of ['takeInbox', 'turnDone']) assert.match(ipc, new RegExp(`ipcMain\\.handle\\('teammates:${ch}'`));
  assert.match(ipc, /nextCheckinAt: nextCheckinAt\(t\)/);
  const pre = read('electron', 'preload.js');
  assert.match(pre, /  teammatesTakeInbox: /);
  assert.match(pre, /  teammatesTurnDone: /);
  const app = read('src', 'App.jsx');
  assert.match(app, /useTeammateFeed\(\{ teammates, setTeammates, teammatesRef, convs, convsRef, setConvs, activeId, activeIdRef, panel, ensureTeammateConv, setNotice, uid \}\)/);
  assert.match(app, /if \(t\) afterTeammateTurn\(t, id, st, cs\);/, 'after a teammate\'s own turn');
  assert.match(app, /unreadIds=\{teammateUnreadIds\}/);
  const hook = read('src', 'hooks', 'useTeammateFeed.js');
  assert.match(hook, /evt\.kind === 'checkin' && evt\.teammateId\) deliverCheckins\(/);
  assert.match(hook, /addCheckins\(cs, id, items, \{ unread: !viewing/);
  assert.match(hook, /teammatesTurnDone\(t\.id, \{ since: startedAt \|\| Date\.now\(\), text \}\)/);
  assert.match(hook, /api\.teammatesList\(\)\.then/, 'the roster still loads');
  assert.match(app, /\{m\.checkin && <CheckinTag m=\{m\} \/>\}/);
  assert.match(app, /\{m\.memoryNote && <MemoryNote m=\{m\} \/>\}/);
  assert.match(read('src', 'components', 'teammates', 'TeammatesSidebar.jsx'), /className="tms-unread"/);
  const page = read('src', 'components', 'teammates', 'TeammatesPage.jsx');
  assert.match(page, /checkinLines\(sel\)/);
  assert.match(page, /tmp-mate-checkin/);
});
