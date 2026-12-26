'use strict';
require('./helpers/seal-home');
// A command that wipes a whole computer is asked three times instead of being refused (the owner's decision, 26 Dec 2026).
// Nothing here can wipe anything: the commands that are really run only carry the words, behind `true ||`.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sb = require('../electron/os-sandbox');
const { askThreeTimes, questionsFor, STOP, PART } = require('../electron/wipe-guard');
const { runTool } = require('../electron/tools');
const { createBridgeApprove } = require('../electron/bridge-approval');
const { createQuestionGate } = require('../electron/question-gate');

const posix = process.platform !== 'win32';
/** The real question card's gate, answered by `pick(card, number)`: a label, a free text, or null for a closed card. */
function person(pick) {
  const gate = createQuestionGate(); const cards = [];
  const emit = (e) => { if (e.type !== 'question') return; cards.push(e); setImmediate(() => { const a = pick(e, cards.length); gate.answer(e.id, a == null ? { skipped: true } : { answers: { [e.questions[0].id]: a } }); }); };
  return { cards, ask: (raw) => gate.ask({ raw, emit }), askStructured: (raw) => gate.askStructured({ raw, emit }) };
}
const goOn = (card) => card.options.find((o) => o.label !== STOP && o.label !== PART).label;

test('what wipes a whole computer, disk or home folder is known, in the ways of the three systems', () => {
  const all = ['rm -rf /', 'rm -rf /*', 'sudo rm -rf --no-preserve-root /', 'rm -rf ~', 'rm -r -f "$HOME"', 'rm -rf /Users/alice', 'rm -rf /home/alice/', 'cd /tmp && rm -rf ~/', 'sh -c "rm -rf /"',
    'find / -delete', 'find ~ -exec rm -rf {} +', 'Remove-Item -Recurse -Force C:\\', 'Remove-Item C:\\Users\\Alice -Recurse', 'Remove-Item -Recurse $env:USERPROFILE', 'rd /s /q C:\\', 'del /f /s /q C:\\*', 'rm -r "C:\\Users\\Alice Example"'];
  const disk = ['mkfs.ext4 /dev/sda1', 'mkfs -t ext4 /dev/sdb', 'mkfs.ext4 -F /dev/nvme0n1', 'dd if=/dev/zero of=/dev/disk2 bs=1m', 'dd if=/dev/zero of=/dev/rdisk0', 'diskutil eraseDisk APFS Leer disk4', 'sudo diskutil eraseVolume JHFS+ X disk4s2',
    'shred -v /dev/sda', 'wipefs -a /dev/sdb', 'format c:', 'format /q D:', 'Clear-Disk -Number 0 -RemoveData', 'Format-Volume -DriveLetter D'];
  for (const c of all) assert.strictEqual((sb.wipeOf(c) || {}).kind, 'all', c);
  for (const c of disk) assert.strictEqual((sb.wipeOf(c) || {}).kind, 'disk', c);
  assert.strictEqual(sb.wipeOf(':(){ :|:& };:').kind, 'bomb');
  for (const c of [...all, ...disk]) assert.strictEqual(sb.checkCanonicalCommand(c).ok, false, c);
});

test('everyday commands get no such question', () => {
  for (const c of ['rm -rf node_modules', 'rm -rf ./build dist', 'rm -rf ~/project/tmp', 'rm -rf /Users/alice/project', 'rm -rf /tmp/x', 'rm -f a.md && ls ~', 'rm ~/a.txt', 'find . -name "*.log" -delete', 'find ~ -name ".DS_Store" -delete', 'find ~/project -delete',
    'dd if=a.img of=b.img', 'diskutil list', 'diskutil info disk0', 'npm run format', 'npx prettier --write . && npm run format', 'clang-format -i a.c', 'git clean -fd', 'Remove-Item -Recurse C:\\Users\\Alice\\project\\build', 'Remove-Item C:\\Users\\Alice\\a.txt',
    'rd /s /q C:\\project\\build', 'del C:\\a.txt', 'echo "rm -rf /" > note.txt', 'docker volume rm x', 'git format-patch -1', 'mkfs.ext4 disk.img']) assert.strictEqual(sb.wipeOf(c), null, c);
});

test('three questions: a mistake? all of it? the last one. Stopping comes first, and the way on is not in the same place three times', () => {
  for (const kind of ['disk', 'all', 'bomb']) {
    const list = questionsFor({ kind }, 'rm -rf ~'); assert.strictEqual(list.length, 3);
    assert.match(list[0].question, /by mistake\?/); assert.match(list[2].question, kind === 'bomb' ? /Nobody can stop it/ : /cannot be undone/);
    for (const q of list) { assert.match(q.options[0].label, /stop/i); assert.ok(q.detail); assert.strictEqual(q.options.some((o) => o.label === PART), kind !== 'bomb'); assert.ok(q.header.length <= 24, q.header); }
    const at = list.map((q) => q.options.findIndex((o) => o.label === goOn(q))); if (kind !== 'bomb') assert.ok(new Set(at).size > 1, at.join());
    assert.strictEqual(new Set(list.map(goOn)).size, 3);
  }
});

