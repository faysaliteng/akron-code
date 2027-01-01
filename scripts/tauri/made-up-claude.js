'use strict';
// A made-up Claude Code for the walk with command line agents (tour.js <program> --clis '[{"name":"claude-code","madeUp":true,…}]'):
// it speaks the words of the real one (one question with -p, a chat over its input, its own screen in a terminal, --resume, the
// chats kept under ~/.claude/projects) and knows the answers of tour-clis.js. What it knows of a chat it has only from that chat.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
/** 1 to 999 in words. */
const words = (n) => (n >= 100 ? `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${words(n % 100)}` : ''}` : n >= 20 ? `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ''}` : ONES[n]);

/** Width and height of a PNG or JPEG file, read out of it. */
function sizeOf(file) {
  const b = fs.readFileSync(file); if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b[0] === 0xff && b[1] === 0xd8) for (let i = 2; i + 9 < b.length;) { const m = b[i + 1]; if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; i += 2 + b.readUInt16BE(i + 2); }
  return [0, 0];
}

/** What is said, and what is done, for the newest question in `text`; `before` is all that was said in this chat. */
function answer(text, before) {
  const all = `${before}\n${text}`; const twice = () => { const m = [...all.matchAll(/What is (\d+) times (\d+)\?/g)].pop(); return m ? String(2 * m[1] * m[2]) : ''; }; const known = [
    [/What is (\d+) times (\d+)\?/g, (m) => String(m[1] * m[2])],
    [/Double that number, then add 1 to the number in the picture/g, () => `${twice() || 'Which number?'} and ${/\b4827\b/.test(all) ? '4828' : 'which picture?'}`],
    [/Double that number/g, () => twice() || 'Which number?'],
    [/Which number stands in (?:the|that) picture( when you add 1 to it)?\?/g, (m) => {
      const f = (all.match(/(?:\/|[A-Z]:\\)[^\n"'<>]*?\.(?:png|jpe?g)/g) || []).pop(); if (!f) return 'I see no picture.';
      const [w, h] = sizeOf(f); return { say: w === 1000 && h === 300 ? (m[1] ? '4828' : '4827') : `The picture is ${w} by ${h}.`, read: [f] };
    }],
    [/Create the file (.+?)\. Its whole content is this one word: (\w+)/g, (m) => ({ say: 'Written.', write: [[m[1], m[2]]] })],
    [/Read the file (.+?)\. Then offer to create the file (.+?) with the one word \w+, and wait for my ok/g, (m) => ({ say: `I have read it. I can create ${m[2]}. Shall I?`, read: [m[1]] })],
    [/In the file (.+?) the function six returns the wrong number/g, (m) => ({ say: 'Changed.', write: [[m[1], fs.readFileSync(m[1], 'utf8').replace('return 5', 'return 6')]] })],
    [/In the folder (.+?) is a small program of four files/g, (m) => {
      const f = (n) => path.join(m[1], n); const read = (n) => fs.readFileSync(f(n), 'utf8');
      return { say: 'The test passes now.', write: [[f('price.js'), read('price.js').replace('price + rate', 'price * rate')], [f('cart.js'), read('cart.js').replace('i = 1', 'i = 0')], [f('format.js'), `${read('format.js')}module.exports = { euro };\n`], [f('NOTES.md'), '- price.js: the tax is a part of the price\n- cart.js: the first thing counts as well\n- format.js: gives its function away\n']] };
    }],
    [/Write the numbers from 1 to (\d+) in words/g, (m) => ({ lines: Array.from({ length: Number(m[1]) }, (_, i) => words(i + 1)) })],
  ];
  // "ok" to what it offered last in this chat does that, and "ok" to nothing does nothing.
  const offer = /(?:^|\n)\s*ok\s*$/i.test(text) && [...all.matchAll(/offer to create the file (.+?) with the one word (\w+), and wait for my ok/g)].pop(); if (offer) return { say: 'Written.', write: [[offer[1], offer[2]]] };
  let best = null; for (const [re, fn] of known) for (const m of text.matchAll(re)) if (!best || m.index > best.m.index) best = { m, fn };
  const r = best ? best.fn(best.m) : 'This made-up program does not know that.'; return typeof r === 'string' ? { say: r } : r;
}

function main() {
  const a = process.argv.slice(2); const val = (n) => { const i = a.indexOf(n); return i >= 0 ? a[i + 1] : ''; };
  if (a.includes('--version') || a.includes('-v')) { console.log('2.9.99 (Claude Code)'); return; }
  const print = a.includes('-p') || a.includes('--print'); const talk = a.includes('--input-format');
  const old = val('--resume') || val('-r'); const id = old || val('--session-id') || crypto.randomUUID(); const root = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME || os.homedir(), '.claude'), 'projects');
  const find = () => { try { for (const d of fs.readdirSync(root)) if (fs.existsSync(path.join(root, d, `${id}.jsonl`))) return path.join(root, d, `${id}.jsonl`); } catch (_) { /* none yet */ } return path.join(root, process.cwd().replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`); };
  const file = find(); const past = []; if (old) { if (!fs.existsSync(file)) { console.error(`No conversation found with session ID: ${id}`); process.exitCode = 1; return; } for (const l of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) { const e = JSON.parse(l); past.push([e.type, typeof e.message.content === 'string' ? e.message.content : e.message.content.map((c) => c.text || '').join('')]); } }
  const keep = (type, text) => { past.push([type, text]); if (a.includes('--no-session-persistence')) return; fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, `${JSON.stringify({ type, uuid: crypto.randomUUID(), sessionId: id, cwd: process.cwd(), timestamp: new Date().toISOString(), message: { role: type, content: type === 'user' ? text : [{ type: 'text', text }] } })}\n`); };
  const before = () => past.map((p) => p[1]).join('\n'); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const out = (o) => process.stdout.write(`${JSON.stringify({ session_id: id, ...o })}\n`); const json = print && val('--output-format') === 'stream-json';
  const delta = (text) => (json ? out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } }) : process.stdout.write(text));

  const turn = async (text) => {
    let r; try { r = answer(text, before()); } catch (e) { r = { say: `That went wrong: ${e.message}` }; } keep('user', text);
    // As the real one: without tools (--tools '') it opens nothing, and with --max-turns 1 a tool takes the one step and nothing is said.
    const opens = [...(r.read || []).map((f) => [f]), ...(r.write || [])]; if (opens.length && a.includes('--tools') && !val('--tools')) r = { say: `I can't ${r.read ? 'open the image' : 'write the file'} with the tools available in this reply.` };
    if (json) { out({ type: 'system', subtype: 'init', cwd: process.cwd(), model: val('--model') || 'claude-haiku-5-5', tools: ['Read', 'Write', 'Edit', 'Bash'] }); out({ type: 'stream_event', event: { type: 'message_start', message: { model: val('--model') || 'claude-haiku-5-5' } } }); }
    for (const [f, content] of r.read || r.write ? opens : []) {
      const use = `toolu_${crypto.randomBytes(6).toString('hex')}`; if (json) out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: content === undefined ? 'Read' : 'Write', input: { file_path: f, content } }] } });
      await sleep(300); if (content !== undefined) fs.writeFileSync(f, content); if (json) out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: content === undefined ? 'a picture' : 'written' }] } });
    }
    if ((r.read || r.write) && val('--max-turns') === '1') { if (json) out({ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 2, errors: ['Reached maximum number of turns (1)'] }); else process.stdout.write('Error: Reached max turns (1)\n'); process.exitCode = 1; return; }
    let said = ''; for (const l of r.lines || [r.say]) { const t = r.lines ? `${l}\n` : l; said += t; delta(t); if (r.lines) await sleep(40); }
    keep('assistant', said.trim()); if (!json) { process.stdout.write('\n'); return; }
    out({ type: 'assistant', message: { role: 'assistant', model: val('--model') || 'claude-haiku-5-5', content: [{ type: 'text', text: said }] } }); out({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { input_tokens: 3, output_tokens: 2 } } });
    out({ type: 'result', subtype: 'success', is_error: false, result: said, usage: { input_tokens: 3, output_tokens: 2 } });
  };

  let line = Promise.resolve(); const next = (text) => { line = line.then(() => turn(text)); return line; };
  if (talk) {
    const rl = require('readline').createInterface({ input: process.stdin });
    rl.on('line', (l) => { let m; try { m = JSON.parse(l); } catch (_) { return; } if (m.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {} } }); return; } if (m.type !== 'user') return; const c = m.message.content; next(typeof c === 'string' ? c : c.map((p) => p.text || '').join('\n')); });
    rl.on('close', () => line.then(() => process.exit(0))); return;
  }
  if (print) { const p = val('-p') || val('--print'); if (p && !p.startsWith('--')) { next(p); return; } let t = ''; process.stdin.on('data', (d) => { t += d; }).on('end', () => next(t)); return; }

  // Its own screen in a terminal: at the first start in a folder the question whether it is trusted, as Claude Code 2.1.357 asks it:
  // "No, exit" is marked, so that Return alone ends the program, and an arrow down with Return says yes;
  // then what was said so far, a line to type in, Return sends, Control-C twice ends.
  const ask = () => process.stdout.write('\r\n> '); const open = () => { process.stdout.write(`\x1b[2J\x1b[HClaude Code, made up for a test. Return sends, Control-C twice ends. ${'It works in the folder that was open, and goes on with the chat that it is given. '.repeat(3)}\r\n${past.map(([w, t]) => `${w === 'user' ? '> ' : ''}${t}`).join('\r\n')}`); ask(); };
  const yes = path.join(root, '..', 'made-up-trust.json'); const trust = (() => { try { return JSON.parse(fs.readFileSync(yes, 'utf8')); } catch (_) { return {}; } })(); let asks = !trust[process.cwd()]; let early = '';
  // It starts slowly, as a real one after an update: what is typed meanwhile waits in the terminal and answers the question.
  if (asks) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4000);
  if (asks) process.stdout.write('\x1b[1GTrust\x1b[7Gthis\x1b[12Gfolder?\r\nFiles here can run code without asking.\r\n\u276f No, exit\r\n  Yes, I trust this folder\r\nenter to confirm \u00b7 esc to cancel\r\n'); else open();
  let typed = ''; let quits = 0; let pasted = false; // what is pasted may have lines: only a typed Return sends
  if (process.stdin.isTTY) process.stdin.setRawMode(true); // key by key, as the real one
  process.stdout.write('\x1b[?2004h');
  process.stdin.on('data', (d) => {
    if (asks) {
      early += String(d).replace(/\x1b\[(?:[IO]|[0-9;?]*[Rc])/g, ''); if (!/[\r\n]$/.test(early)) return; // without what a terminal answers by itself
      if (!/^\x1b[[O]B[\r\n]+$/.test(early)) { process.stdout.write(`\r\nClaude Code didn't start because this folder isn't trusted. Typed was ${JSON.stringify(early)}\r\n`); process.exit(1); }
      asks = false; trust[process.cwd()] = { typed: early }; fs.mkdirSync(path.dirname(yes), { recursive: true }); fs.writeFileSync(yes, JSON.stringify(trust)); open(); return;
    }
    for (const c of String(d).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').match(/\x1b\[20[01]~|[^]/gu) || []) {
      if (c.length > 4) pasted = c === '\x1b[200~'; else if (pasted) { typed += c; process.stdout.write(c === '\n' ? '\r\n' : c); } else if (c === '\x03') { quits += 1; if (quits > 1) process.exit(0); } else if (c === '\r' || c === '\n') { const t = typed.trim(); typed = ''; quits = 0; if (t) { process.stdout.write('\r\n'); next(t).then(ask); } } else if (c === '\x7f') typed = typed.slice(0, -1); else { typed += c; process.stdout.write(c); }
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

/** Lays it into a folder as the program `claude`. */
function put(dir) {
  const js = path.join(dir, 'made-up-claude.js'); fs.copyFileSync(__filename, js);
  if (process.platform === 'win32') fs.writeFileSync(path.join(dir, 'claude.cmd'), `@"${process.execPath}" "%~dp0made-up-claude.js" %*\r\n`);
  else fs.writeFileSync(path.join(dir, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(js)} "$@"\n`, { mode: 0o755 });
}

module.exports = { put, words, answer, sizeOf };
if (require.main === module) main();
