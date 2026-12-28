'use strict';
/**
 * Short questions beside the jobs, to the AI the user has: one question, one answer. Nothing here has hands: no tool but, where it is asked for, Claude Code's own
 * search in the web. For that the program is started ahead, so an answer does not wait for its start. The question goes in over stdin, never on a command line.
 */
const { spawn } = require('child_process'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { findClaude, envFor, plain } = require('./claude-driver');

/** The addresses that came up in a search or a page that was read: only these are sources. */
const ADDRESS = /https?:\/\/[^\s"'<>\\\]}]+/g;
const whole = (u) => { let x = u.replace(/[.,;:]+$/, ''); const n = (c) => x.split(c).length; while (x.endsWith(')') && n(')') > n('(')) x = x.slice(0, -1); return x; };
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (typeof x === 'string' ? x : x && (x.text || (x.url ? `${x.title || ''} ${x.url}` : '') || textOf(x.content)))).join('\n') : c && typeof c === 'object' ? JSON.stringify(c) : '');

/**
 * @param {object} [o]
 * @param {string} [o.model]   a Claude model or alias
 * @param {string} [o.bin]     the claude command (default: found)
 * @param {boolean} [o.live] the answer is told while it is being written (`onText` of a question gets all of it so far)
 * @param {number} [o.idleMs]  how long one that was started ahead waits for its question
 */
function createAsker({ model = 'haiku', effort = 'low', bin = '', idleMs = 300000, live = false, spawnFn = spawn, platform = process.platform, env = process.env, tmp = os.tmpdir() } = {}) {
  const command = bin || findClaude({ env, platform }); const ready = new Map(); const all = new Set(); let closed = false; const kind = (rules, search) => `${search ? 1 : 0} ${rules}`;
  function start(rules, search) {
    const dir = fs.mkdtempSync(path.join(tmp, 'swoopdive-ask-')); const file = (n, t) => { const f = path.join(dir, n); fs.writeFileSync(f, t, { mode: 0o600 }); return f; };
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--mcp-config', file('mcp.json', '{"mcpServers":{}}'), '--tools', search ? 'WebSearch' : '', ...(search ? ['--allowedTools', 'WebSearch'] : []),
      ...(live ? ['--include-partial-messages'] : []), '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--model', model, '--effort', effort, '--system-prompt-file', file('rules.txt', rules)];
    const cmd = /\.cmd$/i.test(command); const q = (a) => `"${a}"`; const c = spawnFn(cmd ? q(command) : command, cmd ? args.map(q) : args, { cwd: dir, env: envFor(env, command), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...(cmd ? { shell: true } : {}) });
    const me = { c, gone: false, err: '', onLine: null, onGone: null, timer: null }; let buf = ''; all.add(me); c.stdout.setEncoding('utf8'); c.stderr.setEncoding('utf8'); c.stdin.on('error', () => {});
    c.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(l); } catch (_) { continue; } if (me.onLine) me.onLine(m); } }); c.stderr.on('data', (d) => { me.err = (me.err + d).slice(-2000); });
    const over = (why) => { if (me.gone) return; me.gone = true; all.delete(me); clearTimeout(me.timer); for (const list of ready.values()) { const i = list.indexOf(me); if (i >= 0) list.splice(i, 1); } fs.rm(dir, { recursive: true, force: true }, () => {}); if (me.onGone) me.onGone(why); }; c.on('error', (e) => over(e.message)); c.on('close', (code) => over(`ended with ${code}`));
    return me;
  }
  const end = (me) => { if (me.gone) return; try { me.c.stdin.end(); } catch (_) {} const t = setTimeout(() => { try { me.c.kill(); } catch (_) {} }, 1000); if (t.unref) t.unref(); };
  /** So many wait for a question of this kind. */
  function warm(rules, { search = false, n = 1 } = {}) {
    if (!command || closed) return; const k = kind(rules, search); if (!ready.has(k)) ready.set(k, []); const list = ready.get(k);
    while (list.length < n) { let me; try { me = start(rules, search); } catch (_) { return; } list.push(me); me.timer = setTimeout(() => { const i = list.indexOf(me); if (i >= 0) list.splice(i, 1); end(me); }, idleMs); if (me.timer.unref) me.timer.unref(); }
  }
  return {
    installed: () => !!command, warm,
    /** @returns {Promise<{ text: string, found: string[] }>} what it answered, and the addresses its search brought up */
    ask(text, { rules = '', search = false, ms = 60000, keep = 0, onText = null } = {}) {
      if (!command) return Promise.reject(new Error('Claude Code is not on this computer.')); if (closed) return Promise.reject(new Error('closed')); const list = ready.get(kind(rules, search)) || []; const me = list.shift() || start(rules, search); clearTimeout(me.timer); if (keep) warm(rules, { search, n: keep });
      return new Promise((yes, no) => {
        const found = new Set(); let late = null; let far = ''; const over = (f, x) => { clearTimeout(late); me.onLine = null; me.onGone = null; end(me); f(x); };
        late = setTimeout(() => over(no, new Error('It took too long.')), ms); me.onGone = (why) => over(no, new Error(plain(me.err) || why));
        me.onLine = (m) => {
          if (m.type === 'user') { const c = (m.message || {}).content; for (const x of Array.isArray(c) ? c : []) if (x && x.type === 'tool_result' && !x.is_error) for (const u of textOf(x.content).match(ADDRESS) || []) found.add(whole(u)); }
          if (onText && m.type === 'stream_event' && m.event && m.event.type === 'content_block_delta' && m.event.delta && m.event.delta.type === 'text_delta') { far += m.event.delta.text || ''; onText(far); }
          if (m.type === 'result') { if (m.is_error || (m.subtype && m.subtype !== 'success')) over(no, new Error(plain(m.result || me.err || m.subtype))); else over(yes, { text: String(m.result || '').trim(), found: [...found] }); }
        };
        try { me.c.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`); } catch (e) { over(no, e); }
      });
    },
    close() { closed = true; for (const me of [...all]) end(me); ready.clear(); },
  };
}
module.exports = { createAsker };
