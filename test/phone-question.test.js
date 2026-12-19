'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const privatePart = require('./helpers/private-part');
// Item 95 on the phone: Claude Code's AskUserQuestion (and Akron's own questions) now come as Akron's question
// card, but the paired phone page had no question card at all: the run would wait at the computer with nothing
// on the phone. The phone now gets the same card; its picks, typed text or Skip answer the question, and a
// question answered at the computer (or on another phone) leaves every phone.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const WebSocket = require('ws');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-question-'));
const pl = require('../electron/phone-link');
const { createQuestionGate } = require('../electron/question-gate');
const e2eUrl = pathToFileURL(path.join(__dirname, '..', 'mobile', 'web', 'e2e.js')).href;
const relayUrl = pathToFileURL(path.join(__dirname, '..', 'website', 'app', 'relay.js')).href;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(25); } throw new Error('timed out'); }

const WEAVE = { questions: [{ question: 'Which carbon weave do you prefer?', header: 'Weave', options: [{ label: 'Plain', description: 'Plain weave carbon fabric' }, { label: 'Twill (Recommended)', description: 'Twill weave carbon fabric' }], multiSelect: false }] };

test('phoneQuestions trims the gate\'s questions to what the phone draws', () => {
  const many = { questions: Array.from({ length: 6 }, (_, i) => ({ question: `Q${i}`, options: Array.from({ length: 15 }, (__, j) => `o${j}`), multiSelect: i === 1 })) };
  const out = pl.phoneQuestions(require('../electron/question-gate').normalizeAskPayload(many).questions);
  assert.equal(out.length, 4, 'four questions at most');
  assert.equal(out[0].options.length, 12, 'twelve options at most');
  assert.deepEqual(out[0].options[0], { label: 'o0', description: '' });
  assert.equal(out[1].multiSelect, true);
  assert.deepEqual(pl.phoneQuestions(null), []);
  const n = require('../electron/question-gate').normalizeAskPayload(WEAVE).questions;
  assert.deepEqual(pl.phoneQuestions(n)[0].options.map((o) => o.label), ['Plain', 'Twill'], 'the clean label, as on the computer\'s card');
});

