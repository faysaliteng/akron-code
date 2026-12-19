'use strict';
// Terminal Cmd-K (Cursor parity): plain English in → one shell command out, for the terminal's
// shell and OS. One cheap call through the helper lane ('terminal-command': the account's small
// fast model first). The command is only shown and, on Enter, typed into the terminal: it is never
// run from here. Context sent: the instruction, the shell, the OS, the folder, and the last
// command with the end of its output (capped, credential-looking lines removed).

const MAX_INSTRUCTION = 1000;
const MAX_OUTPUT = 3000;

/** 'powershell' | 'cmd' | 'fish' | 'nu' | 'posix' from a shell path or name. */
function shellFamily(shell) {
  const b = String(shell || '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
  if (b === 'pwsh' || b === 'powershell') return 'powershell';
  if (b === 'cmd') return 'cmd';
  if (b === 'fish') return 'fish';
  if (b === 'nu') return 'nu';
  return 'posix';
}

function osName(platform) {
  return platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : String(platform || 'unknown');
}

// Lines that look like credentials never leave this computer with the context: key and password
// words (DB_PASS=, --password, mysql -p<secret>), auth headers and the known token shapes. What is
// left is also run through the diff redactor (scm.redactSecrets) for values inside other lines.
const SECRET_LINE = new RegExp([
  'api[_-]?key', 'secret', 'token', 'passw(or)?d', 'passwd', 'passphrase', '\\bpass\\s*[=:]\\s*\\S', '[A-Za-z0-9]_PASS\\b', '\\bpwd\\s*[=:]', 'credential',
  'authorization', 'x-api-key', 'bearer\\s+[a-z0-9._~+/-]{8,}', 'private[_-]?key', 'mysql\\b.*\\s-p\\S',
  'sk-[a-z0-9_-]{16,}', 'gh[pousr]_[a-z0-9]{20,}', 'github_pat_', 'glpat-', 'xox[abposr]-', 'npm_[a-z0-9]{30,}', 'AKIA[0-9A-Z]{16}', 'AIza[0-9A-Za-z_-]{30,}',
  'eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.', '-----BEGIN [A-Z ]*PRIVATE KEY', '://[^/\\s:@]+:[^/\\s@]+@',
].join('|'), 'i');
const looksSecret = (line) => SECRET_LINE.test(String(line || ''));
function redact(text) {
  try { return require('./scm').redactSecrets(text); } catch (_) { return text; }
}
function scrubOutput(text, max = MAX_OUTPUT) {
  const lines = String(text || '').replace(/\r/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n').filter((l) => !looksSecret(l));
  let out = redact(lines.join('\n')).trim();
  if (out.length > max) out = '…' + out.slice(out.length - max);
  return out;
}

/** The system and user messages for one request. */
function buildMessages({ instruction, shell, platform, cwd, envLabel, lastCommand, recentOutput } = {}) {
  const fam = shellFamily(shell);
  const shellName = String(shell || '').split(/[\\/]/).pop() || (fam === 'posix' ? 'sh' : fam);
  const where = envLabel ? `${envLabel} (Linux)` : osName(platform);
  const system = [
    'You turn a request written in plain English into ONE shell command.',
    `Shell: ${shellName} (${fam === 'posix' ? 'POSIX sh/bash/zsh syntax' : fam === 'powershell' ? 'PowerShell syntax' : fam === 'cmd' ? 'Windows cmd.exe syntax' : fam + ' syntax'}). OS: ${where}.`,
    'Reply with the command only: a single line, no markdown, no backticks, no explanation, no leading "$" or prompt.',
    'Chain steps on that one line when needed. Prefer safe, common tools that exist on this OS by default. Never add sudo unless the request asks for it.',
    'If the request cannot be done with a shell command, reply with a single line starting with "# " that says why.',
  ].join('\n');
  const parts = [];
  if (cwd) parts.push(`Current folder: ${cwd}`);
  if (lastCommand && (lastCommand.commandLine || lastCommand.command)) {
    const code = typeof lastCommand.exitCode === 'number' ? ` (exit code ${lastCommand.exitCode})` : '';
    const line = String(lastCommand.commandLine || lastCommand.command).replace(/[\r\n]+/g, ' ').slice(0, 500);
    // A command line that carries a credential (export OPENAI_API_KEY=…, curl -H "Authorization: …") is not sent.
    parts.push(`Last command: ${looksSecret(line) ? '(hidden: it looks like it holds a credential)' : redact(line)}${code}`);
    const out = scrubOutput(lastCommand.output);
    if (out) parts.push(`Its output (end):\n${out}`);
  } else if (recentOutput) {
    const out = scrubOutput(recentOutput);
    if (out) parts.push(`Recent terminal output (end):\n${out}`);
  }
  parts.push(`Request: ${String(instruction || '').trim().slice(0, MAX_INSTRUCTION)}`);
  return [{ role: 'system', content: system }, { role: 'user', content: parts.join('\n\n') }];
}

/** The model's reply as one command line ('' when there is none). */
function cleanCommand(raw, shell) {
  // Control characters never reach the terminal: ^O, ^C, ESC sequences (a bracketed-paste end marker)
  // and the like could run or change the line when it is typed at the prompt. Tabs become spaces.
  let s = String(raw || '').replace(/\r/g, '').replace(/\t/g, ' ').replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '').replace(/[\x00-\x09\x0b-\x1f\x7f\u0080-\u009f]/g, '').trim();
  const fence = /```[a-zA-Z0-9_-]*\n([\s\S]*?)```/.exec(s);
  if (fence) s = fence[1].trim();
  s = s.replace(/^`+|`+$/g, '').trim();
  // Hunt 58: a reply that is one multi-line construct (a heredoc, a loop or if block, a line continued with a
  // backslash or a pipe) is kept as written: joining its lines with ' && ' broke it (`cat <<EOF && hello && EOF`).
  if (isMultiLineConstruct(s)) {
    const block = s.split('\n').map((l) => l.replace(/\s+$/, ''));
    block[0] = block[0].replace(/^(\$|>|PS [^>]*>|%)\s+/, '');
    return block.join('\n').replace(/^\n+|\n+$/g, '').slice(0, 4000);
  }
  const lines = s.split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => l.replace(/^(\$|>|PS [^>]*>|%)\s+/, ''));
  if (!lines.length) return '';
  const cmdLines = lines.filter((l) => !l.startsWith('#'));
  // Only comments: the model says why it cannot be done ("# ..."); comments next to a command are dropped.
  if (!cmdLines.length) return lines[0].startsWith('# ') ? lines[0] : '';
  const fam = shellFamily(shell);
  const joiner = fam === 'powershell' || fam === 'fish' || fam === 'nu' ? '; ' : ' && ';
  return cmdLines.join(joiner).slice(0, 2000);
}

