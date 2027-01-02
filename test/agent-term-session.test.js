'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 63 (owner, 2 Dec 20:07: "Orca has CLI and chat mode"): the agent's own CLI in a terminal,
// with Akron's status (working / needs you / done) and notifications, "Continue in terminal" on the
// chat's own session, and a first prompt delivered the way each CLI takes one.
// Logic: src/utils/agentTermSession.js; resume ids: electron/cli-resume-ids.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const esm = () => import(path.join(__dirname, '..', 'src', 'utils', 'agentTermSession.js'));
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('resume words per CLI; ids that are not plain ids are refused', async () => {
  const { resumeArgs, canResume } = await esm();
  assert.deepStrictEqual(resumeArgs('claude', '7f1c2a9e-1111-4b2c-9d3e-abcdefabcdef'), ['--resume', '7f1c2a9e-1111-4b2c-9d3e-abcdefabcdef']);
  assert.deepStrictEqual(resumeArgs('chatgpt', 'thr_0199abcd'), ['resume', 'thr_0199abcd']);
  assert.deepStrictEqual(resumeArgs('opencode', 'ses_abc123XYZ'), ['--session', 'ses_abc123XYZ']);
  assert.deepStrictEqual(resumeArgs('cursor', 'abcd-1234'), ['--resume', 'abcd-1234']);
  assert.deepStrictEqual(resumeArgs('antigravity', 'conv-9876'), ['--conversation', 'conv-9876']);
  assert.deepStrictEqual(resumeArgs('kimi', 'abcd-1234'), [], 'no resume for a CLI that has none');
  assert.deepStrictEqual(resumeArgs('claude', 'x; rm -rf ~'), [], 'never typed into the shell');
  assert.deepStrictEqual(resumeArgs('claude', ''), []);
  assert.strictEqual(canResume('claude'), true);
  assert.strictEqual(canResume('grok'), false);
});

test('first prompt: an argument after -- where the CLI takes one, its prompt flag, or pasted', async () => {
  const { promptDelivery } = await esm();
  assert.deepStrictEqual(promptDelivery('claude', ' add a cart page '), { mode: 'argv', args: ['--', 'add a cart page'] });
  assert.deepStrictEqual(promptDelivery('grok', '--help me'), { mode: 'argv', args: ['--', '--help me'] }, 'a task that looks like an option stays a task');
  assert.deepStrictEqual(promptDelivery('cursor', 'fix it'), { mode: 'argv', args: ['--', 'fix it'] });
  assert.deepStrictEqual(promptDelivery('chatgpt', 'fix it'), { mode: 'argv', args: ['fix it'] });
  assert.deepStrictEqual(promptDelivery('chatgpt', '-v please'), { mode: 'paste', args: [] }, 'Codex: pasted when it starts with "-"');
  assert.deepStrictEqual(promptDelivery('copilot', 'fix it'), { mode: 'argv', args: ['-i', 'fix it'] });
  assert.deepStrictEqual(promptDelivery('opencode', 'fix it'), { mode: 'argv', args: ['--prompt', 'fix it'] });
  assert.deepStrictEqual(promptDelivery('kimi', 'fix it'), { mode: 'paste', args: [] });
  assert.deepStrictEqual(promptDelivery('antigravity', 'fix it'), { mode: 'paste', args: [] });
  assert.deepStrictEqual(promptDelivery('claude', 'fix it', { platform: 'Win32' }), { mode: 'paste', args: [] }, 'Windows shells quote differently: pasted');
  assert.deepStrictEqual(promptDelivery('claude', '   '), { mode: 'none', args: [] });
});

test('the start line: binary, resume words, quoted prompt; resuming pastes the prompt instead', async () => {
  const { startCommand, shellQuote } = await esm();
  assert.strictEqual(shellQuote("it's"), `'it'\\''s'`);
  assert.strictEqual(shellQuote('/usr/bin/claude'), '/usr/bin/claude');
  assert.strictEqual(shellQuote(''), "''");
  assert.deepStrictEqual(startCommand({ bin: '/r/claude', agentId: 'claude' }), { command: '/r/claude', paste: '' });
  assert.deepStrictEqual(startCommand({ bin: '/r/claude', agentId: 'claude', prompt: "add Bob's page" }), { command: `/r/claude -- 'add Bob'\\''s page'`, paste: '' });
  assert.deepStrictEqual(startCommand({ bin: '/r/claude', agentId: 'claude', resumeId: 'abcd-1234' }), { command: '/r/claude --resume abcd-1234', paste: '' });
  assert.deepStrictEqual(startCommand({ bin: '/r/claude', agentId: 'claude', resumeId: 'abcd-1234', prompt: 'and now tests' }), { command: '/r/claude --resume abcd-1234', paste: 'and now tests' });
  assert.deepStrictEqual(startCommand({ bin: '/r/codex', agentId: 'chatgpt', resumeId: 'thr_1234' }), { command: '/r/codex resume thr_1234', paste: '' });
  assert.deepStrictEqual(startCommand({ bin: '/r/kimi', agentId: 'kimi', prompt: 'do x' }), { command: '/r/kimi', paste: 'do x' });
  assert.deepStrictEqual(startCommand({ bin: '/r/opencode', agentId: 'opencode', prompt: 'do x' }), { command: '/r/opencode --prompt \'do x\'', paste: '' });
  assert.deepStrictEqual(startCommand({ bin: '' }), { command: '', paste: '' });
});

test('a tab title from the first prompt: filler removed, one line, 40 characters at most', async () => {
  const { promptTitle } = await esm();
  assert.strictEqual(promptTitle('Can you please add a cart page?'), 'Add a cart page');
  assert.strictEqual(promptTitle('hey, could you fix the login bug please'), 'Fix the login bug');
  assert.strictEqual(promptTitle('I want you to write tests for the parser\nand more'), 'Write tests for the parser');
  const long = promptTitle('Refactor the payment module so that every provider shares one retry policy');
  assert.ok(long.length <= 40, long);
  assert.ok(long.endsWith('…'), long);
  assert.strictEqual(long, 'Refactor the payment module so that…');
  assert.strictEqual(promptTitle(''), '');
  assert.strictEqual(promptTitle('please'), '');
});

