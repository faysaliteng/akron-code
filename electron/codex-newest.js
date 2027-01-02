'use strict';
// Which Codex runs: the newest one on this computer. A `codex` that was installed by hand once (npm, Homebrew)
// is often months old and knows only models that a plan no longer has, while OpenAI's extension for VS Code
// brings a Codex of its own and keeps it up to date (25 Dec 2026: 0.135 on the PATH, 0.180 in the extension).
// It is the same program with the same sign-in (~/.codex). SwoopDive chooses in the same way (cli-lines.js).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { compareVersions, parseVersion, execFileOffThread } = require('./runtimes');

const EDITORS = ['.vscode', '.vscode-insiders', '.cursor'];
const isFile = (f) => { try { return fs.statSync(f).isFile(); } catch (_) { return false; } };
const names = (d) => { try { return fs.readdirSync(d); } catch (_) { return []; } };

/** The Codex programs that OpenAI's extension brought, one for each installed copy of it. */
function editorCodexes({ home = os.homedir(), platform = process.platform } = {}) {
  const exe = platform === 'win32' ? 'codex.exe' : 'codex';
  return EDITORS.flatMap((e) => {
    const at = path.join(home, e, 'extensions');
    return names(at).filter((n) => /^openai\.chatgpt-/.test(n))
      .flatMap((n) => names(path.join(at, n, 'bin')).map((m) => path.join(at, n, 'bin', m, exe)));
  }).filter(isFile);
}

const asked = new Map(); // file, size and time -> promise of its version
/** What a program says of its version ('' when it does not run here). Asked once for each file as it is. */
function versionOf(file) {
  let key = '';
  try { const st = fs.statSync(file); key = `${file}|${st.size}|${st.mtimeMs}`; } catch (_) { return Promise.resolve(''); }
  if (asked.has(key)) return asked.get(key);
  const p = new Promise((resolve) => {
    const env = { ...process.env, NODE_NO_WARNINGS: '1', PATH: [path.dirname(file), process.env.PATH].filter(Boolean).join(path.delimiter) };
    try { execFileOffThread(file, ['--version'], { env, timeout: 8000, windowsHide: true }, (err, stdout) => resolve(err ? '' : parseVersion(stdout))); } catch (_) { resolve(''); }
  });
  asked.set(key, p);
  p.then((v) => { if (!v) asked.delete(key); }); // a program that did not answer is asked again next time
  return p;
}

/** `found` (from resolveCliBinary) or, when the extension's Codex is newer or the only one, that one. */
async function newestCodex(found, { home, platform, version = versionOf } = {}) {
  const others = editorCodexes({ home, platform }).filter((f) => f !== found.bin);
  if (!others.length) return found;
  let best = found;
  let bestV = found.source === 'missing' ? '' : (await version(found.bin)) || found.version || '';
  for (const bin of others) {
    const v = await version(bin);
    if (v && (!bestV || compareVersions(v, bestV) > 0)) { best = { ...found, bin, source: 'editor', version: v }; bestV = v; }
  }
  return best;
}

const helped = new Map(); // file, size and time -> promise of the words below
/**
 * What this Codex needs for its own screen in a terminal. Since 0.180 the screen talks to a background server, which only a whole
 * installation has: the one in an editor's extension ended with "this CLI has no complete local package … rerun the same command
 * with --no-daemon" (1 Jan 2027). So it always runs without that server, as before; a program that does not know the word is not given it.
 */
function screenArgs(file) {
  let key = '';
  try { const st = fs.statSync(file); key = `${file}|${st.size}|${st.mtimeMs}`; } catch (_) { return Promise.resolve([]); }
  if (helped.has(key)) return helped.get(key);
  const p = new Promise((resolve) => {
    const env = { ...process.env, NODE_NO_WARNINGS: '1', PATH: [path.dirname(file), process.env.PATH].filter(Boolean).join(path.delimiter) };
    try { execFileOffThread(file, ['resume', '--help'], { env, timeout: 8000, windowsHide: true }, (err, stdout) => resolve(err ? null : /(^|\s)--no-daemon\b/.test(String(stdout)) ? ['--no-daemon'] : [])); } catch (_) { resolve(null); }
  });
  helped.set(key, p.then((a) => { if (!a) helped.delete(key); return a || []; })); // no answer: asked again next time
  return helped.get(key);
}

module.exports = { newestCodex, editorCodexes, versionOf, screenArgs };