/** True when the lines only work together: a heredoc, a shell or PowerShell block, or a continued line. */
function isMultiLineConstruct(text) {
  const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  if (/<<-?\s*['"]?[A-Za-z_][A-Za-z0-9_]*['"]?/.test(text) || /@['"]\s*$/m.test(text)) return true; // heredoc / PowerShell here-string
  const opens = /(\\|\||&&|\|\||\{|\(|\[|\bdo|\bthen|\belse|\bin|=)$/;
  const closes = /^(do|done|then|fi|else|elif|esac|\}|\)|\]|;;)(\s|;|$)/;
  return lines.some((l, i) => (i < lines.length - 1 && opens.test(l)) || (i > 0 && closes.test(l)));
}

// A command that can delete data, change the system or run downloaded code gets a warning.
const RISKY = [
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive)/i, /(^|[;&|(]\s*|\b(sudo|exec|time|nohup)\s+)rm\s+(\S+\s+)*(-[a-zA-Z]*[rRf]|--recursive|--force|\S*[*?])/, /\bfind\b.*\s-(delete|exec\s+rm)\b/, /\bxargs\b.*\brm\b/, /\bshred\b/, /\btruncate\s+(-s\s*0|--size[= ]0)/,
  /\brsync\b.*\s--delete/, /\bgit\s+(branch\s+-D|checkout\s+(--\s+)?\.(\s|$)|restore\s+(--\S+\s+)*\.(\s|$)|stash\s+(drop|clear)|filter-branch|reflog\s+expire)/,
  /\bdocker\s+(system\s+prune|volume\s+(rm|prune)|image\s+prune|rm\s+-f|rmi\s+-f)/i, /\bkubectl\s+delete\b/, /\bterraform\s+destroy\b/, /\bhelm\s+(uninstall|delete)\b/,
  /\b(npm|yarn|pnpm)\s+(unpublish)\b/, /\bRemove-Item\b/i, /\bdel\s+\S/i, /\bfind\b.*-exec\s+shred/, /\bunlink\s+\S/, /\bmv\s+\S+\s+\/dev\/null/, /\bsudo\b/, /\bmkfs\b/, /\bdd\s+if=/, /:\(\)\s*\{/, /\bchmod\s+-R\s+777\b/,
  /(curl|wget)[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/, /\bgit\s+(push\s+.*--force|push\s+-f\b|reset\s+--hard|clean\s+-[a-z]*f)/i,
  /\bRemove-Item\b.*-Recurse/i, /\b(format|diskpart)\b/i, /\bdel\s+\/[sq]/i, /\brmdir\s+\/s/i, /\bshutdown\b|\breboot\b/i, /\bdrop\s+(table|database)\b/i, />\s*\/dev\/sd[a-z]/,
];
const isRisky = (cmd) => RISKY.some((re) => re.test(String(cmd || '')));

/** chat(messages, signal) → raw text. Returns { ok, command, risky, note? } or { ok:false, error }. */
async function suggestCommand(input = {}, chat) {
  const instruction = String(input.instruction || '').trim();
  if (!instruction) return { ok: false, error: 'Type what the command should do.' };
  const raw = await chat(buildMessages(input), input.signal);
  const command = cleanCommand(raw, input.shell);
  if (!command) return { ok: false, error: 'The model gave no command. Try saying it another way.' };
  if (command.startsWith('# ')) return { ok: false, error: command.slice(2).trim() || 'That cannot be done with a shell command.' };
  return { ok: true, command, risky: isRisky(command) };
}

/** register(ipcMain, { resolveAuth, guard, humanize }) — same shape as ide/scm.js. */
function register(ipcMain, { resolveAuth, guard = () => null, humanize = (e) => String((e && e.message) || e) } = {}) {
  const running = new Map();
  ipcMain.handle('ide:terminalSuggest', async (e, payload = {}) => {
    const blocked = guard(e);
    if (blocked) return blocked;
    const id = String(payload.requestId || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    // Hunt 58: a repeated requestId replaced the running request's controller (its Cancel then stopped the wrong
    // one) and the first to finish removed the other's entry. A duplicate id is refused; each request removes
    // only its own entry.
    if (running.has(id)) return { ok: false, error: 'A command suggestion with this id is already running.' };
    const ac = new AbortController();
    running.set(id, ac);
    try {
      // In a dev container or WSL distro the terminal's shell is Linux, whatever this computer runs.
      let envLabel = '';
      let cwd = payload.cwd || '';
      try {
        const ex = require('../exec-env').active();
        // The model sees the folder as the container / distro sees it (/workspaces/app, /mnt/c/...).
        if (ex) { envLabel = ex.label; if (cwd && typeof ex.mapCwd === 'function') cwd = ex.mapCwd(cwd) || cwd; }
      } catch (_) {}
      const { provider, orchestrator } = await resolveAuth(payload);
      const chat = async (messages, signal) => (await require('../helper-lane').run({
        feature: 'terminal-command', provider, orchestrator, messages, cwd: payload.cwd || process.cwd(), signal,
      })).content;
      return await suggestCommand({
        instruction: payload.instruction,
        shell: envLabel ? 'bash' : payload.shell,
        platform: payload.platform || process.platform,
        cwd,
        envLabel,
        lastCommand: payload.lastCommand || null,
        recentOutput: payload.recentOutput || '',
        signal: ac.signal,
      }, chat);
    } catch (err) {
      if (ac.signal.aborted) return { ok: false, canceled: true };
      return { ok: false, error: humanize(err) };
    } finally {
      if (running.get(id) === ac) running.delete(id);
    }
  });
  ipcMain.handle('ide:terminalSuggestCancel', (_e, id) => {
    const ac = running.get(String(id || ''));
    if (ac) ac.abort();
    return { ok: Boolean(ac) };
  });
}

module.exports = { register, buildMessages, cleanCommand, isMultiLineConstruct, suggestCommand, shellFamily, scrubOutput, isRisky, looksSecret };
