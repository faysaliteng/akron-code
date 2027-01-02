'use strict';
// The dispatcher's rules (dispatch.js) for requests that are not written in English.
//
// Item 60 rounds (5 Dec 2026): the build, size and question rules read only English, so
// "Zbuduj kompletny sklep internetowy …" (Polish) and "Erstelle eine komplette Buchungsplattform
// mit …" (German) were small talk to them: no build, complexity 1, a fast model, not even a coding
// one. The app ships eight UI languages (src/locales: ar, bn, de, en, es, fr, hi, zh-CN); these
// rules read the same kinds of words in each of them, and in Polish (the observed case).
//
// `\b` only knows ASCII letters: it splits "vollständige" and never fires in Chinese, Arabic,
// Bengali or Devanagari. Latin words here are bounded with Unicode lookarounds (\p{L}, \p{M});
// Chinese has no spaces and Arabic, Bengali and Hindi words take prefixes and endings, so their
// words are matched inside the text.
//
// English text never reaches these rules (`read` returns null for it), so the English behaviour
// of the dispatcher is unchanged.
//
// Pure (no I/O).

const B = '(?<![\\p{L}\\p{M}\\p{N}])'; // the start of a word, in any script
const E = '(?![\\p{L}\\p{M}\\p{N}])';  // the end of a word, in any script

