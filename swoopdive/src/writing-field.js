'use strict';
/**
 * Is this a field in which one writes to other people: a post, a message, a comment? A Mac and Linux tell a place with many lines from a short field. Windows calls every field of a page "Edit", whatever its size. There a
 * short text ("Happy Friday!") looked like a name in a form: a draft of it was posted, and "it is posted" was believed though nobody had pressed the button. What the field is called tells them apart.
 */
const AREA = /text ?(?:area|view)/i; const L = '(?<![\\p{L}\\p{M}])'; const R = '(?![\\p{L}\\p{M}])'; const word = (...w) => `${L}(?:${w.join('|')})${R}`;
const NAMES = new RegExp([
  // what is written: a message, an answer, a comment, a post
  word('(?:direct |new |your )?messages?', 'repl(?:y|ies)', 'comments?', '(?:re)?posts?(?! ?(?:codes?|office|box|title|date|number|id))', 're?tweets?', 'captions?', 'threads?', 'status(?= (?:update|message|text))', 'update your status', 'compose', 'rich[- ]?text(?: editor)?', 'text editor'),
  word('nachricht(?:en)?', 'antworte?n?', 'kommentare?', 'kommentieren', 'beitr[aä]ge?', 'mensajes?', 'comentarios?', 'respuestas?', 'publicaci[oó]n', 'mensage(?:m|ns)', 'coment[aá]rios?', 'respostas?', 'publicaç[aã]o', 'messagg[io]o?', 'comment[io]o?', 'rispost[ae]', 'commentaires?', 'réponses?', 'répondre', 'légende', 'bericht(?:en)?', 'reacties?', 'reageren', 'wiadomo[sś][cć]i?', 'komentarz[ae]?', 'odpowied[zź]i?', 'odpowiedzi'),
  word('сообщени[ея]', 'комментари[йия]', 'ответ(?:ить)?', 'пост', 'повідомлення', 'коментар', 'mesaj[ıi]?', 'yorum(?: yap)?', 'gönderi', 'meddelanden?', 'kommentar(?:er)?', 'inlägg', 'besked', 'opslag', 'melding', 'innlegg', 'viesti', 'kommentti', 'julkaisu', 'pesan', 'komentar', 'postingan', 'tin nhắn', 'bình luận', 'bài viết'),
  '消息|讯息|訊息|评论|評論|留言|回复|回覆|帖子|发布|メッセージ|コメント|返信|投稿|ポスト|메시지|댓글|답글|게시물|رسالة|رسالتك|تعليق|منشور|رد |پیام|نظر|संदेश|मैसेज|टिप्पणी|पोस्ट|বার্তা|মেসেজ|মন্তব্য|পোস্ট|ข้อความ|ความคิดเห็น|โพสต์|הודעה|תגובה|פוסט',
  // what the field asks: "What's happening?", "What's on your mind, Sam?", "Say something nice"
  "what(?:['’]?s| is) (?:happening|new|up|on your mind|going on)|(?:say|write|share|add) (?:something|your (?:thoughts|reply|comment))|start (?:a|the) (?:post|thread|discussion|conversation)|share (?:an update|what)|was (?:gibt['’]?s|gibt es) neues|was machst du (?:gerade|so)|was passiert|(?:en )?qué (?:estás pensando|está pasando)|quoi de neuf|exprimez-vous|que voulez-vous dire|o que est[aá] acontecendo|(?:no )?que voc[eê] est[aá] pensando|(?:a )?cosa (?:stai pensando|succede)|che c['’]è di nuovo|wat (?:houdt je bezig|gebeurt er)|co słychać|co się dzieje|o czym (?:teraz )?myślisz|что (?:у вас нового|происходит)|о ч[её]м вы думаете|neler oluyor|ne düşünüyorsun",
  'いま(?:どうしてる|何してる)|今どうしてる|有什么新鲜事|有什麼新鮮事|在想(?:什么|些什麼)|무슨 (?:일|생각)|ماذا يحدث|ما الذي يحدث|بم تفكر|فيم تفكر|क्या (?:हो रहा है|चल रहा है)|आप क्या सोच रहे|কী হচ্ছে|কি হচ্ছে|কী ঘটছে|কি ভাবছেন|কী ভাবছেন',
].join('|').normalize('NFC'), 'iu');
/** `e`: { kind, label, placeholder }. A choice and a field to search with are none, also when their name speaks of messages. */
const writesIn = (e, seeks = /(?!)/) => { if (!e) return false; const kind = String(e.kind || ''); const named = `${e.label || ''} ${e.placeholder || ''}`.normalize('NFC'); if (seeks.test(`${kind} ${named}`)) return false; return AREA.test(kind) || (/field/i.test(kind) && NAMES.test(named)); };
/** Words, and no number, address or link: what stands in a short field of that name. */
const said = (t) => { const s = String(t || '').trim(); return /\p{L}/u.test(s) && !/^\S+@\S+$|^[a-z]+:\/\/\S+$/i.test(s); };
/** An order to fill in a form: "fill in …", "füll … aus", "trag … ein", "remplis …". */
const FILLS = new RegExp([
  word('fill(?:ing)?(?:\\s+[^.;:!?]{0,60}?)?\\s(?:in|out|up)', '(?:fill|complete|finish)(?:\\s+\\p{L}+){0,3}\\s+(?:forms?|applications?|fields?|boxes|questionnaires?|surveys?)', 'enter\\s+(?:my|our|the|his|her|their)', 'sign\\s+(?:me|us)\\s+up', 'register\\s+(?:me|us)'),
  word('(?:füll|fülle|füllen|trag|trage|tragen)(?:\\s+[^.;:!?]{0,80}?)?\\s(?:aus|ein)', 'aus(?:zu)?füllen', 'ein(?:zu)?tragen', 'rempli(?:s|r|ssez)', 'complèt(?:e|ez)', 'rell[eé]na(?:r|d)?', 'cumpliment\\p{L}*', 'complet(?:a|ar|e)', 'preench(?:a|e|er)', 'compila(?:re|te)?', '(?:vul|vullen)(?:\\s+[^.;:!?]{0,80}?)?\\sin', 'in(?:\\s?te\\s?)?vullen', 'wypełni(?:j|ć|jcie)', 'uzupełni(?:j|ć)', 'заполни(?:ть|те)?', 'заповни(?:ти|те)?', 'doldur\\p{L}*', 'fyll(?:a|e)?\\s', 'udfyld\\p{L}*', 'täytä', 'vyplň\\p{L}*', 'completează', 'töltsd', 'isi(?:kan)?', 'điền', 'jaza'),
  '填写|填寫|填入|填好|記入|入力して|기입|입력해|작성해|املأ|املئي|تعبئة|पर कर|भर (?:दो|दें|दीजिए|देना)|भरें|পূরণ|กรอก|מלא את',
].join('|').normalize('NFC'), 'iu');
/** "Tell Ana to fill in the form", "Write Ben that he should …": somebody else is to do it. */
const TELLS = new RegExp(word('tell', 'ask', 'remind', 'text', 'write', 'e-?mail', 'answer', 'reply', 'sag(?:e|t)?', 'schreib\\p{L}*', 'frag(?:e|t)?', 'erinner\\p{L}*', 'antworte', 'dis', 'écris', 'demande', 'rappelle', 'dile', 'escr[ií]be\\p{L}*', 'pregunta\\p{L}*', 'diga', 'escreva', 'scrivi', 'chiedi', 'zeg', 'schrijf', 'vraag', 'powiedz', 'napisz', 'скажи', 'напиши', 'попроси').normalize('NFC'), 'iu');
/** Is this the order to fill in a form? Not where a text for people comes first: "Write a post about how to fill in the form". */
const fills = (order) => { const t = String(order || '').normalize('NFC'); const m = FILLS.exec(t); const before = m ? t.slice(0, m.index) : ''; return !!m && !NAMES.test(before) && !TELLS.test(before); };
/** Does the order speak of a text for people: a post, a comment, a message? */
const speaksOf = (order) => NAMES.test(String(order || '').normalize('NFC'));
/** A field for one thing of a form: a name, a town, a street. One without any name of its own is such a field as long as only a word or two go into it. */
const plain = (e, short = false) => !!e && /field|combo/i.test(String(e.kind || '')) && !AREA.test(String(e.kind || '')) && !writesIn(e) && (short || !!`${e.label || ''}${e.placeholder || ''}`.trim());
module.exports = { writesIn, said, fills, speaksOf, plain };