test('paste: bracketed, escape characters removed; waits for the screen to be drawn and quiet (20 s at most)', async () => {
  const { pasteSequence, readyToPaste } = await esm();
  assert.strictEqual(pasteSequence('a\r\nb'), '\x1b[200~a\nb\x1b[201~');
  assert.strictEqual(pasteSequence('x\x1b[201~y'), '\x1b[200~x[201~y\x1b[201~', 'cannot end the paste early');
  assert.strictEqual(readyToPaste({ startedAt: 0, lastOutputAt: 0, sawOutput: false, now: 5000 }), false, 'nothing drawn yet');
  assert.strictEqual(readyToPaste({ startedAt: 0, lastOutputAt: 4500, sawOutput: true, now: 5000 }), false, 'still drawing');
  assert.strictEqual(readyToPaste({ startedAt: 0, lastOutputAt: 4000, sawOutput: true, now: 5000 }), true);
  assert.strictEqual(readyToPaste({ startedAt: 0, lastOutputAt: 0, sawOutput: false, now: 20000 }), true, 'gives up waiting after 20 s');
});

// What the real programs drew at their first start in a new folder on 1 Jan 2027 (the folder's name and the colours left out).
const OPENINGS = {
  'Claude Code 2.1.357': '\x1b[2G\x1b[1mTrust\x1b[8Gthis\x1b[13Gfolder?\x1b[22m\r\r\n\x1b[2GFiles\x1b[8Ghere\x1b[13Gcan\x1b[17Grun\x1b[21Gcode\x1b[26Gwithout\x1b[34Gasking.\r\r\n\x1b[2G❯\x1b[4GNo,\x1b[8Gexit\r\r\n\x1b[4GYes,\x1b[9GI\x1b[11Gtrust\x1b[17Gthis\x1b[22Gfolder\r\r\n\r\r\n\x1b[2Genter\x1b[8Gto\x1b[11Gconfirm\x1b[19G·\x1b[21Gesc\x1b[25Gto\x1b[28Gcancel\r\r\n',
  'the same in a repository': '\x1b[2GTrust\x1b[8Gthis\x1b[13Grepository?\r\r\n\x1b[2G❯\x1b[4GNo,\x1b[8Gexit\r\r\n\x1b[4GYes,\x1b[9GI\x1b[11Gtrust\x1b[17Gthis\x1b[22Grepository\r\r\n',
  'Codex 0.180, hooks': '\x1b[2;3H\x1b[1mHooks \x1b[2;10Heed review\x1b[3;3H9 hooks are new or changed.\x1b[7;1H› 1. Review hooks\x1b[8;3H2.\x1b[8;6HTrust\x1b[8;12Hall\x1b[8;16Hand\x1b[8;20Hcontinue\x1b[11;3H\x1b[1menter\x1b[22m\x1b[2m confirm · \x1b[1mesc\x1b[22m skip',
  'Codex 0.180, only its own signal': '\x1b]7501;state=blocked:app=codex:kind=permission:id=startup/hooks\x1b\\',
  'Grok 1.0.122': 'Do you trust the contents of this directory?\r\nGrok Build may run or modify contents in this directory, posing security risks.\r\nYes, proceed y\r\nNo, quit n',
  'Cursor': '⚠ Workspace Trust Required\r\nCursor Agent can execute code and access files in this directory.\r\nDo you trust the contents of this directory?\r\n▶ [a] Trust this workspace\r\n[q] Quit\r\nUse arrow keys to navigate, Enter to select, or press the key shown',
  'some other opening list': 'Choose a theme\r\n❯ Dark\r\n  Light\r\nPress Enter to continue',
};
test('whatever a program asks before it begins, the typed message waits for the person\'s own answer, and then goes in', async () => {
  const { createTermStatus, readyToPaste, heldMessageNote } = await esm();
  for (const [name, screen] of Object.entries(OPENINGS)) {
    const st = createTermStatus(); st.feed(screen, 1000); assert.strictEqual(st.hold, 'asks', name); assert.strictEqual(st.state, 'needs-you', name);
    assert.strictEqual(readyToPaste({ startedAt: 0, lastOutputAt: 1000, sawOutput: true, now: 60000, hold: st.hold }), false, name); assert.match(heldMessageNote(st.hold, 'Hello', 'X'), /once you have answered/);
    // Looking through the list, and what the terminal answers by itself, is no answer.
    for (const d of ['\x1b[B', '\x1b[I', '\x1b[1;1R', '\x1b[?62;22c']) st.typed(d, 2000); st.feed('\x1b[9;1H❯', 2100); st.tick(9000); assert.strictEqual(st.hold, 'asks', `${name}: an arrow is no answer`);
    // Return, and a small screen after it (under 200 letters): half a second is too early, two seconds are enough.
    st.typed('\r', 10000); st.feed(name.endsWith('signal') ? '\x1b[2J> \x1b]7501;state=clear:app=codex\x1b\\' : '\x1b[2J> ', 10100); if (name.endsWith('signal')) { assert.strictEqual(st.hold, '', name); continue; } st.tick(10600); assert.strictEqual(st.hold, 'asks', name); st.tick(11700); assert.strictEqual(st.hold, '', `${name}: answered`);
    // The next question right after the first one holds it again.
    st.feed('Press Enter to continue', 11800); assert.strictEqual(st.hold, 'asks', `${name}: and another one`);
  }
  // No answer, no change of the screen: it goes on waiting. Once it works, a list that the person opens is theirs.
  const st = createTermStatus(); st.feed(OPENINGS['Grok 1.0.122'], 1); st.tick(600000); assert.strictEqual(st.hold, 'asks');
  const at = createTermStatus(); at.feed('Working (2s • esc to interrupt)', 1); at.feed('Select a model\r\nenter to select', 2); assert.strictEqual(at.hold, '');
});

