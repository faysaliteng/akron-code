'use strict';
/**
 * Which fields on the screen are for the data of a payment card. What stands in them never goes to an AI: they are black in every picture, and their
 * content is left out of the list of controls (ax-snapshot.js). And only into these the wallet types (live-loop.js). A field is known by its own words:
 * its label, its placeholder, its identifier, or the caption beside a field that has none. What HTML says in `autocomplete` is not told by the
 * accessibility of macOS or Windows. Words that also stand elsewhere ("Expiry date", "Security code", "MM") count only beside a field that is surely one for a card.
 */
const L = '\\p{L}\\p{M}'; const re = (...parts) => new RegExp(`(?<![${L}])(?:${parts.join('|')})(?![${L}])`, 'iu'); const any = (...parts) => new RegExp(parts.join('|'), 'iu'); const either = (...all) => ({ test: (t) => all.some((x) => x.test(t)) });

/** A card that no shop charges: its number is none of the wallet's business. */
const OTHER = either(re('gift', 'vouchers?', 'loyalty', 'members?(?:hip)?', 'library', 'student', 'id', 'identity', 'insurance', 'health', 'sim', 'phone', 'transit', 'travel', 'rail', 'business', 'report', 'rewards?', 'bonus', 'points', 'club', 'pan', 'aadhaar', 'sd', 'cadeau', 'fidélité', 'membre', 'vitale', 'regalo', 'fidelidad', 'socio', 'fedeltà', 'presente', 'fidelidade', 'sócio'),
  any('geschenk', 'gutschein', 'kundenkart', 'mitglied', 'bibliothe', 'bibliote', 'versichert', 'gesundheits', 'ausweis', 'bahncard', 'identi[td]', 'étudiant', 'estudiante', 'klantenkaart', 'podarunk', 'lojaln', 'подароч', 'подарунк', 'бонусн', 'скидочн', 'лояльн', 'медицин', 'hediye', 'sadakat', 'kimlik', 'هدية', 'هوية', 'عضوية', 'आधार', 'पैन', 'उपहार', 'सदस्य', 'উপহার', 'সদস্য', '礼品', '禮品', '会员', '會員', '身份', 'ギフト', '会員', '学生', 'ポイント', '기프트', '회원', '신분', '포인트'));
/** What is never one, whatever else it calls itself: where something is looked for, written to somebody, or born. */
const NEVER = either(re('search', 'find', 'filter', 'messages?', 'chat', 'comments?', 'reply', 'subject', 'recipient', 'address bar', 'url', 'notes?', 'birth\\p{L}*', 'dob', 'suchen?', 'nachricht', 'kommentar', 'geburts\\p{L}*', 'recherche\\p{L}*', 'commentaire', 'naissance', 'buscar', 'búsqueda', 'mensaje', 'comentario', 'nacimiento', 'cerca', 'messaggio', 'nascita', 'pesquisar?', 'mensagem', 'nascimento', 'zoeken', 'bericht', 'geboorte\\p{L}*', 'szukaj', 'wiadomość', 'urodzenia', 'поиск', 'сообщение', 'комментарий', 'рождения', 'пошук', 'повідомлення', 'народження', 'ara', 'arama', 'mesaj', 'doğum'),
  any('بحث', 'رسالة', 'الميلاد', 'खोज', 'संदेश', 'जन्म', 'খুঁজ', 'অনুসন্ধান', 'বার্তা', 'জন্ম', '搜索', '搜尋', '消息', '评论', '生日', '出生', '検索', 'メッセージ', '生年', '검색', '메시지', '생년'));

