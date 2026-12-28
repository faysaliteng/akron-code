'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Nothing is fetched before a job needs it (electron/parts.js). On 26 Dec 2026 the finished app fetched Node (29 MB) eight
// seconds after its start, on the sign-in screen: its own look at which agent CLIs are there ran `codex login status`, and
// codex is a script for Node. Here the app's real start-up runs on a computer without Git, Python and Node, with an empty
// parts folder and a server on 127.0.0.1 that counts.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const CLIS = ['claude', 'codex', 'gemini', 'kimi', 'copilot', 'cursor-agent', 'opencode', 'grok', 'agy'];
const SECONDS = 14;

for (const version of ['Electron', 'Rust']) test(`the start of the app fetches no part, whatever is installed and signed in; the first job does (${version} version)`, { skip: process.platform === 'win32' ? 'the CLIs here are shell scripts' : false, timeout: 120000 }, async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-start-')));
  const home = path.join(root, 'home');
  const data = path.join(home, '.autobot');
  const write = (f, v, mode) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v), { mode }); };
  for (const c of CLIS) write(path.join(root, 'clis', c), '#!/usr/bin/env node\nprocess.exit(0);\n', 0o755);
  // Somebody who has used the app: signed in with Codex, a repository as the last folder, a plugin and a language server of their own.
  const project = path.join(home, 'project');
  write(path.join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const account = (provider, name) => ({ id: `${provider}:${name}`, provider, account: name, label: name, source: 'cli', needsSignIn: false });
  write(path.join(data, 'provider-oauth.json'), { version: 1, accounts: [account('chatgpt', 'codex-cli'), account('kimi', 'kimi-cli'), account('opencode', 'opencode-cli'), account('cursor', 'cursor-cli')], active: { chatgpt: 'codex-cli' } });
  write(path.join(data, 'settings.json'), { provider: { oauthProvider: 'chatgpt:codex-cli', transport: 'cli', cliMode: true, model: 'gpt-5' } });
  write(path.join(data, 'warm-hint.json'), { kind: 'chatgpt', model: 'gpt-5', reasoningLevel: '', cwd: project, permissions: 'auto' });
  const plugin = path.join(data, 'plugins', 'git', 'mine');
  write(path.join(plugin, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  write(path.join(data, 'plugins.json'), { gitSources: { mine: { id: 'mine', dir: plugin, branch: 'main', commitSha: '0'.repeat(40) } } });
  write(path.join(data, 'lsp-servers', 'node_modules', '.bin', 'pyright-langserver'), '#!/usr/bin/env node\n', 0o755);
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));

  // The part for Node: it writes down what it is asked to run.
  write(path.join(root, 'part', 'bin', 'node'), `#!/bin/sh\necho "$*" >> '${root}/ran'\n`, 0o755);
  const body = zlib.zstdCompressSync(execFileSync('tar', ['-cf', '-', '-C', path.join(root, 'part'), '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } }));
  const entry = (id) => ({ [`${process.platform}-${process.arch}`]: { version: '1', file: `${id}.tar.zst`, size: body.length, sha256: crypto.createHash('sha256').update(body).digest('hex'), unpacked: 1 } });
  write(path.join(root, 'list.json'), { base: 'https://github.com/nobody/nothing/releases/download/none/', parts: Object.fromEntries(['git', 'python', 'node', 'ffmpeg', 'lsp-python', 'lsp-typescript'].map((id) => [id, entry(id)])) });

  const asked = [];
  const server = http.createServer((req, res) => { asked.push(req.url); res.writeHead(200, { 'content-length': body.length }).end(body); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());

  const child = spawn(process.execPath, [path.join(__dirname, 'helpers', 'start-app.js'), String(SECONDS), `http://127.0.0.1:${server.address().port}/`], {
    cwd: project, stdio: ['ignore', 'pipe', 'pipe'], detached: true, // a group of its own, see below
    env: { ...process.env, AKRON_START_TAURI: version === 'Rust' ? '1' : '', AKRON_PARTS_LIST: path.join(root, 'list.json'), HOME: home, AUTOBOT_HOME: data, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), CODEX_HOME: path.join(home, '.codex'), XDG_CONFIG_HOME: path.join(home, '.config'), AKRON_START_ROOT: root },
  });
  const said = []; let err = ''; let atStart = null; let rows = []; let rest = '';
  child.stderr.on('data', (d) => { err += d; });
  child.stdout.on('data', (d) => {
    const lines = (rest + d).split('\n'); rest = lines.pop();
    for (const l of lines) { let m; try { m = JSON.parse(l); } catch (_) { continue; } if (!m || !m.what) continue; said.push(m); if (m.what === 'start over') { atStart = asked.slice(); rows = JSON.parse(fs.readFileSync(path.join(data, 'provider-oauth.json'), 'utf8')).accounts; } }
  });
  await new Promise((r) => child.on('close', r));
  // The app was cut off, not quit: what it had started, such as a copy of its own parts, would go on writing into the folder that is taken away now.
  try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {} // nothing left of it

  const started = said.find((m) => m.what === 'started');
  assert.ok(started && started.more[0] > 300, `the start-up ran: ${err.slice(-2000)}`);
  // A Mac's /usr/bin/git and python3 only offer to install the real ones; on Linux they are the real ones.
  const there = (c) => process.platform === 'linux' && ['/usr/bin', '/bin', '/usr/sbin', '/sbin'].some((d) => fs.existsSync(path.join(d, c)));
  assert.deepEqual(started.more[1], [['git', 'git'], ['python', 'python3'], ['node', 'node']].filter(([, c]) => !there(c)).map(([id]) => id), 'what this computer has not');
  assert.ok(atStart, `the start-up went on to its end: ${err.slice(-2000)}`);
  const looked = [...new Set(said.filter((m) => m.what === 'cli').map((m) => m.more[0]))];
  assert.deepEqual(atStart, [], `asked for at the start, with nobody at work; CLIs started: ${looked.join(', ')}`);
  assert.deepEqual(rows.filter((a) => a.needsSignIn).map((a) => a.id), [], 'a CLI that cannot answer without Node is not taken for signed out');
  assert.deepEqual(asked, ['/node.tar.zst'], 'the same process asks once something needs Node, and only for that');
  assert.deepEqual(said.find((m) => m.what === 'needed').more, [true, '']);
  // Told by what the app starts, not by the made-up Node: a Node that this computer has in another folder may be found first.
  const asks = said.findIndex((m) => m.what === 'asks'); const cli = (l) => l.filter((m) => m.what === 'cli').map((m) => [m.more[0], ...m.more[1]].join(' ')); const after = cli(said.slice(asks));
  assert.ok(asks > 0 && !cli(said.slice(0, asks)).includes('codex login status'), 'nobody is asked who is signed in while Node is missing');
  assert.ok(after.includes('codex login status'), `with Node here, who is signed in is looked up; started: ${after.join(', ')}`);
});
