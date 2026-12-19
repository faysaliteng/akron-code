'use strict';
// "Start the dev server in the background and tell me the URL": an agent often
// starts it with its own CLI's background shell, which dies when that CLI exits
// at the end of the turn. The user then opens a URL that answers nothing. At the
// end of a turn, if the answer gives a local URL in this project and nothing
// answers there, Akron starts the project's own server on that port with
// akron-bg, which outlives the turn and the CLI, and says so.

const fs = require('fs');
const path = require('path');
const net = require('net');
const { execFile } = require('child_process');

const SCRIPT_ORDER = ['dev', 'start', 'serve', 'preview'];

/** Local URLs an answer promises, newest last, ports only. */
function promisedPorts(text) {
  const out = [];
  const re = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5})\b/g;
  let m;
  while ((m = re.exec(String(text || '')))) { const p = Number(m[1]); if (p > 0 && p < 65536 && !out.includes(p)) out.push(p); }
  return out;
}

function listening(port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    const done = (v) => { try { s.destroy(); } catch (_) {} resolve(v); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

function projectScript(cwd) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    for (const n of SCRIPT_ORDER) if (pkg.scripts && typeof pkg.scripts[n] === 'string' && pkg.scripts[n].trim()) return n;
  } catch (_) {}
  return '';
}

function slug(s) { return String(s || 'app').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'app'; }

/**
 * Called when a turn ends. Returns what it did (for a notice), or null.
 * `runBg(args, opts)` runs akron-bg (injected for tests).
 */
async function ensurePromisedServer({ cwd, text, runBg = null, isListening = listening } = {}) {
  try {
    if (!cwd || !text) return null;
    const ports = promisedPorts(text);
    if (!ports.length) return null;
    const port = ports[ports.length - 1];
    if (await isListening(port)) return null; // it is up: nothing to do
    const script = projectScript(cwd);
    if (!script) return null; // not something Akron knows how to start
    const name = slug(path.basename(cwd)) + '-' + port;
    const bg = runBg || ((args, o) => new Promise((resolve) => {
      const bgr = require('./bg-runner');
      const helper = bgr.ensureHelper();
      // The helper's state folder follows Akron's own home (a test's temporary one too): 3 Dec, the
      // keep-server test wrote its server logs into the real ~/.autobot/bg.
      execFile(helper, args, { cwd: o.cwd, env: { ...process.env, PORT: String(port), AKRON_BG_DIR: bgr.stateDir() }, timeout: 30000 }, (err, stdout) => resolve({ ok: !err, out: String(stdout || '') }));
    }));
    const r = await bg(['start', name, '--', 'npm', 'run', script], { cwd, port });
    if (!r || !r.ok) return { started: false, port, script };
    for (let i = 0; i < 30; i++) {
      if (await isListening(port)) return { started: true, port, script, name, url: `http://localhost:${port}` };
      await new Promise((res) => setTimeout(res, 500));
    }
    return { started: true, port, script, name, url: `http://localhost:${port}`, slow: true };
  } catch (_) {
    return null;
  }
}

/** The text of the last assistant message of a finished turn. */
function finalText(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i];
    if (m && m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) return m.content;
  }
  return '';
}

// Starting the project's own npm script is a shell command the agent did not run: only in a mode where the
// agent's shell already runs without asking (Auto, Bypass). In Plan, Ask, Accept-edits or read-only, or when
// the caller says the folder is not trusted (a cloned repo whose hooks/MCP still wait for approval), a reply
// that merely quotes a localhost URL must never start the repo's scripts. No mode given means not allowed.
const SHELL_FREE_MODES = new Set(['auto', 'bypass', 'bypassPermissions']);
function mayStartServer({ mode, trusted } = {}) {
  if (trusted === false) return false;
  return SHELL_FREE_MODES.has(String(mode || ''));
}

/** Fire-and-forget hook for main.js: never throws, never delays the turn. */
function afterTurn({ cwd, messages, send, mode, trusted, ensure = ensurePromisedServer } = {}) {
  if (!mayStartServer({ mode, trusted })) return;
  Promise.resolve().then(() => ensure({ cwd, text: finalText(messages) })).then((r) => {
    if (r && r.started && typeof send === 'function') {
      send({ type: 'notice', text: `The server from this answer had stopped when the turn ended, so Akron restarted it on ${r.url} (\`akron-bg logs ${r.name}\`).` });
    }
  }).catch(() => {});
}

module.exports = { promisedPorts, ensurePromisedServer, finalText, afterTurn, listening, mayStartServer };
