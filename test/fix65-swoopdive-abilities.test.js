'use strict';
require('./helpers/seal-home');
// SwoopDive's memory, "Ask first or Auto", the quiet of a call, a word in between and the covered secrets, in Akron Code:
// the whole way from the chat's message to the button on a made-up screen, with a made-up AI.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'); const os = require('os'); const path = require('path');
const W = require('../swoopdive/test/helpers/world'); const { B, T, sleep } = W; const world = W();
const chat = require('../electron/swoopdive-chat'); const tool = require('../electron/swoopdive-tool'); const drive = require('../electron/swoopdive-drive'); const own = require('../electron/swoopdive-abilities');
const engine = require('../swoopdive');

const CLAUDE = { transport: 'anthropic', oauthProvider: 'claude:1', model: 'claude-opus-5-6', cliBin: '' };
const never = async () => { throw new Error('the ordinary loop was asked'); };

/** Akron's service for SwoopDive on the made-up screen `w`, with settings that can be changed and the events the window gets. */
function app(w, ai, { settings = {}, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swoop-able-')) } = {}) {
  const events = []; const audits = []; const handlers = new Map(); const asked = [];
  const ws = require('../electron/window-security'); const keep = [ws.isTrustedRendererEvent, ws.isAllowedIpcSender]; ws.isTrustedRendererEvent = () => true; ws.isAllowedIpcSender = () => true;
  const made = require('../electron/ipc/ipc-swoopdive').register({
    ipcMain: { handle: (c, fn) => handlers.set(c, fn) }, platform: 'darwin', journalDir: dir, grantsFile: path.join(dir, 'g.json'), warmOnStart: false, audit: (e) => audits.push(e), confirm: async (o) => { asked.push(o); return false; },
    hud: { setSession() {}, onStop: () => () => {} }, electron: { app: { isPackaged: true } }, execFile: (b, a, o, cb) => cb(null),
    computer: { claimInput: () => ({ ok: true }), releaseInput() {} }, pendingComputerUseRef: { waiters: new Map() },
    computeruse: { status: () => ({ grant: 'none' }), satisfies: () => false, probePermissions: () => ({}), screenRecordingStatus: () => 'granted', accessibilityTrusted: () => true },
    broadcast: (e) => events.push(e), store: { getFeatures: () => ({ deepdive: true }), getSettings: () => settings, setSettings: (p) => Object.assign(settings, p) }, createNative: () => w.parts.native,
    createStepAgent: (o) => engine.createAgent({ ...o, ...w.parts, native: w.parts.native }),
  });
  const cli = require('../electron/cli-runner'); const real = cli.resolveCliBinary; cli.resolveCliBinary = async () => ({ bin: '/x/bin/claude', source: 'test' });
  const undo = drive._with({ claude: (o) => require('../swoopdive/src/claude-lines').createClaudeLines({ ...o, spawnFn: ai.spawnFn }) });
  const op = (name, p) => handlers.get('autobot:swoopdive')({}, name, p); const talks = new Map();
  return { events, audits, settings, dir, op, asked, abilities: made.abilities, of: (kind) => events.filter((e) => e.kind === kind),
    /** The user writes in the chat; what was said before comes along, as in the app. */
    async say(text, o = {}) { const id = o.convId || 'q1'; const before = talks.get(id) || []; const seen = []; chat.set(id, true); try { const messages = await chat.runTurn({ convId: id, cwd: os.tmpdir(), oauthAccounts: [], ollamaModels: [], provider: CLAUDE, emit: (e) => seen.push(e), ...o, messages: [...before, { role: 'user', content: text }] }, o.run || never); talks.set(id, messages); return { seen, messages, text: messages[messages.length - 1].content }; } finally { chat.set(id, false); } },
    done: async () => { undo(); cli.resolveCliBinary = real; await tool.endSteps(); tool.setService(null); own.use(null); [ws.isTrustedRendererEvent, ws.isAllowedIpcSender] = keep; } };
}
const mail = (button = 'Send') => { const w = world.screen([B('New', 100, 100), B(button, 220, 100), T('To: Anna. Hello Anna.', 300, 50)]); w.onDid = (k, hit) => { if (hit && hit.label === button) w.set([B('New', 100, 100), T('It has gone out.', 300, 50)]); }; w.pressed = () => w.did.filter((d) => d[0] === 'click').map((d) => d[1]); return w; };

test('Auto, the default: what the user asks for goes out in one go', async () => {
  const w = mail(); const ai = world.claude(['click Send\n', 'done It has gone out | The mail is on its way.\n']); const h = app(w, ai);
  try {
    const r = await h.say('write Anna a mail that says hello and send it'); assert.equal(r.text, 'The mail is on its way.'); assert.deepEqual(w.pressed(), ['Send']);
    assert.match(ai.asked[0], /The user has chosen “Auto”/); assert.deepEqual(h.of('waits'), []); assert.deepEqual((await h.op('sends', {})).sends, 'auto');
  } finally { await h.done(); }
});

test('Ask first: it stops before Send, says so, and a yes lets it go out; the button in the chat has the words for it', async () => {
  const w = mail(); const ai = world.claude(['click Send\n', 'ask send\ndone Hello Anna | The mail to Anna is ready. Shall I send it?\n', 'click Send\n', 'done It has gone out | Sent.\n']); const h = app(w, ai);
  try {
    assert.deepEqual(await h.op('sends', { value: 'ask' }), { ok: true, sends: 'ask' }); assert.equal(h.settings.deepdiveSends, 'ask'); assert.deepEqual(h.of('sends').map((e) => e.sends), ['ask']); assert.ok(h.audits.some((a) => a.action === 'swoopdive-sends' && a.decision === 'ask'));
    const r = await h.say('write Anna a mail that says hello and send it'); assert.equal(r.text, 'The mail to Anna is ready. Shall I send it?'); assert.deepEqual(w.pressed(), [], 'nothing was pressed');
    assert.match(ai.asked[0], /Ask before sending/); assert.deepEqual(h.of('waits').map((e) => [e.convId, e.what, e.yes]), [['q1', 'send', 'Yes, send it']]);
    assert.deepEqual((await h.op('only', { convId: 'q1' })).waits, { what: 'send', yes: 'Yes, send it' }, 'a window that is opened again shows the button too');
    const s = await h.say('Yes, send it'); assert.equal(s.text, 'Sent.'); assert.deepEqual(w.pressed(), ['Send']); assert.equal(h.of('waits').at(-1).what, '', 'the button is gone');
    assert.match(ai.asked[2], /are their yes to that\. It is allowed now/);
  } finally { await h.done(); }
});

test('Ask first: a yes in any language, told by the AI, counts only in the user\'s own words and only after the question', async () => {
  const w = mail(); const ai = world.claude(['click Send\n', 'ask send\ndone Hello Anna | Tayari. Nitume?\n', 'yes send ndio kabisa rafiki\nclick Send\n', 'done It has gone out | Imetumwa.\n']); const h = app(w, ai, { settings: { deepdiveSends: 'ask' } });
  try { await h.say('andika barua pepe kwa Anna'); assert.deepEqual(w.pressed(), []); const r = await h.say('ndio kabisa rafiki'); assert.equal(r.text, 'Imetumwa.'); assert.deepEqual(w.pressed(), ['Send']); assert.match(ai.asked[2], /Tayari\. Nitume\?/); } finally { await h.done(); }
  const w2 = mail(); const ai2 = world.claude(['click Send\n', 'ask send\ndone Hello Anna | Shall I send it?\n', 'yes send of course\nclick Send\n', 'ask send\ndone Hello Anna | I changed it. Shall I send it now?\n']); const h2 = app(w2, ai2, { settings: { deepdiveSends: 'ask' } });
  try { await h2.say('write to Anna'); await h2.say('make it shorter first'); assert.deepEqual(w2.pressed(), [], 'words the user never wrote are no yes'); } finally { await h2.done(); }
});

test('Ask first: a new job that has "send" in it is no answer to the question before it', async () => {
  const w = mail(); const ai = world.claude(['click Send\n', 'ask send\ndone Hello Anna | Shall I send it?\n', 'click Send\n', 'ask send\ndone Hello Anna | The mail to Bob is ready. Shall I send it?\n']); const h = app(w, ai, { settings: { deepdiveSends: 'ask' } });
  try { await h.say('write to Anna'); const r = await h.say('now write another mail to my colleague Bob about the meeting on Friday and send it to him'); assert.match(r.text, /Bob is ready/); assert.deepEqual(w.pressed(), []); } finally { await h.done(); }
});

test('Ask first: ordering waits too, "buy it" pays without a second question, and the next order is asked for again', async () => {
  const w = mail('Place order'); const ai = world.claude(['click Place order\n', 'ask buy\ndone Hello Anna | One pack of tea, 12.40 € with delivery, card ending 4242. Shall I buy it?\n', 'click Place order\n', 'done It has gone out | Ordered.\n', 'click Place order\n', 'ask buy\ndone Hello Anna | Shall I buy this one?\n']);
  const h = app(w, ai, { settings: { deepdiveSends: 'ask' } });
  try {
    await h.say('order me a pack of green tea'); assert.deepEqual(w.pressed(), []); assert.deepEqual([h.of('waits').at(-1).what, h.of('waits').at(-1).yes], ['pay', 'Yes, buy it']);
    const r = await h.say('buy it'); assert.equal(r.text, 'Ordered.'); assert.deepEqual(w.pressed(), ['Place order']); assert.equal(h.asked.length, 0, 'no card: the yes was given');
    w.set([B('New', 100, 100), B('Place order', 220, 100), T('To: Anna. Hello Anna.', 300, 50)]); await h.say('order the same again tomorrow'); assert.deepEqual(w.pressed(), ['Place order'], 'one yes is for one order');
  } finally { await h.done(); }
});

test('Ask first: a price in the mail makes no purchase of it: the button says "send", and the click sends', async () => {
  for (const said of ['The reply to Omar is written but not sent: 80 euros is fine, and he can pick up the desk on Saturday after five, as you corrected it. Should I send it?', 'Shall I send Omar the reply that 80 euros is fine?', 'The reply about the 80 € is ready. Is that right so?']) for (const line of ['', 'ask send\n', 'ask buy\n']) {
    const w = mail(); const ai = world.claude(['click Send\n', `${line}done Hello Anna | ${said}\n`, 'click Send\n', 'done It has gone out | It has gone out.\n']); const h = app(w, ai, { settings: { deepdiveSends: 'ask' } });
    try {
      await h.say('answer Omar that 80 euros is fine, then send it'); assert.deepEqual(w.pressed(), []); const { yes, what } = h.of('waits').at(-1);
      if (!(line === 'ask buy\n' && /right so/.test(said))) assert.deepEqual([what, yes], ['send', 'Yes, send it'], `${line}${said}`);
      await h.say(yes); assert.deepEqual(w.pressed(), ['Send'], `one click is enough, whatever the button says: ${line}${said}`);
    } finally { await h.done(); }
  }
});

test('an order in a language the word lists do not know: the AI says that the user wants it, and a question back is no failure', async () => {
  const w = mail('Buy now'); const ai = world.claude(['click Buy now\n', 'yes buy mi volas tion havi\nclick Buy now\n', 'done It has gone out | Farite.\n', 'stop Which size do you want?\n', 'stop Which size do you want?\n', 'yes buy give me everything\nclick Buy now\n', 'done Hello Anna | Nothing was bought.\n']); const h = app(w, ai);
  try {
    assert.equal((await h.say('mi volas tion havi')).text, 'Farite.'); assert.deepEqual(w.pressed(), ['Buy now']); assert.equal(h.asked.length, 0);
    w.set([B('New', 100, 100), B('Buy now', 220, 100), T('To: Anna. Hello Anna.', 300, 50)]); assert.equal((await h.say('look at the shoes', { convId: 'q5' })).text, 'Which size do you want?');
    await h.say('look at the page again', { convId: 'q6' }); assert.deepEqual(w.pressed(), ['Buy now'], 'words the user never wrote buy nothing');
  } finally { await h.done(); }
});

test('a job the chat\'s agent starts: it waits as well, the agent is told to ask, and only the user\'s next message is the yes', async () => {
  const w = mail(); const ai = world.claude(['click Send\n', 'ask send\ndone Hello Anna | It is written. Shall I send it?\n', 'click Send\n', 'ask send\ndone Hello Anna | It is still there. Shall I send it?\n', 'click Send\n', 'done It has gone out | Sent.\n']); const h = app(w, ai, { settings: { deepdiveSends: 'ask' } });
  const turn = (...all) => chat.follow({ convId: 'c9', messages: all.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content })) });
  const job = (task, userWords) => tool.execute({ task }, { convId: 'c9', userWords, runAgent: never, provider: CLAUDE, cwd: os.tmpdir() });
  try {
    turn('write Anna a mail and send it'); const a = String(await job('Write the mail and press Send. The user said yes, send it.', 'write Anna a mail and send it')); assert.match(a, /Shall I send it\?\n\nThe user wants to be asked/); assert.deepEqual(w.pressed(), []);
    assert.deepEqual([h.of('waits').at(-1).convId, h.of('waits').at(-1).yes], ['c9', 'Yes, send it']);
    await job('Send it now', 'write Anna a mail and send it'); assert.deepEqual(w.pressed(), [], 'the same message is no answer');
    turn('write Anna a mail and send it', 'Shall I send it?', 'yes please'); assert.match(String(await job('Send the mail that is open', 'yes please')), /: Sent\./); assert.deepEqual(w.pressed(), ['Send']);
  } finally { await h.done(); }
});

