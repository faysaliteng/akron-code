'use strict';
// A made-up program of each maker for test/one-step.test.js: it writes down how it was started and answers as the real one does.
// What Claude Code and Grok send when their one step went into a tool is taken from recordings of 1 Jan 2027.
const fs = require('fs');
const a = process.argv.slice(2); const val = (n) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : undefined; };
const kind = process.env.MADE_UP_KIND; const mode = process.env.MADE_UP_MODE || '';
if (a.includes('--version')) { console.log('9.9.9'); process.exit(0); }
if (a[0] === 'app-server') process.exit(1); // Codex: the turn then goes by `codex exec`
fs.appendFileSync(process.env.MADE_UP_LOG, `${JSON.stringify(a)}\n`);
const starts = fs.readFileSync(process.env.MADE_UP_LOG, 'utf8').trim().split('\n').length;
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const oneStep = val('--max-turns') === '1'; let picture = null;
const use = { bash: ['run_terminal_command', { command: 'touch six.txt' }], ls: ['run_terminal_command', { command: 'ls -la | head -5' }] }[mode] || ['read_file', { target_file: picture ? picture[1] : '/made/up/notes.md' }];

function grok(said) {
  out({ type: 'available_commands', tools: ['run_terminal_command', 'read_file'], commands: [] }); out({ type: 'thought', data: 'I look.' });
  if (!said || mode === 'always empty') {
    out({ type: 'tool_call', toolCallId: 'call-1', title: use[0], kind: 'read', status: 'pending', toolName: use[0], rawInput: use[1], content: [], locations: [] });
    out({ type: 'tool_call_update', toolCallId: 'call-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'looked' } }] });
  } else out({ type: 'text', data: said });
  out({ type: 'usage', usage: { input_tokens: 10, output_tokens: 5 } });
  if (!said) out({ type: 'max_turns_reached' });
  out({ type: 'end', stopReason: said ? 'end_turn' : 'max_turn_requests', sessionId: 'made-up', usage: { input_tokens: 10, output_tokens: 5 }, num_turns: 1 });
  process.exitCode = said ? 0 : 1;
}
function claude(said) {
  out({ type: 'system', subtype: 'init', session_id: 'made-up', tools: [] });
  if (!said) {
    out({ type: 'assistant', message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/made/up/notes.md' } }] } });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'looked' }] } });
    out({ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 2, session_id: 'made-up', errors: ['Reached maximum number of turns (1)'] }); process.exitCode = 1; return;
  }
  out({ type: 'assistant', message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: said }] } }); out({ type: 'result', subtype: 'success', is_error: false, result: said, usage: { input_tokens: 3, output_tokens: 2 } });
}
const main = (prompt) => {
  picture = /\[Image: ([^\n]+?\.png)/.exec(prompt); if (picture) use[1] = { target_file: picture[1] };
  const noTools = kind === 'claude' && val('--tools') === ''; const answer = picture ? (noTools ? 'I can\'t open the image with the tools available in this reply.' : '4827') : 'Six.';
  if (mode === 'slow') { out({ type: 'text', data: 'I think' }); setTimeout(() => {}, 60000); return; }
  const empty = (oneStep && (kind === 'grok' || (kind === 'claude' && !noTools))) || (kind === 'claude' && mode === 'uses its step' && starts === 1) || mode === 'always empty';
  if (kind === 'claude') claude(empty ? '' : answer);
  else if (kind === 'grok') grok(empty ? '' : answer);
  else if (kind === 'codex') { out({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: answer } }); out({ type: 'turn.completed', usage: { input_tokens: 3, output_tokens: 2 } }); }
  else if (kind === 'opencode') { const part = { sessionID: 'ses_1', messageID: 'msg_1' }; out({ type: 'text', sessionID: 'ses_1', part: { ...part, id: 'p2', type: 'text', text: answer, time: { start: 1, end: 1 } } }); out({ type: 'step_finish', sessionID: 'ses_1', part: { ...part, id: 'p3', type: 'step-finish', reason: 'stop', cost: 0, tokens: { input: 5, output: 6, reasoning: 0, cache: { read: 0, write: 0 } } } }); }
  else { out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: answer }] } }); out({ type: 'result', subtype: 'success', is_error: false, status: 'success', result: answer }); }
};
if (a.includes('--input-format')) { // one program for the whole chat: a message a line
  let buf = ''; process.stdin.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) if (buf.slice(0, i).trim()) main(buf.slice(0, i)); });
} else main(a.join('\n'));
