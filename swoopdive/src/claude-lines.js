'use strict';
/**
 * Jobs in the hand language through the Claude Code of this computer: no key, one process for the whole job, one line of
 * answer per look. Claude Code only thinks here: it gets the screen as a text and writes lines; the tools are carried
 * out by this program while the lines are still being written.
 */
const { spawn } = require('node:child_process'); const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
const { lineJob, LINES } = require('./line-driver'); const { SEES } = require('./hand-lines'); const { wayOf, likeIt, asWay, settled } = require('./habits'); const { envFor, plain: claudeSays } = require('./claude-driver'); const { createUsed, fromClaude } = require('./used'); const { readLine } = require('./hand-lines'); const { checksFor } = require('./human-check');

const LONG = 240000; // characters of a talk; after that it goes on in a new process, from the last whole screen on
const FULL = 'The talk before this was closed because it had become long.';
/** What the AI wanted to keep: somebody new to the job has to know it. */
const kept1 = (talk) => (talk.notes && talk.notes.length ? ` Your notes:\n${talk.notes.join('\n')}\n` : '');

/**
 * @param {object} o
 * @param {string} o.command    the claude command
 * @param {Function} o.tools    → SwoopDive's tools: { call, begin, news, anew }
 * @param {string} [o.model]    a Claude model or alias
 * @param {string} [o.effort]   low | medium | high
 * @param {string} [o.deeper]   how hard it thinks while the hands are busy with a program that it wrote
 * @param {string} [o.harder]   how hard it thinks once it wanted to give up, until another page is there
 * @param {number} [o.wordlessMs]  signs of life, but not one written word for so long: it is stuck
 * @param {boolean} [o.again]   it takes seconds to start: after a job the next one is made ready at once
 * @param {number} [o.slowMs]   nothing at all for so long: another process is asked as well (sooner, once it is known how fast this model begins)
 * @param {Function} [o.open]   ({ dir, rules }) → another agent in the shape of a Claude Code process (cli-lines.js), with `name` and `plain`, its errors in words
 */
