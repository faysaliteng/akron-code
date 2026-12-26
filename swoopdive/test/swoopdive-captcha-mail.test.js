'use strict';
require('./helpers/seal');
const test = require('node:test');
const assert = require('node:assert');
const gate = require('../src/gate');
const { computer, button } = require('./helpers/computer');
const { codeOf, linksOf, textOf, createTempMail } = require('../src/tempmail');

test('gate: a verification code field and a password field are allowed for SwoopDive, the captcha check only with the tick', () => {
  for (const command of [{ cmd: 'click', x: 100, y: 100 }, { cmd: 'press', id: 'e1' }]) for (const humanChecks of [undefined, false, true, 'yes']) assert.strictEqual(gate.decide({ command, element: { label: "I'm not a robot", kind: 'checkbox' }, humanChecks }).verdict, humanChecks === true ? 'allow' : 'handover', `${command.cmd} ${humanChecks}`);
  assert.strictEqual(gate.decide({ command: { cmd: 'type', text: '123456' }, element: { label: 'Verification code', kind: 'text field' } }).verdict, 'allow');
  const v = gate.decide({ command: { cmd: 'type', text: 'secret' }, element: { label: 'Password', kind: 'secure field', secure: true } });
  assert.strictEqual(v.verdict, 'allow');
  assert.strictEqual(v.rule, 'secure-field');
});

test('temp mail: an address is made, and the code and link of the message are read out of it', async () => {
  const now = () => 1_700_000_000_000;
  const calls = [];
  const fetchFn = async (url) => {
    calls.push(url);
    const q = new URL(url).searchParams; const f = q.get('f');
    if (f === 'get_email_address') return { ok: true, json: async () => ({ email_addr: 'abc123@example.com', sid_token: 'sid-1' }) };
    if (f === 'check_email') return { ok: true, json: async () => ({ list: [{ mail_id: 'm1', mail_from: 'no-reply@shop.test', mail_subject: 'Verify your email', mail_excerpt: 'Your code is 482913', mail_timestamp: Math.floor(now() / 1000) }] }) };
    if (f === 'fetch_email') return { ok: true, json: async () => ({ mail_from: 'no-reply@shop.test', mail_subject: 'Verify your email', mail_body: '<p>Your code is <b>482913</b></p><a href="https://shop.test/verify?t=abc">Verify</a>' }) };
    throw new Error('unexpected ' + f);
  };
  const t = createTempMail({ fetchFn, now, pollMs: 10 });
  const c = await t.create();
  assert.strictEqual(c.address, 'abc123@example.com');
  const got = await t.wait({ timeoutMs: 2000 });
  assert.strictEqual(got.found, true);
  assert.strictEqual(got.code, '482913');
  assert.strictEqual(got.link, 'https://shop.test/verify?t=abc');
  assert.ok(calls.some((u) => /f=get_email_address/.test(u)));
});

test('temp mail: code and link parsing', () => {
  assert.strictEqual(codeOf('Your verification code is 482913'), '482913');
  assert.strictEqual(codeOf('Code: ABC123'), 'ABC123');
  assert.deepStrictEqual(linksOf('<a href="https://shop.test/verify?t=abc">Verify</a>'), ['https://shop.test/verify?t=abc']);
  assert.match(textOf('<p>Hello<br>World</p>'), /Hello\nWorld/);
});

test('live: the mail tool makes an address and returns the code; with the tick in the settings the captcha click is done by SwoopDive, and so is the password', async () => {
  const mail = {
    address: () => 'abc@example.test',
    create: async () => ({ address: 'abc@example.test', provider: 'test' }),
    inbox: async () => [],
    wait: async () => ({ found: true, address: 'abc@example.test', from: 'no-reply@site.test', subject: 'Verify', code: '482913', link: 'https://site.test/verify', links: [] }),
    read: async (id) => ({ id, code: '482913' }),
  };
  const pw = { kind: 'field', role: 'AXSecureTextField', label: 'Password', x: 300, y: 100, secure: true, filled: false, page: true, site: 'shop.example' };
  const pc = computer({ controls: [{ kind: 'checkbox', role: 'AXCheckBox', label: "I'm not a robot", x: 100, y: 100 }, pw, button('Create account', 200, 100)], deps: { mail, humanChecks: true } });
  await pc.begin('open an account at the shop');
  assert.strictEqual((await pc.do('mail', { action: 'new' })).address, 'abc@example.test');
  const w = await pc.do('mail', { action: 'wait', ms: 1000 });
  assert.strictEqual(w.code, '482913');
  const cap = await pc.do('click', { x: 100, y: 100 });
  assert.strictEqual(cap.ok, true);
  assert.strictEqual(pc.clicks(), 1, 'the captcha check was clicked by SwoopDive');
  await pc.do('click', { x: 300, y: 100 });
  const tr = await pc.do('type', { text: 'Str0ng-Pass!', given: true });
  assert.strictEqual(tr.ok, true, JSON.stringify(tr));
  assert.ok(pc.calls.some((c) => c[0] === 'type' && String(c[1].text || '').includes('Str0ng-Pass!')));
  await pc.end();
});