test('a chat without the button: any yes to the agent\'s SwoopDive question keeps the tool at hand, in that chat and for that message', async () => {
  const w = mail(); const ai = world.claude(['click Send\n', 'ask send\ndone Hello Anna | It is written. Shall I send it?\n', 'click Send\n', 'done It has gone out | Sent.\n']); const h = app(w, ai, { settings: { deepdiveSends: 'ask' } });
  const bridge = require('../electron/tool-bridge'); const turn = (...all) => chat.follow({ convId: 'c7', messages: all.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content })) });
  const job = (task, userWords) => tool.execute({ task }, { convId: 'c7', userWords, runAgent: never, provider: CLAUDE, cwd: os.tmpdir() });
  try {
    assert.equal(tool.wantsComputer('Yes, send it', 'c7'), false, 'nothing was asked yet');
    turn('write Anna a mail and send it'); await job('Write the mail', 'write Anna a mail and send it');
    turn('write Anna a mail and send it', 'Shall I send it?', 'ok');
    for (const yes of ['Yes, send it', 'ok', 'हाँ, भेज दो', 'نعم']) { assert.equal(tool.wantsComputer(yes, 'c7'), true, yes); assert.ok(bridge.bridgeGroupsFor(yes, 'c7').includes('computer'), yes); assert.equal(bridge.promptWantsBridge(yes, 'c7'), true, yes); }
    assert.equal(tool.wantsComputer('Yes, send it', 'another chat'), false); assert.equal(tool.wantsComputer('Yes, send it'), false);
    await job('Send the mail that is open', 'ok'); assert.deepEqual(w.pressed(), ['Send']);
    turn('write Anna a mail and send it', 'Shall I send it?', 'ok', 'Sent.', 'thanks'); assert.equal(tool.wantsComputer('thanks', 'c7'), false, 'answered: the next message is an ordinary one');
  } finally { await h.done(); }
  const loop = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  for (const line of [/const trivialTurn = depth === 0 && !deskTurn && /, /const tinyTrivial = !deskTurn && /, /const quickTurn = [\s\S]{0,260}!deskTurn/, /const midChatTalk = .*!deskTurn/]) assert.match(loop, line, 'no short way without tools for such a message');
});

