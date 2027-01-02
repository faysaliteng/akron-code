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
  'stop scrolling', 'stop the scrolling', 'stop scrolling down', 'stop scrolling up', 'stop dictating', 'stop dictation', 'stop the dictation', 'end dictation', 'end the dictation', 'stop reading', // what goes on until it is told so (onward.js)
  'hör auf zu scrollen', 'nicht mehr scrollen', 'scrollen stoppen', 'diktat beenden', 'diktat ende', 'ende diktat', 'arrête de défiler', 'arrête de faire défiler', 'arrête la dictée', 'fin de la dictée', 'deja de desplazar', 'deja de desplazarte', 'para de desplazar', 'termina el dictado', 'fin del dictado',
  'pare de rolar', 'para de rolar', 'fim do ditado', 'smetti di scorrere', 'fine dettatura', 'स्क्रॉल बंद करो', 'स्क्रॉल करना बंद करो', 'स्क्रॉल रोको', 'लिखना बंद करो', 'স্ক্রল বন্ধ করো', 'স্ক্রল করা বন্ধ করো', 'স্ক্রল থামাও', 'লেখা বন্ধ করো',
];
/** While the page scrolls by itself: another pace, or the other way. '' for everything else. */
/* While the page scrolls by itself, and only then: what a speech model makes of a short "scroll up" ("scroll out") can mean nothing else at that moment. */
const PACE = { faster: ['faster', 'a bit faster', 'a little faster', 'scroll faster', 'speed up', 'schneller', 'etwas schneller', 'plus vite', 'más rápido', 'mais rápido', 'più veloce', 'और तेज', 'तेज', 'আরও জোরে', 'আরো জোরে', 'জোরে'], slower: ['slower', 'a bit slower', 'a little slower', 'scroll slower', 'slow down', 'too fast', 'langsamer', 'etwas langsamer', 'zu schnell', 'moins vite', 'plus lentement', 'más despacio', 'más lento', 'mais devagar', 'più piano', 'più lento', 'धीरे', 'और धीरे', 'আস্তে', 'আরও আস্তে', 'আরো আস্তে'],
  up: ['up', 'go up', 'scroll up', 'scroll out', 'scroll app', 'scroll ups', 'scroll off', 'back up', 'the other way', 'nach oben', 'hoch', 'vers le haut', 'arriba', 'para cima', 'su', 'ऊपर', 'উপরে', 'ওপরে'], down: ['down', 'go down', 'scroll down', 'scroll town', 'scroll dawn', 'back down', 'nach unten', 'runter', 'vers le bas', 'abajo', 'para baixo', 'giù', 'नीचे', 'নিচে', 'নীচে'] };