// Latin-script languages: whole words, or a stem (written with \p{L}*) for inflected forms.
const LATIN = {
  de: {
    verb: 'erstelle|erstellen|erstell|erstellt|baue|bauen|bau|baut|entwickle|entwickeln|entwickel|entwickelt|programmiere|programmieren|implementiere|implementieren|schreibe|schreiben|schreib|mache|machen|mach|macht|generiere|generieren|kreiere|gestalte|gestalten|erzeuge|erzeugen|bastle|aufsetzen|aufbauen',
    want: 'möchte|moechte|möchten|will|wollen|brauche|brauchen|benötige|benötigen|hätte\\s+gerne?|wünsche',
    product: '\\p{L}*(?:plattform|system|shop|anwendung|applikation|webseite|website|homepage|portal|marktplatz|software|programm|projekt|seite|app|blog|dashboard|spiel|tool|werkzeug)(?:e|en|n|s|es)?',
    scale: 'komplett\\p{L}*|vollständig\\p{L}*|vollstaendig\\p{L}*|umfassend\\p{L}*|komplex\\p{L}*|produktionsreif\\p{L}*|voll\\s+funktionsfähig\\p{L}*|full[- ]stack',
    single: 'landing\\s*-?page|einzelne\\s+seite|einzelseite|einseitig\\p{L}*|one-?pager|eine\\s+(?:einzige\\s+)?seite',
    fix: 'behebe\\p{L}*|beheb\\p{L}*|fehler\\p{L}*|reparier\\p{L}*|korrigier\\p{L}*|bugs?|debugg\\p{L}*|absturz|stürzt|kaputt|funktioniert\\s+nicht',
    howTo: 'wie|warum|wieso|weshalb|was\\s+ist\\s+der\\s+(?:beste|einfachste|schnellste|richtige)\\s+weg|ist\\s+es\\s+(?:möglich|schwer|einfach)|erklär\\p{L}*(?:\\s+mir)?\\s+wie',
    stop: 'der das den dem des ein eine einen einem einer eines und oder mit für fuer ich du wir mir mich bitte ist sind nicht auf zu von kann ihr sie meine meinen unser',
  },
  pl: {
    verb: 'zbuduj|zbudujcie|zbudować|zbudowac|buduj|budować|budowac|stwórz|stworz|stwórzcie|stworzyć|stworzyc|utwórz|utworz|utworzyć|utworzyc|napisz|napisać|napisac|zrób|zrob|zróbcie|zrobić|zrobic|przygotuj|przygotować|przygotowac|zaprojektuj|zaprogramuj|zaimplementuj|wygeneruj|opracuj|zakoduj|postaw',
    want: 'chcę|chce|chcemy|chciałbym|chciałabym|chcielibyśmy|potrzebuję|potrzebuje|potrzebujemy',
    product: 'aplikacj\\p{L}*|apk[aięy]|stron\\p{L}*|witryn\\p{L}*|serwis\\p{L}*|sklep\\p{L}*|platform\\p{L}*|system\\p{L}*|portal\\p{L}*|gr[aęy]|gier|panel\\p{L}*|dashboard\\p{L}*|blog\\p{L}*|program\\p{L}*|projekt\\p{L}*|narzędzi\\p{L}*|e-?commerce',
    scale: 'kompletn\\p{L}*|pełn\\p{L}*|peln\\p{L}*|złożon\\p{L}*|zlozon\\p{L}*|kompleksow\\p{L}*|rozbudowan\\p{L}*|całościow\\p{L}*|full[- ]stack',
    single: 'landing\\s*-?page|stron\\p{L}*\\s+docelow\\p{L}*|jednostronicow\\p{L}*|jedn\\p{L}*\\s+stron\\p{L}*|one-?page',
    fix: 'napraw\\p{L}*|błęd\\p{L}*|błąd|bled\\p{L}*|blad|bugi?|debug\\p{L}*|nie\\s+działa|awari\\p{L}*|zepsut\\p{L}*',
    howTo: 'jak|dlaczego|czemu|w\\s+jaki\\s+sposób|jaki\\s+jest\\s+najlepszy\\s+sposób|czy\\s+(?:to\\s+)?(?:możliwe|trudne)|wyjaśnij,?\\s+jak',
    stop: 'się jest są dla oraz który która które proszę mnie mój moja moje jak czy nie ze przez cześć dzięki mojej mojego naszej',
  },
  es: {
    verb: 'crea|créame|creame|crear|cree|creen|construye|constrúyeme|construyeme|construir|desarrolla|desarróllame|desarrollar|implementa|implementar|haz|hazme|hacer|escribe|escríbeme|escribir|genera|genérame|generar|diseña|disena|diseñar|programa|programar|monta|montar|arma|armar',
    want: 'quiero|queremos|necesito|necesitamos|quisiera|me\\s+gustaría|me\\s+gustaria',
    product: 'aplicaci[oó]n\\p{L}*|apps?|sitio\\p{L}*|p[aá]gina\\p{L}*|web|plataforma\\p{L}*|sistema\\p{L}*|tienda\\p{L}*|portal\\p{L}*|mercado|juego\\p{L}*|panel|dashboard|blog|software|herramienta\\p{L}*|proyecto\\p{L}*|programa\\p{L}*|e-?commerce|landing(?:\\s+page)?',
    scale: 'complet[oa]s?|complej[oa]s?|integral(?:es)?|enter[oa]s?|robust[oa]s?|de\\s+pila\\s+completa|totalmente\\s+funcional(?:es)?|full[- ]stack',
    single: 'landing\\s*-?page|p[aá]gina\\s+de\\s+aterrizaje|p[aá]gina\\s+[uú]nica|una\\s+sola\\s+p[aá]gina|one-?page',
    fix: 'arregl\\p{L}*|corrig\\p{L}*|repar\\p{L}*|errores|error|fallos?|bugs?|depur\\p{L}*|no\\s+funciona',
    howTo: '¿?\\s*(?:c[oó]mo|por\\s*qu[eé]|cu[aá]l\\s+es\\s+la\\s+mejor\\s+(?:manera|forma)|qu[eé]\\s+es\\s+lo\\s+mejor|es\\s+posible|expl[ií]ca(?:me)?\\s+c[oó]mo)',
    stop: 'el la los las un una unos unas y con para por que qué yo mi mis es del cómo quiero necesito puedes hola gracias nuestro nuestra',
  },
  fr: {
    verb: 'crée|créez|créer|cree|creez|creer|crées|construis|construisez|construire|développe|développez|développer|developpe|developper|implémente|implémentez|implémenter|fais|faites|faire|écris|écrivez|écrire|ecris|ecrire|génère|générez|générer|genere|generer|conçois|concevez|concevoir|réalise|réalisez|réaliser|mets\\s+en\\s+place|mettre\\s+en\\s+place',
    want: 'veux|voulons|voudrais|voudrions|souhaite|souhaitons|aimerais|aimerions|besoin',
    product: 'application\\p{L}*|appli\\p{L}*|apps?|site\\p{L}*|page\\p{L}*|plateforme\\p{L}*|syst[èe]me\\p{L}*|boutique\\p{L}*|magasin\\p{L}*|portail\\p{L}*|marketplace|jeux?|tableau\\s+de\\s+bord|blog|logiciel\\p{L}*|outil\\p{L}*|projet\\p{L}*|e-?commerce|landing\\s*-?page',
    scale: 'complet|complète|complets|complètes|complete|completes|complexe|complexes|entier|entière|entiers|entières|intégral\\p{L}*|integral\\p{L}*|exhaustif|exhaustive|de\\s+bout\\s+en\\s+bout|entièrement\\s+fonctionnel\\p{L}*|full[- ]stack',
    single: 'landing\\s*-?page|page\\s+d[\'’]atterrissage|page\\s+unique|une\\s+seule\\s+page|one-?page|page\\s+vitrine',
    fix: 'corrig\\p{L}*|répar\\p{L}*|repar\\p{L}*|bugs?|bogues?|erreurs?|débogu\\p{L}*|debogu\\p{L}*|plante|ne\\s+(?:marche|fonctionne)\\s+pas',
    howTo: 'comment|pourquoi|quel(?:le)?\\s+est\\s+la\\s+meilleure\\s+(?:fa[çc]on|mani[eè]re)|est-ce\\s+(?:possible|difficile)|est-il\\s+possible|explique(?:-moi|z-moi)?\\s+comment',
    stop: 'le les une des et avec pour que je tu nous mon ma mes moi est sont du au aux comment veux voudrais pouvez peux bonjour merci notre nos',
  },
};

