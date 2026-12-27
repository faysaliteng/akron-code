'use strict';
/**
 * Which language a short text is in: for the voice that reads it and for the button that answers a question. By its letters first, then by the small words of the language.
 * A guess, made on this computer; nobody is asked. No dependencies.
 */
const count = (t, re) => (t.match(re) || []).length;
const SCRIPT = [
  [/\p{Script=Tamil}/gu, 'ta'], [/\p{Script=Telugu}/gu, 'te'], [/\p{Script=Kannada}/gu, 'kn'], [/\p{Script=Malayalam}/gu, 'ml'], [/\p{Script=Gujarati}/gu, 'gu'], [/\p{Script=Gurmukhi}/gu, 'pa'], [/\p{Script=Hebrew}/gu, 'he'],
  [/\p{Script=Bengali}/gu, 'bn'], [/\p{Script=Devanagari}/gu, 'hi'], [/\p{Script=Hangul}/gu, 'ko'], [/\p{Script=Greek}/gu, 'el'], [/\p{Script=Thai}/gu, 'th'],
  [/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu, (t) => (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(t) ? 'ja' : 'zh')],
  // Languages that share their letters: a few of them stand only in one.
  [/\p{Script=Cyrillic}/gu, (t) => (/[їєґ]|(?<!\p{L})(?:його|чи|що|це|зараз|надіслати|відправити)(?!\p{L})/iu.test(t) || (/і/i.test(t) && !/[ыэъў]/i.test(t)) ? 'uk' : !/[ыэё]/i.test(t) && /(?<!\p{L})(?:е|са|ще|че|ли|съм|сте|беше|към|от|със|готово|вече|сега|всички|изпратя|купя)(?!\p{L})|ъ\p{L}*[^\p{L}ьюяеё]/iu.test(t) && !/(?<!\p{L})(?:что|это|не был|был|была|или|всем|уже|сейчас|отправить|купить)(?!\p{L})/iu.test(t) ? 'bg' : 'ru')],
  [/\p{Script=Arabic}/gu, (t) => (/[ٹڈڑںےہھ]/.test(t) ? 'ur' : /[پچژگکی]|(?<!\p{L})(?:بخرم|بفرستم|است|آن)(?!\p{L})/u.test(t) ? 'fa' : 'ar')],
];
const COMMON = {
  en: 'the and is are was were to of in on for with it you your not this that has have done open now shall should want send buy my', de: 'der die das und ist sind war ein eine einen zu von mit auf für nicht ich du dein deine wurde fertig im den dem soll sie es dir ihnen abschicken kaufen', fr: 'le la les et est sont un une des du de pour avec pas je tu vous votre dans sur fait ouvert au ce dois faut il envoyer acheter que',
  es: 'el la los las y es son un una de del para con no que en tu su está hecho listo se al lo debo quieres envíe compre', pt: 'o a os as e é são um uma de do da para com não que em seu sua está feito no na devo quer envie compre você', it: 'il la lo gli le e è sono un una di del della per con non che in tuo sua fatto nel si devo vuoi invii compri sto', nl: 'de het een en is zijn van voor met niet ik je jouw op in dat deze klaar zal wil versturen kopen', pl: 'i jest są nie na w z do to się jak twój gotowe że o dla czy mam wysłać kupić', tr: 've bir bu için ile değil var yok açık tamam çok ne sen mi mı mu göndereyim alayım',
  id: 'yang dan di ke dari untuk dengan ini itu tidak sudah akan saya anda kamu apakah kirim beli bisa pada ada adalah belum atau aku mau siap sekarang nanti pesan', vi: 'và là của có không được cho tôi bạn đã với này một để các trong gửi ngay thì nhé rồi mua bây giờ', sw: 'na ya wa ni kwa hii katika si la za je nitume ninunue unataka sasa tayari hiyo ujumbe nimeandika barua', fil: 'ang ng sa na at mga ay ko mo ito hindi ba para naman po ipadala bilhin ngayon handa',
  sv: 'och är det en ett jag du ska vill som på med för inte har att den av till kan så skicka köpa nu klart', da: 'og er det en et jeg du skal vil som på med for ikke har at den af til kan så sende købe nu mig dig klar', no: 'og er det en et jeg du skal vil som på med for ikke har at den av til kan så sende kjøpe nå meg deg klar', fi: 'ja on ei se että hän minä sinä mutta tämä onko olen olet nyt sen joka lähetänkö ostanko lähettää ostaa valmis',
  cs: 'je se na to že a v s z do jsem jsi mám ne si pro ale jak už teď odeslat koupit poslat hotovo', ro: 'și este nu la de pe cu în să un o pentru că mai sunt ești acum trimit cumpăr vrei gata', hu: 'és az egy nem hogy van ez azt meg de már most küldjem elküldjem vegyem megvegyem el is kész',
  sk: 'je sa na to že a v s z do som si sme sú ste mám nie ale pre ako alebo už teraz bol bola bolo boli všetkým všetko okno list odoslať odoslaný kúpiť poslať hotovo', sl: 'je in na za da se so ni pa sem si smo ste bo bil bila bilo ali ki kot tudi zdaj že vsem vse okno pismo pošljem poslati kupim kupiti končano', hr: 'je i u na se da su za od s nije sam si smo ste ili što kao bio bila bilo ali sada već svima sve prozor pismo pošaljem poslati kupim kupiti gotovo',
  lt: 'ir yra į iš su ne kad tai aš tu ar jau bet buvo už kaip dabar visiems viskas langas laiškas siųsti išsiųsti pirkti atlikta', lv: 'ir un uz ar no par ka nav tas es tu vai jau bet bija kā tagad visiem viss logs vēstule sūtīt nosūtīt pirkt gatavs', et: 'ja on ei see et ma sa kas või ning aga oli kui nüüd juba kõik kõigile aken kiri saata saadetud osta valmis',
};
for (const l of Object.keys(COMMON)) COMMON[l] = new Set(COMMON[l].split(' '));
/** Letters that say more than one small word does. */
const LETTERS = [[/[ľĺŕ]/i, ['sk', 'sk']], [/[ėųį]/i, ['lt', 'lt']], [/[āēīģķļņ]/i, ['lv', 'lv']], [/õ/i, ['et']], [/ć/i, ['hr']], [/[łąęśżźć]/i, ['pl']], [/[řěů]/i, ['cs']], [/[őű]/i, ['hu']], [/[șțţ]/i, ['ro']], [/[ığş]/, ['tr']], [/[¿¡ñ]/i, ['es']], [/[ãõ]/i, ['pt']], [/ß/, ['de']], [/[øæ]/i, ['da', 'no']], [/å/i, ['sv', 'da', 'no']], [/[ạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹơưđ]/i, ['vi', 'vi', 'vi']]];
/** Short texts are a guess: `other` wins a tie. */
function langOf(text, other = 'en') {
  const t = String(text || '').normalize('NFC'); for (const [re, l] of SCRIPT) if (count(t, re) > t.length / 6) return typeof l === 'function' ? l(t) : l;
  const words = t.toLowerCase().match(/\p{L}+/gu) || []; const more = LETTERS.flatMap(([re, l]) => (re.test(t) ? l : [])); let best = other; let most = 0;
  for (const l of [other, ...Object.keys(COMMON)]) { const set = COMMON[l]; const n = (set ? words.filter((w) => set.has(w)).length : 0) + more.filter((x) => x === l).length; if (n > most) { most = n; best = l; } }
  return best;
}
/** The user wants a text shorter than it is: in the languages that have a plain word for it. A miss costs nothing, the AI still knows it. */
const SHORTER = new RegExp([String.raw`(?<!\p{L})(?:shorter|shorten|more concise|kürzer|kürze|kürzen|(?:plus|más|mais|più|mai|més) (?:court|cort|breve?|curt|concis)\p{L}*|raccourci\p{L}*|acort\p{L}*|acorci\p{L}*|abrevi\p{L}*|encurt\p{L}*|accorci\p{L}*|korter|inkorten|kortare|korta ner|kortere|forkort\p{L}*|lyhyemp\p{L}*|lyhenn\p{L}*|krótsz\p{L}*|skróć|kratší\p{L}*|zkrať|skráť|rövidebb\p{L}*|rövidíts\p{L}*|scurteaz\p{L}*|короче|покороче|сократи\p{L}*|коротш\p{L}*|скороти\p{L}*|по-крат\p{L}*|kraće|krać\p{L}*|συντομ\p{L}*|daha kısa|kısalt\p{L}*|lebih pendek|lebih singkat|persingkat|ngắn (?:hơn|lại|gọn)|rút ngắn)(?!\p{L})`,
  'छोटा कर|छोटी कर|और छोट|संक्षिप्त', 'ছোট কর|আরও ছোট|আরো ছোট|সংক্ষিপ্ত|সংক্ষেপ', 'குறுக்|சுருக்', 'مختصر|أقصر|اقصر|اختصر|کوتاه‌?تر|مختصر کر', 'קצר יותר|יותר קצר|תקצר|לקצר', '短一点|短一點|短点|短些|更短|缩短|縮短|精简|精簡|簡短|简短', '短く|もっと短|短め', '짧게|더 짧|줄여', 'สั้นลง|สั้นกว่า|สั้นๆ'].join('|'), 'iu');
const wantsShorter = (words) => SHORTER.test(String(words || ''));

/** How many words of a text are small everyday words of this language, or have letters that only it has. */
const known = (text, lang) => { const t = String(text || '').normalize('NFC'); const set = COMMON[lang]; return (set ? (t.toLowerCase().match(/\p{L}+/gu) || []).filter((w) => set.has(w)).length : 0) + LETTERS.filter(([re, l]) => l.includes(lang) && re.test(t)).length; };
/** Languages so near to each other that a short sentence of the one is taken for the other. */
const KIN = ['it pt es ca gl ro', 'da nb no sv', 'cs sk pl', 'hr sl sr bs', 'id ms', 'ru uk bg mk', 'nl de af', 'ar fa ur', 'fi et'].map((x) => x.split(' ')); const kin = (a, b) => a !== b && KIN.some((l) => l.includes(a) && l.includes(b));
module.exports = { langOf, wantsShorter, known, kin };
