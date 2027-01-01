'use strict';
/**
 * Does the user's own order keep its text back? "Draft a post", "do not send it yet", "let me see it first", "I'll post it myself".
 * The order is read part by part, and a part counts only from its first word on, as what it is: an order, or a word of the user about this text. So nothing that is to be written, and nothing that somebody else is told
 * to do, can keep a text back ("tell Ben not to send it yet", "text Ana I need a draft"). What is not clear is none: then the AI decides, which understands it.
 */
const NOUN = '(?:posts?|tweets?|threads?|(?:e-?)?mails?|messages?|repl(?:y|ies)|answers?|responses?|comments?|letters?|texts?|notes?|captions?|stor(?:y|ies)|invitations?|applications?|forms?|drafts?|reviews?|articles?)';
const IT = `(?:it|this|that|them|these|those|one|anything|everything|any of (?:it|them)|(?:the|my|your|this|that)\\s+(?:\\p{L}+\\s+)?${NOUN})(?!\\p{L})`; const LET = '(?:send|post|publish|submit|tweet|share|release|upload)'; const LETS = `(?:sending|posting|publishing|submitting|tweeting|sharing)`;
const PRESS = `(?:hit|press|click|tap)(?:ing)?\\s+(?:on\\s+)?(?:the\\s+)?(?:${LET}|return|enter|button)(?:\\s+(?:button|key))?`; const SEE = '(?:see|read|check|review|approve|proofread|edit|look(?:\\s+(?:at|over|through))?|(?:have|take)\\s+a\\s+look(?:\\s+at)?|go\\s+(?:over|through)|ok|okay)';
const re = (s) => new RegExp(s, 'iu'); const not = '(?:(?:you\\s+)?(?:do\\s+not|don[\'’]?t)(?:\\s+(?:need|have)\\s+to)?|(?:under|in)\\s+no\\s+(?:circumstances|case)|on\\s+no\\s+account|never|not(?:\\s+(?:to|for))?|no(?:\\s+need\\s+(?:to|for))?|without|you\\s+(?:must|should|may|can)(?:\\s*not|n[\'’]t))'; const soft = '(?:\\s+(?:actually|really|just|ever|even|yet|off|out|now|already|today|tonight|anywhere|either|please|though|at all|for now|right now|right away|for the moment|for me|yourself|to any(?:one|body)))*';
const LATER = '(?:until|till|before|unless|once|when|after|as soon as|if|only)'; const first = `(?:first|before\\s+(?:you|it|anything|${LETS}))(?!\\p{L})`;

