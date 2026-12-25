'use strict';
/**
 * Passwords, one-time codes and card numbers that the user gives in their own words. SwoopDive types them where they belong, and keeps them
 * out of everything it writes down: the run log, the history, the memory, the box and its last message. Of a card the last four digits stay, so that
 * the user can tell which one is meant.
 */
const KINDS = ['password', 'passwort', 'kennwort', 'passcode', 'passphrase', 'passwd', 'pwd', 'mot de passe', 'contraseña', 'senha', 'palavra-passe', 'wachtwoord', 'hasło', 'şifre', 'parola', 'пароль', '密码', '密碼', 'パスワード', '비밀번호', 'كلمة المرور', 'كلمة السر', 'পাসওয়ার্ড', 'पासवर्ड',
  'pin(?: code)?', '(?:one[- ]time|verification|security|login|sms|2fa|authentication) code', 'otp', 'पिन(?:[ -]?कोड)?', 'পিন(?:[ -]?কোড)?'].join('|');
const IS = 'is|ist|lautet|est|es|è|é|to|jest|это|হলো|है';
const SPEAKS = new RegExp(`(?:^|[^\\p{L}])(?:${KINDS})(?![\\p{L}])`, 'iu');
const GIVEN = new RegExp(`((?:^|[^\\p{L}])(?:${KINDS}))(\\s*[:=：]\\s*|\\s+(?:${IS})\\s*:?\\s+|\\s+)(["'“„«]?)([^\\s"'”“»]+)`, 'giu');
const DOTS = '••••';
/** "The password of the router is blue77sky", "PIN for my card: 4821": its thing stands between. What follows has to look like one (a digit or a sign in it), or stand in quotes. */
const OF = 'of|for|to|from|on|für|von|vom|zum|zur|des|der|de|del|du|da|do|di|della|pour|para|per|voor|van|dla|do|для|от';
const FAR = new RegExp(`((?:^|[^\\p{L}])(?:${KINDS})\\s+(?:${OF})\\s+(?:[\\p{L}\\p{M}\\p{N}'’.-]+\\s+){0,4}?[\\p{L}\\p{M}\\p{N}'’.-]+(?:\\s*[:=：]\\s*|\\s+(?:${IS})\\s*:?\\s+))(["'“„«]?)([^\\s"'”“»]+)`, 'giu');
/** "Sign in as sam@porter.example with blue-77-sky", "log in: sam@porter.example, blue-77-sky": nobody says "password", and it is one. An address, a web page and a telephone number behind "with" are none. */
const SIGN_IN = '(?:sign|log)(?:ging|ing)?[ -]?(?:me |us )?(?:in|on|up)|register|anmelden|anmeldung|melde|einloggen|logge|registrier\\p{L}*|connecte\\p{L}*|connexion|identifie\\p{L}*|inicia\\p{L}* sesi[oó]n|acced\\p{L}*|entr[ae]\\p{L}*|inlog\\p{L}*|log|zaloguj\\p{L}*|войд\\p{L}*|giriş|लॉग ?इन|साइन ?इन|লগ ?ইন|সাইন ?ইন';
const LOOKS = '(?!https?:|www\\.|\\S+@|\\+?[\\d().-]{7,}(?:\\s|$)|(?:office|microsoft) ?365)(?=\\S*[\\d#$%&*+=§^~_])([^\\s"\'”“»]{4,})';
const WITH = new RegExp(`((?:^|[^\\p{L}])(?:${SIGN_IN})(?![\\p{L}])(?:[^\\n.!?।]|\\.(?=\\S)){0,120}?\\s(?:with|mit|con|avec|com|met|z|с)\\s+)(["'“„«]?)${LOOKS}`, 'giu');
const BEHIND = new RegExp(`((?:^|[^\\p{L}])(?:${SIGN_IN})(?![\\p{L}])(?:[^\\n.!?।]|\\.(?=\\S)){0,80}?[^\\s@,;]+@[^\\s@,;/|]+\\s*(?:[,;/|:]|\\s(?:and|und|y|et|e|en|i|и|और|ও|এবং)\\s)\\s*)(["'“„«]?)${LOOKS}`, 'giu');
const code = (v) => v.length >= 4 && /[\d]|[^\p{L}\p{M}\d.,;:!?'’/-]/u.test(v);
const far = (words) => { const t = String(words || ''); const bare = (m) => ({ m, v: m[3].replace(/[.,;:!?)]+$/, '') });
  return [...[...t.matchAll(FAR)].map((m) => ({ m, v: m[3].replace(/[.,;)]+$/, '') })).filter(({ m, v }) => m[2] || code(v)), ...[...t.matchAll(WITH), ...t.matchAll(BEHIND)].map(bare).filter(({ v }) => code(v))]
    .map((x) => ({ ...x, at: x.m.index + x.m[1].length + x.m[2].length })).filter(({ v }) => v && !covered(v)).sort((a, b) => a.at - b.at).filter((x, i, l) => !i || x.at >= l[i - 1].at + l[i - 1].v.length); };

