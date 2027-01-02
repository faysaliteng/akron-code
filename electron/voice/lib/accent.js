'use strict';
/**
 * English with an accent. The part that knows many languages finds out by itself which one it hears, and takes English with a strong accent for the language that the accent comes from: "Alex, open the calculator" was
 * written down as "Alex, åben ved kalkulator", "call my GP and tell happy new year" in Arabic letters. Such a text has hardly a word that its language knows. Then the sound is read once more as English, and that is taken
 * when it is made of English words AND sounds like the first reading: what sounds quite different was no accent but a translation, and the person did speak their own language.
 */
const { langOf, known } = require('../../../swoopdive/src/language'); const { called, sound, apart } = require('../call');
const ENGLISH = new Set(`a able about above accept account across add address after afternoon again ago ahead album alarm all alone along already also always am an and another answer any anyone anything app apple april are area around arrive as ask at attach august away
baby back backup bad bag bank bar bath battery be beach beautiful because bed been before begin behind below best better between big bill bin birthday bit black blue board book booking bookmark both bottom box boy bread break breakfast bright brightness bring brother browser bus business busy but button buy by bye
cake calculate calculator calendar call called calls camera can cancel cannot can't car card care cart cash cat cell center centre chair change channel charge chart chat cheap cheapest check child children chrome city class clean clear click clipboard clock close closed cloud coffee cold color colour column come comment company compare compress computer confirm connect contact contacts continue convert cook copy correct cost could count country cover create cup cursor cut
dad dark dashboard data date daughter day days dear december decrease delete delivery dentist description desk desktop dessert did different dinner direct directory disconnect display do doctor document documents does doing dollar dollars done don't door double down download downloads draft drag draw drive drop during
each early earlier earth easy eat edge edit eight eighteen eighty either eleven else email emails empty end english enough enter entry error euro euros even evening event ever every everyone everything exact excel exit export
face fall family far fast father february few field fifteen fifty file files fill film finance find finder fine finish first fit five fix flight floor flower folder folders follow font food for forget form forty forward four fourteen free french friday friend friends from front full fun
game games garden gave german get gift girl give glass go goes going good google got great green group grow gym
had hair half hand hang happen happy hard has have he head hear heard heart heat hello help her here hey hi high him his history hold holiday home hope hospital hot hotel hour hours house how hundred hungry husband
i i'd i'll i'm i've idea if image important in inbox increase information insert inside install instead internet into invite invoice is isn't it it's italian item its itself
january job join july june just
keep key keyboard kid kids kind kitchen know
language laptop large last late later latest laugh learn leave left less let letter let's library life light like line link list listen little live load location lock log long longer look lost lot loud louder love lower lunch
mac machine made mail main make man manager many map march mark match may maybe me meal mean meeting memory menu merge message messages might milk million mine minus minute minutes miss mode mom monday money month months more morning most mother mouse move movie movies much multiply mum music must mute my myself
name near need network never new news newspaper next nice night nine no none noon normal not note notebook notepad notes nothing notification notifications november now number numbers
object october of off offer office often ok okay old on once one online only open opened option or orange order other our out outlook over own
page pages paint paper paragraph parents park part party password past paste pause pay payment pdf people percent person phone photo photos picture pictures piece pizza place plan play playing please plus point post pound pounds power present presentation press price print printer private problem product profile program project public purchase push put
question quick quickly quiet quieter quit quite
radio rain read reading ready really recent record recording red refresh remember remind reminder remove rename repeat replace reply report reservation restart restaurant results resume return review right ring road room row run running
sad safari said sale same saturday save say says school screen screenshot scroll search second seconds see select sell send sent september set settings seven share she shift shop shopping short should show shut side sign silent simple since sing sister sit site six size sleep slide slow slower small smart so social some someone something son song songs soon sorry sound space spanish speak speaker spell spend split spreadsheet spring stand star start status stay step still stop store story street strong style subject such sum summer sun sunday support sure swap switch system
tab table tabs take taken taking talk talking taxi tea team tell temperature ten test text than thank thanks that that's the their them then there these they thing things think thirteen thirty this those thousand three through thursday ticket tickets till time times title to today together told tomorrow tonight too top total town track train translate trash travel tree trip try tuesday turn tv twelve twenty twice two type
under undo unit until up update upgrade upload upper use used user using
vacation version very video videos view visit voice volume
wait wake walk wall want wants warm was wash watch water way we weather web website wednesday week weekend weeks well went were what what's when where which while white who whole why wife wifi will win wind window windows wine winter wish with without woman won't word words work working world would write wrong
year years yellow yes yesterday yet you your yours youtube zero zoom new york london gmail whatsapp facebook instagram telegram spotify amazon netflix twitter linkedin tiktok word gp`.split(/\s+/));
const list = (text) => String(text || '').toLowerCase().normalize('NFC').replace(/[’`´]/g, "'").match(/[\p{L}\p{M}\p{N}']+/gu) || [];
/** The words that say something about the language: a call says nothing, "Hey Alex" stands before orders in every one. */
const told = (text) => { const rest = called(text); return list(rest == null ? text : rest); };
const share = (text) => { const w = told(text); return w.length ? w.filter((x) => ENGLISH.has(x) || /^\d+$/.test(x)).length / w.length : 0; };
/** Small words of languages that write in letters of their own: src/language.js knows those languages by their letters, but whether the text is made of words it cannot tell. */
const THEIRS = Object.fromEntries(Object.entries({
  ar: 'في من على إلى الى عن مع هذا هذه ذلك ما ماذا كم متى أين اين كيف لماذا هل أنا انا أنت انت هو هي نحن لي لك لا نعم الآن الان افتح أغلق اغلق اكتب أرسل ارسل اتصل شغل ابحث أن ان أنني انني يا لو سمحت من فضلك الساعة اليوم غدا رسالة كل', ru: 'и в на с по к у о за из не что это как где когда кто который какой сколько почему я ты он она мы вы мне мой моя мое моему мою моего открой закрой напиши позвони включи выключи найди покажи скажи отправь поставь сейчас сегодня завтра час время пожалуйста можешь да нет для',
  uk: 'і в на з по до у за не що це як де коли хто який котра скільки чому я ти він вона ми ви мені мій моя моєму мою відкрий закрий напиши подзвони увімкни вимкни знайди покажи скажи надішли зараз сьогодні завтра година будь ласка так ні для', bg: 'и в на с по до за не че това как къде кога кой колко защо аз ти той тя ми моя моят отвори затвори напиши обади пусни спри намери покажи кажи прати сега днес утре час моля да не за се',
  el: 'και το τη την τον η ο οι τα στο στη στην στον σε με για από είναι τι πού που πώς πότε ποιος θα να ότι δεν μου σου μας άνοιξε κλείσε γράψε πάρε βάλε στείλε δείξε πες βρες τώρα σήμερα αύριο ώρα παρακαλώ ένα μια', he: 'את של על עם אל לא כן מה מי איפה מתי איך למה כמה אני אתה את הוא היא לי לך שלי זה זאת פתח סגור כתוב שלח תתקשר תפתח תכתוב תשלח נגן מצא עכשיו היום מחר שעה בבקשה כי',
  hi: 'है हैं हूँ हो था का की के को ने से में पर और या यह वह क्या कब कहाँ कैसे कितने मैं मुझे मेरा मेरी मेरे तुम आप कि नहीं हाँ करो खोलो लिखो भेजो चलाओ बताओ दिखाओ बंद फोन अभी आज कल बजे कृपया दो एक', bn: 'আমি আমার আমাকে তুমি তোমার আপনি এটা এই সেই কি কী কে কেন কখন কোথায় কেমন কয়টা কত এখন আজ আজকে কাল কালকে যে আর এবং না হ্যাঁ করো কর খোলো লেখো বলো দাও পাঠাও চালাও দেখাও বন্ধ ফোন হবে আছে জন্য থেকে একটা একটু করুন দিন বাজে',
}).map(([l, w]) => [l, new Set(w.normalize('NFC').split(' '))]));
/** Without spaces between the words: endings and little words that stand in nearly every sentence. In Japanese all of them in its round letters; what is all in the angular ones are foreign words, and so is Korean without a single ending. */
const INSIDE = { zh: /[的了我你是在给不打开关说几什么吗把请用上下写]/gu, ja: /[\u3041-\u3096\u4e00-\u9fff]/gu, ko: /(?:해|줘|요|야|에|을|를|이야|은|는|게|고|지|다)(?=$|[\s,.!?])/gu, th: /(?:เปิด|ปิด|ให้|ที่|ไป|มา|ฉัน|ผม|คุณ|ไหม|อะไร|กี่|ของ|ใน|และ|ได้|ไม่|นี้)/gu };
/** What an order begins with in languages written like English: one such word is enough, no accent makes it out of an English one, or it means the same. */
const ORDER = new Set(`öffne schreib schreibe ruf rufe spiel spiele mach zeig suche schließ schick stelle erinnere lösche ouvre écris appelle mets joue cherche ferme montre envoie rappelle supprime abre escribe llama pon busca cierra muestra envía envíale recuérdame borra escreve liga toca coloca fecha mostra manda apri scrivi chiama metti cerca chiudi invia ricordami
  schrijf bel speel zoek sluit stuur öppna skriv spela stäng visa sök skicka åbn spil luk åpne spill lukk avaa kirjoita soita sulje etsi näytä lähetä otwórz napisz zadzwoń włącz znajdź zamknij pokaż wyślij otevři napiš zavolej pusť zavři ukaž pošli najdi otvor zatvor pustite aç yaz çal kapat göster gönder nyisd nyiss írd hívd keresd zárd küldd deschide scrie sună pune caută închide trimite buka tulis telepon putar cari tutup kirim mở viết gọi phát tìm đóng gửi`.normalize('NFC').split(/\s+/));
/** How many words of it its own language knows. */
function owns(text, l) { if (INSIDE[l]) return (text.match(INSIDE[l]) || []).length; const set = THEIRS[l]; return set ? list(text).filter((x) => set.has(x)).length : known(text, l); }
/** Is it worth being read once more as English? `home`: the language this person speaks as a rule. */
function strange(text, home = '') {
  const w = told(text); if (!w.length || share(text) >= 0.75 || w.some((x) => ORDER.has(x))) return false; const l = langOf(text, ''); if (!l || l === 'en') return true; const n = owns(w.join(' '), l); // counted without the call
  return !(l === home ? n > 0 || w.length < 3 : n / w.length >= 0.3 || (n > 1 && n / w.length > 0.2));
}
/** How far two readings are apart by their sound: 0 alike, 1 nothing in common. */
const bare = (t) => called(t) || t; // the call is the same in both and says nothing
function unlike(a, b) { const x = sound(bare(a)); const y = sound(bare(b)); return x && y ? apart(x, y) / Math.max(x.length, y.length) : 1; }
/** Which of the two was said: `first` as the model heard it by itself, `second` when it was told that it is English. */
function orEnglish(first, second) {
  if (!second || unlike(first, second) > 0.5) return first; if (called(first) == null && called(second) === '' && unlike(first, second) <= 0.3) return second; // only the name, and now it can be read
  const a = share(first); const b = share(second); return b >= 0.45 && b > a + 0.1 ? second : first;
}
module.exports = { strange, orEnglish, share, unlike, ENGLISH };
