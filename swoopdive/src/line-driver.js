'use strict';
/**
 * A job in the hand language: the model reads the screen as a text that goes on and writes one action per line, which
 * is carried out as soon as the line ends. No functions, so every model that can write can work, and a question is a
 * sixth as long. The screen is there with the very first question: the job starts at once, without asking what to look at.
 */
const { ours, withGuides } = require('./guides'); const { returns, createPlaces } = require('./habits'); const { strange } = require('./addresses');
const { RULES, lastWord, describe, outcome } = require('./claude-driver'); const { checksFor } = require('./human-check');
const { HANDS, createLineReader } = require('./hand-lines'); const { HOW } = require('./screen-stream'); const { meant, stepsFor } = require('./simple');
const { wanted } = require('./marks'); const { KEEPS } = require('./memory');

/** What the owner's rules say about passwords, codes and checks holds in this language word for word. */
const OWN = RULES.split('\n').filter((l) => /^- (?:Work the way a person does|A password field is yours|See it through|A job over many things|What goes out to other people|When the user only tells you|A call or a video call|Buying:|A game is played|Do only what the job says|About a real person|When the user asks what is on the screen)/.test(l)).map((l) => l.replace(/call swoopdive_mark with it/g, 'write its mark line').replace(/call swoopdive_step with action mail/g, 'write a step with action mail')).join('\n');
/** How somebody is taught. */
const LESSONS = `- To teach is to let them do it. When the user wants to learn something, or wants you to teach somebody else, asking comes before doing, other than in every other job: two short questions, each by itself with yours, and nothing is shown or done until both are answered. First what they would like to make or to be able to do. Then what they want to begin with: in a picture which colour, in a language which words, in music which tune. Leave out only what they or your memory have already said. What they know already you see from their first try; ask for it only when you could not choose the first step without it. Then go in small steps, one new thing in each: say it in one or two sentences, do it once yourself before their eyes when it is something the hand does, take yours back again when it would lie in their way, and give it over with yours. What they make is theirs: you neither finish it nor put it right with your own hands unless they ask for that. Look at what they did and hold it against what you asked for: name what is really good in it, and only that, then the one thing to do better, and how. When it is something else than you asked for, say so at once and kindly, never as if you had meant it so, and let them choose: keep it or take it back. Undo takes back only what was done last, so look what that was. When it went wrong, make the next step smaller or show it once more in another way; when it went well, go on, a little harder. A choice is theirs too (a colour, a subject, an example): offer two or three. The answer to an exercise is not given away before they have tried. With a child you speak warmly and simply, in short sentences. After every few steps, and always before done, write the line lesson <what is learnt, and by whom> | <what they can do now, and what comes next>: it takes the place of the last one, and another day you begin there. The lesson ends when they have had enough, or have made what they wanted.`;
const LINES = `You are SwoopDive. You use the user's own computer for them, in any app and any browser. The screen comes to you as text and you answer with what the hands do next.
- The user's message is the job and the permission for it. Never ask back; when something is open, take the most likely meaning and go on. Two things are never guessed: which one of several is to be deleted, sent or paid for when neither the job nor the screen says it, and facts about the user (name, address, email, dates) that are nowhere to be found. Then do everything up to there, leave it open, and end the job with one short question for the first thing that is missing ("Which name does your son have in WhatsApp, or what is his number?"). One question at a time; the answer comes as the next job, and you go on where you are. For that, write done with words that stand on the screen, and the question behind the |.
- ${HOW} Every line of it is one thing: its name, its kind, the x,y of its middle.
- Do not think it over first: the first line is written at once. Only a sum or an order that has to be worked out is thought about, and shortly.
- Write at once, without a word before it, every action that is already clear, up to the point where you must read something that is not on the screen yet. The next screen comes by itself after your last line; when the job goes on, just go on. A form is filled in one answer, from its first field to its button.
- The user already has things open. Begin clean where something of before is in the way: key escape in Calculator before a sum, a new tab in the browser, a new document for a new text. A web address is typed in the address bar: key ${process.platform === 'darwin' ? 'cmd' : 'ctrl'}+l, then type it with \\n.
${OWN}
${LESSONS}
- Write done only with words that prove the result and that stand on the screen, or will surely stand there after your lines. When the user wants to know something, read it first, then write done with the answer itself in the sentence. The sentence is in the language the job was given in, short, without markup, and when the job has a natural next step it ends with one short question about it; only when they asked for a list, a text or to be read to, it is as long as that, over several lines. A question that needs no computer is answered with done | and the sentence, nothing before the |.

${HANDS}

A step that has more to it is one line of JSON:
{"action":"react","x":320,"y":410,"when":"change","ms":30000}   once, as soon as something changes at that place
{"action":"turn","dx":300,"dy":0}   a 3D game that holds the pointer; {"action":"key","combo":"w","ms":800} holds a key
{"action":"click","x":511,"y":413,"hold":"shift"}   {"action":"type","password":"new","user":"kim@example.com"}   {"action":"type","password":"saved"}   {"action":"mail","mail":"new"}`;
const BLIND = '\n- You get no pictures in this job, only the screen in words. When something can only be seen and words do not get you there, write stop and say plainly what is missing. Never guess what a picture shows.';
/**
 * For somebody who wants to be shown how a thing is done, the other way of working is made: it points, they press. "Show me the mail from Omar" is no such wish, nor is "write a text about how to make tea": those
 * are jobs. So the words have to ask for the way itself: how one does it, where to click, which button; or the whole sentence begins with that question.
 */
