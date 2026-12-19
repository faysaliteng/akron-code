'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Re-hunt, 12 Dec 2026: the cowork bot bridge ran agent turns for any web page; the GitHub webhook sent the
// token to a host named in the payload; a malformed URL hung the remote server; Bash output split UTF-8;
// NotebookEdit without cell_id overwrote cell 0.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function post(port, headers, body) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port, path: '/hook', method: 'POST', headers }, (res) => {
      let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', () => resolve({ status: 0 }));
    r.end(body || '');
  });
}

test('cowork bridge needs its token and refuses web pages', async () => {
  const cowork = require('../electron/cowork');
  let ran = 0;
  const st = await cowork.startBridge(0);
  cowork.registerBridge('/hook', 'POST', async () => { ran++; return { done: true }; });
  try {
    assert.ok(st.token && st.token.length >= 32);
    assert.equal((await post(st.port, { 'content-type': 'text/plain' }, '{"message":"x"}')).status, 403);
    assert.equal((await post(st.port, { 'x-akron-token': 'wrong'.padEnd(st.token.length, 'x') }, '{}')).status, 403);
    assert.equal((await post(st.port, { 'x-akron-token': st.token, origin: 'https://evil.example' }, '{}')).status, 403);
    assert.equal(ran, 0);
    const ok = await post(st.port, { 'x-akron-token': st.token }, '{"message":"hi"}');
    assert.equal(ok.status, 200);
    assert.equal(ran, 1);
  } finally { cowork.stopBridge(); }
});

test('GitHub comment URLs from a webhook payload must be api.github.com', () => {
  const rs = require('../electron/remote-server');
  assert.equal(rs.githubCommentsUrlAllowed('https://evil.example/x'), '');
  assert.equal(rs.githubCommentsUrlAllowed('https://api.github.com.evil.example/x'), '');
  assert.equal(rs.githubCommentsUrlAllowed('http://api.github.com/x'), '');
  assert.match(rs.githubCommentsUrlAllowed('https://api.github.com/repos/o/r/issues/1/comments'), /^https:\/\/api\.github\.com\//);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'remote-server.js'), 'utf8');
  assert.doesNotMatch(src, /\n    const u = new URL\(req\.url \|\| '\/', 'http:\/\/127\.0\.0\.1'\);/);
});

test('Bash keeps a UTF-8 character split across two output chunks', { skip: process.platform === 'win32' }, async () => {
  const tools = require('../electron/tools');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akr-utf8-'));
  const out = await tools.runTool('Bash', { command: "printf '\\303'; sleep 0.2; printf '\\251\\n'" }, { cwd: dir, emit: () => {} });
  assert.match(String((out && out.content) || out), /é/);
  assert.doesNotMatch(String((out && out.content) || out), /�/);
});

test('NotebookEdit replace without cell_id is refused instead of overwriting cell 0', async () => {
  const tools = require('../electron/tools');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akr-nb-'));
  const fp = path.join(dir, 'n.ipynb');
  const nb = { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [{ id: 'a', cell_type: 'code', metadata: {}, source: ['x=1'], outputs: [], execution_count: null }, { id: 'b', cell_type: 'code', metadata: {}, source: ['y=2'], outputs: [], execution_count: null }] };
  fs.writeFileSync(fp, JSON.stringify(nb));
  const out = await tools.runTool('NotebookEdit', { notebook_path: fp, new_source: 'z=3' }, { cwd: dir, emit: () => {} });
  assert.match(String((out && out.content) || out), /cell_id is required/);
  assert.deepEqual(JSON.parse(fs.readFileSync(fp, 'utf8')).cells[0].source, ['x=1']);
});
