'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 3 Dec 01:40: "send to agent from terminal is not working". The terminal beside the chat
// (AgentTerminal, in the right pane and as the chat's Terminal surface) rendered TerminalPanel without
// onSendToAgent, so the "Send to Agent" button had nothing to call.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the terminal snippet becomes a clear message for the chat agent', async () => {
  const src = read('src/components/chat/AgentTerminal.jsx');
  const m = /export function terminalSnippetPrompt\([\s\S]*?\n}\n/.exec(src);
  assert.ok(m, 'terminalSnippetPrompt exists');
  // eslint-disable-next-line no-new-func
  // tildePath comes from src/utils/homePath.js (item 107); here the home folder is /Users/someone.
  const tildePath = (p) => String(p).replace(/^\/Users\/someone(?=\/|$)/, '~');
  const fn = new Function('tildePath', `${m[0].replace('export ', '')}; return terminalSnippetPrompt;`)(tildePath);
  const p = fn('$ npm test\n1 failing\n\n', 'Claude Code', '/Users/someone/akron-pause-check2');
  assert.strictEqual(p, 'From my terminal (Claude Code in ~/akron-pause-check2):\n```text\n$ npm test\n1 failing\n```\nLook at this and tell me what it shows and what to do next.');
  assert.strictEqual(fn('   \n', 'x'), '', 'nothing selected and no output: nothing is sent');
  const long = fn('a'.repeat(9000), 'x');
  assert.ok(long.includes('…\n' + 'a'.repeat(8000)) && !long.includes('a'.repeat(8001)), 'long output keeps its last 8,000 characters');
  assert.ok(fn('x', 'T', '/Users/Shared/app').includes('(T in /Users/Shared/app)'), 'a shared folder is not shown as ~ (item 107)');
  assert.match(src, /import \{ tildePath \} from '\.\.\/\.\.\/utils\/homePath\.js';/);
});

test('wired: both terminals hand Send to Agent to the chat', () => {
  const at = read('src/components/chat/AgentTerminal.jsx');
  assert.match(at, /export function AgentTerminal\(\{[^}]*onSendToAgent[^}]*\}\)/);
  assert.match(at, /onSendToAgent=\{onSendToAgent \? \(txt, opts\) => \{/);
  assert.match(at, /opts && opts\.raw \? String\(txt \|\| ''\) : terminalSnippetPrompt\(txt, agent\.label, cwd\)/, '"Fix Error with Agent" keeps its own prompt');
  const app = read('src/App.jsx');
  assert.match(app, /onSendToAgent=\{\(prompt\) => \{ setChatSurface\('chat'\); send\(prompt, \[\]\); \}\}/, 'the full-size terminal switches back to the chat to show the answer');
  const pane = /<AgentTerminal\s+inPane[\s\S]*?\/>/.exec(app);
  assert.ok(pane && /onSendToAgent=\{\(prompt\) => send\(prompt, \[\]\)\}/.test(pane[0]), 'the right-pane terminal sends to the chat beside it');
  const tp = read('src/ide/TerminalPanel.jsx');
  assert.match(tp, /if \(txt && onSendToAgent\) onSendToAgent\(txt\);/);
});