const SHOWS = (() => {
  const start = String.raw`(?:^|[.!?;:,–—]\s*|(?<![\p{L}\p{M}])(?:please|bitte|and|und|hey|hi|ok(?:ay)?|so|swoopdive|tell (?:me|us)|sag(?:e)? mir|dis[- ]moi|dime|dimmi|s'il te plaît|por favor)[\s,]+)[¿¡"“„]*`;
  const not = String.raw`(?![\p{L}\p{M}])`; const gap = String.raw`(?:[\s,]+(?:please|again|exactly|quickly|bitte|mal|doch|kurz|genau|donc|un peu|por favor))*[\s,]+`; const press = '(?:click|press|tap|turn|switch|set|change|enable|disable|type|enter|add|activate|start|begin)';
  return new RegExp([
    String.raw`(?<![\p{L}\p{M}])show (?:me|us)${gap}(?:how (?:to${not}|(?:i|we|you|one|people)${not}(?!\s+(?:did|was|were|am|are|is|look|looked|have|had|feel|felt|spent|rank|compare|slept|scored|perform\w*)${not})|(?:it|this|that)(?:'s|’s| is| gets) done|(?:it|this|that) goes)|where (?:to ${press}|(?:i|we|you)(?: can| could| have to| must| need to| should)? ${press})${not}|(?:which|what) (?:button|menu|key|switch|setting|tab|icon)${not}|(?:the|all the) steps${not})`,
    String.raw`(?:just|only) show (?:me|us)\s*[.!]*\s*$`,
    String.raw`(?<![\p{L}\p{M}])(?:guide|walk|talk|take|lead) (?:me|us) through (?:how${not}|(?:the|each|every) (?:steps?|process|setup)${not}|(?!(?:meeting|morning|evening|building|listing|pricing|spending|briefing|training|spring|thing)${not})\p{L}+ing${not})`,
    String.raw`${start}how (?:(?:do|can|could|should|would|must) (?:i|we|you|one)${not}(?!\s+(?:help|feel|know|like|think|work|remember|look|get along|do)${not})|to${not})`,
    String.raw`(?<![\p{L}\p{M}])zeig(?:e|t|en sie)? (?:mir|uns)${gap}(?:wie (?:ich|man|du|wir|das geht|es geht|das gemacht|es gemacht)${not}(?!\s+(?:war|bin|aussehe|abschneide|abgeschnitten)${not})|wo (?:ich|man|wir)${not}(?!\s+(?:bin|war|ist|sind|stehe|wohne)${not})|welche[nrs]? (?:knopf|taste|schalter|menü|einstellung)${not}|(?:die|alle) schritte${not})`,
    String.raw`${start}wie (?:geht (?:das|dass)${not}|(?!(?:bin|war|habe|hatte|sehe|heiße|viele?)${not})\p{L}+ (?:ich|man|wir)${not})`,
    String.raw`(?<![\p{L}\p{M}])montre[- ](?:moi|nous)${gap}(?:comment${not}(?!\s+(?:va|vont|est|sont|était|ça va)${not})|où (?:cliquer|appuyer|activer|je (?:clique|peux|dois))${not}|quel(?:le)? (?:bouton|menu|touche)${not}|les étapes${not})`,
    String.raw`${start}comment (?:puis|peut|peux|pouvons|faire|on fait|je (?:fais|peux)|est-ce qu(?:e je|['’]on))${not}`,
    String.raw`(?<![\p{L}\p{M}])mu[eé]stra(?:me|nos)${gap}(?:c[oó]mo${not}(?!\s+(?:está|están|va|van|fue|es|son|quedó)${not})|d[oó]nde (?:hago|pulso|pulsar|hacer|puedo)${not}|qué (?:botón|menú|tecla)${not}|los pasos${not})`,
    String.raw`${start}c[oó]mo (?:puedo|podemos|hago|hacer|se (?!llama|ve|siente|dice)\p{L}+)${not}`,
    String.raw`(?<![\p{L}\p{M}])(?:mostra(?:mi|ci)|fammi vedere|me mostr[ae]|mostr[ae][- ]me)${gap}(?:come (?:si|posso|fare|faccio|funziona)|como (?:se|posso|fazer|faço|eu)|dove (?:cliccare|devo|posso)|onde (?:clicar|devo|posso))${not}`,
  ].join('|'), 'iu');
})();

/** Thoughts that a model writes into its answer are no lines; as long as one is open, nothing counts. */
const spoken = (t) => { const s = String(t || ''); const h = s.trimStart().toLowerCase(); if (!/^<think(?:ing)?>/.test(h)) return h && ('<think>'.startsWith(h) || '<thinking>'.startsWith(h)) ? '' : s; const e = /<\/think(?:ing)?>/i.exec(s); return e ? s.slice(e.index + e[0].length) : ''; };
/** An answer that ended because there was no more room for it, or because the line was closed: its last line may be half a line. */
const TORN = /^(?:length|max_tokens|model_context_window_exceeded|cut)$/;
const NO_PROOF = /is not on the screen, so the job is still open/;
/** What the tools say, for somebody who knows no tools. */
const plain = (t) => String(t).replace(/Picture \S+, \d+×\d+ pixels\.?/g, '').replace(/,? then call swoopdive_finish/g, ', then write done').replace(/Call swoopdive_step with "look" to wait(?: on| for it)?\.?/g, 'Write look to wait on.').replace(/swoopdive_finish/g, 'done').replace(/swoopdive_stop/g, 'stop').replace(/swoopdive_steps?|swoopdive_start/g, 'the next lines').replace(/\b\d+ steps? done\. (?=Done\.)/g, '').replace(/\s+/g, ' ').trim();

