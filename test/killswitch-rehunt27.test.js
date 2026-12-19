require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert');
const rs = require('../electron/remote-server');
const { createServerApi } = require('../electron/server-api');

test('kill switch ends open SSE streams and cancels running tasks', () => {
  const subs = new Set();
  const cancelled = [];
  const tasks = {
    list: () => [{ id: 'a', status: 'running' }, { id: 'b', status: 'queued' }, { id: 'c', status: 'succeeded' }],
    cancel: (id) => { cancelled.push(id); return { ok: true }; },
    events: () => ({ events: [], done: false }),
    subscribe: (id, fn) => { subs.add(fn); return () => subs.delete(fn); },
  };
  const api = createServerApi({ vault: {}, tasks });
  let ended = false; const chunks = [];
  const res = { writeHead() {}, write: (c) => chunks.push(c), end: () => { ended = true; }, destroy() {} };
  const req = { on() {} };
  const sendJson = () => {};
  const url = new URL('http://x/v1/tasks/tsk_abcdef12/stream');
  api.handle({ ...req, method: 'GET', on() {} }, res, { authed: true, bearer: '', sendJson, readJsonBody: async () => ({}), url });
  return new Promise((r) => setImmediate(r)).then(() => {
    assert.strictEqual(ended, false);
    assert.strictEqual(subs.size, 1);
    const dir = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'ks27-'));
    process.env.AUTOBOT_HOME = dir;
    try { rs.setKillSwitch(true, dir); } finally { rs.setKillSwitch(false, dir); }
    assert.strictEqual(ended, true);
    assert.strictEqual(subs.size, 0);
    assert.deepStrictEqual(cancelled.sort(), ['a', 'b']);
    api.close();
  });
});
