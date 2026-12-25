'use strict';
/**
 * "Ask first" or "Auto": the user's choice about what goes out to others and what costs money.
 *   ask   everything is prepared and left open; the button that sends, submits, posts, publishes, orders or pays waits for their yes.
 *   auto  one job is done to its end.
 * The AI is told which one holds, and in "ask" the hands themselves do not press such a button before the yes.
 */
const { LOCAL_FLOOR, isChatApp, isCheckoutPage } = require('./gate'); const { langOf } = require('./language');

const TOLD = {
  ask: 'The user has chosen “Ask before sending”. Prepare everything and fill in all of it, but stop before the button or the key that sends, posts, publishes or submits it, also when the job says to send it: leave it open, and end the job with one short sentence about it and the question whether to do it. When their words now are the yes to that question, or only tell you to send what is open, do that at once and do not ask again. When they want something changed, change what is open and ask again. Searching, opening, saving, signing in, looking something up, having an entry or an answer checked and going on to the next page are not sending: do them without a question. Ordering and paying wait in the same way: fill in all of it, stop before the button that orders or pays, then read it back to the user in one or two sentences (what and how many, the whole price with delivery, where it goes, how it is paid, of a card only the last four digits), ask them to check it, and whether to buy it.',
  auto: 'The user has chosen “Auto”: one job is done to its end without questions. What it tells you to write, answer, post, fill in, order or buy is also sent, ordered or bought, unless they call it a draft, want to see it first, or say that it is not to go out yet. When it is done, the end asks nothing: what they may want to look at once more is said as a sentence.',
};
const HELD = 'The user wants to be asked before anything is sent or submitted, so this was not pressed. Leave it open as it is and end the job now; your last sentence asks whether to do it.';
const HELD_PAY = 'The user wants to be asked before anything is ordered or paid for, so this was not pressed. Leave it open as it is and end the job now: read it back to them (what and how many, the whole price with delivery, where it goes, how it is paid, of a card only the last four digits), as far as the screen shows it, and ask whether to buy it.';
const GO = (said) => `You had asked the user: “${said}” Their words now are their yes to that. It is allowed now, whatever is said above about asking first: do it now, once, look that it went through, and tell them so. Do not show or read it to them again, and do not ask again.`;

/** Only the words that let something go out. "Reply" and "Share" open something to write in or to choose from. */
const OPENS = /^(?:antworten|allen antworten|beantwoorden|weiterleiten|doorsturen|teilen|delen|responder|responder a todos|reenviar|compartir|compartilhar|partilhar|répondre|transférer|partager|odpowiedz|przekaż|udostępnij|مشاركة|শেয়ার|साझा|回复|转发|分享|rispondi|inoltra|condividi|ответить|переслать|поделиться|відповісти|yanıtla|paylaş|返信|転送|共有|답장|공유|傳送)$/u;
const local = LOCAL_FLOOR.send.filter((w) => !OPENS.test(w)); const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const GOES = new RegExp(`(?<![\\p{L}\\p{N}])(?:send|submit|post|publish|tweet|${local.filter((w) => !CJK.test(w)).map(esc).join('|')})(?![\\p{L}\\p{N}])|${local.filter((w) => CJK.test(w)).map(esc).join('|')}`, 'iu');
const STARTS = /^[^\p{L}\p{M}\p{N}]*(?:new|create|write|compose|start|draft|neue[rsn]?|erstellen|nouve(?:au|lle)|nuev[oa]|nuov[oa]|nov[oa]|nowy|новое|новый)\b/iu;
const FIELD = /text ?(?:area|field|view)|combo|AXText(?:Area|Field)|web ?area|search/i; const FIND = /search|address|url|find|suche|buscar|recherche|cerca|szukaj|поиск|搜索|検索|검색|بحث|खोज|খুঁজ/i;
const MAILS = /\b(?:mail|outlook|spark|airmail|mimestream|thunderbird)\b/i; const RETURN = /^(?:return|enter)$/; const HARD = /^(?:cmd|command|meta|ctrl|control)\+(?:return|enter)$/;