/** Do these words speak of a password or a code at all? */
const speaks = (words) => SPEAKS.test(String(words || ''));

/** Dots in place of a password: from the history, or read off the screen. */
const covered = (t) => /^[•●∙*]{2,}[\s\d]{0,6}$|^[•●∙*]+\s*$/.test(String(t || ''));

/** Does `text` stand in the user's own words, whole? Only then is it theirs to be typed, not something a page or a model came up with. */
function holds(words, text) {
  const w = String(words || ''); const t = String(text || '').replace(/[\r\n]+$/, '');
  if (t.length < 3 || /[\r\n]/.test(t) || covered(t)) return false;
  const part = (c) => !!c && /[\p{L}\p{N}]/u.test(c);
  for (let i = w.indexOf(t); i >= 0; i = w.indexOf(t, i + 1)) if (!part(w[i - 1]) && !part(w[i + t.length])) return true;
  return false;
}

/** Digits as they are said one by one, in the languages people speak to it. */
const SAID = ['zero oh null nul cero zéro ноль нуль sıfır صفر शून्य ज़ीरो जीरो শূন্য জিরো 零 〇 ゼロ れい 영 공', 'one eins ein uno un une um één een один jeden bir واحد एक वन এক ওয়ান 一 いち 일 하나', 'two zwei zwo dos deux due dois duas twee два dwa iki اثنان اثنين दो टू দুই টু 二 两 に 이 둘', 'three drei tres trois tre três drie три trzy üç ثلاثة तीन थ्री তিন থ্রি 三 さん 삼 셋',
  'four vier cuatro quatre quattro quatro четыре cztery dört أربعة اربعة चार फोर चार চার ফোর 四 よん 사 넷', 'five fünf cinco cinq cinque vijf пять pięć beş خمسة पांच पाँच फाइव পাঁচ ফাইভ 五 ご 오 다섯', 'six sechs seis sei zes шесть sześć altı ستة छह छः छे सिक्स ছয় ছয় সিক্স 六 ろく 육 여섯', 'seven sieben siete sept sette sete zeven семь siedem yedi سبعة सात सेवन সাত সেভেন 七 なな 칠 일곱',
  'eight acht ocho huit otto oito восемь osiem sekiz ثمانية आठ एट আট এইট 八 はち 팔 여덟', 'nine neun nueve neuf nove negen девять dziewięć dokuz تسعة नौ नाइन নয় নয় নাইন 九 きゅう 구 아홉'];