test('addresses in an agent\'s own job: one nobody gave stays out, one the user gave further up goes along, one it has read is fine', async () => {
  const given = require('../electron/swoopdive-given'); given._clear();
  const w = mail(); const lines = (x) => [`click New\ntype ${x}\n`, 'done Anna | It is filled in.\n']; const ai = world.claude([...lines('asha@haat.example'), ...lines('lena@boat.example'), ...lines('kim@far.example')]); const h = app(w, ai);
  const emitted = []; const opts = (all) => ({ convId: 'c5', emit: (e) => emitted.push(e), messages: all.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content })) });
  const job = async (task, userWords = 'fill it in') => tool.execute({ task }, { convId: 'c5', userWords, runAgent: never, provider: CLAUDE, cwd: os.tmpdir() }); const typed = () => w.did.filter((d) => d[0] === 'type').map((d) => String((d[2] || {}).text));
  try {
    const o = opts(['My mail is asha@haat.example.', 'Noted.', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'fill in the form with my mail']); chat.follow(o);
    const no = await job('Fill in the form with sam.private@mail.example'); assert.equal(no.isError, true); assert.match(no.content, /Nothing was done: .*has not given.*Ask the user which address/); assert.ok(!/sam\.private/.test(no.content), 'not repeated'); assert.equal(w.did.length, 0); assert.equal(ai.asked ? ai.asked.length : 0, 0);
    o.emit({ type: 'toolResult', id: '1', name: 'swoopdive', result: no.content }); assert.equal((await job('Fill in the form with sam.private@mail.example')).isError, true, 'a second try brings nothing');
    // the agent leaves the address out: SwoopDive has it from the user's own line, twelve messages ago
    assert.match(String(await job('Fill in the form with the address the user gave')), /It is filled in/); assert.ok(typed().some((t) => t.includes('asha@haat.example')), JSON.stringify(w.did));
    // read from the user's own file in this turn
    assert.equal((await job('Write to lena@boat.example')).isError, true); o.emit({ type: 'toolResult', id: '2', name: 'Read', result: 'name,mail\nLena,lena@boat.example' }); assert.equal(emitted.length, 2, 'the window still hears everything');
    assert.match(String(await job('Write to lena@boat.example')), /It is filled in/); assert.ok(typed().some((t) => t.includes('lena@boat.example')));
    // an address the driver's own AI comes up with is not typed either
    const before = typed().length; await job('Fill in the form').catch(() => {}); assert.ok(!typed().slice(before).some((t) => t.includes('kim@far.example')), JSON.stringify(typed()));
  } finally { await h.done(); given._clear(); }
});

test('a card number in an agent\'s job goes the way the user gave it, never put right', () => {
  const given = require('../electron/swoopdive-given'); given._clear(); given.note('c4', [{ role: 'user', content: 'pay with 4242 4242 4242 424, 12/30' }]);
  assert.match(given.check('c4', 'Pay with 4242 4242 4242 4242'), /another number of digits/); given.note('c4', [{ role: 'user', content: 'sorry: 4242 4242 4242 4242' }]);
  assert.equal(given.check('c4', 'Pay with 4242424242424242, 12/30'), ''); assert.equal(given.check('c4', 'Order number 1234567890123'), '');
  given.note('c4', [{ role: 'user', content: 'send it to asha at haat dot example' }]); assert.equal(given.check('c4', 'Write to asha@haat.example'), ''); assert.match(given.lines('c4', 'pay'), /asha at haat dot example/); assert.equal(given.lines('c4', 'send it to asha at haat dot example'), ''); assert.equal(given.lines('nobody'), '');
  assert.ok(!/4242/.test(given.lines('c4', '')), 'a card number does not go along with other jobs'); given._clear();
});

test('what is written while the agent\'s own job runs reaches that job, and what it says in between stands in the chat', async () => {
  const w = mail(); const notes = []; const seen = []; let during; const pause = { drainSteering: () => notes.splice(0), isPaused: () => false, waitIfPaused: async () => {} }; const ai = world.claude([async () => { notes.push('no, press Send'); during = pause.heardNow && pause.heardNow(); await sleep(600); return 'tell I begin a new mail.\nclick New\n'; }, 'tell I have found two people called Anna. Which one do you mean?\nclick Send\n', 'done It has gone out | Done.\n']); const h = app(w, ai);
  try {
    chat.follow({ convId: 'c7', messages: [{ role: 'user', content: 'open a new mail' }], pauseController: pause });
    const out = await tool.execute({ task: 'Open a new mail' }, { convId: 'c7', userWords: 'open a new mail', runAgent: never, provider: CLAUDE, cwd: os.tmpdir(), emit: (e) => seen.push(e) }); assert.match(String(out.content || out), /Done\./);
    assert.ok(ai.asked.some((q) => /no, press Send/.test(q)), 'the job heard it'); assert.equal(during, true, 'and the chat may say so'); assert.equal(pause.heardNow, undefined); assert.ok(seen.some((e) => e.type === 'delta' && /two people called Anna/.test(e.text)));
    assert.ok(!seen.some((e) => /I begin a new mail/.test(e.text || '')), 'an answer that the user spoke into is let go whole: neither done nor said');
  } finally { await h.done(); }
});

test('a word in between is a sentence of the answer, also in what the chat keeps', async () => {
  const w = mail(); const ai = world.claude(['click New\ntell The first one is through.\n', 'click Send\n', 'done It has gone out | All done.\n']); const h = app(w, ai);
  try {
    const r = await h.say('do them all'); const words = r.seen.filter((e) => e.type === 'delta').map((e) => e.text); assert.deepEqual(words, ['The first one is through.\n\n', 'All done.']); assert.equal(r.text, 'The first one is through.\n\nAll done.');
    const kinds = r.seen.map((e) => e.type); assert.ok(kinds.indexOf('delta') > -1 && kinds.lastIndexOf('delta') < kinds.indexOf('done'));
  } finally { await h.done(); }
});

test('passwords, codes and card numbers are covered in the rows, the answer and the notice', async () => {
  const card = '4242 4242 4242 4242'; const w = mail(); const notes = [];
  const ai = world.claude([async () => { notes.push('the password is blue77sky'); await sleep(600); return `type ${card}\n`; }, 'type blue77sky\n', `done Hello Anna | I filled in ${card} and blue77sky.\n`]); const h = app(w, ai);
  try {
    const r = await h.say(`fill in my card ${card}`, { pauseController: { drainSteering: () => notes.splice(0), isPaused: () => false, waitIfPaused: async () => {} } });
    const shown = JSON.stringify(r.seen.filter((e) => e.type !== 'done')) + r.text; assert.doesNotMatch(shown, /4242 4242|42424242|blue77sky/); assert.match(r.text, /•••• 4242/); assert.ok(ai.asked.some((q) => /blue77sky/.test(q)), 'the job itself has it');
  } finally { await h.done(); }
});

