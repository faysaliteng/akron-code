'use strict';
/**
 * Words with a meaning of their own when they are spoken: "stop" in the languages of the speech models, and the name the
 * app answers to. A stop word only counts when nothing else is said: "stop the music" is a command.
 */
const path = require('path'); const { latin, foreign } = require('./letters');
const NAMES = require('./names');
const STOP = [
  'stop', 'stop it', 'stop that', 'stop now', 'stop the job', 'stop everything', 'stop working', 'cancel', 'cancel it', 'cancel that', 'cancel the job', 'abort', 'halt', 'enough', "that's enough", // en
  'stopp', 'anhalten', 'aufhören', 'hör auf', 'abbrechen', 'abbruch', 'brich ab', 'genug', // de
  'arrête', 'arrête ça', 'arrêtes', 'arrêter', 'arrêtez', 'arrête-toi', 'arrêt', 'annule', 'annuler', 'annulez', 'assez', 'ça suffit', // fr
  'para', 'parar', 'para ya', 'detente', 'detén', 'alto', 'cancela', 'cancelar', 'basta', 'ya basta', // es
  'fermati', 'ferma', 'fermo', 'fermare', 'annulla', 'annullare', 'smettila', // it
  'pare', 'pára', 'pare já', 'cancele', 'chega', // pt
  'stoppen', 'annuleer', 'annuleren', 'hou op', 'ophouden', 'genoeg', // nl
  'zatrzymaj', 'zatrzymaj się', 'przestań', 'anuluj', 'dość', 'stój', 'przerwij', // pl
  'стоп', 'остановись', 'останови', 'остановить', 'хватит', 'отмена', 'отмени', 'отменить', 'прекрати', 'стой', // ru
  'зупинись', 'зупини', 'зупинити', 'досить', 'скасуй', 'скасувати', 'відміна', 'припини', 'стій', // uk
  'dur', 'durdur', 'iptal', 'iptal et', 'yeter', 'bırak', // tr
  'توقف', 'قف', 'أوقف', 'إلغاء', 'ألغ', 'كفى', 'ستوب', // ar
  'रुको', 'रुकिए', 'रुक जाओ', 'रोको', 'रोक दो', 'बस', 'बस करो', 'रद्द करो', 'स्टॉप', // hi
  'থামো', 'থামুন', 'থাম', 'থামাও', 'বন্ধ করো', 'বন্ধ কর', 'বাতিল', 'বাতিল করো', 'স্টপ', // bn
  '停', '停止', '停下', '停下来', '停一下', '取消', '别动', '住手', // zh
  'ストップ', '止まれ', '止まって', '止めて', '止めろ', 'とめて', 'とまれ', 'やめて', 'やめろ', '中止', 'キャンセル', // ja
  '멈춰', '멈춰요', '멈추세요', '그만', '그만해', '정지', '중지', '취소', '스톱', // ko
];
/** A pause, and going on after it; like a stop word only when nothing else is said. */
const PAUSE = ['wait', 'wait a moment', 'wait a minute', 'wait a second', 'hold on', 'hang on', 'pause', 'pause it', 'one moment', 'not yet', 'warte', 'warte mal', 'moment', 'moment mal', 'einen moment', 'attends', 'attendez', 'un moment', 'espera', 'espere', 'un momento', 'aspetta', 'aspetti', 'pausa', 'espera aí', 'wacht', 'wacht even', 'poczekaj', 'czekaj', 'подожди', 'подождите', 'пауза', 'зачекай', 'bekle', 'انتظر', 'रुको ज़रा', 'इंतज़ार करो', 'অপেক্ষা করো', 'অপেক্ষা করুন', '等一下', '等等', '待って', 'ちょっと待って', '잠깐', '잠깐만', '기다려'];
const ON = ['go on', 'continue', 'carry on', 'keep going', 'resume', 'go ahead', 'proceed', 'weiter', 'mach weiter', 'weitermachen', 'fortfahren', 'continue maintenant', 'vas-y', 'allez-y', 'reprends', 'sigue', 'continúa', 'continua', 'adelante', 'vai avanti', 'avanti', 'riprendi', 'continue agora', 'ga door', 'ga verder', 'doorgaan', 'kontynuuj', 'dalej', 'продолжай', 'продолжайте', 'дальше', 'продовжуй', 'далі', 'devam', 'devam et', 'تابع', 'استمر', 'जारी रखो', 'आगे बढ़ो', 'চালিয়ে যাও', '继续', '続けて', '계속', '계속해'];
const PLEASE = ['please', 'bitte', "s'il te plaît", "s'il vous plaît", 'por favor', 'per favore', 'alsjeblieft', 'proszę', 'пожалуйста', 'будь ласка', 'lütfen', 'من فضلك', 'कृपया', 'প্লিজ', '请', 'ください', '주세요', 'now', 'jetzt', 'ok', 'okay', 'no', 'hey swoopdive'];
/** Small letters, no marks, no accents where they are only writing (Latin, Greek, Cyrillic й stays й; Arabic without vowel signs). */
const flat = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[’`´]/g, "'").replace(/[\u064B-\u0652\u0670\u0640]/g, '').replace(/[أإآ]/g, 'ا').normalize('NFD').replace(/([a-z])\p{M}+/gu, '$1').normalize('NFC').replace(/[^\p{L}\p{M}\p{N}']+/gu, ' ').trim();
const STOPS = new Set(STOP.map(flat)); const PAUSES = new Set(PAUSE.map(flat)); const ONS = new Set(ON.map(flat)); const POLITE = PLEASE.map(flat).sort((a, b) => b.length - a.length);
const NO_SPACES = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;

/** Is this only a stop word? Also said twice, or with a please. */
const isStop = (text) => only(text, STOPS); const isPause = (text) => only(text, PAUSES); const isGoOn = (text) => only(text, ONS);
function only(text, WORDS) {
  let t = flat(text); if (!t || t.length > 60) return false;
  for (let again = true; again;) {
    if (WORDS.has(t)) return true;
    again = false;
    for (const p of POLITE) { const cut = t.startsWith(`${p} `) ? t.slice(p.length + 1) : t.endsWith(` ${p}`) ? t.slice(0, -p.length - 1) : NO_SPACES.test(p) && t !== p && t.startsWith(p) ? t.slice(p.length).trim() : NO_SPACES.test(p) && t !== p && t.endsWith(p) ? t.slice(0, -p.length).trim() : ''; if (cut) { t = cut; again = true; break; } }
  }
  const words = t.split(' '); for (let n = 1; n <= words.length / 2; n++) { const first = words.slice(0, n).join(' '); if (words.length % n === 0 && WORDS.has(first) && words.every((w, i) => w === words[i % n])) return true; }
  return words.length > 1 && words.length <= 4 && words.every((w) => WORDS.has(w));
}
/** A stop word anywhere: only for what is heard while the app itself is talking. */
function hasStop(text) { const t = ` ${flat(text)} `; for (const s of STOPS) if (NO_SPACES.test(s) ? t.includes(s) : t.includes(` ${s} `)) return true; return false; }

/**
 * "Hey SwoopDive" the way the speech models write it, collected from twenty voices with their accents: "hey, swoop dive", "Hey Soup Dive",
 * "Hey sweep die". It needs the greeting: the bare name is a topic, not a call.
 */
const SWOOP = "(?:k?s[wvu]?(?:oo|o|u|ou|uo|ee|eo|a|i)(?:p+|b)e?d?|s[lchtn]+oo?[pt]|s[lh]?oo[pt]|sloop|slope|sleep|swoo|wh?oops?|super|suop|swimm?[tp]?|smooth|свуп|суп|суип|сўп|сув|سووب|سوب|سوووب|स्वूप|सूप|स्वुप|সুপ|সোয়ুপ|স্যুপ|সোয়াপ|スウープ|スープ|スワップ|스웁|스우프|수프|스쿱)";
const DIVE = "(?:d(?:ive|ives|ived|iver|ife|yve|aive|ay|rive|ie|ied|ies|ime|eif|ave|iev|ite)|дайв|даив|даиф|дайф|دايف|डाइव|ডাইভ|ダイブ|다이브)";
const END = '(?=$|[\\s,.!?…:;"”、。，！？،؟।-])';
const HEY = '(?:hey|hei|hay|hi|ey|he|ok|okay|hé|hello|hallo|эй|хей|окей|هاي|हे|হে|嘿|ヘイ|ねえ|헤이|オーケー)';
const WAKE = new RegExp(`(?:^|[\\s,.!?…"“¡¿-])${HEY}[\\s,.!、，،-]*${SWOOP}[\\s,.-]*${DIVE}${END}[\\s,.!?…:;"”、。，！？،؟।-]*`, 'iu');
/** The same in any other script, by its sound: "हे सूपदायव", "হে শুব দাযই", "헤이스우 다이프", "Эй, Свобдев". Only where the text has letters that are not Latin, and only at its beginning. */
const SAID = /^[^a-z]*(?:h+[aei]+[yi]*|e[yi]|oi|ok[aei]*[yi]?|hello|halo)[^a-z]*s+h?(?:[eu]*(?:[aeiou]?[wvb]+)?[uoaw][aeiou]*[ \-]*[pbfv]+h?[aeiou]*t?[aeiou]*[ \-]*d+h?(?:a+h?[iye]+|e+[iyv]|i+[vfb]|aev)[aeiouy]*[vfbpgw]*[aeu]{0,2}|[eu]*[wu]*[ou]+[ \-]*o?[ \-]*[dt]+a[iy]+[aeu]*[vbfp]+[aeiou]{0,2})(?![a-z])/;
function bySound(text) {
  if (!foreign(text)) return null; const l = latin(text); const m = SAID.exec(l.text); if (!m) return null; const at = m[0].length;
  let i = at < l.from.length ? l.from[at] : l.end; if (at < l.from.length && l.from[at - 1] === i) { let k = at; while (k < l.from.length && l.from[k] === i) k++; i = k < l.from.length ? l.from[k] : l.end; } // not in the middle of a letter
  return l.of.slice(i).replace(/^[\p{M}\s,.!?…:;"”、。，！？،؟।-]+/u, '').trim();
}
/** What else the name turns into: "Okay, so up dive", "Hey, who died? Open…", "Hey swoop. I've opened…". That counts only at the very start, and when a command follows; after what is clearly the name, nothing may follow as well. */
const NEAR = new RegExp(`^[\\s.…-]*(?:hey|hei|hay|hi|ey|he|okay|ok|oh)[\\s,.!-]*(?:(${SWOOP}[\\s,.-]*(?:time|type|live|life|five|nine|knife|guy|i've|they've|the|they|da|di)|so,? ?(?:up|op|auf|ob) ?${DIVE}|so ?(?:updive|optive|opdive)|we ?dive)|s[wlh]?oop|who(?:'s)?[\\s,.-]+(?:died|dive|time|dived)|(?:so |we |she's )?(?:blue|book|root|mood|moon|woo|wood|good|you|whoo|we|so|or)[\\s,.-]*(?:${DIVE}|time|live|five))(?=$|[\\s,.!?…])[\\s,.!?…-]*(.*)$`, 'isu');
/** How the greeting runs into the name with an accent: "His whoop dive", "Kswoop dive", "Face with dive", "Facebook Dive". No greeting stands there any more, so a command has to follow. */
const RUN_ON = new RegExp(`^[\\s.…-]*(?:(?:his|he's|he'll|has|hace|haze|hayes|hase|hells|helfs|face|ace|case|gays|gee|a|and|k|oh|ha[iy]?|days)[\\s,.'-]*(?:${SWOOP}|[ewfh]?w?(?:oo|o)(?:p|b)s?|wook|wooed|would|wood|root|mood|moon|who|woo|will|with|blue)|facebook|hasewoop|hasewn?|hayswoop|heyswoop|ai?swoo?p|face ?woo|helfs ?wo,?(?: ?(?:auf|ob|ab|auch))?|sha?zoo)[\\s,.-]*(?:${DIVE}|live|diet)(?=$|[\\s,.!?…])[\\s,.!?…-]*(.*)$`, 'isu');
const CLEAR = /^\W*(?:(?:face|ace|case|hace|haze|hayes|hase|has|his|k|hay|a)\W*(?:s?wh?oo[pb]s?|s[lw]oop|[fh]oop|woo)|hasewn?)\W*(?:dive|died?)\W*$/i; // with nothing behind it only what nobody says otherwise
/** The name alone, right before a plain command: "SwoopDive, open the browser". */
const BARE = new RegExp(`^[\\s.…-]*(?:${SWOOP}[\\s-]?(?:${DIVE}|live|time|five|5|guy|i've)|so dive)[\\s,.!?…-]+((?:please |now )*(?:open|opened|close|closed|start|started|stop|scroll|search|type|press|click|play|pause|switch|zoom|new tab|new window|undo|minimi[sz]e)\\b(?! (?:to|of|in|into|on|and|is|was|for)\\b).*)$`, 'isu');
const NEXT = /^(?:$|(?:please |can you |could you |now )*(?:open|opened|close|closed|start|started|launch|stop|stopped|cancel|new|go|going|search|find|type|press|click|scroll|play|show|write|send|take|make|switch|turn|zoom|copy|paste|undo|redo|save|minimi[sz]e|again|repeat|what|how|tell|read|call|set|add|create|book|look)\b)/i;
const hears = (s) => s.trim().replace(/^opened\b(?= (?:the|a|an|my|your)\b)/i, 'open').replace(/^(clos|start|stopp)ed\b/i, (x) => ({ closed: 'close', started: 'start', stopped: 'stop' })[x.toLowerCase()]);
/* The name the user gave it ("Hey Minu"). The speech models write a name they do not know in their own way, "menu", "me new", "Minoo", so what counts is how it sounds. */
const VOWEL = /[aeiou]/; const NEAR_BY = { b: 'p', d: 't', g: 'k', v: 'f', m: 'n', s: 'c' }; const near = (a, b) => NEAR_BY[a] === b || NEAR_BY[b] === a;
/** A word by its sound, roughly: one letter for each sound, no matter how it is spelled, in whatever script. */
const sound = (s) => (foreign(s) ? latin(s).text : String(s)).normalize('NFD').replace(/(?<=[a-z])\p{M}+/giu, '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '').replace(/x/g, 'ks').replace(/ph/g, 'f').replace(/qu/g, 'kv').replace(/c(?=[eiy])|z/g, 's').replace(/ck|[cq]/g, 'k').replace(/w(?=[aeiou])/g, 'v').replace(/^y(?=[aeiou])/, 'j')
  .replace(/ee|ea|ie|y/g, 'i').replace(/oo|ou|ew|ue|eu/g, 'u').replace(/ai|ei|ey/g, 'e').replace(/au|aw|oa|ow/g, 'o').replace(/h/g, '').replace(/(.)\1+/gu, '$1').replace(/(?<=.{2}[^aeiou])e$/, '');
/** How far two sounds are apart: a vowel for another counts half, a consonant whole. */
function apart(a, b) {
  const x = [...a]; const y = [...b]; const cost = (c) => (VOWEL.test(c) ? 0.5 : 1); let row = [0]; for (const c of y) row.push(row[row.length - 1] + cost(c));
  for (const c of x) { const was = row; row = [was[0] + cost(c)]; y.forEach((d, j) => row.push(Math.min(was[j + 1] + cost(c), row[j] + cost(d), was[j] + (c === d ? 0 : (VOWEL.test(c) && VOWEL.test(d)) || near(c, d) ? 0.5 : 1)))); }
  return row[y.length];
}
let own = null; // { sound, words, most, spelled }
/** From now on it answers to this name as well as to "SwoopDive". `spelled`: how the speech model wrote it when the user said it. */
function nameIs(name, spelled = []) { const n = String(name || '').trim(); const s = sound(n); own = !s || /^swoop ?dive$/i.test(n) ? null : { sound: s, words: n.split(/[\s-]+/).length, most: s.length < 3 ? 0 : Math.max(0.5, s.length * 0.2), spelled: new Set(spelled.map(sound)) }; }
const WORD = /^[\s,.!-]*([\p{L}\p{M}\p{N}'’]+)/u;
/** Does a text begin with the name? { d: how far it is off, rest, halt: a pause was heard after it }, the closest reading of its first words. Written as more words than it has ("my new") it is off by a little. */
function begins(t) {
  let end = 0; let said = ''; let best = null;
  for (let i = 0; i < own.words + 2; i++) { const m = WORD.exec(t.slice(end)); if (!m || (i && /[,.!?]/.test(m[0].slice(0, -m[1].length)) && best)) break; end += m[0].length; said += m[1]; const s = sound(said); const d = Math.min(own.spelled.has(s) ? 0.2 : 9, apart(s, own.sound) + (i >= own.words ? 0.2 : 0)); if (d <= own.most && (!best || d < best.d)) best = { d, halt: /^\s*[,.!?…:;-]/.test(t.slice(end)), rest: t.slice(end).replace(/^[\s,.!?…:;"”-]+/, '') }; }
  return best;
}
const GREETS = new RegExp(`(?:^|[\\s,.!?…"“¡¿-])(${HEY}|hej|ei)(?=[\\s,.!-])`, 'giu');
/** What follows the user's own name, or null. The further off it sounds, the more has to speak for it. */
function calledOwn(t) {
  for (const g of t.matchAll(GREETS)) { const m = begins(t.slice(g.index + g[0].length)); if (m && (!m.rest ? m.d <= 0.5 || own.sound.length > 5 : NEXT.test(m.rest) || ((!m.d || (m.d <= 0.5 && m.halt)) && !/^(?:hi|he|hello|hallo|ok|okay)$/i.test(g[1])))) return m.rest; }
  for (const run of [/^[\s.…"“¿¡-]*(?:hey|hei|hej|hay|hé|he|hi|ey|ei)(?=\p{L}{2})/iu, /^[\s.…"“¿¡-]*(?:helly|hele|heli|hel|hen|ha|h)(?=\p{L}{2})/iu]) { const at = run.exec(t); const m = at && begins(t.slice(at[0].length)); if (m && (m.rest ? m.d <= 0.5 && NEXT.test(m.rest) : m.d <= (own.sound.length > 3 && /^\W*he[yi]/i.test(t) ? 0.5 : 0))) return m.rest; } // "Heymenu, open …"
  const bare = begins(t.replace(/^[\s.…"“-]*(?:(?:a|e|ei|et|hej)[\s,.]+)?/i, '')); return bare && bare.d <= 0.5 && COMMAND.test(bare.rest) ? bare.rest : null; // the name alone, right before a plain command
}
/** Somebody else is called: "Hey David, …". The part that listens for the own name by its sound is generous; what the speech model wrote settles it. */
function calledOther(text) {
  if (!own) return false; const t = String(text || ''); GREETS.lastIndex = 0; const g = GREETS.exec(t); GREETS.lastIndex = 0; const m = g && WORD.exec(t.slice(g.index + g[0].length)); if (!m) return false;
  const w = flat(m[1]).replace(/'s?$/, ''); const s = sound(w); return NAMES.has(w) && !own.spelled.has(s) && apart(s, own.sound) > 0.5;
}
const COMMAND = /^(?:please |now )*(?:open|close|start|stop|scroll|search|type|press|click|play|pause|switch|zoom|new tab|new window|undo|minimi[sz]e)\b(?! (?:to|of|in|into|on|and|is|was|for)\b)/i;
/** What only the name turns into when it was said too shortly: "Hey swoop dog. Open …". "Swooped down" and the like are plain English and stay out. */
const BROKEN = new RegExp(`^[\\s.…"“-]*(?:hey|hei|hay|hi|ey|he|a|okay|ok)[\\s,.!-]*s[pw]oop[\\s,.-]*(?:${DIVE}|(?!down)d\\p{L}{0,3}|guide)[\\s,.!?…-]+(.*)$`, 'isu');
const broken = (t) => { const m = BROKEN.exec(t); return m && m[1].trim() && NEXT.test(m[1].trim()) ? hears(m[1]) : null; };
/** What follows the name, or null when it was not called. */
function called(text) {
  if (own) { const mine = calledOwn(String(text || '').replace(/[’`´]/g, "'")); if (mine != null) return mine; }
  const t = String(text || '').replace(/o{3,}/gi, 'oo'); if (/^\W*swoop ?dive\W*$/i.test(t)) return ''; const m = WAKE.exec(t); if (m) { const rest = t.slice(m.index + m[0].length).trim(); return /^hi\b|^he\b/i.test(m[0].trim()) && rest && !NEXT.test(rest) ? null : rest; }
  const said = bySound(t); if (said != null) return said;
  const s = t.replace(/[’`´]/g, "'"); const far = RUN_ON.exec(s); if (far && (far[1].trim() ? NEXT.test(far[1].trim()) : CLEAR.test(s))) return hears(far[1]); const bare = BARE.exec(s); if (bare) return hears(bare[1]);
  const so = broken(s); if (so != null) return so; const n = NEAR.exec(s); if (!n) return null; const rest = n[2].trim(); if (rest && !n[1] && /^(?:how|what|can|could|call|look|tell|read|now|please)\b/i.test(rest)) return null; // someone of a name like it
  return rest ? (NEXT.test(rest) ? hears(rest) : null) : n[1] ? '' : null;
}

/** Two sentences read as one, because the first was short and not understood: what follows the name, or null. A pause stood between them, so nothing counts here that is only a little like the name. */
function calledBoth(text) {
  const t = String(text || '').replace(/o{3,}/gi, 'oo'); if (own) { const mine = calledOwn(t.replace(/[’`´]/g, "'")); if (mine) return mine; }
  if (WAKE.test(t) || bySound(t) != null) return called(t) || null; return broken(t.replace(/[’`´]/g, "'"));
}

/** "Show me how to …": the user wants to do it, and be shown where. */
const HOW = /^(?:show me how|teach me|(?:can|could) you show me how|show how|zeig(?:e|en sie)? (?:mir|uns)(?: mal| bitte)*,? wie|montre(?:[- ]moi|z[- ]moi)? comment|(?:muéstrame|enséñame|muestra)(?: a)? c[oó]mo|(?:mostra|mostre|ensina)(?:[- ]me)? como\b|me (?:mostr[ae]|ensin[ae]) como\b|(?:mostrami|fammi vedere|insegnami) come\b|laat (?:me|mij)(?: even)? zien hoe|pokaż(?: mi)?,? jak|покажи(?:те)?(?: мне| мені)?,? (?:как|як)|bana .{2,80} (?:göster|öğret)|(?:ارني|علمني) كيف|मुझे (?:दिखाओ|दिखाइए|बताओ|सिखाओ) (?:कि )?कैसे|আমাকে (?:দেখাও|দেখান|শেখাও) (?:কীভাবে|কিভাবে)|(?:教我|告诉我怎么|给我演示)|.{2,80}(?:方法を(?:教えて|見せて)|やり方を)|.{2,80}(?:방법을?|하는 법을?) ?(?:알려|보여|가르쳐))/iu;
const wantsShown = (text) => HOW.test(String(text || '').normalize('NFC').replace(/[أإآ]/g, 'ا').trim());

/** The language of a text: the engine's own guess. It lies in `core/` in a built app, in the folder above in the repository. */
const { langOf } = require(path.join(__dirname, '..', '..', '..', 'swoopdive', 'src', 'language.js'));
/** How the models write "stop" and "cancel" now and then. Only looked at while a job runs, where one such word can mean nothing else. */
const NEARLY = new Set(['stuck', 'stock', 'stock it', 'stob', 'stub', 'stopped', 'stop the', 'stopen', 'estupo', 'council', 'counsel', 'cancels', 'abrechen', 'firmati', 'a nulla', 'anula']);
const nearlyStop = (text) => isStop(text) || NEARLY.has(flat(text));
/** "What next?" – "nothing": the talk is over. */
const BYES = new Set(['no', 'nope', 'no thanks', 'no thank you', 'nothing', 'nothing else', 'nothing more', 'thats all', "that's all", 'that is all', 'that was all', 'thats it', "that's it", 'thanks', 'thank you', 'thank you very much', 'ok thanks', 'okay thanks', 'ok thank you', 'okay thank you', 'bye', 'bye bye', 'goodbye', 'im done', "i'm done", 'we are done', 'nein', 'nein danke', 'danke', 'das wars', "das war's", 'das war alles', 'nichts', 'nichts mehr', 'tschüss', 'non', 'non merci', 'merci', "c'est tout", 'cest tout', 'rien', 'no gracias', 'gracias', 'eso es todo', 'nada', 'nada más', 'no grazie', 'grazie', 'è tutto', 'basta così', 'não', 'não obrigado', 'obrigado', 'obrigada', 'é tudo', 'nee', 'nee dank je', 'dank je', 'dat is alles', 'nie dziękuję', 'dziękuję', 'to wszystko', 'нет', 'нет спасибо', 'спасибо', 'это всё', 'это все', 'дякую', 'це все', 'hayır', 'teşekkürler', 'teşekkür ederim', 'hepsi bu', 'لا', 'شكرا', 'لا شكرا', 'नहीं', 'धन्यवाद', 'शुक्रिया', 'बस', 'না', 'ধন্যবাদ', 'আর কিছু না', '不用了', '没有了', '谢谢', 'いいえ', 'ありがとう', '以上です', '아니요', '감사합니다', '됐어요']);
const unnamed = (t) => { if (!own) return t; const w = t.split(' '); for (let n = own.words + 1; n > 0; n--) if (w.length > n) { const s = sound(w.slice(-n).join('')); if (own.spelled.has(s) || apart(s, own.sound) <= Math.min(0.5, own.most)) return w.slice(0, -n).join(' '); } return t; }; // "thanks, Minu"
const BYED = new Set([...BYES].map(flat)); // the way they are compared: "tschüss" is "tschuss"
const isBye = (text) => { const t = unnamed(flat(text)).replace(/^(?:oh|ah|okay|ok|alright|all right|great|perfect|good|well|super|gut) (?=.)/, '').replace(/ s[wv]?(?:oo|ou|u|ee)p ?div?e$/, ''); return BYED.has(flat(text)) || BYED.has(t); };
/** How the model wrote the name in a sentence that was read out ("Hey Minu, open the browser."), when that is worth remembering: what stands between the greeting and the known word. Never a word that people say after "hey" anyway. */
function spelling(text, after) {
  const m = new RegExp(`^\\W*(?:${HEY})[\\s,.!-]+(.{2,30}?)[\\s,.!?-]+${after}\\b`, 'iu').exec(String(text || '')); if (!m || !own) return ''; const s = sound(m[1]);
  return s.length > 1 && flat(m[1]).split(' ').length <= own.words + 2 && !/^(?:you|there|man|guys|girl|boy|mom|mum|dad|it|the|what|how|so|and|or|no|yes|we|i|can|please|well|look|listen|wait|everyone|everybody|all|honey|baby|dude|bro)$/.test(flat(m[1])) && apart(s, own.sound) <= Math.max(1.5, own.sound.length * 0.5) ? flat(m[1]) : '';
}
module.exports = { nameIs, calledOther, spelling, sound, apart, isBye, nearlyStop, isStop, isPause, isGoOn, hasStop, called, calledBoth, flat, langOf, wantsShown, STOP };