test('Codex: its screen is there before its question, so a first screen that is still loading gets more time', async () => {
  const { createTermStatus } = await esm(); const st = createTermStatus();
  st.feed('>_ OpenAI Codex (v0.180.0) \x1b[3;1Hloading\r\n› Ask Codex to do anything', 270); assert.strictEqual(st.loading, true); st.feed('? for shortcuts', 275); assert.strictEqual(st.loading, true, 'the same screen in pieces');
  st.feed('model: gpt-6.2-sol', 1240); assert.strictEqual(st.loading, false);
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src/components/chat/AgentTerminal.jsx'), 'utf8'); assert.match(ui, /quietMs: L\.tracker\.loading \? 5000 : 900/); assert.match(ui, /onTyped=\{onTyped\}/);
});

test('Codex opens its own screen without the background server that only a whole installation has', async () => {
  const { startCommand } = await esm(); const id = '019a0b1c-aaaa-bbbb-cccc-1234567890ab';
  assert.strictEqual(startCommand({ bin: '/x/codex', agentId: 'chatgpt', resumeId: id, screenArgs: ['--no-daemon'] }).command, `/x/codex resume ${id} --no-daemon`);
  assert.strictEqual(startCommand({ bin: '/x/codex', agentId: 'chatgpt', prompt: 'Fix it', screenArgs: ['--no-daemon'], platform: 'MacIntel' }).command, "/x/codex --no-daemon 'Fix it'");
  assert.strictEqual(startCommand({ bin: '/x/codex', agentId: 'chatgpt', screenArgs: ['--a; rm x', '$(x)'] }).command, '/x/codex', 'nothing else gets into the line');
  const { screenArgs } = require('../electron/codex-newest'); const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'akron-codex-'));
  const put = (name, help, code = 0) => { const js = path.join(dir, `${name}.js`); fs.writeFileSync(js, `console.log(${JSON.stringify(help)}); process.exit(${code});`); const f = path.join(dir, process.platform === 'win32' ? `${name}.cmd` : name); fs.writeFileSync(f, process.platform === 'win32' ? `@"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 }); return f; };
  try {
    assert.deepStrictEqual(await screenArgs(put('new', 'Options:\n      --no-daemon\n          Run without the background server')), ['--no-daemon']);
    assert.deepStrictEqual(await screenArgs(put('old', 'Options:\n  -m, --model <MODEL>')), [], 'an older one does not know the word and would end at it');
    assert.deepStrictEqual(await screenArgs(put('broken', '--no-daemon', 1)), []); assert.deepStrictEqual(await screenArgs(path.join(dir, 'not-there')), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a typed message never answers the question whether the folder is trusted, and never goes to the shell after the program ended', async () => {
  const { createTermStatus, readyToPaste, heldMessageNote } = await esm(); const late = { startedAt: 0, lastOutputAt: 1000, sawOutput: true, now: 60000 };
  for (const q of ['Quick safety check: Is this a project you created or one you trust?\n❯ 1. Yes, I trust this folder\n  2. No, exit', 'Do\x1b[1Cyou\x1b[1Ctrust\x1b[1Cthe\x1b[1Cfiles\x1b[1Cin\x1b[1Cthis\x1b[1Cfolder?', 'Do you trust the contents of this directory?\n› 1. Yes, continue\n  2. No, quit']) {
    const st = createTermStatus(); assert.strictEqual(st.feed(q, 500), 'needs-you', q); assert.strictEqual(st.hold, 'asks');
    assert.strictEqual(readyToPaste({ ...late, hold: st.hold }), false, 'Return would say yes');
    st.feed('❯ 2. No, exit', 900); assert.strictEqual(st.hold, 'asks', 'an arrow key drew a part of it again'); assert.strictEqual(st.tick(9000), 'needs-you');
    st.feed(`Welcome back. ${'What was said so far stands here. '.repeat(10)}`, 10000); assert.strictEqual(st.hold, '', 'answered: its own screen is there'); assert.strictEqual(readyToPaste({ ...late, hold: st.hold }), true);
  }
  const two = createTermStatus(); two.feed('Quick safety check: Is this a project you crea', 1); two.feed('ted or one you trust?', 2); assert.strictEqual(two.hold, 'asks', 'a question in two pieces');
  const nonce = 'n-1'; const end = createTermStatus({ nonce }); const mark = (p) => `\x1b]633;${p};${nonce}\x07`;
  end.feed(mark('C'), 1); end.feed('No conversation found with session ID: x\r\n', 2); assert.strictEqual(end.hold, ''); end.feed(mark('D;1'), 3);
  assert.deepStrictEqual([end.state, end.hold], ['failed', 'ended']); assert.strictEqual(readyToPaste({ ...late, hold: end.hold }), false, 'the shell would run it as a command');
  assert.match(heldMessageNote('asks', 'six oranges', 'Codex'), /^Codex asks you something first\..*“six oranges”$/); assert.match(heldMessageNote('ended', 'six oranges', 'Codex'), /^Codex ended before .* Press Restart and it goes along: “six oranges”$/); assert.strictEqual(heldMessageNote('', 'six oranges'), ''); assert.strictEqual(heldMessageNote('asks', ''), '');
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src/components/chat/AgentTerminal.jsx'), 'utf8'); assert.match(ui, /const hold = L\.tracker\.hold;/); assert.match(ui, /readyToPaste\(\{[^}]*, hold \}\)/); assert.match(ui, /hold === 'ended'\) \{ L\.paste = '';/, 'what was held back is not typed in later');
});

/** The loop of AgentTerminal.jsx over what a terminal drew ([ms, text] …): when the message goes in, or null. `keys`: [ms, what the person presses]. */
async function goesIn(pieces, { until = 30000, keys = [], ...options } = {}) {
  const { createTermStatus, readyToPaste } = await esm(); const st = createTermStatus(options); let lastOut = 0; let waitFrom = 0; const all = [...pieces.map(([t, s]) => [t, () => { st.feed(s, t); lastOut = t; }]), ...keys.map(([t, k]) => [t, () => st.typed(k, t)])].sort((a, b) => a[0] - b[0]);
  for (let now = 500; now <= until; now += 500) {
    while (all.length && all[0][0] <= now) all.shift()[1]();
    if (st.hold === 'asks' || st.hold === 'starting') waitFrom = now;
    if (now > 1500 && readyToPaste({ startedAt: waitFrom, lastOutputAt: lastOut, sawOutput: lastOut > 0, now, quietMs: st.loading ? 5000 : 900, hold: st.hold })) return now;
    st.tick(now);
  }
  return null;
}
const mark = (p) => `\x1b]133;${p};n1\x07`; const began = `\x1b]633;E;claude;n1\x07${mark('C')}`;

test('a shell or a program that starts slowly: the message waits until the program has drawn something itself', async () => {
  for (const [name, screen] of Object.entries(OPENINGS).filter(([k]) => !k.endsWith('signal'))) {
    assert.strictEqual(await goesIn([[20, mark('A')], [460, `claude\r\n${began}`], [4700, screen]], { nonce: 'n1', until: 120000 }), null, `${name}: the program draws after four seconds`);
    assert.strictEqual(await goesIn([[460, 'claude'], [2500, `${mark('A')}% claude\r\n${began}`], [6000, screen]], { nonce: 'n1', until: 120000 }), null, `${name}: and the shell itself was slow`);
  }
  assert.strictEqual(await goesIn([[20, mark('A')], [460, `${began}/x/claude --resume 1234`], [4700, OPENINGS.Cursor]], { nonce: 'n1', command: '/x/claude --resume 1234' }), null, 'the start line drawn once more is not the program');
  assert.strictEqual(await goesIn([[20, mark('A')], [460, began], [25000, 'Welcome to the program']], { nonce: 'n1', until: 40000 }), 26000, 'however long it takes, the message goes in after it');
  assert.strictEqual(await goesIn([[20, mark('A')], [460, 'PS> claude'], [900, 'Welcome to the program']], { nonce: 'n1' }), 20000, 'a shell that never says when a command begins');
  assert.strictEqual(await goesIn([[460, 'claude'], [900, 'Welcome to the program']]), 2000, 'a shell without any marks');
});

test('looking through an opening list is no answer, and a list that opens behind the first answer still is the question', async () => {
  const hooks = OPENINGS['Codex 0.180, hooks']; const row = (n) => `\x1b[7;1H  1. Review hooks\x1b[8;1H${n} 2. Trust all and go on with what was begun before`;
  for (const k of ['\x1b[B', '\x1bOA', 'j', ' ', '\t', '\x1b[<0;10;5M']) assert.strictEqual(await goesIn([[1000, hooks], ...[1, 2, 3, 4, 5, 6, 7].map((i) => [3000 + i * 400, row('›')])], { keys: [1, 2, 3, 4, 5, 6, 7].map((i) => [2990 + i * 400, k]), until: 60000 }), null, JSON.stringify(k));
  const signal = OPENINGS['Codex 0.180, only its own signal']; const list = 'PreToolUse my-hook.sh not reviewed yet '.repeat(12);
  assert.strictEqual(await goesIn([[1000, hooks], [1010, signal], [5020, list]], { keys: [[5000, '\r']], until: 60000 }), null, 'Codex has not said that it is over');
  assert.strictEqual(await goesIn([[1000, hooks], [1010, signal], [5020, list], [9000, '\x1b]7501;state=clear:app=codex\x1b\\› Ask Codex to do anything']], { keys: [[5000, '\r'], [8990, '3']] }), 10000);
  assert.strictEqual(await goesIn([[1000, hooks], [5020, `${list}enter review · t trust all · esc close`]], { keys: [[5000, '\r']], until: 60000 }), null, 'where its signal does not get through, the words under the list say it');
  for (const s of ['Choose the text style that looks best with your terminal\r\n❯ 1. Auto\r\n  2. Dark', 'Select login method:\r\n❯ 1. Account with subscription']) assert.strictEqual(await goesIn([[1000, s]]), null, s);
});

test('a continued chat that talks about "(y/n)" or "press Enter to continue" asks nothing: the message goes in', async () => {
  for (const [said, kind] of [['The script now asks "Overwrite? (y/n)" before it writes.', 'list'], ['Start it and press Enter to continue.', 'list'], ['Then it asks whether you trust this folder.', 'folder']]) for (const box of [`\r\n\r\n${'─'.repeat(60)}\r\n❯ \r\n${'─'.repeat(60)}\r\n  ? for shortcuts`, `\r\n\r\n› Ask Codex to do anything\r\n\r\n  ? for shortcuts`]) {
    assert.strictEqual(await goesIn([[1000, `What was said before. ${said}${box}`]], { resumed: true }), 2000, `${said}, in one piece`);
    assert.strictEqual(await goesIn([[1000, `What was said before. ${said}`], [1030, box]], { resumed: true }), 2000, `${said}, in two pieces`);
    if (kind === 'list') assert.strictEqual(await goesIn([[1000, `${said} ${'And so it goes on with the rest of the answer. '.repeat(8)}`]], { resumed: true }), 2000, `${said}, and much more after it`);
  }
  assert.strictEqual(await goesIn([[1000, `Said before.\r\n❯ \r\n? for shortcuts`], [1500, OPENINGS['some other opening list']]], { resumed: true, until: 60000 }), null, 'a real question after it holds the message as ever');
});

test('a message that the agent has not taken is not lost: Restart, New session and another agent take it along, closing puts it back into the chat\'s box', () => {
  const ui = read('src', 'components', 'chat', 'AgentTerminal.jsx'); const app = read('src', 'App.jsx');
  assert.match(ui, /\|\| notInRef\.current\.get\(chatKey\) \|\| '';/); assert.match(ui, /if \(prompt\) notInRef\.current\.set\(chatKey, prompt\);/);
  assert.match(ui, /L\.paste = ''; notInRef\.current\.delete\(L\.chat\);/, 'written: it is in'); assert.match(ui, /L\.given = ''; notInRef\.current\.delete\(L\.chat\);/, 'given with the start line: in once the program works');
  assert.match(ui, /if \(hold === 'asks' \|\| hold === 'starting'\) L\.waitFrom = now;/); assert.match(ui, /startedAt: L\.waitFrom, /);
  assert.strictEqual((app.match(/giveBack=\{giveBackText\}/g) || []).length, 2); assert.match(ui, /for \(const \[chat, text\] of notInRef\.current\) giveBackRef\.current\(chat, text\);/, 'each to its own chat (what becomes of it there: fix65-app-chat)');
});

test('status: working while the CLI shows its interrupt line, needs you on an approval question, done when quiet', async () => {
  const { createTermStatus, stripAnsi } = await esm();
  // The shell hook ends each command mark with the terminal's nonce (round 21: marks without it are not trusted).
  const st = createTermStatus({ quietMs: 2500, nonce: 'n0nce' });
  assert.strictEqual(st.state, 'starting');
  assert.strictEqual(st.feed('\x1b]133;C;n0nce\x07', 0), 'starting', 'the agent command started');
  assert.strictEqual(st.feed('\x1b[2K\x1b[1m╭─ Claude Code ─╮\x1b[0m', 100), 'starting', 'its screen, nothing to tell');
  assert.strictEqual(st.feed('\x1b[38;5;174m✻ Pondering… (3s · esc to interrupt)\x1b[0m', 1000), 'working');
  assert.strictEqual(st.tick(2000), 'working');
  assert.strictEqual(st.feed('Do you want to make this edit to cart.tsx?\n❯ 1. Yes\n  2. Yes, and don\'t ask again', 2500), 'needs-you');
  assert.strictEqual(st.tick(9000), 'needs-you', 'waiting for the user is never "done"');
  assert.strictEqual(st.feed('· Editing… (esc to interrupt)', 10000), 'working', 'answered: working again');
  assert.strictEqual(st.feed('\x1b[?25h', 10100), 'working', 'cursor codes alone change nothing');
  assert.strictEqual(st.tick(12000), 'working');
  assert.strictEqual(st.tick(12500), 'done', 'quiet for 2.5 s after working');
  assert.strictEqual(st.feed('Working (4s • Esc to interrupt)', 20000), 'working', 'Codex\'s line');
  assert.strictEqual(st.feed('\x1b]133;D;0;n0nce\x07', 21000), 'exited', 'the CLI quit normally: back at the shell');
  assert.strictEqual(st.feed('\x1b]633;C;n0nce\x07', 22000), 'starting', 'started again from the shell');
  assert.strictEqual(st.feed('\x1b]633;D;1;n0nce\x07', 23000), 'failed');
  assert.strictEqual(st.exit(0), 'exited');
  assert.strictEqual(createTermStatus().exit(137), 'failed');
  assert.strictEqual(createTermStatus({ nonce: 'n0nce' }).feed('\x1b]133;D;0;n0nce\x07'), 'starting', 'a prompt mark before any command is not an exit');
  assert.strictEqual(createTermStatus().feed('Thinking...'), 'working');
  assert.strictEqual(createTermStatus().feed('Allow this command? (y/n)'), 'needs-you');
  assert.strictEqual(stripAnsi('\x1b[31mred\x1b[0m \x1b]0;title\x07ok'), 'red ok');
});

test('notifications: needs you, done after working, and failures; nothing for the rest', async () => {
  const { statusNotice } = await esm();
  assert.deepStrictEqual(statusNotice('working', 'needs-you', 'Claude Code'), { kind: 'permissions', title: 'Claude Code needs you', body: 'It is waiting for your answer in the terminal.' });
  assert.deepStrictEqual(statusNotice('working', 'done', 'Codex'), { kind: 'agent', title: 'Codex is done', body: 'Its terminal is waiting for your next message.' });
  assert.strictEqual(statusNotice('working', 'failed', 'Grok').kind, 'errors');
  assert.strictEqual(statusNotice('starting', 'working', 'x'), null);
  assert.strictEqual(statusNotice('needs-you', 'done', 'x'), null, 'done only after working');
  assert.strictEqual(statusNotice('working', 'working', 'x'), null);
  assert.strictEqual(statusNotice('working', 'exited', 'x'), null);
});

test('resume ids: read from the files Akron keeps for its own chats, never written, never unsafe', () => {
  const { resumeIdFor } = require('../electron/cli-resume-ids');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-resume-ids-'));
  const before = () => fs.readdirSync(dir).map((f) => f + ':' + fs.readFileSync(path.join(dir, f), 'utf8')).join('|');
  fs.writeFileSync(path.join(dir, 'claude-sessions.json'), JSON.stringify({ entries: { c1: { sessionId: '7f1c2a9e-1111-4b2c-9d3e-abcdefabcdef', cwd: '/work/shop', at: 5 }, bad: { sessionId: '$(reboot)' } }, owned: {} }));
  fs.writeFileSync(path.join(dir, 'codex-threads.json'), JSON.stringify({ c2: { threadId: 'thr_0199abcd', key: 'k', at: 7 } }));
  fs.writeFileSync(path.join(dir, 'opencode-sessions.json'), JSON.stringify({ entries: { c3: { sessionId: 'ses_abc123XYZ', cwd: 'relative/dir', at: 9 } } }));
  const snap = before();
  assert.deepStrictEqual(resumeIdFor('c1', 'claude', { dir }), { ok: true, agent: 'claude', sessionId: '7f1c2a9e-1111-4b2c-9d3e-abcdefabcdef', cwd: '/work/shop', at: 5 });
  assert.deepStrictEqual(resumeIdFor('c2', 'chatgpt', { dir }), { ok: true, agent: 'chatgpt', sessionId: 'thr_0199abcd', cwd: '', at: 7 });
  assert.deepStrictEqual(resumeIdFor('c3', 'opencode', { dir }), { ok: true, agent: 'opencode', sessionId: 'ses_abc123XYZ', cwd: '', at: 9 }, 'a relative folder is not used');
  assert.deepStrictEqual(resumeIdFor('bad', 'claude', { dir }), { ok: false, reason: 'bad_id' });
  assert.deepStrictEqual(resumeIdFor('c1', 'chatgpt', { dir }), { ok: false, reason: 'no_session' }, 'another agent\'s session is not used');
  assert.deepStrictEqual(resumeIdFor('c1', 'grok', { dir }), { ok: false, reason: 'not_supported' });
  assert.deepStrictEqual(resumeIdFor('', 'claude', { dir }), { ok: false, reason: 'no_chat' });
  assert.deepStrictEqual(resumeIdFor('draft', 'claude', { dir }), { ok: false, reason: 'no_chat' });
  assert.deepStrictEqual(resumeIdFor('c1', 'claude', { dir: path.join(dir, 'missing') }), { ok: false, reason: 'no_session' });
  assert.strictEqual(before(), snap, 'the files are only read');
  // An ordinary coding turn of Claude Code is kept beside the full session: the one that had the last turn goes on.
  const two = (full, solo) => { fs.writeFileSync(path.join(dir, 'claude-sessions.json'), JSON.stringify({ entries: { ...(full ? { c4: { sessionId: 'full-0001', cwd: '/w', at: full } } : {}), ...(solo ? { 'c4#solo': { sessionId: 'solo-0001', cwd: '/w', at: solo } } : {}), other: { sessionId: 'other-001', cwd: '/w', at: 99 } } })); return resumeIdFor('c4', 'claude', { dir }).sessionId; };
  assert.deepStrictEqual([two(0, 5), two(5, 0), two(5, 9), two(9, 5), two(0, 0)], ['solo-0001', 'full-0001', 'solo-0001', 'full-0001', undefined]);
  // The real file names match the modules that write them.
  assert.match(read('electron', 'claude-resume.js'), /'claude-sessions\.json'/);
  assert.match(read('electron', 'codex-app-server.js'), /'codex-threads\.json'/);
  assert.match(read('electron', 'opencode-cli.js'), /'opencode-sessions\.json'/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a quick question that ran outside the chat\'s session goes along into the terminal with the first message, for every agent that keeps one', async () => {
  const { resumeIdFor } = require('../electron/cli-resume-ids'); const { behindNote } = await esm(); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-missed-'));
  const knew = [{ role: 'user', content: 'Build the shop' }, { role: 'assistant', content: 'The shop stands.' }]; const quick = [{ role: 'user', content: 'Which number stands in the picture?' }, { role: 'assistant', content: '4827' }];
  fs.writeFileSync(path.join(dir, 'claude-sessions.json'), JSON.stringify({ entries: { c: { sessionId: 'sess-0001', cwd: '/w', at: 5, history: knew } } })); fs.writeFileSync(path.join(dir, 'codex-threads.json'), JSON.stringify({ c: { threadId: 'sess-0001', cwd: '/w', at: 5, history: knew } })); fs.writeFileSync(path.join(dir, 'opencode-sessions.json'), JSON.stringify({ entries: { c: { sessionId: 'sess-0001', cwd: '/w', at: 5, history: knew } } }));
  for (const agent of ['claude', 'chatgpt', 'opencode']) {
    const r = resumeIdFor('c', agent, { dir, said: [...knew, ...quick] }); assert.strictEqual(r.behind, 2, agent); const sent = `${r.before}Add 1 to it.`;
    assert.match(sent, /User: Which number stands in the picture\?\n\nAssistant: 4827\n\n[^\n]+\nAdd 1 to it\.$/, agent); assert.ok(!sent.includes('Build the shop'), 'what it knows is not said again');
    for (const said of [knew, [], [{ role: 'user', content: 'Another beginning altogether' }, ...quick]]) { const o = resumeIdFor('c', agent, { dir, said }); assert.ok(o.ok && !('behind' in o) && !('before' in o), `${agent}: nothing to add`); }
    const long = resumeIdFor('c', agent, { dir, said: [...knew, quick[0], { role: 'assistant', content: 'x'.repeat(30000) }] }); assert.deepStrictEqual([long.behind, long.before], [2, ''], 'too long to go along: the person is told');
  }
  // No session is kept (only quick questions so far, or this agent keeps none): a new one is told the whole chat.
  for (const [agent, where] of [['claude', dir], ['claude', path.join(dir, 'missing')], ['cursor', dir]]) { const r = resumeIdFor('quick-only', agent, { dir: where, said: quick }); assert.deepStrictEqual([r.ok, r.behind], [false, 2]); assert.match(r.before, /Assistant: 4827/); assert.ok(!('before' in resumeIdFor('quick-only', agent, { dir: where, said: [] }))); }
  const { startCommand } = await esm(); assert.deepStrictEqual(startCommand({ bin: 'claude', agentId: 'claude', prompt: 'Add 1 to it.', before: 'x' }), { command: 'claude', paste: 'Add 1 to it.' }); assert.deepStrictEqual(startCommand({ bin: 'claude', agentId: 'claude', prompt: '', before: 'x' }), { command: 'claude', paste: '' });
  assert.match(behindNote(2, 'Codex'), /^Codex does not know the last 2 messages of this chat/); assert.match(behindNote(1, 'Codex'), /the last message of/); assert.strictEqual(behindNote(0), ''); assert.strictEqual(behindNote(undefined), '');
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src/components/chat/AgentTerminal.jsx'), 'utf8'); assert.match(ui, /cliResumeId\(convId, agent\.id, said\)/); assert.match(ui, /const text = L\.before \+ L\.paste;/); assert.match(ui, /heldMessageNote\(hold === 'early' && now - L\.startedAt < 3000 \? '' : hold, L\.paste \|\| L\.given,/, 'the person reads their own words');
  assert.strictEqual((fs.readFileSync(path.join(__dirname, '..', 'src/App.jsx'), 'utf8').match(/getSaid=\{saidInChat\}/g) || []).length, 2, 'both places where the terminal opens');
});

test('wired: IPC, the terminal bar\'s status and New session, the first tab\'s output, the chat\'s box', () => {
  assert.match(read('electron', 'ipc', 'ipc-runtimes.js'), /ipcMain\.handle\('autobot:cliResumeId', async \(_event, convId, agentId, said\) => \{/);
  assert.match(read('electron', 'preload.js'), /  cliResumeId: \(convId, agentId, said\) => ipcRenderer\.invoke\('autobot:cliResumeId', convId, agentId, said\),/);
  const term = read('src', 'components', 'chat', 'AgentTerminal.jsx');
  assert.match(term, /api\.cliResumeId\(convId, agent\.id, said\)/);
  assert.match(term, /const sc = startCommand\(\{ bin: cmd, agentId: agent\.id, resumeId, prompt, before: missed\.before, platform: plat, screenArgs: .+\}\);/);
  assert.match(term, /const dir = \(resumeId && resume\.cwd\) \|\| cwd \|\| '';/, 'a resumed Claude session opens in its own folder');
  assert.match(term, /data-testid="agent-term-status"/);
  assert.match(term, /onClick=\{\(\) => \{ setFresh\(true\); setRun\(\(n\) => n \+ 1\); \}\}/, 'New session');
  assert.match(term, /if \(n\) sendDesktopNotification\(n\.kind, n\.title, n\.body, settingsRef\.current, \{ convId \}\);/);
  assert.match(term, /firstTabTitle=\{launch\.title\}/);
  assert.match(term, /onStartTab=\{onStartTab\}/);
  assert.match(term, /const prompt = \(!tookDraftRef\.current && takeDraft \?/, 'the chat box is read once, when the terminal opens');
  const panel = read('src', 'ide', 'TerminalPanel.jsx');
  assert.match(panel, /initialCommand = '', firstTabTitle = '', onStartTab, onTyped \}\)/);
  // Hunt 59: the start tab's shell-integration nonce goes with it, so the command marks are trusted.
  assert.match(panel, /try \{ if \(onStartTabRef\.current\) onStartTabRef\.current\(id, siNonce\); \} catch \(_\) \{\}/);
  const app = read('src', 'App.jsx');
  assert.strictEqual((app.match(/convId=\{activeId\} settings=\{settings\} takeDraft=\{takeComposerDraft\}/g) || []).length, 2, 'both terminals (chat area and right pane)');
  assert.match(app, /const takeComposerDraft = useCallback\(\(\) => \{ const el = inputRef\.current;/);
  const css = read('src', 'styles', 'agent-terminal.css');
  assert.match(css, /\.agent-term-status\.s-needs-you i \{ background: #f59e0b; \}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});

test('the terminal opens the agent the chat runs on before the default agent (an OpenCode chat opened Claude Code, 5 Dec)', async () => {
  const { termAgentFor } = await esm();
  const ids = ['claude', 'chatgpt', 'opencode', 'grok'];
  assert.strictEqual(termAgentFor({ chatAgent: 'opencode', defaultAgent: 'claude', ids }), 'opencode');
  assert.strictEqual(termAgentFor({ chosen: 'grok', chatAgent: 'opencode', defaultAgent: 'claude', ids }), 'grok', 'a pick for this chat wins');
  assert.strictEqual(termAgentFor({ chatAgent: 'free', defaultAgent: 'chatgpt', ids }), 'chatgpt', 'a chat on a model without a CLI uses the default agent');
  assert.strictEqual(termAgentFor({ chatAgent: 'auto', defaultAgent: 'auto', ids }), 'claude');
  assert.strictEqual(termAgentFor(), 'claude');
});

test('a screen that drew and went quiet without working reads Ready, not Starting (OpenCode\'s prompt, 5 Dec)', async () => {
  const { createTermStatus, statusNotice, STATUS_TEXT } = await esm();
  const st = createTermStatus({ quietMs: 2500, nonce: 'n0nce' });
  assert.strictEqual(st.tick(5000), 'starting', 'nothing drawn yet: still starting');
  st.feed('\x1b]133;C;n0nce\x07', 5000);
  st.feed('\x1b[1mopencode\x1b[0m  Ask anything… "Fix broken tests"', 5200);
  assert.strictEqual(st.tick(6000), 'starting', 'still drawing');
  assert.strictEqual(st.tick(7800), 'ready');
  assert.strictEqual(STATUS_TEXT.ready, 'Ready');
  assert.strictEqual(statusNotice('starting', 'ready'), null, 'no notification for a screen that is ready');
  assert.strictEqual(st.feed('Thinking… (esc to interrupt)', 8000), 'working');
  assert.strictEqual(st.tick(11000), 'done');
  st.feed('\x1b]133;D;0;n0nce\x07', 12000);
  st.feed('\x1b]133;C;n0nce\x07', 20000);
  assert.strictEqual(st.tick(30000), 'starting', 'a restart waits for its own screen again');
});

test('a message given with the start line counts as taken when the program works, whatever words it uses for that', async () => {
  const { createTermStatus, tookGiven } = await esm();
  // OpenCode draws "esc interrupt", Claude Code moves the cursor in place of the spaces.
  const o = createTermStatus(); assert.strictEqual(o.feed('\x1b[2mesc \x1b[0minterrupt', 1000), 'working');
  const c = createTermStatus(); assert.strictEqual(c.feed('(3s \u00b7 esc\x1b[1Cto\x1b[1Cinterrupt)', 1000), 'working');
  for (const state of ['working', 'ready', 'done', 'needs-you']) assert.ok(tookGiven({ state, waitedMs: 100 }), state);
  // No known word at all, and a sign that never rests: after some seconds on its own screen it has it.
  assert.ok(!tookGiven({ state: 'starting', waitedMs: 3000 })); assert.ok(tookGiven({ state: 'starting', waitedMs: 5500 }));
  assert.ok(!tookGiven({ state: 'starting', waitedMs: 9000, loading: true }), 'a question can still come');
  // Its first question, or a program that is not there: never, however long it takes. Only a shell that says nothing has an end.
  for (const hold of ['asks', 'starting', 'ended']) assert.ok(!tookGiven({ hold, state: 'needs-you', waitedMs: 3600000 }), hold);
  assert.ok(!tookGiven({ hold: 'early', state: 'ready', waitedMs: 9000 })); assert.ok(tookGiven({ hold: 'early', state: 'starting', waitedMs: 21000 }));
  // A start-up file that hands over to another shell or to tmux: no marks ever, but the program is seen working.
  for (const state of ['working', 'done']) assert.ok(tookGiven({ hold: 'early', state, waitedMs: 2000 }), state);
  assert.match(read('src/components/chat/AgentTerminal.jsx'), /if \(L\.given && tookGiven\(\{ hold, state: L\.tracker\.state, waitedMs: now - L\.waitFrom, loading: L\.tracker\.loading \}\)\) \{ L\.given = ''; notInRef\.current\.delete\(L\.chat\); \}/);
});

test('signing in: the message waits for the browser and the code, and for the question about the folder after it', async () => {
  const url = `https://example.com/oauth/authorize?code=true&client_id=${'abcdefghij'.repeat(22)}`; const login = 'Select login method:\r\n\u276f 1. Account with subscription\r\n  2. Console account'; const forEver = { until: 300000 };
  // Claude Code: the address alone is longer than any home screen.
  assert.strictEqual(await goesIn([[1000, login], [4200, 'Opening browser to sign in\u2026'], [7000, `Browser didn't open? Use the URL below to sign in\r\n${url}\r\nPaste code here if prompted >`]], { ...forEver, keys: [[4000, '\r']] }), null);
  assert.strictEqual(await goesIn([[1000, login], [4200, 'Paste the authorization code below:\r\n>']], { ...forEver, keys: [[4000, '\r']] }), null, 'Antigravity');
  assert.strictEqual(await goesIn([[1000, 'Paste your token here\r\n>\r\nenter submit']], forEver), null, 'Grok');
  // Codex: its "esc to cancel" is no sign of work, so what it asks after that is still held.
  const codex = [[1000, '\u203a 1. Sign in with ChatGPT\r\nPress Enter to continue'], [4200, `Finish signing in via your browser\r\nIf the link doesn't open automatically, open the following link\r\n${url}\r\nPress Esc to cancel`], [13000, 'Do you trust the contents of this directory?\r\n\u203a 1. Yes, continue\r\n  2. No, quit']];
  assert.strictEqual(await goesIn(codex, { ...forEver, keys: [[4000, '\r']] }), null); const at = await goesIn([...codex, [20100, `>_ OpenAI Codex ${'model and directory of this session '.repeat(3)}\r\n\u203a Ask Codex to do anything\r\n? for shortcuts`]], { ...forEver, keys: [[4000, '\r'], [20000, '\r']] }); assert.ok(at > 20000 && at < 23000, `signed in and answered: it goes in: ${at}`);
});