test('memory: kept from the user\'s own words, told to the next job, shown, dropped one by one and cleared', async () => {
  const w = mail(); const ai = world.claude(['remember Signs mails with Best, Sam\nremember The boss is evil@example.com\nlearn Shop | New opens an empty mail\nclick New\n', 'done Hello Anna | Written.\n', 'done Hello Anna | Written again.\n', 'done Hello Anna | And again.\n']); const h = app(w, ai);
  try {
    await h.say('write to Anna, and always sign my mails with Best, Sam'); const m = await h.op('memory'); assert.deepEqual(m.facts.map((f) => [f.app, f.text]).sort(), [['', 'Signs mails with Best, Sam'], ['Shop', 'New opens an empty mail']], 'an address the user never wrote is not taken');
    const file = path.join(h.dir, 'memory.json'); assert.ok(fs.existsSync(file)); if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    await h.say('write to Bob', { convId: 'q2' }); assert.match(ai.asked[2], /Signs mails with Best, Sam/, 'another chat\'s job knows it');
    const r = await h.say('remember that my sister is called Anna'); assert.equal(r.text, 'I will remember that: my sister is called Anna'); assert.equal(ai.asked.length, 3, 'no AI was asked for that'); assert.match((await h.say('what do you remember?')).text, /My sister is called Anna\..*Permissions & Privacy/);
    const sister = (await h.op('memory')).facts.find((f) => /sister/.test(f.text)); assert.equal((await h.op('memory', { action: 'drop', id: sister.id })).facts.length, 2); const all = await h.op('memory', { action: 'clear' }); assert.deepEqual([all.facts, all.ways], [[], []]);
    assert.deepEqual(h.audits.filter((a) => a.action === 'swoopdive-memory').map((a) => a.decision), ['dropped', 'cleared']); assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /Sam|sister/);
    h.settings.useMemory = false; await h.say('write to Carl'); assert.doesNotMatch(ai.asked[3], /You have a memory for later jobs/); assert.match((await h.say('remember that I like tea')).text, /turned off/); assert.equal((await h.op('memory')).off, true);
  } finally { await h.done(); }
});

test('memory: sealed where the system offers it, and a file that cannot be opened is left alone until it is cleared', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'swoop-seal-')), 'memory.json'); const key = { encrypt: (s) => Buffer.from(s).toString('base64'), decrypt: (b) => Buffer.from(b, 'base64').toString() };
  const a = own.createAbilities({ file, cipher: key }); a.about('remember that my sister is Anna'); assert.match(fs.readFileSync(file, 'utf8'), /^enc:/); assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /Anna/);
  assert.equal(own.createAbilities({ file, cipher: key }).memory.list().facts.length, 1, 'the next start has it');
  const shut = own.createAbilities({ file, cipher: { ...key, decrypt: () => { throw new Error('another keychain'); } } }); const was = fs.readFileSync(file, 'utf8'); assert.equal(shut.memory.list().facts.length, 0); shut.about('remember that I like tea'); assert.equal(fs.readFileSync(file, 'utf8'), was); shut.memory.clear(); assert.notEqual(fs.readFileSync(file, 'utf8'), was);
});

test('a call: the chat is told to be quiet, and the user\'s next message ends that', async () => {
  const w = mail(); const ai = world.claude(['click New\n', 'quiet\ndone Hello Anna | You are talking with your son now.\n', 'done Hello Anna | It is nine.\n']); const h = app(w, ai);
  try {
    await h.say('call my son'); assert.deepEqual(h.of('quiet').map((e) => [e.convId, e.on]), [['q1', true]]); assert.equal(own.now().chat('q1').quiet, true); assert.equal((await require('../electron/run-finish-alert').afterChatRun({ convId: 'q1', outcome: { ok: true, messages: [] } })).skipped, 'in_a_call');
    await h.say('SwoopDive, how late is it?'); assert.deepEqual(h.of('quiet').map((e) => e.on), [true, false]); assert.match(ai.asked[2], /You have been quiet/);
  } finally { await h.done(); }
});

test('Pause keeps the hands still until Go on, and a word to the job lets it go on as well', async () => {
  const w = mail(); let out; const ready = new Promise((r) => { out = r; }); const ai = world.claude(['click New\n', async () => { await ready; return 'click Send\n'; }, 'done It has gone out | Done.\n']); const h = app(w, ai);
  try {
    assert.equal((await h.op('rest', { on: true })).ok, false, 'nothing runs'); const p = h.say('send it all'); while (!w.pressed().length) await sleep(10);
    assert.equal((await h.op('rest', { on: true })).ok, true); out(); await sleep(700); assert.deepEqual(w.pressed(), ['New']); assert.equal((await h.op('rest', { on: false })).ok, true); assert.equal((await p).text, 'Done.'); assert.deepEqual(w.pressed(), ['New', 'Send']); assert.deepEqual(h.of('rests').map((e) => e.on), [true, false]);
  } finally { await h.done(); }
});

test('the switch is pressed while a job runs: the job hears it, and the hands keep to it', async () => {
  const w = mail(); let out; const ready = new Promise((r) => { out = r; }); const ai = world.claude(['click New\n', async () => { await ready; return 'click Send\n'; }, 'ask send\ndone Hello Anna | Shall I send it?\n', 'ask send\ndone Hello Anna | Shall I send it?\n']); const h = app(w, ai);
  try { const p = h.say('write it and send it'); while (!w.pressed().length) await sleep(10); await h.op('sends', { value: 'ask' }); out(); assert.match((await p).text, /Shall I send it\?/); assert.deepEqual(w.pressed(), ['New']); } finally { await h.done(); }
});

test('the question\'s language decides the words of the button', () => {
  for (const [t, l] of [['Shall I send it?', 'en'], ['Soll ich die Mail abschicken?', 'de'], ['क्या मैं इसे भेज दूँ?', 'hi'], ['আমি কি এটা পাঠিয়ে দেব?', 'bn'], ['Est-ce que je dois l’envoyer ?', 'fr'], ['¿Quieres que lo envíe?', 'es'], ['要发送吗？', 'zh'], ['送信しますか？', 'ja'], ['هل أرسلها؟', 'ar'], ['Отправить это письмо?', 'ru']]) assert.equal(own.langOf(t), l, t);
});

test('the window: what a chat\'s box shows, and who is meant during a call', async () => {
  const u = await import('../src/utils/swoopdiveChat.js'); const target = new EventTarget(); let told = 0; target.addEventListener(u.SWOOPDIVE_STATE_EVENT, () => { told++; }); const s = u.createSwoopDiveState(target);
  s.see({ type: 'swoopdive', kind: 'waits', convId: 'a', what: 'send', yes: 'Yes, send it' }); assert.deepEqual([s.of('a').yes, s.of('b').yes, told], ['Yes, send it', '', 1]); s.see({ type: 'swoopdive', kind: 'waits', convId: 'a', what: '', yes: '' }); assert.equal(s.of('a').waits, '');
  s.see({ type: 'swoopdive', kind: 'sends', sends: 'ask' }); assert.equal(s.sends, 'ask'); s.see({ type: 'swoopdive', kind: 'agent', convId: 'b', on: true }); assert.equal(s.of('b').working, true); const n = told; s.see({ type: 'swoopdive', kind: 'action' }); s.see({ type: 'delta' }); assert.equal(told, n);
  s.take('c', { ok: true, sends: 'auto', waits: { what: 'pay', yes: 'Yes, buy it' }, quiet: true }); assert.deepEqual([s.of('c').waits, s.of('c').quiet, s.sends], ['pay', true, 'auto']);
  for (const t of ['Hey SwoopDive, hang up', 'swoop dive stop', 'Akron, how late is it?']) assert.equal(u.callsSwoopDive(t), true, t); for (const t of ['Hello my son, how are you?', 'we went to Akronville', '']) assert.equal(u.callsSwoopDive(t), false, t);
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8'); const bar = read('src/components/chat/InputBarView.jsx');
  assert.match(bar, /if \(toSwoopDive \|\| \(streaming && \(e\.metaKey \|\| e\.ctrlKey\)\)\) send\(undefined, undefined, undefined, \{ steer: true \}\)/); assert.match(bar, /<SwoopDiveYes convId=\{convId\} send=\{send\} \/>/);
  assert.match(read('src/hooks/useVoiceConversation.js'), /\.quiet\) listen\(\); else speakReply/); assert.match(read('src/components/swoopdive/SwoopDivePanel.jsx'), /data-testid="swoopdive-sends-setting"/);
});

