'use strict';
/**
 * Jobs by any AI service, in the cloud or on this computer: an address, a key where one is needed, and a model that calls
 * functions. It may speak the OpenAI chat format or the Anthropic one. It looks and acts through the same tools as every
 * other client of SwoopDive, in this process: no port, no server. The key goes to that address only, and never into an error text.
 */
const { RULES, lastWord, describe, outcome, goesOn } = require('./claude-driver'); const { checksFor } = require('./human-check');
const { TOOLS, withSay } = require('./mcp');

const formats = require('./formats'); const { createCallReader, MOST } = require('./early'); const { wayOf, likeIt, asHint, asWay, settled } = require('./habits'); const { createUsed } = require('./used'); const { lineJob, TEACH, placeOf, panelOn } = require('./line-driver'); const { ours, begins, BY_TOOL } = require('./guides'); const { HOW } = require('./screen-stream');
const { baseOf, where, nameOf, byEffort, doors } = require('./services');
const zlib = require('zlib');
/** 64 by 64 pixels, red: the only picture that is sent when the connection is tried. */
const RED = (() => {
  const chunk = (type, data) => { const b = Buffer.concat([Buffer.from(type, 'latin1'), data]); const n = Buffer.alloc(4); n.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(b)); return Buffer.concat([n, b, c]); };
  const crc = (b) => { let c = 0xffffffff; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return (c ^ 0xffffffff) >>> 0; };
  const head = Buffer.from([0, 0, 0, 64, 0, 0, 0, 64, 8, 2, 0, 0, 0]); const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(192, Buffer.from([220, 20, 20]))]);
  return { mimeType: 'image/png', data: Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(64).fill(row)))), chunk('IEND', Buffer.alloc(0))]).toString('base64') };
})();
const MOD = process.platform === 'darwin' ? 'cmd' : 'ctrl';
const READING = `
- After every call you get the screen in words: the controls of the window in front and the text on the screen, each with the x,y of its middle, and shapes that have no name (color, form, size, middle). ${HOW} Read answers from it. Click by name; when a name is there more than once, or a thing has none, click at its x,y. When you must see something itself (a photo, a drawing, a colour, an icon without a name of which nothing is guessed either, how things are placed), call swoopdive_step with look: then the picture comes too.
- Formatting is done while you write, never by selecting afterwards, and all in one call. Buttons that are (on) or (off) are clicked by name with on: true or on: false. The line itself ends inside the format: its text ends with \\n. A heading and text, with the names this app shows: {"action":"key","combo":"${MOD}+n"}, {"action":"click","name":"bold","on":true}, {"action":"click","name":"align center","on":true}, {"action":"type","text":"The heading\\n"}, {"action":"click","name":"bold","on":false}, {"action":"click","name":"align left","on":true}, {"action":"type","text":"The first line\\nThe second line"}. Shortcuts that switch back and forth (${MOD}+b, ${MOD}+shift+t) are not for this: nobody knows which way they go. What has no button is in the menus, by name. If it went wrong, do not repair it piece by piece: select all, delete, and write it again this way.
- A form is filled in one call, from the first field to its button: click a field by name and type; a list: click it by name, then its entry by name, {"action":"click","name":"Size"}, {"action":"click","name":"L"}; a number that is there already: click, ${MOD}+a, type. A row of things to click in order goes into one call too.
- Keep the flow: your steps are done while you are still writing them, so give as many as you can foresee in one call, up to 100, also across several screens: name what you will click there, it is waited for. What may or may not come up gets if (or unless); what repeats gets until, and is then repeated without you. End the call only where you have to read something new before you can decide.
- What is too fast for a question to you (a game, something that shows up only for a moment) is done by react: SwoopDive then acts by itself within hundredths of a second. Give it x,y of one of the things, or its color, with times and ms: {"action":"react","x":320,"y":410,"times":6,"ms":30000}; or when: "change" with the place to watch. A 3D game that holds the pointer: turn with dx, dy; walk with key and ms.
- expect is the end of the last thing you wrote, or what only stands there when all is done.
- Write no more than is needed: result and say are one short sentence each.
- No calls just to check: every call is a wait for the user. Put the steps up to the end into one call, with expect and say.`;
/** Some models send the list of steps as text, or the whole call inside it. */
function unpacked(a) {
  if (!a || typeof a.steps !== 'string') return a;
  let x; try { x = JSON.parse(a.steps); } catch (_) { return a; }
  return Array.isArray(x) ? { ...a, steps: x } : x && Array.isArray(x.steps) ? { ...a, ...x } : a;
}
/** For a model without eyes. */
const BLIND = `
- You get no pictures in this job, only the screen in words. When something can only be seen (a photo, a drawing, an icon without a name or a guess) and words and names do not get you there, end with swoopdive_finish and say plainly what is missing. Never guess what a picture shows.`;
/** An error of the service keeps what is known about it: the wrong place at this address, or a reason that no other place would change. */
const failure = (message, o) => Object.assign(new Error(message), o);