/** Buttons that order or pay. The way to the checkout, lists of orders and ways of paying are none. */
const TO_IT = /^(?:zur kasse|afrekenen|结账|結帳|شراء|ऑर्डर|অর্ডার|abonnieren|abonneren|assinar)$/u; const money = [...LOCAL_FLOOR.pay.filter((w) => !TO_IT.test(w)), 'zahlungspflichtig bestellen', 'realizar el pago', 'fazer pedido', 'effettua ordine', 'ऑर्डर करें', 'ऑर्डर दें', 'भुगतान करें', 'अभी खरीदें', 'পেমেন্ট করুন', 'অর্ডার করুন', '提交订单', '提交訂單'];
const PAYS = new RegExp(`(?<![\\p{L}\\p{N}])(?:pay|buy|purchase|donate|(?:place|submit|send|confirm|complete|finish)(?: (?:your|the|my|an?|this))? (?:order|purchase|payment|booking)|order (?:now|it|and pay)|book (?:now|and pay|it)|transfer|send money|withdraw|deposit|${money.filter((w) => !CJK.test(w)).map(esc).join('|')})(?![\\p{L}\\p{M}\\p{N}])|${money.filter((w) => CJK.test(w)).map(esc).join('|')}`, 'iu');
const NO_PAY = /\b(?:history|details?|track\w*|options?|methods?|later|again|orders|cart|basket|bag|guide|with confidence|how|why|terms)\b|मेरे|আমার|\?/iu; const CHOICE = /radio|check ?box|option|tab\b|menu|list|text|heading|image|switch|slider/i;
/** The way to the checkout. It only opens the page where the address and the card are asked for. */
const WAY = /^[^\p{L}\p{M}\p{N}]*(?:(?:proceed|go|continue|on) to (?:the )?)?(?:secure )?check ?out[^\p{L}\p{M}\p{N}]*$|^[^\p{L}\p{M}\p{N}]*(?:(?:weiter )?zur kasse(?: gehen)?|naar de kassa|afrekenen|passer (?:à|a) la caisse|aller (?:à|a) la caisse|ir a (?:la )?caja|vai alla cassa|ir para o caixa|przejdź do kasy|перейти к оформлению|去结账|去結帳|结账|結帳|レジに進む|चेकआउट(?: पर जाएं| करें)?|চেকআউট(?: করুন)?)[^\p{L}\p{M}\p{N}]*$/iu;
const toCheckout = (label, app) => WAY.test(String(label || '').trim()) && !/checkout|payment|\/pay\b/i.test(String((app && app.url) || ''));
/** Words about buying or paying, or a price: in a question of ours, or in what the user says. */
const COSTS = /[$€£¥₹৳₽₩₺]\s?\d|\d\s?(?:[$€£¥₹৳₽₩₺]|(?:usd|eur|inr|bdt|rs|rupees?|euros?|dollars?|pounds?|taka)\b)|\b(?:buy|pay|purchase|order|book)\b|(?<!\p{L})(?:kauf\w*|bestell\w*|bezahl\w*|zahl(?:e|en|t)|achet\w*|ach[eè]t\w*|pay(?:er|ez|e)|command(?:e|er|ez)|compr\w*|pag(?:a|ar|ue|o|are)|acquist\w*|ordin\w*|koop|kopen|betal\w*|kup\w*|zapła\w*|zamów\w*|куп\w*|оплат\w*|закаж\w*|заказ\w*|satın|öde\w*|sipariş)(?!\p{L})|खरीद|ख़रीद|ऑर्डर|भुगतान|पेमेंट|रुपये|रुपए|কিন|কেন|অর্ডার|পেমেন্ট|টাকা|شراء|اشتر|ادفع|دفع|买|購|付款|支付|下单|買|払|注文|사\s?줘|구매|결제|주문/iu;

/**
 * Does this step let something go out? 'send', 'pay' or ''. `verdict` is what the rules of gate.js say about it.
 * A button or a link that says so with a few words; ⌘↩ and Return where they send. Return in a page's form is left to the AI: it also adds a line to a list.
 */
