'use strict';
/**
 * Natural voices for more languages of India and its neighbours: which language has whose voice, and how a text is written for them. They read letters, no digits and no English, so numbers are written as words and
 * English names in the letters of the language before they get them. The scripts of India stand in Unicode one beside the other, each letter at the same place of its block: what is written here once, in the letters
 * of Hindi, becomes every other script by counting. For the same reason the natural Hindi voice can read Gujarati and Odia, which have no voice of their own.
 */
/** In that part: the woman and the man of each language; where there is only one, it speaks for both. */
const SPEAKERS = { as: [0, 1], bn: [2, 3], brx: [4, 5], doi: [6, 7], kn: [8, 9], mai: [10, 10], ml: [11, 11], mr: [12, 13], ne: [14, 14], pa: [15, 16], sa: [17, 17], ta: [18, 18], te: [19, 19] };
/** Each voice was recorded in several manners; the engine calls them "emotion". This is the one of each that sounds most natural and is understood best (measured on 27 December 2026: Bengali 5.4 % of the letters wrong before, 0.6 % now). */
const MANNER = { 2: 5, 3: 15, 8: 2, 9: 5, 12: 5, 14: 10, 15: 5, 19: 15 }; const manner = (sid) => ({ emotion_id: MANNER[sid] === undefined ? 16 : MANNER[sid] });
const LENT = { gu: 'hi', or: 'hi' };
const BLOCK = { hi: 0, mr: 0, ne: 0, brx: 0, doi: 0, mai: 0, sa: 0, bn: 1, as: 1, pa: 2, gu: 3, or: 4, ta: 5, te: 6, kn: 7, ml: 8 }; const FIRST = 0x0900; const SIZE = 0x80; const SOUTH = new Set(['ta', 'te', 'kn', 'ml']);
/** Signs that a script has not, or that mean another sound there, by their place in the block. */
const EAST = { 0x04: 'অ', 0x0d: 'অ্যা', 0x10: 'অ্যা', 0x11: 'অ', 0x35: 'ভ', 0x45: '্যা', 0x48: '্যা', 0x49: '', 0x33: 'ল' }; const WEAK = { 0x10: 0x0f, 0x48: 0x47, 0x11: 0x13, 0x49: 0x4b, 0x3c: -1 };
const FIX = { bn: EAST, as: { ...EAST, 0x30: 'ৰ', 0x35: 'ৱ' }, ta: { ...WEAK, 0x17: 0x15, 0x16: 0x15, 0x21: 0x1f, 0x20: 0x1f, 0x26: 0x24, 0x25: 0x24, 0x2c: 0x2a, 0x2b: 0x2a, 0x2d: 0x2a, 0x02: 'ன்' }, te: WEAK, kn: WEAK, ml: WEAK, pa: { 0x11: 0x13, 0x49: 0x4b, 0x36: 'ਸ਼' } };
/** Hindi letters as those of `lang`. */
function lettersOf(text, lang) {
  const b = BLOCK[lang]; if (!b) return text; const fix = FIX[lang] || {}; let r = '';
  for (const s of text) { const c = s.codePointAt(0); if (c < FIRST || c >= FIRST + SIZE || c === 0x964 || c === 0x965) { r += s; continue; } let at = c - FIRST; const x = fix[at]; if (typeof x === 'string') { r += x; continue; } if (x === -1) continue; if (x !== undefined) at = x; const t = String.fromCodePoint(FIRST + b * SIZE + at); if (!/\p{Cn}/u.test(t)) r += t; }
  return SOUTH.has(lang) && /\p{L}$/u.test(r) && r.length > 1 && /[\u0915-\u0939]$/.test(text) ? r + String.fromCodePoint(FIRST + b * SIZE + 0x4d) : r;
}
/** Any script of these as Hindi letters. */
const asHindi = (text) => [...String(text)].map((s) => { const c = s.codePointAt(0); if (c < FIRST + SIZE || c > 0x0d7f || c === 0x964) return s; const t = String.fromCodePoint(FIRST + ((c - FIRST) % SIZE)); return /\p{Cn}/u.test(t) ? '' : t; }).join('');