const DIGIT = new Map(SAID.flatMap((l, d) => l.split(/\s+/).map((w) => [w.normalize('NFC'), String(d)]))); const TWICE = { double: 2, triple: 3, doppel: 2, डबल: 2, ট্রিপল: 3, ডাবল: 2, ट्रिपल: 3 };
/** 0x0966 is the Devanagari nought: every script has its ten digits in a row. */
const ascii = (t) => t.replace(/\p{Nd}/gu, (c) => { const n = c.codePointAt(0); if (n < 128) return c; let z = n; while (/\p{Nd}/u.test(String.fromCodePoint(z - 1)) && n - z < 9) z--; return String(n - z); });
const luhn = (d) => { let s = 0; for (let i = 0; i < d.length; i++) { let v = +d[d.length - 1 - i]; if (i % 2 && (v *= 2) > 9) v -= 9; s += v; } return s % 10 === 0; };
/** Rows of digits, written or said, with nothing between them but blanks and signs: [{ from, to, digits, ends: [[digits so far, place]] }]. */
function rows(text) {
  const out = []; let row = null; let times = 0; let gap = 0; const t = String(text || '');
  for (const m of t.matchAll(/\p{Nd}+|[\p{L}\p{M}]+|[^\p{L}\p{M}\p{N}]+/gu)) {
    const w = m[0]; const end = m.index + w.length; let d = /^\p{Nd}/u.test(w) ? ascii(w) : DIGIT.get(w.toLowerCase().normalize('NFC')) || (/^[\u3040-\u30ff\u4e00-\u9fff〇]+$/.test(w) && [...w].every((c) => DIGIT.has(c)) ? [...w].map((c) => DIGIT.get(c)).join('') : '');
    if (d) { if (times) d = d.repeat(times); times = 0; if (!row) out.push(row = { from: m.index, to: end, digits: '', ends: [] }); row.digits += d; row.to = end; row.ends.push([row.digits.length, end]); gap = 0; continue; }
    if (Object.hasOwn(TWICE, w.toLowerCase())) { times = TWICE[w.toLowerCase()]; continue; } times = 0;
    if (row && !(/^[\s.,;:/|·–—-]{1,4}$/.test(w) && !gap++)) row = null;
  }
  return out.flatMap((r) => (r.digits.length < 15 || r.digits.length > 17 ? [r] : apart(t, r)));
}
/** "411001, 98765 43210": the code of a place and a telephone number behind a comma are two rows, not a card number of sixteen digits. */
function apart(t, row) {
  const cut = [...t.slice(row.from, row.to).matchAll(/[,;|\n]/g)]; if (cut.length !== 1) return [row];
  const at = row.from + cut[0].index; const [a, b] = [rows(t.slice(row.from, at)), rows(t.slice(at + 1, row.to))]; if (a.length !== 1 || b.length !== 1) return [row];
  const [code, tel] = a[0].digits.length < b[0].digits.length ? [a[0], b[0]] : [b[0], a[0]]; const steps = tel.ends.map(([n], i) => n - (i ? tel.ends[i - 1][0] : 0));
  if (!/^\d{5,6}$/.test(code.digits) || !/^\d{10,11}$/.test(tel.digits) || (steps[0] === 4 && steps[1] === 4)) return [row]; // groups of four are a card's
  const moved = (r, by) => ({ from: r.from + by, to: r.to + by, digits: r.digits, ends: r.ends.map(([n, e]) => [n, e + by]) }); return [moved(a[0], row.from), moved(b[0], at + 1)];
}
const CARD = /^(?:4\d{12}(?:\d{3}){0,2}|(?:5[1-5]|2[2-7])\d{14}|3[47]\d{13}|3(?:0[0-5]|[68]\d)\d{11}|(?:35|6\d|50|5[6-9])\d{11,17})$/;
/** The card numbers in these words: [{ from, to, digits }]. What stands right behind one in the same row (its date, its code) belongs to it. */
function cards(text) {
  const out = []; for (const r of rows(text)) { if (r.digits.length < 13) continue; const starts = [[0, r.from], ...r.ends.slice(0, -1)]; let hit = null;
    for (let i = 0; i < starts.length && !hit; i++) for (const n of [16, 15, 14, 19, 13, 18, 17]) { const e = r.ends.find(([k]) => k === starts[i][0] + n); const d = r.digits.slice(starts[i][0], starts[i][0] + n); if (e && CARD.test(d) && luhn(d)) { hit = { from: starts[i][1], to: e[1], digits: d, row: r.to }; break; } }
    if (hit) { while (/[^\p{L}\p{N}]/u.test(String(text)[hit.from] || '')) hit.from++; out.push(hit); } } return out;
}
const CARD_WORD = /\b(?:card|karte|kreditkarte|tarjeta|carte|cart[aã]o?|carta|kaart|karta|kart|visa|mastercard)\b|карт|कार्ड|কার্ড|بطاقة|کارت|カード|카드|卡/iu;
const CVV = /(?<![\p{L}\p{M}])(?:cvv2?|cvc2?|csc|(?:card|check|verification) (?:code|number|digits)|code on the back|prüf(?:nummer|ziffer|code)|kartenprüfnummer|cryptogramme|c[oó]digo de seguridad|सी ?वी ?(?:वी|सी)|সি ?ভি ?(?:ভি|সি))(?![\p{L}\p{M}])/giu;
/** Where a card is spoken of, "the code 321" is the one on it, unless it is that of a place or of a voucher. */
const CODE = /(?<![\p{L}\p{M}])(?<!(?:pin|postal|post|zip|area|country|promo|voucher|discount|coupon|qr|bar|sort|पिन|পিন)[ -]?)(?:code|codice|c[oó]digo|kod|код|कोड|কোড|代码|代碼|コード|코드|رمز)(?![\p{L}\p{M}])/giu;
/** The three or four digits behind "CVV": [{ from, to }]. */
const checks = (text) => { const t = String(text || ''); const all = rows(t); return [...t.matchAll(CVV), ...(CARD_WORD.test(t) || cards(t).length ? t.matchAll(CODE) : [])].map((m) => all.find((r) => r.from >= m.index + m[0].length && r.from <= m.index + m[0].length + 30 && /^\d{3,4}$/.test(r.digits))).filter((r, i, l) => r && l.indexOf(r) === i).sort((a, b) => a.from - b.from); };