// Scripts without spaces between words (Chinese) or with prefixes and endings on a word (Arabic,
// Bengali, Hindi): the words are matched inside the text.
const OTHER = {
  ar: {
    verb: 'أنشئ|انشئ|أنشِئ|إنشاء|انشاء|اصنع|اصنعي|صنع|طوّر|طور|تطوير|برمج|برمجة|اكتب|كتابة|صمم|صمّم|تصميم|ابنِ|ابن لي|ابني|أبني|نبني|بناء(?!ً|\\s+على)',
    want: 'أريد|اريد|أحتاج|احتاج|نريد|نحتاج|أود|اود',
    product: 'تطبيق|موقع|منصة|منصّة|نظام|متجر|بوابة|سوق|لعبة|لوحة تحكم|مدونة|برنامج|أداة|مشروع|صفحة',
    scale: 'كامل|شامل|معقد|معقّد|متطور',
    single: 'صفحة هبوط|صفحة واحدة|صفحة مقصودة|landing page',
    fix: 'أصلح|اصلح|إصلاح|اصلاح|خطأ|خلل|عطل|لا يعمل',
    howToStart: 'و?كيف|لماذا|ما\\s+(?:هي\\s+)?(?:أفضل|افضل)\\s+طريقة|اشرح\\s+(?:لي\\s+)?كيف',
    howToAny: 'كيف|لماذا',
  },
  bn: {
    verb: 'তৈরি|তৈরী|বানা|বানিয়ে|নির্মাণ|ডেভেলপ|লিখ|লেখ|প্রোগ্রাম|ডিজাইন|বিল্ড',
    want: 'চাই|দরকার|প্রয়োজন',
    product: 'অ্যাপ|অ্যাপ্লিকেশন|ওয়েবসাইট|সাইট|প্ল্যাটফর্ম|প্লাটফর্ম|সিস্টেম|শপ|দোকান|স্টোর|পোর্টাল|গেম|ড্যাশবোর্ড|ব্লগ|সফটওয়্যার|টুল|প্রজেক্ট|প্রকল্প|ই-কমার্স|পেজ|পৃষ্ঠা',
    scale: 'সম্পূর্ণ|সম্পূর্ন|পূর্ণাঙ্গ|পুরো|পূর্ণ|জটিল|ফুল-স্ট্যাক|কমপ্লিট',
    single: 'ল্যান্ডিং পেজ|এক পৃষ্ঠার|একক পৃষ্ঠা|এক পেজের|ওয়ান পেজ',
    fix: 'ঠিক কর|সমাধান কর|বাগ|ত্রুটি|কাজ করছে না|ফিক্স',
    howToStart: 'কিভাবে|কীভাবে|কি\\s+ভাবে|কেন',
    howToAny: 'কিভাবে|কীভাবে|কি\\s+ভাবে|কেন|কোন\\s+উপায়ে|সবচেয়ে\\s+ভালো\\s+উপায়',
  },
  hi: {
    verb: 'बना|निर्माण|विकसित|डेवलप|लिख|तैयार|प्रोग्राम|डिज़ाइन|डिजाइन|क्रिएट|बिल्ड',
    want: 'चाहिए|चाहता|चाहती|चाहते',
    product: 'ऐप|एप्लिकेशन|ऐप्लिकेशन|एप्लीकेशन|वेबसाइट|साइट|प्लेटफ़ॉर्म|प्लेटफॉर्म|प्लैटफ़ॉर्म|सिस्टम|प्रणाली|शॉप|दुकान|स्टोर|पोर्टल|गेम|डैशबोर्ड|ब्लॉग|सॉफ्टवेयर|सॉफ़्टवेयर|टूल|प्रोजेक्ट|परियोजना|ई-कॉमर्स|पेज|पृष्ठ',
    scale: 'पूरा|पूरी|पूरे|संपूर्ण|सम्पूर्ण|पूर्ण|जटिल|फुल-स्टैक|फ़ुल-स्टैक|कंप्लीट|कम्प्लीट',
    single: 'लैंडिंग पेज|एक पेज|एक पृष्ठ|सिंगल पेज|वन पेज',
    fix: 'ठीक कर|सुधार|बग|त्रुटि|गड़बड़|काम नहीं कर|फिक्स',
    howToStart: 'कैसे|क्यों|किस\\s+तरह',
    howToAny: 'कैसे|क्यों|किस\\s+तरह|सबसे\\s+अच्छा\\s+तरीका',
  },
  zh: {
    verb: '构建|建立|搭建|创建|开发|做一个|做个|做一款|做一套|制作|编写|写一个|写个|实现|生成|设计|建一个|建个|打造|编程|帮我做',
    want: '我想要|我需要|想要|需要|我要',
    product: '应用|网站|网页|页面|落地页|平台|系统|商城|网店|电商|商店|门户|游戏|仪表盘|仪表板|博客|软件|工具|项目|程序|后台',
    scale: '完整|完善|全栈|全功能|复杂|整套|全面|端到端|功能齐全|企业级',
    single: '落地页|着陆页|单页|单个页面|一个页面',
    fix: '修复|修正|错误|报错|故障|崩溃|调试|不工作',
    howToStart: '如何|怎么|怎样|为什么|为何',
    howToAny: '如何|怎么|怎样|为什么|为何|最好的方法|有什么办法',
  },
};

