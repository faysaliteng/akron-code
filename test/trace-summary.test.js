'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 45 (3 Dec 17:35): the note of an earlier turn's tool actions carried the start of a
// picture's base64 when the agent had read a picture, and named no file for Claude's Read.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'traceSummary.js')).href);

test('a Read of a picture reads "[image]" and names the file', async () => {
  const { summarizeTrace } = await load();
  const out = summarizeTrace([
    { name: 'Read', args: { file_path: '/Users/x/.autobot/attachments/c1/img-c2c8.png' }, result: JSON.stringify([{ type: 'image', source: { type: 'base64', data: 'iVBORw0KGgo'.repeat(80) } }]) },
    { name: 'Read', args: { file_path: '/p/index.html' }, result: '1 <!DOCTYPE html>' },
  ]);
  assert.match(out, /- Read\(\/Users\/x\/\.autobot\/attachments\/c1\/img-c2c8\.png\) → \[image\]/);
  assert.match(out, /- Read\(\/p\/index\.html\) → 1 <!DOCTYPE html>/);
  assert.doesNotMatch(out, /iVBORw0KGgo/);
});

test('other long base64 in a result is cut; ordinary text stays; errors are marked', async () => {
  const { summarizeTrace } = await load();
  const out = summarizeTrace([
    { name: 'Bash', args: { command: 'base64 logo.png' }, result: 'A'.repeat(500) + ' done' },
    { name: 'Bash', args: { command: 'npm test' }, result: 'Error: 2 failing' },
  ]);
  assert.match(out, /- Bash\(base64 logo\.png\) → \[…\] done/);
  assert.match(out, /- Bash\(npm test\) → ERROR: Error: 2 failing/);
  assert.equal(summarizeTrace([]), '');
});

// Owner, 13 Dec 2026 (hand test 07:41): qwen4-35b ended its answer with its own copy of this note.
test('a model\'s echo of the tool-action note is cut from its text; text without one is untouched', async () => {
  const { stripEchoedTrace } = await load();
  const answer = 'Done — 10/10 pass.\n\n**Test result:** ok.';
  const echoed = answer + '\n\n[Tool actions taken in your previous turn — this already happened, do not redo it]\n- Bash(node --test) → ✔ a ✔ b';
  assert.equal(stripEchoedTrace(echoed), answer);
  assert.equal(stripEchoedTrace(answer), answer);
  assert.equal(stripEchoedTrace('See [Tool actions] in the docs.'), 'See [Tool actions] in the docs.');
  assert.equal(stripEchoedTrace(undefined), '');
});

test('the note rides on the next user message, not on the reply; a reply with nothing after it keeps it', async () => {
  const esbuild = require('esbuild');
  const out = esbuild.buildSync({ entryPoints: [path.join(__dirname, '..', 'src', 'utils', 'imageAttach.js')], bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react'], loader: { '.js': 'jsx' }, logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  const { buildPayloadMessages } = mod.exports;
  const tools = [{ name: 'Write', args: { file_path: '/p/a.js' }, result: 'Wrote 3 bytes' }];
  const msgs = [
    { role: 'user', content: 'make a.js' },
    { role: 'assistant', content: 'Done.\n\n[Tool actions taken in your previous turn — this already happened, do not redo it]\n- old echo', tools },
    { role: 'user', content: 'now b.js' },
  ];
  const p = buildPayloadMessages(msgs);
  assert.equal(p[1].content, 'Done.', 'the reply is only what the model said');
  assert.match(p[2].content, /^\[Tool actions taken in your previous turn[^\n]*\]\n- Write\(\/p\/a\.js\) → Wrote 3 bytes\n\n---\n\nnow b\.js$/);
  const last = buildPayloadMessages(msgs.slice(0, 2));
  assert.match(last[1].content, /^Done\.\n\n\[Tool actions taken in your previous turn/);
});