/** A pause, and going on after it; like a stop word only when nothing else is said. */
const PAUSE = ['wait', 'wait a moment', 'wait a minute', 'wait a second', 'hold on', 'hang on', 'pause', 'pause it', 'one moment', 'not yet', 'warte', 'warte mal', 'moment', 'moment mal', 'einen moment', 'attends', 'attendez', 'un moment', 'espera', 'espere', 'un momento', 'aspetta', 'aspetti', 'pausa', 'espera aí', 'wacht', 'wacht even', 'poczekaj', 'czekaj', 'подожди', 'подождите', 'пауза', 'зачекай', 'bekle', 'انتظر', 'रुको ज़रा', 'इंतज़ार करो', 'অপেক্ষা করো', 'অপেক্ষা করুন', '等一下', '等等', '待って', 'ちょっと待って', '잠깐', '잠깐만', '기다려'];
/** How a sentence begins that turns round what was said before: "no, green", "don't send it", "actually, make it Sam". */
const TURNS = ['no', 'not', "don't", 'do not', 'never mind', 'actually', 'instead', 'rather', 'wrong', 'sorry', 'oops', 'nein', 'nicht', 'doch nicht', 'doch lieber', 'lieber', 'falsch', 'non', 'ne', 'pas', 'plutôt', 'en fait', 'no lo', 'mejor', 'en realidad', 'anzi', 'invece', 'não', 'na verdade', 'melhor', 'nee', 'niet', 'toch niet', 'eigenlijk', 'nie', 'jednak', 'właściwie', 'нет', 'не', 'лучше', 'вернее', 'ні', 'краще', 'hayır', 'yok', 'aslında', 'لا', 'بل', 'नहीं', 'मत', 'असल में', 'না', 'আসলে', 'বরং', '不', '不要', '别', '不是', 'いや', '違う', 'やっぱり', '아니', '아니야', '하지 마'];
const ON = ['go on', 'continue', 'carry on', 'keep going', 'resume', 'go ahead', 'proceed', 'weiter', 'mach weiter', 'weitermachen', 'fortfahren', 'continue maintenant', 'vas-y', 'allez-y', 'reprends', 'sigue', 'continúa', 'continua', 'adelante', 'vai avanti', 'avanti', 'riprendi', 'continue agora', 'ga door', 'ga verder', 'doorgaan', 'kontynuuj', 'dalej', 'продолжай', 'продолжайте', 'дальше', 'продовжуй', 'далі', 'devam', 'devam et', 'تابع', 'استمر', 'जारी रखो', 'आगे बढ़ो', 'চালিয়ে যাও', '继续', '続けて', '계속', '계속해'];
const PLEASE = ['please', 'bitte', "s'il te plaît", "s'il vous plaît", 'por favor', 'per favore', 'alsjeblieft', 'proszę', 'пожалуйста', 'будь ласка', 'lütfen', 'من فضلك', 'कृपया', 'প্লিজ', '请', 'ください', '주세요', 'now', 'jetzt', 'ok', 'okay', 'no', 'hey swoopdive'];
/** Small letters, no marks, no accents where they are only writing (Latin, Greek, Cyrillic й stays й; Arabic without vowel signs). */
const flat = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[’`´]/g, "'").replace(/[\u064B-\u0652\u0670\u0640]/g, '').replace(/[أإآ]/g, 'ا').normalize('NFD').replace(/([a-z])\p{M}+/gu, '$1').normalize('NFC').replace(/[^\p{L}\p{M}\p{N}']+/gu, ' ').trim();
const STOPS = new Set(STOP.map(flat)); const PAUSES = new Set(PAUSE.map(flat)); const ONS = new Set(ON.map(flat)); const POLITE = PLEASE.map(flat).sort((a, b) => b.length - a.length);
const NO_SPACES = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;

const PACED = Object.entries(PACE).map(([k, l]) => [k, new Set(l.map(flat))]); const paceOf = (text) => (PACED.find(([, w]) => only(text, w)) || [''])[0];
/** Is this only a stop word? Also said twice, or with a please. */
const BEGINS = [...STOP, ...PAUSE, ...TURNS].map(flat);
/** Does this sentence, of which only the beginning may be known, stop or turn round what is being done? Then the hands wait until all of it was said. */
const turnsRound = (text) => { const t = flat(text); return !!t && BEGINS.some((w) => (NO_SPACES.test(w) ? t.startsWith(w) : t === w || t.startsWith(`${w} `))); };
/** What people put before and behind a stop when it has to be quick: "no no, stop", "wait, stop right there", "I said stop". Alone none of it stops anything. */
const HURRY = [...PAUSE, 'no', 'no no', 'nope', 'oh', 'oh no', 'hey', 'ok', 'okay', 'alright', 'all right', 'just', 'i said', 'i say', 'can you', 'could you', 'you can', 'you should', 'will you', 'nein', 'oh nein', 'ich sagte', 'kannst du', 'non', 'oh non', "j'ai dit", 'ay', 'ay no', 'he dicho', 'ho detto', 'não', 'ai não', 'eu disse', 'nee', 'nie', 'нет', 'ні', 'я сказал', 'hayır', 'لا', 'नहीं', 'अरे', 'না', 'আরে', 'এই', '不', '不要', 'いや', '아니'].map(flat).sort((a, b) => b.length - a.length);
const AT_ONCE = ['right now', 'right there', 'right away', 'immediately', 'at once', 'for now', 'there', 'sofort', 'auf der stelle', 'tout de suite', 'immédiatement', 'ahora mismo', 'inmediatamente', 'subito', 'agora mesmo', 'imediatamente', 'nu', 'meteen', 'natychmiast', 'немедленно', 'сейчас же', 'негайно', 'hemen', 'فورا', 'अभी', 'तुरंत', 'এখনই', 'এখুনি'].map(flat).sort((a, b) => b.length - a.length);
function isStop(text) {
  if (only(text, STOPS)) return true; let t = flat(text); if (!t || t.length > 60) return false;
  for (let i = 0; i < 5; i++) { const a = HURRY.find((w) => t.startsWith(`${w} `)); const b = a ? '' : AT_ONCE.find((w) => t.endsWith(` ${w}`)); if (!a && !b) return false; t = a ? t.slice(a.length + 1) : t.slice(0, -b.length - 1); if (only(t, STOPS)) return true; }
  return false;
} 
const isPause = (text) => only(text, PAUSES); const isGoOn = (text) => only(text, ONS);
function only(text, WORDS) {
  let t = flat(text); const row = t.length < 400 && /^(.{1,24}?)(?: ?\1)+$/u.exec(t); if (row && (NO_SPACES.test(t) || t.startsWith(`${row[1]} `)) && (WORDS.has(row[1] + row[1]) || only(row[1], WORDS))) return true; /* said over and over */ if (!t || t.length > 60) return false;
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
const HEY = '(?:hey|hei|hay|hi|ey|he|ok|okay|hé|hello|hallo|эй|хей|окей|هاي|هيه|هلو|हे|हेय|हाय|हैलो|हेलो|ओके|হে|হেই|হেয়|হেয়|এই|ওহে|ওই|হাই|হায়|হায়|হ্যালো|হেলো|ওকে|嘿|ヘイ|ねえ|헤이|オーケー)';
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
/** Japanese and Korean put a vowel behind every consonant, and have one letter for L and R: アレックス, 알렉스. There the consonants count, and how it begins. */
const bones = (s) => s.replace(/r/g, 'l').replace(/(?<=.)[aeiou]/g, '').replace(/(.)\1+/g, '$1'); const skeleton = (said) => /^[\u3040-\u30ff\uac00-\ud7af]+$/.test(said) && bones(own.sound).length > 2 && bones(sound(said)) === bones(own.sound);
const WORD = /^[\s,.!-]*([\p{L}\p{M}\p{N}'’]+)/u;
/** Does a text begin with the name? { d: how far it is off, rest, halt: a pause was heard after it }, the closest reading of its first words. Written as more words than it has ("my new") it is off by a little. */
function begins(t) {
  let end = 0; let said = ''; let best = null;
  for (let i = 0; i < own.words + 2; i++) { const m = WORD.exec(t.slice(end)); if (!m || (i && /[,.!?]/.test(m[0].slice(0, -m[1].length)) && best)) break; end += m[0].length; said += m[1]; const s = sound(said); const d = Math.min(own.spelled.has(s) || skeleton(said) ? 0.2 : 9, apart(s, own.sound) + (i >= own.words ? 0.2 : 0)); if (d <= own.most && (!best || d < best.d)) best = { d, like: d < 0.3 || s.slice(-1) === own.sound.slice(-1), halt: /^\s*[,.!?…:;।、。，！？،؟-]/.test(t.slice(end)), rest: t.slice(end).replace(/^[\s,.!?…:;"”।、。，！？،؟-]+/, '') }; }
  return best;
}
const GREETS = new RegExp(`(?:^|[\\s,.!?…"“¡¿-])(${HEY}|hej|ei)(?=[\\s,.!-])`, 'giu');
/** What "Hey" and "OK" become with an accent, and what people say instead in other languages: "Rei Alex", "Heer Alex", "Okej Alex", "Привет, Алекс". It counts for nothing by itself; the name behind it has to be clear. */
const LIKE_HEY = /^[\s.…"“¿¡-]*(?:(?:a|ah|ay|e|é|è|ê|eh|ei|et|hej|haj|hai|hé|hê|hề|rei|rey|fé|fe|fei|lei|lay|ley|gee|heer|herr|her|here|hier|hair|yeah|o|oh|oi|hoi|oye|o\.k|okej|oki|oke|oké|ook|oko|oks|oka|ork|hola|salut|ciao|olá|salve|cześć|ahoj|эй|ей|фе|фей|сей|хэй|оке|окей|привет|هيا|هاي|هي|أوكي|اوكي|أو كـ|مرحبا|היא|היי|エイ|ヘイ|ねえ|नमस्ते|নমস্কার|你好|嗨|喂)(?:[\s,.!،、。，]+|(?<=[\u3040-\u30ff\u4e00-\u9fff])))?/iu;
/** What follows the user's own name, or null. The further off it sounds, the more has to speak for it. */
function calledOwn(t) {
  for (const g of t.matchAll(GREETS)) { const m = begins(t.slice(g.index + g[0].length)); if (m && (!m.rest ? m.d <= 0.5 || own.sound.length > 5 : NEXT.test(m.rest) || ((!m.d || (m.d <= 0.5 && m.halt)) && !/^(?:hi|he|hello|hallo|ok|okay)$/i.test(g[1])) || spokenTo(m))) return m.rest; }
  for (const run of [/^[\s.…"“¿¡-]*(?:hey|hei|hej|hay|hé|he|hi|ey|ei)(?=\p{L}{2})/iu, /^[\s.…"“¿¡-]*(?:helly|hele|heli|hel|hen|ha|h)(?=\p{L}{2})/iu]) { const at = run.exec(t); const m = at && begins(t.slice(at[0].length)); if (m && (m.rest ? m.d <= 0.5 && NEXT.test(m.rest) : m.d <= (own.sound.length > 3 && /^\W*he[yi]/i.test(t) ? 0.5 : 0))) return m.rest; } // "Heymenu, open …"
  const bare = begins(t.replace(LIKE_HEY, ''));  if (!bare || bare.d > 0.5) return null; if (COMMAND.test(bare.rest)) return bare.rest; // the name alone, right before a plain command
  if (!bare.like || /^\W*(?:siri|alexa|cortana|google|bixby)\b/i.test(t)) return null; return spokenTo(bare) ? bare.rest : null;
}
/** Somebody else is called: "Hey David, …". The part that listens for the own name by its sound is generous; what the speech model wrote settles it. */
function calledOther(text) {
  if (!own) return false; const t = String(text || ''); GREETS.lastIndex = 0; const g = GREETS.exec(t); GREETS.lastIndex = 0; const m = g && WORD.exec(t.slice(g.index + g[0].length)); if (!m) return false;
  const w = flat(m[1]).replace(/'s?$/, ''); const s = sound(w); return NAMES.has(w) && !own.spelled.has(s) && apart(s, own.sound) > (s.length !== own.sound.length || /^(?:siri|alexa|cortana|google|bixby)$/.test(w) ? 0.5 : 1); // what listens by the sound has heard the own name already: "Gary" is how "Kiri" is written with some accents
}
/** The same where nobody has given it a name of their own. */
function calledSomebody(text) { if (own) return calledOther(text); const t = String(text || ''); GREETS.lastIndex = 0; const g = GREETS.exec(t); GREETS.lastIndex = 0; const m = g && WORD.exec(t.slice(g.index + g[0].length)); return !!m && NAMES.has(flat(m[1]).replace(/'s?$/, '')); }
/** The own name was heard by its sound, and what was written there is something like it: "Hey Alec", "Elic, what time is it?". What follows it, or null when the words there are quite different. */
function calledLike(text) {
  if (!own || calledOther(text)) return null; const m = /^[\s\p{P}]*(?:(hey|hei|hej|hay|hé|he|hi|ey|ei|hello|ok|okay)[\s,]+)?([\p{L}\p{M}'’]+)[\s\p{P}]*/iu.exec(String(text || '')); if (!m) return null;
  return apart(sound(flat(m[2])), own.sound) <= own.sound.length * (m[1] ? 0.5 : 0.4) ? String(text).slice(m[0].length) : null;
}
/**
 * The name without a greeting, as people call somebody: "Alex, what time is it?", "Alex call my dentist", "Alex." Behind a name that is only spoken about stands no pause and a verb in another form ("Alex called me",
 * "Alex is late"), or what tells who it is ("Alex, my brother, …", "Alex, who lives here, …", "Alex, Maria and Tom").
 */
const TO_IT = /^(?:please|now|can you|could you|would you|will you|let's|(?:give|get|bring|help|remind|wake|tell|show|let) me|what(?:'s| is| are| time| day| was| do| does| did| can| will)?|how(?:'s| is| are| do| does| did| can| much| many| long| far| old| late| warm| cold)?|where(?:'s| is| are| do| can)|when(?:'s| is| are| do| does)|who(?:'s| is)|why (?:is|are|do|does|did)|open|close|start|stop|find|search|google|look|write|send|text|message|e-?mail|reply|answer|call|phone|ring|dial|book|order|buy|make|create|draw|translate|turn|switch|move|copy|paste|save|delete|remove|rename|download|install|update|go|take|add|change|check|count|calculate|compare|schedule|cancel|continue|repeat|play|pause|type|press|click|scroll|zoom|hang up|disconnect|talk|say|listen|wait|be quiet)(?![\p{L}\p{N}'])/iu;
const ABOUT = /^(?:(?:who|which|whose|that|my|your|his|her|our|their|the|a|an|and|or|but|he|she|they|we|is|was|has|had|said|says|der|die|das|den|dem|mein\w*|dein\w*|sein\w*|ihr\w*|unser\w*|ein\w*|und|oder|er|sie|wir|ist|war|hat|qui|dont|mon|ma|mes|ton|son|sa|le|la|les|un|une|et|ou|il|elle|est|était|que|mi|tu|su|el|los|las|una|y|o|él|ella|es|era|che|mio|mia|il|lo|gli|e|lui|lei|meu|minha|seu|sua|os|as|um|uma|ele|ela|é|мой|моя|и|или|он|она|был|была|кто|который|मेर[ाीे]|और|या|वह|था|थी|है|আমার|আর|এবং|ও|সে|ছিল)(?![\p{L}\p{M}\p{N}'’])|\p{Lu}[\p{L}'’]+(?:,| (?:and|und|et|y|e|en|i|и|ve|or|oder) )\s*\p{Lu})/iu;
const spokenTo = ({ d, halt, rest }) => (!rest ? d < 0.3 : TO_IT.test(rest) ? halt || !/^(?:(?:who|when|where|why)|[\w-]+ (?:of|is|was|and)\b)/i.test(rest) : halt && (d < 0.3 || foreign(rest)) && !(/^\p{Lu}[\p{L}'’]+(?:,| (?:and|und|et|y|e|en|i|и|ve|or|oder) )\s*\p{Lu}/u.test(rest) || ABOUT.test(rest)));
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
  const alone = /^[\s.…"“-]*swoop[\s-]?dive(?![\p{L}\p{N}'])(\s*[,.!?…:;-]+)?\s*(\S.*)$/isu.exec(s); if (alone) return spokenTo({ d: 0, halt: !!alone[1], rest: alone[2] }) ? hears(alone[2]) : null;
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
/** Said alone, without the name, while a job runs: of eleven voices five had their short “Stop.” written like this (9 of 33 times). With the name before it the words count as they are. */
const ALONE = new Set(['start', 'still', 'starp', 'scort']); const aloneStop = (text) => nearlyStop(text) || ALONE.has(flat(text));
/** "What next?" – "nothing": the talk is over. */
const BYES = new Set(['no', 'nope', 'no thanks', 'no thank you', 'nothing', 'nothing else', 'nothing more', 'thats all', "that's all", 'that is all', 'that was all', 'thats it', "that's it", 'thanks', 'thank you', 'thank you very much', 'ok thanks', 'okay thanks', 'ok thank you', 'okay thank you', 'bye', 'bye bye', 'goodbye', 'im done', "i'm done", 'we are done', 'nein', 'nein danke', 'danke', 'das wars', "das war's", 'das war alles', 'nichts', 'nichts mehr', 'tschüss', 'non', 'non merci', 'merci', "c'est tout", 'cest tout', 'rien', 'no gracias', 'gracias', 'eso es todo', 'nada', 'nada más', 'no grazie', 'grazie', 'è tutto', 'basta così', 'não', 'não obrigado', 'obrigado', 'obrigada', 'é tudo', 'nee', 'nee dank je', 'dank je', 'dat is alles', 'nie dziękuję', 'dziękuję', 'to wszystko', 'нет', 'нет спасибо', 'спасибо', 'это всё', 'это все', 'дякую', 'це все', 'hayır', 'teşekkürler', 'teşekkür ederim', 'hepsi bu', 'لا', 'شكرا', 'لا شكرا', 'नहीं', 'धन्यवाद', 'शुक्रिया', 'बस', 'না', 'ধন্যবাদ', 'আর কিছু না', '不用了', '没有了', '谢谢', 'いいえ', 'ありがとう', '以上です', '아니요', '감사합니다', '됐어요'].map(flat)); // compared as `flat` leaves them: "tschuss", "nada mas"
const unnamed = (t) => { if (!own) return t; const w = t.split(' '); for (let n = own.words + 1; n > 0; n--) if (w.length > n) { const s = sound(w.slice(-n).join('')); if (own.spelled.has(s) || apart(s, own.sound) <= Math.min(0.5, own.most)) return w.slice(0, -n).join(' '); } return t; }; // "thanks, Minu"
const BYED = new Set([...BYES].map(flat)); // the way they are compared: "tschüss" is "tschuss"
const isBye = (text) => { const t = unnamed(flat(text)).replace(/^(?:oh|ah|okay|ok|alright|all right|great|perfect|good|well|super|gut) (?=.)/, '').replace(/ s[wv]?(?:oo|ou|u|ee)p ?div?e$/, ''); return BYED.has(flat(text)) || BYED.has(t); };
/** The stop word that was heard is a word of our own, misheard: we say "the shop on the corner", and "stop on the corner" comes back. What stands beside it in the text stands beside that word in ours. */
function ourStop(text, own) {
  const w = flat(text).split(' '); const o = spoken(own).flat; const at = w.map((x, i) => (STOPS.has(x) ? i : -1)).filter((i) => i >= 0); if (!at.length) return false;
  return at.every((i) => o.some((x, k) => (w[i + 1] ? o[k + 1] === w[i + 1] && (!w[i + 2] || !o[k + 2] || o[k + 2] === w[i + 2]) : i > 1 && o[k - 1] === w[i - 1] && o[k - 2] === w[i - 2]) && apart(sound(w[i]), sound(x)) <= 1));
}
/** The stop words that stand in a text, each of them once and as short as it can be: of "stop it" the "stop". */
function stopsIn(text) { const t = ` ${flat(text)} `; const l = [...STOPS].filter((s) => (NO_SPACES.test(s) ? t.includes(s) : t.includes(` ${s} `))); return l.filter((s) => !l.some((x) => x !== s && s.includes(x))); }
/** Do we say "stop" ourselves, or a word that sounds like it? Everyday words that are a stop word somewhere ("para", "enough", "बस") do not. */
const LIKE_STOP = ['stop', 'ストップ', '스톱', '스탑'].map(flat); function saysStop(own) { const o = spoken(own); if (o.says === undefined) o.says = o.words.some((w) => /^s[td][aou][pb]/.test(w)) || LIKE_STOP.slice(1).some((w) => flat(own).includes(w)); return o.says; }
/**
 * A stop of theirs, heard while we speak: '' when it is none. Only the same word of our own can be ours come back, or one that stands where a word of ours stands; any other stop word is theirs, whatever we are saying. `loud`: they
 * are louder than what comes back of us. Then also the same word is theirs, when it was heard by itself.
 */
function theirStop(text, own, loud = false) {
  if (!hasStop(text) || ourStop(text, own)) return ''; const o = spoken(own); if (!o.stops) o.stops = stopsIn(own); if (o.stops.length && !(loud && aloneStop(text)) && stopsIn(text).every((s) => o.stops.some((x) => s === x || apart(sound(s), sound(x)) <= 1))) return ''; return stopAside(text, own);
}
/** How the model wrote the name in a sentence that was read out ("Hey Minu, open the browser."), when that is worth remembering: what stands between the greeting and the known word. Never a word that people say after "hey" anyway. */
function spelling(text, after) {
  const m = new RegExp(`^\\W*(?:${HEY})[\\s,.!-]+(.{2,30}?)[\\s,.!?-]+${after}\\b`, 'iu').exec(String(text || '')); if (!m || !own) return ''; const s = sound(m[1]);
  return s.length > 1 && flat(m[1]).split(' ').length <= own.words + 2 && !/^(?:you|there|man|guys|girl|boy|mom|mum|dad|it|the|what|how|so|and|or|no|yes|we|i|can|please|well|look|listen|wait|everyone|everybody|all|honey|baby|dude|bro)$/.test(flat(m[1])) && apart(s, own.sound) <= Math.max(1.5, own.sound.length * 0.5) ? flat(m[1]) : '';
}
/** Is what was heard our own voice, come back out of the room? Its words stand in what we say, one after the other; the speech model writes some of them a little differently. A sentence of the user's may share a word or two with ours, not a row of them. Fewer than two words say nothing for certain: they count as ours. */
function echoes(text, own) { const [n, ours] = shared(text, own); return n < 2 || ours / n >= 0.6 || n - ours < 2; }
/** How many of these words are not our own: 0 when most of them are, or when it could be ours misheard. */
function notOurs(text, own, most = 0.5) { const [n, ours] = shared(text, own); return !n || ours / n >= most ? 0 : n - ours; }
/** Somebody cut in: what stands before their words, and is ours, goes. Three of our words in a row at least, so that "open the second one" stays whole after our "Shall I open the first one?". */
function without(text, own) {
  const w = String(text || '').split(/\s+/).filter(Boolean); const s = w.map(sounds); const b = spoken(own); let cut = 0; const at = (i) => (s[i].length === 1 ? b.at(s[i][0]) : []);
  const theirs = (i) => s[i].some((x) => !b.at(x).length) && !(i > 0 && i + 1 < w.length && at(i - 1).some((p) => at(i + 1).includes(p + 2))); // no word of ours, and none misheard between two of ours: from there on it is them. "Cancel the dentist at nine" begins with such a word
  for (let k = 1; k < w.length; k++) { if (theirs(k - 1)) break; if (k < 3) continue; const [n, ours] = share(s.slice(0, k).flat(), b); if (n > 2 && ours / n >= 0.7 && ours > 2 && share([...s[k - 1], ...s[k - 1]], b)[1]) cut = k; else if (cut) break; }
  return cut ? w.slice(cut).join(' ') : String(text || '');
}
const NOT = new Set(['not', "don't", 'never', 'nicht', 'nie', 'niemals', 'pas', 'jamais', 'nunca', 'não', 'niet', 'nooit', 'не', 'मत'].map(flat));
/** "Stop", said into our own sentence, and both were written down as one: what is left without our words. Nothing but the stop word: that is what they said. Anything else of theirs beside it ("the next bus stop") stays a sentence. */
function stopAside(text, own) {
  if (aloneStop(text) || !own) return text; const theirs = without(text, own); if (theirs !== text && aloneStop(theirs)) return theirs;
  const all = flat(text).split(' ').filter(Boolean); const is = all.map(() => false); for (let i = 0; i < all.length; i++) for (let k = Math.min(4, all.length - i); k > 0; k--) if (STOPS.has(all.slice(i, i + k).join(' '))) { if (NOT.has(all[i - 1])) return text; is.fill(true, i, i + k); i += k - 1; break; }
  const rest = all.filter((_, i) => !is[i]); if (!rest.length || rest.length === all.length) return text; const o = spoken(own).flat; if (rest.length === 1 ? o.includes(rest[0]) : ((n, ours) => ours / n >= 0.8)(...shared(rest.join(' '), own))) return 'Stop.';
  const left = all.filter((w, i) => is[i] || !o.includes(w)); return left.length < all.length && aloneStop(left.join(' ')) ? 'Stop.' : text; // "No no, stop", and two words of ours
}
const sounds = (s) => flat(s).split(' ').filter(Boolean).map((w) => sound(w) || w);
/**
 * What we say, made ready once: it can be 8000 letters long, it is asked for at every look at the sound, and the small engine in which this runs took seconds for each of them, in which nobody was heard, not even a stop (1 January 2027).
 * `at(word)`: the places where a word like that stands in it.
 */
const ready = []; function spoken(own) {
  const had = ready.find((r) => r.own === own); if (had) return had; const words = sounds(own); const places = new Map(); words.forEach((w, i) => { const l = places.get(w); if (l) l.push(i); else places.set(w, [i]); }); const kinds = [...places].map(([w, l]) => [coded(w), l]); const known = new Map();
  const r = { own, words, flat: flat(own).split(' '), at(x) { let l = known.get(x); if (!l) { const c = coded(x); l = kinds.filter(([w]) => alike(c, w)).flatMap(([, p]) => p).sort((p, q) => p - q); if (known.size > 2000) known.clear(); known.set(x, l); } return l; } }; ready.push(r); if (ready.length > 3) ready.shift(); return r;
}
/** Is it the same word, misheard at most? As `apart` counts it, in halves, and given up as soon as it cannot be. */
const coded = (s) => ({ s, l: s.length, c: [...s].map((c) => c.codePointAt(0)) }); const vowel = (c) => c === 97 || c === 101 || c === 105 || c === 111 || c === 117; const NEXT_TO = new Set(Object.entries(NEAR_BY).flatMap(([a, b]) => [[a, b], [b, a]]).map(([a, b]) => a.charCodeAt(0) * 65536 + b.charCodeAt(0)));
function alike(x, y) {
  if (x.s === y.s) return true; const least = Math.min(x.l, y.l); if (least <= 2) return false; const most = 2 * Math.max(0.5, least * 0.25); const a = x.c; const b = y.c; if (Math.abs(a.length - b.length) > most) return false;
  let row = [0]; for (let j = 0; j < b.length; j++) row.push(row[j] + (vowel(b[j]) ? 1 : 2));
  for (let i = 0; i < a.length; i++) { const c = a[i]; const va = vowel(c); const gone = va ? 1 : 2; const was = row; let low = was[0] + gone; row = [low]; for (let j = 0; j < b.length; j++) { const d = b[j]; const vb = vowel(d); let n = was[j] + (c === d ? 0 : (va && vb) || NEXT_TO.has(c * 65536 + d) ? 1 : 2); if (was[j + 1] + gone < n) n = was[j + 1] + gone; const more = row[j] + (vb ? 1 : 2); if (more < n) n = more; row.push(n); if (n < low) low = n; } if (low > most) return false; }
  return row[b.length] <= most;
}
/** How many of the words `a` stand in what we say, in the same order and not much further apart: [how many they are, how many of them]. A row of bits says for each word whether it has been found, so that one step takes all of them along. */
function inRow(a, b) {
  const n = a.length; if (!n || !b.words.length) return [0, 0]; const wide = Math.ceil(n * 1.4) + 1; const end = Math.max(0, b.words.length + 2 - wide); const parts = Math.ceil(n / 30); const full = 2 ** 30 - 1;
  const has = new Map(); a.forEach((x, i) => { for (const p of b.at(x)) { let m = has.get(p); if (!m) has.set(p, (m = new Array(parts).fill(0))); m[Math.floor(i / 30)] |= 1 << i % 30; } }); const hits = [...has].sort((p, q) => p[0] - q[0]); let ours = 0; if (!hits.length) return [n, 0];
  const from = (start, k) => { const v = new Array(parts).fill(full); for (; k < hits.length && hits[k][0] < start + wide; k++) { const m = hits[k][1]; let over = 0; for (let j = 0; j < parts; j++) { const s = v[j] + (v[j] & m[j]) + over; over = s > full ? 1 : 0; v[j] = (s & full) | (v[j] & ~m[j]); } } let found = 0; for (let i = 0; i < n; i++) if (!(v[Math.floor(i / 30)] & (1 << i % 30))) found++; if (found > ours) ours = found; };
  let k = 0; for (; k < hits.length && hits[k][0] <= end; k++) from(hits[k][0], k); let last = 0; while (last < hits.length && hits[last][0] < end) last++; from(end, last); return [n, ours];
}
/** What comes back of us may begin at the end of one sentence and go on with another: each half is looked for by itself too. */
/** One word, said loudly over our own voice, that is nearly a stop word: the word it was meant to be, or ''. "তামু" is "থামো" with our English under it. */
const CUT = ['stop', 'stopp', 'থামো', 'থামুন', 'থামাও', 'रुको', 'रोको', 'রুকো', 'стоп', 'توقف'].map((w) => [w, sound(w)]);
function nearStop(text) { const w = flat(text).split(' ').filter(Boolean); if (w.length !== 1) return ''; const s = sound(w[0]); const c = s && s.length > 2 && CUT.find(([, x]) => apart(s, x) <= 0.5); return c ? c[0] : ''; }
/**
 * Words after which nobody has finished: "you, from your settings …", "open the …", "তুমি তোমার সেটিং থেকে …". The speaker is thinking, so there is more time than after a whole sentence. Only words that
 * hardly ever stand at the end of one; "on", "auf" or "में" can.
 */
const HANGS = new Set(('the a and or but because if to of from with for my your our their which than into about between could would i we' + ' und oder aber weil wenn dass der den dem des eine einen einem von für meine meinen deine deinen kannst könntest' + ' et ou mais parce que un une des du de pour avec mon ma mes ton ta tes dans' + ' y o pero porque el una del para con mi en' + ' e ma perché il lo gli di per nel nella mio mia tuo tua' + ' и или но потому что если в на с для из мой твой' + ' و أو لكن من إلى في على'
  + ' থেকে এবং আর কিন্তু কারণ যদি যে জন্য জন্যে দিয়ে সাথে সঙ্গে আমার তোমার আপনার আমাদের একটা একটি এই সেই মধ্যে তারপর তাহলে' + ' और लेकिन क्योंकि अगर कि से का की के को लिए मेरा मेरी मेरे तुम्हारा तुम्हारी तुम्हारे आपका आपकी आपके अपना अपनी अपने एक फिर').split(' ').map((w) => flat(w)));
function hangs(text) { const raw = String(text || '').trim(); if (!raw) return false; if (/(?:[,،、:;-]|\.\.\.|…)$/u.test(raw)) return true; const w = flat(raw).split(' ').filter(Boolean); return w.length > 1 && !/[?!？！]$/.test(raw) && HANGS.has(w[w.length - 1]); }
function shared(text, own) { return share(sounds(text), spoken(own)); }
function share(a, b) { const [n, ours] = inRow(a, b); if (n < 6 || ours / n >= 0.6) return [n, ours]; const h = n >> 1; return [n, Math.max(ours, inRow(a.slice(0, h), b)[1] + inRow(a.slice(h), b)[1])]; }
/** Said in the middle of a dictation, and meant for us: 'line', 'paragraph' or 'undo'; '' is a piece of the text. */
const PIECES = { line: ['new line', 'next line', 'neue zeile', 'nouvelle ligne', 'nueva linea', 'nova linha', 'nuova riga', 'नई लाइन', 'নতুন লাইন'], paragraph: ['new paragraph', 'neuer absatz', 'nouveau paragraphe', 'nuevo parrafo', 'novo paragrafo', 'nuovo paragrafo', 'नया पैराग्राफ', 'নতুন প্যারাগ্রাফ'], undo: ['scratch that', 'delete that', 'undo that', 'streich das', 'losch das', 'efface ca', 'borra eso', 'apaga isso', 'cancella questo', 'यह हटा दो', 'ওটা মুছে দাও'] };
const piece = (text) => { const t = flat(text); return Object.keys(PIECES).find((k) => PIECES[k].some((x) => flat(x) === t)) || ''; };
module.exports = { turnsRound, piece, paceOf, echoes, notOurs, without, hangs, nearStop, nameIs, calledOther, calledLike, calledSomebody, spelling, sound, apart, isBye, nearlyStop, aloneStop, ourStop, theirStop, saysStop, stopAside, isStop, isPause, isGoOn, hasStop, called, calledBoth, flat, langOf, wantsShown, STOP };
