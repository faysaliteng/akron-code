'use strict';
// Owner, 2 Dec 2026 (the Windows app, 1.7.25): building a website stopped with "spawn ENAMETOOLONG".
// Windows caps a whole command line at 32,767 characters (8,191 through a .cmd shim), and Akron
// passed each CLI its instructions and the task as arguments: a team worker's prompt with the plan,
// or a long chat, passes that easily. Linux caps one argument at 128 KB; macOS the whole line at 1 MB.
//
// When the line would not fit, the long text moves off the command line, in the way each official
// CLI documents:
//   Claude   instructions → --system-prompt-file / --append-system-prompt-file; the prompt → stdin
//   Codex    the prompt → stdin ("-")
//   Grok     the prompt → --prompt-file
//   Gemini   the prompt → stdin (its -p text is appended to stdin)
//   OpenCode the prompt → stdin (`opencode run` with no message reads stdin)
//   others   (Kimi, Copilot, Antigravity, Cursor, Z Code) the prompt → a temp file the agent is told
//            to read, with that folder added to the agent's allowed folders where the CLI has --add-dir
// The temp files are removed when the process ends (and any left by a crash after a day).

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const WIN_SAFE = 30000;       // CreateProcess allows 32,767; room for the program path and quoting
const WIN_CMD_SAFE = 7500;    // cmd.exe allows 8,191
const LINUX_ARG_SAFE = 120 * 1024; // MAX_ARG_STRLEN is 128 KB per argument
const TOTAL_SAFE = 400 * 1024;     // macOS ARG_MAX is 1 MB with the environment

/** Characters CreateProcess sees for this program and these arguments (libuv quoting, worst case). */
function winLineLength(bin, args) {
  let n = String(bin || '').length + 3;
  for (const a of args) {
    const s = String(a);
    n += s.length + 3 + (s.match(/["\\]/g) || []).length;
  }
  return n;
}

function fits(bin, args, platform = process.platform) {
  if (platform === 'win32') {
    const limit = /\.(cmd|bat)$/i.test(String(bin || '')) ? WIN_CMD_SAFE : WIN_SAFE;
    return winLineLength(bin, args) <= limit;
  }
  let total = 0;
  for (const a of args) {
    const b = Buffer.byteLength(String(a));
    if (platform === 'linux' && b > LINUX_ARG_SAFE) return false;
    total += b + 1;
  }
  return total <= TOTAL_SAFE;
}

function promptDir() { return path.join(os.tmpdir(), 'akron-cli-prompts'); }

let swept = false;
function sweepOld(dir) {
  if (swept) return;
  swept = true;
  try {
    const cutoff = Date.now() - 24 * 3600 * 1000;
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch (_) {}
    }
  } catch (_) {}
}

function writeTemp(text, label, files, dir = promptDir()) {
  fs.mkdirSync(dir, { recursive: true });
  sweepOld(dir);
  const p = path.join(dir, `${label}-${process.pid}-${crypto.randomBytes(6).toString('hex')}.md`);
  fs.writeFileSync(p, String(text), { mode: 0o600 });
  files.push(p);
  return p;
}

function pointerPrompt(file) {
  return `Your full instructions are in the file ${file} (too long for the command line). Read that whole file first, then do exactly what it says. Do not mention this file.`;
}

/**
 * Make a CLI's arguments fit the command line.
 * @returns {{ args: string[], stdin: string, files: string[], moved: string[], cleanup: () => void }}
 */
function fitCliArgs({ kind, bin, args, platform = process.platform, dir } = {}) {
  let a = Array.isArray(args) ? args.slice() : [];
  const files = [];
  const moved = [];
  let stdin = '';
  const done = () => ({
    args: a,
    stdin,
    files,
    moved,
    cleanup: () => { for (const f of files) { try { fs.unlinkSync(f); } catch (_) {} } },
  });
  if (fits(bin, a, platform)) return done();
  const k = String(kind || '').toLowerCase();

  if (k === 'claude') {
    // The prompt first (stdin, no file), then the instructions (a file) if still too long.
    if (a[0] === '-p' && typeof a[1] === 'string' && !a[1].startsWith('--')) {
      stdin = a[1];
      a = ['-p', ...a.slice(2)];
      moved.push('prompt→stdin');
    }
    if (!fits(bin, a, platform)) {
      for (const flag of ['--system-prompt', '--append-system-prompt']) {
        const i = a.indexOf(flag);
        if (i >= 0 && typeof a[i + 1] === 'string') {
          const f = writeTemp(a[i + 1], 'claude-instructions', files, dir);
          a.splice(i, 2, `${flag}-file`, f);
          moved.push(`${flag.slice(2)}→file`);
        }
      }
    }
    return done();
  }

  if (k === 'chatgpt' || k === 'codex') {
    // `codex exec [OPTIONS] [PROMPT]`: the prompt is the last argument; "-" reads it from stdin.
    const last = a.length - 1;
    if (a[0] === 'exec' && last > 0 && typeof a[last] === 'string') {
      stdin = a[last];
      a[last] = '-';
      moved.push('prompt→stdin');
    }
    return done();
  }

  // Where the prompt is: `-p <prompt>` for most, after `--` for Cursor.
  // (Cursor's -p is a flag, "print"; its prompt comes after `--`.)
  let pi = -1;
  const dd = a.indexOf('--');
  if (dd >= 0 && dd === a.length - 2) pi = dd + 1;
  else if (a[0] === '-p' && typeof a[1] === 'string' && !a[1].startsWith('--')) pi = 1;
  if (pi < 0) return done();
  const text = a[pi];

  if (k === 'opencode') {
    // `opencode run` with no message reads it from stdin (item 64). A pointer file outside the
    // project would need OpenCode's external-folder permission, which a headless run refuses.
    stdin = text;
    a.splice(pi - 1, 2);
    moved.push('prompt→stdin');
    return done();
  }

  if (k === 'grok') {
    // `--prompt-file` is its own single-turn mode and cannot be combined with -p.
    const f = writeTemp(text, 'grok-prompt', files, dir);
    a = ['--prompt-file', f, ...a.slice(2)];
    moved.push('prompt→--prompt-file');
    return done();
  }

  if (k === 'gemini' || (k === 'antigravity' && /^gemini/i.test(path.basename(String(bin || ''))))) {
    stdin = text;
    a[pi] = 'Do what the instructions above say.';
    moved.push('prompt→stdin');
    return done();
  }

  const f = writeTemp(text, `${k || 'cli'}-prompt`, files, dir);
  a[pi] = pointerPrompt(f);
  if (k === 'kimi' || k === 'moonshot' || k === 'kimi-code' || k === 'copilot' || k === 'agy' || k === 'antigravity') {
    a.push('--add-dir', path.dirname(f));
  }
  moved.push('prompt→file');
  return done();
}

module.exports = { fitCliArgs, fits, winLineLength, pointerPrompt, WIN_SAFE, WIN_CMD_SAFE, LINUX_ARG_SAFE, TOTAL_SAFE };
