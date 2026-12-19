'use strict';
// Item 119 (owner, 7 Dec 2026): "when i give a prompt i do not sure or do not see what is going on".
// Akron's own agent loop watches a quiet shell command from inside its Bash tool (tools.js +
// quiet-watch.js, with CPU from the process group). A chat run by an outside CLI (Claude Code,
// Codex, agy/Gemini, OpenCode, Cursor) runs its commands itself, so Akron only sees "tool" and
// "toolResult" events and the card sat on "Running…" for minutes. This tap sits on a run's event
// stream: when such a CLI starts a shell command, it watches the folders and files the command
// names and, while the command is quiet, sends the same live line (no CPU: Akron has no process id).
const quietWatch = require('./quiet-watch');

const SHELL_NAMES = new Set(['bash', 'shell', 'sh', 'run_command', 'exec_command', 'run_shell_command', 'execute_command', 'run_terminal_cmd', 'terminal', 'command', 'local_shell']);
const END_TYPES = new Set(['done', 'complete', 'cancelled', 'error']);

/** The command a shell tool call runs, or '' when the call is not a shell command. */
function shellCommand(name, args) {
  if (!SHELL_NAMES.has(String(name || '').toLowerCase())) return '';
  const a = args && typeof args === 'object' ? args : {};
  // Antigravity (agy) sends run_command with CommandLine (owner's Qwen download, 7 Dec).
  let c = [a.command, a.cmd, a.CommandLine, a.commandLine, a.script].find((v) => v != null);
  if (Array.isArray(c)) {
    // Codex style ["bash", "-lc", "<script>"]: the script is the last word.
    c = c.length >= 3 && /^-\w*c$/.test(String(c[c.length - 2])) ? c[c.length - 1] : c.join(' ');
  }
  return typeof c === 'string' ? c.trim() : '';
}

// createQuietTap({ emit, cwd: () => string, start }) → { see(evt), stop() }
// emit: sends an event into the same run. start: quietWatch.start (swappable in tests).
function createQuietTap({ emit, cwd, start = quietWatch.start, everyMs, quietAfterMs } = {}) {
  const watching = new Map(); // tool id -> { stop, lastAt }
  const end = (id) => {
    const w = watching.get(id);
    if (!w) return;
    watching.delete(id);
    try { w.stop(); } catch (_) {}
  };
  const stopAll = () => { for (const id of [...watching.keys()]) end(id); };
  const see = (evt) => {
    if (!evt || typeof evt !== 'object') return;
    try {
      if (evt.type === 'tool') {
        // Akron's own loop marks its tool events with the permission mode and watches Bash itself.
        if (evt.mode !== undefined || !evt.id || watching.has(evt.id)) return;
        const command = shellCommand(evt.name, evt.args);
        if (!command) return;
        const id = evt.id;
        const a = evt.args || {};
        const dir = (typeof a.cwd === 'string' && a.cwd) || (typeof a.workdir === 'string' && a.workdir) || (typeof a.directory === 'string' && a.directory) || (typeof a.Cwd === 'string' && a.Cwd) || (cwd && cwd()) || process.cwd();
        const w = { stop: () => {}, lastAt: Date.now() };
        watching.set(id, w);
        const target = String(a.description || command).replace(/\s+/g, ' ').trim().slice(0, 80);
        w.stop = start({
          pid: 0,
          command,
          cwd: dir,
          lastOutputAt: () => w.lastAt,
          onNote: (text) => {
            if (!watching.has(id)) return;
            try { emit({ type: 'toolStream', id, name: evt.name, target, note: text, phase: 'quiet' }); } catch (_) {}
          },
          ...(everyMs ? { everyMs } : {}),
          ...(quietAfterMs ? { quietAfterMs } : {}),
        });
        return;
      }
      if (evt.type === 'toolStream' && evt.phase !== 'quiet' && watching.has(evt.id)) { watching.get(evt.id).lastAt = Date.now(); return; }
      if (evt.type === 'toolResult') { end(evt.id); return; }
      if (END_TYPES.has(evt.type) && !evt.subagent) stopAll();
    } catch (_) { /* a tap problem never breaks the run's events */ }
  };
  return { see, stop: stopAll, size: () => watching.size };
}

module.exports = { createQuietTap, shellCommand };
