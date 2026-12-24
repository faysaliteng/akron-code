'use strict';
/**
 * A job in the hand language: the model reads the screen as a text that goes on and writes one action per line, which
 * is carried out as soon as the line ends. No functions, so every model that can write can work, and a question is a
 * sixth as long. The screen is there with the very first question: the job starts at once, without asking what to look at.
 */
const { RULES, lastWord, describe, outcome } = require('./claude-driver');
const { HANDS, createLineReader } = require('./hand-lines'); const { HOW } = require('./screen-stream');

/** What the owner's rules say about passwords, codes and checks holds in this language word for word. */
const OWN = RULES.split('\n').filter((l) => /^- (?:A password field is yours|See it through|Do only what the job says)/.test(l)).map((l) => l.replace(/call swoopdive_step with action mail/g, 'write a step with action mail')).join('\n');
const LINES = `You are SwoopDive. You use the user's own computer for them, in any app and any browser. The screen comes to you as text and you answer with what the hands do next.
- The user's message is the job and the permission for it. Never ask back; when something is open, take the most likely meaning and go on.
- ${HOW} Every line of it is one thing: its name, its kind, the x,y of its middle.
- Do not think it over first: the first line is written at once. Only a sum or an order that has to be worked out is thought about, and shortly.
- Write at once, without a word before it, every action that is already clear, up to the point where you must read something that is not on the screen yet. The next screen comes by itself after your last line; when the job goes on, just go on. A form is filled in one answer, from its first field to its button.
- The user already has things open. Begin clean where something of before is in the way: key escape in Calculator before a sum, a new tab in the browser, a new document for a new text. A web address is typed in the address bar: key ${process.platform === 'darwin' ? 'cmd' : 'ctrl'}+l, then type it with \\n.
${OWN}
- Write done only with words that prove the result and that stand on the screen, or will surely stand there after your lines. When the user wants to know something, read it first, then write done with the answer itself in the sentence. The sentence is in the user's language, short, without markup; only when they asked for a list or a text it is as long as that, over several lines. A question that needs no computer is answered with done | and the sentence, nothing before the |.

${HANDS}

A step that has more to it is one line of JSON:
{"action":"react","x":320,"y":410,"when":"change","ms":30000}   once, as soon as something changes at that place
{"action":"turn","dx":300,"dy":0}   a 3D game that holds the pointer; {"action":"key","combo":"w","ms":800} holds a key
{"action":"click","x":511,"y":413,"hold":"shift"}   {"action":"type","password":"new","user":"kim@example.com"}   {"action":"type","password":"saved"}   {"action":"mail","mail":"new"}`;
const BLIND = '\n- You get no pictures in this job, only the screen in words. When something can only be seen and words do not get you there, write stop and say plainly what is missing. Never guess what a picture shows.';
/** For somebody who wants to be shown how it is done, the other way of working is made. */
const TEACH = /\b(?:show|teach|guide|walk) (?:me|us)\b|\bhow (?:do|can|to)\b|zeig|wie (?:kann|mache|geht)|montre[- ](?:moi|nous)|\bcomment (?:puis|peut|peux|pouvons|faire|on fait|je fais)\b|mu[eé]stra(?:me|nos)|\bc[oó]mo (?:puedo|se|hago|hacer|podemos)\b/i;

/** Thoughts that a model writes into its answer are no lines; as long as one is open, nothing counts. */
const spoken = (t) => { const s = String(t || ''); const h = s.trimStart().toLowerCase(); if (!/^<think(?:ing)?>/.test(h)) return h && ('<think>'.startsWith(h) || '<thinking>'.startsWith(h)) ? '' : s; const e = /<\/think(?:ing)?>/i.exec(s); return e ? s.slice(e.index + e[0].length) : ''; };
/** What the tools say, for somebody who knows no tools. */
const plain = (t) => String(t).replace(/Picture \S+, \d+×\d+ pixels\.?/g, '').replace(/,? then call swoopdive_finish/g, ', then write done').replace(/Call swoopdive_step with "look" to wait(?: on| for it)?\.?/g, 'Write look to wait on.').replace(/swoopdive_finish/g, 'done').replace(/swoopdive_stop/g, 'stop').replace(/swoopdive_steps?|swoopdive_start/g, 'the next lines').replace(/\b\d+ steps? done\. (?=Done\.)/g, '').replace(/\s+/g, ' ').trim();

