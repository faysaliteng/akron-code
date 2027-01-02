'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert');
const { issueUrl } = require('../electron/report-problem');
// What the contact page reads: the part behind the #, which stays in the browser.
const filled = (u) => new URLSearchParams(new URL(u).hash.slice(1));

test('Report a Problem opens akroncode.dev/contact pre-filled with version, OS and recent errors', () => {
  const u = new URL(issueUrl({ version: '1.7.4', platform: 'darwin', arch: 'arm64', osRelease: '27.2.0', errors: ['llm/rate-limit: model-a -> model-b'] }));
  assert.strictEqual(u.origin + u.pathname, 'https://akroncode.dev/contact');
  assert.strictEqual(u.search, '', 'nothing stands after a ?: a browser would send that to the server');
  assert.strictEqual(filled(u).get('title'), '[1.7.4] ');
  const body = filled(u).get('body');
  assert.match(body, /Akron Code 1\.7\.4/);
  assert.match(body, /darwin arm64 \(27\.2\.0\)/);
  assert.match(body, /llm\/rate-limit: model-a -> model-b/);
  assert.match(body, /no prompts, code or keys/);
});

test('error lines are scrubbed of keys, home paths and emails before they reach the issue', () => {
  const { scrub } = require('../electron/report-problem');
  const out = scrub('failed at /Users/alice/proj/a.js with sk-abcdefghijklmnop for bob@example.com (C:\\Users\\bob\\x)');
  assert.doesNotMatch(out, /alice|abcdefghijklmnop|bob@example\.com|\\Users\\bob/);
  assert.match(out, /~\/proj\/a\.js/);
  assert.match(out, /\[key\]/);
  assert.match(out, /\[email\]/);
});

// Roadmap Phase 0.3: the consent step. Nothing leaves the computer unless the user clicks Send in
// "Send this report to Akron?", which lists what is included; then the reply reference is shown.
const fs = require('fs');
const dl = require('../electron/debug-logger');

function fakes(answers) {
  const boxes = []; const opened = []; const shown = [];
  const dialog = { showMessageBox: async (a, b) => { const opts = b || a; boxes.push(opts); return { response: answers.length ? answers.shift() : 1 }; } };
  const shell = { openExternal: async (u) => { opened.push(u); }, showItemInFolder: (p) => { shown.push(p); } };
  return { dialog, shell, boxes, opened, shown };
}