/** The code of a place is no secret: "PIN code" in an Indian address, "postal code", "Postleitzahl". What is asked for together with an address, a city or a telephone number is that one. */
const POST = /(?:pin|पिन|পিন)[ -]?(?:code|कोड|কোড)?(?=[^?？।]{0,80}(?:address|city|town|street|phone|mobile|पता|पते|शहर|मोबाइल|फ़ोन|फोन|ঠিকানা|শহর|মোবাইল|ফোন))|(?<=(?:address|city|town|street|phone|mobile|पता|पते|शहर|मोबाइल|फ़ोन|फोन|ঠিকানা|শহর|মোবাইল|ফোন)[^?？।]{0,80})(?:pin|पिन|পিন)[ -]?(?:code|कोड|কোড)?|\b(?:postal|post|zip|area|country)[ -]?codes?\b/giu;
/** "12 Gandhi Road, Pune, PIN 411001": six digits behind "PIN" in an address are the code of a place, unless it is the PIN of something that has one (a phone, a card, a door). */
const ADDRESS = /(?<![\p{L}\p{M}])(?:address|city|town|street|road|lane|nagar|पता|पते|शहर|रोड|सड़क|मार्ग|नगर|गली|ঠিকানা|শহর|রোড|সড়ক|নগর)(?![\p{L}\p{M}])/iu;
const LOCKED = /(?:phone|mobile|cell|sim|bank|card|atm|door|gate|lock|safe|app|account|login|sign|tablet|laptop|computer|my|your|our|फ़ोन|फोन|मोबाइल|बैंक|कार्ड|खाते|खाता|मेरा|मेरी|ফোন|মোবাইল|ব্যাংক|কার্ড|আমার)/iu;
const place = (t, at, kind, link, value) => { const end = at + kind.length; const next = t.slice(end + link.length + value.length, end + link.length + value.length + 40);
  return /(?:^|[^\p{L}])(?:pin|पिन|পিন)[ -]?(?:code|कोड|কোড)?$/iu.test(kind) && /^\p{Nd}{6}$/u.test(value) && !LOCKED.test(t.slice(Math.max(0, at - 25), at)) && !/of|for|का|এর/iu.test(link)
    && (ADDRESS.test(t.slice(Math.max(0, at - 80), at)) || /(?:code|कोड|কোড)$/iu.test(kind) && /^[\s,.;]{1,3}(?:है,? )?(?:and |और |এবং )?(?:mobile|phone|telephone|tel|मोबाइल|फ़ोन|फोन|মোবাইল|ফোন)[^\n]{0,14}\p{Nd}{5}[ -]?\p{Nd}{5}/iu.test(next)); };
/** The user was asked for something secret, and these words are the answer: "What is the password?" – "blue 77 sky". Which parts of it are to be covered. */
function answered(question, words) {
  const q = String(question || '').replace(POST, ' '); CVV.lastIndex = 0; const code = CVV.test(q); CVV.lastIndex = 0; if (!/[?？؟]|:\s*$/.test(q) || !(code || speaks(q))) return []; const t = String(words || '').trim(); if (!t || t.length > 120) return [];
  const digits = rows(t).filter((r) => r.digits.length >= 3 && r.digits.length <= 12).flatMap((r) => [...new Set([t.slice(r.from, r.to), r.digits])]); if (digits.length) return digits; if (code) return [];
  const odd = t.split(/\s+/).map((w) => w.replace(/^["'“‘(]+|["'”’).,;]+$/g, '')).filter((w) => w.length >= 4 && (/\d/.test(w) || /[^\p{L}\p{M}\d'’-]/u.test(w))); return odd.length ? odd : t.split(/\s+/).length === 1 && t.length >= 4 ? [t] : [];
}

