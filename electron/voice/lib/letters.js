'use strict';
/**
 * Other scripts in Latin letters, roughly by their sound: "हे स्वूप डाइव" → "he svup daiv". Good for one thing only: to tell whether a name was said, whatever script the
 * speech model wrote it in. `from` says for every letter where it stood in the text, so that what follows the name can be cut off there.
 */
// The scripts of India share one order: the same letter stands at the same place in each block of 128. A consonant carries an "a" unless another vowel sign follows it.
const INDIC = Object.fromEntries('01n 02n 05a 06a 07i 08i 09u 0Au 0Bri 0De 0Ee 0Fe 10ai 11o 12o 13o 14au 15k 16k 17g 18g 19n 1Ach 1Bch 1Cj 1Dj 1En 1Ft 20t 21d 22d 23n 24t 25t 26d 27d 28n 29n 2Ap 2Bf 2Cb 2Db 2Em 2Fy 30r 31r 32l 33l 34l 35v 36sh 37sh 38s 39h 3Ea 3Fi 40i 41u 42u 43ri 45e 46e 47e 48ai 49o 4Ao 4Bo 4Cau 5Cr 5Dr 5Ed 5Fy 70r 71v'.split(' ').map((x) => [parseInt(x.slice(0, 2), 16), x.slice(2)]));
const sign = (n) => n === 0x3c || (n >= 0x3e && n <= 0x4d) || n === 0x57; const consonant = (n) => (n >= 0x15 && n <= 0x39) || (n >= 0x5c && n <= 0x5f) || n === 0x70 || n === 0x71;
const row = (t) => Object.fromEntries(t.split(' ').map((x) => [[...x][0], [...x].slice(1).join('')]));
const OTHER = {
  // Arabic, Persian, Urdu; Hebrew; Cyrillic; Greek
  ...row('اa أa إi آa ٱa بb تt ثs جj حh خk دd ذz رr زz سs شsh صs ضd طt ظz عa غg فf قk كk لl مm نn هh وw يy ىa ةa ءa ؤw ئy پp چch ژj گg کk یy ےe ہh ھh ۀh ڈd ٹt ڑr ںn ۆo ێe ڤv'),
  ...row('אa בb גg דd הh וw זz חh טt יy כk ךk לl מm םm נn ןn סs עa פp ףf צts ץts קk רr שsh תt'),
  ...row('аa бb вv гg дd еe ёo жzh зz иi йy кk лl мm нn оo пp рr сs тt уu фf хh цts чch шsh щsh ъ ыi ьx эe юyu яya іi їyi єe ґg ўw ѓg ќk јy љl њn џj ђj ћch'),
  ...row('αa βv γg δd εe ζz ηi θt ιi κk λl μm νn ξks οo πp ρr σs ςs τt υi φf χh ψps ωo'),
  // Thai: the vowels that are written before their consonant are put behind it below
  ...row('กk ขk คk ฆk งng จj ฉch ชch ซs ฌch ญy ฎd ฏt ฐt ฑt ฒt ณn ดd ตt ถt ทt ธt นn บb ปp ผp ฝf พp ฟf ภp มm ยy รr ลl วw ศs ษs สs หh ฬl อo ฮh ะa ัa าa ำam ิi ีi ึu ืu ุu ูu เe แae โo ใai ไai'),
};
delete OTHER['ь']; const KANA = row('あa いi うu えe おo かka きki くku けke こko がga ぎgi ぐgu げge ごgo さsa しshi すsu せse そso ざza じji ずzu ぜze ぞzo たta ちchi つtsu てte とto だda ぢji づzu でde どdo なna にni ぬnu ねne のno はha ひhi ふfu へhe ほho ばba びbi ぶbu べbe ぼbo ぱpa ぴpi ぷpu ぺpe ぽpo まma みmi むmu めme もmo やya ゆyu よyo らra りri るru れre ろro わwa をo んn ぁa ぃi ぅu ぇe ぉo ゃya ゅyu ょyo ゔvu');
const FIRST = 'g kk n d tt r m b pp s ss - j jj ch k t p h'.split(' '); const MID = 'a ae ya yae eo e yeo ye o wa wae oe yo u wo we wi yu eu ui i'.split(' '); const END = '- k k k n n n t l k m b s t p h m p p t t ng t t k t p h'.split(' ');

function latin(text) {
  const t = String(text || '').normalize('NFC'); let out = ''; const from = []; const put = (s, i) => { for (const c of s) { out += c; from.push(i); } }; const chars = []; let at = 0; for (const c of t) { chars.push([c, at]); at += c.length; }
  for (let k = 0; k < chars.length; k++) {
    const [c, i] = chars[k]; const n = c.codePointAt(0); const low = c.toLowerCase();
    if (n >= 0x0900 && n < 0x0d80 && n !== 0x0964 && n !== 0x0965) {
      const p = n & 0x7f; const s = INDIC[p]; if (s === undefined) continue; put(n >= 0x0b80 && n < 0x0c00 && s === 'ch' ? 's' : n === 0x09ad ? 'v' : s, i); // Tamil writes s with that letter, Bengali the v of foreign names with bh
      if (consonant(p)) { let j = k + 1; if (chars[j] && (chars[j][0].codePointAt(0) & 0x7f) === 0x3c && chars[j][0].codePointAt(0) >= 0x0900) j++; const m = chars[j] ? chars[j][0].codePointAt(0) : 0; const inBlock = m >= 0x0900 && m < 0x0d80 && m !== 0x0964 && m !== 0x0965; if (inBlock && !sign(m & 0x7f)) put('a', i); }
    } else if (n >= 0xac00 && n <= 0xd7a3) { const x = n - 0xac00; const a = FIRST[Math.floor(x / 588)]; const e = END[x % 28]; put((a === '-' ? '' : a) + MID[Math.floor((x % 588) / 28)] + (e === '-' ? '' : e), i); }
    else if (n >= 0x3040 && n <= 0x30ff) { const h = n >= 0x30a1 && n <= 0x30f6 ? String.fromCodePoint(n - 0x60) : c; if (KANA[h]) { if (/[ぁぃぅぇぉ]/.test(h) && /[aeiou]$/.test(out)) { out = out.slice(0, -1); from.pop(); } put(KANA[h], i); } else if (!/[ーっ]/.test(h)) put(c, i); }
    else if (/[เแโใไ]/.test(c) && chars[k + 1] && OTHER[chars[k + 1][0]]) { put(OTHER[chars[k + 1][0]], chars[k + 1][1]); put(OTHER[c], i); k++; }
    else if (OTHER[low] !== undefined) put(OTHER[low], i); else if (/\p{M}/u.test(c)) continue; else { const p = low.normalize('NFD').replace(/\p{M}+/gu, ''); put(p || low, i); }
  }
  return { text: out, from, end: t.length, of: t };
}
const foreign = (t) => /(?!\p{Script=Latin})\p{L}/u.test(String(t || ''));
module.exports = { latin, foreign };