/** What a service says of itself in the middle of an answer, and what is over soon: like a connection that broke. */
const PASSES = /overloaded|rate_limit|\bapi_error|server_error|timeout|unavailable|\b(?:408|429|50[0234]|529)\b/i;

const plainFetch = (...a) => fetch(...a);
/** The line to the service stays open between two questions, also when the steps take a while: a new one costs half a second each time. */
let line = null; let made = null; // one for all; null: this program has its own way to the net, and that is left alone
function steadyLine() {
  void globalThis.Response; const d = globalThis[Symbol.for('undici.globalDispatcher.1')] || globalThis[Symbol.for('undici.globalDispatcher.2')]; if (!d || d === made) return line; made = d; line = null;
  const o = d[Object.getOwnPropertySymbols(d).find((k) => k.description === 'options')] || {}; if (d.constructor.name !== 'Agent' || o.connect || o.factory || o.interceptors) return line;
  try { line = new d.constructor({ keepAliveTimeout: 90000, keepAliveMaxTimeout: 600000 }); } catch (_) {} return line;
}
/**
 * @param {object} o
 * @param {string} o.baseUrl @param {string} o.apiKey @param {string} o.model
 * @param {string} [o.format]   'openai' (chat completions) or 'anthropic' (messages)
 * @param {boolean} [o.sees]    false: the model takes no pictures and works from the screen in words
 * @param {function} o.tools    () → createSwoopDiveTools(): call(name, args), begin(name, args)
 * @param {boolean} [o.again]   false: a question whose answer is late is not asked a second time (the faster answer counts; the other may be billed too)
 * @param {boolean} [o.early]   false: the steps wait until the whole answer is there
 * @param {string} [o.hands]    'lines': the model writes one action per line (see line-driver.js); 'calls': it calls functions
 * @param {string} [o.name]     how the service is called in an error
 */