// The words for a file and a folder: "Welche Dateien sind hier?" cannot be answered without looking. Here the start of a word counts
// in every script but the Chinese one: "প্রোফাইল" (a profile) ends with the word for a file. Arabic: also its end ("ملفوف" is a cabbage).
const W = '(?<![\\p{L}\\p{M}])';
const FR_BEFORE = '(?:ce|ces|le|les|un|des|du|de|au|aux|mon|mes|ton|tes|son|ses|votre|vos|notre|nos|quels?|sous)'; // "dossier" is English, too
const FILES = {
  de: '\\p{L}*datei(?:en)?|\\p{L}*ordner[ns]?|(?:unter|haupt|projekt|arbeits|quell|stamm|wurzel)?verzeichnis(?:se[ns]?|ses)?',
  pl: 'plik(?:i|u|ów|ow|om|ami|ach|iem|owi)?|(?:pod)?folder(?:y|u|ów|ow|om|ami|ach|em|owi|ze)?|(?:pod)?katalog(?:i|u|ów|ow|om|ami|ach|iem|owi)?',
  es: 'archivos?|ficheros?|(?:sub)?carpetas?|(?:sub)?directorios?',
  fr: `fichiers?|(?:sous-)?répertoires?|${FR_BEFORE}[\\s-]+(?:\\p{L}+\\s+)?(?:dossiers?|repertoires?)`,
};
const FILES_OTHER = {
  ar: `${W}[وف]?(?:ال|بال|لل|كال|[بلك])?(?:ملف|مجلد)\\p{M}*(?:ات|ين|ان|ا|ي|ك|ه|ها|نا|اتي|اتك|اتنا)?\\p{M}*(?![\\p{L}\\p{M}])`,
  bn: `${W}(?:সাব)?(?:ফাইল|ফোল্ডার|ডিরেক্টর[িী])`,
  hi: `${W}(?:सब)?(?:फ\\u093c?ाइल|फ\\u093c?ोल्डर|डायरेक्टरी|डायरेक्ट्री|निर्देशिका)`, // \u093c: the dot that not everybody writes
  zh: '文件|目录',
};
const FILES_RE = new RegExp(`${B}(?:${Object.values(FILES).join('|')})${E}|${Object.values(FILES_OTHER).join('|')}`, 'iu');
/** Whether the text speaks of files or folders in one of the languages above (the English words: QUICK_TOOL_INTENT_RE in llm.js). */
function namesFiles(text) { return FILES_RE.test(String(text || '').normalize('NFC')); }

