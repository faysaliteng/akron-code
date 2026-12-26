'use strict';
const { spawn } = require('child_process');
const path = require('path');

// Background shell manager — mirrors Example's terminal MCP (mcp__terminal__*)
// and powers the Bash tool's background mode + KillShell.
// Each shell is a long-lived zsh process with a PTY-like I/O buffer.

function stripAnsi(s) {
  return String(s == null ? '' : s)
    .replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '');
}

class ShellManager {
  constructor() {
    this.shells = new Map(); // id -> { proc, buffer, listeners, cwd }
    this.nextId = 1;
    this.maxBuffer = 200000; // chars
    this.startupWaitMs = 5000; // first-run wait for the startup sentinel
  }

  // Spawn a persistent shell in a given cwd.
  start({ cwd, shell = process.platform === 'win32' ? 'powershell.exe' : require('./paths').defaultPosixShell(), pathPrefix = '' } = {}) {
    const id = 'sh' + this.nextId++;
    const entry = { proc: null, buffer: '', listeners: [], cwd: cwd || process.cwd(), abandoned: [], spawnOpts: { cwd, shell, pathPrefix } };
    this.shells.set(id, entry);
    this._spawn(entry);
    return { id, cwd: entry.cwd };
  }

  // (Re)start the process behind an entry, keeping its id and original options.
  _spawn(entry) {
    const { cwd, shell, pathPrefix } = entry.spawnOpts;
    // `-s`: read commands from stdin even when the parent has a controlling
    // TTY (terminal launch, test runner) — plain `zsh -i` reads /dev/tty there
    // and every command times out. `detached` drops the TTY and gives the
    // shell its own process group so kill() can take its children too.
    // bash: `--noediting`, or readline echoes every command we type back into the output (seen on Linux,
    // where bash is the default shell: the echoed done-marker ended each run at once with no output).
    const isBash = /(^|[\\/])bash(\.exe)?$/i.test(String(shell || ''));
    const args = process.platform === 'win32' ? ['-NoLogo', '-NoProfile', '-Command', '-'] : (isBash ? ['--noediting', '-i', '-s'] : ['-i', '-s']);
    const proc = spawn(shell, args, {
      cwd: cwd || process.cwd(),
      env: { ...process.env, TERM: 'xterm-256color', PS1: '', PS2: '', PROMPT: '', PROMPT2: '', RPROMPT: '', PROMPT_EOL_MARK: '', ZDOTDIR: '/dev/null' },
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    entry.proc = proc;
    entry.exited = false;
    entry.abandoned = [];
    proc.on('error', () => { if (entry.proc === proc) entry.exited = true; });
    if (proc.stdin) proc.stdin.on('error', () => {});

    // Re-assert the runtime dirs *after* the rc files. An interactive zsh runs
    // .zshrc, and third-party installers there (`export PATH="$HOME/.grok/bin:$PATH"`)
    // otherwise put an older global agent ahead of the bundled/self-updated one.
    if (pathPrefix) {
      if (process.platform === 'win32') {
        const joined = String(pathPrefix).split(path.delimiter).filter(Boolean).join(';');
        try { proc.stdin.write(`$env:PATH = '${joined.replace(/'/g, "''")};' + $env:PATH\n`); } catch (_) {}
      } else {
        const quoted = String(pathPrefix)
          .split(path.delimiter)
          .filter(Boolean)
          .map((d) => '"' + d.replace(/(["\\$`])/g, '\\$1') + '"')
          .join(path.delimiter);
        try { proc.stdin.write('export PATH=' + quoted + ':"$PATH"\n'); } catch (_) { /* ignore */ }
      }
    }

    // Reset prompts that rc files may have set (PS1/PS2/PROMPT_COMMAND print into every result), then print a
    // startup sentinel: everything before it (rc banners, prompt echoes of the lines above) is discarded.
    entry.startup = null;
    if (process.platform !== 'win32') {
      const sm = '__AUTOBOT_READY_' + Math.random().toString(36).slice(2) + Date.now().toString(36) + '__';
      const h = Math.floor(sm.length / 2);
      const reset = isBash ? "PS1=''; PS2=''; unset PROMPT_COMMAND\n"
        : (/(^|[\\/])zsh$/i.test(String(shell || '')) ? "PROMPT=''; RPROMPT=''; PS2=''\n" : "PS1=''; PS2=''\n");
      try {
        proc.stdin.write(reset + `printf '\\n%s%s\\n' '${sm.slice(0, h)}' '${sm.slice(h)}'\n`);
        entry.startup = sm;
      } catch (_) { /* ignore */ }
    }

    // One decoder per stream: a multibyte character split across two pipe chunks became U+FFFD (hunt 61).
    try { proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8'); } catch (_) { /* a stub without streams */ }
    const feed = (d) => {
      if (entry.proc !== proc) return; // output of a replaced shell
      entry.buffer += d.toString();
      if (entry.startup) {
        const i = entry.buffer.indexOf(entry.startup);
        if (i >= 0) {
          let end = i + entry.startup.length;
          if (entry.buffer[end] === '\r') end++;
          if (entry.buffer[end] === '\n') end++;
          entry.buffer = entry.buffer.slice(end);
          entry.startup = null;
        }
      }
      if (entry.buffer.length > this.maxBuffer) entry.buffer = entry.buffer.slice(-this.maxBuffer);
      for (const l of entry.listeners) l(d.toString());
    };
    proc.stdout.on('data', feed);
    proc.stderr.on('data', feed);
    proc.on('exit', () => { if (entry.proc === proc) entry.exited = true; });
  }

  // A shell found dead (timeout kill on Windows, crash, user `exit`) is replaced under the same id.
  // Returns true when it had to be restarted.
  _ensureAlive(id) {
    const entry = this.shells.get(id);
    if (!entry) throw new Error('shell not running');
    if (!entry.exited) return { entry, restarted: false };
    try { if (entry.proc && entry.proc.pid && process.platform === 'win32') require('child_process').execFile('taskkill', ['/PID', String(entry.proc.pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch (_) { /* gone already */ }
    try { if (entry.proc && entry.proc.pid && process.platform !== 'win32') process.kill(-entry.proc.pid, 'SIGKILL'); } catch (_) { /* gone already */ }
    entry.buffer = '';
    this._spawn(entry);
    return { entry, restarted: true };
  }

  // Drop output belonging to timed-out runs: everything up to and including each abandoned marker once it shows up.
  _dropAbandoned(entry) {
    if (!entry.abandoned || !entry.abandoned.length) return;
    for (const m of [...entry.abandoned]) {
      const i = entry.buffer.indexOf(m);
      if (i < 0) continue;
      let end = i + m.length;
      if (entry.buffer[end] === '\r') end++;
      if (entry.buffer[end] === '\n') end++;
      entry.buffer = entry.buffer.slice(end);
      entry.abandoned = entry.abandoned.filter((x) => x !== m);
    }
  }

  // Run a command and wait for completion marker (for the Bash tool).
  // Hunt 58: runs on one shell id are serialized. Two at once both reset entry.buffer (one run's
  // output was lost) and their stdin writes interleaved; each now waits for the previous one.
  async run(id, command, opts = {}) {
    const slot = this.shells.get(id);
    if (!slot) throw new Error('shell not running');
    const prev = slot.queue || Promise.resolve();
    let release = () => {};
    const mine = new Promise((r) => { release = r; });
    slot.queue = prev.then(() => mine);
    await prev.catch(() => {});
    try {
      return await this._runNow(id, command, opts);
    } finally {
      release();
    }
  }

  async _runNow(id, command, opts = {}) {
    const { entry, restarted } = this._ensureAlive(id);
    // First run after a (re)start: wait (up to ~5 s) for the startup sentinel so rc banners do not leak in.
    if (entry.startup) {
      const t0 = Date.now();
      while (entry.startup && !entry.exited && Date.now() - t0 < this.startupWaitMs) await new Promise((r) => setTimeout(r, 25));
      // Slow rc files: keep the sentinel armed so feed() strips it (and the banner before it) whenever it arrives.
      if (entry.exited) entry.startup = null;
    }
    const out = await this._run(entry, command, opts);
    return restarted ? '[shell restarted]\n' + out : out;
  }

  _run(entry, command, { timeoutMs = 60000 } = {}) {
    // The shell may have died while waiting for the sentinel.
    if (entry.exited) return Promise.resolve('[shell exited]');
    const marker = `__AUTOBOT_DONE_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}__`;
    const note = '';
    // Keep late output of a timed-out run (its trailing marker) out of this run: it is discarded when it arrives.
    entry.buffer = '';
    return new Promise((r0) => {
      const resolve = (v) => r0(note + v);
      let poll = null;
      const timer = setTimeout(() => {
        cleanup();
        // The timed-out command keeps running. The shell reads a pipe, not a terminal, so a Ctrl-C byte would only
        // be glued to the next command: stop the shell's child processes instead (the shell itself stays).
        if (process.platform !== 'win32' && entry.proc && entry.proc.pid) {
          try { require('child_process').execFile('pkill', ['-TERM', '-P', String(entry.proc.pid)], () => {}); } catch (_) { /* no pkill */ }
          // The shell will still print this run's marker after the child dies: remember it so the next run drops it.
          entry.abandoned.push(marker);
          if (entry.abandoned.length > 20) entry.abandoned.shift();
          // pkill only reaches direct children (`sleep 999; make` goes on with make, an unterminated quote
          // leaves the shell in continuation mode). If the marker does not show up soon, kill the whole shell
          // group; the next run restarts it.
          const proc = entry.proc;
          const t0 = Date.now();
          const watch = () => {
            if (entry.proc !== proc || !entry.abandoned.includes(marker)) return;
            if (entry.buffer.includes(marker)) { this._dropAbandoned(entry); return; }
            if (Date.now() - t0 >= 1500) {
              // Job-controlled children sit in their own process groups: kill them before the shell goes.
              try { require('child_process').execFileSync('pkill', ['-KILL', '-P', String(proc.pid)], { stdio: 'ignore', timeout: 1000 }); } catch (_) { /* none / no pkill */ }
              try { process.kill(-proc.pid, 'SIGKILL'); } catch (_) { try { proc.kill('SIGKILL'); } catch (__) { /* gone */ } }
              entry.exited = true;
              entry.abandoned = [];
              return;
            }
            const t = setTimeout(watch, 60);
            if (t.unref) t.unref();
          };
          const t = setTimeout(watch, 60);
          if (t.unref) t.unref();
        } else if (entry.proc && entry.proc.pid) {
          // PowerShell over a pipe has no safe interrupt: end the shell and its tree so later commands do not
          // queue behind the stuck one; the next run reports "shell not running" and a fresh shell is started.
          try { require('child_process').execFile('taskkill', ['/PID', String(entry.proc.pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch (_) { /* ignore */ }
          entry.exited = true;
        }
        resolve(entry.buffer + '\n[timed out after ' + timeoutMs + 'ms]');
      }, timeoutMs);
      const onData = () => {};
      entry.listeners.push(onData);
      const cleanup = () => {
        clearTimeout(timer);
        if (poll) { clearInterval(poll); poll = null; }
        entry.listeners = entry.listeners.filter((l) => l !== onData);
      };
      // echo marker so we know when the command finished
      // The marker is printed in two halves, so a shell that echoes the typed command never shows the whole
      // marker before the command has really finished.
      const half = Math.floor(marker.length / 2);
      const m1 = marker.slice(0, half), m2 = marker.slice(half);
      const tail = process.platform === 'win32'
        ? `\nWrite-Output ""\nWrite-Output ("${m1}" + "${m2}")\n`
        : `\nprintf '\\n%s%s\\n' '${m1}' '${m2}'\n`;
      // Trailing whitespace/newlines go; the marker sits on its own line so `cmd &`, `cmd # note` and heredocs work.
      // Hunt 58: a write that throws used to reject the promise with the timer and listener still armed; the
      // timer then fired later and killed the children of a possibly reused pid. Clean up and report it.
      try {
        entry.proc.stdin.write(String(command).replace(/\s+$/, '') + tail);
      } catch (e) {
        cleanup();
        resolve('[could not send the command to the shell: ' + String((e && e.message) || e) + ']');
        return;
      }
      poll = setInterval(() => {
        this._dropAbandoned(entry);
        if (entry.buffer.includes(marker)) {
          clearInterval(poll);
          clearTimeout(timer);
          entry.listeners = entry.listeners.filter((l) => l !== onData);
          const cleanOut = (raw) => stripAnsi(raw)
            .replace(/^(?:dquote>\s*)+/gm, '')
            .replace(/(?:\r?\n|^)\s*[%]\s*$/g, '')
            .trim();
          const out = cleanOut(entry.buffer.replace(marker, ''));
          entry.buffer = out; // strip marker from raw buffer so read() is clean
          resolve(out || '(no output)');
        } else if (entry.exited) {
          clearInterval(poll);
          cleanup();
          resolve(stripAnsi(entry.buffer) + '\n[shell exited]');
        }
      }, 80);
    });
  }

  // Raw write (for interactive terminal input).
  write(id, data) {
    const { entry, restarted } = this._ensureAlive(id);
    if (restarted) { entry.buffer = '[shell restarted]\n'; for (const l of entry.listeners) l('[shell restarted]\r\n'); }
    entry.proc.stdin.write(data);
    return true;
  }

  // Non-blocking command start (returns immediately, output collected via read).
  startCommand(id, command) {
    const { entry, restarted } = this._ensureAlive(id);
    entry.buffer = restarted ? '[shell restarted]\n' : '';
    entry.proc.stdin.write(command + '\n');
    return true;
  }

  read(id) {
    const entry = this.shells.get(id);
    return entry ? stripAnsi(entry.buffer).replace(/^(?:dquote>\s*)+/gm, '').replace(/(?:\r?\n|^)\s*[%]\s*$/g, '') : '';
  }

  async list() {
    return [...this.shells.entries()].map(([id, e]) => ({
      id,
      cwd: e.cwd,
      running: !e.exited,
      output: e.buffer.slice(-2000),
    }));
  }

  kill(id) {
    const entry = this.shells.get(id);
    if (!entry) return false;
    try {
      if (process.platform !== 'win32' && entry.proc && entry.proc.pid) {
        try { process.kill(-entry.proc.pid, 'SIGTERM'); } catch (_) {}
        const pid = entry.proc.pid;
        const tk = setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch (_) {} }, 800);
        if (tk && typeof tk.unref === 'function') tk.unref();
      } else {
        // Windows: the whole tree. proc.kill ended only powershell.exe and left what it started (a dev server
        // holding its port) running; taskkill must go first, while the shell is still the tree's parent.
        let tree = false;
        if (process.platform === 'win32' && entry.proc && entry.proc.pid && !entry.exited) {
          const proc = entry.proc;
          try { require('child_process').execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => { try { proc.kill('SIGKILL'); } catch (_) { /* gone */ } }); tree = true; } catch (_) { /* no taskkill */ }
        }
        if (!tree) entry.proc.kill('SIGKILL');
      }
    } catch (_) {}
    this.shells.delete(id);
    return true;
  }

  killAll() {
    for (const id of [...this.shells.keys()]) this.kill(id);
  }
}

module.exports = { ShellManager, stripAnsi };