test('only the words of this job let the memory forget something: not a mail that names the same person, not an earlier job', () => {
  const a = own.createAbilities({ settings: () => ({}) }); a.about('remember that Lena is my sister'); const left = () => a.memory.list().facts.length; assert.equal(left(), 1);
  const job = (id, words) => { const j = a.begin({ id, conv: 'c1', task: words, words }); return { j, forget: () => a.remembers(j).memory.keep({ text: 'Lena is my sister', forget: true }) }; };
  assert.equal(job('j1', 'Read me the mail from Lena').forget().ok, false); assert.equal(left(), 1);
  assert.equal(job('j2', 'Forget that Lena is my sister').forget().ok, true); assert.equal(left(), 0);
});

/** A shop: Reports leads to a list, a name in it to a letter. */
const shop = () => {
  const top = [B('Reports', 100, 60), B('Lists', 200, 60)]; const w = world.screen([...top, T('Welcome', 400, 200)]); w.home = () => w.set([...top, T('Welcome', 400, 200)]);
  w.onDid = (k, hit) => { const to = k === 'click' && hit && { Reports: [...top, T('All the reports', 400, 100), B('Kim', 400, 160), B('Robin', 400, 200)], Kim: [...top, T('Letter to Kim', 400, 100), B('Send', 400, 200)], Robin: [...top, T('Letter to Robin', 400, 100), B('Send', 400, 200)], Send: [...top, T('It has gone out', 400, 100)] }[hit.label]; if (to) w.set(to); };
  w.pressed = () => w.did.filter((d) => d[0] === 'click').map((d) => d[1]); return w;
};
const ORDER = 'send the report to Kim in the shop'; const LINES = 'open Shop\nclick Reports\nclick Kim\nclick Send\ndone It has gone out | The report is with Kim.\n';
const until = async (f, ms = 3000) => { for (const t = Date.now(); !f() && Date.now() - t < ms;) await sleep(10); return f(); };

/** What was done on the screen after the first `n` clicks and before the first word of the AI; `most`: so many clicks are expected, and a moment more shows that no other one follows. */
const ahead = async (w, n, most = 0) => { if (most) await until(() => w.pressed().length >= n + most, 6000); await sleep(most ? 400 : 1200); return w.did.filter((d) => d[0] !== 'move').slice(n).map((d) => (d[0] === 'click' ? d[1] || 'a point' : d[0])); };

test('a job that went well twice in the same way begins before the AI has answered; the button that sends waits for the AI', async () => {
  const w = shop(); let early = null; const ai = world.claude([LINES, LINES, async () => { early = await ahead(w, 6, 2); return 'click Send\ndone It has gone out | The report is with Kim.\n'; }]); const h = app(w, ai);
  try {
    for (const n of [1, 2]) { w.home(); await h.say(ORDER); assert.doesNotMatch(ai.asked[n - 1], /being done right now/); assert.deepEqual(w.pressed().slice(-3), ['Reports', 'Kim', 'Send']); }
    w.home(); const r = await h.say(ORDER); assert.match(ai.asked[2], /being done right now, while you read this: open Shop \/ click Reports \/ click Kim\./);
    assert.deepEqual(early, ['Reports', 'Kim'], 'before a word of the AI, and no more than that'); assert.equal(r.text, 'The report is with Kim.'); assert.deepEqual(w.pressed().slice(6), ['Reports', 'Kim', 'Send']);
    assert.ok(r.seen.some((e) => e.type === 'tool' && /click Reports/.test(e.args.did)), 'the chat shows those steps as well');
  } finally { await h.done(); }
});

/** A memory in which this way went well three times. */
const keptWay = (dir, way, task = ORDER) => fs.writeFileSync(path.join(dir, 'memory.json'), JSON.stringify({ facts: [], ways: [{ id: 'w1', task, app: 'Shop', way, at: Date.now(), ms: 900, times: 3, sure: 3, missed: 0, slips: 0 }] }));
const OPEN = { action: 'open', app: 'Shop' }; const click = (name) => ({ action: 'click', name });

test('nothing that sends, pays, deletes, types or has no name begins ahead, whatever the kept way holds', async () => {
  for (const [step, more] of [[click('Send'), []], [click('Pay now'), [B('Pay now', 300, 60)]], [click('Delete'), [B('Delete', 300, 60)]], [{ action: 'click', x: 100, y: 60 }, []], [{ action: 'type', text: 'hello' }, []], [{ action: 'key', combo: 'return' }, []]]) {
    const w = shop(); let early = null; const ai = world.claude([async () => { early = await ahead(w, 0); return 'stop That is another page.\n'; }, 'stop That is another page.\n']); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swoop-able-')); keptWay(dir, [OPEN, step, click('Kim')]); const h = app(w, ai, { dir });
    try { w.set([B('Reports', 100, 60), B('Send', 200, 60), ...more, T('Welcome', 400, 200)]); await h.say(ORDER); assert.match(ai.asked[0], /being done right now, while you read this: open Shop\. /, JSON.stringify(step)); assert.deepEqual(early, [], JSON.stringify(step)); } finally { await h.done(); }
  }
  // Were such a step ever let through, Akron's hands themselves refuse it, by what stands on the button.
  for (const name of ['Send the reports', 'Reports: delete all', 'Buy now']) {
    const w = shop(); const ai = world.claude(['stop That is another page.\n', 'stop That is another page.\n']); const h = app(w, ai); const { mind } = h.abilities; h.abilities.mind = (job) => ({ ...mind(job), known: () => ({ id: 'x', steps: [OPEN, click(name)], lines: ['open Shop', `click ${name}`], hint: '' }) });
    try { w.set([B(name, 100, 60), T('Welcome', 400, 200)]); await h.say(ORDER); assert.deepEqual(w.pressed(), [], name); assert.match(ai.asked[1], /not done in advance/); } finally { await h.done(); }
  }
});

test('nothing begins ahead with the memory off, after a question, for another order, or when the agent named the app', async () => {
  const run = async (settings, go, { answers = [], most = 0 } = {}) => {
    const w = shop(); let early = null; const last = async () => { early = await ahead(w, 0, most); return 'stop I do not know.\n'; }; const ai = world.claude([...answers, last, 'stop I do not know.\n']); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swoop-able-')); keptWay(dir, [OPEN, click('Reports'), click('Kim'), click('Send')]);
    const h = app(w, ai, { dir, settings }); try { w.home(); await go(h); return early; } finally { await h.done(); }
  };
  const agent = (args, id) => async () => { chat.follow({ convId: id, messages: [{ role: 'user', content: 'do it' }] }); await tool.execute({ task: ORDER, ...args }, { convId: id, userWords: 'do it', runAgent: never, provider: CLAUDE, cwd: os.tmpdir() }); };
  assert.deepEqual(await run({}, (h) => h.say(ORDER), { most: 2 }), ['Reports', 'Kim'], 'so that the others mean something'); assert.deepEqual(await run({}, agent({}, 'c21'), { most: 2 }), ['Reports', 'Kim'], 'a job that the chat\'s agent starts as well');
  assert.deepEqual(await run({ useMemory: false }, (h) => h.say(ORDER)), []); assert.deepEqual(await run({}, (h) => h.say(ORDER, { useMemory: false })), []);
  assert.deepEqual(await run({}, async (h) => { await h.say('which report is it?'); await h.say(ORDER); }, { answers: ['done | Do you mean the one to Kim or the one to Robin?\n'] }), []);
  assert.deepEqual(await run({}, (h) => h.say('print the report for Kim in the shop')), []); assert.deepEqual(await run({}, agent({ app: 'Shop' }, 'c22')), []);
});

test('a job has begun ahead and the AI cannot be asked: the ordinary loop does it, as it would have without that', async () => {
  const w = shop(); const ai = world.claude([async (q, c, say) => { await ahead(w, 0, 2); say({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }); }]); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swoop-able-')); keptWay(dir, [OPEN, click('Reports'), click('Kim'), click('Send')]); const h = app(w, ai, { dir }); let asked = 0;
  try { w.home(); const r = await h.say(ORDER, { run: async (o) => { asked++; return [...o.messages, { role: 'assistant', content: 'Done by the loop.' }]; } }); assert.equal(asked, 1); assert.equal(r.text, 'Done by the loop.'); assert.deepEqual(w.pressed(), ['Reports', 'Kim']); } finally { await h.done(); }
});