const join = (key, src) => Object.values(src).map((l) => l[key]).filter(Boolean).join('|');
const latinWords = (key) => `${B}(?:${join(key, LATIN)})${E}`;
const any = (key) => `(?:${latinWords(key)}|${join(key, OTHER)})`;

const VERB_RE = new RegExp(any('verb'), 'iu');
const WANT_RE = new RegExp(any('want'), 'iu');
const PRODUCT_RE = new RegExp(any('product'), 'giu');
const SCALE_RE = new RegExp(any('scale'), 'giu');
const SINGLE_RE = new RegExp(any('single'), 'iu');
const FIX_RE = new RegExp(`(?:${any('fix')}|${B}bugs?${E})`, 'iu');
// A question about how to build something: at the start of the text (as the English HOW_TO_RE),
// or, in Arabic, Bengali, Hindi and Chinese (where the question word may stand later in the
// sentence: "मैं … वेबसाइट कैसे बनाऊं?"), anywhere in a sentence that ends with a question mark.
const HOW_TO_START_RE = new RegExp(`^\\s*(?:${B}(?:${join('howTo', LATIN)})${E}|(?:${join('howToStart', OTHER)}))`, 'iu');
const HOW_TO_ANY_RE = new RegExp(`(?:${join('howToAny', OTHER)})`, 'u');
const QUESTION_END_RE = /[?？؟]\s*$|[吗呢]\s*[。.]?\s*$/u;