function createClaudeLines({ command, tools, extra = '', humanChecks = false, model = 'sonnet', effort = 'low', deeper = effort === 'low' ? 'medium' : effort, harder = 'high', warmMs = 300000, maxMs = 12 * 3600000, afterMs = 300000, silentMs = 90000, wordlessMs = 240000, slowMs = 15000, maxRounds = 10000, long = LONG, freeMs = 3000, spawnFn = spawn, env = process.env, tmp = os.tmpdir(), now = Date.now, open = null, again = false, name = 'Claude Code', plain = claudeSays }) {
  let ready = null; let live = null; let kept = []; let shut = false;

  function start(own = null) {
    const told = own || checksFor(LINES, humanChecks) + SEES + extra;
    const dir = fs.mkdtempSync(path.join(tmp, 'swoopdive-claude-')); const rules = path.join(dir, 'rules.txt'); fs.writeFileSync(rules, told, { mode: 0o600 }); const none = path.join(dir, 'mcp.json'); fs.writeFileSync(none, '{"mcpServers":{}}', { mode: 0o600 });
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--strict-mcp-config', '--mcp-config', none, '--tools', '', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence', '--model', own && /opus|fable/i.test(model) ? 'sonnet' : model, '--effort', own ? 'low' : effort, '--system-prompt-file', rules];
    const cmd = /\.cmd$/i.test(command); const q = (a) => `"${a}"`; // a .cmd only starts through the shell; nothing the user said is in these
    const c = open ? open({ dir, rules: told, quick: !!own }) : spawnFn(cmd ? q(command) : command, cmd ? args.map(q) : args, { cwd: dir, env: envFor(env, command), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...(cmd ? { shell: true } : {}) });
    const me = { c, gone: false, why: '', err: '', turn: null, size: 0, timer: null }; let buf = ''; c.stdout.setEncoding('utf8'); c.stderr.setEncoding('utf8');
    c.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); let m; try { m = JSON.parse(l); } catch (_) { continue; } if (me.turn) me.turn.hear(m); } });
    c.stderr.on('data', (d) => { me.err = (me.err + d).slice(-2000); }); c.stdin.on('error', () => {});
    const over = (why) => { if (me.gone) return; me.gone = true; me.why = why; clearTimeout(me.timer); if (ready === me) ready = null; try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} if (me.turn) me.turn.lost(new Error(plain(me.err) || `${name} ${why}.`)); };
    c.on('error', (e) => over(e.message)); c.on('close', (code) => over(`ended with ${code}`)); return me;
  }
  function end(me) { if (!me || me.gone) return; try { me.c.stdin.end(); } catch (_) {} const t = setTimeout(() => { try { me.c.kill(); } catch (_) {} }, 1500); if (t.unref) t.unref(); }
  const say = (me, o) => { const l = JSON.stringify(o); const pics = l.split('"type":"image"').length - 1; me.size += l.length > 40000 ? 6000 * Math.max(1, pics) : l.length; me.c.stdin.write(`${l}\n`); }; // a picture is long, but costs little
  /** A talk of its own for the second pair of eyes (glances.js): one small picture, one short answer, as quickly as it goes. */
  function glance(rules) {
    const me = start(rules); let done = null; let free = Promise.resolve(); let let1 = () => {}; let text = '';
    const lost = (e) => { if (done) { done.no(e); done = null; } let1(); };
    me.turn = { lost, hear: (m) => {
      const e = m.type === 'stream_event' ? m.event : null; if (e && e.type === 'content_block_delta' && e.delta && e.delta.type === 'text_delta') text += e.delta.text;
      if (e && e.type === 'message_stop' && text.trim() && done) { done.yes(text); done = null; } if (m.type !== 'result') return;
      if (done) { if (m.is_error) done.no(new Error(plain(String(m.result || m.subtype || '')))); else done.yes(text || String(m.result || '')); done = null; } let1();
    } };
    return { rest: () => free, close: () => { me.turn = null; if (done) lost(new Error('closed')); end(me); }, ask: (jpeg, words = '') => new Promise((yes, no) => { if (me.gone) { no(new Error(plain(me.err) || me.why || 'it has ended')); return; } text = ''; done = { yes, no }; free = new Promise((r) => { let1 = r; }); say(me, { type: 'user', message: { role: 'user', content: [...(words ? [{ type: 'text', text: words }] : []), { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg } }] } }); }) };
  }
  /** Ready for the next job, for a few minutes. One that was started in case it was needed and was never asked is as good as new. */
  const stays = (me) => { if (!me || me.gone) return; if (shut || ready || me.size || me.turn) { end(me); return; } ready = me; me.timer = setTimeout(() => { if (ready === me) { ready = null; end(me); } }, warmMs); if (me.timer.unref) me.timer.unref(); };
  const taken = () => { const me = ready && !ready.gone ? ready : start(); if (me === ready) ready = null; clearTimeout(me.timer); return me; };

  /** One question and its answer. An answer that nobody wants any more is broken off; the next question waits until that has happened. The program writes that down as
   *  "interrupted by user", and the AI ended a job with "I stopped because you interrupted": so it is told who it was. */
  const OURS = '(SwoopDive broke off your last answer itself, because the screen had changed. The user has not interrupted anything. The job goes on.)';
  function turn(me, content, signal, grow, begun = null, count = null) {
    let done; let fail; const t = { text: '', stop: '', used: null }; me.free = new Promise((r) => { t.free = r; }); me.turn = t; let timer = null; let mute = null;
    const answer = new Promise((yes, no) => { done = yes; fail = no; });
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => t.lost(new Error(`${name === 'Claude Code' ? 'Claude' : name} did not answer.`)), silentMs); };
    const word = () => { clearTimeout(mute); mute = setTimeout(() => t.lost(new Error(`${name === 'Claude Code' ? 'Claude' : name} did not answer: it was busy for ${Math.round(wordlessMs / 60000)} minutes without writing a word.`)), wordlessMs); };
    const kept = () => !!(signal.reason && signal.reason.kept); // broken off, but what came until then was carried out
    let cut = null; const off = () => { fail(signal.reason || new Error('broken off')); cut = setTimeout(() => { if (me.gone) return; me.broke = true; say(me, { type: 'control_request', request_id: `r${now()}`, request: { subtype: 'interrupt' } }); }, kept() ? 0 : 1200); if (cut.unref) cut.unref(); }; // a short answer is over sooner than it is broken off
    const rest = () => { clearTimeout(timer); clearTimeout(mute); clearTimeout(cut); signal.removeEventListener('abort', off); if (me.turn === t) me.turn = null; if (t.text.trim() && !kept()) me.unused = true; if (count && t.used) count(t.used); t.free(); };
    t.lost = (e) => { fail(e); rest(); };
    t.hear = (m) => {
      alive(); if (m.type === 'system' && m.subtype === 'no_pictures' && live && live.blind) live.blind(); const e = m.type === 'stream_event' ? m.event : null; if (e && begun) { begun(); begun = null; } if (e && /^message/.test(e.type)) t.used = fromClaude(t.used, e);
      if (e && e.type === 'content_block_start' && t.text && e.content_block && e.content_block.type === 'text' && !/\n$/.test(t.text)) t.text += '\n';
      if (e && e.type === 'content_block_start' && e.content_block && e.content_block.type === 'text' && e.content_block.text) t.text += e.content_block.text;
      if (e && e.type === 'content_block_delta' && e.delta && e.delta.type === 'text_delta') { t.text += e.delta.text; word(); if (grow && !signal.aborted) grow({ text: t.text }); }
      if (e && e.type === 'message_delta' && e.delta && e.delta.stop_reason) t.stop = e.delta.stop_reason;
      if (m.type !== 'result') return;
      const bad = m.is_error || (m.subtype && m.subtype !== 'success'); if (bad && !signal.aborted) fail(new Error(plain(String(m.result || (Array.isArray(m.errors) ? m.errors.join(' ') : '') || m.subtype || '')))); else done({ text: t.text || String(m.result || ''), calls: [], stop: t.stop, counts: () => { me.unused = false; } }); rest();
    };
    if (signal.aborted) { fail(signal.reason || new Error('broken off')); rest(); return answer; }
    const want = me.want || effort; if (want !== (me.effort || effort)) { me.effort = want; say(me, { type: 'control_request', request_id: `e${now()}`, request: { subtype: 'apply_flag_settings', settings: { effortLevel: want } } }); } // the same talk goes on; a Claude Code that does not know this only says so
    signal.addEventListener('abort', off, { once: true }); alive(); word(); const own = me.broke ? OURS : ''; me.broke = false; say(me, { type: 'user', message: { role: 'user', content: !own ? content : typeof content === 'string' ? `${own}\n${content}` : [{ type: 'text', text: own }, ...content] } }); return answer;
  }

  /** The talk of one job. The process keeps what has been said; here stands only what goes out next. */
  const blocks = (all) => all.flatMap((p) => (p.data == null ? [{ type: 'text', text: p.label }] : [{ type: 'text', text: p.label }, { type: 'image', source: { type: 'base64', media_type: p.mimeType || 'image/jpeg', data: p.data } }]));
  const form = {
    talk({ text, pictures = [] }) {
      const empty = () => ({ head: '', said: [], screens: [], words: [], given: [], pic: null, whole: false }); const given = blocks(pictures); let next = { ...empty(), head: text, given: [...given], whole: true }; const did = []; let seen = []; const notes = [];
      return {
        given, show(more, once = false) { const b = blocks(more); if (!once) given.push(...b); next.given.push(...b); }, did, text, notes, seen: () => seen.join('\n\n'), take() { const n = next; next = empty(); return n; },
        told(r, pic, words) { if (r.said) next.said.push(r.said); if (r.screen) { if (r.whole) { next.screens = []; next.whole = true; seen = []; } next.screens.push(r.screen); seen.push(r.screen); } if (pic) next.pic = pic; if (words && words.length) next.words.push(...words); },
        user(words) { next.words.push(...words); }, answer(m) { if (m.counts) m.counts(); if (m.text.trim()) { for (const l of m.text.split('\n')) { const n = /note/i.test(l) && (readLine(l) || {}).note; if (n && !notes.includes(n)) { notes.push(n); if (notes.length > 400) notes.shift(); } } did.push(m.text.trim().slice(0, 400)); if (did.length > 30) did.shift(); } },
      };
    },
  };

  /** What is thought out after the end of a job: beside whatever comes next, for a few minutes at most, and it ends with the program. */
  const thinking = new Set(); const thinksOn = (then, off) => { const c = new AbortController(); thinking.add(c); const timer = setTimeout(() => c.abort(), afterMs); if (timer.unref) timer.unref(); Promise.resolve(then(c.signal)).catch(() => {}).then(() => { clearTimeout(timer); thinking.delete(c); off(); }); };
  return {
    glance,
    warm() { if (ready || live) return; shut = false; try { stays(start()); } catch (_) {} },
    busy: () => !!live,
    async run({ task, context = '', memory = null, skills = null, plans = null, files = null, onEvent = () => {}, before = null, known = null, ears = null }) {
      shut = false; const t0 = now(); const text = String(task || '').trim(); const mine = { stop: new AbortController(), words: [], told: [], shown: [], stopped: false, touched: false }; live = mine; mine.blind = () => onEvent({ kind: 'blind' }); let t = null; let me = null;
      try { t = tools(); me = taken(); } catch (e) { live = null; const out = { status: 'failed', message: plain(String((e && e.message) || e)).slice(0, 300) || `${name} could not be started.`, actions: 0, touched: false, ms: 0, code: 'live_error' }; onEvent({ kind: 'ended', ...out }); return out; } // nothing was begun, so nothing stays open
      let spare = null; let falls = 0; const begins = []; let actions = 0; const used = createUsed(); let over = false; const count = (x) => { used.add(x); if (!over) onEvent({ kind: 'usage', used: used.sum() }); }; const went = []; let smooth = true; let where = '';
      const limit = setTimeout(() => { mine.late = true; mine.stop.abort(); }, maxMs); if (limit.unref) limit.unref(); const clean = (x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      const finish = async (status, message, code, then = null) => {
        const truth = status === 'done' && t && t.truth ? t.truth(message) : null; if (truth) ({ status, message } = truth); // it says that it has gone out, and it has not (unsent.js)
        clearTimeout(limit); try { await t.call('swoopdive_stop', status === 'done' ? { done: true } : {}); } catch (_) {} const off = () => { end(me); stays(spare); }; if (!then) off(); live = null; if (again && code !== 'live_error' && !ready && !shut) { /* not after a job that could not begin: signed out, no network; a program that was refused would be kept for the next order, which then failed again although the user had signed in */ try { stays(start()); } catch (_) {} } const out = { status, message: String(message || '').trim().slice(0, 20000), actions, touched: !!mine.touched || actions > 0, ...((status === 'failed' ? mine.told : []).length + mine.words.length ? { unheard: [...(status === 'failed' ? mine.told : []), ...mine.words.splice(0)] } : {}), ms: now() - t0, used: used.sum(), ...(code ? { code } : {}) };
        const way = status === 'done' && smooth && settled(out.message) ? wayOf(went, text) : null; onEvent({ kind: 'ended', ...out }); if (way) { out.way = way; if (!before) kept = [{ task: text, app: where, way }, ...kept].slice(0, 20); } over = true; if (then) thinksOn(then, off); return out;
      };
      const ask = async (talk, signal, _, grow) => {
        let stuck = false; if (me.free) { let t1 = null; let off = null; await Promise.race([me.free, new Promise((r) => { t1 = setTimeout(() => { stuck = true; r(); }, freeMs); off = r; signal.addEventListener('abort', off, { once: true }); })]); clearTimeout(t1); signal.removeEventListener('abort', off); }
        if (signal.aborted) throw signal.reason || new Error('broken off'); const n = talk.take(); let head = n.head; let given = n.given; if (me.size > long * 0.7 && !spare) spare = start(); // ready before it is needed
        if (me.gone && falls++ > 1) throw new Error(plain(me.err) || `${name} ${me.why}.`);
        if (stuck || me.gone || (me.size > long && n.whole)) { const old = me; me = spare && !spare.gone ? spare : start(); spare = null; end(old); given = talk.given; if (!n.whole) n.screens = [talk.seen()]; if (!head) head = `${talk.text}\n\n(The job is going on. ${FULL}${kept1(talk)} The lines you wrote last:\n${talk.did.slice(-12).join('\n')})`; }
        // It remembers what it wrote, so it has to be told when nothing came of it.
        const unused = me.unused ? '(The screen had become another one by the time your last answer was there: not one line of it was carried out. This is new:)' : ''; me.unused = false;
        const words = [head, unused, ...n.said, ...n.screens, n.words.length ? `The user says now: ${n.words.join('\n')}` : ''].filter(Boolean).join('\n\n') || 'Go on.'; const pic = n.pic && n.pic.data ? [{ type: 'image', source: { type: 'base64', media_type: n.pic.mimeType || 'image/jpeg', data: n.pic.data } }] : [];
        const content = [...given, ...pic, { type: 'text', text: words }];
        const everything = () => [...talk.given, ...pic, { type: 'text', text: [`${talk.text}\n\n(The job is going on.${kept1(talk)}${talk.did.length ? ` The lines you wrote last:\n${talk.did.slice(-12).join('\n')}` : ''})`, ...n.said, talk.seen(), n.words.length ? `The user says now: ${n.words.join('\n')}` : ''].filter(Boolean).join('\n\n') }]; // what somebody who knows nothing of the job yet needs
        // Not even a beginning of an answer for unusually long: another process gets the same question as well, and whoever answers first goes on with the job.
        return new Promise((yes, no) => {
          const on = []; const t1 = now(); let won = null; let tries = 0; let soon = null; let late = null; const quiet = () => { clearTimeout(soon); clearTimeout(late); };
          const take = (r) => { if (won) return; won = r; quiet(); me = r.who; for (const o of on) if (o !== r) end(o.who); };
          const more = () => {
            const mid = [...begins].sort((a, b) => a - b)[begins.length >> 1]; const wait = Math.min(slowMs, begins.length < 3 ? slowMs : Math.max(3000, mid * 3)) * 2 ** tries;
            soon = setTimeout(() => { if (!spare && !won && !signal.aborted) spare = start(); }, wait / 2); late = setTimeout(() => { if (won || signal.aborted || on.some((r) => r.heard && !r.over)) return; const who = spare && !spare.gone ? spare : start(); spare = null; begin(who, everything()); if (++tries < 3) more(); }, wait);
            for (const x of [soon, late]) if (x.unref) x.unref();
          };
          const begin = (who, what) => {
            const r = { who, heard: false, over: false }; on.push(r); who.want = talk.hard || talk.long ? harder : talk.deep ? deeper : effort;
            turn(who, what, signal, (x) => { take(r); if (won === r) grow(x); }, () => { r.heard = true; begins.push(now() - t1); if (begins.length > 15) begins.shift(); }, count)
              .then((m) => { take(r); if (won === r) yes(m); }, (e) => { r.over = true; if (won ? won !== r : !signal.aborted && on.some((o) => !o.over)) return; if (!won) take(on[0]); no(e); });
          };
          begin(me, content); more();
        });
      };
      onEvent({ kind: 'started', task: text });
      try {
        return await lineJob({ glance, ask, f: form, t, text, context, memory, skills, plans, files, mine, humanChecks, sees: true, hint: asWay(likeIt(text, before ? before() : kept)), known: known ? known() : null, did: (steps, bad) => { went.push(...steps); if (bad) smooth = false; const o = !where && steps.find((s) => s && s.action === 'open' && s.app); if (o) where = String(o.app); }, maxRounds, now, onEvent: (e) => { if (e.kind === 'action' && e.ok) actions++; onEvent(e); }, end: finish, clean, ears });
      } catch (e) { return mine.stopped ? finish('stopped', 'You stopped it.') : mine.late ? finish('failed', `The job took longer than ${Math.round(maxMs / 60000)} minutes.`) : finish('failed', clean(e && e.message) || `${name === 'Claude Code' ? 'Claude' : name} did not answer.`, 'live_error'); }
    },
    steer(x, pictures = [], { aside = false } = {}) { const s = String(x || '').trim(); if (!live || !s) return { ok: false }; live.words.push(s); live.shown.push(...pictures); if (live.heard) live.heard(aside); return { ok: true }; },
    stop() { if (!live) return false; live.stopped = true; live.stop.abort(); Promise.resolve(tools().call('swoopdive_stop', {})).catch(() => {}); return true; },
    close() { shut = true; for (const c of [...thinking]) c.abort(); if (live) this.stop(); const r = ready; ready = null; end(r); },
  };
}
module.exports = { createClaudeLines };