test('through a real relay: the question reaches the phone, the phone answers it, and the card leaves', { skip: privatePart('website/app/relay.js') }, async (t) => {
  const { createRelay } = await import(relayUrl);
  const e2e = await import(e2eUrl);
  const server = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const relay = createRelay();
  relay.attachTo(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const site = `http://127.0.0.1:${server.address().port}`;
  t.after(() => { relay.close(); server.close(); });

  pl.newPairing(false);
  const gate = createQuestionGate(new Map());
  const link = pl.createPhoneLink({ siteUrl: site, version: '9.9.9', requestRenderer: async () => ({ ok: true }), questionGate: gate });
  link.start();
  t.after(() => link.stop());
  await until(() => link.status().connected);

  const st = pl.readState();
  const room = await e2e.deriveRoom(st.secret);
  const phone = new WebSocket(`ws://127.0.0.1:${server.address().port}/v1/relay?room=${st.roomId}&role=phone&auth=${room.auth}`);
  const inbox = [];
  let openChain = Promise.resolve();
  phone.on('message', (d) => { const s = String(d); if (s.startsWith('{"t":"peer"')) return; openChain = openChain.then(() => e2e.open(room.key, s)).then((m) => { if (m) inbox.push(m); }); });
  await new Promise((r) => phone.on('open', r));
  t.after(() => phone.close());
  await until(() => link.status().phones === 1);
  const ask = async (id, op, extra = {}) => { phone.send(await e2e.seal(room.key, { id, op, ...extra })); return until(() => inbox.find((m) => m.re === id)); };

  // The run's events go to the window and the phone (main.js: send -> phoneLink.forward).
  const windowSaw = [];
  const emit = (evt) => { windowSaw.push(evt); link.forward('c1', evt); };

  // 1. Answered on the phone: Claude Code gets the label as the model wrote it; the computer's card goes.
  const p1 = gate.askStructured({ raw: WEAVE, runId: 'r1', convId: 'c1', emit });
  const q1 = await until(() => inbox.find((m) => m.ev === 'question'));
  assert.equal(q1.convId, 'c1');
  assert.equal(q1.qId, windowSaw[0].id);
  assert.deepEqual(q1.questions, [{ id: 'q0', header: 'Weave', question: 'Which carbon weave do you prefer?', multiSelect: false, options: [{ label: 'Plain', description: 'Plain weave carbon fabric' }, { label: 'Twill', description: 'Twill weave carbon fabric' }] }]);
  const r1 = await ask('a1', 'question', { qId: q1.qId, answers: { q0: 'Twill' } });
  assert.equal(r1.ok, true);
  assert.deepEqual(await p1, { status: 'answered', answers: { 'Which carbon weave do you prefer?': 'Twill (Recommended)' } });
  assert.ok(windowSaw.some((e) => e.type === 'questionCleared' && e.id === q1.qId && e.reason === 'answered'), 'the computer drops its card');
  await until(() => inbox.some((m) => m.ev === 'questionCleared' && m.qId === q1.qId));

  // A second tap (or a second phone) on the same card is told it is gone.
  const again = await ask('a2', 'question', { qId: q1.qId, answers: { q0: 'Plain' } });
  assert.equal(again.ok, false);
  assert.match(again.error, /not found/);

  // 2. Skip on the phone.
  const p2 = gate.askStructured({ raw: WEAVE, runId: 'r1', convId: 'c1', emit });
  const q2 = await until(() => inbox.filter((m) => m.ev === 'question')[1]);
  assert.equal((await ask('a3', 'question', { qId: q2.qId, skipped: true })).ok, true);
  assert.deepEqual(await p2, { status: 'skipped', answers: null });

  // 3. Answered at the computer: every phone drops the card.
  gate.askStructured({ raw: WEAVE, runId: 'r1', convId: 'c1', emit });
  const q3 = await until(() => inbox.filter((m) => m.ev === 'question')[2]);
  gate.answer(q3.qId, { answers: { q0: 'Plain' }, answer: 'Plain' });
  await until(() => inbox.some((m) => m.ev === 'questionCleared' && m.qId === q3.qId));

  // 4. Several picks and typed text; anything that is not text is made text and kept short.
  const p4 = gate.askStructured({ raw: { questions: [{ question: 'Which tows?', options: ['1K', '3K', '12K'], multiSelect: true }, { question: 'Notes?', options: [] }] }, runId: 'r1', convId: 'c1', emit });
  const q4 = await until(() => inbox.filter((m) => m.ev === 'question')[3]);
  await ask('a4', 'question', { qId: q4.qId, answers: { q0: ['1K', '12K'], q1: 'x'.repeat(900) } });
  const a4 = await p4;
  assert.equal(a4.answers['Which tows?'], '1K, 12K');
  assert.equal(a4.answers['Notes?'].length, 400);

  // 5. A Swarm worker's question still reaches the phone (its other words stay off).
  link.forward('c1', { type: 'question', id: 'qw', subagent: 'api', agentId: 'w1', questions: [{ id: 'q0', question: 'Worker asks', options: [] }] });
  link.forward('c1', { type: 'delta', text: 'worker words', subagent: 'api' });
  await until(() => inbox.some((m) => m.ev === 'question' && m.qId === 'qw'));
  await wait(150);
  assert.ok(!inbox.some((m) => m.ev === 'delta' && /worker words/.test(m.text || '')));
});

test('the desktop passes the question gate to the phone link; the phone page draws and answers question cards', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  assert.match(read('electron', 'main.js'), /require\('\.\/ipc\/ipc-phone'\)\(\{ ipcMain, app, permGate, questionGate, getWindow: \(\) => primaryWindow \}\)/);
  assert.match(read('electron', 'ipc', 'ipc-phone.js'), /permGate,\n\s+questionGate,\n/);
  const page = read('mobile', 'web', 'remote.js');
  assert.match(page, /function showAsk\(a\)/);
  assert.match(page, /request\('question', \{ qId: a\.qId, \.\.\.payload \}\)/);
  assert.match(page, /\.deny'\)\.onclick = \(\) => send\(\{ skipped: true \}\)/, 'Skip');
  assert.match(page, /if \(one\) send\(\{ answers: \{ \[q\.id \|\| 'q0'\]: label \} \}\)/, 'one question, one pick: sent on the tap');
  assert.match(page, /'questionCleared'/);
  assert.match(read('mobile', 'web', 'remote.css'), /\.perm\.ask/);
});

test('a skipped question reads "Skipped …" on the computer and "Question skipped" on the phone, not "failed"', async () => {
  // Hand test of item 95, 4 Dec 20:16: Skip on the computer; the phone's row read "✗ AskUserQuestion failed" and
  // the computer's row only the tool's name with a warning.
  const root = path.join(__dirname, '..');
  const skipped = 'The user skipped the question without answering. Carry on without it, or ask in your reply.';
  const at = await import(pathToFileURL(path.join(root, 'src', 'utils', 'agentTerminals.js')).href);
  assert.equal(at.declinedResult(skipped), true);
  const plSrc = fs.readFileSync(path.join(root, 'electron', 'phone-link.js'), 'utf8');
  const re = new Function(plSrc.match(/const DECLINED_RE = (\/.*\/i);/)[0] + '; return DECLINED_RE;')();
  assert.equal(re.test(skipped), true, 'the phone gets the same "declined" flag');
  const { createBridgeApprove } = require('../electron/bridge-approval');
  const r = await createBridgeApprove({ getMode: () => 'auto', cwd: '/tmp/p', loadPermissions: () => ({}), permGate: { checkConversationAllow: () => false }, promptPermission: async () => false, askQuestion: async () => ({ status: 'skipped', answers: null }) })('cli:AskUserQuestion', WEAVE);
  assert.equal(r.message, skipped, 'the words the bridge sends are the words both sides read');

  const esbuild = require('esbuild');
  const out = esbuild.buildSync({ entryPoints: [path.join(root, 'src', 'utils', 'appHelpers.jsx')], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform', external: ['react', 'react-dom', 'lucide-react', '@phosphor-icons/react'], loader: { '.js': 'jsx' }, logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  const h = mod.exports;
  const d = h.describeTool('AskUserQuestion', { questions: [{ question: 'Which mould release do you use?', options: [{ label: 'Wax' }, { label: 'PVA' }] }] });
  assert.deepEqual([d.verb, d.target], ['Asking', 'Which mould release do you use?']);
  assert.equal(h.describeTool('AskUserQuestion', { questions: JSON.stringify([{ question: 'Which tows?' }]) }).target, 'Which tows?', 'a list sent as JSON text');
  assert.equal(h.pastVerb('Asking'), 'Asked');
  assert.equal(h.failedVerb('Asking', true), 'Skipped');
  assert.equal(h.failedVerb('Asking', false), 'Not answered', 'F4: closed by a stop or the run ending');
  assert.equal(h.failedVerb('Running', false), 'Ran', 'a command that ran and failed keeps Ran');

  const js = fs.readFileSync(path.join(root, 'mobile', 'web', 'remote.js'), 'utf8');
  const start = js.indexOf('const NOT_DONE');
  const end = js.indexOf('function failTool');
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const { toolLabel } = new Function('document', 'esc', js.slice(start, end) + '; return { toolRow, toolLabel };')({ createElement: () => ({ dataset: {} }) }, esc);
  assert.equal(toolLabel('AskUserQuestion', true, true), '<span class="x" aria-hidden="true">✗</span> <b>Skipped</b>');
  assert.equal(toolLabel('AskUserQuestion', false, false), '<b>Asked</b>');
  // F4 (20:32): a question a stop closed is not answered, not failed.
  assert.equal(toolLabel('AskUserQuestion', true, false), '<span class="x" aria-hidden="true">✗</span> <b>Not answered</b>');
  assert.equal(toolLabel('Bash', true, false), '<span class="x" aria-hidden="true">✗</span> <b>Bash failed</b>', 'other tools keep their words');
  // The question itself is the row's argument, live and in the history.
  const ask = { questions: [{ question: 'Which mould release do you use?', options: [{ label: 'Wax' }] }] };
  assert.equal(at.toolArgText(ask, 120), 'Which mould release do you use?');
  const live = await import(pathToFileURL(path.join(root, 'src', 'utils', 'liveStatus.js')).href).catch(() => null);
  if (live && live.toolArgText) assert.equal(live.toolArgText(ask, 120), 'Which mould release do you use?');
  const phoneToolArg = new Function('module', plSrc.slice(plSrc.indexOf('function phoneToolArg'), plSrc.indexOf('\n}', plSrc.indexOf('function phoneToolArg')) + 2) + '; return phoneToolArg;')();
  assert.equal(phoneToolArg(ask), 'Which mould release do you use?');
  // F5 (20:43): two questions in one call; the row named only the first.
  const two = { questions: [{ question: 'Which resin do you use?', options: [{ label: 'Epoxy' }] }, { question: 'How do you cure it?', options: [{ label: 'Oven' }] }] };
  const both = 'Which resin do you use? · How do you cure it?';
  assert.equal(h.describeTool('AskUserQuestion', two).target, both);
  assert.equal(h.describeTool('AskUserQuestion', { questions: JSON.stringify(two.questions) }).target, both, 'a list sent as JSON text');
  assert.equal(at.toolArgText(two, 120), both);
  if (live && live.toolArgText) assert.equal(live.toolArgText(two, 120), both);
  assert.equal(phoneToolArg(two), both);
});

test('F6: on the chat list a question or an Allow card marks its chat, and the toast names it', async () => {
  // Hand test 4 Dec 20:50: the phone on its chat list got only "Akron has a question for you in a chat";
  // the list was not drawn again, so the chat showed no "needs you" until the page was opened again.
  const js = fs.readFileSync(path.join(__dirname, '..', 'mobile', 'web', 'remote.js'), 'utf8');
  const body = js.slice(js.indexOf('function onEvent'), js.indexOf('function toast'));
  const seen = { toasts: [], lists: 0, asks: [] };
  const state = { view: 'chats', convId: null, chats: [{ id: 'c1', title: 'Use your Agent tool to start one sub-agent with a slow task' }, { id: 'c2', title: 'Oslo' }], perms: new Map(), asks: new Map() };
  const stubs = {
    state, NATIVE: null, navigator: {}, document: { hidden: false },
    toast: (m) => seen.toasts.push(m), loadChats: () => { seen.lists++; },
    showAsk: (e) => seen.asks.push(e.qId), showPerm: () => {},
    dropAsk: (id) => state.asks.delete(id), dropPerm: (id) => state.perms.delete(id),
    localNotify: () => {}, // roadmap Phase 8: in-app notices go through localNotify (quiet while pushes are on)
  };
  const onEvent = new Function(...Object.keys(stubs), `${body}\nreturn onEvent;`)(...Object.values(stubs));
  onEvent({ ev: 'question', convId: 'c1', qId: 'q1', questions: [{ question: 'Which mould do you use?' }] });
  assert.equal(seen.toasts[0], 'Akron has a question for you in “Use your Agent tool to start one sub-ag…”');
  assert.equal(seen.lists, 1, 'the list is drawn again, with "needs you"');
  assert.ok(state.asks.has('q1'));
  onEvent({ ev: 'questionCleared', convId: 'c1', qId: 'q1' });
  assert.equal(seen.lists, 2, 'and again once it is answered');
  onEvent({ ev: 'permission', convId: 'c2', permId: 'p1', tool: 'Bash' });
  assert.equal(seen.toasts[1], 'Akron needs your answer in “Oslo”');
  onEvent({ ev: 'permissionCleared', convId: 'c2', permId: 'p1' });
  onEvent({ ev: 'user', convId: 'c2', text: 'hi' });
  onEvent({ ev: 'done', convId: 'c2' });
  assert.equal(seen.lists, 6, 'a turn starting or ending in another chat redraws the list too');
  onEvent({ ev: 'question', convId: 'c9', qId: 'q2', questions: [] });
  assert.equal(seen.toasts[2], 'Akron has a question for you in a chat', 'a chat the list does not have yet');
  // Inside the chat: the card itself, no toast and no list.
  state.view = 'chat'; state.convId = 'c1';
  onEvent({ ev: 'question', convId: 'c1', qId: 'q3', questions: [{ question: 'Which resin?' }] });
  assert.deepEqual(seen.asks, ['q3']);
  assert.equal(seen.toasts.length, 3);
  assert.equal(seen.lists, 7);
});