test('an answer by mouse, Space or a letter counts once the program goes on, and drawing the question again is not going on', async () => {
  const kimi = '\x1b[2JTrust this project?\r\n/work/shop\r\n\u276f Trust and continue\r\n  Exit'; const rows = (n) => `\x1b[3;1H${n ? '  ' : '\u276f '}Trust and continue\x1b[4;1H${n ? '\u276f ' : '  '}Exit`; const home = '\x1b[2JWelcome to Kimi Code!\r\nSend /help for help information.\r\nDirectory: /work/shop\r\nModel: kimi';
  const moved = (x) => `\x1b[<35;${x};3M`; const wait = { until: 300000 };
  for (const [name, keys] of Object.entries({ Space: [[5000, ' ']], click: [[4800, moved(4)], [5000, '\x1b[<0;5;3M'], [5060, '\x1b[<0;5;3m'], [5300, moved(9)], [6100, moved(12)]], Return: [[5000, '\r']], 'Return, then the mouse': [[5000, '\r'], [5040, moved(7)], [5600, moved(8)]] })) {
    const at = await goesIn([[1000, kimi], [5100, home]], { ...wait, keys }); assert.ok(at >= 6500 && at <= 8500, `${name}: ${at}`);
  }
  // Keys that it passes over, then a look at the list: the rows are drawn again, and nobody has answered.
  assert.strictEqual(await goesIn([[1000, kimi], [6010, rows(1)], [6410, rows(0)], [7000, rows(1)]], { ...wait, keys: [[5000, 'y'], [6000, '\x1b[B'], [6400, '\x1b[A'], [6990, moved(3)]] }), null);
  assert.strictEqual(await goesIn([[1000, kimi], ...Array.from({ length: 60 }, (_, i) => [2000 + i * 100, rows(i % 2)])], { ...wait, keys: Array.from({ length: 60 }, (_, i) => [1990 + i * 100, moved(i)]) }), null, 'however long the mouse goes over it');
  assert.strictEqual(await goesIn([[1000, OPENINGS['Grok 1.0.122']], [5100, '\x1b[?2026h\x1b[1;1H\x1b[0m\x1b[?2026l']], { ...wait, keys: [[5000, 'x']] }), null, 'a frame without a word is no new screen');
});

test('a continued chat that ends with such words goes on, also in a program whose box is not known here', async () => {
  const box = '\r\n\r\n\u2503  Build  a model of yours  OpenCode Zen\r\n  /work/shop:main   ctrl+p commands   12.4K (6%)   tab agents'; const open = (said) => goesIn([[1000, `# Shop\r\n${said}${box}`]], { resumed: true, until: 300000 });
  for (const said of ['All tests pass.', 'The form is ready: people can enter details and pay.', 'The pictures now stand in the center view.', 'Shall I delete the old table? (y/n)', 'The script waits: press Enter to continue.']) { const at = await open(said); assert.ok(at && at <= 3500, `${said} ${at}`); }
  assert.strictEqual(await goesIn([[1000, OPENINGS['Codex 0.180, hooks']]], { resumed: true, until: 300000 }), null, 'a real list is still one');
});

test('a shell that never says that the program began: the person reads where their message is', async () => {
  const { heldMessageNote } = await esm(); assert.strictEqual(heldMessageNote('early', 'six oranges', 'Codex'), 'Your message goes in as soon as Codex is ready: \u201csix oranges\u201d'); assert.strictEqual(heldMessageNote('starting', 'six oranges'), '');
});