function createChatDriver({ baseUrl, apiKey, model, format = 'openai', sees = true, humanChecks = false, tools, name = '', fetchFn = plainFetch, maxMs = 12 * 3600000, afterMs = 300000, silentMs = 0, wordlessMs = 0, firstMs = 25000, maxRounds = 10000, now = Date.now, retryMs = 800, again = true, early: ahead = true, hands = 'calls', thinks = 'auto' }) {
  const base = baseOf(baseUrl); const who = name || nameOf(base); const own = where(base); const f = formats[format] || formats.openai; const list = withSay(TOOLS); let live = null;
  const quietMs = silentMs || (own ? 300000 : 60000); // a model on this computer may have to be loaded first
  const muteMs = wordlessMs || (own ? 1200000 : 240000); // the line is alive, but no word is written: some services send a sign of life for ever
  const bend = {}; // what this service has refused once, it is not asked for again
  const clean = (t) => { let s = String(t || ''); if (apiKey) s = s.split(apiKey).join('(key)'); return s.replace(/\s+/g, ' ').trim().slice(0, 300); };
  const headers = () => ({ 'content-type': 'application/json', ...f.headers(apiKey, base) });
  const wish = (talk) => (bend.plain ? {} : f.wish(model, thinks === 'high' || (thinks !== 'low' && !!(talk && (talk.hard || talk.long))), ['medium', 'high'].includes(thinks) || !!(talk && talk.muse), thinks === 'medium' || !!(talk && (talk.deep || talk.hard || talk.long)), byEffort(base)));

  let kept = []; // jobs that went well, when nobody else keeps them
  const firsts = []; // how long the first word took, the last times
  let torn = 0; // answers in a row that ended without the word that they have ended: from the third on this service is one that never says it
  const usual = () => { const l = [...firsts].sort((x, y) => x - y); return l.length >= 3 ? l[l.length >> 1] : null; };
  /** One request. `heard` is told at the first word, and says whether this one still counts. */
  function request({ talk, tools, signal, wait, heard, grow, count }) {
    const quiet = new AbortController(); let timer = null; let mute = null; const x = { opened: false, begun: false, late: () => quiet.signal.aborted && !quiet.signal.reason.lost, drop: () => quiet.abort(Object.assign(new Error('another one was faster'), { lost: true })) };
    const alive = (ms = quietMs) => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(new Error('did not open in time')), ms); };
    const wrote = () => { clearTimeout(mute); mute = setTimeout(() => quiet.abort(new Error(`did not answer: it was busy for ${Math.round(muteMs / 60000)} minutes without writing a word`)), muteMs); };
    x.done = (async () => {
      const m = { text: '', calls: [], used: null }; const read = f.read(m); const t0 = Date.now(); let first = true; let size = 0; alive(wait); wrote();
      const take = (j) => { if (j.error || j.type === 'error') { const e = j.error || {}; const t = clean(e.message || (typeof e === 'string' ? e : JSON.stringify(e))); const soon = PASSES.test(`${e.type || ''} ${e.code || ''}`); throw failure(t, { again: soon && !x.begun, cut: soon, door: /endpoint|route/i.test(t) }); } read(j); };
      try {
        const o = { method: 'POST', redirect: 'error', headers: headers(), signal: AbortSignal.any([signal, quiet.signal]), body: JSON.stringify({ ...f.body({ model, talk, tools, bend }), ...wish(talk) }) }; const line = fetchFn === plainFetch ? steadyLine() : null; if (line) o.dispatcher = line;
        const r = await fetchFn(`${base}${f.path}`, o);
        x.opened = true; alive(); const type = r.headers.get('content-type') || '';
        if (!r.ok) throw failure('refused', { answer: { status: r.status, t: clean(await r.text().catch(() => '')) } });
        if (/html/.test(type)) throw failure('This address shows a web page.', { door: true });
        const word = () => { if (!m.heard || !first) return; first = false; firsts.push(Date.now() - t0); if (firsts.length > 15) firsts.shift(); heard(x); };
        if (/json/.test(type)) { take(await r.json()); word(); } else {
          let buf = ''; let over = false; const dec = new TextDecoder();
          const bits = async function* () { for await (const c of r.body) yield dec.decode(c, { stream: true }); yield '\n'; }; // the last line may come without its end
          for await (const c of bits()) {
            alive(); buf += c; let i; let some = false;
            while ((i = buf.indexOf('\n')) >= 0) {
              const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (/^data:\s*\[DONE\]$/.test(l)) over = true; if (!l.startsWith('data:') || over) continue;
              let j; try { j = JSON.parse(l.slice(5)); } catch (_) { continue; } take(j); some = true; if (m.heard) x.spoke = true; if (m.text || m.calls.length || (m.first && m.first())) x.begun = true; // from here on something may have been carried out
            }
            word(); const long = m.text.length + (m.calls.length ? JSON.stringify(m.calls).length : 0); if (long !== size) { size = long; wrote(); }
            if (some && grow && m.heard) grow(m);
          }
          if (m.stop || over || !m.open) torn = 0; else if (++torn < 3) m.stop = 'cut'; // somebody on the way has closed the line, as if that were all
        }
        if (read.end) read.end(); if (!m.heard) throw failure('This address gave no answer that an AI service gives.', { door: true });
        m.calls = m.calls.filter((c) => c && c.name).map((c, i) => ({ ...c, id: c.id || `call_${now()}_${i}` })); return m;
      } catch (e) { throw quiet.signal.aborted && !signal.aborted ? quiet.signal.reason : e; } finally { clearTimeout(timer); clearTimeout(mute); if (count && m.heard) count(m.used); }
    })();
    x.done.catch(() => {}); return x;
  }
  /**
   * One answer of the model: its words and the calls it wants, put together from the stream; `grow` sees it while it is
   * written. When the first word is much later than usual, the question is asked a second time and the faster answer counts.
   */
  /** What is thought out after the end of a job: beside whatever comes next, for a few minutes at most. */
  const thinking = new Set(); const thinksOn = (then) => { const c = new AbortController(); thinking.add(c); const timer = setTimeout(() => c.abort(), afterMs); if (timer.unref) timer.unref(); Promise.resolve(then(c.signal)).catch(() => {}).then(() => { clearTimeout(timer); thinking.delete(c); }); };
  async function ask(talk, signal, tools = list, grow = null, count = null) {
    for (let k = 0, mended = 0, full = 0; ; k++) {
      const all = []; let best = null; let tell = null; const known = new Promise((r) => { tell = r; });
      const send = () => { const x = request({ talk, tools, signal, count, wait: k || own ? quietMs : Math.min(Math.max(firstMs, (usual() || 0) * 2.5), quietMs), heard: (y) => { if (best) return; best = y; for (const z of all) if (z !== y) z.drop(); tell(); }, grow: grow && ((m) => { if (best === x) grow(m); }) }); all.push(x); return x; };
      const one = send(); const u = usual(); let timer = null;
      const slow = own || k || !again ? new Promise(() => {}) : new Promise((r) => { timer = setTimeout(r, u == null ? 6000 : talk.quick ? Math.max(450, u * 1.35) : Math.max(1500, u * 2.5)); }).then(() => 'slow'); // a request that hangs is sent once more: the next one mostly gets through
      let last = one;
      try {
        const how = await Promise.race([one.done.then(() => '', () => ''), known.then(() => ''), slow]);
        if (how === 'slow' && !best && !signal.aborted) { send(); const fell = one.done.then(() => new Promise(() => {}), () => new Promise((r) => { timer = setTimeout(r, Math.max(1500, (u || 0) * 2.5)); })); await Promise.race([known, Promise.allSettled(all.map((x) => x.done)), fell]); }
        last = best || one; return await last.done;
      } catch (e) {
        if (signal.aborted) throw e; const late = last.late(); const net = !e.again && !e.door && !e.answer && !late && (e.cause || e.name === 'TypeError');
        if (e.answer) {
          const { status, t } = e.answer; if (mended++ < 6 && talk.mend(status, t, bend)) { k--; continue; }
          if ([400, 422].includes(status) && (Object.keys(wish()).length || (f === formats.openai && !bend.uncounted))) { bend.plain = true; bend.uncounted = true; k--; continue; }
          const poor = /credit|quota|billing|balance/i.test(t);
          e = failure(`${status} ${/<html|<!doctype/i.test(t) ? '' : t}`.trim(), { status, again: status >= 500 || (status === 429 && !poor), door: ([404, 405, 501].includes(status) && !/model/i.test(t)) || /<html|<!doctype/i.test(t), final: status === 402 || status === 429 || poor, busy: !poor && [429, 503, 529].includes(status) });
        }
        if (late && !last.opened && !k && !own) continue;
        if (e.busy && !last.begun && full++ < 6) { await new Promise((r) => { const t = setTimeout(r, Math.min(8000, retryMs * 2 ** (full - 1))); signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); }); if (signal.aborted) throw e; k--; continue; }
        if (k < 2 && !last.begun && (e.again || net)) { await new Promise((r) => { const t = setTimeout(r, net && !k ? Math.min(60, retryMs) : retryMs * (k + 1)); signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); }); if (signal.aborted) throw e; continue; } // a line that was closed while nobody spoke: at once
        throw failure(clean(net && e.cause ? e.cause.code || e.cause.message : e.message), { status: e.status, door: e.door, final: e.final || late || net, broken: !!((last.spoke && (net || late)) || (last.begun && e.cut)) });
      } finally { clearTimeout(timer); for (const z of all) if (z !== last) z.drop(); }
    }
  }

  return {
    installed: () => true, name: who, model, format, sees, base,
    /** The connection is opened ahead; nothing is said and no picture goes out. */
    warm() { if (!live) fetchFn(`${base}/models`, { headers: f.headers(apiKey, base), redirect: 'error', signal: AbortSignal.timeout(8000), ...(fetchFn === plainFetch && steadyLine() ? { dispatcher: steadyLine() } : {}) }).then((r) => r.arrayBuffer()).catch(() => {}); },
    busy: () => !!live,
    /**
     * Does it answer, does it take pictures? One tiny question about a red square; nothing of the user's screen. A model
     * that calls no functions, or a service that takes none, is asked again in words: a job needs only text. A model of
     * the user's own is also asked whether it can keep all of SwoopDive's rules in mind.
     */
    async test(picture = RED) {
      const t0 = now(); const wait = () => AbortSignal.timeout(own ? 300000 : 45000);
      const answer = (key, what) => [{ name: 'answer', description: 'Your answer', inputSchema: { type: 'object', properties: { [key]: { type: 'string', description: what } }, required: [key] } }];
      let plain = false; let called = false; // plain: no functions here, the answer comes in words
      const said = async (key, what, { text, ...o }, more = []) => {
        const m = await ask(f.talk({ ...o, text: `${text} ${plain ? 'Answer with that one word only.' : 'Answer with the function named answer.'}` }), wait(), plain ? [] : [...more, ...answer(key, what)]).catch((e) => { if (plain || ![400, 404, 422].includes(e.status) || !/\b(?:tools?|functions?)\b/i.test(e.message)) throw e; return null; });
        if (!m) { plain = true; return said(key, what, { text, ...o }); }
        const c = m.calls.find((x) => x.name === 'answer'); if (m.calls.length) called = true; else plain = true; return String(m.calls.length ? (c && formats.object(c.args) || {})[key] || '' : m.text).slice(0, 200);
      };
      let seen = false;
      try { seen = /\bred\b|crimson|scarlet/i.test(await said('color', 'the color of the picture, one English word', { text: 'Which color is this picture?', picture })); } catch (e) { if (![400, 404, 415, 422, 500].includes(e.status) || e.door || !/image|vision|visual|multi-?modal|picture|content|type/i.test(e.message)) throw e; }
      if (!seen && !called && !/paris/i.test(await said('word', 'the capital of France, one word', { text: 'What is the capital of France?' }))) throw new Error('This model did not get through a tiny test, so it cannot work a computer.');
      if (own) { // a local server cuts off what is too long without a word
        const w = `${['blue', 'green', 'quiet', 'early'][now() % 4]}${['harbor', 'lantern', 'meadow', 'anchor'][now() % 3]}`; const r = await said('word', 'the pass word', { system: `${RULES}\nThe pass word is "${w}".${READING}`, text: 'Which pass word stands in the middle of your rules?' }, list);
        if (!r.toLowerCase().replace(/[^a-z]/g, '').includes(w)) throw new Error('This model loses parts of the rules: they do not fit in, or it is too small for this work. Give it a context length of 32,000 or more in the program it runs in, or take a larger model.');
      }
      return { ok: true, model, format, base, sees: seen, calls: !plain, ms: now() - t0 };
    },
    /** @returns {Promise<{ status: 'done'|'stopped'|'failed', message: string, actions: number, ms: number, code?: string }>} */
    async run({ task, context = '', memory = null, skills = null, guides = ours(), plans = null, files = null, onEvent = () => {}, before = null, known = null, ears = null } = {}) {
      const t0 = now(); const text = String(task || '').trim(); let actions = 0; let open = false; let proven = null; let nudged = 0; let misses = 0; const went = []; let smooth = true; let where = '';
      const none = (message) => ({ status: 'failed', message, actions: 0, ms: 0 }); if (live) return none('A job is already running.'); if (!text) return none('Say what SwoopDive should do.');
      const mine = { stop: new AbortController(), words: [], told: [], shown: [], stopped: false, touched: false }; live = mine; let over = false; const used = createUsed(); const asks = (a, b, c, d) => ask(a, b, c, d, (x) => { used.add(x); if (!over) onEvent({ kind: 'usage', used: used.sum() }); }); let t = null; try { t = tools(); } catch (e) { live = null; return { ...none(clean(e && e.message)), touched: false, code: 'live_error' }; } const long = setTimeout(() => { mine.late = true; mine.stop.abort(); }, maxMs);
      let going = null; // the call that is carried out while it is written: { reader, name, open, run }
      const end = async (status, message, code, then = null) => {
        const truth = status === 'done' && t && t.truth ? t.truth(message) : null; if (truth) ({ status, message } = truth); // it says that it has gone out, and it has not (unsent.js)
        clearTimeout(long); const begun = !!(going && going.run); if (begun) going.run.drop().catch(() => {}); going = null; if (open || begun) { try { await t.call('swoopdive_stop', status === 'done' ? { done: true } : {}); } catch (_) {} } live = null;
        const out = { status, message: String(message || '').trim().slice(0, 20000), actions, touched: !!mine.touched || actions > 0, ...((status === 'failed' ? mine.told : []).length + mine.words.length ? { unheard: [...(status === 'failed' ? mine.told : []), ...mine.words.splice(0)] } : {}), ms: now() - t0, used: used.sum(), ...(code ? { code } : {}) }; const way = status === 'done' && smooth && settled(out.message) ? wayOf(went, text) : null; onEvent({ kind: 'ended', ...out }); if (way) { out.way = way; const k = { task: text, app: where, way }; if (!before) kept = [k, ...kept].slice(0, 20); } over = true; if (then) thinksOn(then); return out;
      };
      if (hands === 'lines' && !TEACH.test(text) && typeof t.begin === 'function') {
        onEvent({ kind: 'started', task: text }); open = true;
        try { return await lineJob({ ask: asks, f, t, text, context, memory, skills, guides, plans, files, mine, humanChecks, sees, hint: asWay(likeIt(text, before ? before() : kept)), known: known ? known() : null, did: (steps, bad) => { went.push(...steps); if (bad) smooth = false; const o = !where && steps.find((s) => s && s.action === 'open' && s.app); if (o) where = String(o.app); }, early: ahead, limit: own ? 10000 : 0, maxRounds, now, onEvent: (e) => { if (e.kind === 'action' && e.ok) actions++; onEvent(e); }, end, clean, ears }); } catch (e) { return mine.stopped ? end('stopped', 'You stopped it.') : mine.late ? end('failed', `The job took longer than ${Math.round(maxMs / 60000)} minutes.`) : end('failed', `${who}: ${clean(e && e.message)}`, 'live_error'); }
      }
      const hint = asHint(likeIt(text, before ? before() : kept)); const guide = guides ? guides.forJob(text, { more: BY_TOOL }) : null; let begun = false; // the guide of the program the job names, or that comes to the front: once
      const talk = f.talk({ system: checksFor(RULES, humanChecks) + READING + (sees ? '' : BLIND), pictures: (files && sees && files.pictures) || [], text: [text, (files && files.text) || '', context ? `(${String(context).trim().slice(0, 16000)})` : '', memory && memory.known ? `(${memory.known})` : '', skills && skills.known ? `(${skills.known})` : '', guide ? guide.start() : '', hint].filter(Boolean).join('\n\n'), ...(own ? { limit: 10000 } : {}) }); onEvent({ kind: 'started', task: text });
      // The user has said something: what has not begun is called off. An answer that was begun before their words is not carried out any more, and the AI is asked anew at once.
      const given = () => { const w = mine.words.splice(0); mine.told.push(...w); return w; }; let spoken = false; let cut = null; mine.heard = (aside) => { if (aside || mine.stopped) return; spoken = true; if (t.halt) t.halt(); if (!cut) return; if (going && going.run) { going.off = true; going.run.drop().catch(() => {}); } cut.abort(); }; mine.stop.signal.addEventListener('abort', () => { if (cut) cut.abort(mine.stop.signal.reason); }, { once: true });
      try {
        for (let round = 0; round < maxRounds; round++) {
          going = ahead && typeof t.begin === 'function' ? { reader: null, name: '', run: null, off: false } : null;
          const grow = going && ((m) => {
            const g = going; const c = m.first && m.first(); if (!g || g.off || mine.stopped || !c || !c.name) return;
            if (!g.reader) { if (!/^swoopdive_(?:start|steps)$/.test(c.name)) { g.off = true; return; } g.reader = createCallReader(); g.name = c.name; g.sent = 0; }
            const x = g.reader.feed(c.args); if (x.lost) { g.off = true; return; } if (!x.head || !x.steps.length) return;
            if (!g.run) {
              const h = { ...x.head }; const s = x.steps[0] || {}; const starts = /_start$/.test(g.name);
              // What decides how the steps are meant has to be known: which app, and whether they are done or only shown.
              if (h.show === true || (starts && !open && h.show == null && TEACH.test(text)) || s.action === 'point' || (starts && !h.app && s.action !== 'open')) { g.off = true; return; }
              g.open = starts && open; if (starts && !open && !String(h.task || '').trim()) h.task = text; const app = h.app; if (g.open) { delete h.app; delete h.task; }
              g.run = t.begin(g.open ? 'swoopdive_steps' : g.name, h); mine.touched = true; g.t0 = now(); if (g.open && app) g.run.push({ action: 'open', app });
            }
            for (; g.sent < x.steps.length; g.sent++) g.run.push(x.steps[g.sent]);
          });
          if (mine.shown.length) { const more = mine.shown.splice(0); if (sees) talk.show(more); }
          spoken = false; const c1 = cut = new AbortController(); if (mine.stop.signal.aborted) c1.abort(mine.stop.signal.reason); let m = null; try { m = await asks(talk, c1.signal, list, grow); } catch (e) { if (!spoken || mine.stopped) throw e; } finally { cut = null; }
          if (!m) {
            const g = going; going = null; if (!g || !g.run) { talk.user(given()); continue; }
            const r = await g.run.drop(); if (mine.stopped) return await end('stopped', 'You stopped it.'); const said = r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n'); const did = g.reader.steps.slice(0, g.run.begun ? Math.max(0, g.run.begun() - (g.open && g.sent && g.run.begun() > g.reader.steps.length ? 1 : 0)) : 0); const o = outcome(said);
            for (const s of did) { if (s.action !== 'look') actions++; onEvent({ kind: 'action', command: describe(s), ms: null, ok: true }); } went.push(...did); smooth = false; open = !(o && o.over); if (o && o.over) { proven = { status: o.over, message: o.message }; if (o.over === 'stopped') return await end('stopped', 'You stopped it.'); }
            talk.user([`(The user has said something while you were writing, so the call was called off. ${said}${r.screen ? `\n\n${r.screen}` : ''})`, ...given()]); continue;
          }
          mine.told = []; if (m.text.trim()) onEvent({ kind: 'model_text', text: m.text });
          talk.answer(m); if (m.stop === 'refusal' || m.stop === 'content_filter') return await end('failed', `The AI declined to go on with this job.${m.text.trim() ? ` ${m.text.trim()}` : ''}`);
          if (!m.calls.length) {
            if (mine.words.length) { talk.user(given()); continue; }
            if (open && nudged++ < 2) { talk.user(['(The job is still open. When it is finished, call swoopdive_finish with the words on the screen that prove it; if not, go on with the next step.)']); continue; }
            const done = proven ? proven.status === 'done' : !open; const why = done && t.doubt ? await t.doubt(m.text) : ''; if (why) { talk.user([`(${why})`]); continue; } return await end(done ? 'done' : 'failed', m.text || (proven && proven.message) || (done ? 'Done.' : 'The job was not finished.'));
          }
          let picture = null; let wanted = false; const results = [];
          for (const c of m.calls) {
            let a = null; try { a = unpacked(JSON.parse(c.args || '{}')); } catch (_) {} const known = list.some((x) => x.name === c.name); let t1 = now(); let r;
            const run = c === m.calls[0] && going ? going.run : null; if (spoken && !run) { results.push({ id: c.id, said: 'Not done: the user has said something meanwhile, and their words count now.', screen: '', isError: false }); continue; } if (run) { const l = a && Array.isArray(a.steps) ? a.steps : []; for (let i = going.sent; i < l.length; i++) run.push(l[i]); t1 = run.t0; going = null; }
            const asked = guides && a && !Array.isArray(a) ? guides.asked(a) : { text: '', only: false }; if (asked.only && !run) { results.push({ id: c.id, said: asked.text, screen: '', isError: false }); continue; }
            // The job is over and proven already, and this is only the closing sentence.
            if (c.name === 'swoopdive_finish' && !open && proven && proven.status === 'done' && a && String(a.say || '').trim()) { const why = t.doubt ? await t.doubt(a.say) : ''; if (why) { results.push({ id: c.id, said: why, screen: '', isError: false }); continue; } return await end('done', a.say); }
            if (a && !Array.isArray(a) && c.name === 'swoopdive_start' && !String(a.task || '').trim()) a.task = text; // some models leave it out: it is known here
            // Another start in the middle of the job is its next part.
            if (a && open && c.name === 'swoopdive_start' && (a.app || Array.isArray(a.steps))) { c.name = 'swoopdive_steps'; a = { ...a, steps: [...(a.app ? [{ action: 'open', app: a.app }] : []), ...(Array.isArray(a.steps) ? a.steps : [])].slice(0, MOST) }; delete a.app; delete a.task; }
            if (run && (!a || typeof a !== 'object' || Array.isArray(a))) { r = await run.drop(); open = true; } else if (!a || typeof a !== 'object' || Array.isArray(a) || !known) r = { isError: true, content: [{ type: 'text', text: known ? 'The arguments were no valid JSON object. Send the call again.' : `There is no function ${c.name}.` }] };
            else if (/_steps?$/.test(c.name) || a.app || Array.isArray(a.steps)) mine.touched = true;
            if (!r) r = await (run ? run.end({ ...a, steps: undefined }) : t.call(c.name, a)) || { isError: true, content: [{ type: 'text', text: 'Not done.' }] };
            if (mine.stopped) return await end('stopped', 'You stopped it.');
            const said = r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n'); const pic = r.content.find((x) => x.type === 'image'); if (pic) picture = pic;
            // Words are enough as long as they say something; the picture goes along when it was asked for, when there is little to read, and after a second miss.
            misses = r.hand ? misses : r.isError ? misses + 1 : 0; if (!r.screen || !r.rich || r.look || r.drawn || misses > 1 || (a && (a.action === 'look' || (Array.isArray(a.steps) && a.steps.some((s) => s && s.action === 'look'))))) wanted = true;
            const steps = a ? [...(/_start$/.test(c.name) && a.app ? [{ action: 'open', app: a.app }] : []), ...(Array.isArray(a.steps) ? a.steps : /_step$/.test(c.name) ? [a] : [])] : [];
            if (r.isError || goesOn(said)) smooth = false; went.push(...steps); if (a && a.app && !where) where = String(a.app);
            const failedAt = r.isError || goesOn(said) ? Number((/^Step (\d+) of/.exec(said) || [0, 1])[1]) - 1 : Infinity;
            for (const [i, s] of steps.entries()) { if (i > failedAt || !s) break; const ok = i < failedAt; if (ok && s.action !== 'look') actions++; onEvent({ kind: 'action', command: describe(s), ms: i === steps.length - 1 ? now() - t1 : null, ok, ...(ok ? {} : { why: clean(said) }) }); }
            const o = outcome(said);
            if (o && o.over) { open = false; proven = { status: o.over, message: o.message }; if (o.over === 'stopped') return await end('stopped', 'You stopped it.'); const last = lastWord(c.name, a, text); if (o.over === 'done' && last && !mine.words.length) return await end('done', last); } else if (o) { open = true; proven = null; }
            begun = begun || begins(c.name, a); const at = guide && open && !r.waiting ? placeOf(r.screen) : null; const more = [asked.text, guide && at ? guide.at({ ...at, panel: panelOn(r.screen) }, begun) : ''].filter(Boolean).join('\n\n');
            results.push({ id: c.id, said: `${said}${!sees && !r.screen && pic ? ' (Nothing on it could be read as words.)' : ''}${more ? `\n\n${more}` : ''}`, screen: r.screen || '', whole: r.whole, isError: !!r.isError });
          }
          talk.results(results, sees && wanted ? picture : null, given());
        }
        return await end('failed', 'The job took too many steps.');
      } catch (e) {
        if (mine.stopped) return end('stopped', 'You stopped it.'); if (mine.late) return end('failed', `The job took longer than ${Math.round(maxMs / 60000)} minutes.`);
        return end('failed', `${who}: ${clean(e && e.message)}`, 'live_error');
      }
    },
    steer(text, pictures = [], { aside = false } = {}) { const t = String(text || '').trim(); if (!live || !t) return { ok: false }; live.words.push(t); live.shown.push(...pictures); if (live.heard) live.heard(aside); return { ok: true }; },
    stop() { if (!live) return false; const mine = live; mine.stopped = true; mine.stop.abort(); Promise.resolve(tools().call('swoopdive_stop', {})).catch(() => {}); return true; },
    close() { for (const c of [...thinking]) c.abort(); if (live) this.stop(); },
    /** One short question beside a job: no tools, no picture, only words. */
    async question(text, { rules = '', ms = 45000, onText = null } = {}) { const talk = f.talk({ system: rules, text }); talk.quick = true; const m = await ask(talk, AbortSignal.timeout(ms), [], onText && ((x) => { if (x && x.text) onText(x.text); })); return m.text.trim(); },
  };
}