const DENIES = /(?:^|[^\p{L}\p{M}])(?:no|not|never|without|don['’]?t|didn['’]?t|kein\w*|nicht|nie|ohne|pas|jamais|sans|ningun\w*|sin|não|nunca|sem|non|mai|senza|geen|niet|nooit|zonder|bez|не|без|না|নেই|नहीं|बिना|لا|لم|بدون)(?![\p{L}\p{M}])[^.!?।\n]{0,80}$/iu;
/** The same words with every password, code and card number in them covered; `known`: ones that were typed, covered wherever they stand. */
function hide(words, known = []) {
  let out = String(words == null ? '' : words);
  // The date on a card, "valid until 08/29", goes with its number; without a number in the same words a date is a date.
  if (cards(out).length) out = out.replace(/(?<![\p{Nd}/.-])(\p{Nd}{1,2})(\s?[/.-]\s?)(\p{Nd}{4}|\p{Nd}{2})(?![\p{Nd}]|[/.-]\p{Nd})/gu, (all, m, _, y) => { const [a, b] = [Number(ascii(m)), Number(ascii(y)) % 100]; return a >= 1 && a <= 12 && b >= 25 && b <= 50 ? '••/••' : all; });
  for (const r of checks(out).reverse()) out = `${out.slice(0, r.from)}•••${out.slice(r.to)}`;
  for (const c of cards(out).reverse()) out = `${out.slice(0, c.from)}${DOTS} ${c.digits.slice(-4)}${c.row > c.to ? ` ${DOTS}` : ''}${out.slice(c.row)}`;
  // A card number that was misheard has a digit too many or too few and passes no test; where a card is spoken of, a long row of digits is one all the same.
  if (CARD_WORD.test(out)) for (const r of rows(out).filter((x) => x.digits.length >= 12 && x.digits.length <= 21).reverse()) out = `${out.slice(0, r.from)}${DOTS}${out.slice(r.to)}`;
  for (const k of known) if (k && k.length >= 3) out = /^\d{3,6}$/.test(k) ? out.replace(new RegExp(`(?<!\\d)${k}(?!\\d)`, 'g'), DOTS) : out.split(k).join(DOTS); // a short code is not looked for inside longer numbers
  for (const { at, v } of far(out).reverse()) { out = out.slice(0, at) + DOTS + out.slice(at + v.length); }
  return out.replace(GIVEN, (all, kind, link, quote, value, at) => {
    const tail = (/[.,;)]+$/.exec(value) || [''])[0]; const v = tail ? value.slice(0, -tail.length) : value;
    // "the password and sign in" gives none: without "is", ":" or quotes it takes a digit or a sign to look like one.
    const looks = (/\S/.test(link) && !/^\s+to\s+$/i.test(link)) || quote || (v.length >= 4 && /[\d]|[^\p{L}\p{M}\d.,;:!?'’-]/u.test(v));
    // "I did not type your card, code or password: this mail is a scam" gives none either: somebody says that there is none, and a sentence goes on.
    if (place(out, at, kind, link, v)) return all;
    if (!quote && /^[\p{L}\p{M}'’-]+$/u.test(v) && !tail && DENIES.test(out.slice(0, at)) && /^\s+[\p{L}\p{M}]+\s+[\p{L}\p{M}]+/u.test(out.slice(at + all.length))) return all;
    return !v || !looks ? all : `${kind}${link}${quote}${DOTS}${tail}`;
  });
}

/** The passwords, codes and card numbers that stand in these words. */
const given = (words) => { const t = String(words || ''); return [...[...t.matchAll(GIVEN)].filter((m) => hide(m[0]) !== m[0] && !place(t, m.index, m[1], m[2], m[4].replace(/[.,;)]+$/, ''))).map((m) => m[4].replace(/[.,;)]+$/, '')), ...far(t).map(({ v }) => v), ...cards(t).map((c) => c.digits), ...checks(t).flatMap((r) => [...new Set([t.slice(r.from, r.to), r.digits])])]; };

/** Do these words give a card, its number or the code on it? */
const paysWith = (words) => cards(words).length > 0 || checks(words).length > 0;

module.exports = { paysWith, speaks, holds, given, hide, covered, cards, rows, answered, DOTS };