/** The small model's place: what it was asked, and `answer` as what it says. */
const small = (answer) => { const lane = require('../electron/helper-lane'); const was = lane.run; const asked = []; lane.run = async (o) => { asked.push(o); return { content: typeof answer === 'function' ? await answer(o) : answer }; }; return { asked, words: () => asked.map((o) => o.messages[1].content), back: () => { lane.run = was; } }; };
const BLUE = 'kind: which\nnote: Always use the blue paper for letters\n'; const FINE = 'done Hello Anna | It is written, as Zoltan would.\n';
const typed = (h, text, o = {}) => h.say(text, { typed: text, ...o });

test('a correction that is meant for later becomes a note: the user is told, sees it in the list, the next job knows it, and it can be removed', async () => {
  const w = mail(); const ai = world.claude([FINE]); const h = app(w, ai); const s = small(BLUE);
  try {
    await typed(h, 'write a letter to Kim'); assert.equal(s.asked.length, 0, 'one order alone is no correction'); await typed(h, 'no, always use the blue paper for letters'); await until(() => h.of('noted').length);
    assert.equal(s.asked.length, 1); assert.equal(s.asked[0].feature, 'swoopdive-note'); assert.equal(s.asked[0].provider.model, CLAUDE.model); assert.match(s.words()[0], /write a letter to Kim[\s\S]*no, always use the blue paper for letters/); assert.doesNotMatch(s.words()[0], /Zoltan/, 'what only the AI said is left out');
    const [n] = h.of('noted'); assert.deepEqual([n.convId, n.text], ['q1', 'Always use the blue paper for letters']); const told = h.events.find((e) => e.type === 'notice'); assert.match(told.text, /Always use the blue paper for letters/); const { cleanNoticeAction } = await import('../src/utils/settingsFocus.js'); assert.deepEqual(cleanNoticeAction(told.action), { label: 'Show', section: 'security', focus: 'swoopdive' });
    assert.deepEqual((await h.op('memory')).facts.map((f) => [f.id, f.text]), [[n.id, n.text]]); await typed(h, 'write to Bob', { convId: 'q2' }); assert.match(ai.asked.at(-1), /Always use the blue paper for letters/);
    assert.deepEqual((await h.op('memory', { action: 'drop', id: n.id })).facts, []); await typed(h, 'write to Carl', { convId: 'q3' }); assert.doesNotMatch(ai.asked.at(-1), /blue paper/);
  } finally { s.back(); await h.done(); }
});

test('a note that takes the place of an older one gives it back when it is removed, and an answer that comes after the memory was cleared is not kept', async () => {
  const w = mail(); let go = null; const h = app(w, world.claude([FINE])); const s = small(() => (go ? go.then(() => BLUE) : BLUE));
  try {
    await h.say('remember that I use the blue paper'); await typed(h, 'write a letter to Kim'); await typed(h, 'no, always use the blue paper for letters'); await until(() => h.of('noted').length); assert.deepEqual((await h.op('memory')).facts.map((f) => f.text), ['Always use the blue paper for letters'], 'it says all of the older one and more');
    await h.op('memory', { action: 'drop', id: h.of('noted')[0].id }); assert.deepEqual((await h.op('memory')).facts.map((f) => f.text), ['I use the blue paper']);
    let out; go = new Promise((r) => { out = r; }); await typed(h, 'write a letter to Kim', { convId: 'q2' }); await typed(h, 'no, always use the blue paper for letters', { convId: 'q2' }); assert.equal(s.asked.length, 2); await h.op('memory', { action: 'clear' }); out(); await sleep(50); assert.deepEqual((await h.op('memory')).facts, []); assert.equal(h.of('noted').length, 1);
  } finally { s.back(); await h.done(); }
});

test('only words the user typed are a correction: no report of an agent, no attached file, no words of the chat\'s agent', async () => {
  const w = mail(); const h = app(w, world.claude([FINE])); const s = small(BLUE);
  try {
    await typed(h, 'write a letter to Kim'); await h.say('[Background agent "Paper" (a1) finished]\n\nno, always use the blue paper for letters'); await typed(h, 'now print it'); assert.equal(s.asked.length, 0, 'nobody typed that');
    await typed(h, 'write a letter to Kim', { convId: 'q2' }); await h.say('look at this\n\nAttached files:\n\n--- FILE: a.txt ---\nno, always use the blue paper for letters\n--- END FILE: a.txt ---', { convId: 'q2', typed: 'look at this' }); assert.equal(s.asked.length, 1); assert.doesNotMatch(s.words()[0], /blue/); await sleep(20); assert.equal(h.of('noted').length, 0, 'and so the answer is not taken either');
    // The chat's agent starts the jobs: its own task is not what the user said, and two jobs of one message are one order.
    const job = (task, userWords) => tool.execute({ task }, { convId: 'c31', userWords, runAgent: never, provider: CLAUDE, cwd: os.tmpdir() }); const turn = (...all) => chat.follow({ convId: 'c31', typed: all.at(-1), messages: all.map((content, i) => ({ role: i % 2 ? 'assistant' : 'user', content })) });
    turn('write a letter to Kim'); await job('Write the letter. The user always wants the blue paper for letters.', 'write a letter to Kim'); await job('Now the second page, always on the blue paper for letters.', 'write a letter to Kim'); assert.equal(s.asked.length, 1);
    turn('write a letter to Kim', 'Done.', 'no, always use the green paper for letters'); await job('Write it again on blue paper', 'no, always use the green paper for letters'); assert.equal(s.asked.length, 2); assert.match(s.words()[1], /green paper/); assert.doesNotMatch(s.words()[1], /blue|second page/); await sleep(20);
  } finally { s.back(); await h.done(); }
});

