'use strict';
/**
 * Carries out the steps of a job without an AI, one after the other. It knows nothing of the screen, of files or of windows itself: `hands` does what is done on the screen (through the same
 * engine and the same gate as every other job), `files` what is done on the disk, and the rest is given in. Where it stops it can go on: the place in the list, every loop and every value stay.
 */
const W = require('./words'); const { key } = W; const { means } = require('./steps'); const { Stuck } = require('./files');
const SCREEN = new Set(['open', 'click', 'point', 'type', 'secret', 'key', 'pick', 'tick', 'scroll', 'close', 'quit', 'quick', 'paste']); const TRIES = [1000, 2000]; const DEEP = 6; const LOOPS = 100000;
const two = (n) => String(n).padStart(2, '0');
const stuck = (why, more = {}) => Object.assign(new Stuck(why), more);

/**
 * `o`: hands { do(step), shows(text), read(step), rest() }, files, sleep, now, clipboard { read, write }, say(text), tell(text), me(text) → 'go' or 'stop', ai(text) → { ok, why }, job(name) →
 * { id, name, steps } or null, mayDelete(path) → true, false or { why }, event({ at, how, why, text, n, of }), stopped() → true when the user stopped it.
 */
function createRun(o) {
  const sleep = o.sleep || ((ms) => new Promise((r) => { setTimeout(r, ms); })); const now = o.now || (() => new Date()); const stopped = o.stopped || (() => false); const event = o.event || (() => {}); const tries = o.tries || TRIES; const values = new Map(); const stack = []; const log = []; const moved = []; let count = 0; let last = ''; let comma = false;
  const rest = async (ms) => { for (const t0 = Date.now(); !stopped();) { const left = ms - (Date.now() - t0); if (left <= 0) return; await sleep(Math.min(left, 250)); } };
  const built = (k) => { const d = now(); return { date: () => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, time: () => `${two(d.getHours())}:${two(d.getMinutes())}`, year: () => String(d.getFullYear()), month: () => two(d.getMonth() + 1), day: () => two(d.getDate()), weekday: () => new Intl.DateTimeFormat(o.locale || 'en', { weekday: 'long' }).format(d), 'new line': () => '\n', tab: () => '\t' }[k]; };
  const loopOf = () => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].vars) return stack[i]; return null; };
  function get(k) { for (let i = stack.length - 1; i >= 0; i--) { const v = stack[i].vars; if (v && Object.hasOwn(v, k)) return v[k]; } if (values.has(k)) return values.get(k); const b = built(k); return b ? b() : undefined; }
  const miss = (n) => { const l = loopOf(); throw stuck(l && l.names ? `The table has no column “${n}”. It has: ${l.names.join(', ')}.` : `{${n}} has no value yet.`); };
  let clip = ''; const usesClip = (t) => W.valuesIn(t).some((n) => key(n) === 'clipboard');
  /** A text with its values. What came out of a table or a page is only text: it is never read as a step. */
  const T = (t) => W.fill(t, (k) => (k === 'clipboard' ? clip : get(k)), miss);
  const KEEP = new Set(['kind', 'at', 'lang', 'unit', 'what', 'how', 'way', 'body', 'other', 'type', 'only', 'by', 'steps', 'combo', 'then', 'test', 'until']);
  const filled = (x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === 'string' && !KEEP.has(k) && !(k === 'into' && ['read', 'readFile', 'set', 'add'].includes(x.kind)) && !(k === 'from' && x.kind === 'read') ? T(v) : v]));

  async function holds(t, { once = false } = {}) {
    if (t.shows !== undefined) { const r = await o.hands.shows(T(t.shows)); if (r && r.stopped) return null; if (r && r.why) throw stuck(r.why); const on = r === true || !!(r && r.on); return t.not ? !on : on; }
    if (t.file !== undefined) { const s = await o.files.stat(T(t.file)); void once; return t.not ? !s : !!s; }
    const v = String(get(key(t.value)) === undefined ? miss(t.value) : get(key(t.value))); if (t.how === 'empty') return (v.trim() === '') !== t.not; const to = T(t.to); if (t.how === 'more' || t.how === 'less') { const [a, b] = [W.amount(v), W.amount(to)]; if (Number.isNaN(a) || Number.isNaN(b)) throw stuck(`“${(Number.isNaN(a) ? v : to).slice(0, 60)}” is not a number.`); return t.how === 'more' ? a > b : a < b; }
    const same = (a, b) => W.fold(a) === W.fold(b) || (/^-?[\d.,\s]+$/.test(a) && /^-?[\d.,\s]+$/.test(b) && W.amount(a) === W.amount(b)); return (t.how === 'is' ? same(v, to) : W.fold(v).includes(W.fold(to))) !== t.not;
  }
  async function awaits(x) {
    const file = x.test.file !== undefined; const most = (x.most || (file ? 3600 : 60)) * 1000; const t0 = Date.now(); let size = -1; let yes = 0;
    for (;;) {
      const ok = await holds(x.test); if (ok === null || stopped()) return; if (ok && file && !x.test.not) { const s = await o.files.stat(T(x.test.file)); if (s && s.size === size && (s.size > 0 || yes > 1)) return; yes++; size = s ? s.size : -1; } /* a file that is still growing is not there yet */ else if (ok) { if (!x.test.not || ++yes > 1) return; } else yes = 0;
      if (Date.now() - t0 >= most) throw stuck(file ? `${T(x.test.file)} ${x.test.not ? 'was still there' : 'did not come'} within ${Math.round(most / 60000) || 1} min.` : `“${T(x.test.shows === undefined ? `{${x.test.value}}` : x.test.shows)}” ${x.test.not ? 'did not go away' : 'did not show'} within ${most < 90000 ? `${Math.round(most / 1000)} s` : `${Math.round(most / 60000)} min`}.`);
      await rest(Math.min(file ? 1000 : ok && x.test.not ? 300 : 500, Math.max(50, most - (Date.now() - t0))));
    }
  }
  /** What a loop goes through. */
  async function items(x) {
    const from = T(x.from); const one = !/\n/.test(from.trim()); const isFile = async (p) => { if (!one || !W.isPath(p)) return false; const s = await o.files.stat(p); return !!s && !s.isDirectory(); };
    if (x.of === 'file') { const l = await o.files.list(o.files.place(from), x.only); return { list: l.map((f) => ({ [x.as ? key(x.as) : 'file']: f, file: f, 'file name': /[^\\/]*$/.exec(f)[0], 'file ending': (/\.([^.\\/]+)$/.exec(f) || ['', ''])[1], 'file date': null })), dates: true }; }
    if (x.of === 'row') { const t = !x.inline && one && W.isPath(from) ? await o.files.text(o.files.place(from)) : from; const { names, rows } = o.files.table(t, one && W.isPath(from) ? from : 'The table'); return { names, list: rows.map((r) => Object.fromEntries([...names.map((n, i) => [key(n), r[i] === undefined ? '' : r[i]]), ['row', r.join(', ')]])) }; }
    const t = !x.inline && (await isFile(from)) ? await o.files.text(o.files.place(from)) : (W.isPath(from) && one && !x.inline ? (() => { throw stuck(`${from} is not there.`); })() : from); const l = (/\n/.test(t.trim()) ? t.split(/\r?\n/) : /[;,]/.test(t) && !(await isFile(from)) ? t.split(/\s*[;,]\s*/) : [t]).map((s) => s.trim()).filter(Boolean); if (l.length > LOOPS) throw stuck(`That are ${l.length} lines. More than ${LOOPS} at once do not work.`); return { list: l.map((s) => ({ line: s, ...(x.as ? { [key(x.as)]: s } : {}) })) };
  }
  const enter = (f) => { f.k = -1; f.next = async () => { if (f.k + 1 >= f.items.length) return false; f.k++; const v = { ...f.items[f.k], number: String(f.k + 1) }; if (f.dates) { try { v['file date'] = o.files.day(await o.files.dateOf(v.file)); } catch (_) { v['file date'] = ''; } } f.vars = v; return true; }; };

  const D = {
    ask() {}, wait(x) { const s = x.unit ? W.amount(T(x.s)) * x.unit : x.s; if (!(s >= 0) || s > 86400) throw stuck(`“${T(String(x.s))}” is no time to wait.`); return rest(s * 1000); }, await: awaits, set(x) { values.set(key(x.into), T(x.text)); }, stop(x) { stack.length = 0; last = T(x.text || ''); return 'end'; },
    async until(x) { const [h, m] = x.clock.split(':').map(Number); await o.hands.rest(); for (;;) { const d = now(); if (stopped() || (d.getHours() === h && d.getMinutes() === m) || (x.t0 && d.getHours() * 60 + d.getMinutes() > h * 60 + m && x.t0 < h * 60 + m)) { delete x.t0; return; } if (x.t0 === undefined) x.t0 = d.getHours() * 60 + d.getMinutes(); await rest(Math.min(o.tick || 5000, 5000)); } },
    add(x) { const a = T(x.text); const n = W.amount(a); const was = String(get(key(x.into))); const b = W.amount(was || '0'); if (Number.isNaN(n)) throw stuck(`“${a.slice(0, 60)}” is not a number.`); if (/\d,\d{1,2}(?!\d)/.test(a)) comma = true; const s = Math.round((n + (b || 0)) * 1e6) / 1e6; values.set(key(x.into), comma ? s.toFixed(2).replace('.', ',') : String(s)); },
    next() { for (let i = stack.length - 1; i >= 0; i--) if (stack[i].next) { stack.length = i + 1; stack[i].i = stack[i].list.length; return 'jump'; } throw stuck('“Next one” only works inside of a loop.'); },
    async me(x) { await o.hands.rest(); const a = await o.me(T(x.text)); if (o.hands.free) o.hands.free(); if (a !== 'go') return 'halt'; return undefined; }, async say(x) { const ok = await o.say(T(x.text)); if (ok === false) event({ note: 'The voice does not work here, so it was not said aloud.' }); }, async tell(x) { last = T(x.text) || 'It is done.'; await o.tell(last); },
    async copy(x) { if (x.text !== undefined) { await o.clipboard.write(T(x.text)); return; } if (x.all) await hand({ kind: 'key', combo: 'cmd+a' }); await hand({ kind: 'copy' }); },
    async read(x) { const r = await again(() => o.hands.read(filled(x))); if (!r) return; let t = String(r.text || '').trim(); if (x.number) { const m = /-?\d[\d.,' \u00a0\u202f]*\d|-?\d/.exec(t); if (!m) throw stuck(`There is no number beside “${T(x.name)}”: it says “${t.slice(0, 60)}”.`); t = m[0].trim(); } values.set(key(x.into), t); }, async readFile(x) { values.set(key(x.into), (await o.files.text(o.files.place(T(x.path)), 5e6)).replace(/\r?\n$/, '')); },
    async ai(x) { if (!o.ai) throw stuck('This step needs an AI, and none is set up.'); await o.hands.rest(); const r = await o.ai(T(x.text)); if (o.hands.free) o.hands.free(); if (stopped()) return; if (!r.ok) throw stuck(r.why || 'The AI did not get it done.'); },
    mkdir: (x) => o.files.mkdir(T(x.path)), copyFile: (x) => o.files.copyFile(T(x.path), T(x.to), x.into), moveFile: (x) => o.files.moveFile(T(x.path), T(x.to), x.into), rename: (x) => o.files.rename(T(x.path), T(x.to)), sort: (x) => o.files.sort(T(x.path), x.by, { lang: x.lang || 'en', go: () => !stopped() }), dated: (x) => o.files.dated(T(x.path), x.only, { go: () => !stopped() }),
    async trash(x) { const p = T(x.path); const may = o.mayDelete ? await o.mayDelete(p) : true; if (may !== true) throw stuck((may && may.why) || `You did not want ${p} to be deleted.`, { no: true }); return o.files.trash(p); },
    write(x) { if (x.how === 'new') return o.files.writeNew(T(x.path), T(x.text)); if (x.how === 'line') return o.files.addLine(T(x.path), T(x.text)); const sep = (/[;\t]|,/.exec(x.text.replace(/\{[^{}]*\}/g, '')) || [','])[0]; const cells = x.text.split(sep).map((c) => c.trim()); return o.files.addRow(T(x.path), cells.map(T), cells.every((c) => W.isValue(c)) ? cells.map((c) => W.isValue(c)) : null, sep); },
  };
  /** Done, or tried again when something was not there yet: a moment later, and once more. What has been done in part is not done twice. */
  async function again(f) {
    for (let i = 0; ; i++) { const r = await f(); if (stopped() || (r && r.stopped)) return null; if (r && r.ok) return r; const why = (r && r.why) || 'That did not work.'; if (!r || !r.missing || i >= tries.length) throw stuck(why, { tries: i + 1, ...(r && r.held ? { held: r.held } : {}) }); event({ waits: true, why }); await rest(tries[i]); if (stopped()) return null; }
  }
  const hand = (x) => again(() => o.hands.do(x));

  /** One step. 'halt': the user has it now; 'jump': the place in the list has been set. */
  async function one(x, top) {
    if (['type', 'copy', 'tell', 'say', 'set', 'write', 'pick', 'open', 'click'].includes(x.kind) && [x.text, x.to, x.name].some(usesClip)) clip = String(await o.clipboard.read());
    if (x.kind === 'if') { const ok = await holds(x.test); if (ok === null) return undefined; top.i++; const list = ok ? x.body : x.other; if (list.length) stack.push({ list, i: 0, at: x.at }); return 'jump'; }
    if (x.kind === 'repeat') { const f = { list: x.body, i: 0, at: x.at, vars: {} }; const n = x.until ? x.most : typeof x.times === 'number' ? x.times : W.amount(T(x.times)); if (!(n >= 0) || n > LOOPS) throw stuck(`“${T(String(x.times))}” is no number of times.`); f.k = 0; f.next = async () => { if (x.until) { const ok = await holds(x.until); if (ok === null || ok) return false; if (f.k >= n) throw stuck(`After ${n} times it was still not so: ${means({ kind: 'if', test: x.until }).replace('Does the next steps only if ', '')}.`); } else if (f.k >= n) return false; f.k++; f.vars = { number: String(f.k) }; return true; }; f.of = x.until ? 0 : n; top.i++; f.i = f.list.length; stack.push(f); return 'jump'; }
    if (x.kind === 'each') { const { list, names = null, dates = false } = await items(x); const f = { list: x.body, i: x.body.length, at: x.at, items: list, names, dates, vars: null, of: list.length }; enter(f); top.i++; stack.push(f); if (!list.length) event({ note: 'There is nothing in it, so these steps are left out.' }); return 'jump'; }
    if (x.kind === 'job') { const name = T(x.name); const j = o.job && o.job(name); if (!j) throw stuck(`There is no job of yours called “${name}”.`); const chain = stack.filter((f) => f.job).map((f) => f.job); if (chain.includes(j.id) || j.id === o.id) throw stuck(`“${j.name}” would start itself again and again.`); if (chain.length >= DEEP) throw stuck('Too many jobs inside of each other.'); if (j.why) throw stuck(j.why); top.i++; stack.push({ list: j.steps, i: 0, at: x.at, job: j.id, name: j.name }); return 'jump'; }
    if (SCREEN.has(x.kind)) { const f = filled(x); if (x.kind === 'open') { const l = loopOf(); f.again = !!l && l.k > (l.items ? 0 : 1) && l.list.some((y) => !['open', 'wait', 'await'].includes(y.kind)); } if (x.kind === 'type') f.lit = !W.valuesIn(x.text).length; await hand(f); return undefined; } const r = await D[x.kind](x); if (r && r.moved) moved.push(...r.moved); return typeof r === 'string' ? r : undefined;
  }
  async function go() {
    const t0 = Date.now(); const end = (status, more = {}) => ({ status, ok: status === 'done', done: count, ms: Date.now() - t0, text: last, log, moved, ...more });
    while (stack.length) {
      if (stopped()) return end('stopped'); const top = stack[stack.length - 1]; const inJob = [...stack].reverse().find((f) => f.job); const lineAt = (x) => { const i = stack.findIndex((f) => f.job); return i < 0 ? x.at : stack[i].at; }; let x = null; const at0 = Date.now();
      try {
        if (top.i >= top.list.length) { if (top.next) { const more = await top.next(); if (stopped()) return end('stopped'); if (more) { top.i = 0; event({ loop: true, n: top.k + (top.items ? 1 : 0), of: top.of, at: top.at }); if (!top.list.length) top.i = 0; continue; } } stack.pop(); continue; }
        x = top.list[top.i]; const at = lineAt(x); event({ at, how: 'now', text: tellOf(x), ...(inJob ? { in: inJob.name } : {}) }); const r = await one(x, top); if (stopped()) return end('stopped', { at }); if (r === 'halt') return end('stopped', { at }); if (r === 'end') { count++; log.push({ at, ok: true, ms: Date.now() - at0 }); event({ at, how: 'held' }); break; } if (r !== 'jump') { top.i++; count++; } log.push({ at, ok: true, ms: Date.now() - at0 }); if (log.length > 5000) log.splice(0, 1000); event({ at, how: 'held', kind: x.kind });
      } catch (e) {
        if (!(e instanceof Stuck)) throw e; if (e.moved) moved.push(...e.moved); const at = x ? lineAt(x) : top.at; log.push({ at, ok: false, ms: Date.now() - at0, why: e.message }); event({ at, how: 'stuck', why: e.message }); return end('stuck', { at, why: e.message, tries: e.tries || 1, ...(e.held ? { held: e.held } : {}), step: x ? tellOf(x) : '' });
      }
    }
    return end('done');
  }
  /** What the bar says of this step. Never a value that was asked for as a secret. */
  const tellOf = (x) => { try { const keep = secrets.size ? (k) => (secrets.has(k) ? '•••' : k === 'clipboard' ? '…' : get(k)) : (k) => (k === 'clipboard' ? '…' : get(k)); const f = (t) => W.fill(t, keep, (n) => `{${n}}`); const y = {}; for (const [k, v] of Object.entries(x)) y[k] = typeof v === 'string' && !KEEP.has(k) ? f(v) : v; if (['read', 'readFile', 'set', 'add'].includes(x.kind)) y.into = x.into; return means(y); } catch (_) { return ''; } }; const secrets = new Set();
  return {
    /** From the first step. `from`: from this line on; what is above it is left out, and a loop around it begins with its first. */
    async run(steps, { values: given = {}, secret = [], from = -1 } = {}) {
      values.clear(); stack.length = 0; count = 0; for (const [k, v] of Object.entries(given)) values.set(key(k), String(v == null ? '' : v)); secrets.clear(); for (const s of secret) secrets.add(key(s)); const root = { list: steps, i: 0 }; stack.push(root); const put = (f) => { const i = f.list.findIndex((x, n) => x.at >= from || (f.list[n + 1] ? f.list[n + 1].at > from : (x.body || []).length && [...x.body, ...(x.other || [])].some((y) => y.at >= from))); f.i = i < 0 ? f.list.length : i; };
      if (from >= 0) put(root); return go();
    },
    /** Once more at the step where it stopped, with everything it knew. */
    goOn: ({ skip = false } = {}) => { if (skip && stack.length) stack[stack.length - 1].i++; return go(); }, get stands() { return stack.length > 0; }, known: () => Object.fromEntries([...values].filter(([k]) => !secrets.has(k))), moved,
  };
}
module.exports = { createRun, SCREEN };
