'use strict';
/**
 * What SwoopDive keeps in mind around a job on the screen, for the chats that use it (swoopdive-chat.js) and the hands
 * that do it (ipc/ipc-swoopdive.js):
 *   memory   what the user told, what was found out about an app, and the ways that worked: one sealed file, shown and
 *            cleared in Settings; a correction that is meant for later too becomes a note in it (swoopdive-noted.js), and a
 *            job that went well twice in the same way begins without waiting for the AI (`begins`);
 *   sends    "Ask first" or "Auto": with Ask first the hands stop before the button that sends, submits, posts, orders or
 *            pays, the answer says what is ready, and the user's yes, in any language, lets it go on in the next message;
 *   quiet    the user is in a call that SwoopDive started: nothing is read aloud until they speak to it again;
 *   unsent   what a job wrote and left open (swoopdive/src/unsent.js): a clear yes in the next message means that text, a draft
 *            stays one while it is changed, and nobody is told "it is posted" when nothing was pressed; where a word of the order
 *            could hold a text back, the AI is asked once, and its "yes send" in the user's own words lets it go;
 *   secrets  passwords, codes and card numbers the user gave are covered in everything a chat shows or keeps of the job.
 * One job is on the screen at a time, and `onScreen` says whose. Only the user's own words are ever taken for a yes or for
 * something to remember: never the task that a chat's agent wrote, never what stands on the screen.
 */
const fs = require('fs');
const path = require('path');
const sending = require('../swoopdive/src/sending');
const secrets = require('../swoopdive/src/secrets');
const keeping = require('../swoopdive/src/memory');
const untilStop = require('../swoopdive/src/until-stop');
const { createUnsent } = require('../swoopdive/src/unsent');
const { createNoted } = require('./swoopdive-noted');

const HOUR = 3600000; const CHATS = 200; const KEPT = 8;

/** A file only this user can read, sealed with the system's keychain where Electron offers it. What cannot be opened is left as it is until it is cleared. */
function sealedFile(file, cipher = null) {
  let shut = false;
  return {
    read() {
      let t = ''; shut = false; try { t = fs.readFileSync(file, 'utf8'); } catch (_) { return null; }
      try { if (/^enc:/.test(t)) t = cipher.decrypt(t.slice(4)); return JSON.parse(t); } catch (_) { shut = true; return null; }
    },
    write(all, over = false) {
      if (shut && !over) return; if (over) shut = false;
      try { const text = JSON.stringify(all); const part = `${file}.${process.pid}.tmp`; fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(part, cipher && cipher.encrypt ? `enc:${cipher.encrypt(text)}` : text, { mode: 0o600 }); fs.renameSync(part, file); } catch (_) {}
    },
  };
}

/** The language of a question, for the button that answers it: the engine's own guess. */
const langOf = (text) => sending.langOf(text);
const short = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
const brief = (t) => String(t || '').trim().split(/\s+/).length <= 12; // a whole new job that has "send" in it is no answer to the question before it

/**
 * @param {object} o
 *   settings()  Akron's settings: `deepdiveSends` 'ask' | 'auto' (the default), `useMemory`
 *   file, cipher   where the memory rests; without a file it is gone with the process
 *   onScreen()  id of the chat or job whose hands are on the screen, or null
 *   tell(event) to the window
 *   hold(on)    the hands rest, or go on
 *   ask({ rules, question, rows })   a short question to a small model of the chat, → its answer; without it no correction is noted
 */
