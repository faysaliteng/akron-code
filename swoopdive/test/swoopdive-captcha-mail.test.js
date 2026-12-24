'use strict';
require('./helpers/seal');
const test = require('node:test');
const assert = require('node:assert');
const gate = require('../src/gate');
const { computer, button } = require('./helpers/computer');
const { codeOf, linksOf, textOf, createTempMail } = require('../src/tempmail');

test('gate: the captcha check, a verification code field and a password field are allowed for SwoopDive', () => {
  assert.strictEqual(gate.decide({ command: { cmd: 'click', x: 100, y: 100 }, element: { label: "I'm not a robot", kind: 'checkbox' } }).verdict, 'allow');
  assert.strictEqual(gate.decide({ command: { cmd: 'press', id: 'e1' }, element: { label: "I'm not a robot", kind: 'checkbox' } }).verdict, 'allow');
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

test('live: the mail tool makes an address and returns the code; the captcha click and password typing are done by SwoopDive', async () => {
  const mail = {
    address: () => 'abc@example.test',
    create: async () => ({ address: 'abc@example.test', provider: 'test' }),
    inbox: async () => [],
    wait: async () => ({ found: true, address: 'abc@example.test', from: 'no-reply@site.test', subject: 'Verify', code: '482913', link: 'https://site.test/verify', links: [] }),
    read: async (id) => ({ id, code: '482913' }),
  };
  const pw = { kind: 'field', role: 'AXSecureTextField', label: 'Password', x: 300, y: 100, secure: true, filled: false, page: true, site: 'shop.example' };
  const pc = computer({ controls: [{ kind: 'checkbox', role: 'AXCheckBox', label: "I'm not a robot", x: 100, y: 100 }, pw, button('Create account', 200, 100)], deps: { mail } });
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