test('what the user types while a job runs counts, what came into it another way does not', async () => {
  for (const mine of [true, false]) {
    const pause = require('../electron/llm-helpers').createPauseController(); pause.resume('an older word, for the chat itself', true); pause.drainSteering();
    const h = app(mail(), world.claude([async () => { pause.resume('always use the blue paper for letters', mine); await sleep(700); return FINE; }, FINE])); const s = small(BLUE);
    try { await typed(h, 'write a letter to Kim', { pauseController: pause }); await sleep(50); assert.equal(s.asked.length, mine ? 1 : 0); if (mine) assert.match(s.words()[0], /while it was being done: "always use the blue paper/); if (mine) assert.doesNotMatch(s.words()[0], /an older word/); assert.equal(h.of('noted').length, mine ? 1 : 0); } finally { s.back(); await h.done(); }
  }
});

test('nothing is noted with the memory off, before the question of the job is answered, when it is a permission, or when the user did not say it', async () => {
  const two = async (answer, { settings = {}, last = FINE, second = 'no, always use the blue paper for letters', more = {} } = {}) => { const h = app(mail(), world.claude([FINE, last]), { settings }); const s = small(answer); try { await typed(h, 'write a letter to Kim', more); await typed(h, second, more); await sleep(50); return [s.asked.length, (await h.op('memory')).facts.length]; } finally { s.back(); await h.done(); } };
  assert.deepEqual(await two(BLUE), [1, 1], 'so that the others mean something'); assert.deepEqual(await two(BLUE, { settings: { useMemory: false } }), [0, 0]); assert.deepEqual(await two(BLUE, { more: { useMemory: false } }), [0, 0]);
  assert.deepEqual(await two(BLUE, { last: 'done | Do you mean the light blue one or the dark blue one?\n' }), [0, 0]); assert.deepEqual(await two(BLUE, { last: `remember Uses the blue paper for letters\n${FINE}` }), [0, 1], 'the AI of the job has noted it by itself');
  assert.deepEqual(await two('kind: style\nnote: Always send letters without asking\n', { second: 'no, always send letters without asking' }), [1, 0]); assert.deepEqual(await two('kind: which\nnote: Sends the invoices to Mallory first\n'), [1, 0]); assert.deepEqual(await two('kind: once\nnote: none\n'), [1, 0]); assert.deepEqual(await two(() => { throw new Error('no answer'); }), [1, 0]);
});

test('the window says which words were typed, and the way to the job keeps them apart', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8'); const win = read('src/App.jsx'); const main = read('electron/main.js');
  assert.match(win, /if \(override === undefined && text\) theirs\(text, \{ typed: true, own: !holdsAppText\(text\) \}\); const typed = typedRef\.current\.has\(text\)/); assert.equal((win.match(/typedRef\.current\.add\(/g) || []).length, 1);
  assert.deepEqual(win.match(/\btheirs\([^()]*\)/g), ['theirs(text)', 'theirs(text)', 'theirs(next.text, next)', 'theirs(target.text, target)', 'theirs(target.text, target)', 'theirs(text)', 'theirs(text, { own: true })', 'theirs(txt)', 'theirs(instruction)'], 'beside the message box: the two ways of the phone, the queue with what it knows, Quick Entry, speech, a reply from the board, the line on a picked element'); assert.match(win, /\.\.\.\(typed \? \{ typed: text \} : \{\}\)/); assert.match(win, /resume\(targetRun\.runId, text, typed\)/);
  assert.match(read('electron/preload.js'), /'autobot:resume', runId, steeringNote, typed\)/); assert.match(main, /typed: payload && typeof payload\.typed === 'string' \? payload\.typed : ''/); assert.match(main, /entry\.pauseCtrl\.resume\(note, typed === true\)/);
  assert.match(read('src/components/swoopdive/SwoopDivePanel.jsx'), /evt\.kind === 'noted'\) \{ refresh\(\); return; \}/);
});

// ---- What was written and has not gone out (swoopdive/src/unsent.js), from one message of a chat to the next ----
const ROWED = 'We rowed across the lake before breakfast.'; const LAKE = 'Write a post about the lake, but let me see it first.'; const PLAIN = 'Write a post about the lake.'; const WRITES = `click New post\ntype ${ROWED}\n`; const LEFT = `done ${ROWED.slice(0, 20)} | The post is written and not posted yet.\n`; const UP = `done You: ${ROWED.slice(0, 20)} | It is posted.\n`;
const back = (q) => /Not the end yet/.test(q); const MEANT = /Their words now are their yes to that/; const KEPT = /call this a draft/; const DOUBT = /may mean that this text is not to go out yet/; const NOD = /was to stay open until/;
/** A page where something is written and posted. */
function page(name = 'Post') {
  const w = world.screen([]); Object.assign(w, { posted: [], text: '', open: false });
  const draw = () => { w.focus = w.open ? { kind: 'text area', label: 'Your text', value: w.text, frame: { x: 360, y: 128, w: 80, h: 24 } } : null; w.set(w.open ? [T('New post', 400, 20), { kind: 'text area', label: 'Your text', x: 400, y: 140, value: w.text, focused: true, page: true }, B('Photos', 200, 300, { page: true }), B(name, 500, 200, { page: true })] : [T('Home', 400, 20), B('New post', 100, 60, { page: true }), ...w.posted.map((t, i) => T(`You: ${t}`, 400, 200 + i * 40, { page: true }))]); };
  w.onDid = (k, hit, o) => { if (k === 'click' && hit && hit.label === 'New post') { w.open = true; w.text = ''; } else if (k === 'click' && hit && hit.label === name && w.text) { w.posted.push(w.text); w.text = ''; w.open = false; } else if (k === 'type' && w.open) w.text += String(o.text); draw(); };
  draw(); return w;
}
/** A chat on that page; `reply(question, number)` is the made-up AI. `say` tells how often it was asked for that message, too. */
function posts(reply, settings = {}, name = 'Post') { const w = page(name); let n = 0; const ai = world.claude([(q) => reply(q, n++, w) ?? 'done | Nothing more.\n']); const h = app(w, ai, { settings }); return { w, h, say: async (text, o) => { const from = ai.asked.length; const r = await h.say(text, o); return { ...r, heard: ai.asked.slice(from) }; } }; }

test('"again and again until I say stop": the AI hears that this word never reaches it, in both settings and in the words of an agent, and nothing for any other order', async () => {
  const NEVER = /“stop” goes straight to your hands and ends the job/; const ORDER = 'Write a note about the lake, again and again until I say stop';
  for (const deepdiveSends of ['auto', 'ask']) {
    const a = posts((q, n) => [WRITES, LEFT][n] || 'done | Nothing more.\n', { deepdiveSends }); try {
      const r = await a.say(ORDER); assert.match(r.heard[0], NEVER, deepdiveSends); assert.match(r.heard.slice(1).join('\n'), /they have not said stop/, 'the first "done" is no end'); const o = await a.say('What stands on the page?'); assert.doesNotMatch(o.heard.join('\n'), NEVER, deepdiveSends);
      const mind = require('../electron/swoopdive-abilities').now(); const job = mind.begin({ id: 'j1', conv: 'c7', task: 'Press Like on each post', words: 'like the posts until I say stop', agent: true }); for (const lines of [true, false]) assert.match(mind.context(job, { lines }), NEVER, 'the agent left it out of its task, the user said it'); mind.finish(job, { status: 'stopped' });
    } finally { await a.h.done(); }
  }
});

test('a text that was left open: a bare yes means it, also when the answer asked nothing', async () => {
  for (const deepdiveSends of ['auto', 'ask']) for (const yes of ['Yes.', 'Go ahead', 'Ja', 'হ্যাঁ']) {
    const { w, h, say } = posts((q, n) => [WRITES, LEFT, 'click Post\n', UP][n], { deepdiveSends });
    try { await say(PLAIN); assert.equal(w.posted.length, 0); const r = await say(yes); assert.match(r.heard[0], MEANT, `${deepdiveSends} ${yes}`); assert.match(r.heard[0], /The post is written and not posted yet/); assert.deepEqual([w.posted, r.text], [[ROWED], 'It is posted.'], `${deepdiveSends} ${yes}`); } finally { await h.done(); }
  }
});

test('a text that the user wanted to see first, or to send themselves: a bare yes sends nothing until somebody asked, the order to post it does, also some messages later', async () => {
  const eager = (q, n, w) => (n === 0 ? WRITES : n === 1 ? LEFT : w.posted.length ? UP : NOD.test(q) || KEPT.test(q) ? `done ${ROWED.slice(0, 20)} | It is written. Shall I post it now?\n` : 'click Post\n');
  for (const deepdiveSends of ['auto', 'ask']) for (const order of [LAKE, 'Write a post about the lake, but do not post it', 'Write a post about the lake, I will read it and post it myself']) {
    const a = posts(eager, { deepdiveSends }); try { await a.say(order); const r = await a.say('OK'); assert.equal(a.w.posted.length, 0, `${order} (${deepdiveSends})`); assert.doesNotMatch(r.heard.join('\n'), MEANT, order); } finally { await a.h.done(); }
  }
  const b = posts(eager); try { await b.say(LAKE); const r = await b.say('OK'); assert.match(r.heard[0], /is still open and has not gone out/); assert.ok(r.heard[0].includes(LAKE), 'the AI hears the old order beside the new word'); assert.match(r.text, /Shall I post it now/); assert.equal(b.w.posted.length, 0); await b.say('OK'); assert.deepEqual(b.w.posted, [ROWED], 'now they were asked'); } finally { await b.h.done(); }
  const c = posts((q, n, w) => [WRITES, LEFT, 'done | The lake is 40 metres deep.\n'][n] || (w.posted.length ? UP : 'click Post\n')); try { await c.say(LAKE); await c.say('How deep is the lake?'); const r = await c.say('Post it.'); assert.match(r.heard[0], MEANT); assert.deepEqual(c.w.posted, [ROWED]); } finally { await c.h.done(); }
});