test('stopping, a free answer or a closed card at any of the three ends it; the model is told what the person wants', async () => {
  const wipe = { kind: 'all' };
  for (const n of [1, 2, 3]) {
    let p = person((c, i) => (i === n ? c.options[0].label : goOn(c))); let r = await askThreeTimes({ command: 'rm -rf ~', wipe, ask: p.ask });
    assert.strictEqual(r.ok, false); assert.strictEqual(p.cards.length, n); assert.match(r.message, new RegExp(`not run.*question ${n} of 3`));
    p = person((c, i) => (i === n ? null : goOn(c))); r = await askThreeTimes({ command: 'rm -rf ~', wipe, ask: p.ask }); assert.strictEqual(r.ok, false); assert.strictEqual(p.cards.length, n);
    p = person((c, i) => (i === n ? PART : goOn(c))); r = await askThreeTimes({ command: 'rm -rf ~', wipe, ask: p.ask }); assert.strictEqual(r.ok, false); assert.match(r.message, /only a folder or a certain part.*which one/);
    p = person((c, i) => (i === n ? 'yes but only the Downloads folder' : goOn(c))); r = await askThreeTimes({ command: 'rm -rf ~', wipe, ask: p.ask }); assert.strictEqual(r.ok, false); assert.match(r.message, /only the Downloads folder/);
  }
  const p = person(goOn); assert.deepStrictEqual(await askThreeTimes({ command: 'rm -rf ~', wipe, ask: p.ask }), { ok: true }); assert.strictEqual(p.cards.length, 3);
  assert.match((await askThreeTimes({ command: 'rm -rf ~', wipe, ask: null })).message, /Nobody can be asked/);
  assert.strictEqual((await askThreeTimes({ command: 'rm -rf ~', wipe, ask: async () => { throw new Error('gone'); } })).ok, false);
});

test('through the real tool: nothing runs before the third yes, then exactly this call does, without a fourth card', { skip: !posix }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wipe3-')); const file = path.join(dir, 'ran.txt');
  const command = `echo ran >> ${JSON.stringify(file)}; true || mkfs.ext4 /dev/none-akron-test`; const text = (r) => String((r && r.content) || r);
  let approvals = 0; const ctx = (p) => ({ cwd: dir, askUser: p && p.ask, approveTool: async () => { approvals++; return true; } });
  let p = person((c, i) => (i === 3 ? c.options[0].label : goOn(c))); let r = await runTool('Bash', { command }, ctx(p));
  assert.match(text(r), /not run/); assert.strictEqual(p.cards.length, 3); assert.ok(!fs.existsSync(file));
  r = await runTool('Bash', { command }, ctx(null)); assert.match(text(r), /Nobody can be asked/); assert.ok(!fs.existsSync(file));
  p = person(goOn); r = await runTool('Bash', { command }, ctx(p)); assert.strictEqual(p.cards.length, 3); assert.strictEqual(fs.existsSync(file) && fs.readFileSync(file, 'utf8'), 'ran\n', text(r));
  assert.strictEqual(approvals, 0, 'the three questions are the approval');
  assert.strictEqual(sb.checkCanonicalCommand(command).ok, false, 'the pass is gone with the call');
  p = person(() => STOP); r = await runTool('Bash', { command }, ctx(p)); assert.strictEqual(p.cards.length, 1, 'the next call asks anew'); assert.strictEqual(fs.readFileSync(file, 'utf8'), 'ran\n');
  r = await runTool('Bash', { command: 'echo hello' }, ctx(p)); assert.match(text(r), /hello/); assert.strictEqual(approvals, 1); assert.strictEqual(p.cards.length, 1);
  p = person(goOn); r = await runTool('Bash', { command }, { ...ctx(p), checkDeny: () => 'a rule of yours' }); assert.match(text(r), /a rule of yours/); assert.strictEqual(p.cards.length, 0, "the user's own deny rule still comes first");
});

test('Claude Code in Akron: the same three questions, also in Full access and with a rule that allows everything', async () => {
  const command = 'rm -rf ~'; const make = (mode, p, rules) => createBridgeApprove({ getMode: () => mode, cwd: os.tmpdir(), convId: 'c', permGate: { checkConversationAllow: () => false }, promptPermission: async () => true, send: () => {}, autoApprove: () => true, loadPermissions: () => rules || { allow: [], ask: [], deny: [] }, askQuestion: p.askStructured });
  for (const mode of ['bypass', 'auto', 'ask']) {
    let p = person(goOn); assert.strictEqual(await make(mode, p, { allow: ['Bash'], ask: [], deny: [] })('cli:Bash', { command }), true); assert.strictEqual(p.cards.length, 3, mode);
    p = person(() => STOP); const r = await make(mode, p)('cli:Bash', { command }); assert.strictEqual(r.allow, false); assert.match(r.message, /not run/); assert.strictEqual(p.cards.length, 1, mode);
  }
  const p = person(goOn); assert.strictEqual(await make('plan', p)('cli:Bash', { command }), false); assert.strictEqual(p.cards.length, 0);
  assert.strictEqual(await make('bypass', p)('cli:Bash', { command: 'ls' }), true); assert.strictEqual(p.cards.length, 0);
});