const check = () => ({ kind: 'checkbox', role: 'AXCheckBox', label: "I'm not a robot", x: 100, y: 100 });
test('live: without the tick the check is the user\'s part: nothing is clicked, the sign says so, and the job goes on when they have done it', async () => {
  let hand = null; const monitor = { start() {}, stop() {}, on: (f) => { hand = f; return () => {}; } };
  const pc = computer({ controls: [check(), button('Next', 200, 100)], deps: { handoverMs: 30000, monitor }, onSleep: (p) => { if (p.events.some((e) => e.kind === 'your_turn') && !p.came) { p.came = true; hand({ type: 'input', kind: 'click', at: p.now() }); } } });
  await pc.begin('fill in the form'); const r = await pc.do('click', { x: 100, y: 100 });
  assert.strictEqual(pc.clicks(), 0, 'SwoopDive clicked it'); assert.match(pc.events.find((e) => e.kind === 'your_turn').what, /you are a person/);
  assert.strictEqual(r.theirs, true, JSON.stringify(r)); assert.ok(pc.loop.status().running, 'the job goes on'); assert.strictEqual((await pc.do('click', { x: 200, y: 100 })).ok, true); assert.strictEqual(pc.clicks(), 1); await pc.end();
});

test('live: without the tick nobody comes: the job ends and says why, and nothing was clicked', async () => {
  const pc = computer({ controls: [check(), button('Next', 200, 100)] }); await pc.begin('fill in the form'); const r = await pc.do('click', { x: 100, y: 100 });
  assert.strictEqual(r.handover, true, JSON.stringify(r)); assert.strictEqual(pc.clicks(), 0); assert.strictEqual((await pc.run).status, 'handover');
});

test('gate: without the tick the tiles, the letters and the keyboard of a check are the user\'s too; what only speaks of one is not', () => {
  const at = (element, command = { cmd: 'click', id: 'u' }, more = {}) => gate.decide({ command, element, app: { name: 'Safari' }, ...more }).verdict;
  assert.strictEqual(at({ kind: 'text field', label: 'Type the characters of the CAPTCHA' }, { cmd: 'type', text: 'x7Kp' }), 'handover');
  assert.strictEqual(at({ kind: 'checkbox', label: "I'm not a robot" }, { cmd: 'key', combo: 'space' }), 'handover'); assert.strictEqual(at({ kind: 'image', label: '' }, undefined, { inCheck: true }), 'handover');
  assert.strictEqual(at({ kind: 'link', label: 'What is reCAPTCHA?' }), 'allow'); assert.strictEqual(at({ kind: 'button', label: 'Next' }, undefined, { screenText: 'This site is protected by reCAPTCHA' }), 'allow');
  assert.strictEqual(at({ kind: 'checkbox', label: 'Allow SwoopDive to solve CAPTCHAs (“I am not a robot”)' }), 'handover', 'SwoopDive could give itself the permission');
  const frame = (label, x, y, w, h, kind = 'group') => ({ label, kind, frame: { x, y, w, h } }); const near = (list, p) => gate.nearCheck(list, [p]);
  const open = [frame('recaptcha challenge expires in two minutes', 300, 200, 400, 580)]; assert.strictEqual(near(open, { x: 400, y: 500 }), true); assert.strictEqual(near(open, { x: 100, y: 500 }), false);
  const words = [frame('Select all images with bicycles', 320, 210, 300, 40, 'static text')]; assert.strictEqual(near(words, { x: 400, y: 500 }), true); assert.strictEqual(near(words, { x: 1200, y: 500 }), false);
  assert.strictEqual(near([frame('All about reCAPTCHA', 0, 0, 1400, 900, 'web area')], { x: 400, y: 500 }), false, 'a page about it'); assert.strictEqual(near([frame('This site is protected by reCAPTCHA', 300, 100, 300, 20, 'static text')], { x: 400, y: 200 }), false, 'the last line of a shop'); assert.strictEqual(near(null, null), false);
});

test('what the AI is told follows the tick, for every way it can work', async () => {
  const { LEFT, OWN, checksFor } = require('../src/human-check'); const { RULES } = require('../src/claude-driver'); const { LINES } = require('../src/line-driver'); const { instructions } = require('../src/live-loop'); const { systemPrompt } = require('../src/planner'); const { INSTRUCTIONS, createSwoopDiveTools } = require('../src/mcp');
  for (const [name, off, on] of [['claude', RULES, checksFor(RULES, true)], ['lines', LINES, checksFor(LINES, true)], ['mcp', INSTRUCTIONS, checksFor(INSTRUCTIONS, true)], ['live', instructions(), instructions({ humanChecks: true })], ['planner', systemPrompt(), systemPrompt({ humanChecks: true })]]) {
    assert.ok(off.includes(LEFT) && !off.includes(OWN), `${name}: off`); assert.ok(on.includes(OWN) && !on.includes(LEFT), `${name}: on`);
  }
  let made = null; const t = createSwoopDiveTools({ createAgent: (o) => { made = o; throw new Error('enough'); }, humanChecks: true }); assert.strictEqual(t.humanChecks, true); await t.call('swoopdive_start', { task: 'x' }).catch(() => null); assert.ok(!made || made.humanChecks === true); assert.strictEqual(createSwoopDiveTools({ createAgent: () => null }).humanChecks, false);
});