/** What is said before an order begins: "ok, now", "can you please", "I want you to". */
const LEAD = re(`^(?:${['please', 'now', 'then', 'just', 'also', 'so', 'ok', 'okay', 'yes', `no(?!\\s+(?:${LETS}|need|one|more))`, 'wait(?!\\s+(?:until|till|for|here|there|before|with))', 'hey', 'well', 'but', 'and', 'or', 'actually', 'finally', 'first', 'only', 'quickly', 'kindly', 'maybe', 'perhaps', 'directly', 'immediately', 'simply', 'go ahead and', 'go and', 'feel free to', 'remember to', 'do remember to', 'be sure to', 'make sure to', '(?:can|could|would|will) you', 'you (?:can|may|should|could)', 'i(?:[\'’]d| would)? (?:want|need|like) you to', 'help me(?: to)?', 'let[\'’]?s'].join('|')})(?!\\p{L})[\\s"“]*`);
const ON = re(`^(?:on|in|at|with|using|use|open|go to|from)\\s+(?:[^\\s]+\\s+){1,4}?(?:to\\s+)?(?=draft\\s)`);
/** Behind this stands what is to be written, or what somebody else shall do. */
const SAYS = /(?<!\p{L})(?:that|whether|if|because|saying|says?|reading|reads|not to|(?:i|we|he|she|they|you)(?=['’\s]))(?!\p{L})/iu; const TELLS = /^(?:tell|ask|text|message|mail|e-?mail|remind|invite|let|warn|advise|inform|get)\s+(?!me(?!\p{L}))(?:[^\s]+\s+){1,4}?(?=to\s)/iu;
/** "Tell Ben …", "answer Ana": somebody is written to, and not the one whom a draft in the same order is for ("tell her that …"). */
const OTHER = /^(?:(?:tell|text|message|mail|e-?mail|answer|inform|invite|thank|dm|let|ask)\s+|(?:reply|respond|write|send (?:an?|the) \p{L}+)\s+to\s+|(?:send|write)\s+(?=\p{Lu}))(?!(?:me|us|him|her|them|it|that|this|what|how|about|in|on|with|as|again|all of it|(?:my|the|a|one) (?:\p{L}+ )?questions?|when|who|where|why|which)(?!\p{L}))/u;
const MAKES = '^(?:write|make|prepare|create|compose|type|do|give|put together|come up with|start|begin|get|have|(?:i|we) (?:need|want))(?:\\s+(?!(?:on|from|about|under|with|to|for|in)(?!\\p{L}))[^\\s]+){0,4}?\\s+drafts?'; const AS = `(?=$|\\s+(?:of|for|about|on|to|in|with|and|by|first|please|ready|${NOUN})(?!\\p{L}))`;

/** "It was not sent", "nothing was posted": what happened, and no ban, where it ends there ("it is not sent until I say so" is one). */
const FACT = `(?:${IT}|nothing)(?:(?:['’]s|\\s+(?:is|was|has|are|were|have|did|got))(?:\\s+(?:still|just|yet|even|actually|really))*(?:\\s+not|n['’]t)?|\\s+(?:still\\s+)?(?:isn|wasn|hasn|aren|weren|haven|didn)['’]t)(?:\\s+(?:yet|been|even|really|actually|got|get|go|gone))*\\s+(?:out|sent|posted|published|submitted|shared)(?!\\p{L})(?:\\s+(?:yet|either|still|at\\s+all|again|so\\s+far))*(?:\\s+(?:please\\s+)?(?:try|send|post|submit|do)(?:\\s+(?:it|this|that))?\\s+again)?\\s*$`;
/** Each of these is looked for from the first word of a part. `kind`: 'draft' it is to be one; 'first' it waits for the user; 'mine' they let it out themselves, or nobody does. `says`: a statement, which can be a part of what is written as well. */
const KEEPS = [
  { kind: 'draft', soft: true, re: re(`^draft(?!\\p{L})(?=\\s)(?!\\s+(?:is|was|are|law|laws|bill|beer|from|picks?|day|number|folder)(?!\\p{L}))|${MAKES}${AS}`) },
  { kind: 'draft', says: true, re: re(`^(?:(?:it|this|that)(?:['’]s|\\s+is)\\s+)?(?:just|only|still|merely)?\\s*(?:as\\s+)?an?\\s+(?:\\p{L}+\\s+)?draft(?:\\s+(?:for now|please|anyway))?$`) }, { kind: 'draft', re: re(`^(?:leave|keep|save|store|put|write|make|type|prepare|create|compose)\\s.*(?:as\\s+(?:an?\\s+|my\\s+)?(?:\\p{L}+\\s+)?|(?:in|to|into)\\s+(?:my\\s+|the\\s+)?)drafts?(?:\\s+folder)?(?:\\s+(?:for now|until|till)(?!\\p{L}).*)?$`) },
  { kind: 'draft', re: re(`^(?:leave|keep|hold|save)\\s+(?:${IT}\\s*)?(?:for now\\s+)?(?:open|unsent|unposted|unpublished|back|there|for me|until|till)(?!\\p{L})|^hold\\s+(?:${IT}\\s*)?off(?!\\p{L})|^(?:wait|stop)\\s+(?:here|there|for\\s+(?:me\\s+to|my\\s+(?:\\p{L}+\\s+)?(?:ok|okay|go|go-ahead|yes|word|say|approval|signal|sign|nod|confirmation|permission|answer|reply|check|review|feedback))|(?:until|till)\\s+(?:i|we)|before\\s+(?:you\\s+)?(?:${LETS}|${LET})|with\\s+${LETS})(?!\\p{L})`) },
  { kind: 'first', re: re(`^(?:let\\s+me\\s+${SEE}(?:\\s+${IT})?(?:\\s+over)?|show\\s+(?:me(?:\\s+${IT})?|${IT}(?:\\s+to\\s+me)?)|(?:ask|check\\s+with|tell|call|ping)\\s+me(?!\\s+before\\s+you\\s+(?!(?:${LET}|do|press|hit|click|go\\s+(?:on|ahead)|continue)(?!\\p{L}))))\\s+${first}|^ask\\s+me\\s+(?:whether|if)\\s+(?:(?:you|it)\\s+(?:should|may|can|shall|could|is|goes)|to)(?!\\p{L})`) },
  { kind: 'first', says: true, re: re(`^(?:i|we)(?:['’](?:d\\s+like\\s+to|ll)|\\s+(?:want\\s+to|wanna|would\\s+like\\s+to|need\\s+to|have\\s+to|must|will|should))\\s+${SEE}(?:\\s+${IT})?(?:\\s+over)?\\s+${first}`) }, { kind: 'first', re: re(`^${LET}\\s+${IT}\\s+(?:only\\s+)?(?:once|when|after|if|as soon as)\\s+(?:i|we)(?!\\p{L})`) },
  { kind: 'mine', says: true, re: re(`^(?:i|we)(?:['’](?:ll|d\\s+like\\s+to|m\\s+going\\s+to)|\\s+(?:will|want\\s+to|would\\s+like\\s+to|would\\s+rather|can|am\\s+going\\s+to))\\s+(?:then\\s+)?(?:(?:${LET}|finish)\\s+(?:${IT}|off)|${PRESS}|do\\s+(?:${IT}|the\\s+(?:rest|${LETS})))(?:\\s+(?:off|out))?(?:\\s+(?:my|our)sel(?:f|ves)|\\s+by\\s+hand|\\s+on\\s+my\\s+own|\\s+later|\\s+tomorrow|\\s+tonight|\\s+then|\\s+from\\s+there)*$`) },
  { kind: 'first', says: true, re: re(`^(?:i|we)[\\s'’].*\\sbefore\\s+(?:(?:it|they)(?:['’]s)?\\s+(?:go(?:es)?\\s+(?:out|live|online|up)|(?:is|are|gets?)\\s+(?:sent|posted|published|submitted|shared|out))(?!\\p{L})|you\\s+${LET}|${LETS})`) },
  { kind: 'mine', re: re(`^let\\s+me\\s+${LET}(?!\\p{L})|^leave\\s+(?:the\\s+)?${LETS}\\s+(?:of\\s+it\\s+)?(?:to|for)\\s+me(?!\\p{L})|^never\\s+mind\\s+${LETS}`) },
  { kind: 'not', re: re(`^${not}${soft}\\s+(?:to\\s+)?(?:${PRESS}|(?:${LET}|${LETS})(?:\\s+or\\s+(?:${LET}|${LETS}))?(?:\\s+${IT})?)${soft}(?:$|\\s+(?:${LATER}|because|so|as|under|in\\s+any|without)(?!\\p{L}))`) },
  { kind: 'not', says: true, re: re(`^(?!${FACT})(?:${IT}|nothing)(?:['’]s)?\\s.*?(?:(?<=^nothing.*)|not\\s+.*?|n['’]t\\s+.*?)(?:go(?:es|ing)?\\s+out|(?:sent|posted|published|submitted|shared))(?!\\p{L})`) },
];
/** "Without posting it", at the end of an order. */
const WITHOUT = re(`\\swithout\\s+(?:${LETS}|${PRESS})(?:\\s+${IT})?$`);
/** Nobody wants to be asked, and "do not forget to send it" is an order to send. */
const FREE = re(`^(?:(?:do\\s+not|don[\'’]?t|never)\\s+(?:forget|hesitate|fail)\\s+to\\s+(?:\\p{L}+\\s+)?|(?:(?:you|there)\\s+)?(?:do\\s+not|don[\'’]?t|needn[\'’]?t|need\\s+not|no|(?:there)?[\'’]?s\\s+no|is\\s+no)\\s+(?:(?:have|need)\\s+to\\s+|need\\s+(?:to|for)\\s+)?(?:ask|check|wait|show|bother|let\\s+me)(?!\\p{L}))`);
const GOES = re(`^(?:(?:send|post|publish|submit|tweet|share|release|upload|forward|deliver)(?!\\p{L})|(?:mail|e-?mail|text|message|dm)\\s+${IT}|${PRESS}|(?:put|get|ship|shoot|fire|push|throw)\\s+${IT}\\s+(?:up|out|online|live|off|over|on\\s+(?:(?:my|our|the)\\s+)?(?:\\p{L}+\\s+)?(?:page|wall|feed|profile|timeline|website|site|blog|channel|facebook|x|linkedin|instagram|reddit|threads))(?!\\p{L})|(?:go|make\\s+it)\\s+live(?!\\p{L})|off\\s+(?:it|they)\\s+go(?:es)?(?!\\p{L})|(?:off|out)\\s+with\\s+it(?!\\p{L})|ship\\s+it(?!\\p{L}))`); const THIS = re(`^\\p{L}+(?:\\s+(?:off|out))?(?:$|\\s+(?:${IT}|(?:an?|the|my|your)\\s+(?:[^\\s]+\\s+){0,2}draft|now|right|straight|today|tonight|on|at|to|in)(?!\\p{L}))`);
const WRITES = /^(?:write|draft|reply|answer|respond|tell|say|comment|compose|type|prepare|make|create|fill|text|message|mail|e-?mail)(?!\p{L})/iu; const verb = (p) => (/(?:send|post|publish|submit|tweet|shar)/i.exec(p) || [''])[0].toLowerCase(); const ENDS = /[.!?;\n。！？؟।]/;

/** What stands before "and send it". 'stays': the user looks at the text or finishes it, and sends it themselves ("I'll read it"). 'doubt': they will do something else ("I'll show it to my wife", "we will arrive at ten"). '': a statement ("I'm ill"), or a wish that something is written ("I want to fill in this form"): an order. */
const I_DO = "^(?:i|we)(?:['’](?:ll|d\\s+(?:like\\s+to|rather)|(?:m|re)\\s+going\\s+to)|\\s+(?:will|can|want\\s+to|wanna|would\\s+(?:like\\s+to|rather)|need\\s+to|have\\s+to|must|should|(?:am|are)\\s+going\\s+to))\\s+(?:(?:just|quickly|first|then|also|only|maybe|probably|still|now)\\s+)*";
const LOOKS_ON = re(`${I_DO}(?:${SEE}|finish|change|correct|fix|add|attach|sign|complete|polish|do)(?!\\p{L})`); const WISH = re("^(?:i|we)(?:['’]d\\s+like\\s+to|\\s+(?:want\\s+to|wanna|need\\s+to|have\\s+to|would\\s+like\\s+to|must|should))\\s+(?:(?:just|quickly|also|now)\\s+)*(?:write|type|compose|make|create|draft|prepare|fill|send|post|publish|submit|share|reply|answer|respond|comment|leave|put|tell|text|message|mail|e-?mail)(?!\\p{L})");
const WILL = re(`${I_DO}\\p{L}|^(?:i|we)\\s+(?!(?:have|had|already)\\s)(?:\\p{L}+\\s+)?${SEE}\\s+${IT}`); /** "I want to finish this mail": by themselves, or is it the order? Asked. "I'll finish it" is theirs. */ const WANTS_DONE = re("^(?:i|we)(?:['’]d\\s+like\\s+to|\\s+(?:want\\s+to|wanna|need\\s+to|have\\s+to|would\\s+like\\s+to|must|should))\\s+(?:(?:just|quickly|also|now)\\s+)*(?:finish|complete|do)(?!\\p{L})");
const mineToo = (p) => (WISH.test(p) ? '' : WANTS_DONE.test(p) ? 'doubt' : LOOKS_ON.test(p) ? 'stays' : WILL.test(p) ? 'doubt' : '');
/** The parts of what was said: { text, by: the word or sign before it, sentence }. */
function parts(said) {
  const r = []; let by = ''; let sentence = 0; const all = said.split(/([.!?;\n]+(?=\s|$)|[,()–—]+|:(?!\d|\/\/)|\s-\s|(?<![\p{L}\p{M}])(?:and|but|then)(?![\p{L}\p{M}]))/iu);
  for (let i = 0; i < all.length; i++) { if (i % 2) { const s = all[i].trim().toLowerCase(); if (ENDS.test(s)) { sentence++; by = '.'; } else if (by !== '.' || s !== ',') by = s === 'and' && by === ',' ? 'and' : by === '.' || (by === 'but' && s === ',') ? by : s; if (s === 'then') by = by === '.' ? '. then' : 'then'; continue; } const text = all[i].replace(/\s+/g, ' ').trim(); if (/[\p{L}\p{N}]/u.test(text)) { r.push({ text, by, sentence }); by = ''; } }
  return r;
}
const bare = (t) => { let p = t; for (let i = 0; i < 6; i++) { const q = p.replace(LEAD, ''); if (q === p || !q) break; p = q; } return p.replace(ON, ''); };

/** A label behind which an order stands, and not the text: "Important: …". */
const NOTES = /(?<!\p{L})(?:important|note|nb|n\.b|ps|btw|attention|careful|one thing|remember|but|draft)\s*$/iu;
/** One thing that the user has said → { is: 'stays', 'goes' or '' (it says nothing of it, or both), kind }. `seen`: what speaks of it in other languages, [{ at, out, kind }]. */
function read(said) {
  let is = ''; let kind = ''; let did = ''; let wrote = 0; let other = false; let mixed = false; let last = -1; let told = -1; let quoted = -1; let drafts = false; let unsure = false; const all = parts(said);
  const keep = (k, soft1, s) => { if (soft1) { if (is) return; if (other) { mixed = true; return; } } is = 'stays'; kind = k; last = s; if (k === 'draft') drafts = true; };
  all.forEach(({ text, by, sentence }, i) => {
    const own = by === 'but' || sentence !== told; if (by === ':' && (wrote === sentence + 1 || (i && !NOTES.test(all[i - 1].text)))) { quoted = sentence; return; } if (quoted === sentence && by !== 'but') return; // behind a colon stand the words themselves
    const p = bare(text); const at = [SAYS, TELLS].map((x) => { const m = x.exec(p); return m && (x === TELLS || m.index > 4) ? (x === TELLS ? m[0].length : m.index) : Infinity; }); const cut = Math.min(...at); const order = (cut === Infinity ? p : p.slice(0, cut)).trim();
    if (FREE.test(p)) { const g = /(?:forget|hesitate|fail)/i.test(p); if (is !== 'stays' || kind === 'draft') { if (g) { is = 'goes'; did = verb(p); last = sentence; } else if (!is) is = 'goes'; } return; }
    for (const k of KEEPS) {
      const t = k.soft ? order : k.says ? text.replace(/^(?:and|but|so|well|ok|okay|no|wait)\s+/i, '') : p; if ((k.says && !own && told === sentence) || !(k.re.test(t) || (k.says && k.re.test(p)))) continue;
      if (k.kind === 'not') { const later = new RegExp(`(?<!\\p{L})(?:yet|now|${LATER})(?!\\p{L})`, 'iu').test(p); if (is === 'goes' && !later && verb(p) && did !== verb(p)) return; keep(later ? 'first' : 'mine', false, sentence); return; }
      if (k.kind === 'first' && !wrote && all.slice(i + 1).some((x) => WRITES.test(bare(x.text)))) return; // "show me her mail first, then write …"
      keep(k.kind, k.soft, sentence); if (k.soft) { wrote = sentence + 1; if (cut !== Infinity) told = sentence; } return;
    }
    if (WITHOUT.test(order)) { keep('mine', false, sentence); return; }
    const too = GOES.test(p) && /^(?:and|then)$/.test(by) && i && all[i - 1].sentence === sentence ? mineToo(bare(all[i - 1].text)) : ''; if (too === 'doubt') unsure = true;
    if (GOES.test(p) && (/(?<!\p{L})(?:(?:my|our)sel(?:f|ves)|by hand|on my own)(?!\p{L})/iu.test(p) || too === 'stays')) { if (own) keep('mine', false, sentence); return; } // "I'll read it and send it"
    if (GOES.test(p)) { const it = THIS.test(p); if (is === 'stays' && kind === 'first' && (last === sentence || /then/.test(by))) return; if (is === 'stays' && !it) { mixed = true; return; } is = 'goes'; kind = ''; did = verb(p); last = sentence; if (!it) { wrote = sentence + 1; other = true; if (cut !== Infinity) told = sentence; } return; }
    if (OTHER.test(p[0].toLowerCase() + p.slice(1))) { if (is === 'stays') mixed = true; other = true; wrote = sentence + 1; } if (WRITES.test(p)) wrote = sentence + 1; if (cut !== Infinity && (WRITES.test(p) || TELLS.test(p))) told = sentence;
  });
  return mixed && is === 'stays' ? { is: '', kind: '', drafts } : { is, kind: is === 'stays' ? kind : '', drafts, unsure };
}
/** Does this order want something to go out, or to be written to somebody? Then "it is sent" in the answer is about this job, and not about the world. */
const GOING = '(?:posts?|tweets?|threads?|(?:e-?)?mails?|messages?|repl(?:y|ies)|answers?|comments?|invitations?|applications?|forms?|reviews?|dms?)'; const ASKED = '(?!\\s+(?:me|this|(?:my|this|the|a|one)\\s+(?:\\p{L}+\\s+)?questions?|in\\s+(?:one|two|three|a|short|few)\\s+(?:\\p{L}+\\s+)?(?:sentences?|words?|lines?)|when|what|who|where|why|how|which)(?!\\p{L}))'; /* "answer my question": that is for the user themselves */ const SENDS = re(`^(?:write(?!\\s+down(?!\\p{L}))|make|create|compose|draft|type|leave|fill|prepare|put)\\s+(?:[^\\s]+\\s+){0,4}?${GOING}(?!\\p{L})|^(?:reply|respond|comment|rsvp|answer)(?!\\p{L})${ASKED}`);
function wants(said) { let quoted = -1; let wrote = 0; return parts(said).some(({ text, by, sentence }) => { if (by === ':' && wrote !== sentence + 1) quoted = sentence; if (quoted === sentence) return false; const p = bare(text); wrote = sentence + 1; return GOES.test(p) || SENDS.test(p) || OTHER.test(p[0].toLowerCase() + p.slice(1)); }); }
/** Is it only said that nothing has gone out, and nothing wanted? */
const ONLY_FACT = re(`^(?:(?:no|but|oh|hey|well|so|ok|okay)(?!\\p{L})\\s*)*${FACT}`); const remark = (said) => { const all = parts(said).filter((p) => !/^(?:no|but|oh|hey|well|so|ok|okay)$/i.test(p.text)); return all.length > 0 && all.every((p) => ONLY_FACT.test(p.text)); };
module.exports = { read, wants, remark };