const LETTERS = { a: 'ए', b: 'बी', c: 'सी', d: 'डी', e: 'ई', f: 'एफ', g: 'जी', h: 'एच', i: 'आई', j: 'जे', k: 'के', l: 'एल', m: 'एम', n: 'एन', o: 'ओ', p: 'पी', q: 'क्यू', r: 'आर', s: 'एस', t: 'टी', u: 'यू', v: 'वी', w: 'डब्ल्यू', x: 'एक्स', y: 'वाई', z: 'जेड' };
const NAMES = { swoopdive: 'सुइपडाइभ', akron: 'एक्रन', facebook: 'फेसबुक', youtube: 'इउटिउब', google: 'गूगल', gmail: 'जीमेल', whatsapp: 'होआट्सैप', telegram: 'टेलिग्राम', instagram: 'इन्स्टाग्राम', messenger: 'मेसेन्जार', chrome: 'क्रोम', safari: 'सफारी', firefox: 'फायारफक्स', brave: 'ब्रेभ', edge: 'एज', windows: 'उइन्डोज', mac: 'मैक', macos: 'मैक ओएस', iphone: 'आइफोन', android: 'एन्ड्रएड', excel: 'एक्सेल', word: 'ओयार्ड', powerpoint: 'पाओयारपयेन्ट', office: 'अफिस', claude: 'क्लड', chatgpt: 'चैट जीपीटी', gemini: 'जेमिनाइ', mail: 'मेल', email: 'ईमेल', file: 'फाइल', files: 'फाइल्स', folder: 'फोल्डार', internet: 'इन्टारनेट', computer: 'कम्पिउटार', video: 'भिडिओ', online: 'अनलाइन', download: 'डाउनलोड', upload: 'आपलोड', website: 'ओयेबसाइट', app: 'ऐप', ok: 'ओके', okay: 'ओके', wifi: 'ओयाइफाइ', netflix: 'नेट्फ्लिक्स', amazon: 'आमाजन', spotify: 'स्पटिफाइ', photoshop: 'फोटोशप', blender: 'ब्लेन्डार', button: 'बाटन', settings: 'सेटिंस', calculator: 'क्यालकुलेटार', notes: 'नोट्स', calendar: 'क्यालेन्डार', terminal: 'टार्मिनाल', finder: 'फाइन्डार', twitter: 'टुइटार', linkedin: 'लिङ्क्डइन', github: 'गिट्हाब', screen: 'स्क्रीन', tab: 'ट्याब' };
const TWO = [['tion', 'शन'], ['sion', 'शन'], ['tch', 'च'], ['igh', 'V:ाइ:आइ'], ['sh', 'श'], ['ch', 'च'], ['th', 'थ'], ['ph', 'फ'], ['ck', 'क'], ['qu', 'क्व'], ['gh', 'ग'], ['wh', 'व'], ['kn', 'न'], ['wr', 'र'], ['ng', 'ङ'], ['oo', 'V:ू:ऊ'], ['ee', 'V:ी:ई'], ['ea', 'V:ी:ई'], ['ie', 'V:ी:ई'], ['ai', 'V:े:ए'], ['ay', 'V:े:ए'], ['ey', 'V:ी:ई'], ['oa', 'V:ो:ओ'], ['ou', 'V:ाउ:आउ'], ['ow', 'V:ो:ओ'], ['au', 'V:ो:ओ'], ['oy', 'V:य:ओय'], ['oi', 'V:य:ओय'],
  ['a', 'V:ा:आ'], ['e', 'V:े:ए'], ['i', 'V:ि:इ'], ['o', 'V:ो:ओ'], ['u', 'V:ा:आ'], ['b', 'ब'], ['c', 'क'], ['d', 'ड'], ['f', 'फ'], ['g', 'ग'], ['h', 'ह'], ['j', 'ज'], ['k', 'क'], ['l', 'ल'], ['m', 'म'], ['n', 'न'], ['p', 'प'], ['q', 'क'], ['r', 'र'], ['s', 'स'], ['t', 'ट'], ['v', 'भ'], ['w', 'व'], ['x', 'क्स'], ['z', 'ज']];
