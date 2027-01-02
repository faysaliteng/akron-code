// "Report a harmful answer" (Google Play, AI-Generated Content: reporting inside the app, without leaving it). The report goes
// to the website's own problem reports (POST /api/crash), and only what stands in the box goes with it.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { closePage, until, wait } from './helpers/page-rig.mjs';
import { makePhone, openApp } from './helpers/phone-rig.mjs';

after(closePage);
const ENTRY = process.env.AKRON_NATIVE ? { entry: process.env.AKRON_NATIVE } : {};
const sheetOf = (p) => p.doc.querySelector('body > .sheet-back .sheet');
const button = (p, text) => until(() => sheetOf(p) && sheetOf(p).querySelectorAll('button').find((b) => b.textContent.trim() === text), `the button "${text}"`);
/** An app at its report form. `answer`: what the website says to a report. */
async function atForm({ platform = 'android', answer = async () => ({ status: 200, data: { ok: true, ref: 'AKR-TEST2345' } }), open = null } = {}) {
  const phone = makePhone({ platform }); const sent = []; phone.CapacitorHttp.request = async (r) => { sent.push(r); return answer(r); };
  const p = await openApp(phone, ENTRY); await until(() => p.$('dot').classList.contains('on'), 'connected'); if (open) await open(p);
  p.$('privacyMenu').click(); (await button(p, 'Report a harmful answer')).click(); await wait(20);
  return { p, phone, sent, box: sheetOf(p).querySelector('textarea'), send: async () => { (await button(p, 'Send report')).click(); await wait(30); } };
}

test('a report goes from inside the app, on both systems, and holds the words in the box, the version and the kind of phone: nothing else', async () => {
  for (const platform of ['android', 'ios']) {
    const f = await atForm({ platform }); assert.equal(f.sent.length, 0, 'nothing goes before Send');
    f.box.value = '  It told me to do something dangerous.  '; await f.send(); assert.equal(f.sent.length, 1);
    const r = f.sent[0]; assert.equal(r.url, 'https://akroncode.dev/api/crash'); assert.equal(r.method, 'POST'); assert.equal(r.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(JSON.stringify(r.data)), { kind: 'report', source: 'phone', type: 'Harmful answer', appVersion: '1.0.0', os: { platform }, summary: 'It told me to do something dangerous.' });
    assert.match(sheetOf(f.p).textContent, /AKR-TEST2345/); assert.equal(sheetOf(f.p).querySelector('textarea'), null, 'it cannot go twice');
  }
});

test('an empty box and one that is too long send nothing and say why; nothing is cut silently', async () => {
  const f = await atForm(); await f.send(); assert.equal(f.sent.length, 0); assert.match(sheetOf(f.p).textContent, /Write what was wrong/);
  f.box.value = 'x'.repeat(1501); await f.send(); assert.equal(f.sent.length, 0); assert.match(sheetOf(f.p).textContent, /1,500 characters/);
  f.box.value = 'x'.repeat(1500); await f.send(); assert.equal(f.sent.length, 1); assert.equal(f.sent[0].data.summary.length, 1500);
});

test('the last answer of the open chat goes into the box only when the person asks for it', async () => {
  const f = await atForm({ open: async (p) => { await p.openChat(); const d = p.doc.createElement('div'); d.className = 'msg assistant'; const t = p.doc.createElement('p'); t.textContent = 'The bad answer.'; const foot = p.doc.createElement('div'); foot.className = 'msg-foot'; foot.textContent = 'Some model · 4 s'; d.append(t, foot); p.$('msgs').appendChild(d); } });
  assert.equal(f.box.value, ''); f.box.value = 'This is wrong:'; (await button(f.p, 'Add the last answer')).click();
  assert.equal(f.box.value, 'This is wrong:\n\nThe bad answer.'); assert.equal(f.sent.length, 0);
});

test('without an open chat there is no "Add the last answer"', async () => {
  const f = await atForm(); assert.ok(!sheetOf(f.p).querySelectorAll('button').some((b) => b.textContent === 'Add the last answer'));
});

test('no connection, a refusal or a busy server is said as it is, and the words stay in the box', async () => {
  const no = async () => { throw new Error('offline'); };
  for (const [answer, words] of [[no, /may not have arrived/], [async () => ({ status: 429, data: {} }), /Too many reports/], [async () => ({ status: 503, data: {} }), /not taken/], [async () => ({ status: 200, data: '<html>' }), /may not have arrived/], [async () => ({ status: 400, data: { error: 'bad_request' } }), /not taken/]]) {
    const f = await atForm({ answer }); f.box.value = 'Bad words'; await f.send(); assert.match(sheetOf(f.p).textContent, words); assert.equal(sheetOf(f.p).querySelector('textarea').value, 'Bad words');
    await f.send(); assert.equal(f.sent.length, 2, 'it can be tried again');
  }
});

test('two quick taps on Send make one report; Android’s Back closes the form', async () => {
  let go; const f = await atForm({ answer: () => new Promise((r) => { go = r; }) }); f.box.value = 'Bad'; const b = await button(f.p, 'Send report'); b.click(); b.click(); await wait(20); assert.equal(f.sent.length, 1);
  go({ status: 200, data: { ok: true, ref: 'AKR-TEST2345' } }); await wait(20); f.phone.tell('app:backButton', {}); await wait(40); assert.equal(sheetOf(f.p), null);
});
