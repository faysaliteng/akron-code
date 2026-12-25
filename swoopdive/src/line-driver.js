'use strict';
/**
 * A job in the hand language: the model reads the screen as a text that goes on and writes one action per line, which
 * is carried out as soon as the line ends. No functions, so every model that can write can work, and a question is a
 * sixth as long. The screen is there with the very first question: the job starts at once, without asking what to look at.
 */
const { returns, createPlaces } = require('./habits'); const { strange } = require('./addresses');
const { RULES, lastWord, describe, outcome } = require('./claude-driver'); const { checksFor } = require('./human-check');
const { HANDS, createLineReader } = require('./hand-lines'); const { HOW } = require('./screen-stream'); const { meant, stepsFor } = require('./simple');
const { wanted } = require('./marks'); const { KEEPS } = require('./memory');

/** What the owner's rules say about passwords, codes and checks holds in this language word for word. */
const OWN = RULES.split('\n').filter((l) => /^- (?:A password field is yours|See it through|A job over many things|What goes out to other people|When the user only tells you|A call or a video call|Buying:|A game is played|Do only what the job says)/.test(l)).map((l) => l.replace(/call swoopdive_mark with it/g, 'write its mark line').replace(/call swoopdive_step with action mail/g, 'write a step with action mail')).join('\n');
const LINES = `You are SwoopDive. You use the user's own computer for them, in any app and any browser. The screen comes to you as text and you answer with what the hands do next.
- The user's message is the job and the permission for it. Never ask back; when something is open, take the most likely meaning and go on. Two things are never guessed: which one of several is to be deleted, sent or paid for when neither the job nor the screen says it, and facts about the user (name, address, email, dates) that are nowhere to be found. Then do everything up to there, leave it open, and end the job with one short question for the first thing that is missing ("Which name does your son have in WhatsApp, or what is his number?"). One question at a time; the answer comes as the next job, and you go on where you are. For that, write done with words that stand on the screen, and the question behind the |.
- ${HOW} Every line of it is one thing: its name, its kind, the x,y of its middle.
- Do not think it over first: the first line is written at once. Only a sum or an order that has to be worked out is thought about, and shortly.
- Write at once, without a word before it, every action that is already clear, up to the point where you must read something that is not on the screen yet. The next screen comes by itself after your last line; when the job goes on, just go on. A form is filled in one answer, from its first field to its button.
- The user already has things open. Begin clean where something of before is in the way: key escape in Calculator before a sum, a new tab in the browser, a new document for a new text. A web address is typed in the address bar: key ${process.platform === 'darwin' ? 'cmd' : 'ctrl'}+l, then type it with \\n.
${OWN}
- Write done only with words that prove the result and that stand on the screen, or will surely stand there after your lines. When the user wants to know something, read it first, then write done with the answer itself in the sentence. The sentence is in the language the job was given in, short, without markup, and when the job has a natural next step it ends with one short question about it; only when they asked for a list or a text it is as long as that, over several lines. A question that needs no computer is answered with done | and the sentence, nothing before the |.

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
/** An answer that ended because there was no more room for it, or because the line was closed: its last line may be half a line. */
const TORN = /^(?:length|max_tokens|model_context_window_exceeded|cut)$/;
const NO_PROOF = /is not on the screen, so the job is still open/;
/** What the tools say, for somebody who knows no tools. */
const plain = (t) => String(t).replace(/Picture \S+, \d+×\d+ pixels\.?/g, '').replace(/,? then call swoopdive_finish/g, ', then write done').replace(/Call swoopdive_step with "look" to wait(?: on| for it)?\.?/g, 'Write look to wait on.').replace(/swoopdive_finish/g, 'done').replace(/swoopdive_stop/g, 'stop').replace(/swoopdive_steps?|swoopdive_start/g, 'the next lines').replace(/\b\d+ steps? done\. (?=Done\.)/g, '').replace(/\s+/g, ' ').trim();

async function lineJob({ ask, f, t, text, context = '', memory = null, mine, humanChecks = false, sees = true, hint = '', did = () => {}, early = true, limit, maxRounds, now, onEvent, end, clean }) {
  const talk = f.talk({ system: checksFor(LINES, humanChecks) + (sees ? '' : BLIND), text: [text, context ? `(${String(context).trim().slice(0, 16000)})` : '', memory && memory.told ? `(${memory.told})` : '', t.marked ? t.marked(text) : '', hint].filter(Boolean).join('\n\n'), ...(limit ? { limit } : {}) });
  // As little thinking as there is, for the flow. Only when the AI wants to give up does it think harder, until another page is there (`hard`).
  talk.quick = true; talk.hard = false; let open = true; let acted = 0; let proven = null; let nudged = 0; let misses = 0; let live = null; let broke = 0;
  let cut1 = null; const drop = () => { if (live) { cut1 = live; live.drop().catch(() => {}); live = null; } };
  // Lines that were carried out before the answer broke off or the job was stopped: who watches the job must hear of them too.
  const doneOf = async (run, reader, t1) => {
    if (!run) return 0; let late = null; const r = await Promise.race([run.drop().catch(() => null), new Promise((res) => { late = setTimeout(res, 1500, null); })]); clearTimeout(late); const said = r ? split(r).said : ''; const m = r && (r.isError || r.waiting) ? /^Step (\d+) of/.exec(said) : null;
    const n = Math.min(run.begun ? run.begun() : 0, reader.steps.length); const bad = m ? Number(m[1]) - 1 : Infinity; let good = 0;
    for (let i = 0; i < n && i <= bad; i++) { const ok = i < bad; if (ok && reader.steps[i].action !== 'look') { acted++; good++; } onEvent({ kind: 'action', command: describe(reader.steps[i]), ms: i === n - 1 ? now() - t1 : null, ok, ...(ok ? {} : { why: clean(said) }) }); }
    return good;
  }; mine.stop.signal.addEventListener('abort', drop, { once: true });
  const split = (r) => ({ said: r.content.filter((x) => x.type === 'text').map((x) => x.text).join('\n'), pic: r.content.find((x) => x.type === 'image') || null });
  // A picture goes along when the words do not get it there: too few of them, a look that was asked for, a second miss, a name that is not there or not the only one, or a large picture that is new.
  let sawIt = ''; const lost = (r) => misses > 0 && r.isError && /can be clicked in the front window|is there \d+ times/.test(split(r).said);
  const poor = (r) => { const fresh = !!r.unseen && r.unseen !== sawIt; if (r.unseen) sawIt = r.unseen; return !r.screen || !r.rich || r.look || misses > 1 || fresh || lost(r); };
  const first = await t.call('swoopdive_start', { task: text }); if (mine.stopped) return end('stopped', 'You stopped it.');
  const foreign = strange(); foreign.said([text, context, memory && memory.told, ...(mine.words || [])]); foreign.shown(first.screen, split(first).said); const places = createPlaces(); places.told(first.screen, true);
  { const { said, pic } = split(first); const o = outcome(said); if (first.isError || (o && o.over)) return end(o && o.over === 'stopped' ? 'stopped' : 'failed', (o && o.message) || plain(said)); talk.told({ said: '', screen: first.screen || '', whole: first.whole }, sees && poor(first) ? pic : null, []); }
  // "Scroll down", "next tab", "open Notes": nobody has to think about that, so no AI is asked. What brings nothing, or does not fit here, goes to the AI like any other job.
  const said0 = t.where && !mine.words.length ? meant(text) : null; const want = said0 && !(context && said0.edit) && !/NOTFORME/.test(context) ? said0 : null; const near = want && await Promise.race([t.where(), new Promise((r) => { const w = setTimeout(r, 900, null); mine.stop.signal.addEventListener('abort', () => { clearTimeout(w); r(null); }, { once: true }); })]).catch(() => null); const straight = want && stepsFor(want, near); if (mine.stopped) return end('stopped', 'You stopped it.');
  if (straight) {
    const t1 = now(); mine.touched = true; live = t.begin('swoopdive_steps', {}); for (const s of straight) live.push(s); const run = live; const r = await run.end({}); live = null; if (mine.stopped) { await doneOf(cut1, { steps: straight }, t1); return end('stopped', 'You stopped it.'); }
    const said = split(r).said; const o = outcome(said); const undone = r.isError || r.waiting; const n = undone ? Number((/^Step (\d+) of/.exec(said) || [0, 1])[1]) - 1 : straight.length; const moved = !/: nothing is different from screen \d+\.$/.test(String(r.screen || '').split('\n')[0].trim()); const silent = straight.every((s) => s.action === 'open' || (s.action === 'key' && /^(?:cmd|ctrl)\+[acrs]$/.test(s.combo)));
    straight.slice(0, undone ? n + 1 : n).forEach((s, i) => { if (i < n) acted++; onEvent({ kind: 'action', command: describe(s), ms: now() - t1, ok: i < n, ...(i < n ? {} : { why: clean(said) }) }); });
    if (o && o.over) return end(/^(?:done|stopped)$/.test(o.over) ? o.over : 'failed', o.message); if (!undone && (moved || silent) && !mine.words.length) { await t.call('swoopdive_finish', { result: want.say }); return end('done', want.say); }
    talk.told({ said: `(Done already, without you: ${straight.slice(0, n).map(describe).join(', ') || 'nothing'}.${undone ? ` Then: ${plain(said)}` : moved ? '' : silent ? ' That shows nothing on the screen; it is done.' : ' Nothing on the screen is different after it.'} Go on from there.)`, screen: r.screen || '', whole: r.whole }, null, mine.words.splice(0));
  }
  // What came up while an answer was on its way that still holds is told together with what came of that answer.
  let late = null; const tell = (o, pic, words) => { foreign.shown(o.screen, o.said); places.told(o.screen, o.whole); foreign.said(words); uttered.push(...(words || [])); if (late && !o.whole) o = { ...o, screen: [late.screen, o.screen].filter(Boolean).join('\n\n') }; late = null; if (o.whole) talk.hard = false; talk.told(o, pic, words); };
  let slowest = 700; // how long this place takes until something new is there after the last line; learned on the way
  const walked = []; let hinted = false; let noted = 0; let idle = 0; let waited = 0; let same = 0; let before = ''; let turned = 0; let offered = false; let stops = 0; let claimed = ''; let unmet = null; let doubts = 0; let repeated = false; let pressed = ''; let echo = 0; let marked = 0; let keepsakes = 0; let unkept = ''; let promised = false; const uttered = [text]; const many = wanted(text); let urged = -1; // how many things of a job over many are done, how many were asked for
  const show = (r, said, words = [], look = false) => { const { pic } = split(r); tell({ said, screen: r.screen || '', whole: r.whole }, sees && pic && (look || poor(r)) ? pic : null, words); };
  for (let round = 0; round < maxRounds; round++) {
    const reader = createLineReader({ held: (s) => foreign.why(s) });
    // What is through is kept: a mark counts when every line before it was carried out.
    const through = (upTo) => { for (const k of reader.marks.splice(0)) if (k.after <= upTo && t.mark) { const got = t.mark(k, text); if (got) { onEvent({ kind: 'action', command: `mark ${got.state} ${JSON.stringify(got.item)}${got.why ? ` ${got.why}` : ''}`, ms: null, ok: true }); if (got.state === 'done') marked++; } } };
    // What it wants to know in later jobs. It is looked at before it is taken; what is not taken is only left out.
    const keepsake = () => { let n = 0; for (const k of reader.keeps.splice(0)) { n++; const got = memory && memory.keep ? memory.keep(k) : null; if (got && got.ok) keepsakes++; else if (got) unkept = got.why; if (got && got.ok) onEvent({ kind: 'action', command: `${got.gone ? 'forget' : 'remember'} ${JSON.stringify(got.item.text)}${got.item.app ? ` ${got.item.app}` : ''}`, ms: null, ok: true }); } return n; };
    // What the user's words mean is for the AI to understand, in any language; whether they were asked at all, and said these words, the host looks up itself.
    const agreed = () => { const y = reader.yes; reader.yes = null; if (y) onEvent({ kind: 'yes', what: y.what, words: y.words }); };
    const tells = () => { for (const x of reader.tells.splice(0)) { talked++; onEvent({ kind: 'say', text: x }); } }; let talked = 0;
    const hush = () => { if (reader.quiet && !mine.hushed) { mine.hushed = true; onEvent({ kind: 'quiet' }); } if (reader.asks) onEvent({ kind: 'asks', what: reader.asks }); };
    let sent = 0; cut1 = null; let t1 = now(); let gate = null; let clear = !t.news;
    const push = () => { agreed(); if (!clear) return; for (; sent < reader.steps.length; sent++) { if (!live) { live = t.begin('swoopdive_steps', {}); mine.touched = true; t1 = now(); } places.note(reader.steps[sent]); live.push(reader.steps[sent]); } };
    // While the model thinks the screen goes on. When it becomes another one before the first line is there, that answer is about something that
    // has been: it is let go and asked for anew, with what is new. As soon as a line is there nobody looks any more.
    const cut = new AbortController(); const off = () => cut.abort(); mine.stop.signal.addEventListener('abort', off, { once: true }); if (mine.stop.signal.aborted) cut.abort();
    const watch = t.news && turned < 3 ? t.news({}) : null; let fresh = null; let lag = null; const turns = (x) => { const o = outcome(split(x).said); return !!((x.whole && !x.calm) || x.waiting || (o && o.over)); };
    // On a page where something always moves, the controls and the words being the same: an answer counts at once when it names what it means, and one with a place or keys is asked for once more at the most.
    const blurred = (n) => { const s = reader.steps[0]; if (!s) return false; const keys = /^(?:type|key|react|turn)$/.test(s.action); return n.calm ? turned < 1 && (keys || (n.whole && s.x != null)) : keys; };
    // Keys go wherever the keyboard is by now, so they are never sent on an old answer. Another page: at once. A part that is new: an answer that is nearly there is carried out all the same, each line looks for itself whether it still holds.
    if (watch) watch.done.then((x) => { if (!x || clear) return; fresh = x; if (turns(x)) cut.abort(); else if (!x.calm) lag = setTimeout(() => { if (!clear) cut.abort(); }, 2500); }); else clear = true;
    const go = () => { if (clear || gate || mine.stopped) return; if (cut.signal.aborted) return; gate = watch.quiet().then((x) => { const n = fresh || x; if (cut.signal.aborted || (n && (turns(n) || blurred(n)))) { fresh = n; cut.abort(); return; } clearTimeout(lag); late = n; fresh = null; clear = true; push(); }); };
    // Half a line is not done; only a last sentence that became too long stays the last sentence.
    let half = ''; const close = () => { const s = spoken(m.text); reader.feed(s); const tail = s.slice(s.lastIndexOf('\n') + 1).trim(); if (tail && TORN.test(m.stop || '') && !reader.end && !/^done\b[^|]*\|/i.test(tail)) half = `(Your answer broke off in the middle of its last line, and that line was not carried out: ${tail.slice(0, 200)}\nWrite it again, a long text in several shorter lines.)`; else reader.feed(s, true); };
    let m = null; let fault = null; let heard = ''; try { m = await ask(talk, cut.signal, [], early ? (x) => { if (mine.stopped || reader.wild) return; heard = spoken(x.text); reader.feed(heard); if (reader.steps.length || reader.end) go(); push(); if (reader.wild) cut.abort(Object.assign(new Error('it goes round in circles'), { kept: true })); } : null); } catch (e) { fault = e; }
    // It writes the same again and again, without end: broken off there, and what stood before counts as its answer.
    if (fault && reader.wild && !mine.stopped && cut.signal.reason && cut.signal.reason.kept) { const kept = heard.slice(0, reader.upTo); m = { text: kept, blocks: [{ type: 'text', text: kept }], calls: [], stop: '' }; fault = null; }
    if (m && !fault && !mine.stopped) { close(); if (reader.steps.length || reader.end || reader.notes.length || reader.marks.length || reader.keeps.length || reader.quiet || reader.asks || reader.yes || reader.tells.length) go(); }
    if (watch) { const x = await watch.quiet(); if (gate) await gate; clearTimeout(lag); if (x && !clear) fresh = fresh || x; } mine.stop.signal.removeEventListener('abort', off);
    if (fresh && !sent && !mine.stopped) { turned++; const o = outcome(split(fresh).said); if (o && o.over) return end(o.over === 'stopped' ? 'stopped' : 'failed', o.message); show(fresh, '', mine.words.splice(0)); continue; }
    const tellDone = async () => { if (sent) { const run = live || cut1; live = null; await doneOf(run, reader, t1); } drop(); };
    if (fault && fault.broken && !mine.stopped && broke++ < 3) {
      if (!sent) continue;
      const run = live || cut1; const r = await run.drop(); live = null; const ran = await doneOf(run, reader, t1); through(ran); did(reader.steps.slice(0, sent), true); if (mine.stopped) return end('stopped', 'You stopped it.'); const o = outcome(split(r).said); if (o && o.over && o.over !== 'done') return end(o.over === 'stopped' ? 'stopped' : 'failed', o.message);
      if (!ran) acted++; show(r, `(The line to you broke off. You had written:\n${[...reader.notes.map((x) => `note ${x}`), ...new Set(reader.from)].join('\n')}\n${plain(split(r).said)})`, mine.words.splice(0)); continue;
    }
    if (fault) { // the lines that were carried out before it broke off are told and counted: whoever gets the job next must know of them
      await tellDone(); throw fault;
    } turned = 0; broke = 0; clear = true;
    if (m.stop === 'refusal' || m.stop === 'content_filter') { await tellDone(); return end('failed', `The AI declined to go on with this job.${m.text.trim() ? ` ${m.text.trim()}` : ''}`); }
    talk.answer(m); close(); push(); hush(); tells(); const wrote = keepsake() + talked; let last = reader.end;
    // A number was asked for and it is not reached: the end is put back once for each thing that came through since.
    let more = ''; const sofar = marked + reader.marks.filter((k) => k.state === 'done').length;
    if (last && last.how === 'done' && sofar && sofar < many && urged !== sofar && !mine.words.length) { urged = sofar; last = null; more = `(Not the end yet: ${many} were asked for, and ${sofar} are marked as done. Go on with the next one that is not dealt with, or look for new ones. Only when there really are no more, or the user meant something else, write done once again.)`; }
    // The user asked it to remember or to forget something, or it promises that, and no line did it: then nothing is kept, and in the next job the old one counts.
    if (last && last.how === 'done' && !keepsakes && !promised && !mine.words.length && (KEEPS.test(uttered.join('\n')) || KEEPS.test(last.say || ''))) {
      promised = true; last = null; more = !(memory && memory.keep) ? '(Not the end yet: nothing can be kept for later jobs here, the memory is off. If the user asked for that, or if you promised it, say so instead. Then write done once again.)'
        : `(Not the end yet: ${unkept ? `that line was not kept: ${unkept}. ` : ''}nothing was put into your memory or taken out of it in this job. If the user asked you to remember or to forget something for later, write it now, in their own language and words: remember <what>, and for what is no longer true forget <what it was>. Then write done once again, with the same words for the user${unkept ? '; if it cannot be kept, say so' : ''}. If nothing is meant for later, only write done once again.)`;
    }
    const words = mine.words.splice(0);
    // The proof stands behind the bar instead of before it: words in quotation marks, or the sentence itself. When they are on the screen, they are the proof.
    if (!sent && last && last.how === 'done' && !last.proof && last.say && acted && t.shows) { const q = [...last.say.matchAll(/["“”„«»‘]([^"“”„«»‘’]{4,})["“”«»’]/g)].map((x) => x[1].trim()).filter((x) => x.length > 7 || /[\s\d]/.test(x)).sort((x, y) => y.length - x.length); last.proof = [...q, last.say].find((x) => t.shows(x)) || ''; }
    const over = async (say) => end('done', say || (proven && proven.message) || 'Done.');
    // "Done" for the second time with words that are not on the screen is believed, unless the last thing it tried had failed: then nothing says that it is done.
    if (!sent && unmet && last && last.how === 'done' && last.proof && last.proof === claimed && !words.length) {
      if (doubts++) return end('failed', `I am not sure that this is done, because the last step did not work: ${unmet.why}`);
      tell({ said: `(Not the end yet: "${last.proof}" is still not on the screen, and this line did not work: ${unmet.line} (${unmet.why}). Nothing that worked came after it. Do it another way. When it is done all the same, write done with words that do stand on the screen; when it cannot be done, write stop and what is missing.)` }, null, []); continue;
    }
    // One thing that cannot be done is not yet the end of the job: only somebody who stays with it gives up.
    if (!sent && last && last.how === 'stop' && open && !words.length && stops++ < 1) { onEvent({ kind: 'model_text', text: last.say || '' }); talk.hard = true; tell({ said: '(Do not give up yet. Do the most likely thing, go round it, or go on with the rest: often the next part comes by itself. Write the next lines. Only when really nothing of the job can be done any more, or when what is missing only the user can know, write stop once again.)' }, null, []); continue; }
    if (!sent && last && last.how === 'stop' && !words.length) return end('failed', last.say || 'It cannot be done.'); if (sent) stops = 0;
    // They were asked, they said yes, and it only asks once more: that is told to it once. Another question may be right all the same (what was open is gone).
    if (!sent && last && last.how === 'done' && !acted && !words.length && !repeated && /Their words now are their yes to that\./.test(context) && /[?？؟]["”’»)\s]*$/.test(last.say || '')) { repeated = true; tell({ said: '(Not the end yet: the user has said yes to this already, and nothing has been done since. Do it now, without asking again. Only when it cannot be done, or something is missing that only the user knows, end the job and say what.)' }, null, []); continue; }
    // The answer to something that needed no computer, or the closing sentence of a job that is proven already.
    if (!sent && last && last.how === 'done' && !words.length && ((!open && proven && proven.status === 'done') || (!acted && !last.proof))) return over(last.say);
    let r = null; let name = 'swoopdive_steps'; let a = {};
    if (sent) { const run = live; a = { steps: reader.steps, ...(last && last.how === 'done' && last.proof && !words.length ? { expect: last.proof, say: last.say } : {}) }; r = await run.end({ ...a, steps: undefined }); live = null; } else if (last && last.how === 'done' && last.proof && !words.length) { name = 'swoopdive_finish'; a = { result: last.proof, say: last.say, ...(last.proof === claimed ? {} : { expect: last.proof }) }; r = await t.call(name, a); }
    claimed = last && last.how === 'done' && last.proof && !words.length ? last.proof : '';
    if (mine.stopped) { if (sent) await doneOf(cut1, reader, t1); return end('stopped', 'You stopped it.'); } words.push(...mine.words.splice(0)); // what the user said while the hands were still at work
    const kept = reader.notes.length + reader.marks.length + wrote; if (!r) through(0);
    if (!r && more) { tell({ said: more }, null, words); continue; }
    if (!r && kept && !last && !half && !words.length && noted++ < 5) { tell({ said: `(Kept.${reader.odd.length ? ' No other line was an action.' : ''} Go on with the next lines.)` }, null, []); continue; }
    if (!r) {
      if (words.length) { tell({ said: half }, null, words); continue; }
      const prose = reader.odd.join(' ').trim(); if (nudged++ >= 2) return end(!acted && prose ? 'done' : 'failed', prose || 'The job was not finished.');
      tell({ said: half || (last ? '(Before the | belong the words on the screen that prove it: done words on the screen | sentence.)' : `(${reader.held ? `Not done: ${reader.held}. Nothing after it was done.` : reader.stuck ? `This line could not be read: ${reader.odd[reader.odd.length - 1].slice(0, 200)}. Nothing after it was done.` : 'That was no action line.'} Write the next lines, or, when the job is over, done words on the screen that prove it | the sentence for the user.)`) }, null, []); continue;
    }
    const told = []; const got = split(r); misses = r.hand ? misses : r.isError ? misses + 1 : 0; const pic = got.pic; // their hand on the mouse is no fault of the AI: it counts for nothing
    const n = sent ? reader.steps.length : 0; const bad = (r.isError || r.waiting) && n ? Number((/^Step (\d+) of/.exec(got.said) || [0, n + 1])[1]) - 1 : Infinity; // waiting: that step is still going on, and nothing after it was begun
    if (n) { did(reader.steps, r.isError || bad < n); walked.push(...reader.steps.slice(0, Math.min(n, bad))); } through(bad < n ? bad : n);
    for (let i = 0; i < n && i <= bad; i++) { const s = reader.steps[i]; const ok = i < bad; if (ok && s.action !== 'look') acted++; onEvent({ kind: 'action', command: describe(s), ms: i === n - 1 ? now() - t1 : null, ok, ...(ok ? {} : { why: clean(got.said) }) }); }
    // What did not work and was not made up for since. A button that waits for the user's yes, and their hand on the mouse, are no failure.
    if (n && bad > 0) { unmet = null; doubts = 0; } if (bad < n && !r.waiting && !r.hand && !/so this was not pressed/.test(got.said)) unmet = { line: reader.from[bad], why: clean(got.said).replace(/^Step \d+ of \d+[^:]*: /, '').replace(/^Not done(?: yet)?: /, '').replace(/\.?\s*Picture \d+, .*$/, '').split(/(?<=[^.]{8})[:;.] /)[0].slice(0, 160) };
    if (r.waiting) acted++; // what waits for the user was begun all the same: an end needs its proof
    const o = outcome(got.said);
    if (o && o.over) {
      open = false; proven = { status: o.over, message: o.message }; if (o.over === 'stopped') return end('stopped', 'You stopped it.'); if (o.over !== 'done') return end('failed', o.message || plain(got.said)); // also when the keyboard is the user's now, an app is not allowed, or the time is over
      const say = lastWord(name, a, text); if (say && !words.length) return over(say); told.push(words.length ? 'That is on the screen now.' : 'That is on the screen now. Write done with the answer itself in the sentence.');
    } else {
      if (o) { open = true; proven = null; } nudged = 0; noted = 0;
      if (bad < n) told.push(`${/anything is to be paid for/.test(got.said) ? 'If the user did ask for it in their own words, in whatever language, begin with the line “yes buy” and those words of theirs, copied as they stand, and press it again. ' : /so this was not pressed/.test(got.said) && /You had asked them/.test(context) ? `If the words of the user now are their yes to your question, in whatever language and however short, do not ask a second time: begin with the line “yes ${/ordered or paid/.test(got.said) ? 'buy' : 'send'}” and those words of theirs, copied as they stand, and press it again. ` : ''}${r.waiting ? 'Not finished yet' : r.hand ? 'Not done yet' : 'This line did not work'}: ${reader.from[bad]} (${plain(got.said.replace(/^Step \d+ of \d+(?: \(later ones were not done\))?: /, '')).replace(/^Not done(?: yet)?: /, '')})${bad < n - 1 ? ' Nothing after it was done.' : ''}`);
      // The words it took for the proof do not stand there: that says nothing about its lines. Whoever hears only "still open" presses the button once more, and orders twice.
      else if (n && last && last.how === 'done' && NO_PROOF.test(got.said)) told.push(`All of that was carried out: ${reader.steps.map(describe).join(', ').slice(0, 400)}. Do none of it again. Only the words you took for the proof, "${last.proof}", do not stand on the screen: they were a guess. See what the screen shows now. When nothing of the job is left, write done with words that do stand there; otherwise write only what is still to do.`);
      else { const s = plain(got.said); if (r.isError || !/^Done\.$/.test(s)) told.push(s); }
      // The same press as the one before, and it had worked: once is meant as once.
      const end1 = bad >= n && n ? reader.steps[n - 1] : null; const press = end1 && /^(?:click|double)$/.test(end1.action) && end1.x == null ? describe(end1) : ''; echo = press && press === pressed ? echo + 1 : 0; pressed = press;
      if (echo === 1 || echo === 3) told.push(`(That was "${press}" for the ${echo === 1 ? 'second' : 'fourth'} time running, and it had worked before. When the job wants it once, it is done: write done with words that stand on the screen.)`);
      if (last && last.how === 'stop' && stops++) return end('failed', last.say || 'It cannot be done.');
    }
    if (!hinted && memory && memory.keep && returns(walked) > 1) { hinted = true; told.push('(You are looking for the place. When you have found it, write a learn line before done, so that you go there at once next time: learn <app or site> | <what stands there>: <first click> > <next> > <last>. Only the straight way, no detours.)'); }
    if (more) told.push(more); if (half) told.push(half); if (reader.wild) told.push('(Your answer went round in circles and was broken off there. Write only the few lines that come next, each one once.)'); if (reader.held) told.push(`Not done: ${reader.held}. Nothing after it was done.`); if (reader.odd.length) told.push(`(Left out, no action: ${reader.odd.join(' / ').slice(0, 300)}${reader.stuck ? '. Nothing after it was done' : ''})`);
    // Nothing came of it: first the computer itself waits a moment for something to happen, then the model hears it, with the whole screen before it.
    const still = /: nothing is different from screen \d+\.$/.test(String(r.screen || '').split('\n')[0].trim()); const said1 = reader.from.join('\n'); const looks = reader.steps.some((s) => s.action === 'look'); const waits = reader.steps.length > 0 && reader.steps.every((s) => s.action === 'wait'); same = said1 === before && !waits && !r.hand && (still || r.brings === false) ? same + 1 : 0; before = said1;
    const ended = (x) => { const e = outcome(split(x).said); return e && e.over ? end(e.over === 'stopped' ? 'stopped' : 'failed', e.over === 'stopped' ? 'You stopped it.' : e.message) : null; }; // the user, or the time, has ended the job meanwhile
    const ends = reader.steps[reader.steps.length - 1]; const bare = !ends || ends.action === 'scroll' || reader.steps.every((s) => s.action === 'look'); // a list that is at its end, only a look at what is there: nothing is on its way
    if (still && open && !r.isError && t.news && !waits && !bare) { const x = await t.news({ ms: idle ? 1200 : 2500 }).done; if (mine.stopped) return end('stopped', 'You stopped it.'); if (x) { const over1 = ended(x); if (over1) return over1; idle = 0; show(x, told.join('\n'), words, looks); continue; } }
    // What the last line did is to be seen, but there is nothing to go on with yet: the next page is on its way. One question at the right moment instead of two.
    if (!still && r.brings === false && (r.figures || []).every((x) => said1.includes(x)) && open && !r.isError && t.news && !waits && !words.length && acted) {
      const t0 = now(); const x = await t.news({ ms: slowest }).done; if (mine.stopped) return end('stopped', 'You stopped it.');
      if (x) { const over1 = ended(x); if (over1) return over1; slowest = Math.min(1500, Math.max(slowest, (now() - t0) * 1.5)); idle = 0; show(x.whole ? x : { ...x, screen: [r.screen, x.screen].filter(Boolean).join('\n\n') }, told.join('\n'), words, looks); continue; }
      slowest = Math.max(200, slowest / 2);
    }
    idle = r.hand ? 0 : (still && !waits) || (r.isError && !r.screen) ? idle + 1 : 0; waited = still && waits ? waited || t1 : 0; if (waited && now() - waited > 30 * 60000) idle = 9;
    if (idle >= 9) return end('failed', 'Nothing on the screen changed any more, whatever was tried.');
    if ((idle && idle % 3 === 0) || same >= 3) { told.push('(What you try changes nothing. Read the whole screen again and go another way: another thing, a drag from the thing itself, a key.)'); if (t.anew) t.anew(); const w = await t.call('swoopdive_step', { action: 'wait', ms: 50 }); const over1 = w && ended(w); if (over1) return over1; if (w && w.screen) r = w; same = 0; }
    if (r.again && !offered) { offered = true; told.push(`(${r.again.line} came up again and again, always at another place. If it goes on like that, do the rest in one line: react ${r.again.x != null ? `${r.again.x} ${r.again.y}` : r.again.color} xN, with N = how often it is still to come. The hands then act by themselves, much faster than you can be asked.)`); } else if (!r.again) offered = false;
    const look = reader.steps.some((s) => s.action === 'look'); tell({ said: told.join('\n'), screen: r.screen || '', whole: r.whole }, sees && pic && (look || poor(r)) ? pic : null, words);
  }
  return end('failed', 'The job took too many steps.');
}
module.exports = { lineJob, LINES, TEACH, spoken, plain };