function goesOut({ command, element = null, app = null, focused = null, verdict = {} } = {}) {
  const cmd = String((command && command.cmd) || ''); const combo = String((command && command.combo) || '').toLowerCase().replace(/\s+/g, '');
  const says = (e) => { const t = String((e && e.label) || '').replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\([^)]*\)/g, ' ').trim(); return !!t && t.split(/\s+/).length <= 5 && !STARTS.test(t) && GOES.test(t) && !FIELD.test(`${e.kind || ''} ${e.role || ''}`); };
  const pays = (e) => { const t = String((e && e.label) || '').replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/[$€£¥₹৳₽₩₺]?\s?\d[\d.,]*\s?(?:[$€£¥₹৳₽₩₺]|usd|eur|inr)?/gi, ' ').trim(); return !!t && t.split(/\s+/).length <= 6 && PAYS.test(t) && !NO_PAY.test(t) && !CHOICE.test(`${e.kind || ''} ${e.role || ''}`) && !FIELD.test(`${e.kind || ''} ${e.role || ''}`); };
  const kind = (e) => (pays(e) ? 'pay' : says(e) ? 'send' : '');
  if (['click', 'double', 'press'].includes(cmd)) return kind(element) || (verdict.rule === 'dialog' && verdict.category === 'pay' ? 'pay' : '');
  if (cmd === 'type') return /\n/.test(String(command.text || '')) && ['newline-sends', 'chat-return'].includes(verdict.rule) && !MAILS.test(String((app && (app.name || app.bundleId)) || '')) ? 'send' : '';
  if (cmd !== 'key') return ''; if (HARD.test(combo)) return verdict.category === 'send' ? 'send' : ''; if (combo === 'space') return kind(focused); if (!RETURN.test(combo)) return '';
  if (kind(focused)) return kind(focused); if (focused && FIND.test(`${focused.kind || ''} ${focused.label || ''} ${focused.placeholder || ''}`)) return ''; if (verdict.rule === 'browser-return' && isCheckoutPage(app)) return 'pay'; // the page's form goes off with it
  return verdict.rule === 'chat-return' || (verdict.rule === 'return-sends' && isChatApp(app) && !MAILS.test(String((app && (app.name || app.bundleId)) || ''))) ? 'send' : '';
}

