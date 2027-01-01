'use strict';
/**
 * Who is this chat, mail or call with? Read from the window itself, by its words and their places, without any AI: the host has to know it before
 * something goes out to somebody while the user is away. When it is not clear it says so, and then nothing goes out.
 */
const plain = (t) => String(t == null ? '' : t).normalize('NFKC').toLowerCase().replace(/[\p{Extended_Pictographic}\u200b-\u200f\u202a-\u202e\ufe0f]/gu, ' ').replace(/[^\p{L}\p{M}\p{N}@.+_-]+/gu, ' ').replace(/(?<![\p{L}\p{N}])[._-]+|[._-]+(?![\p{L}\p{N}])/gu, ' ').replace(/\s+/g, ' ').trim();
/** What an app writes behind the name in its headline. */
const STATE = /^(?:online|offline|available|away|busy|active(?: now)?|last seen.*|typing.*|zuletzt online.*|schreibt.*|verfügbar|abwesend|beschäftigt|aktiv.*|en ligne|vu .*|écrit.*|en línea|últ\. vez.*|escribiendo.*|in linea|sta scrivendo.*|ऑनलाइन|অনলাইন|\d{1,2} ?\d{2}(?: ?[ap]m)?|\d{1,2} (?:min|h|hr|hours?|minutes?) ago)$/iu;
const BEFORE = /^(?:chat|conversation|direct message|message|call|unterhaltung|discussion|chat privado) (?:with|mit|avec|con|com|to|an) /iu;
const FIND = /search|address|url|find|suche|buscar|recherche|cerca|szukaj|поиск|搜索|検索|검색|بحث|खोज|খুঁজ/i;
const TO = /^(?:to|cc|bcc|an|kopie|blindkopie|à|cci|para|cco|a|ccn|aan|do|dw|кому|копия|alıcı|kime|प्रति|প্রাপক|收件人|宛先|받는 ?사람|recipients?|empfänger)\s*:?$/iu;
const text = (e) => String((e && (e.long || e.whole || e.label || e.value)) || '').trim();
const names = (p) => [p.name, ...(p.also || [])].map(plain).filter(Boolean);

/** Is that the name of this person, and nothing more than the name (and what the app writes about them)? "Mr. Weber (new number)" is somebody else. */
function named(label, person) {
  const t = plain(label).replace(BEFORE, ''); if (!t) return false;
  return names(person).some((n) => t === n || (t.startsWith(`${n} `) && STATE.test(t.slice(n.length + 1).trim())));
}
/** A line of a list that begins with this name; what follows it, or null. */
function rowOf(label, person) { const t = plain(label); for (const n of names(person)) if (t === n || t.startsWith(`${n} `)) return t.slice(n.length).trim(); return null; }

const isField = (e) => /field|text ?area|combo/i.test(`${e.kind || ''} ${e.role || ''}`) && !e.secure;
/** Something to search in; a line of a chat in which the word "address" or "find" stands is none. */
const finds = (e) => !/^(?:text|heading|static text|paragraph)$/i.test(e.kind || '') && (/^search ?field$/i.test(e.kind || '') || !/AXStaticText|AXHeading/.test(e.role || '')) && FIND.test(`${e.kind || ''} ${e.label || ''} ${e.placeholder || ''}`);
const mid = (e) => e.frame.x + e.frame.w / 2;
/** The lower edge of the browser's own bars, the one with its tabs too: what stands above belongs to no page. */
function under(elements) { const a = elements.filter((e) => e.frame && isField(e) && finds(e) && e.frame.w > 200 && /address|adress|url|smart search|adresse|direcci|indirizzo/i.test(`${e.label || ''} ${e.placeholder || ''} ${e.ident || ''}`)).sort((x, y) => x.frame.y - y.frame.y)[0]; if (!a) return -Infinity; const low = a.frame.y + a.frame.h; const near = (e) => e.frame.y >= a.frame.y - 60 && e.frame.y < low + 60; const web = elements.find((e) => e.kind === 'web area' && e.frame && e.frame.w > 200 && e.frame.h > 150 && near(e)); const tabs = elements.filter((e) => e.frame && !e.page && /^tab(?! group)|^radio/.test(e.kind || '') && e.frame.h < 60 && near(e) && (!web || e.frame.y + e.frame.h <= web.frame.y + 8)); return Math.max(low + 6, web ? web.frame.y : -Infinity, ...tabs.map((e) => e.frame.y + e.frame.h)); }

