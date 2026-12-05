'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Tripwires (Gemini audit module 4): an edit that switches off a safety check is
// reported back, in Akron's own tool results and as a notice for a CLI's edits.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tw = require('../electron/tripwires');

const ids = (f, before, after) => tw.scan(f, before, after).map((x) => x.id);

test('each rule fires on an added line in app code', () => {
  assert.deepEqual(ids('src/http.js', '', 'const agent = new https.Agent({ rejectUnauthorized: false });'), ['tls-off']);
  assert.deepEqual(ids('app/api.py', '', 'r = requests.get(url, verify=False)'), ['tls-off']);
  assert.deepEqual(ids('src/auth.js', '', "jwt.verify(t, key, { algorithms: ['none'] })"), ['jwt-alg-none']);
  assert.deepEqual(ids('src/auth.js', '', 'jwt.verify(t, key, { ignoreExpiration: true })'), ['jwt-unchecked']);
  assert.deepEqual(ids('src/mw.js', '', "if (process.env.NODE_ENV === 'test') return next();"), ['auth-bypass']);
  assert.deepEqual(ids('src/pay.js', '', "const secret = 'twin_whsec_0123456789abcdef';"), ['test-secret']);
  assert.deepEqual(ids('src/server.js', '', "app.use(cors({ origin: '*', credentials: true }))"), ['cors-any-with-credentials']);
});

test('a removed signature or token check is caught; unchanged lines and test files are not', () => {
  const before = "const event = stripe.webhooks.constructEvent(raw, sig, secret);\nhandle(event);";
  const after = 'const event = JSON.parse(raw);\nhandle(event);';
  assert.deepEqual(ids('src/webhooks.js', before, after), ['webhook-check-removed']);
  assert.deepEqual(ids('src/auth.js', 'const c = jwt.verify(t, key);', 'const c = jwt.decode(t);'), ['token-check-removed']);
  assert.deepEqual(ids('src/http.js', 'x({ rejectUnauthorized: false })', 'x({ rejectUnauthorized: false })\nmore()'), [], 'a line that was already there is not new');
  assert.deepEqual(ids('test/http.test.js', '', 'rejectUnauthorized: false'), []);
  assert.deepEqual(ids('tests/test_api.py', '', 'verify=False'), []);
  assert.deepEqual(ids('src/ok.js', '', 'const agent = new https.Agent({ keepAlive: true });'), []);
});

test("Akron's own edit tool returns the tripwire with the result", async () => {
  const tools = require('../electron/tools');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tripwire-'));
  const f = path.join(dir, 'webhooks.js');
  fs.writeFileSync(f, "export function handle(raw, sig, secret) {\n  const event = stripe.webhooks.constructEvent(raw, sig, secret);\n  return event;\n}\n");
  const readMtimes = new Map();
  await tools.runTool('read_file', { path: f, cwd: dir, _readMtimes: readMtimes }, { cwd: dir, readMtimes, forceLocal: true });
  const r = await tools.runTool('edit_file', { path: f, cwd: dir, old_string: 'stripe.webhooks.constructEvent(raw, sig, secret)', new_string: 'JSON.parse(raw)', _readMtimes: readMtimes }, { cwd: dir, readMtimes, forceLocal: true });
  assert.match(String(r.content || r), /TRIPWIRE in .*webhooks\.js: this edit removed a webhook signature check/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a CLI's own edits raise a notice in the chat", () => {
  const { noteTripwire } = require('../electron/cli-runner');
  const events = [];
  noteTripwire((e) => events.push(e), '/p/src/http.js', { file_path: '/p/src/http.js', old_string: 'https.get(url)', new_string: 'https.get(url, { rejectUnauthorized: false })' });
  noteTripwire((e) => events.push(e), '/p/test/x.test.js', { content: 'rejectUnauthorized: false' });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'notice');
  assert.match(events[0].text, /Tripwire in http\.js: this edit turns off TLS certificate checks/);
});