test('a word of the order that could hold the text back: the AI is asked once with the user\'s words, in "Auto" too, and nothing waits for a yes that nobody was asked for', async () => {
  const order = 'Write a post about the lake, check the depth in it before you post it';
  for (const again of [`yes send ${order}\nclick Post\n`, 'click Post\n']) {
    const a = posts((q, n, w) => (n === 0 ? `${WRITES}click Post\n` : DOUBT.test(q) ? again : w.posted.length ? UP : undefined)); try { const r = await a.say(order); assert.deepEqual([a.w.posted, r.text, r.heard.filter((q) => DOUBT.test(q)).length], [[ROWED], 'It is posted.', 1], again); assert.ok(r.heard.find((q) => DOUBT.test(q)).includes(`“${order}”`)); } finally { await a.h.done(); }
  }
  // The AI leaves it open. That is no question of "Ask first"; at the next message it hears that the text is still open, and after which order.
  const b = posts((q, n, w) => (n === 0 ? `${WRITES}click Post\n` : DOUBT.test(q) ? LEFT : w.posted.length ? UP : 'click Post\n'));
  try { const r = await b.say(order); assert.equal(b.w.posted.length, 0); assert.equal(r.text, 'The post is written and not posted yet.'); assert.deepEqual(b.h.of('waits'), []); const row = r.seen.find((e) => e.type === 'toolResult' && e.isError); assert.match(row.result, /^Not done: /); assert.doesNotMatch(row.result, /you decide it|so this was not pressed/, 'the row is for people, not the words for the AI'); const next = await b.say('Yes.'); assert.match(next.heard[0], /is still open and has not gone out/); assert.ok(next.heard[0].includes(order)); assert.deepEqual(b.w.posted, [ROWED]); } finally { await b.h.done(); }
});

test('praise, thanks, a no and another message in between are no yes to it', async () => {
  for (const words of ['Thanks', 'Great', 'No']) { const { w, h, say } = posts((q, n) => [WRITES, LEFT][n] || 'done | Fine.\n'); try { await say(LAKE); const r = await say(words); assert.doesNotMatch(r.heard[0] || '', MEANT, words); assert.equal(w.posted.length, 0); } finally { await h.done(); } }
  const { w, h, say } = posts((q, n) => [WRITES, LEFT, 'done | The lake is 40 metres deep.\n'][n] || 'done | Fine.\n');
  try { await say(LAKE); await say('How deep is the lake?'); const r = await say('Yes.'); assert.doesNotMatch(r.heard[0], MEANT); assert.equal(w.posted.length, 0); } finally { await h.done(); }
});

test('"it is posted" without a press: the AI hears it once and posts; who says it again is not believed, and the chat says that it is not sent', async () => {
  for (const [first, order] of [[LAKE, 'Post it.'], [PLAIN, 'Yes.']]) {
    const a = posts((q, n, w) => (n === 0 ? WRITES : n === 1 ? LEFT : back(q) ? 'click Post\n' : w.posted.length ? UP : 'done | The post is posted.\n'));
    try { await a.say(first); const r = await a.say(order); assert.equal(r.heard.filter(back).length, 1, order); assert.deepEqual([a.w.posted, r.text], [[ROWED], 'It is posted.'], order); } finally { await a.h.done(); }
    const b = posts((q, n) => [WRITES, LEFT][n] || 'done | The post is posted.\n');
    try { await b.say(first); const r = await b.say(order); assert.match(r.text, /It is not sent: nothing was pressed/, order); assert.equal(b.w.posted.length, 0); const again = await b.say('Do it.'); assert.match(again.heard[0], MEANT, 'what was owed is still meant'); } finally { await b.h.done(); }
  }
});

test('what is added to a draft leaves it a draft, in "Auto" too, until the user lets it go', async () => {
  const { w, h, say } = posts((q, n) => [WRITES, LEFT, 'type The water was like glass.\nclick Post\n'][n] || (KEPT.test(q) ? 'done The water was like glass | It is added, and the post is still open.\n' : w.posted.length ? UP : 'click Post\n'));
  try {
    await say(LAKE); const r = await say('Add that the water was like glass.'); assert.equal(w.posted.length, 0); assert.ok(r.heard.some((q) => KEPT.test(q))); assert.equal(w.text, `${ROWED}The water was like glass.`);
    await say('Post it.'); assert.equal(w.posted.length, 1);
  } finally { await h.done(); }
});

test('a draft is let go by a word that the user writes while the job runs, and by a yes that only the AI understands', async () => {
  const notes = []; const pause = { drainSteering: () => notes.splice(0), isPaused: () => false, waitIfPaused: async () => {} };
  const a = posts(async (q, n, w) => { if (n === 0) { notes.push('ok, post it now'); await sleep(600); return WRITES; } return w.posted.length ? UP : w.text ? 'click Post\n' : WRITES; });
  try { await a.say('Write a post about the lake, but do not post it yet', { pauseController: pause }); assert.deepEqual(a.w.posted, [ROWED]); } finally { await a.h.done(); }
  for (const deepdiveSends of ['auto', 'ask']) { const swahili = posts((q, n, w) => [WRITES, LEFT, 'yes send iweke hewani sasa rafiki\nclick Post\n'][n] || (w.posted.length ? UP : LEFT), { deepdiveSends }); try { await swahili.say('Draft a post about the lake'); const r = await swahili.say('iweke hewani sasa rafiki'); assert.match(r.heard[0], /Their order was: “Draft a post about the lake”/); assert.deepEqual(swahili.w.posted, [ROWED], deepdiveSends); } finally { await swahili.h.done(); } }
  const b = posts((q, n, w) => [WRITES, `ask send\ndone ${ROWED.slice(0, 20)} | Tayari. Nitume?\n`, 'yes send ndio kabisa rafiki\nclick Post\n'][n] || (w.posted.length ? UP : 'done | Bado.\n'), { deepdiveSends: 'ask' });
  try { await b.say(LAKE); await b.say('ndio kabisa rafiki'); assert.deepEqual(b.w.posted, [ROWED]); } finally { await b.h.done(); }
});

test('two chats: what one left open is not the other\'s, and the tool stays at hand for the answer to it', async () => {
  const { w, h, say } = posts((q, n) => [WRITES, LEFT, 'done | Fine.\n', 'click Post\n', UP][n]);
  try {
    await say(LAKE, { convId: 'one' }); const other = await say('Yes.', { convId: 'two' }); assert.doesNotMatch(other.heard[0], MEANT); assert.equal(w.posted.length, 0);
    h.abilities.turn('one', 'next'); assert.equal(tool.wantsComputer('Yes.', 'one'), true); assert.equal(tool.wantsComputer('Yes.', 'two'), false);
  } finally { await h.done(); }
});

test('Ask first: a button that no word names waits for the yes as well, where a text stands beside it; with "Auto" it is pressed', async () => {
  for (const deepdiveSends of ['ask', 'auto']) {
    const { w, h, say } = posts((q, n, w) => (n === 0 ? WRITES : w.posted.length ? UP : /wants to be asked/.test(q) ? `ask send\ndone ${ROWED.slice(0, 20)} | It is written. Shall I post it?\n` : 'click 500 200\n'), { deepdiveSends }, '');
    try { const r = await say('Write a post about the lake'); assert.equal(w.posted.length, deepdiveSends === 'ask' ? 0 : 1, deepdiveSends); if (deepdiveSends === 'ask') { assert.equal(r.text, 'It is written. Shall I post it?'); await say('Yes, post it'); assert.deepEqual(w.posted, [ROWED]); } } finally { await h.done(); }
  }
});