/** An English word by its sound, roughly: "Drive" is not what an English ear would write, but it is heard. One that is no word is spelled. */
function said(word) {
  const w = word.toLowerCase(); if (NAMES[w]) return NAMES[w]; if (word.length < 6 && (word === word.toUpperCase() || !/[aeiouy]/.test(w))) return [...w].map((c) => LETTERS[c] || '').join(' ');
  let t = w.replace(/([b-df-hj-np-tv-z])\1+/g, '$1').replace(/c(?=[eiy])/g, 's').replace(/^y/, 'i').replace(/y$/, 'ee').replace(/y/g, 'i'); const long = /^(.*[aeiou])([b-df-hj-np-tv-z])e$/.exec(t); let magic = false; if (long && t.length > 3) { t = long[1] + long[2]; magic = /[^aeiou][aiou]$/.test(long[1]); }
  let r = ''; let open = true; for (let i = 0; i < t.length;) { const [k, v] = TWO.find(([x]) => t.startsWith(x, i)) || [t[i], '']; let x = v; if (magic && i === t.length - 2 && k.length === 1) x = { a: 'V:े:ए', i: 'V:ाइ:आइ', o: 'V:ो:ओ', u: 'V:िउ:इउ' }[k] || v; if (x.startsWith('V:')) { r += x.split(':')[open ? 2 : 1]; open = true; } else if (x) { r += (open || !r ? '' : '्') + x; open = false; } i += k.length; } return r;
}