// Small words that tell English from the Latin-script languages above.
const EN_WORDS = new Set('the a an and or to of for with in on is are i you we my me please can could would should it this that how what want need build create make your our from by be do does have has will'.split(' '));
const FOREIGN_WORDS = new Set(Object.values(LATIN).flatMap((l) => l.stop.split(' ')));
const FOREIGN_VERB_RE = new RegExp(`^(?:${join('verb', LATIN)}|${join('want', LATIN)})$`, 'iu');

/** Whether the text is written in a language other than English (non-Latin script, or Latin words of another language). */
function isForeign(text) {
  const s = String(text || '');
  const latin = (s.match(/\p{Script=Latin}/gu) || []).length;
  const other = (s.match(/(?!\p{Script=Latin})\p{L}/gu) || []).length;
  if (other > latin) return true;
  const tokens = s.toLowerCase().match(/[\p{L}\p{M}'’]+/gu) || [];
  let en = 0;
  let foreign = 0;
  for (const t of tokens) {
    if (EN_WORDS.has(t)) en += 1;
    else if (FOREIGN_WORDS.has(t) || FOREIGN_VERB_RE.test(t) || /[^\x00-\x7f]/.test(t)) foreign += 1;
  }
  return foreign > en;
}

/** About how many words: spaced words, plus one for every two Chinese, Japanese or Korean characters. */
function wordUnits(text) {
  const s = String(text || '');
  const cjk = (s.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length;
  const spaced = (s.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ').match(/[\p{L}\p{M}\p{N}]+/gu) || []).length;
  return spaced + Math.ceil(cjk / 2);
}

// Sentences: split after ? ! 。 ？ ！ ؟ । or a line break, and after a dot that is not followed by
// a letter ("Next.js" and "v2.0" stay in one sentence).
function sentences(text) {
  return String(text || '').split(/(?<=[?!。？！؟।\n])|(?<=\.)(?![\p{L}\p{N}])/u).map((x) => x.trim()).filter(Boolean);
}

const spans = (re, s) => [...s.matchAll(re)].map((m) => [m.index, m.index + m[0].length]);
// A size word close to a product, before it ("a complete shop", "一个完整的电商平台") or after it
// ("una plataforma completa", "منصة حجز متكاملة").
function near(a, b, gap = 30) {
  return a.some(([s1, e1]) => b.some(([s2, e2]) => (s2 >= e1 ? s2 - e1 : s1 >= e2 ? s1 - e2 : 0) <= gap));
}

/**
 * Reads a request written in another language. Returns null for English text (the English rules
 * in dispatch.js decide it alone), otherwise
 *   { build, scale, single, fix, howTo, question, request }
 * build    a build verb (or want/need with a size word) and a product in one sentence
 * scale    a build whose product is called complete / full / complex (the team rule)
 * request  it may be work and should never fall to a fast model (the safety net)
 */
function read(text) {
  const s = String(text || '').normalize('NFC').trim();
  if (!s || !isForeign(s)) return null;
  let build = false;
  let scale = false;
  for (const sent of sentences(s)) {
    const products = spans(PRODUCT_RE, sent);
    if (!products.length) continue;
    const sized = near(spans(SCALE_RE, sent), products);
    if (VERB_RE.test(sent) || (WANT_RE.test(sent) && sized)) {
      build = true;
      if (sized) scale = true;
    }
  }
  const parts = sentences(s);
  const howTo = HOW_TO_START_RE.test(s) || parts.some((p) => HOW_TO_ANY_RE.test(p) && QUESTION_END_RE.test(p));
  const question = howTo || QUESTION_END_RE.test(s);
  const fix = FIX_RE.test(s);
  const units = wordUnits(s);
  // The safety net: a build, a fix, an order with a build verb, or anything long that is not a
  // short question may be work; a short greeting or question may still use a fast model.
  const request = build || (question ? units >= 25 : (VERB_RE.test(s) || fix || units >= 8));
  return { build, scale, single: SINGLE_RE.test(s), fix, howTo, question, request };
}

module.exports = { read, isForeign, wordUnits, sentences, namesFiles };