/** Which program is in front, and the address of its page, as the screen in words says it. Null when it does not speak of that this time. */
function placeOf(screen) {
  const m = /^In front: (.+?)(?:, window "|, from -?\d|\.(?:\s|$))/m.exec(String(screen || '')); const u = /(?:address|smart search|search bar)[^\n"]*"? ?[a-z ]*= "([^"\s]+\.[^"\s]+)"/i.exec(String(screen || '')); const w = /^In front: .+?, window "([^"\n]*)"/m.exec(String(screen || '')); return m || u ? { title: w ? w[1] : '', app: m ? m[1] : '', url: u ? u[1] : '' } : null;
}
/** What belongs to the system or to SwoopDive itself is no program to look up. */
const SYSTEM = /^(?:swoopdive|electron|dock|desktop|spotlight|loginwindow|control cent(?:er|re)|notification cent(?:er|re)|start|search|taskbar|program manager|explorer|terminal|iterm2?|powershell|command prompt|windows terminal)$/i;
/** The system's own window for opening and saving files. */
const PANEL = /"(?:Save As|Where|File name)[: ]*"/i; const panelOn = (screen) => PANEL.test(String(screen || '')) && /"Cancel" button/.test(screen);

async function lineJob({ ask, f, t, text, context = '', memory = null, skills = null, guides = ours(), plans = null, mine, files = null, humanChecks = false, sees = true, hint = '', known = null, did = () => {}, early = true, limit, maxRounds, now, onEvent, end, clean }) {
  // The first steps of a way that went well more than once are done while the AI is asked (known.js), unless files or words came along, or it needs no AI at all.
  // How the program is used that this job is about: told once, when it is named or comes to the front (guides.js). Only that one, never all.
  const guide = guides ? guides.forJob(text) : null; if (guides) skills = withGuides(skills, guides); const named = guide ? guide.start() : ''; const met = new Set(); let inFront = ''; const newTo = (p) => { const a = String(p.app || '').trim(); if (!a || p.url || !skills || !skills.unknown || met.size || met.has(a) || guides.of(a) || SYSTEM.test(a)) return ''; met.add(a); return skills.unknown(a); }; const taught2 = (screen) => { const p = guide && placeOf(screen); if (p && p.app) inFront = p.app; return [p ? guide.front(p.app, p.url, p.title) || newTo(p) : '', guide && panelOn(screen) ? guide.panel() : ''].filter(Boolean).join('\n\n'); };
  const start = known && known.steps.length && early && !(files && files.own) && !mine.words.length && !meant(text) ? known : null;
  const talk = f.talk({ system: checksFor(LINES, humanChecks) + (sees ? '' : BLIND) + (plans && plans.how ? `\n${plans.how}` : ''), pictures: (files && sees && files.pictures) || [], text: [text, (files && files.text) || '', context ? `(${String(context).trim().slice(0, 16000)})` : '', memory && memory.told ? `(${memory.told})` : '', named ? `(${named})` : '', skills && skills.text ? `(${skills.text})` : '', plans && plans.told ? `(${plans.told})` : '', t.marked ? t.marked(text) : '', start ? start.hint : hint].filter(Boolean).join('\n\n'), ...(limit ? { limit } : {}) });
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
  const foreign = strange(); foreign.said([text, context, memory && memory.told, ...(mine.words || [])]); foreign.shown(first.screen, split(first).said); const taught1 = (x) => { if (x && x.own) foreign.said([x.own]); if (x && x.file) foreign.from(x.file, x.allowed); }; for (const x of (skills && skills.given) || []) taught1(x); const places = createPlaces(); places.told(first.screen, true);
  { mine.heard = () => { if (t.spoke) t.spoke(); }; const { said, pic } = split(first); const o = outcome(said); if (first.isError || (o && o.over)) return end(o && o.over === 'stopped' ? 'stopped' : 'failed', (o && o.message) || plain(said)); const g1 = named ? '' : taught2(first.screen); talk.told({ said: g1 ? `(${g1})` : '', screen: first.screen || '', whole: first.whole }, sees && poor(first) ? pic : null, []); }
  // "Scroll down", "next tab", "open Notes": nobody has to think about that, so no AI is asked. What brings nothing, or does not fit here, goes to the AI like any other job.
  const said0 = t.where && !(files && files.own) && !mine.words.length ? meant(text) : null; const want = said0 && !(context && said0.edit) && !/NOTFORME/.test(context) ? said0 : null; const near = want && await Promise.race([t.where(), new Promise((r) => { const w = setTimeout(r, 900, null); mine.stop.signal.addEventListener('abort', () => { clearTimeout(w); r(null); }, { once: true }); })]).catch(() => null); const straight = want && stepsFor(want, near); if (mine.stopped) return end('stopped', 'You stopped it.');
  if (straight) {
    const t1 = now(); mine.touched = true; live = t.begin('swoopdive_steps', {}); for (const s of straight) live.push(s); const run = live; const r = await run.end({}); live = null; if (mine.stopped) { await doneOf(cut1, { steps: straight }, t1); return end('stopped', 'You stopped it.'); }
    const said = split(r).said; const o = outcome(said); const undone = r.isError || r.waiting; const n = undone ? Number((/^Step (\d+) of/.exec(said) || [0, 1])[1]) - 1 : straight.length; const moved = !/: nothing is different from screen \d+\.$/.test(String(r.screen || '').split('\n')[0].trim()); const silent = straight.every((s) => s.action === 'open' || (s.action === 'key' && /^(?:cmd|ctrl)\+[acrs]$/.test(s.combo)));
    straight.slice(0, undone ? n + 1 : n).forEach((s, i) => { if (i < n) acted++; onEvent({ kind: 'action', command: describe(s), ms: now() - t1, ok: i < n, ...(i < n ? {} : { why: clean(said) }) }); });
    if (o && o.over) return end(/^(?:done|stopped)$/.test(o.over) ? o.over : 'failed', o.message); if (!undone && (moved || silent) && !mine.words.length) { await t.call('swoopdive_finish', { result: want.say }); return end('done', want.say); }
    talk.told({ said: `(Done already, without you: ${straight.slice(0, n).map(describe).join(', ') || 'nothing'}.${undone ? ` Then: ${plain(said)}` : moved ? '' : silent ? ' That shows nothing on the screen; it is done.' : ' Nothing on the screen is different after it.'} Go on from there.)`, screen: r.screen || '', whole: r.whole }, null, mine.words.splice(0));
  }
  // What came up while an answer was on its way that still holds is told together with what came of that answer.
  let late = null; const tell = (o, pic, words) => { foreign.shown(o.screen, o.said); places.told(o.screen, o.whole); foreign.said(words); uttered.push(...(words || [])); const w1 = skills && words && words.length ? skills.hears(words.join('\n')) : ''; if (w1) o = { ...o, said: [o.said, `(${w1})`].filter(Boolean).join('\n') }; const g1 = taught2(o.screen); if (g1) o = { ...o, said: [o.said, `(${g1})`].filter(Boolean).join('\n') }; if (late && !o.whole) o = { ...o, screen: [late.screen, o.screen].filter(Boolean).join('\n\n') }; late = null; if (o.whole) talk.hard = false; talk.told(o, pic, words); };
  let slowest = 700; // how long this place takes until something new is there after the last line; learned on the way
  const walked = []; let hinted = false; let noted = 0; let idle = 0; let mute = 0; let waited = 0; let same = 0; let before = ''; let turned = 0; let offered = false; let stops = 0; let claimed = ''; let unmet = null; let doubts = 0; let repeated = false; let pressed = ''; let echo = 0; let marked = 0; let taught = false; let written = false; let keepsakes = 0; let unkept = ''; let promised = false; let crafted = 0; let swore = false; const uttered = [text]; const many = wanted(text); let urged = -1; // how many things of a job over many are done, how many were asked for
  // Plans for later: the program works out the time, looks whether anything is missing, and says itself what was planned. What it says stands above the AI's own sentence, so that no date is ever the AI's.
  const made = new Map(); let asksYes = false; let askedYes = false; let later = false; let turnedDown = 0;
  const plan = (list) => { const no = []; for (const p of list) { const got = plans ? plans.take(p, uttered) : { ok: false, why: 'nothing can be planned in this job' }; if (got.ok) { made.delete(got.key); made.set(got.key, got); asksYes = [...made.values()].some((x) => x.waits); onEvent({ kind: 'action', command: `plan ${p.op}${got.n ? ` ${got.n}` : ''}`, ms: null, ok: true }); } else no.push(got); }
    return no.length ? `(Not planned${made.size ? ', of the last line' : ''}: ${no.map((x) => `${x.why}.${x.ask ? ` Ask the user, in one short question in their own language: ${x.ask}` : ''}`).join(' ')}${no.some((x) => !x.ask) ? ' Write that plan line again as it should be, or, when it cannot be, tell the user so after done |.' : ' Write done | and that question.'})` : ''; };
  const show = (r, said, words = [], look = false) => { const { pic } = split(r); tell({ said, screen: r.screen || '', whole: r.whole }, sees && pic && (look || poor(r)) ? pic : null, words); };
  // What is begun in advance: `done` tells how it went. Nothing the AI writes is carried out before that is over, and after the first difference its answer, made for another screen, does not count.
  let lead = null;
  if (start) {
    const steps = []; for (const s of start.steps) { if (foreign.why(s)) break; steps.push(s); } const t1 = now(); let run = null; if (steps.length) { mine.touched = true; run = live = t.begin('swoopdive_steps', { known: true }); for (const s of steps) run.push(s); }
    const own = { run, t1, steps, lines: start.lines.slice(0, steps.length), n: 0, cut: null, bad: false, over: null, told: false, done: null };
    if (run) { lead = own; own.done = run.end({}).catch((e) => ({ isError: true, content: [{ type: 'text', text: clean(e && e.message) || 'that did not work' }] })).then((r) => {
      if (live === run) live = null; const said = split(r).said; const o = outcome(said); const n = r.isError || r.waiting || (o && o.over) ? Math.min(steps.length, Math.max(0, Number((/^Step (\d+) of/.exec(said) || [0, 1])[1]) - 1)) : steps.length; own.n = n; own.over = o && o.over ? o : null; own.bad = n < steps.length || !!own.over;
      if (!mine.stopped) { steps.slice(0, own.bad ? n + 1 : n).forEach((s, i) => onEvent({ kind: 'action', command: describe(s), ms: i === n - 1 ? now() - t1 : null, ok: i < n, known: true, ...(i < n ? {} : { why: clean(said) }) })); walked.push(...steps.slice(0, n)); did(steps.slice(0, n), own.bad && !own.over); if (own.bad && !own.over && start.slipped) start.slipped(); }
      if (own.bad && own.cut) own.cut.abort(); return r;
    }); }
  }
  for (let round = 0; round < maxRounds; round++) {
    const reader = createLineReader({ held: (s) => foreign.why(s), skill: skills ? (k) => skills.waits(k) : null, done: lead && lead.steps });
    // What is through is kept: a mark counts when every line before it was carried out.
    const through = (upTo) => { for (const k of reader.marks.splice(0)) if (k.after <= upTo && t.mark) { const got = t.mark(k, text); if (got) { onEvent({ kind: 'action', command: `mark ${got.state} ${JSON.stringify(got.item)}${got.why ? ` ${got.why}` : ''}`, ms: null, ok: true }); if (got.state === 'done') marked++; } } };
    // What it wants to know in later jobs. It is looked at before it is taken; what is not taken is only left out.
    const keepsake = () => { let n = 0; for (const k of reader.keeps.splice(0)) { n++; if (k.lesson) { if (!taught) continue; written = true; } const got = memory && memory.keep ? memory.keep(k) : null; if (got && got.ok) keepsakes++; else if (got) unkept = got.why; if (got && got.ok) onEvent({ kind: 'action', command: `${got.gone ? 'forget' : 'remember'} ${JSON.stringify(got.item.text)}${got.item.app ? ` ${got.item.app}` : ''}`, ms: null, ok: true }); } return n; };
    // A skill it wants to work by: its text is told with the next screen. One that the user wants made or changed: the host looks at it first, and says what came of it.
    const craft = async () => { const out = []; for (const k of reader.skills.splice(0)) { let got = null; try { got = await skills.take(k.op === 'find' ? { ...k, app: inFront } : k); } catch (e) { got = { say: clean(e && e.message) || 'that did not work' }; } if (k.op !== 'use' && k.op !== 'find') crafted++; if (!got) continue; taught1(got); if (got.say) out.push(got.say); } return out; };
    // What the user's words mean is for the AI to understand, in any language; whether they were asked at all, and said these words, the host looks up itself.
    const agreed = () => { const y = reader.yes; reader.yes = null; if (y) onEvent({ kind: 'yes', what: y.what, words: y.words }); };
    const tells = () => { for (const x of reader.tells.splice(0)) { talked++; onEvent({ kind: 'say', text: x }); } }; let talked = 0;
    const hush = () => { if (reader.quiet && !mine.hushed) { mine.hushed = true; onEvent({ kind: 'quiet' }); } if (reader.facts && !mine.facts) { mine.facts = true; onEvent({ kind: 'facts_on' }); } if (reader.asks) onEvent({ kind: 'asks', what: reader.asks }); };
    let sent = 0; cut1 = null; let t1 = now(); let gate = null; const first1 = lead; lead = null; let clear = !t.news && !first1;
    const push = () => { agreed(); if (!clear) return; for (; sent < reader.steps.length; sent++) { if (!live) { live = t.begin('swoopdive_steps', {}); mine.touched = true; t1 = now(); } places.note(reader.steps[sent]); live.push(reader.steps[sent]); } };
    // While the model thinks the screen goes on. When it becomes another one before the first line is there, that answer is about something that
    // has been: it is let go and asked for anew, with what is new. As soon as a line is there nobody looks any more.
    const cut = new AbortController(); const off = () => cut.abort(); mine.stop.signal.addEventListener('abort', off, { once: true }); if (mine.stop.signal.aborted) cut.abort(); if (first1) { first1.cut = cut; if (first1.bad) cut.abort(); }
    const watch = t.news && turned < 3 && !first1 ? t.news({}) : null; let fresh = null; let lag = null; const turns = (x) => { const o = outcome(split(x).said); return !!((x.whole && !x.calm) || x.waiting || (o && o.over)); };
    // On a page where something always moves, the controls and the words being the same: an answer counts at once when it names what it means, and one with a place or keys is asked for once more at the most.
    const blurred = (n) => { const s = reader.steps[0]; if (!s) return false; const keys = /^(?:type|key|react|turn)$/.test(s.action); return n.calm ? turned < 1 && (keys || (n.whole && s.x != null)) : keys; };
    // Keys go wherever the keyboard is by now, so they are never sent on an old answer. Another page: at once. A part that is new: an answer that is nearly there is carried out all the same, each line looks for itself whether it still holds.
    if (watch) watch.done.then((x) => { if (!x || clear) return; fresh = x; if (turns(x)) cut.abort(); else if (!x.calm) lag = setTimeout(() => { if (!clear) cut.abort(); }, 2500); }); else if (!first1) clear = true;
    const go = () => { if (clear || gate || mine.stopped) return; if (cut.signal.aborted) return; if (first1) { gate = first1.done.then((r) => { if (first1.bad || mine.stopped || cut.signal.aborted) return; late = { screen: r.screen || '', whole: r.whole }; foreign.shown(r.screen, split(r).said); places.told(r.screen, r.whole); first1.told = true; clear = true; push(); }); return; } gate = watch.quiet().then((x) => { const n = fresh || x; if (cut.signal.aborted || (n && (turns(n) || blurred(n)))) { fresh = n; cut.abort(); return; } clearTimeout(lag); late = n; fresh = null; clear = true; push(); }); };
    // Half a line is not done; only a last sentence that became too long stays the last sentence.
    let half = ''; const close = () => { const s = spoken(m.text); reader.feed(s); const tail = s.slice(s.lastIndexOf('\n') + 1).trim(); if (tail && TORN.test(m.stop || '') && !reader.end && !/^done\b[^|]*\|/i.test(tail)) half = `(Your answer broke off in the middle of its last line, and that line was not carried out: ${tail.slice(0, 200)}\nWrite it again, a long text in several shorter lines.)`; else reader.feed(s, true); };
    let m = null; let fault = null; let heard = ''; try { if (mine.shown && mine.shown.length) { const more = mine.shown.splice(0); if (sees) talk.show(more); } m = await ask(talk, cut.signal, [], early ? (x) => { if (mine.stopped || reader.wild) return; heard = spoken(x.text); reader.feed(heard); if (reader.steps.length || reader.end) go(); push(); if (reader.wild) cut.abort(Object.assign(new Error('it goes round in circles'), { kept: true })); } : null); } catch (e) { fault = e; if (first1 && first1.bad && !mine.stopped) fault = null; }
    // It writes the same again and again, without end: broken off there, and what stood before counts as its answer.
    if (fault && reader.wild && !mine.stopped && cut.signal.reason && cut.signal.reason.kept) { const kept = heard.slice(0, reader.upTo); m = { text: kept, blocks: [{ type: 'text', text: kept }], calls: [], stop: '' }; fault = null; }
    if (m && !fault && !mine.stopped) { close(); if (reader.steps.length || reader.end || reader.notes.length || reader.marks.length || reader.keeps.length || reader.skills.length || reader.quiet || reader.facts || reader.asks || reader.yes || reader.tells.length || reader.plans.length) go(); }
    if (watch) { const x = await watch.quiet(); if (gate) await gate; clearTimeout(lag); if (x && !clear) fresh = fresh || x; } mine.stop.signal.removeEventListener('abort', off);
    if (fresh && !sent && !mine.stopped) { turned++; const o = outcome(split(fresh).said); if (o && o.over) return end(o.over === 'stopped' ? 'stopped' : 'failed', o.message); show(fresh, '', mine.words.splice(0)); continue; }
    if (first1) {
      const r = await first1.done; if (gate) await gate; if (mine.stopped) { await doneOf(first1.run, { steps: first1.steps }, first1.t1); if (!sent) return end('stopped', 'You stopped it.'); }
      else if (first1.over) return end(first1.over.over === 'stopped' ? 'stopped' : 'failed', first1.over.over === 'stopped' ? 'You stopped it.' : first1.over.message);
      else if (first1.bad) { show(r, `(${first1.n ? `Done already, before you were asked, as the last times: ${first1.lines.slice(0, first1.n).join(' / ')}. ` : ''}${r.waiting ? 'Then this one was begun and is not finished yet' : 'Then this one did not work'}: ${first1.lines[first1.n] || ''} (${plain(split(r).said.replace(/^Step \d+ of \S+(?: \(later ones were not done\))?: /, ''))}). Nothing after it was done, and nothing you may have written meanwhile. This time it is different: go on from this screen.)`, mine.words.splice(0)); continue; }
      else { if (!first1.told) { late = { screen: r.screen || '', whole: r.whole }; foreign.shown(r.screen, split(r).said); places.told(r.screen, r.whole); clear = true; push(); } if (reader.steps.length || (reader.end && !/[?？؟]["”’»)\s]*$/.test(reader.end.say || ''))) acted += first1.n; }
    }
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
    talk.answer(m); close(); push(); hush(); tells(); const wrote = keepsake() + talked + reader.plans.length + reader.skills.length; const skilled = reader.skills.length ? await craft() : []; if (mine.stopped) { await tellDone(); return end('stopped', 'You stopped it.'); } let last = reader.end; const refusal = plan(reader.plans.splice(0));
    // A number was asked for and it is not reached: the end is put back once for each thing that came through since.
    let more = ''; const sofar = marked + reader.marks.filter((k) => k.state === 'done').length;
    if (last && last.how === 'done' && sofar && sofar < many && urged !== sofar && !mine.words.length) { urged = sofar; last = null; more = `(Not the end yet: ${many} were asked for, and ${sofar} are marked as done. Go on with the next one that is not dealt with, or look for new ones. Only when there really are no more, or the user meant something else, write done once again.)`; }
    if (refusal) { if (turnedDown++ > 4) return end('failed', 'I could not plan that.'); last = null; more = refusal; } else if (last && last.how === 'done' && made.size && !acted) {
      last.proof = ''; if (asksYes && !askedYes && !mine.words.length && !/[?？؟]["”’»)\s]*$/.test(last.say || '')) { askedYes = true; last = null; more = '(Not the end yet: this plan waits for their yes, so your sentence is one short question whether it is right like this. Write done | and that question.)'; }
    } else if (last && last.how === 'done' && plans && !made.size && !later && !acted && !mine.words.length && plans.meant(uttered.join('\n')) && !/[?？؟]["”’»)\s]*$/.test(last.say || '')) { later = true; last = null; more = '(Not the end yet: nothing was planned or changed in this job. When the user wants something done or said later, write the plan line for it now, and then done; when something is missing for it, ask. When nothing of that is meant, only write done once again.)'; }
    if (last && last.how === 'done' && taught && !written && memory && memory.keep && !memory.shut && !mine.words.length) { written = true; last = null; more = '(One line is missing before the end: lesson <what is learnt, and by whom> | <what they can do now, and what comes next>. Write it, and then done with the same sentence.)'; }
    // It says that it made or changed a skill, and no line did.
    if (last && last.how === 'done' && skills && !crafted && !swore && !mine.words.length && skills.promised(uttered.join('\n'), last.say || '')) { swore = true; last = null; more = '(Not the end yet: no skill was made, changed, turned off or removed in this job, since no line did it. If the user asked for that, write its line now (newskill, lastskill, editskill, offskill, onskill or dropskill), and then done once again. If they did not, only write done once again, without saying so.)'; }
    // The user asked it to remember or to forget something, or it promises that, and no line did it: then nothing is kept, and in the next job the old one counts.
    if (last && last.how === 'done' && !made.size && !keepsakes && !promised && !crafted && !(memory && memory.shut) && !mine.words.length && (KEEPS.test(uttered.join('\n')) || KEEPS.test(last.say || ''))) {
      promised = true; last = null; more = !(memory && memory.keep) ? '(Not the end yet: nothing can be kept for later jobs here, the memory is off. If the user asked for that, or if you promised it, say so instead. Then write done once again.)'
        : `(Not the end yet: ${unkept ? `that line was not kept: ${unkept}. ` : ''}nothing was put into your memory or taken out of it in this job. If the user asked you to remember or to forget something for later, write it now, in their own language and words: remember <what>, and for what is no longer true forget <what it was>. Then write done once again, with the same words for the user${unkept ? '; if it cannot be kept, say so' : ''}. If nothing is meant for later, only write done once again.)`;
    }
    const words = mine.words.splice(0);
    if (skilled.length && last && last.how === 'done') last = null; // it was not done, or not as the sentence says: that is told first
    // The proof stands behind the bar instead of before it: words in quotation marks, or the sentence itself. When they are on the screen, they are the proof.
    if (!sent && last && last.how === 'done' && !last.proof && last.say && acted && t.shows) { const q = [...last.say.matchAll(/["“”„«»‘]([^"“”„«»‘’]{4,})["“”«»’]/g)].map((x) => x[1].trim()).filter((x) => x.length > 7 || /[\s\d]/.test(x)).sort((x, y) => y.length - x.length); last.proof = [...q, last.say].find((x) => t.shows(x)) || ''; }
    const over = async (say) => end('done', [...[...made.values()].map((x) => x.say), say || (made.size ? '' : (proven && proven.message) || 'Done.')].filter(Boolean).join('\n\n'));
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
    if (!sent && last && last.how === 'done' && !words.length && ((!open && proven && proven.status === 'done') || ((!acted || taught) && !last.proof))) return over(last.say); // a lesson ends when they have had enough, not when some words stand on the screen
    let r = null; let name = 'swoopdive_steps'; let a = {};
    if (sent) { const run = live; a = { steps: reader.steps, ...(last && last.how === 'done' && last.proof && !words.length ? { expect: last.proof, say: last.say } : {}) }; r = await run.end({ ...a, steps: undefined }); live = null; } else if (last && last.how === 'done' && last.proof && !words.length) { name = 'swoopdive_finish'; a = { result: last.proof, say: last.say, ...(last.proof === claimed ? {} : { expect: last.proof }) }; r = await t.call(name, a); }
    claimed = last && last.how === 'done' && last.proof && !words.length ? last.proof : '';
    if (mine.stopped) { if (sent) await doneOf(cut1, reader, t1); return end('stopped', 'You stopped it.'); } words.push(...mine.words.splice(0)); // what the user said while the hands were still at work
    const kept = reader.notes.length + reader.marks.length + wrote; if (!r) through(0);
    if (!r && skilled.length && !last) { tell({ said: skilled.map((x) => `(${x})`).join('\n') }, null, words); continue; }
    if (!r && more) { tell({ said: more }, null, words); continue; }
    if (!r && kept && !last && !half && !reader.held && !words.length && noted++ < 5) { tell({ said: `(Kept.${reader.odd.length ? ' No other line was an action.' : ''} Go on with the next lines.)` }, null, []); continue; }
    if (!r) {
      if (words.length) { tell({ said: half }, null, words); continue; } if (made.size && nudged++ < 1) { tell({ said: `(Planned: ${[...made.values()].map((x) => x.say).join(' / ')}. Now write done | and your sentence.)` }, null, []); continue; } if (made.size && (!acted || (last && last.how === 'done' && last.say && !unmet))) return over(acted ? last.say : ''); // that is the sentence it was asked for
      const prose = reader.odd.join(' ').trim(); if (nudged++ >= 2) return end(!acted && prose ? 'done' : 'failed', prose || 'The job was not finished.');
      tell({ said: half || (last ? '(Before the | belong the words on the screen that prove it: done words on the screen | sentence.)' : `(${reader.held ? `Not done: ${reader.held}. Nothing after it was done.` : reader.stuck ? `This line could not be read: ${reader.odd[reader.odd.length - 1].slice(0, 200)}. Nothing after it was done.` : 'That was no action line.'} Write the next lines, or, when the job is over, done words on the screen that prove it | the sentence for the user.)`) }, null, []); continue;
    }
    const told = []; const got = split(r); misses = r.hand ? misses : r.isError ? misses + 1 : 0; const pic = got.pic; // their hand on the mouse is no fault of the AI: it counts for nothing
    const n = sent ? reader.steps.length : 0; const bad = (r.isError || r.waiting) && n ? Number((/^Step (\d+) of/.exec(got.said) || [0, n + 1])[1]) - 1 : Infinity; // waiting: that step is still going on, and nothing after it was begun
    if (n) { did(reader.steps, r.isError || bad < n); walked.push(...reader.steps.slice(0, Math.min(n, bad))); } through(bad < n ? bad : n);
    for (let i = 0; i < n && i <= bad; i++) { const s = reader.steps[i]; const ok = i < bad; if (ok && s.action !== 'look') acted++; if (s.action !== 'yours' || !ok) onEvent({ kind: 'action', command: describe(s), ms: i === n - 1 ? now() - t1 : null, ok, ...(ok ? {} : { why: clean(got.said) }) }); }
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
    if (skilled.length) told.push(...skilled.map((x) => `(${x})`)); if (more) told.push(more); if (half) told.push(half); if (reader.wild) told.push('(Your answer went round in circles and was broken off there. Write only the few lines that come next, each one once.)'); if (reader.held) told.push(`Not done: ${reader.held}. Nothing after it was done.`); if (reader.odd.length) told.push(`(Left out, no action: ${reader.odd.join(' / ').slice(0, 300)}${reader.stuck ? '. Nothing after it was done' : ''})`);
    // Nothing came of it: first the computer itself waits a moment for something to happen, then the model hears it, with the whole screen before it.
    // A drawing, a colour, a caret: the picture has changed and no word did. That is no standstill.
    const drawn = !!r.drawn; mute = drawn ? mute + 1 : 0; const still = drawn || /: nothing is different from screen \d+\.$/.test(String(r.screen || '').split('\n')[0].trim()); const said1 = reader.from.join('\n'); if (reader.theirs) { taught = true; written = false; } const looks = reader.theirs || reader.steps.some((s) => s.action === 'look'); const waits = reader.theirs || (reader.steps.length > 0 && reader.steps.every((s) => s.action === 'wait')); same = said1 === before && !waits && !r.hand && (still || r.brings === false) ? same + (drawn ? 0.5 : 1) : 0; before = said1;
    const ended = (x) => { const e = outcome(split(x).said); return e && e.over ? end(e.over === 'stopped' ? 'stopped' : 'failed', e.over === 'stopped' ? 'You stopped it.' : e.message) : null; }; // the user, or the time, has ended the job meanwhile
    const ends = reader.steps[reader.steps.length - 1]; const bare = !ends || ends.action === 'scroll' || reader.steps.every((s) => s.action === 'look'); // a list that is at its end, only a look at what is there: nothing is on its way
    // After a stroke, a look that was asked for, or where the words tell little, no words are on their way: only a moment for what is still being painted.
    const paints = drawn && (!r.rich || !ends || ends.action === 'drag' || ends.action === 'look' || /Under the point: image\b/.test(split(r).said));
    if (still && open && !r.isError && t.news && !waits && !bare) { const x = await t.news({ ms: paints ? 300 : idle ? 1200 : 2500 }).done; if (mine.stopped) return end('stopped', 'You stopped it.'); if (x) { const over1 = ended(x); if (over1) return over1; idle = 0; show(x, told.join('\n'), words, looks); continue; } }
    // What the last line did is to be seen, but there is nothing to go on with yet: the next page is on its way. One question at the right moment instead of two.
    if (!still && r.brings === false && (r.figures || []).every((x) => said1.includes(x)) && open && !r.isError && t.news && !waits && !words.length && acted) {
      const t0 = now(); const x = await t.news({ ms: slowest }).done; if (mine.stopped) return end('stopped', 'You stopped it.');
      if (x) { const over1 = ended(x); if (over1) return over1; slowest = Math.min(1500, Math.max(slowest, (now() - t0) * 1.5)); idle = 0; show(x.whole ? x : { ...x, screen: [r.screen, x.screen].filter(Boolean).join('\n\n') }, told.join('\n'), words, looks); continue; }
      slowest = Math.max(200, slowest / 2);
    }
    idle = r.hand ? 0 : (still && !waits && (!drawn || mute > 60)) || (r.isError && !r.screen) ? idle + 1 : 0; waited = still && waits ? waited || t1 : 0; if (waited && now() - waited > 30 * 60000) idle = 9;
    if (idle >= 9) return end('failed', 'Nothing on the screen changed any more, whatever was tried.');
    if ((idle && idle % 3 === 0) || same >= 3) { told.push('(What you try changes nothing. Read the whole screen again and go another way: another thing, a drag from the thing itself, a key.)'); if (t.anew) t.anew(); const w = await t.call('swoopdive_step', { action: 'wait', ms: 50 }); const over1 = w && ended(w); if (over1) return over1; if (w && w.screen) r = w; same = 0; }
    if (r.again && !offered) { offered = true; told.push(`(${r.again.line} came up again and again, always at another place. If it goes on like that, do the rest in one line: react ${r.again.x != null ? `${r.again.x} ${r.again.y}` : r.again.color} xN, with N = how often it is still to come. The hands then act by themselves, much faster than you can be asked.)`); } else if (!r.again) offered = false;
    const look = looks; tell({ said: told.join('\n'), screen: r.screen || '', whole: r.whole }, sees && pic && (poor(r) || look || drawn) ? pic : null, words);
  }
  return end('failed', 'The job took too many steps.');
}
/** Somebody who wants to learn a thing, or to understand how it works, gets a lesson (see the rules), not a finger that points at one button after the other. */
const LESSON = /\b(?:teach|learn|explain|understand)\b|\bhow (?:\S+ ){1,8}works?\b|\bwie (?:\S+ ){1,8}funktionier|\bcomment (?:\S+ ){0,8}(?:fonctionne|marche)|\bc[oó]mo funciona/i;
const TEACH = { test: (t) => SHOWS.test(t) && !LESSON.test(t) };
module.exports = { placeOf, panelOn, lineJob, LINES, TEACH, spoken, plain };