const DIGITS = {
  bn: 'শূন্য এক দুই তিন চার পাঁচ ছয় সাত আট নয়', as: 'শূন্য এক দুই তিনি চাৰি পাঁচ ছয় সাত আঠ ন', mr: 'शून्य एक दोन तीन चार पाच सहा सात आठ नऊ', ne: 'शून्य एक दुई तीन चार पाँच छ सात आठ नौ', pa: 'ਸਿਫ਼ਰ ਇੱਕ ਦੋ ਤਿੰਨ ਚਾਰ ਪੰਜ ਛੇ ਸੱਤ ਅੱਠ ਨੌਂ', ta: 'பூஜ்யம் ஒன்று இரண்டு மூன்று நான்கு ஐந்து ஆறு ஏழு எட்டு ஒன்பது',
  te: 'సున్నా ఒకటి రెండు మూడు నాలుగు ఐదు ఆరు ఏడు ఎనిమిది తొమ్మిది', kn: 'ಸೊನ್ನೆ ಒಂದು ಎರಡು ಮೂರು ನಾಲ್ಕು ಐದು ಆರು ಏಳು ಎಂಟು ಒಂಬತ್ತು', ml: 'പൂജ്യം ഒന്ന് രണ്ട് മൂന്ന് നാല് അഞ്ച് ആറ് ഏഴ് എട്ട് ഒമ്പത്', mai: 'शून्य एक दू तीन चारि पाँच छह सात आठ नौ', doi: 'सिफर इक दो त्रै चार पंज छे सत्त अट्ठ नौ', sa: 'शून्यम् एकम् द्वे त्रीणि चत्वारि पञ्च षट् सप्त अष्ट नव', brx: 'लाथिख से नै थाम ब्रै बा द स्नि दाइन गु',
};
const BANGLA = `শূন্য এক দুই তিন চার পাঁচ ছয় সাত আট নয় দশ এগারো বারো তেরো চৌদ্দ পনেরো ষোলো সতেরো আঠারো উনিশ বিশ একুশ বাইশ তেইশ চব্বিশ পঁচিশ ছাব্বিশ সাতাশ আটাশ ঊনত্রিশ ত্রিশ একত্রিশ বত্রিশ তেত্রিশ চৌত্রিশ পঁয়ত্রিশ ছত্রিশ সাঁইত্রিশ আটত্রিশ ঊনচল্লিশ চল্লিশ একচল্লিশ বিয়াল্লিশ তেতাল্লিশ চুয়াল্লিশ পঁয়তাল্লিশ ছেচল্লিশ সাতচল্লিশ আটচল্লিশ ঊনপঞ্চাশ পঞ্চাশ একান্ন বায়ান্ন তিপ্পান্ন চুয়ান্ন পঞ্চান্ন ছাপ্পান্ন সাতান্ন আটান্ন ঊনষাট ষাট একষট্টি বাষট্টি তেষট্টি চৌষট্টি পঁয়ষট্টি ছেষট্টি সাতষট্টি আটষট্টি ঊনসত্তর সত্তর একাত্তর বাহাত্তর তিয়াত্তর চুয়াত্তর পঁচাত্তর ছিয়াত্তর সাতাত্তর আটাত্তর ঊনআশি আশি একাশি বিরাশি তিরাশি চুরাশি পঁচাশি ছিয়াশি সাতাশি আটাশি ঊননব্বই নব্বই একানব্বই বিরানব্বই তিরানব্বই চুরানব্বই পঁচানব্বই ছিয়ানব্বই সাতানব্বই আটানব্বই নিরানব্বই`.split(' ');
/** A Bengali number as it is said: 129 is "একশো ঊনত্রিশ". */
function inBangla(n) { if (n < 100) return BANGLA[n]; for (const [k, w] of [[10000000, 'কোটি'], [100000, 'লাখ'], [1000, 'হাজার']]) if (n >= k) return `${inBangla(Math.floor(n / k))} ${w}${n % k ? ` ${inBangla(n % k)}` : ''}`; return `${BANGLA[Math.floor(n / 100)]}শো${n % 100 ? ` ${inBangla(n % 100)}` : ''}`; }
/** In the other languages a longer number is read digit by digit. */
function number(s, lang) { const n = Number(s); if (lang === 'bn' && s.length < 10 && !/^0\d/.test(s)) return inBangla(n); const d = (DIGITS[lang] || '').split(' '); return d.length === 10 ? [...s].map((c) => d[Number(c)]).join(' ') : s; }
const POINT = { bn: 'দশমিক', as: 'দশমিক', mr: 'पूर्णांक', ne: 'दशमलव', pa: 'ਦਸ਼ਮਲਵ', ta: 'புள்ளி', te: 'పాయింట్', kn: 'ಪಾಯಿಂಟ್', ml: 'പോയിന്റ്' }; const PART = { bn: 'শতাংশ', as: 'শতাংশ', mr: 'टक्के', ne: 'प्रतिशत', pa: 'ਫ਼ੀਸਦੀ', ta: 'சதவீதம்', te: 'శాతం', kn: 'ಪ್ರತಿಶತ', ml: 'ശതമാനം' };
const NATIVE = /[\u0966-\u096f\u09e6-\u09ef\u0a66-\u0a6f\u0ae6-\u0aef\u0b66-\u0b6f\u0be6-\u0bef\u0c66-\u0c6f\u0ce6-\u0cef\u0d66-\u0d6f]/g; const plain = (t) => t.replace(NATIVE, (c) => String((c.codePointAt(0) & 0x7f) - 0x66));
/** A text as one of these voices can read it. */
function prepared(text, lang) {
  let t = plain(String(text || '').normalize('NFC')); if (LENT[lang]) return asHindi(t);
  t = t.replace(/https?:\/\/(?:www\.)?/gi, ' ').replace(/(\d)[,\u2009](?=\d{2,3}(?!\d))/g, '$1').replace(/(\d)\s*%/g, `$1 ${PART[lang] || ''} `).replace(/(\d+)\.(\d+)/g, (_, a, b) => `${number(a, lang)} ${POINT[lang] || ''} ${(DIGITS[lang] || '').split(' ').length === 10 ? [...b].map((c) => number(c, lang)).join(' ') : b}`).replace(/\d+/g, (s, i, all) => `${/[\p{L}\p{M}]/u.test(all[i - 1] || '') ? ' ' : ''}${number(s, lang)}${/[A-Za-z]/.test(all[i + s.length] || '') ? ' ' : ''}`);
  t = t.replace(/([\p{L}\p{M}])\.(?=\p{L})/gu, '$1 '); t = t.normalize('NFD').replace(/([A-Za-z])\p{M}+/gu, '$1').normalize('NFC').replace(/[A-Za-z]+(?:['’][a-z]+)?/g, (w) => (w.replace(/['’]/g, '').match(/[A-Z]{2,}(?![a-z])|[A-Z]?[a-z]+|[A-Z]/g) || [w]).length > 1 && !NAMES[w.toLowerCase()] ? w.match(/[A-Z]{2,}(?![a-z])|[A-Z]?[a-z]+|[A-Z]/g).map((x) => lettersOf(said(x), lang)).join(' ') : lettersOf(said(w.replace(/['’]/g, '')), lang));
  return t.replace(/[\u200b-\u200f]/g, '').replace(/[\s:/\\_*#"“”()[\]{}<>|=+~^@&-]+/g, ' ').replace(/[।॥.!?…,;\s]+$/u, '').trim();
}
module.exports = { SPEAKERS, LENT, manner, prepared, lettersOf, asHindi, said };