test('Don\'t Send: nothing is uploaded; the report is shown in the folder and the contact page opens', async () => {
  const { reportProblem } = require('../electron/report-problem');
  dl.record('error', 'tool', 'bash', 'failed for bob@example.com');
  const f = fakes([1]);
  let uploads = 0;
  const r = await reportProblem({ ...f, version: '1.7.86', upload: async () => { uploads++; return { ok: true }; } });
  assert.strictEqual(uploads, 0);
  assert.strictEqual(r.sent, false);
  assert.strictEqual(f.boxes[0].message, 'Send this report to Akron?');
  assert.deepStrictEqual(f.boxes[0].buttons, ['Send', 'Don\'t Send', 'Show What Is Sent']);
  assert.strictEqual(f.boxes[0].defaultId, 1, 'the safe answer is the default');
  assert.strictEqual(f.boxes[0].cancelId, 1, 'closing the dialog does not send');
  assert.match(f.boxes[0].detail, /Akron Code/);
  assert.match(f.boxes[0].detail, /recent warning and error line/);
  assert.match(f.boxes[0].detail, /Never your prompts, chats, code, file contents/);
  assert.doesNotMatch(f.boxes[0].detail, /bob@example\.com/);
  assert.strictEqual(f.opened.length, 1);
  assert.match(f.opened[0], /^https:\/\/akroncode\.dev\/contact#/);
  assert.ok(f.shown.length >= 1);
});

test('Show What Is Sent opens the exact file, then asks again; Send uploads it and shows the reference', async () => {
  const { reportProblem } = require('../electron/report-problem');
  dl.record('warn', 'llm-failover', 'rate-limit', `model-a -> model-b at ${require('os').homedir()}/proj`);
  const f = fakes([2, 0, 0]);
  const got = [];
  const r = await reportProblem({ ...f, version: '1.7.86', upload: async (rep) => { got.push(rep); return { ok: true, ref: 'AKR-K7Q2M9XA' }; } });
  assert.strictEqual(r.sent, true);
  assert.strictEqual(r.ref, 'AKR-K7Q2M9XA');
  const preview = f.shown.find((p) => p.endsWith('-to-send.json'));
  assert.ok(preview, 'the preview file was shown');
  const previewed = JSON.parse(fs.readFileSync(preview, 'utf8'));
  assert.deepStrictEqual(got[0], previewed, 'what is sent is exactly what was shown');
  assert.strictEqual(got[0].kind, 'report');
  assert.deepStrictEqual(Object.keys(got[0]).sort(), ['appVersion', 'errors', 'kind', 'os', 'source', 'summary']);
  assert.ok(!JSON.stringify(got[0]).includes(require('os').homedir()));
  assert.strictEqual(f.boxes.length, 3, 'asked, asked again after Show, then the reference');
  assert.match(f.boxes[2].detail, /AKR-K7Q2M9XA/);
  assert.strictEqual(f.opened.length, 0, 'Done: no browser');
});

test('Send, then Open Contact Page: the reference is filled in; a failed send says so and keeps it local', async () => {
  const { reportProblem, issueUrl } = require('../electron/report-problem');
  let f = fakes([0, 1]);
  await reportProblem({ ...f, version: '1.7.86', upload: async () => ({ ok: true, ref: 'AKR-K7Q2M9XA' }) });
  assert.strictEqual(filled(f.opened[0]).get('title'), '[1.7.86] AKR-K7Q2M9XA ');
  assert.match(filled(issueUrl({ version: '1', ref: 'AKR-X' })).get('body'), /Report reference:\*\* AKR-X/);
  f = fakes([0]);
  const r = await reportProblem({ ...f, version: '1.7.86', upload: async () => ({ ok: false, error: 'HTTP 503' }) });
  assert.strictEqual(r.sent, false);
  assert.match(f.boxes[1].message, /could not be sent/);
  assert.match(f.boxes[1].detail, /HTTP 503/);
  assert.strictEqual(f.opened.length, 1, 'the contact page opens instead');
});

test('without a dialog (no window system) nothing is uploaded', async () => {
  const { reportProblem } = require('../electron/report-problem');
  const f = fakes([]);
  let uploads = 0;
  const r = await reportProblem({ shell: f.shell, version: '1.7.86', upload: async () => { uploads++; return { ok: true }; } });
  assert.strictEqual(uploads, 0);
  assert.strictEqual(r.sent, false);
});

test('the Settings report button uploads only with upload: true; the bundle itself never leaves', async () => {
  const http = require('http');
  const got = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got.push(JSON.parse(b)); res.end('{"ok":true,"ref":"AKR-ZZZZ2222"}'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const prev = process.env.AKRON_CRASH_URL;
  process.env.AKRON_CRASH_URL = `http://127.0.0.1:${srv.address().port}/api/crash`;
  try {
    dl.setConfig({ endpointUrl: '' });
    let r = await dl.sendReportNow({ summary: 'it froze' });
    assert.strictEqual(r.delivered, false, 'no consent, no custom collector: saved locally only');
    r = await dl.sendReportNow({ summary: 'it froze', upload: false });
    assert.strictEqual(got.length, 0);
    r = await dl.sendReportNow({ summary: 'it froze for ada@example.com', upload: true });
    assert.strictEqual(r.delivered, true);
    assert.strictEqual(r.ref, 'AKR-ZZZZ2222');
    assert.strictEqual(got.length, 1);
    assert.strictEqual(got[0].kind, 'report');
    assert.ok(!('logTail' in got[0]) && !('settings' in got[0]), 'the local bundle (log tail, settings) is not uploaded');
    assert.doesNotMatch(JSON.stringify(got[0]), /ada@example\.com/);
    assert.ok(fs.existsSync(r.savedPath));
  } finally {
    srv.close();
    if (prev === undefined) delete process.env.AKRON_CRASH_URL; else process.env.AKRON_CRASH_URL = prev;
  }
});