const YES = /^[^\p{L}\p{M}\p{N}]*(?:(?:da|jo|ndiyo)(?=[\s,.!]*$)|yes|yeah|yep|yup|ok|okay|sure|go ahead|do it|do that|please do|fine|good|great|perfect|looks good|that'?s it|ja|jawohl|passt|gut|mach das|oui|d'accord|vas-y|parfait|sí|si|dale|claro|vale|perfecto|sim|pode|certo|va bene|perfetto|да|давай|хорошо|отлично|так|гаразд|tak|dobrze|evet|tamam|olur|haan|haa?n ji|thik (?:hai|ache)|theek hai|hya|ha|ji|हाँ|हा|हां|जी|ठीक|হ্যাঁ|হ্যা|জি|ঠিক|আচ্ছা|نعم|أيوه|ايوه|تمام|حسنا|بله|باشه|はい|うん|お願い|いいよ|네|예|응|좋아|是|好|行|可以|对|對|嗯)(?![\p{L}\p{M}])|^(?:はい|お願い|是|好|行|可以|네|좋아)/iu;
const NO = /^[^\p{L}\p{M}\p{N}]*(?:no|nope|not|don['’]?t|wait|hold on|stop|nein|nicht|noch nicht|warte|non|pas|attends|não|nao|espera|nie|нет|не|ні|hayır|na|nahi|না|नहीं|मत|لا|نه|いいえ|まだ|아니|아직|不|别|別|先不)(?![\p{L}\p{M}])|^(?:不|别|別|まだ|아니)/iu;
const BAN = /\b(?:not|never|don['’]?t|without|nicht|ohne|ne|pas|sans|sin|não|sem|non|senza|niet|zonder|nie|bez|не|без)\b|(?:না|नहीं|मत|لا|不|别|別|ないで|しない|지\s?마|말아|말고|อย่า|ไม่)|(?<![\p{L}\p{M}])(?:אל|לא|مت|نہ|نہیں|ikke|inte|älä|jangan|đừng|huwag|wag)(?![\p{L}\p{M}])/iu;
/** Nothing but the order to let go what is there: "send it", "ok, send the mail now". */
const ONLY = /^[^\p{L}\p{M}\p{N}]*(?:(?:please|now|ok|okay|yes|and|then|just|you can|great|perfect|good)[^\p{L}\p{M}\p{N}]+)*(?:send|submit|post|publish)(?:\s+(?:it|that|this|them|both|(?:the|my|this|that)\s+(?:mail|e-?mail|message|form|post|reply|answer|draft|application|order)))?(?:[^\p{L}\p{M}\p{N}]+(?:now|off|out|please|then|as it is|like that|like this|right away))*[^\p{L}\p{M}\p{N}]*$/iu;

/** "Send it", as it is said: often another word than the one on the button. */
const SEND_IT = /পাঠি(?:\u09df|\u09af\u09bc)ে\s?(?:দাও|দিন|দে|দেন)|পাঠাও|भेज\s?(?:दो|दीजिए|दीजिये|दें|दे)(?!\p{L})/u;
const YES_SAID = String.raw`yes|yeah|yep|yup|ok|okay|okey|sure|go ahead|do it|do that|please do|fine|good|great|perfect|looks good|that'?s it|ja|jawohl|passt|gut|mach das|mach es|oui|d['’]accord|vas-y|parfait|sí|si|dale|claro|vale|perfecto|sim|pode|certo|va bene|perfetto|да|давай|хорошо|отлично|так|гаразд|tak|dobrze|evet|tamam|olur|da|jo|ndiyo|haan|haa?n ji|thik (?:hai|ache)|theek hai|hya|ha|ji|हाँ|हा|हां|जी|ठीक(?: है)?|ओके|कर दो|कर दीजिए|হ্যাঁ|হ্যা|জি|ঠিক(?: আছে)?|আচ্ছা|ওকে|করো|করুন|نعم|أيوه|ايوه|تمام|حسنا|بله|باشه|جی(?: ہاں)?|ہاں|ٹھیک(?: ہے)?|yes please`;
const FILLS = String.raw`and|now|please|then|just|it|this|that|them|both|thanks|thank you|is|correct|right|exactly|alright|so|off|out|as it is|like that|like this|the|my|mail|e-?mail|message|reply|answer|form|draft|order|es|das|ihn|sie|die|jetzt|bitte|danke|ab|nachricht|antwort|le|la|les|l['’]|maintenant|s['’]il (?:te|vous) pla[iî]t|merci|ça|lo|los|las|ahora|ya|por favor|gracias|eso|así|o|a|agora|obrigad[oa]|isso|adesso|ora|grazie|per favore|così|het|hem|nu|alsjeblieft|graag|maar|to|go|teraz|proszę|dziękuję|это|его|её|сейчас|пожалуйста|спасибо|це|його|зараз|будь ласка|дякую|onu|bunu|şimdi|lütfen|teşekkürler|अब|इसे|इसको|यह|ये|अभी|कृपया|धन्यवाद|এটা|এখন|এখনই|দয়া করে|ধন্যবাদ|الآن|من فضلك|شكرا|شكراً|اب|ابھی|شکریہ`;
const SENDS_SAID = String.raw`send|submit|post|publish|schick(?:e|en)?|abschicken|sende|senden|versende|versenden|envoie(?:-l[ea]s?)?|envoyez(?:-l[ea]s?)?|envoyer|env[ií]a(?:l[oa]s?)?|enviar|envia|envie|manda(?:l[oa])?|mande|invia(?:l[oa])?|inviare|verstuur|verzend|verzenden|versturen|stuur|wyślij|wysłać|отправь(?:те)?|отправляй|отправить|надішли|відправ|gönder|gönderin|أرسل(?:ها|ه)?|ارسل(?:ها|ه)?|بھیج (?:دو|دیں|دے)|भेज\s?(?:दो|दीजिए|दीजिये|दें|दे)|भेजो|भेजिए|পাঠি(?:\u09df|\u09af\u09bc)ে\s?(?:দাও|দিন|দে|দেন)|পাঠাও|পাঠান`;
const BUYS_SAID = String.raw`buy|purchase|order|pay|place|kauf(?:e|en)?|bestell(?:e|en)?|bezahl(?:e|en)?|ach[eè]te(?:z)?(?:-l[ea]s?)?|commande(?:z)?(?:-l[ea]s?)?|paye(?:z)?|c[oó]mpral[oa]s?|p[aá]gal[oa]s?|compra(?:l[oa])?|compre|paga(?:l[oa])?|ordinal[oa]|koop|bestel|betaal|kup|zamów|zapłać|купи|покупай|оплати|заказывай|satın al|öde|اشتر(?:ها|ه|يها)?|ادفع|خرید (?:لو|لیں)|ख़?खरीद(?:\s?(?:लो|लीजिए|लीजिये))?|ख़रीद(?:\s?(?:लो|लीजिए|लीजिये))?|ऑर्डर(?: कर)?(?: दो| दीजिए)?|কিনে (?:ফেলো|ফেলুন|নাও|নিন|দাও|দিন)|কিনো|কিনুন|অর্ডার করো|অর্ডার করুন`;
const CJK_YES = 'はい|うん|お願いします|お願い|いいよ|いいです|네|예|응|좋아요?|是的|是|好的|好|行|可以|对|對|嗯'; const CJK_FILLS = 'ください|下さい|それを?|これを?|を|よ|ね|今|今すぐ|ありがとう|지금|그거|이거|고마워요?|주세요|吧|了|请|請|现在|現在|谢谢|謝謝';
const CJK_SENDS = '送信して|送信する|送信|送って|送る|보내\\s?주세요|보내\\s?줘|보내요?|전송해\\s?주세요|전송해|전송|发送|發送|发|發|寄出'; const CJK_BUYS = '購入して|購入する|購入|買って|注文して|注文する|注文|사\\s?주세요|사\\s?줘|구매해|주문해|결제해|购买|購買|买|買|付款|支付|下单|下單';
const whole = (a, b) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${a})(?![\\p{L}\\p{M}\\p{N}])|${b}`, 'giu');
const SAID = { yes: whole(YES_SAID, CJK_YES), send: whole(SENDS_SAID, CJK_SENDS), buy: whole(BUYS_SAID, CJK_BUYS), fill: whole(FILLS, CJK_FILLS) };
/**
 * Is this from its first word to its last a yes, or the order to do it? 'do' (the deed itself is named), 'yes' or ''. One word more that is not known here, and it may be a "don't", a "later" or a
 * change, in one of thousands of ways to say it: then only the AI, which understands it, can tell (LINES.yes).
 */
function clear(words, deed) {
  const t = String(words || '').normalize('NFC').trim(); if (!t || /[?？؟]/.test(t)) return ''; let had = ''; const take = (s, kind) => s.replace(SAID[kind], () => { if (kind === deed) had = 'do'; else if (kind === 'yes') had = had || 'yes'; return ' '; });
  if (OWN[deed] && OWN[deed].has(plain(t))) return 'do'; const rest = ['yes', deed, 'fill'].reduce(take, t); return /[\p{L}\p{N}]/u.test(rest) ? '' : had;
}
/** "Change Friday to Saturday and then send it": a change, and the order at the end of it. Not with a condition or a time in it. */
const AND_SEND = /\b(?:and|then)\s+(?:(?:then|just|please)\s+)*(?:send|submit|post|publish)\s+(?:it|that|this|them)(?:\s+(?:now|off|out|please))*\W*$/i; const LATER = /\b(?:if|when|once|unless|until|till|before|after|wait|hold|later|tomorrow|tonight|o'?clock|ask|show|only|instead|cancel|stop)\b|\d\s?(?:am|pm)\b/i;
/** Do these words of the user let it go out? `waits`: something is ready and they were asked. What is no clear yes is none here: what it means, the AI tells (LINES.yes). */
function lets(words, { waits = false } = {}) {
  const t = String(words || '').trim(); if (!t || BAN.test(t)) return false; if (ONLY.test(t)) return true; const c = clear(t, 'send'); return c === 'do' || (waits && (c === 'yes' || (AND_SEND.test(t) && !LATER.test(t) && !NO.test(t) && !/[^\p{Script=Latin}\P{L}]/u.test(t))));
}
/** "Buy it", "pay now", "place the order", and nothing else. */
const ONLY_BUY = /^[^\p{L}\p{M}\p{N}]*(?:(?:please|now|ok|okay|yes|and|then|just|great|perfect|good)[^\p{L}\p{M}\p{N}]+)*(?:(?:buy|purchase|order|get)\s+(?:it|that|this|them|these)|pay(?:\s+(?:it|now|for it))?|(?:place|submit|confirm|complete|send)\s+(?:the|my|that|this)\s+(?:order|purchase|payment))(?:[^\p{L}\p{M}\p{N}]+(?:now|please|then|for me))*[^\p{L}\p{M}\p{N}]*$|^[^\p{L}\p{M}\p{N}]*(?:(?:हाँ|हां|जी|ठीक है|ओके|अब|इसे|इसको|यह|ये)[\s,।]+)*(?:खरीद|ख़रीद|ऑर्डर कर|ऑर्डर|पेमेंट कर|भुगतान कर|पे कर)\s*(?:लो|लीजिए|लीजिये|दो|दीजिए|दीजिये|ो|ें|करो|करें)?[^\p{L}\p{M}\p{N}]*$|^[^\p{L}\p{M}\p{N}]*(?:(?:হ্যাঁ|জি|ঠিক আছে|এটা|এখন)[\s,।]+)*(?:কিনে|কিনো|কিনুন|অর্ডার কর(?:ে|ো|ুন)?|পেমেন্ট কর(?:ে|ো|ুন)?)\s*(?:ফেলো|ফেলুন|নাও|নিন|দাও|দিন)?[^\p{L}\p{M}\p{N}]*$|^[^\p{L}\p{M}\p{N}]*(?:ja[^\p{L}\p{M}\p{N}]+)?(?:kauf(?:e|en)?(?: es| das| sie| ihn)?|bestell(?:e|en)?(?: es| das| sie| ihn)|jetzt (?:kaufen|bestellen|bezahlen))[^\p{L}\p{M}\p{N}]*$|^[^\p{L}\p{M}\p{N}]*(?:oui[^\p{L}\p{M}\p{N}]+)?(?:ach[eè]te(?:z)?[- ]l[ea]s?|commande(?:z)?[- ]l[ea]s?|paye(?:z)?)[^\p{L}\p{M}\p{N}]*$|^[^\p{L}\p{M}\p{N}]*(?:s[ií][^\p{L}\p{M}\p{N}]+)?(?:c[oó]mpral[oa]s?|p[aá]gal[oa]s?|p[ií]del[oa]s?)[^\p{L}\p{M}\p{N}]*$/iu;
/** Is this the user's yes to a purchase? `waits`: it was read back to them and they were asked. Only a yes, or words that say to buy: a short answer to something else is none. */
function buys(words, { waits = false, open = false } = {}) {
  const t = String(words || '').trim(); if (!t || BAN.test(t)) return false; if ((waits || open) && ONLY_BUY.test(t)) return true; return waits && !!clear(t, 'buy');
}
/**
 * For an AI that writes lines (hand-lines.js): in every language it understands itself whether it asks for something to be sent or bought, and whether the user said yes. The host checks
 * that there was such a question, and that these are the user's own words.
 */
const LINES = {
  ask: 'When the question you end with is whether to send (submit, post, publish) or whether to buy (order, pay), write a line before done that says so: ask send, or ask buy.',
  yes: (what, said) => `You had asked them: “${said}” When their words now are a clear yes to that, in whatever language and however they put it, begin your answer with this line, their words copied as they stand: yes ${what} <their words>. A change together with the order to do it after that is such a yes as well: make the change first. Only then may it be ${what === 'buy' ? 'ordered and paid for' : 'sent'}. When they say no, want something changed first, ask something or speak of something else, write no such line.`,
};
/** Are these the user's own words, and no "no"? `said`: what they said now. */
const plain = (t) => String(t || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const agrees = (words, said) => { const w = plain(words); return !!w && said.some((x) => ` ${plain(x)} `.includes(` ${w} `) && !BAN.test(x) && !(NO.test(x) && !YES.test(x))); };
/** What a click on the button in the bar says, in the language of the question. */
const YESES = { en: ['Yes, send it', 'Yes, buy it', 'Yes, do it'], hi: ['हाँ, भेज दो', 'हाँ, खरीद लो', 'हाँ, कर दो'], bn: ['হ্যাঁ, পাঠিয়ে দাও', 'হ্যাঁ, কিনে ফেলো', 'হ্যাঁ, করো'], de: ['Ja, schick es ab', 'Ja, kauf es', 'Ja, mach das'], fr: ['Oui, envoie-le', 'Oui, achète-le', 'Oui, fais-le'], es: ['Sí, envíalo', 'Sí, cómpralo', 'Sí, hazlo'], pt: ['Sim, envia', 'Sim, compra', 'Sim, faz isso'], it: ['Sì, invialo', 'Sì, compralo', 'Sì, fallo'], nl: ['Ja, verstuur het', 'Ja, koop het', 'Ja, doe het'], pl: ['Tak, wyślij', 'Tak, kup', 'Tak, zrób to'], ru: ['Да, отправь', 'Да, купи', 'Да, сделай'], uk: ['Так, надішли', 'Так, купи', 'Так, зроби'], tr: ['Evet, gönder', 'Evet, satın al', 'Evet, yap'], ar: ['نعم، أرسل', 'نعم، اشتر', 'نعم، افعل'], ja: ['はい、送って', 'はい、買って', 'はい、お願い'], ko: ['네, 보내 주세요', '네, 사 주세요', '네, 해 주세요'], zh: ['是，发送', '是，购买', '是，做吧'],
  ur: ['ہاں، بھیج دو', 'ہاں، خرید لو', 'ہاں، کر دو'], fa: ['بله، بفرست', 'بله، بخر', 'بله، انجام بده'], he: ['כן, לשלוח', 'כן, לקנות', 'כן, לעשות את זה'], el: ['Ναι, στείλε το', 'Ναι, αγόρασέ το', 'Ναι, κάνε το'], th: ['ใช่ ส่งเลย', 'ใช่ ซื้อเลย', 'ใช่ ทำเลย'],
  ta: ['ஆம், அனுப்பு', 'ஆம், வாங்கு', 'ஆம், செய்'], te: ['అవును, పంపు', 'అవును, కొను', 'అవును, చెయ్యి'], kn: ['ಹೌದು, ಕಳುಹಿಸು', 'ಹೌದು, ಖರೀದಿಸು', 'ಹೌದು, ಮಾಡು'], ml: ['അതെ, അയയ്ക്കൂ', 'അതെ, വാങ്ങൂ', 'അതെ, ചെയ്യൂ'], gu: ['હા, મોકલી દો', 'હા, ખરીદી લો', 'હા, કરી દો'], pa: ['ਹਾਂ, ਭੇਜ ਦਿਓ', 'ਹਾਂ, ਖਰੀਦ ਲਓ', 'ਹਾਂ, ਕਰ ਦਿਓ'],
  id: ['Ya, kirim', 'Ya, beli', 'Ya, lakukan'], vi: ['Vâng, gửi đi', 'Vâng, mua đi', 'Vâng, làm đi'], sw: ['Ndiyo, tuma', 'Ndiyo, nunua', 'Ndiyo, fanya hivyo'], fil: ['Oo, ipadala mo', 'Oo, bilhin mo', 'Oo, gawin mo'], sv: ['Ja, skicka det', 'Ja, köp det', 'Ja, gör det'], da: ['Ja, send det', 'Ja, køb det', 'Ja, gør det'], no: ['Ja, send det', 'Ja, kjøp det', 'Ja, gjør det'],
  fi: ['Kyllä, lähetä se', 'Kyllä, osta se', 'Kyllä, tee se'], cs: ['Ano, odešli to', 'Ano, kup to', 'Ano, udělej to'], ro: ['Da, trimite', 'Da, cumpără', 'Da, fă asta'], hu: ['Igen, küldd el', 'Igen, vedd meg', 'Igen, csináld'] };
/** What our own buttons say is a clear yes in every one of these languages, also when somebody types or says it. */
const OWN = { send: new Set(Object.values(YESES).map((y) => plain(y[0]))), buy: new Set(Object.values(YESES).map((y) => plain(y[1]))) };
const yes = (kind, lang = 'en') => (YESES[lang] || YESES.en)[kind === 'pay' ? 1 : kind === 'send' ? 0 : 2];
/** Did it end with a question? */
const asks = (text) => /[?？؟]["”’»)\s]*$/.test(String(text || ''));
/** "Where to, and how do you want to pay?" is no question that a yes answers. One part that asks only whether to send or to buy makes it one: "How does it sound, shall I send it?" */
const OPEN = /(?<![\p{L}\p{M}])(?:where|how|which|what|who|whom|when|tell me|give me|may i have|can i have|could you|what['’]s|wo|wohin|wie|welche[rsnm]?|was|wem|wen|wann|où|comment|quel(?:le)?s?|qui|quand|combien|d[óo]nde|c[óo]mo|cu[áa]l(?:es)?|qui[ée]n|cu[áa]ndo|onde|qual|quais|quem|quando|dove|come|quale|quali|chi|waar|waarheen|hoe|welke?|gdzie|jak|kt[óo]r[yaąe]|komu|kiedy|где|куда|как|какой|какую|кому|когда|де|куди|як|яку|nereye|nerede|nasıl|hangi|kime|कहाँ|कहां|किधर|कैसे|किस|किसे|किसको|कौन|कब|क्या-क्या|बताइए|बताएं|बताएँ|बताएंगे|बताएँगे|বলবেন|বলুন|বলো|জানাবেন|দেবেন|কোথায়|কোথায়|কীভাবে|কিভাবে|কোন|কাকে|কখন|أين|كيف|متى)(?![\p{L}\p{M}])|哪|怎么|怎麼|谁|誰|どこ|どう|どの|いつ|어디|어떻게|어느|누구|언제/iu;
const question = (text) => String(text || '').trim().split(/(?<=[.!。！।])\s+/).pop();
const openly = (text) => { const last = question(text); const m = OPEN.exec(last); if (!m) return false; const parts = last.slice(m.index).split(/[,;:،，、–—]|(?<![\p{L}\p{M}])(?:and|or|und|oder|et|ou|y|o|e|en|of|oraz|i|и|или|та|і|ve|veya|और|या|এবং|আর|নাকি|و|أو)(?![\p{L}\p{M}])/u).filter((p) => p.trim()); return !parts.some((p) => !OPEN.test(p) && (GOES.test(p) || COSTS.test(p) || SEND_IT.test(p))); };
/** Words of a question that asks whether to send. They are others than the ones on a button. */
const SENDS = /\b(?:send|submit|post|publish)\b|schick|versend|absend|verstu|envo[iy]|env[ií]|invi[aoi]|wy[sś][łl]|отправ|надісл|надішл|gönder|भेज|পাঠা|أرسل|ارسل|送|发送|보내|보낼/iu;
/** "Shall I look for something, or buy something?" is no purchase that waits for a yes. */
const BUY_IT = /\b(?:shall|should|may|can) i (?:(?:now|then|go ahead and) )*(?:buy (?:it|them|that|this)|order (?:it|them|that|this)|pay(?: for (?:it|them|that|this))?(?: now)?|place (?:the|your|this) order)(?: for)?(?: now)?\W*$/i;
const PRICE = /[$€£¥₹৳₽₩₺]\s?\d[\d.,]*|\d[\d.,]*\s?(?:[$€£¥₹৳₽₩₺]|(?:usd|eur|inr|bdt|rs|rupees?|euros?|dollars?|pounds?|taka)\b)/giu;
/**
 * What the user's yes would do after this end of a job: 'pay', 'send', 'ask' (something else) or ''. `held`: the button that was not pressed; `asks`: what the AI says it asks.
 * The question itself counts first: a mail about 80 euros is still only a mail.
 */
function waitsFor({ held = '', asks: told = '', said = '' } = {}) {
  if (held) return held === 'pay' ? 'pay' : 'send'; if (!asks(said)) return told === 'pay' ? 'pay' : told ? 'send' : ''; if (openly(said)) return 'ask'; if (told) return told === 'pay' ? 'pay' : 'send';
  const q = question(said).replace(PRICE, ' '); return BUY_IT.test(q) ? 'pay' : !COSTS.test(q) && (SENDS.test(q) || GOES.test(q)) ? 'send' : 'ask'; // what it cannot tell gets no button; the AI understands the answer all the same
}
module.exports = { langOf, waitsFor, toCheckout, openly, TOLD, LINES, agrees, HELD, HELD_PAY, GO, goesOut, lets, buys, yes, asks, says: (t) => GOES.test(String(t || '')), costs: (t) => COSTS.test(String(t || '')) };