async function lineJob({ ask, f, t, text, context = '', mine, sees = true, hint = '', did = () => {}, early = true, limit, maxRounds, now, onEvent, end, clean }) {
  const talk = f.talk({ system: LINES + (sees ? '' : BLIND), text: [text, context ? `(${String(context).trim().slice(0, 16000)})` : '', hint].filter(Boolean).join('\n\n'), ...(limit ? { limit } : {}) });
  // As little thinking as there is, for the flow. Only when the AI wants to give up does it think harder, until another page is there (`hard`).
  talk.quick = true; talk.hard = false; let open = true; let acted = 0; let proven = null; let nudged = 0; let misses = 0; let live = null; let broke = 0;
  let cut1 = null; const drop = () => { if (live) { cut1 = live; live.drop().catch(() => {}); live = null; } };
  // Lines that were carried out before the answer broke off or the job was stopped: who watches the job must hear of them too.
  const doneOf = async (run, reader, t1) => {
    if (!run) return 0; let late = null; const r = await Promise.race([run.drop().catch(() => null), new Promise((res) => { late = setTimeout(res, 1500, null); })]); clearTimeout(late); const said = r ? split(r).said : ''; const m = r && r.isError ? /^Step (\d+) of/.exec(said) : null;
    const n = Math.min(run.begun ? run.begun() : 0, reader.steps.length); const bad = m ? Number(m[1]) - 1 : Infinity; let good = 0;
    for (let i = 0; i < n && i <= bad; i++) { const ok = i < bad; if (ok && reader.steps[i].action !== 'look') { acted++; good++; } onEvent({ kind: 'action', command: describe(reader.steps[i]), ms: i === n - 1 ? now() - t1 : null, ok, ...(ok ? {} : { why: clean(said) }) }); }
    return good;
  }; mine.stop.signal.addEventListener('abort', drop, { once: true });
  const split = (r) => ({ said: r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n'), pic: r.content.find((x) => x.type === 'image') || null });
  const poor = (r) => !r.screen || !r.rich || r.look || misses > 1;
  const first = await t.call('swoopdive_start', { task: text }); if (mine.stopped) return end('stopped', 'You stopped it.');
  { const { said, pic } = split(first); const o = outcome(said); if (first.isError || (o && o.over)) return end(o && o.over === 'stopped' ? 'stopped' : 'failed', (o && o.message) || plain(said)); talk.told({ said: '', screen: first.screen || '', whole: first.whole }, sees && poor(first) ? pic : null, []); }
  // What came up while an answer was on its way that still holds is told together with what came of that answer.
  let late = null; const tell = (o, pic, words) => { if (late && !o.whole) o = { ...o, screen: [late.screen, o.screen].filter(Boolean).join('\n\n') }; late = null; if (o.whole) talk.hard = false; talk.told(o, pic, words); };
  let slowest = 700; // how long this place takes until something new is there after the last line; learned on the way
  let idle = 0; let waited = 0; let same = 0; let before = ''; let turned = 0; let offered = false; let stops = 0; let claimed = '';
  const show = (r, said, words = [], look = false) => { const { pic } = split(r); tell({ said, screen: r.screen || '', whole: r.whole }, sees && pic && (look || poor(r)) ? pic : null, words); };
  for (let round = 0; round < maxRounds; round++) {
    const reader = createLineReader(); let sent = 0; cut1 = null; let t1 = now(); let gate = null; let clear = !t.news;
    const push = () => { if (!clear) return; for (; sent < reader.steps.length; sent++) { if (!live) { live = t.begin('swoopdive_steps', {}); mine.touched = true; t1 = now(); } live.push(reader.steps[sent]); } };
    // While the model thinks the screen goes on. When it becomes another one before the first line is there, that answer is about something that
    // has been: it is let go and asked for anew, with what is new. As soon as a line is there nobody looks any more.
    const cut = new AbortController(); const off = () => cut.abort(); mine.stop.signal.addEventListener('abort', off, { once: true }); if (mine.stop.signal.aborted) cut.abort();
    const watch = t.news && turned < 3 ? t.news({}) : null; let fresh = null; let lag = null; const turns = (x) => { const o = outcome(split(x).said); return !!(x.whole || x.waiting || (o && o.over)); };
    // Keys go wherever the keyboard is by now, so they are never sent on an old answer. Another page: at once. A part that is new: an answer that is nearly there is carried out all the same, each line looks for itself whether it still holds.
    if (watch) watch.done.then((x) => { if (!x || clear) return; fresh = x; if (turns(x)) cut.abort(); else lag = setTimeout(() => { if (!clear) cut.abort(); }, 2500); }); else clear = true;
    const go = () => { if (clear || gate || mine.stopped) return; if (cut.signal.aborted) return; gate = watch.quiet().then((x) => { const n = fresh || x; if (cut.signal.aborted || (n && (turns(n) || (reader.steps[0] && /^(?:type|key|react|turn)$/.test(reader.steps[0].action))))) { fresh = n; cut.abort(); return; } clearTimeout(lag); late = n; fresh = null; clear = true; push(); }); };
    let m = null; let fault = null; try { m = await ask(talk, cut.signal, [], early ? (x) => { if (mine.stopped) return; reader.feed(spoken(x.text)); if (reader.steps.length || reader.end) go(); push(); } : null); } catch (e) { fault = e; }
    if (m && !fault && !mine.stopped) { reader.feed(spoken(m.text), true); if (reader.steps.length || reader.end) go(); }
    if (watch) { const x = await watch.quiet(); if (gate) await gate; clearTimeout(lag); if (x && !clear) fresh = fresh || x; } mine.stop.signal.removeEventListener('abort', off);
    if (fresh && !sent && !mine.stopped) { turned++; const o = outcome(split(fresh).said); if (o && o.over) return end(o.over === 'stopped' ? 'stopped' : 'failed', o.message); show(fresh, '', mine.words.splice(0)); continue; }
    if (fault && fault.broken && !mine.stopped && broke++ < 3) {
      if (!sent) continue;
      const run = live || cut1; const r = await run.drop(); live = null; const ran = await doneOf(run, reader, t1); did(reader.steps.slice(0, sent), true); if (mine.stopped) return end('stopped', 'You stopped it.'); const o = outcome(split(r).said); if (o && o.over && o.over !== 'done') return end(o.over === 'stopped' ? 'stopped' : 'failed', o.message);
      if (!ran) acted++; show(r, `(The line to you broke off. You had written:\n${[...new Set(reader.from)].join('\n')}\n${plain(split(r).said)})`, mine.words.splice(0)); continue;
    }
    if (fault) { // the lines that were carried out before it broke off are told and counted: whoever gets the job next must know of them
      if (sent) { const run = live || cut1; live = null; await doneOf(run, reader, t1); }
      drop(); throw fault;
    } turned = 0; broke = 0; clear = true;
    if (m.stop === 'refusal' || m.stop === 'content_filter') { drop(); return end('failed', `The AI declined to go on with this job.${m.text.trim() ? ` ${m.text.trim()}` : ''}`); }
    talk.answer(m); reader.feed(spoken(m.text), true); push(); const last = reader.end; const words = mine.words.splice(0);
    // The proof stands behind the bar instead of before it: words in quotation marks, or the sentence itself. When they are on the screen, they are the proof.
    if (!sent && last && last.how === 'done' && !last.proof && last.say && acted && t.shows) { const q = [...last.say.matchAll(/["“”„«»‘]([^"“”„«»‘’]{4,})["“”«»’]/g)].map((x) => x[1].trim()).filter((x) => x.length > 7 || /[\s\d]/.test(x)).sort((x, y) => y.length - x.length); last.proof = [...q, last.say].find((x) => t.shows(x)) || ''; }
    const over = async (say) => end('done', say || (proven && proven.message) || 'Done.');
    // One thing that cannot be done is not yet the end of the job: only somebody who stays with it gives up.
    if (!sent && last && last.how === 'stop' && open && !words.length && stops++ < 1) { onEvent({ kind: 'model_text', text: last.say || '' }); talk.hard = true; tell({ said: '(Do not give up yet. Do the most likely thing, go round it, or go on with the rest: often the next part comes by itself. Write the next lines. Only when really nothing of the job can be done any more, write stop once again.)' }, null, []); continue; }
    if (!sent && last && last.how === 'stop' && !words.length) return end('failed', last.say || 'It cannot be done.'); if (sent) stops = 0;
    // The answer to something that needed no computer, or the closing sentence of a job that is proven already.
    if (!sent && last && last.how === 'done' && !words.length && ((!open && proven && proven.status === 'done') || (!acted && !last.proof))) return over(last.say);
    let r = null; let name = 'swoopdive_steps'; let a = {};
    if (sent) { const run = live; a = { steps: reader.steps, ...(last && last.how === 'done' && last.proof && !words.length ? { expect: last.proof, say: last.say } : {}) }; r = await run.end({ ...a, steps: undefined }); live = null; } else if (last && last.how === 'done' && last.proof && !words.length) { name = 'swoopdive_finish'; a = { result: last.proof, say: last.say, ...(last.proof === claimed ? {} : { expect: last.proof }) }; r = await t.call(name, a); }
    claimed = last && last.how === 'done' && last.proof && !words.length ? last.proof : '';
    if (mine.stopped) { if (sent) await doneOf(cut1, reader, t1); return end('stopped', 'You stopped it.'); } words.push(...mine.words.splice(0)); // what the user said while the hands were still at work
    if (!r) {
      if (words.length) { tell({ said: '' }, null, words); continue; }
      const prose = reader.odd.join(' ').trim(); if (nudged++ >= 2) return end(!acted && prose ? 'done' : 'failed', prose || 'The job was not finished.');
      tell({ said: last ? '(Before the | belong the words on the screen that prove it: done words on the screen | sentence.)' : '(That was no action line. Write the next lines, or, when the job is over, done words on the screen that prove it | the sentence for the user.)' }, null, []); continue;
    }
    const told = []; const got = split(r); misses = r.isError ? misses + 1 : 0; const pic = got.pic;
    const n = sent ? reader.steps.length : 0; const bad = r.isError && n ? Number((/^Step (\d+) of/.exec(got.said) || [0, n + 1])[1]) - 1 : Infinity;
    if (n) did(reader.steps, r.isError);
    for (let i = 0; i < n && i <= bad; i++) { const s = reader.steps[i]; const ok = i < bad; if (ok && s.action !== 'look') acted++; onEvent({ kind: 'action', command: describe(s), ms: i === n - 1 ? now() - t1 : null, ok, ...(ok ? {} : { why: clean(got.said) }) }); }
    const o = outcome(got.said);
    if (o && o.over) {
      open = false; proven = { status: o.over, message: o.message }; if (o.over === 'stopped') return end('stopped', 'You stopped it.'); if (o.over === 'failed') return end('failed', o.message || plain(got.said));
      const say = lastWord(name, a, text); if (say && !words.length) return over(say); told.push(words.length ? 'That is on the screen now.' : 'That is on the screen now. Write done with the answer itself in the sentence.');
    } else {
      if (o) { open = true; proven = null; } nudged = 0;
      if (bad < n) told.push(`This line did not work: ${reader.from[bad]} (${plain(got.said.replace(/^Step \d+ of \d+(?: \(later ones were not done\))?: /, '')).replace(/^Not done: /, '')})${bad < n - 1 ? ' Nothing after it was done.' : ''}`);
      else { const s = plain(got.said); if (r.isError || !/^Done\.$/.test(s)) told.push(s); }
      if (last && last.how === 'stop' && stops++) return end('failed', last.say || 'It cannot be done.');
    }
    if (reader.odd.length) told.push(`(Left out, no action: ${reader.odd.join(' / ').slice(0, 300)})`);
    // Nothing came of it: first the computer itself waits a moment for something to happen, then the model hears it, with the whole screen before it.
    const still = /: nothing is different from screen \d+\.$/.test(String(r.screen || '').split('\n')[0].trim()); const said1 = reader.from.join('\n'); const looks = reader.steps.some((s) => s.action === 'look'); const waits = reader.steps.length > 0 && reader.steps.every((s) => s.action === 'wait'); same = said1 === before && !waits && (still || r.brings === false) ? same + 1 : 0; before = said1;
    const ends = reader.steps[reader.steps.length - 1]; const bare = !ends || ends.action === 'scroll' || reader.steps.every((s) => s.action === 'look'); // a list that is at its end, only a look at what is there: nothing is on its way
    if (still && open && !r.isError && t.news && !waits && !bare) { const x = await t.news({ ms: idle ? 1200 : 2500 }).done; if (mine.stopped) return end('stopped', 'You stopped it.'); if (x) { idle = 0; show(x, told.join('\n'), words, looks); continue; } }
    // What the last line did is to be seen, but there is nothing to go on with yet: the next page is on its way. One question at the right moment instead of two.
    if (!still && r.brings === false && (r.figures || []).every((x) => said1.includes(x)) && open && !r.isError && t.news && !waits && !words.length && acted) {
      const t0 = now(); const x = await t.news({ ms: slowest }).done; if (mine.stopped) return end('stopped', 'You stopped it.');
      if (x) { const oo = outcome(split(x).said); if (oo && oo.over) return end(oo.over === 'stopped' ? 'stopped' : 'failed', oo.message); slowest = Math.min(1500, Math.max(slowest, (now() - t0) * 1.5)); idle = 0; show(x.whole ? x : { ...x, screen: [r.screen, x.screen].filter(Boolean).join('\n\n') }, told.join('\n'), words, looks); continue; }
      slowest = Math.max(200, slowest / 2);
    }
    idle = (still && !waits) || (r.isError && !r.screen) ? idle + 1 : 0; waited = still && waits ? waited || t1 : 0; if (waited && now() - waited > 30 * 60000) idle = 9;
    if (idle >= 9) return end('failed', 'Nothing on the screen changed any more, whatever was tried.');
    if ((idle && idle % 3 === 0) || same >= 3) { told.push('(What you try changes nothing. Read the whole screen again and go another way: another thing, a drag from the thing itself, a key.)'); if (t.anew) t.anew(); const w = await t.call('swoopdive_step', { action: 'wait', ms: 50 }); if (w && w.screen) r = w; same = 0; }
    if (r.again && !offered) { offered = true; told.push(`(${r.again.line} came up again and again, always at another place. If it goes on like that, do the rest in one line: react ${r.again.x != null ? `${r.again.x} ${r.again.y}` : r.again.color} xN, with N = how often it is still to come. The hands then act by themselves, much faster than you can be asked.)`); } else if (!r.again) offered = false;
    const look = reader.steps.some((s) => s.action === 'look'); tell({ said: told.join('\n'), screen: r.screen || '', whole: r.whole }, sees && pic && (look || poor(r)) ? pic : null, words);
  }
  return end('failed', 'The job took too many steps.');
}
module.exports = { lineJob, LINES, TEACH, spoken, plain };