function createAbilities({ settings = () => ({}), file = '', cipher = null, onScreen = () => null, tell = () => {}, hold = async () => false, ask = null, now = Date.now } = {}) {
  const rest = file ? sealedFile(file, cipher) : null;
  const memory = keeping.createMemory({ now, ...(rest ? { read: rest.read, write: (all) => rest.write(all) } : {}) });
  const chats = new Map(); // chat -> { turn, talk: [the last jobs], silent, typed: the message as the user typed it, place: the app of the last job }
  const jobs = new Map(); // the jobs that run, by the id they have on the screen

  const mode = () => (settings().deepdiveSends === 'ask' ? 'ask' : 'auto');
  const asking = () => mode() === 'ask';
  const learns = () => settings().useMemory !== false;
  const chat = (id) => { const k = String(id || ''); let c = chats.get(k); if (!c) { c = { turn: 0, key: '', talk: [], silent: 0, wasSilent: 0, offer: null, answers: false, secrets: [], secretsAt: 0, typed: '', place: null }; chats.set(k, c); if (chats.size > CHATS) chats.delete(chats.keys().next().value); } return c; };
  const current = () => jobs.get(String(onScreen() ?? 'live')) || null;
  const recent = (c) => c.talk.filter((x) => now() - x.at < HOUR);

  /** What the last job left open: 'pay', 'send', 'ask' (a question of another kind) or ''. */
  const waitsFor = (x) => (x && x.status === 'done' ? sending.waitsFor({ held: x.held, asks: x.asks, said: x.said }) : '');
  /** Held once and then let go in the same job is not waiting any more. */
  const still = (j) => (j.held === 'pay' ? (j.bought ? '' : 'pay') : j.sends ? '' : j.held);
  const hide = (text, job = null) => secrets.hide(text, job ? job.secrets : []);
  const noted = ask ? createNoted({ memory, learns, ask, hide, tell, now }) : null;
  const drop = (id) => (noted ? noted.drop(id) : memory.drop(id));
  const offer = (conv, what = '', yes = '') => { const c = chat(conv); const had = c.offer; c.offer = what ? { what, yes } : null; if (what || had) tell({ kind: 'waits', convId: String(conv || ''), what, yes }); };
  const hush = (conv, on) => { const c = chat(conv); if (!!c.silent === !!on) return; c.silent = on ? now() : 0; tell({ kind: 'quiet', convId: String(conv || ''), on: !!on }); };

  /** Did the job of that turn end with something that the user's next words answer: a question, or a text that is written and not sent? */
  const open = (x, turn) => !!x && x.turn === turn && (!!waitsFor(x) || !!(x.left && (x.left.waits || (x.left.open && x.left.by))));
  /** The user has written in this chat: what waited for an answer has one now, whatever does the turn. `key` tells one message from the next: a turn that another model takes over is still the same one.
   * `typed`: the message as the user typed it, '' when nobody did (a command's text, the report of a background agent); only that, and what they type while a job runs, counts as a correction. */
  function turn(conv, key = '', typed = '') { const c = chat(conv); if (key && key === c.key) return c.turn; c.key = key; c.turn += 1; c.typed = String(typed || ''); c.answers = !!c.offer || open(c.talk[c.talk.length - 1], c.turn - 1); c.wasSilent = c.silent; offer(conv); hush(conv, false); return c.turn; }

  /**
   * A job begins. `words`: what the user wrote themselves; `task`: the job, which a chat's agent may have put in its own
   * words (`agent`); `before`: the chat's last answer, for a chat that this process has not seen a job in; `app`: where it is
   * to begin, when somebody has said so; `rows`: the models that can do it.
   */
  function begin({ id, conv = id, task = '', words = '', before = '', agent = false, off = false, app = '', rows = [] } = {}) {
    const c = chat(conv); const last = c.talk[c.talk.length - 1];
    // An answer comes one message after the question. In the same turn there is none yet, and later ones were about something else.
    const was = last && last.turn >= c.turn - 1 ? (last.turn === c.turn - 1 ? last : null) : before ? { status: 'done', said: before, held: '', asks: '' } : null;
    const asked = waitsFor(was); const left = last && last.left && now() - last.at < 12 * HOUR ? last.left : null; const answer = brief(words);
    // A text that still stands there open, from whichever job of this chat: an order to send it and nothing else means it, however many messages lie between.
    const open1 = left && left.open && (left.texts || []).length ? left : null; const bids = !!open1 && !['pay', 'send'].includes(asked) && sending.bids(words);
    // A text was left open and the answer asked nothing: a clear yes means that text all the same, in both settings. Mere praise does not, and where the user wanted to see it first or to send it themselves, a bare "ok" does not either.
    const leftOpen = bids || ((!asked || asked === 'ask') && !!was && was === last && !!left && !!left.waits && (was.status === 'done' || !!left.owed) && !sending.asks(sending.unquoted(was.said)) && !sending.lauds(words) && (!left.by || !!left.owed) && !!sending.lets(words, { waits: 'send' }) && !sending.lets(words, { waits: '' }));
    const told = (leftOpen && left.told) || (was ? was.said : ''); const waits = leftOpen ? 'send' : asking() ? asked : '';
    const buys = sending.buys(words, { waits: waits === 'pay' && answer, open: !!was }); const behind = was ? was.held : ''; // the button that the hands left unpressed: a yes to the purchase is one to it as well
    const sends = waits === 'pay' ? buys && behind === 'send' : sending.lets(words, { waits: leftOpen ? 'send' : !!waits && answer });
    const job = {
      id: String(id || ''), conv: String(conv || ''), at: now(), turn: c.turn, task: String(task || words), agent, off, leftOpen, unsent: createUnsent(), waits, asked: waits ? told : '', sends, buys,
      draft: open1 && (open1.draft || asking()) ? open1.told || last.said : '', keptBy: (open1 && open1.by) || '', keptFor: open1 && open1.by ? open1.order || '' : '', doubt: false, yes: (sends && waits === 'send') || (buys && waits === 'pay'),
      held: '', asks: '', behind, bought: false, quiet: false, since: c.wasSilent || 0, words: [String(words || '')], said: was ? was.said : '', kept: 0, resting: false,
      open: !!asked || leftOpen, app: String(app || ''), place: '', rows, typed: c.typed, notes: [], noted: false, begun: false,
      wants: false, secrets: [...new Set([...(now() - c.secretsAt < 900000 ? c.secrets : []), ...secrets.given(words), ...secrets.given(task), ...(was ? secrets.answered(was.said, words) : [])])],
    };
    job.unsent.begin({ order: String(words || task), said: () => job.words.slice(1), before: left, yes: leftOpen || (asked === 'send' && answer && !!sending.lets(words, { waits: 'send' })), asked: asked === 'send' });
    c.wasSilent = 0; jobs.set(job.id, job); offer(conv); return job;
  }
  /** What the user wrote while the job runs; `typed`: the parts of it they typed themselves. */
  function heard(job, text, typed = []) {
    const t = String(text || '').trim(); if (!job || !t) return;
    for (const x of [...secrets.given(t), ...secrets.answered(job.said, t)]) if (!job.secrets.includes(x)) job.secrets.push(x);
    if (asking()) { if (job.held !== 'pay' && sending.lets(t, { waits: !!job.held })) job.sends = true; if (sending.buys(t, { waits: job.held === 'pay', open: true })) job.buys = true; }
    job.words.push(t); job.notes.push(...typed); if (job.resting) rests(false, job);
  }
  /** The user wants the job on the screen to wait, however long, or to go on. A word to it lets it go on as well. */
  function rests(on, job = current()) {
    if (!job || !jobs.has(job.id)) return false; if (job.resting === !!on) return true;
    job.resting = !!on; tell({ kind: 'rests', convId: job.conv, on: !!on }); Promise.resolve(hold(!!on)).catch(() => {}); return true;
  }
  /** For the hands: may the button that sends or pays be pressed? true: not now. 'yes': the user has said yes to this purchase. */
  function asksFirst(goes) {
    if (!asking()) return false; const j = current(); if (!j) return true;
    if (goes !== 'pay') return !j.sends; if (!j.buys) return true; j.buys = false; j.bought = true; return 'yes';
  }
  asksFirst.given = () => !!(current() || {}).sends; // the user's yes is there: nothing is kept back as a draft any more
  asksFirst.reads = (goes) => { const j = current(); return goes === 'send' && asking() && !!j && !j.sends; }; // a button that no word names waits too, where its sign may mean "send" and something is written
  /** What the user wrote while the job on the screen runs. */
  const saidNow = () => { const j = current(); return j ? j.words.slice(1) : []; };
  /** The text that was written and has not gone out, for the hands: each job has its own, and hands it on to the next one of its chat. Hands that no job of a chat uses have one to themselves, begun by `begin`. */
  const alone = createUnsent(); const mine = () => (current() || {}).unsent || alone;
  const unsent = { begin: (o) => { if (!current()) alone.begin(o); }, get looks() { return mine().looks; }, set looks(f) { mine().looks = f; } };
  for (const k of Object.keys(alone)) if (!(k in unsent)) unsent[k] = (...a) => mine()[k](...a);
  /** What the user said before this job, the newest last, up to the last thing that was bought. */
  function saidBefore() { const j = current(); if (!j) return []; const all = recent(chat(j.conv)); return [...all.slice(all.map((x) => !!x.bought).lastIndexOf(true) + 1).flatMap((x) => x.words), ...(j.wants ? ['buy it'] : [])]; }
  /** The hands stopped before a button. 'doubt': a word of the order could hold the text back, so the AI is asked first; nothing waits for the user yet. */
  function held(goes) { const j = current(); if (!j) return; if (goes === 'doubt') j.doubt = true; else j.held = goes || 'send'; }
  /** What the AI understood, and no step of the hands: true when this event was one of those. */
  function understood(job, e) {
    if (job && e && e.kind === 'action' && e.ok !== false) { const at = /^open (.+)$/.exec(String(e.command || '')); if (at) job.place = at[1]; }
    if (!e || !['quiet', 'asks', 'yes'].includes(e.kind)) return false; if (!job) return true;
    if (e.kind === 'quiet') job.quiet = true; else if (e.kind === 'asks') job.asks = e.what;
    else { // it counts only when it was asked for, and in words the user really wrote
      const send = e.what === 'send'; const doubt = job.doubt && send; const draft = !doubt && !job.held && !job.waits && !!job.draft && send; // in both settings: the text is open, and the AI says that these words let it go
      const bare = draft && job.keptBy === 'stays' && job.words.length === 1 && !sending.asksChange(e.words) && sending.lets(e.words, { waits: true }) && !sending.lets(e.words, { waits: '' }); // they wanted to keep it back: "ok" is no yes to that, in the AI's line neither
      const open = doubt || (draft && !bare) ? 'send' : job.held || job.waits; const said = doubt || draft || job.waits ? job.words : job.words.slice(1);
      const all = [...recent(chat(job.conv)).slice(-4).flatMap((x) => x.words), ...job.words];
      if ((asking() || doubt || draft) && (open === e.what || open === 'ask') && sending.agrees(e.words, said, doubt ? 'doubt' : draft ? 'open' : '')) { job.doubt = false; if (e.what === 'pay') { job.buys = true; if (job.behind === 'send') job.sends = true; } else job.sends = true; }
      else if (e.what === 'pay' && sending.agrees(e.words, all)) job.wants = true; // no yes to a question, but they do want to buy something, said in a language the lists of words do not know
    }
    return true;
  }
  /** "Again and again until I say stop": that word never reaches the AI, and it is told so, in whatever way it works. '' for any other order. */
  const endless = (job) => (job ? untilStop.told([job.task, ...job.words]) : '');
  /** What the AI is told besides the job. `lines`: it writes lines, so it can say itself that it asks, and that the user said yes. */
  function context(job, { lines = true } = {}) {
    const a = asking(); const known = !lines && learns() && !job.off ? memory.told(job.task) : '';
    return [sending.TOLD[mode()], a && lines ? sending.LINES.ask : '',
      (a || job.leftOpen) && job.yes ? sending.GO(short(job.asked, 400), !job.leftOpen) : a && job.waits && lines ? sending.LINES.yes(job.waits === 'pay' ? 'buy' : job.waits === 'send' ? 'send' : 'send or buy', short(job.asked, 400)) : lines && job.draft && !job.sends ? sending.LINES.open(short(job.draft, 400), short(job.keptFor, 300), job.keptBy) : '',
      (((a || job.leftOpen) && job.waits) || (lines && job.draft && !job.sends)) && job.agent ? `The words of the user now, as they wrote them: “${short(job.words[0], 1000)}”.` : '',
      job.since ? 'You have been quiet, because the user talks with somebody or listens to something that you opened. They have spoken to you now. When that goes on after this job, write quiet again before done, and say as little as you can.' : '',
      endless(job), known ? `(${known})` : ''].filter(Boolean).join(' ');
  }
  /** The memory for one job: what it is told, and where what it writes down goes. */
  function remembers(job) {
    if (!learns() || !job || job.off) return {}; const like = memory.like(job.task); job.like = like;
    const said = () => [...recent(chat(job.conv)).slice(-3).flatMap((x) => x.words), ...job.words].join('\n');
    const order = job.words[0] || job.task; // what the user wrote themselves: its language is the one of the answers, not that of a task a chat's agent wrote
    return { memory: { told: memory.told(job.task, { lines: true, order }), known: memory.told(job.task, { order }), keep: (k) => { if (job.kept >= memory.PER_JOB) return { ok: false, why: 'enough for one job' }; const r = memory.keep({ ...k, text: hide(k && k.text, job) }, said(), job.words.join('\n')); if (r.ok) { job.kept++; if (!k.app) job.noted = true; } return r; } }, before: () => (like ? [like] : []) };
  }
  /**
   * What may be begun before the AI has answered: a job that went well twice and began in exactly the same way both times. Only what opens an app or leads somewhere is among it, never what sends, pays, deletes or
   * types, and the hands refuse in advance whatever would need a yes (swoopdive/src/known.js). Not when the words may be an answer to a question, nor when the user has already added something.
   */
  function begins(job) {
    if (job.begun || !learns() || job.off || job.open || job.app || job.words.length > 1) return null; job.begun = true; // once: another model that takes the job over finds it begun
    const { place } = chat(job.conv); const k = memory.starts(job.task, { last: place && now() - place.at < 900000 ? place.app : '' }); return k && { ...k, slipped: () => memory.slipped(k.id) };
  }
  /** What the memory holds for this job, as one text. */
  const known = (task) => { try { return learns() ? String(memory.told(task, { lines: true }) || '') : ''; } catch (_) { return ''; } };
  /** All of it, as the driver takes it (swoopdive-drive.js `mind`). */
  const mind = (job) => (job ? { ...remembers(job), known: () => begins(job), understood: (e) => understood(job, e), heard: (t, typed) => heard(job, t, typed), hide: (t) => hide(t, job) } : {});
  /** The job is over. → `{ waits, yes }`: what waits for the user's yes, and the words of the button that gives it. */
  function finish(job, { status = 'done', message = '', way = null, ms = 0, actions = 0 } = {}) {
    if (!job || !jobs.delete(job.id)) return { waits: '', yes: '' }; const c = chat(job.conv); const said = hide(message, job); if (job.secrets.length) { c.secrets = job.secrets.slice(-20); c.secretsAt = now(); } // covered in the next answers too, and never written down
    if (learns() && !job.off) { try { if (status === 'done' && way) memory.learn({ task: hide(job.task, job), way, ms }); else if (job.like && ['done', 'failed'].includes(status) && actions) memory.missed(job.like.id); } catch (_) {} }
    const now1 = { at: now(), turn: job.turn, words: job.words.map((w) => hide(w, job)), status, said, held: still(job), asks: job.asks, bought: job.bought, typed: hide(job.typed, job), notes: job.notes.map((w) => hide(w, job)), left: null }; job.unsent.left(said).then((l) => { now1.left = { ...l, told: short(hide(l.told, job), 600), ...(l.order ? { order: short(hide(l.order, job), 400) } : {}) }; }, () => {}); c.talk = [...c.talk, now1].slice(-KEPT);
    if (job.place || c.place) c.place = { app: job.place || c.place.app, at: now() };
    if (noted && status === 'done' && !job.off && !waitsFor(now1)) noted.after(c.talk, { kept: job.noted, rows: job.rows, convId: job.conv }).catch(() => {}); // beside everything else: the answer does not wait for it
    if (job.resting) tell({ kind: 'rests', convId: job.conv, on: false }); if (status === 'done' && job.quiet) hush(job.conv, true);
    const w = asking() ? waitsFor(now1) : ''; const waits = w === 'pay' || (w === 'send' && !job.sends) ? w : ''; const yes = waits ? sending.yes(waits, langOf(said)) : '';
    if (waits) offer(job.conv, waits, yes); return { waits, yes };
  }

  /** "Remember that …", "forget that …", "what do you remember?": the answer, without a model and without the screen; '' when it was something else. */
  function about(text) {
    const a = keeping.asked(text); if (!a) return ''; if (!learns()) return 'My memory is turned off. You can turn it on in Settings → Memory.';
    if (a.op === 'add') { const r = memory.add(a.text); return r.ok ? `I will remember that: ${r.item.text}` : r.why; }
    if (a.op === 'drop') { const f = memory.find(a.text); if (f) drop(f.id); return f ? `Forgotten: ${f.text}` : 'I have nothing like that in my memory.'; }
    const { facts, ways } = memory.list(); if (!facts.length && !ways.length) return 'Nothing yet. Write “remember that …” and I keep it.';
    const mine = facts.filter((f) => !f.app).slice(0, 8).map((f) => { const t = f.text.charAt(0).toUpperCase() + f.text.slice(1); return /[.!?।。]$/.test(t) ? t : `${t}.`; }); const apps = facts.filter((f) => f.app).length;
    const more = [apps ? `${apps} ${apps === 1 ? 'thing' : 'things'} about your apps` : '', ways.length ? `the way for ${ways.length} ${ways.length === 1 ? 'job' : 'jobs'}` : ''].filter(Boolean).join(' and ');
    return [...mine, more ? `${mine.length ? 'I also know' : 'I know'} ${more}.` : '', 'All of it stands in Settings → Permissions & Privacy → SwoopDive, where you can delete it.'].filter(Boolean).join(' ');
  }

  return { mode, asking, turn, begin, heard, asksFirst, saidNow, unsent, saidBefore, held, understood, context, endless, known, remembers, mind, finish, hide, about, current, rests, resting: () => !!(current() || {}).resting,
    TOLD: sending.TOLD, chat: (id) => { const c = chats.get(String(id || '')) || {}; return { waits: c.offer || null, quiet: !!c.silent, answers: !!(c.offer || c.answers) }; },
    memory: { list: () => memory.list(), drop: (id) => drop(String(id || '')), clear: () => { if (noted) noted.forget(); if (rest) rest.write({ facts: [], ways: [] }, true); memory.clear(); } } };
}

let live = createAbilities(); // without the app's window (the headless CLI) nothing is asked, held or kept
module.exports = { createAbilities, sealedFile, langOf, now: () => live, use: (a) => { live = a || createAbilities(); return live; } };
