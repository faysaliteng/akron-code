#!/usr/bin/env node
'use strict';
// A walk through the features of the parity list (docs/RUST-PARITY.md) in a running test build, with made-up data in a sealed
// home. Every call goes the way of the app: page, shell, back end and back. Each line it prints begins with the name of a
// feature, and scripts/tauri/seen.js counts a feature as seen when all of its checks passed.
//   node scripts/tauri/tour.js <program> [--only <words in the features' names, with commas>] [--show]
// Left out on a person's computer, because it would be heard, seen or asked there: sound, the phone link, the real clipboard.
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { execFileSync } = require('child_process');
const { launch, shown, sleep } = require('./drive');

const J = JSON.stringify;
const win = process.platform === 'win32'; const mac = process.platform === 'darwin';

/** The last "DO Tool {json}" in a text; the JSON ends where it is whole, whatever the chat adds behind it. */
function order(t, word = 'DO') {
  const i = t.lastIndexOf(`${word} `); const m = i < 0 ? null : /^[A-Z]+ (\w+) (?=\{)/.exec(t.slice(i)); if (!m) return null; const rest = t.slice(i + m[0].length);
  for (let e = rest.indexOf('}'); e >= 0; e = rest.indexOf('}', e + 1)) { try { JSON.parse(rest.slice(0, e + 1)); return { name: m[1], arguments: rest.slice(0, e + 1) }; } catch (_) { /* further */ } }
  return null;
}

/** An AI on this computer. "DO Write {...}" in the last message makes it use that tool; after the tool's answer it repeats it. */
function madeUpAi() {
  const asked = []; let slow = 0; let refuse = 0;
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      if (/\/models$/.test(req.url)) { res.setHeader('content-type', 'application/json'); res.end(J({ object: 'list', data: [{ id: 'made-up-1', object: 'model' }] })); return; }
      if (!/chat\/completions$/.test(req.url)) { res.statusCode = 404; res.end('{}'); return; }
      const q = JSON.parse(body || '{}'); asked.push(q);
      if (refuse > 0) { refuse -= 1; res.statusCode = 429; res.setHeader('content-type', 'application/json'); res.end(J({ error: { message: 'full', type: 'rate_limit' } })); return; }
      const text = (m) => (typeof m.content === 'string' ? m.content : (m.content || []).map((p) => p.text || '').join('\n'));
      const last = q.messages[q.messages.length - 1]; let call = null; let words = `The made-up AI heard ${q.messages.length} messages.`;
      const offers = (m) => m && (q.tools || []).some((t) => t.function.name === m.name); const own = q.messages.filter((m) => m.role === 'user' && /\bTHEN \w+ \{/.test(text(m))).pop(); const next = own && order(text(own), 'THEN');
      if (last.role === 'tool' && offers(next) && !q.messages.slice(q.messages.indexOf(own)).some((m) => (m.tool_calls || []).some((c) => c.function.name === next.name))) call = next; // "DO one {...} THEN other {...}"
      else if (last.role === 'tool') words = `The tool said: ${text(last).slice(0, 300)}`;
      else { const m = order(text(last)); if (m && (q.tools || []).some((t) => t.function.name === m.name)) call = m; else if (/LINK http/.test(text(last))) words = `Here is [the made-up page](${/LINK (http\S+)/.exec(text(last))[1]}) for you.`; else if (/tomatoes/.test(text(last))) words = 'Tomatoes need six hours of sun.'; else if (/"findings":\[/.test(J(q.messages).replace(/\\/g, ''))) words = '{"summary":"One number changed.","findings":[]}'; }
      const base = { id: 'x', created: 1, model: 'made-up-1' }; const usage = { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 };
      const message = call ? { role: 'assistant', content: null, tool_calls: [{ index: 0, id: `c${asked.length}`, type: 'function', function: call }] } : { role: 'assistant', content: words };
      const why = call ? 'tool_calls' : 'stop';
      if (!q.stream) { res.setHeader('content-type', 'application/json'); res.end(J({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: why }], usage })); return; }
      res.setHeader('content-type', 'text/event-stream'); const put = (delta, end = null) => res.write(`data: ${J({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: end }], ...(end ? { usage } : {}) })}\n\n`);
      if (call) put(message); else for (const w of words.split(/(?<= )/)) { put({ content: w }); if (slow) await sleep(slow); if (res.destroyed) return; }
      put({}, why); res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${server.address().port}/v1`, asked, set slow(v) { slow = v; }, set refuse(v) { refuse = v; }, close: () => { server.closeAllConnections(); server.close(); } })));
}

/** A command line agent: a program called opencode, with the events that OpenCode 2.4.4 prints (test/opencode-chat.test.js). */
function madeUpAgent(dir) {
  const code = `const a = process.argv.slice(2); if (a.includes('--version')) { console.log('2.4.4'); process.exit(0); } if (a[0] === 'models') { console.log('opencode/made-up-free'); process.exit(0); }
const say = (type, part) => console.log(JSON.stringify({ type, timestamp: 1, sessionID: 'ses_madeup', part: { sessionID: 'ses_madeup', messageID: 'msg_1', ...part } }));
say('step_start', { id: 'p1', type: 'step-start' }); say('text', { id: 'p2', type: 'text', text: 'The made-up agent answers from ' + process.cwd().split(/[\\\\/]/).pop() + '.', time: { start: 1, end: 1 } }); say('step_finish', { id: 'p3', type: 'step-finish', reason: 'stop', cost: 0, tokens: { input: 5, output: 6, reasoning: 0, cache: { read: 0, write: 0 } } });`;
  if (win) { fs.writeFileSync(path.join(dir, 'opencode.js'), code); fs.writeFileSync(path.join(dir, 'opencode.cmd'), `@"${process.execPath}" "%~dp0opencode.js" %*\r\n`); } else fs.writeFileSync(path.join(dir, 'opencode'), `#!${process.execPath}\n${code}`, { mode: 0o755 });
}

/** A server of the Model Context Protocol, as a program that talks over its input and output. */
const MCP = `const rl = require('readline').createInterface({ input: process.stdin }); const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
rl.on('line', (l) => { let m; try { m = JSON.parse(l); } catch (_) { return; } if (m.id === undefined) return;
  if (m.method === 'initialize') say(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'made-up', version: '1' } });
  else if (m.method === 'tools/list') say(m.id, { tools: [{ name: 'add', description: 'adds', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } } } }] });
  else if (m.method === 'tools/call') say(m.id, { content: [{ type: 'text', text: 'sum ' + (m.params.arguments.a + m.params.arguments.b) }] });
  else if (m.method === 'resources/list') say(m.id, { resources: [{ uri: 'made://up', name: 'made up' }] });
  else if (m.method === 'resources/read') say(m.id, { contents: [{ uri: 'made://up', text: 'a made-up text' }] });
  else say(m.id, {}); });`;

async function tour(bin, { only = '', show = false, atoms = false, clis = null } = {}) {
  const ai = await madeUpAi(); const relay = await require('./made-up-relay').madeUpRelay(); const host = atoms ? await require('./made-up-git').madeUpGit() : null; let bad = 0; let good = 0;
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-drive-'))); const tools = path.join(home, 'made-up-tools'); fs.mkdirSync(tools); if (clis) { for (const c of clis.filter((e) => e.bin)) require('./tour-clis').wrapped(tools, c); if (clis.some((e) => e.madeUp)) require('./made-up-claude').put(tools); } else madeUpAgent(tools);
  const PATH = `${tools}${path.delimiter}${win ? process.env.PATH || process.env.Path : '/usr/bin:/bin:/usr/sbin:/sbin'}`;
  // What the Electron version left in the store of its browser pane: somebody was signed in to the page that this walk serves.
  const old = require('../../test/helpers/old-cookies'); try { old.store(path.join(home, 'userdata'), 'autobot', [{ host: '127.0.0.1', name: 'login', ...(win ? { plain: 'alice' } : { sealed: old.sealed('127.0.0.1', 'alice') }), secure: false }]); } catch (e) { console.log(`     no made-up cookies: ${e.message}`); }
  const app = await launch({ bin, home, unseen: !show && process.platform !== 'linux', env: { PATH, AKRON_SITE_URL: relay.site, AKRON_ACCOUNT_API: relay.site, AKRON_CRASH_URL: `${relay.site}/api/crash`, ...(host ? { NODE_EXTRA_CA_CERTS: host.cert, AKRON_SLACK_API_BASE: `${relay.site}/slack` } : {}), ...(process.env.AKRON_CLI_LOG ? { AKRON_CLI_LOG: process.env.AKRON_CLI_LOG } : {}), ...(show ? { AKRON_DRIVE_HOLD: '1' } : {}), ...(process.env.GITHUB_ACTIONS ? { AKRON_DRIVE_SINGLE: '1' } : {}) }, onLog: process.env.AKRON_LOG ? (t) => process.stderr.write(t) : null });
  const P = path.join(app.home, 'my-project'); const at = (...x) => path.join(P, ...x);
  const put = (f, t) => { fs.mkdirSync(path.dirname(at(f)), { recursive: true }); fs.writeFileSync(at(f), t); };
  const git = (args, cwd = P) => execFileSync('git', ['-c', 'user.name=Alice', '-c', 'user.email=alice@example.test', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(app.home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' } });
  /** Calls window.autobot in the page; `A` is it. */
  const call = async (js, o = {}) => { const r = await app.page(`(async () => { const A = window.autobot; const v = await (${js}); return v === undefined ? null : v; })()`, { ms: 30000, ...o }); return r; };
  /** The same, and the answer has to say that it worked. */
  const fine = async (js, o) => { const r = await call(js, o); assert.ok(r && r.ok !== false && !r.error, `${js.slice(0, 80)}: ${J(r).slice(0, 300)}`); return r; };
  const until = async (fn, what, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`not in ${ms} ms: ${what}`); await sleep(100); } };
  const asked = async (op) => (await app.held()).filter((h) => h.op === op);
  const yes = async (fn, response = 1) => { await app.answer('dialog.message', { response, checkboxChecked: false }); try { return await fn(); } finally { await app.answer('dialog.message', { response: 0, checkboxChecked: false }); } };
  const box = "document.querySelector('textarea[aria-label=Message]')";
  const loaded = () => app.until(box, { ms: 30000 });
  const refused = []; // each time the box of the chat did not take what was typed, and why
  const write = async (text) => { await loaded(); for (let i = 0; ; i++) { try { await app.page(`(() => { const b = ${box}; b.focus(); return __t.type(b, ${J(text)}); })()`); break; } catch (e) { if (!/typing refused/.test(String(e && e.message))) throw e; refused.push(`${text}, try ${i + 1}: ${String(e.message).slice(0, 900)}`); if (i > 9) throw e; await new Promise((go) => setTimeout(go, 300)); } } /* the box is there and still being filled by the app: nothing was written, so it is tried again for three seconds, as a person would click once more */ };
  const send = async (text) => { await write(text); await app.page(`__t.key(${box}, 'Enter'); true`); };
  const reads = (text, ms = 40000) => app.until(`document.body.innerText.includes(${J(text)})`, { ms, what: `"${text}" on the page` });
  /** Sends a message and waits for a new answer that holds these words. */
  const answers = async (text, words, ms = 40000) => { const n = `document.body.innerText.split(${J(words)}).length`; await loaded(); const was = await app.page(n); await send(text); await app.until(`${n} > ${was}`, { ms, what: `a new "${words}" on the page` }); };
  const op = (name, a) => app.node(`return require('./channel').host(${J(name)}, { w: electron.BrowserWindow.getAllWindows()[0]._label, label: electron.BrowserWindow.getAllWindows()[0]._label, ...${J(a)} })`);
  const x = { answers, op, refused, app, ai, P, at, put, git, call, fine, until, asked, yes, box, loaded, write, send, reads, show, relay, home, host };

  fs.mkdirSync(P, { recursive: true }); fs.writeFileSync(path.join(app.home, '.gitconfig'), '[user]\n\tname = Alice\n\temail = alice@example.test\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n[core]\n\tautocrlf = false\n');
  put('hello.js', 'const a = 1;\nfunction six() { return 6; }\nmodule.exports = { six };\n'); put('src/other.js', 'module.exports = 2; // marmalade\n'); put('README.md', '# My project\n'); put('package.json', '{ "name": "my-project", "scripts": { "test": "node --test" } }\n');
  git(['init', '-q', '-b', 'main']); git(['add', '.']); git(['commit', '-qm', 'first']);
  try {
    await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 30000 });
    await app.choose({ baseURL: ai.url, apiKey: 'none', model: 'made-up-1', routingMode: 'direct' }); await loaded();
    for (const [feature, checks] of clis ? require('./tour-clis')(clis)(x) : atoms ? [...require('./tour-atoms')(x), ...require('./tour-hosts')(x), ...require('./tour-yes')(x), ...require('./tour-late')(x)] : require('./tour-stops')(x)) {
      if (only && !only.toLowerCase().split(',').some((o) => feature.toLowerCase().includes(o))) continue;
      for (const [name, fn] of checks) {
        const t = Date.now();
        try { const note = await fn(); good += 1; console.log(`ok   ${feature}: ${name} (${Date.now() - t} ms)${note ? ` ${String(typeof note === 'string' ? note : J(note)).slice(0, process.env.AKRON_CLI_STAGES ? 6000 : 200)}` : ''}`); } catch (e) { bad += 1; if (process.env.AKRON_LOOK) console.log(`     the page shows: ${await app.page('document.documentElement.lang + " " + document.body.innerText.slice(-600)').catch((x) => x.message)}`); console.log(`FAIL ${feature}: ${name} (${Date.now() - t} ms) ${String((e && e.message) || e).split('\n').slice(0, 3).join(' | ').slice(0, 700)}`); }
      }
    }
  } finally { if (bad && process.env.AKRON_TAIL) console.log(app.log().slice(-4000)); await app.quit(); ai.close(); relay.close(); if (host) host.close(); }
  console.log(`     the box of the chat refused typing ${refused.length} times${refused.length ? `: ${refused.join(' || ').slice(0, 4000)}` : ''}`);
  console.log(`${good} of ${good + bad}`); return bad === 0;
}
module.exports = { tour, madeUpAi, MCP, J, win, mac };
if (require.main === module) {
  const a = process.argv.slice(2); const i = a.indexOf('--only');
  tour(path.resolve(a[0]), { show: shown(), only: i >= 0 ? a[i + 1] : '', atoms: a.includes('--atoms'), clis: a.includes('--clis') ? JSON.parse(a[a.indexOf('--clis') + 1]) : null }).then((ok) => process.exit(ok ? 0 : 1), (e) => { console.error(e.message.slice(0, 3000)); process.exit(1); });
}
