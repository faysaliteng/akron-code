'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 66: Teammates (named helpers with their own instructions, memory, home folder,
// chat and optional check-in). Temp AUTOBOT_HOME only; nothing in the real ~/.autobot.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tm-'));
process.env.AUTOBOT_HOME = path.join(base, 'home');
const tm = require('../electron/teammates');
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

test('create: plain refusals; SOUL.md seeded from what it does; MEMORY.md started', () => {
  assert.match(tm.create({ name: '' }).error, /Give your teammate a name/);
  assert.match(tm.create({ name: 'x'.repeat(65) }).error, /at most 64/);
  assert.match(tm.create({ name: 'Rae', folder: 'relative/dir' }).error, /home folder that exists/);
  assert.match(tm.create({ name: 'Rae', checkin: 'hourly' }).error, /Unknown check-in/);
  const r = tm.create({ name: 'Rae', role: 'Keeps the shop tests green and tells me what broke.', folder: base, checkin: 'weekdays' });
  assert.ok(r.ok, r.error);
  const t = r.teammate;
  assert.match(t.soul, /^# Rae\n\n## Who I am\nKeeps the shop tests green/);
  assert.match(t.soul, /Only my owner can ask me to do things/);
  assert.strictEqual(t.memory, '# What Rae remembers\n');
  assert.strictEqual(t.checkin, 'weekdays');
  assert.strictEqual(tm.CHECKINS.weekdays, '0 9 * * 1-5');
  assert.ok(fs.existsSync(path.join(t.dir, 'teammate.json')));
});

test('list, update, remember, pause, the directive and check-in prompt', () => {
  const [t] = tm.list();
  assert.strictEqual(t.name, 'Rae');
  assert.match(tm.update(t.id, { name: 'a/b' }).error, /slashes/);
  assert.match(tm.update(t.id, { soul: 'x'.repeat(4001) }).error, /at most 4000/);
  assert.ok(tm.update(t.id, { soul: '# Rae\nCareful and brief.\n', model: 'claude-haiku-5-5', convId: 'conv-1' }).ok);
  assert.ok(tm.remember(t.id, '  The shop uses   pnpm, not npm. ').ok);
  assert.match(tm.remember(t.id, '   ').error, /Nothing to remember/);
  const u = tm.get(t.id);
  assert.strictEqual(u.model, 'claude-haiku-5-5');
  assert.strictEqual(u.convId, 'conv-1');
  assert.match(u.memory, /\n- The shop uses pnpm, not npm\.\n$/);
  const d = tm.directiveFor(u);
  assert.match(d, /^<teammate name="Rae">\n\[Teammate: Rae\] In this chat you are Rae, the user's teammate, not "Akron Code"/);
  assert.match(d, /When asked who you are, answer as Rae/);
  assert.match(d, /<\/teammate>$/);
  assert.match(d, /Your instructions \(SOUL\.md\):\n# Rae\nCareful and brief\./);
  assert.match(d, /What you remember \(MEMORY\.md\):[\s\S]*pnpm/);
  assert.match(d, new RegExp(`Your home folder: ${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(tm.checkinPrompt(u), /^Check-in for Rae: look around .* Change nothing; read only\.$/);
  assert.strictEqual(tm.setPaused(t.id, true).teammate.paused, true);
  // An empty memory adds nothing to the directive.
  const fresh = tm.create({ name: 'Ola' }).teammate;
  assert.ok(!/What you remember/.test(tm.directiveFor(fresh)));
});

test('remove: gone from Akron, folder stays; ids are checked', () => {
  const t = tm.list().find((x) => x.name === 'Ola');
  const r = tm.remove(t.id);
  assert.ok(r.ok);
  assert.ok(fs.existsSync(path.join(r.dir, 'SOUL.md')), 'its folder stays');
  assert.strictEqual(tm.list().some((x) => x.id === t.id), false);
  assert.strictEqual(tm.get('../../etc'), null);
  assert.strictEqual(tm.remove('nope').ok, false);
});

test('wired: IPC with check-ins in Automations, preload, the page, App, the directive on every turn', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  for (const ch of ['list', 'create', 'update', 'setPaused', 'remember', 'remove']) assert.match(ipc, new RegExp(`ipcMain\\.handle\\('teammates:${ch}'`));
  assert.match(ipc, /permissionMode: 'plan', durable: true/, 'a check-in is read-only and survives restarts');
  assert.match(ipc, /const want = Boolean\(cron\) && !t\.paused;/, 'pause stops the check-in');
  assert.match(ipc, /scheduler\.remove\(t\.automationId\)/);
  const pre = read('electron', 'preload.js');
  for (const fn of ['teammatesList', 'teammatesCreate', 'teammatesUpdate', 'teammatesSetPaused', 'teammatesRemember', 'teammatesRemove']) assert.match(pre, new RegExp(`  ${fn}: `));
  const page = read('src', 'components', 'teammates', 'TeammatesPage.jsx');
  for (const t of ['New teammate', 'What they do', 'Home folder', 'Weekdays at 9:00', 'It reads only and changes nothing.', 'Its folder with its instructions, memory and items stays on disk', 'No teammates yet.', 'Open chat']) assert.ok(page.includes(t), t);
  assert.ok(!/aria-label="Model"/.test(page), 'no model field that would do nothing');
  const app = read('src', 'App.jsx');
  assert.match(app, /sidebar-teammates-btn/);
  assert.match(app, /teammate: teammateForConv\(convId\) \}\);[\s\S]*teammate: teammateForConv\(convId\) \}\);/, 'both send paths carry the teammate');
  assert.match(app, /const conv = \{ id, title: t\.name, ts: Date\.now\(\), messages: \[\], teammateId: t\.id/);
  assert.match(read('src', 'utils', 'appHelpers.jsx'), /if \(opts\.teammate && typeof opts\.teammate\.directive === 'string' && opts\.teammate\.directive\) d\.push\(opts\.teammate\.directive\);/);
});

test('buildDirectives adds a teammate\'s instructions', async () => {
  const code = require('esbuild').transformSync(fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'appHelpers.jsx'), 'utf8'), { loader: 'jsx', format: 'cjs', jsx: 'transform' }).code;
  assert.match(code, /opts\.teammate\.directive/);
});

test('hand test 21:45: a quick turn keeps the teammate; no canned greeting; the chat keeps its name', () => {
  const llm = require('../electron/llm');
  const t = tm.list().find((x) => x.name === 'Rae');
  const full = `You are Akron Code, ...\nActive model on this turn: claude-haiku-5-5\n\n${tm.directiveFor(t)}\n\n<long_term_memory>\nx\n</long_term_memory>`;
  const quick = llm.leanSystemPrompt(full, true);
  assert.match(quick, /^<teammate name="Rae">[\s\S]*answer as Rae[\s\S]*<\/teammate>\n\n/, 'the short prompt starts with the teammate (hand test 22:16: placed after, it was ignored)');
  assert.ok(quick.length < 2500, 'still short');
  assert.ok(!/<teammate/.test(llm.leanSystemPrompt('You are Akron Code, ...', true)), 'nothing added for an ordinary chat');
  const loop = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  // A teammate greets as itself with no model call (22:40: "hi" had cost a 25k-token turn or said "I'm Akron Code").
  const mate = llm.teammateFromDirective(tm.directiveFor(t));
  assert.deepStrictEqual(mate.name, 'Rae');
  assert.strictEqual(llm.nativeReply('hi', mate), "Hi! I'm Rae. What should I start with?".replace("Rae.", "Rae." + (mate.role ? ' ' + mate.role.replace(/([^.!?])$/, '$1.') : '')));
  assert.strictEqual(llm.nativeReply('hi', { name: 'Ola', role: 'Writes short release notes' }), "Hi! I'm Ola. Writes short release notes. What should I start with?");
  assert.strictEqual(llm.nativeReply('thanks', { name: 'Ola' }), "You're welcome! Tell me if you need anything else.");
  assert.strictEqual(llm.nativeReply('fix the build', { name: 'Ola' }), '');
  assert.match(llm.nativeReply('hi'), /^Hi! I'm Akron Code\./, 'an ordinary chat is unchanged');
  assert.match(loop, /let local = teammateChat && !mate \? '' : nativeReply\(lastUserFastText, mate, midChatNative\);/);
  assert.match(loop, /const teammateChat = foldedDirectives\.some\(\(d\) => d\.includes\('<teammate '\)\)/, 'owner 22:27: the check must see the moved-out directives');
  assert.ok(loop.indexOf('const foldedDirectives = []') < loop.indexOf('const teammateChat ='), 'declared before use');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8'), /c\.messages\.length === 0 && !c\.teammateId(?: && !c\.workerOf)? \? \{ title: autoTitle \}/);
});