const CARD = '(?:(?:credit|debit|bank|payment|visa|mastercard)[ /&-]*(?:or |and )?)*(?:card|cc)';
const SURE = {
  number: either(re(`${CARD}[ -]*(?:account )?(?:number|numbers|num|no\\.?|nr\\.?|#|№)`, 'number (?:on|of) (?:the |your )?card', 'cardnumber', 'cardno', 'ccnumber', 'ccnum', 'ccno', '(?:kredit|debit|zahlungs|bank)?karten[ -]?(?:nummer|nr\\.?)', '(?:numéro|n°|nº|no\\.?) de (?:la |votre )?carte(?: (?:bancaire|de crédit|bleue))?', '(?:número|n\\.?[ºo°]|num\\.?) de (?:la |su |tu )?tarjeta', '(?:numero|n\\.?[°º]?) (?:della |di )?carta(?: di credito)?', '(?:número|n\\.?[ºo°]) d[oe] cart[aã]o', '(?:credit|bank|betaal)?kaart[ -]?(?:nummer|nr\\.?)', 'num?er karty', 'nr karty', 'номер (?:банковской |вашей )?карт[ыи]', 'номер (?:банківської |вашої )?картки', 'kart (?:numarası|numaranız|no\\.?)', 'kredi kartı (?:numarası|no\\.?)', 'kort(?:nummer|nr\\.?)', 'kortin numero', 'číslo karty', 'kártyaszám', 'număr(?:ul)? card(?:ului)?', 'αριθμός κάρτας', 'nomor kartu', 'số thẻ'),
    any('رقم (?:ال)?بطاقة', 'شماره کارت', 'מספר כרטיס', 'कार्ड ?(?:का )?(?:नंबर|नम्बर|संख्या|क्रमांक)', 'কার্ড(?:ের)? ?(?:নম্বর|নাম্বার|সংখ্যা)', '卡号', '卡號', '卡片号码', '(?:信用|银行|銀行|借记)卡(?:号码|號碼)', 'カード番号', '카드 ?번호', 'หมายเลขบัตร')),
  code: either(re('cvv2?', 'cvc2?', 'csc', 'cvv ?/ ?cvc', `${CARD}[ -]*(?:security|verification|validation|identification)[ -]*(?:code|number|value|digits)`, 'code on the (?:back|card)', '(?:karten)?prüf(?:nummer|ziffer|code)', 'cryptogramme(?: visuel)?', 'código de seguridad de la tarjeta', 'codice di sicurezza della carta', 'código de segurança do cartão'), any('カード確認', 'सी ?वी ?(?:वी|सी)', 'সি ?ভি ?(?:ভি|সি)')),
  expiry: either(re(`${CARD}[ -]*(?:exp(?:iry|iration|ires?)?\\.?)(?:[ -]*date)?`, 'ccexp', 'cardexp(?:iry|iration)?', 'cardexpirydate', 'expiry date of (?:the |your )?card', '(?:karten)ablauf\\p{L}*', 'date d[’\']expiration de la carte', '(?:fecha de )?(?:caducidad|vencimiento) de la tarjeta', 'scadenza (?:della )?carta', 'validade do cart[aã]o', 'срок действия карты', 'термін дії картки')),
  holder: either(re('name (?:on|of) (?:the |your )?(?:credit |debit )?card(?:holder)?', 'card ?holders?(?:[’\']s)?(?: (?:full )?name)?', 'cardname', 'ccname', 'cc name', '(?:karten|kontokarten)inhaber(?:in)?(?: name)?', 'name des karteninhabers', 'name auf (?:der )?karte', '(?:nom )?(?:du )?titulaire de la carte', 'nom (?:figurant |inscrit |indiqué )?sur la carte', '(?:nombre del )?titular de la tarjeta', 'nombre (?:que aparece )?en la tarjeta', '(?:nome )?(?:dell[’\'])?intestatario (?:della )?carta', 'titolare della carta', 'nome sulla carta', '(?:nome d[oe] )?titular d[oe] cart[aã]o', 'nome (?:impresso |como est[aá] )?no cart[aã]o', '(?:naam )?kaarthouder', 'naam (?:op|van) (?:de |uw )?kaart(?:houder)?', '(?:imię i )?nazwisko na karcie', '(?:posiadacz|właściciel)a? karty', 'имя (?:и фамилия )?на карте', '(?:имя )?(?:держател|владел)\\p{L}* карты', '(?:ім[’\'`]я|прізвище) на картці', '(?:власник|тримач)\\p{L}* картки', 'kart(?:ın)? üzerindeki (?:isim|ad|ad soyad)', 'kart sahibi(?:nin)?(?: ad\\p{L}*)?'),
    any('(?:اسم )?حامل البطاقة', 'الاسم (?:كما يظهر )?على البطاقة', 'कार्ड ?धारक', 'कार्ड पर (?:लिखा )?नाम', 'কার্ড ?ধারক', 'কার্ডে(?:র উপর)? (?:লেখা )?নাম', '持卡人', '卡上(?:的)?姓名', 'カード名義', '카드 ?소유자', '카드(?:에 표시된|상의)? ?이름')),
};
/** These need a card beside them. */
const MAYBE = {
  code: either(re('cid', 'security (?:code|number)', 'verification (?:value|number)', 'sicherheits(?:code|nummer)', 'code de sécurité', 'código de seguridad', 'codice di sicurezza', 'código de segurança', 'beveiligingscode', 'veiligheidscode', 'kod (?:bezpieczeństwa|zabezpieczający)', 'код безопасности', 'код безпеки', 'güvenlik (?:kodu|numarası)'), any('رمز (?:الأمان|التحقق)', 'सुरक्षा कोड', 'নিরাপত্তা কোড', '安全码', '安全碼', 'セキュリティ ?コード', '보안 ?코드')),
  month: either(re('(?:exp\\p{L}*[ -]*)?(?:date[ -]*)?(?:month|mm|mo)', 'monat', 'mois', 'mes', 'mese', 'm[êe]s', 'maand', 'miesiąc', 'мм', 'месяц', 'місяць', 'ay'), any('(?:ال)?شهر', 'महीना', 'माह', 'মাস', '^月份?$', '^월$')),
  year: either(re('(?:exp\\p{L}*[ -]*)?(?:date[ -]*)?(?:year|yyyy|yy)', 'jahr', 'jj(?:jj)?', 'année', 'aa(?:aa)?', 'año', 'anno', 'ano', 'jaar', 'rok', 'rr(?:rr)?', 'год', 'гг(?:гг)?', 'рік', 'рр(?:рр)?', 'yıl'), any('(?:ال)?سنة', 'वर्ष', 'साल', 'বছর', 'সাল', '^年份?$', '^년도?$')),
  expiry: either(re('exp(?:iry|iration|ires?)?\\.?(?:[ -]*date)?', 'valid (?:thru|through|until|till|to)', 'good thru', '(?:mm|мм|aa)[ ]*[/.|-]?[ ]*(?:yyyy|yy|jjjj|jj|aaaa|aa|rrrr|rr|гггг|гг|рррр|рр)', 'gültig(?:keit)?(?: bis)?', 'ablauf(?:datum)?', 'verfalls?datum', '(?:date d[’\'])?expiration', 'expire (?:le|fin)', 'date de validité', '(?:fecha de )?(?:caducidad|vencimiento|expiración)', 'válida hasta', '(?:data di )?scadenza', 'valida fino al?', '(?:data de )?(?:validade|vencimento|expiração)', 'válido até', 'vervaldatum', 'geldig tot', '(?:data )?ważn(?:ości|a do|e do)', '(?:data )?wygaśnięcia', 'срок действия', 'действительна до', 'годен до', 'термін дії', 'дійсна до', 'son kullanma(?: tarihi)?', 'geçerlilik(?: tarihi)?', 'skt'),
    any('(?:تاريخ )?(?:ال)?انتهاء(?: الصلاحية)?', 'صالحة? (?:حتى|لغاية)', 'समाप्ति', 'वैधता', 'वैध (?:तक|थ्रू)', 'মেয়াদ', '有效期', '有效日期', '到期', '有効期限', '유효 ?기간', '만료')),
  holder: /^(?:holder(?: name)?|inhaber(?:in)?|(?:nom )?(?:du )?titulaire|(?:nombre |nome )?(?:del |do )?titular|(?:nome )?(?:dell['’])?intestatario|titolare|владелец|держатель|власник|名义人|名義人)[ :*]*$/iu,
};
/** A name and nothing else is the one on the card only in a small frame of its own, with the number beside it. */
const NAME = /^(?:(?:full |your )?name|first and last name|vor- und nachname|nom(?: complet)?|nombre(?: completo)?|nome(?: completo)?|naam|imię i nazwisko|имя(?: и фамилия)?|ім['’]я|isim|ad soyad|(?:ال)?اسم(?: الكامل)?|नाम|নাম|姓名|名前|이름)[ :*]*$/iu;
/** "1234 1234 1234 1234", "•••• •••• •••• ••••": the empty field shows how its number is written. */
const GROUPS = /^(?:[\dx#•*_·∙●-]{4}[ -]){2,3}[\dx#•*_·∙●-]{1,7}$/i;
const ORDER = ['code', 'number', 'expiry', 'holder'];
const tidy = (t) => String(t || '').normalize('NFKC').replace(/\s+/g, ' ').trim().slice(0, 120);
/** "cardNumber", "cc-exp_month", "billing.card.cvc" as words. */
const split = (id) => tidy(id).replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/[-_.:\[\]]+/g, ' ').trim();

/** What these words of a field say it is for: `{ part, sure }`, or null. */
function partOf(texts) {
  const all = texts.map(tidy).filter(Boolean); if (!all.length || all.some((t) => NEVER.test(t))) return null; const other = all.some((t) => OTHER.test(t));
  for (const p of ORDER) if (all.some((t) => SURE[p].test(t)) && !(other && p !== 'code')) {
    if (p === 'expiry') { if (all.some((t) => MAYBE.month.test(t) && !MAYBE.year.test(t) && !MAYBE.expiry.test(t.replace(/^.*exp\p{L}*/iu, '')))) return { part: 'month', sure: true }; if (all.some((t) => MAYBE.year.test(t) && !MAYBE.month.test(t))) return { part: 'year', sure: true }; } return { part: p, sure: true };
  }
  if (other) return null; if (all.some((t) => GROUPS.test(t))) return { part: 'number', sure: true };
  const m = all.some((t) => MAYBE.month.test(t)); const y = all.some((t) => MAYBE.year.test(t)); const both = all.some((t) => MAYBE.expiry.test(t) && !(MAYBE.month.test(t) !== MAYBE.year.test(t)));
  if (m !== y && !all.some((t) => MAYBE.month.test(t) && MAYBE.year.test(t))) return { part: m ? 'month' : 'year', sure: false }; if (both || (m && y) || all.some((t) => MAYBE.expiry.test(t))) return { part: 'expiry', sure: false };
  if (all.some((t) => MAYBE.code.test(t))) return { part: 'code', sure: false }; if (all.some((t) => MAYBE.holder.test(t))) return { part: 'holder', sure: false }; return all.some((t) => NAME.test(t)) ? { part: 'holder', sure: false, bare: true } : null;
}

const WRITE = /^AX(?:TextField|SecureTextField|ComboBox|Incrementor|DateField)$/; const CHOOSE = /^AX(?:PopUpButton|ComboBox)$/;
const framed = (n) => Number(n.w) > 0 && Number(n.h) > 0; const own = (n) => [n.title, n.desc, n.placeholder, split(n.ident)].map(tidy).filter((t) => t && !/^ns \d|^\d+$/i.test(t));
const level = (a, b) => Math.abs((Number(a.y) + a.h / 2) - (Number(b.y) + b.h / 2)) <= Math.max(6, Math.min(a.h, b.h) * 0.4);
/** The words beside a field that says nothing of itself: left of it in its row, or right above it. */
function caption(n, texts) {
  let best = null; let near = Infinity; for (const t of texts) {
    if (!framed(t)) continue; const words = tidy(t.value || t.title || t.desc); if (!words || words.length > 60) continue;
    const left = n.x - (t.x + t.w); const above = n.y - (t.y + t.h); const d = level(n, t) && left > -4 && left < 140 ? left + 20 : above > -4 && above < 34 && t.x < n.x + n.w && t.x + t.w > n.x - 4 ? above + Math.abs(t.x - n.x) / 8 : Infinity; if (d < near) { near = d; best = words; }
  } return best;
}

/**
 * @param {Array} nodes   of one look, as the helper tells them
 * @param {object} o      `windowOf(n)` the window it stands in, `frameOf(n)` the page or the frame in the page around it (or null)
 * @returns {Map<number, { card: string, group?: number, of?: number }>} by the number of the node. `group` of `of`: one box of a number that is split into several
 */
function cardFields(nodes, { windowOf = () => null, frameOf = () => null } = {}) {
  const fields = nodes.filter((n) => (WRITE.test(n.role) || CHOOSE.test(n.role)) && n.role && framed(n) && !/Search/.test(`${n.subrole || ''} ${n.nativeRole || ''}`)); const out = new Map(); if (!fields.length) return out;
  const texts = nodes.filter((n) => n.role === 'AXStaticText'); const known = [];
  for (const n of fields) { let words = own(n); let p = partOf(words); if (!words.length) { const c = caption(n, texts.filter((t) => windowOf(t) === windowOf(n))); if (c) { words = [c]; p = partOf(words); } } if (p && p.part === 'number' && !WRITE.test(n.role)) p = null; if (p) known.push({ n, ...p, win: windowOf(n), frame: frameOf(n) }); }
  const sure = known.filter((k) => k.sure); if (!sure.length) return out;
  const day = (k) => fields.some((f) => f !== k.n && level(f, k.n) && own(f).some((t) => /^(?:dd|day|tag|tt|jour|jj|día|giorno|dia|dag|dzień|день|gün|يوم|दिन|দিন|日|일)$/iu.test(t)) && !known.some((x) => x.n === f));
  const take = known.filter((k) => k.sure || sure.some((s) => s.win === k.win && Math.abs(s.n.y - k.n.y) <= 420 && (!k.bare || (k.frame && k.frame === s.frame && s.part === 'number' && known.filter((x) => x.frame === k.frame).length >= 2 && fields.filter((f) => frameOf(f) === k.frame).length <= 6)) && !((k.part === 'month' || k.part === 'year') && day(k))));
  for (const k of take) out.set(k.n.i, { card: k.part });
  // Two narrow fields that both say "Expiry date": the month stands in front of the year.
  const dates = take.filter((k) => k.part === 'expiry'); for (const a of dates) { const b = dates.find((x) => x !== a && x.win === a.win && level(a.n, x.n) && x.n.x > a.n.x && x.n.x - (a.n.x + a.n.w) < 60); if (b) { out.set(a.n.i, { card: 'month' }); out.set(b.n.i, { card: 'year' }); } }
  // "AA / YY" is month and year in Turkish, and "AA" alone the year in Spanish.
  for (const a of take.filter((k) => k.part === 'year')) { const b = take.find((x) => x !== a && x.part === 'year' && x.win === a.win && level(a.n, x.n) && x.n.x > a.n.x && x.n.x - (a.n.x + a.n.w) < 60); if (b && !take.some((x) => x.part === 'month' && level(x.n, a.n))) out.set(a.n.i, { card: 'month' }); }
  // Four short boxes in a row: a number that is split. Only the first of them may say what they are.
  for (const k of take.filter((x) => x.part === 'number' && x.n.w <= 150)) {
    if ((out.get(k.n.i) || {}).group) continue; const row = [k.n]; for (;;) { const last = row[row.length - 1]; const next = fields.filter((f) => WRITE.test(f.role) && !row.includes(f) && level(f, last) && f.x >= last.x + last.w - 2 && f.x - (last.x + last.w) <= 40 && Math.abs(f.w - k.n.w) <= k.n.w * 0.35 && (!out.has(f.i) || out.get(f.i).card === 'number') && windowOf(f) === k.win).sort((a, b) => a.x - b.x)[0]; if (!next || row.length > 4) break; row.push(next); }
    if (row.length === 4 || row.length === 3) row.forEach((f, i) => out.set(f.i, { card: 'number', group: i + 1, of: row.length }));
  }
  return out;
}

/** How the month and the year are written in this field, as its own words show it: "MM/YY" when it says nothing. */
function writeExpiry({ month, year }, texts = []) {
  const m = String(month).padStart(2, '0'); const t = texts.map(tidy).join(' '); const long = /(?:yyyy|jjjj|aaaa|rrrr|гггг|рррр|yyyy)/iu.test(t); const how = /(?:mm|мм|aa)(\s*[/.|-]?\s*)(?:yyyy|yy|jjjj|jj|aaaa|aa|rrrr|rr|гггг|гг|рррр|рр)/iu.exec(t);
  const sign = how ? (how[1].trim() || (how[1] ? ' ' : '')) : '/'; return `${m}${sign}${long ? year : String(year).slice(-2)}`;
}
const PARTS = ['number', 'holder', 'expiry', 'month', 'year', 'code']; const SAID = { number: 'card number', holder: 'name on the card', expiry: 'expiry date', month: 'expiry month', year: 'expiry year', code: 'security code' };
module.exports = { cardFields, partOf, writeExpiry, PARTS, SAID, NEVER };