/** Two windows of one browser can lie on top of each other, and both are told with the same places on the screen: only what stands in the front one (it is told first) belongs to its page. Other apps show a chat or a call in a window of its own, so there all of them count. */
function ofFront(elements, field = null) {
  const all = elements || []; const w = (field && field.windowIndex) || (all.find((e) => e && e.windowIndex) || {}).windowIndex; if (!w || !all.some((e) => e && e.windowIndex && e.windowIndex !== w)) return all;
  const of = (n) => all.filter((e) => e && (!e.windowIndex || e.windowIndex === n)); const front = of(w); if (under(front) > -Infinity) return front;
  // A page in a window of its own, as an installed one has it, and the browser behind it: the bars there, and what stands under them, have nothing to do with it.
  if (!front.some((e) => e.page || e.kind === 'web area')) return all; const bars = new Set([...new Set(all.map((e) => e && e.windowIndex))].filter((n) => n && n !== w && under(all.filter((e) => e && e.windowIndex === n)) > -Infinity)); return bars.size ? all.filter((e) => e && !bars.has(e.windowIndex)) : all;
}

/** In a browser: only what belongs to the page. Its own sidebar can have a field to search in and entries with a person's name; those are none of the chat's. Where nothing is marked as the page's, all of it counts. */
function ofPage(elements) { const all = elements || []; return all.some((e) => e && (e.page || e.kind === 'web area')) ? all.filter((e) => e && e.page) : all; }

/**
 * The open chat: the field for the message, the headline above it, what stands between them, and which of these people it is with.
 * `who`: that person, or null; `why`: what was not clear.
 */
function openChat(elements, people, { field = null } = {}) {
  const all = ofFront(elements, field).filter((e) => e && e.frame && e.frame.w > 0); const top = under(all);
  const own = field && field.frame && isField(field) && !finds(field) ? field : all.filter((e) => isField(e) && !finds(e) && e.frame.y > top).sort((a, b) => b.frame.y - a.frame.y)[0];
  // A mail names the people it goes to in fields of their own: every one of them has to be one of these people.
  const to = all.filter((e) => e.frame.y > top && (TO.test(plain(e.label)) || TO.test(plain(e.placeholder)))); const filled = to.map((e) => String(e.value || '').trim()).filter((v) => v && !TO.test(plain(v)));
  if (to.length) {
    const each = filled.flatMap((v) => v.split(/[;,\n]+/)).map((v) => v.trim()).filter(Boolean); const known = each.map((v) => people.find((p) => named(v.replace(/<[^>]*>/g, ' '), p) || (p.also || []).some((x) => /@/.test(x) && plain(v).includes(plain(x)))));
    if (!each.length) return { who: null, field: own || null, lines: [], why: 'nobody stands in the line for the recipient' };
    return known.every(Boolean) ? { who: known[0], all: known, field: own || null, lines: [], why: '' } : { who: null, field: own || null, lines: [], why: 'somebody stands in the line for the recipients whom the user did not name' };
  }
  if (!own) return { who: null, field: null, lines: [], why: 'no field for a message is open' };
  const a = own.frame.x - 70; const b = own.frame.x + own.frame.w + 170; const mine = (e) => !own.windowIndex || !e.windowIndex || e.windowIndex === own.windowIndex; const column1 = all.filter((e) => e !== own && mine(e) && e.frame.y > top && e.frame.y + e.frame.h <= own.frame.y + 4 && mid(e) > a && mid(e) < b && text(e) && !finds(e)).sort((x, y) => x.frame.y - y.frame.y || x.frame.x - y.frame.x);
  // A link or a button in the bar of the page ("Home"), to the right of the whole field, is no part of the chat; in a narrow window it can stand close to it. Only such: words that stand there count, for they could be the headline.
  const far = (e) => e.frame.x >= own.frame.x + own.frame.w; const press = (e) => /link|button/i.test(`${e.kind || ''} ${e.role || ''}`); const inside = (e, l) => mid(e) >= l.frame.x && mid(e) <= l.frame.x + l.frame.w && e.frame.y >= l.frame.y - 4 && e.frame.y + e.frame.h <= l.frame.y + l.frame.h + 4;
  const column = column1.filter((e) => !(far(e) && (press(e) || column1.some((l) => l !== e && far(l) && press(l) && inside(e, l)))));
  if (!column.length) return { who: null, field: own, lines: [], why: 'the headline of this chat cannot be read' };
  // The title of the window counts as well, for a chat in a window of its own has the name there; but the headline of the chat begins below it (Windows).
  // What was scrolled out over the upper edge is no headline, although it stands higher than the one of the chat; nor is a long message that is only half out of it.
  const inside1 = column.filter((e) => !e.off && !e.above); const seen = inside1.length ? inside1 : column; const first = (seen.find((e) => !e.bar) || seen[0]).frame.y; const head = seen.filter((e) => e.bar || e.frame.y - first < 46); const who = people.find((p) => head.some((e) => named(text(e), p))) || null;
  const lines = column.filter((e) => !head.includes(e) && !/button|menu|image/i.test(e.kind || '')).map(text);
  // Two entries of the very same name in the list: nobody can tell from outside which of them is meant.
  // While something is searched for, one and the same chat can stand there twice, in what was found and in the list behind it: then its last message is the same too.
  const rows = who ? all.filter((e) => e.frame.y > top && !(mid(e) > a && mid(e) < b) && named(text(e), who)) : []; const alike = new Set(rows.map((e, i) => (String(e.value || '').trim().length > 3 ? `${plain(text(e))}|${e.value}` : i)));
  const twice = alike.size > 1;
  return twice ? { who: null, field: own, lines, why: `there are two people called ${who.name} in the list` } : { who, field: own, lines, head: head.map(text), why: who ? '' : 'this chat is with somebody whom the user did not name' };
}