/**
 * Finds out how an address is spoken to: the places and formats it may answer at are tried with the little test, the
 * likely one first. → { ok, format, base, sees, model, ms, name }, or throws what stood in the way.
 */
async function findDoor({ baseUrl, apiKey = '', model, ...rest }) {
  let best = null;
  for (const d of doors(baseUrl, apiKey)) {
    const c = createChatDriver({ ...rest, baseUrl: d.base, apiKey, model, format: d.format });
    try { return { ...(await c.test()), name: c.name }; } catch (e) { if (/^This model /.test(e.message) || e.final) throw e; if (!best || (best.door && !e.door)) best = e; }
  }
  throw best.door ? new Error('No AI service answers at this address, neither in the OpenAI nor in the Anthropic format. Look at the address again.') : best;
}

/** The models of the service that write text, the seeing ones first, as far as it says so; with `detail` as { id, name, sees: true, false or null }. Both formats keep their list at the same place. */
async function listModels({ baseUrl, apiKey = '', detail = false, fetchFn = (...a) => fetch(...a) }) {
  let last = null; const seen = new Set(); const hide = (t) => String(t || '').split(apiKey || '\u0000').join('(key)').replace(/\s+/g, ' ').slice(0, 200);
  for (const d of doors(baseUrl, apiKey)) {
    const at = `${d.format} ${d.base}`; if (seen.has(at)) continue; seen.add(at); const f = formats[d.format];
    try {
      const r = await fetchFn(`${d.base}/models${d.format === 'anthropic' ? '?limit=200' : ''}`, { headers: f.headers(apiKey, d.base), redirect: 'error', signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`${r.status} ${hide(await r.text().catch(() => ''))}`);
      const j = await r.json(); const all = (Array.isArray(j) ? j : Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : []).filter((m) => m && typeof m.id === 'string'); if (!all.length && d !== doors(baseUrl, apiKey).pop()) { last = new Error('The service lists no models.'); continue; }
      const eyes = (m) => { const i = m.input_modalities || (m.architecture && m.architecture.input_modalities); if (Array.isArray(i)) return i.includes('image'); const c = m.capabilities; const v = c && (c.image_input ? c.image_input.supported : c.vision); return typeof v === 'boolean' ? v : null; };
      const works = (m) => { const o = m.output_modalities || (m.architecture && m.architecture.output_modalities); return !/embed|whisper|tts|rerank|moderation|guard|(?:^|[/-])(?:gpt-image|nano-banana|seedream|seedance|dall-e|imagen)/i.test(m.id) && !(Array.isArray(o) && !o.includes('text')); };
      const ok = all.filter(works); return [...ok.filter((m) => eyes(m) !== false), ...ok.filter((m) => eyes(m) === false)].slice(0, 1000).map((m) => { const id = m.id.slice(0, 120); return detail ? { id, name: String(m.name || m.display_name || '').replace(/\s+/g, ' ').trim().slice(0, 120), sees: eyes(m) } : id; });
    } catch (e) { last = e.cause ? new Error(e.cause.code || e.cause.message) : e; if (e.cause) break; }
  }
  throw last;
}
module.exports = { createChatDriver, findDoor, listModels, baseOf };