/** Buttons that start a call, take one, or end it. */
const CALL = /(?<![\p{L}\p{M}])(?:(?:voice|video|audio|phone|start|new)[- ]?(?:a )?(?:voice |video |audio )?call|call(?: (?:now|back|again|him|her|them))?|dial|facetime(?: audio| video)?|anrufen|sprachanruf|videoanruf|anruf starten|appeler|appel (?:vocal|vidéo|audio)|llamar|(?:video)?llamada(?: de voz)?|ligar|chamada(?: de (?:voz|vídeo))?|chiama(?:ta)?(?: vocale)?|videochiamata|bellen|zadzwoń|połączenie(?: głosowe| wideo)?|позвонить|(?:аудио|видео)?звонок|подзвонити|дзвінок|ara(?:ma)?|görüntülü arama|sesli arama)(?![\p{L}\p{M}])|कॉल|फ़ोन कर|কল কর|ভয়েস কল|ভিডিও কল|اتصال|مكالمة|语音通话|视频通话|語音通話|呼叫|拨打|通話|電話をかける|음성 ?통화|영상 ?통화|전화/iu;
const NO_CALL = /history|settings|end|leave|hang|decline|reject|verlauf|einstellung|auflegen|beenden|ablehnen|raccrocher|refuser|colgar|rechazar|desligar|riaggancia|завершить|отклонить|filter|links?|calls$|recent|(?<!\p{L})(?:book|schedule|log|request|plan|arrange) (?:(?!call)\p{L}+[ -])*call(?!\p{L})|(?<!(?:voice|video|audio|phone) )call for(?!\p{L})|call hierarchy/iu;
/** These mean a call only where people call each other (call-place.js): "Ara" and "Google'da Ara" search, "Ligar" switches on. */
const ONLY_THERE = /^[^\p{L}]*(?:(?:\p{L}+['’]?[dt][ae] )?ara(?:ma)?|ligar)[^\p{L}]*$/iu;
const TAKE = /^\W*(?:accept|answer|take|join)(?: (?:the |this )?(?:voice |video |audio )?call)?\W*$|^\W*(?:annehmen|anruf annehmen|décrocher|accepter|répondre|contestar|aceptar|atender|aceitar|accetta|rispondi|opnemen|beantwoorden|odbierz|ответить|принять|відповісти|cevapla|kabul et|उत्तर दें|स्वीकार करें|জবাব দিন|গ্রহণ করুন|رد|قبول|接听|接聽|応答|응답|받기)\W*$/iu;
const END = /^\W*(?:end|leave|hang up|finish|disconnect)(?: (?:the |this )?(?:voice |video |audio )?call)?\W*$|^\W*(?:auflegen|(?:anruf )?beenden|raccrocher|colgar|finalizar(?: (?:la )?llamada)?|terminar (?:la )?llamada|(?:desligar|encerrar|terminar) (?:a )?(?:chamada|ligação)|desligar|encerrar|riaggancia|termina(?: (?:la )?chiamata)?|chiudi (?:la )?chiamata|ophangen|(?:gesprek|oproep) beëindigen|rozłącz|zakończ (?:połączenie|rozmowę)|завершить(?: (?:звонок|вызов))?|завершити(?: (?:дзвінок|виклик))?|terminer l['’]appel|mettre fin à l['’]appel|avsluta samtal(?:et)?|afslut opkald(?:et)?|avslutt (?:samtalen?|anropet)|lopeta puhelu|ukončit hovor|ukončiť hovor|(?:închide|încheie) apelul|aramayı (?:bitir|sonlandır|kapat)|kapat|कॉल (?:काटें|समाप्त करें)|কল (?:কাটুন|শেষ করুন)|إنهاء(?: المكالمة)?|挂断|掛斷|終了|통화 종료|종료)\W*$/iu;
/** Such a button ends many a thing; only the others speak of a call. */
const ENDS_ANY = /^[^\p{L}\p{M}]*(?:end|leave|finish|disconnect|beenden|finalizar|desligar|encerrar|termina|завершить|завершити|kapat|إنهاء|終了|종료)[^\p{L}\p{M}]*$/iu;
const RINGS = /incoming (?:voice |video |audio )?call|is calling|calling you|eingehender (?:sprach|video)?anruf|ruft (?:dich |sie )?an|appel (?:vocal |vidéo )?entrant|vous appelle|llamada entrante|te está llamando|chamada recebida|está (?:te )?ligando|chiamata in arrivo|ti sta chiamando|inkomend|belt je|połączenie przychodzące|входящий (?:звонок|вызов)|вхідний дзвінок|gelen arama|इनकमिंग कॉल|कॉल कर रह|ইনকামিং কল|কল করছে|مكالمة واردة|来电|來電|着信|수신 ?전화|전화가 왔/iu;
const GOING = /ringing|calling|dialing|connecting|klingelt|wird angerufen|verbinde|appel en cours|sonnerie|llamando|sonando|chamando|sta squillando|in chiamata|dzwoni|вызов|дзвінок|çalıyor|aranıyor|रिंग|कॉल हो रह|রিং|কল হচ্ছে|جار الاتصال|正在呼叫|呼叫中|呼び出し|발신/iu;
const CLOCK = /(?<!\d)(?:\d{1,2}:)?\d{1,2}:\d{2}(?!\d)/;
/** What a window tells of a call in it: 'rings' (somebody calls), 'dials' (we call, nobody has answered yet), 'on', 'on?' (there is one, and no word tells how far it is), or '' when there is none. `clocks`: the times in it; the one of a call goes on from look to look, those of the messages stand still. `spoken`: only a button that speaks of a call counts as the end of one. */
function callState(elements, people = [], spoken = false) {
  const all = (elements || []).filter((e) => e && e.frame); const press = all.filter((e) => /button|link|image|menu/i.test(`${e.kind || ''} ${e.role || ''}`)); const end = press.find((e) => END.test(text(e)) && !(spoken && ENDS_ANY.test(text(e))) && !(e.bar && /^\W*kapat\W*$/iu.test(text(e)))); /* in Turkish the window itself is closed with this word */ const take = press.find((e) => TAKE.test(text(e)));
  const from = () => { const lines = all.filter((e) => !isField(e)).map(text); return people.find((p) => lines.some((t) => named(t.replace(RINGS, ' '), p))) || null; };
  if (take && all.some((e) => RINGS.test(text(e)))) { const near = all.filter((e) => !isField(e) && Math.abs(mid(e) - mid(take)) < 420 && Math.abs(e.frame.y - take.frame.y) < 420); const who = people.find((p) => near.some((e) => named(text(e).replace(RINGS, ' '), p))) || null; const rings = near.find((e) => RINGS.test(text(e))); const by = rings && near.filter((e) => e !== rings && !press.includes(e) && text(e).length > 1 && text(e).length < 60 && !CLOCK.test(text(e))).sort((x, y) => Math.hypot(mid(x) - mid(rings), x.frame.y - rings.frame.y) - Math.hypot(mid(y) - mid(rings), y.frame.y - rings.frame.y))[0]; return { state: 'rings', who, take, end, said: rings ? text(rings) : '', by: who ? who.name : by ? text(by) : '' }; }
  if (!end) return { state: '', who: null };
  const near = all.filter((e) => !isField(e) && Math.abs(mid(e) - mid(end)) < 520); const words = near.map(text); const clocks = near.filter((e) => CLOCK.test(text(e)) && text(e).length < 40).map((e) => ({ at: `${Math.round(e.frame.x / 12)},${Math.round(e.frame.y / 12)}`, s: CLOCK.exec(text(e))[0].split(':').reduce((n, x) => n * 60 + Number(x), 0) }));
  return { state: words.some((t) => /^\W*(?:connected|verbunden|connecté|conectad[oa]|connesso|соединено)(?![\p{L}\p{M}])/iu.test(t)) ? 'on' : words.some((t) => GOING.test(t) && !calls(t)) ? 'dials' : 'on?', who: from(), end, clocks };
}
/** `there`: is it where people call each other? Who does not know leaves it out, and then every word for a call counts. */
const calls = (label, there = true) => { const t = String(label || '').trim(); return !!t && t.split(/\s+/).length <= 5 && CALL.test(t) && !NO_CALL.test(t) && !END.test(t) && (there || !ONLY_THERE.test(t)); };
module.exports = { TO, plain, named, rowOf, ofFront, ofPage, openChat, callState, calls, text, isField, finds, under, CALL, TAKE, END, RINGS, CLOCK };
