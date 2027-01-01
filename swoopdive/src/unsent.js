'use strict';
/**
 * What was written in a job and has not gone out. The hands tell of it: a text was written, something was pressed after it, and whether the text still stands in its field. With that
 *   - nobody is told "it is posted" when nothing was pressed: the AI hears it once, and what it says after that is put right,
 *   - a bare "yes" after an answer that left a text open means this text, also when the answer was no question,
 *   - a draft stays one when the next order only adds to it.
 * It is kept in memory only, and never written down.
 */
const sending = require('./sending');

const re = (list, flags = 'iu') => new RegExp(list.normalize('NFC'), flags);
/** "It has gone out", as it is said when it is over. */
const OUT = re(String.raw`(?<![\p{L}\p{M}\p{N}])(?:sent|posted|published|submitted|tweeted|delivered|shared|(?:gone|went|going) out|on its way|gesendet|abgesendet|versendet|versandt|geschickt|abgeschickt|verschickt|gepostet|veröffentlicht|eingereicht|übermittelt|rausgegangen|envoyée?s?|publiée?s?|postée?s?|soumise?s?|transmise?s?|(?:env[ií]|public|poste?|mand)ad[oa]s?|(?:inv[ií]|pubblic|mand|post)at[oaie]|spedit[oaie]|verzonden|verstuurd|gestuurd|geplaatst|gepubliceerd|gepost|ingediend|wysłan\p{L}*|wysłał\p{L}*|opublikowa[nł]\p{L}*|отправ(?:лен|ил)\p{L}*|послан\p{L}*|опубликова[нл]\p{L}*|размещ[её]н\p{L}*|выложен\p{L}*|надісла[нв]\p{L}*|відправ(?:лен|ив|ил)\p{L}*|опубл[іи]кова[нв]\p{L}*|gönder(?:ildi|dim|ilmiştir)|yay[ıi][nm]la(?:ndı|dım)|paylaş(?:ıldı|tım)|skicka(?:t|ts|d|de)|publicera(?:t|ts|d|de)|posta(?:t|ts|d)|sendt|afsendt|offentliggjort|publisert|lagt ut|slået op|postet|lähete(?:tty|tään)|lähetin|julkais(?:tu|in)|odesl[aá][nl]\p{L}*|posl[aá][nl]\p{L}*|zveřejn\p{L}*|publikován\p{L}*|trimis[ăe]?|publicat[ăe]?|postat[ăe]?|elküld(?:ve|tem|ték)|közzét(?:éve|ettem)|terkirim|dikirim|diposting|dipublikasikan|diterbitkan|đã (?:được )?(?:gửi|đăng|xuất bản)|\p{L}{1,3}metumwa|\p{L}{1,3}mechapishwa|nimetuma|nimechapisha|naipadala|ipinadala|na-?i?-?post|nailathala|στάλθηκ\p{L}*|εστάλη\p{L}*|σταλεί|έστειλα|δημοσιεύ[τθ]ηκ\p{L}*|αναρτήθηκ\p{L}*|נשלח\p{L}*|פורסמ\p{L}*|פורסם|שלחתי|(?:تم|تمت) (?:ال)?(?:إرسال|ارسال|نشر)\p{L}*|أرسلت|نشرت|(?:ارسال|فرستاده|منتشر|پست) شد|فرستادم|بھیج (?:دیا|دی|دیے)|(?:پوسٹ|شائع) (?:کر|ہو) (?:دی|دیا|گئی|گیا))(?![\p{L}\p{M}\p{N}])|भेज\s?(?:दिया|दी|दिए)|भेजा (?:गया|जा चुका)|भेजी गई|(?:पोस्ट|प्रकाशित) (?:कर दी|कर दिया|हो गई|हो गया|की गई|किया गया)|পাঠানো হয়েছে|পাঠিয়ে (?:দিয়েছি|দেওয়া)|পাঠিয়েছি|(?:পোস্ট|প্রকাশ) (?:করা হয়েছে|হয়েছে|করেছি|করে দিয়েছি|হয়ে গেছে)|প্রকাশিত হয়েছে|அனுப்ப(?:ப்பட்டது|ிவிட்டேன்)|அனுப்பிவிட்டேன்|(?:வெளியிட|பதிவிட)ப்பட்டது|పంప(?:బడింది|ించాను|ాను)|ప్రచురించ(?:బడింది|ాను)|పోస్ట్ చే(?:యబడింది|శాను)|ಕಳುಹಿಸ(?:ಲಾಗಿದೆ|ಿದ್ದೇನೆ)|ಪ್ರಕಟಿಸಲಾಗಿದೆ|ಪೋಸ್ಟ್ ಮಾಡ(?:ಲಾಗಿದೆ|ಿದ್ದೇನೆ)|അയച്ചു|പ്രസിദ്ധീകരിച്ചു|പോസ്റ്റ് ചെയ്തു|મોકલ(?:ી દી|ાઈ ગ|વામાં આવ)|પોસ્ટ (?:કરી દી|થઈ ગ)|પ્રકાશિત થ|ਭੇਜ(?: ਦਿੱਤ|ਿਆ ਗਿਆ)|ਪੋਸਟ (?:ਕਰ ਦਿੱਤ|ਹੋ ਗ)|ส่ง(?:ไป)?(?:แล้ว|เรียบร้อย)|(?:โพสต์|เผยแพร่)(?:แล้ว|เรียบร้อย)|送信(?:しました|されました|済み|完了)|送りました|(?:投稿|公開)(?:しました|されました|済み)|보냈|(?:전송|게시|발행)(?:했|하였|되었|됐|완료)|올렸|已(?:经|經)?(?:发送|发出|发布|发表|提交|寄出|發送|發出|發佈|發布|送出)|(?:发送|发布|提交|發送|發佈|發布)(?:成功|完成|了)|发出去了|發出去了`);
/** "Your post is up", "it is live", "it shows on the feed". */
const UP = /(?<!\p{L})(?:is|are|was|went|goes|gone|it['’]s|['’]s)\s+(?:(?:now|already|all)\s+)*(?:up|live|online|out)(?!\p{L})(?!\s+(?:to|for|of|next|against)(?!\p{L}))|(?<!\p{L})(?:shows?|appears?|showing|visible|is|stands?)\s+(?:(?:now|up|there|at the top)\s+)*(?:in|on)\s+(?:the|your|their)\s+(?:\p{L}+\s+){0,2}(?:feed|timeline|wall|profile)(?!\p{L})/iu;
const SAVED = re(String.raw`(?<![\p{L}\p{M}\p{N}])(?:saved|gespeichert|enregistrée?s?|sauvegardée?s?|guardad[oa]s?|salv[oa]s?|salvat[oaieă]?|opgeslagen|bewaard|zapisan\p{L}*|сохран[её]н\p{L}*|збережен\p{L}*|kaydedildi|kaydettim|sparat|sparad|gemt|lagret|tallennettu|uložen\p{L}*|elmentve|elmentettem|tersimpan|disimpan|đã lưu|imehifadhiwa|nai-save|αποθηκεύτηκ\p{L}*|נשמר\p{L}*|(?:تم|تمت) حفظ\p{L}*|ذخیره شد|محفوظ (?:کر|ہو))(?![\p{L}\p{M}\p{N}])|(?:सहेज|सेव) (?:लिया|कर|हो|दिया)|(?:সংরক্ষণ|সেভ) (?:করা|হয়ে|করে)|保存(?:しました|されました|済み|完了|成功|了)|저장(?:했|하였|되었|됐)|已(?:经|經)?(?:保存|储存|儲存)|บันทึกแล้ว`);
/** What turns it round, or speaks of a later time: "not sent", "ready to be sent", "once it is posted". */
const NOT = re(String.raw`(?<![\p{L}\p{M}])(?:not|no(?! (?:seu|sua|feed|perfil|grupo|site|facebook|instagram|linkedin|twitter|x)(?!\p{L}))|never|nothing|none|neither|nor|cannot|yet to|without|before|until|till|once|when|if|unless|ready to|to be|(?:can|could|will|would|shall|should|must|may|might|gets?) (?:\p{L}+ )?be|needs?|waits?|waiting|nicht|nichts|ohne|nie|kein\p{L}*|sobald|bevor|wenn|ne|n['’]|pas|jamais|rien|sans|avant|quand|ni|nada|nunca|sin|antes|cuando|não|nem|sem|quando|non|niente|senza|prima|niet|niets|nog|zonder|geen|nie|nic|jeszcze|bez|не|ничего|ещ[её]|пока|без|ще|поки|нічого|değil|henüz|inte|inget|ikke|ikkje|ej|intet|ei|eivät|mitään|ne[bn]\p{L}*|ještě|nu (?:a|am|au|ai|este|e|sunt)|nimic|încă|nem|semmi|még|belum|tidak|chưa|không|haija|bado|hindi|δεν|όχι|ακόμα|τίποτα|לא|טרם|עדיין|لم|لا|ليس|غير|لن|نشد|نشده|نہیں|نہ|नहीं|न|मत)(?![\p{L}\p{M}])|n['’]t(?!\p{L})|(?:হয়নি|হয় নি|নি|না|নেই)(?![\p{L}\p{M}])|இல்லை|లేదు|ಇಲ್ಲ|ല്ല|નથી|ਨਹੀਂ|ไม่|ยัง|ません|まだ|未|ない|않|안 |못|아직|没|沒|不|尚`);
const QUOTED = /[“„«"「『][^“”„«»"「」『』]*[”“»"」』]|(?<!\p{L})‘[^‘]*?’(?!\p{L})/gu;
const PART = /[.;:!?\n,()–—。；：！？，、।…]+|(?<!\p{L})(?:but|so|and|because|aber|und|mais|et|pero|y|mas|e|ma|maar|en|ale|но|и|а|але)(?!\p{L})/iu;
/** What somebody else did is told in the same words: "Ana sent a photo", "Ben hat die Datei geschickt", "Léa a envoyé une photo". */
const DID = re(String.raw`(?<!\p{L})(?:sent|posted|published|submitted|tweeted|delivered|shared)(?!\p{L})`); const PASSIVE = re(String.raw`(?:^\W*|(?<!\p{L})(?:is|are|was|were|been|being|get|gets|got|it['’]s|that['’]s|now|already|successfully|i|we|i['’]ve|we['’]ve|(?:i|we) have)\s+(?:\p{L}+ly\s+|just\s+|now\s+|already\s+|all\s+|also\s+)*|^\W*(?:(?:the|your|my)\s+)?(?:message|e-?mail|post|reply|answer|comment|tweet|invitation|form|application|letter|text)s?\s+)(?:sent|posted|published|submitted|tweeted|delivered|shared)(?!\p{L})`);
const THEIRS = re(String.raw`(?<!\p{L})(?:hat|haben|hatte|hatten|ha|han|hanno|heeft|hebben|ont)(?!\p{L})|(?<!\p{L})a\s+(?:\p{L}+\s+)?(?:envoyé|publié|posté|soumis|transmis)`); const MINE = re(String.raw`(?<!\p{L})(?:ich|wir|ik|wij|sido|été|stat[oaie]|worden|se)(?!\p{L})`);
const others = (part) => (DID.test(part) && !PASSIVE.test(part)) || (THEIRS.test(part) && !MINE.test(part));
/** Does this sentence say that something has gone out ('sent') or was saved ('saved')? What stands in quotes is the text itself, and a question says nothing. */
function claims(say) {
  const t = String(say || '').normalize('NFC').replace(QUOTED, ' … '); let saved = false; let turned = false;
  for (const line of t.split(/(?<=[.!?。！？؟।\n])/u)) {
    if (/[?？؟]\s*$/.test(line)) continue;
    for (const part of line.split(PART)) {
      if (!/[\p{L}]/u.test(part)) continue; const out = (OUT.test(part) && !others(part)) || UP.test(part); const not = NOT.test(part); const bare = !/(?<!\p{L})(?:is|are|was|were|has|have|been|it|['’]s)(?!\p{L})/iu.test(part);
      if (out && !not && !(turned && bare)) return 'sent'; if (!out && !not && SAVED.test(part)) saved = true; turned = not;
    }
    turned = false;
  }
  return saved ? 'saved' : '';
}

/** The message without the sentences that claim it; what stands in quotes is not taken apart. */
function without(message) { const kept = []; const t = String(message || '').replace(QUOTED, (q) => `\u0001${kept.push(q) - 1}\u0002`); return t.split(/(?<=[.!?。！？।])\s+|\n+/u).map((x) => x.replace(/\u0001(\d+)\u0002/g, (_, i) => kept[i]).trim()).filter((x) => x && !claims(x)).join(' '); }

const flat = (t) => String(t || '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().slice(0, 900);
/** The longer texts that a message quotes as they stand somewhere; not those it says are missing. What is cut with "…" counts by its pieces. */
function quotes(say) {
  const kept = []; const t = String(say || '').normalize('NFC').replace(QUOTED, (q) => ` \u0001${kept.push(q) - 1}\u0002 `);
  return t.split(PART).filter((p) => !NOT.test(p)).flatMap((p) => [...p.matchAll(/\u0001(\d+)\u0002/g)]).flatMap((m) => kept[m[1]].split(/…|\.{3}/)).map(flat).filter((q) => q.length >= 12);
}
/** How many letters two texts have in common, in pieces of eight and more that stand in the same order. */
function common(a, b) {
  if (a.length < 8 || b.length < 8) return 0; let best = 0; let ai = 0; let bi = 0; let row = new Uint16Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) { const next = new Uint16Array(b.length + 1); for (let j = 1; j <= b.length; j++) if (a[i - 1] === b[j - 1]) { next[j] = row[j - 1] + 1; if (next[j] > best) { best = next[j]; ai = i; bi = j; } } row = next; }
  return best < 8 ? 0 : best + common(a.slice(0, ai - best), b.slice(0, bi - best)) + common(a.slice(ai), b.slice(bi));
}
/** The same text, with something added to it, changed in it or taken out of it? */
function alike(a, b) { const x = flat(a); const y = flat(b); if (!x || !y) return false; if (x === y) return true; const [s, l] = x.length <= y.length ? [x, y] : [y, x]; if (s.length < 12) return false; return l.includes(s) || common(s, l) >= Math.max(12, s.length * 0.6); }
/** Does this text, written just now, stand in that field? */
const holds = (field, text) => { const f = flat(field); const t = flat(text); return !!f && !!t && (f === t || (t.length >= 4 && f.includes(t)) || (f.length >= 12 && t.includes(f)) || alike(f, t)); };

const HOW = ' If the user wants it out, do it now, once, and look that it went through. If not, or if it cannot be done, leave it as it is and end the job with the truth: that it is not sent yet.';
const TELLS = {
  written: `Not the end yet: you say that it has gone out, but after the text was written nothing was pressed that could send or post it, so it has not.${HOW}`,
  open: `Not the end yet: you say that it has gone out, but nothing was pressed in this job that could send or post it.${HOW}`,
  yes: 'Not the end yet: the user\u2019s words are their yes to what was left open, and nothing has been pressed in this job. Do it now, once, without asking again, and look that it went through. If it cannot be done, end the job with the truth: that it is not sent yet, and why.',
  stands: 'Not the end yet: you say that it has gone out, but its text still stands in the field where it was written. See whether it really went through. If it did, end the job with words on the screen that show it; if not, do what is missing, or end the job with the truth: that it is not sent yet.',
  unwritten: 'Not the end yet: you quote a text as if it stood there, but nothing was written in this job, and the field holds only what stood there before. Do now what the user asked for, and look that it is there. If it cannot be done, end the job with the truth: that nothing was changed, and why.',
  nothing: 'Not the end yet: you say that it is done, but nothing was done on the screen in this job. Do it now. If it was so before already, end the job with words on the screen that show it, and say so.',
};
const TRUTH = { failed: 'It is not sent: nothing was pressed in this job that could send it. The text is still open.', draft: 'The text is written and still open. It is not sent yet.', unwritten: 'Nothing was written in this job: the text that was left open stands there as it was. It is not sent yet.' };

/**
 * The state of the jobs of one host, one job after the other. `looks`, set by the hands while they work, reads the front window: { at: which window, fields: the texts in its fields, names: what can be
 * pressed there, button: is there one that can let a text go ("Share" too), sends: is there one that says it sends, or is it a chat, hand: has the user used mouse or keyboard since }; null when it cannot be read. `looks(true)` waits a moment and reads it again.
 */
function createUnsent() {
  const fresh = () => ({ order: '', said: () => [], own: [], at: '', carry: [], draft: false, open: false, yes: false, pressed: false, sure: false, out: false, outBefore: false, acted: false, held: false, view: null, button: null, sends: false, told: false, verdict: '', looks: null });
  let s = fresh();
  const known = () => [...s.own, ...(s.open ? s.carry : [])]; const words = () => [s.order, ...(s.said() || [])].filter(Boolean); const wish = () => sending.standing(words());
  const look = async (again = false) => { if (s.looks && (again || !s.view)) { try { s.view = (await s.looks(again)) || s.view; } catch (_) {} } if (s.view && s.view.button != null) { s.button = s.view.button; s.sends = !!s.view.sends; } return s.view; };
  /** Does one of these texts stand in a field of the window? null: this window does not tell. */
  const standsIn = (v, list) => (!v || !list.length ? null : (v.fields || []).some((f) => list.some((t) => holds(f, t))) ? true : !(v.fields || []).length || (s.at && v.at && v.at !== s.at) ? null : false);
  return {
    /** A new job. `before`: what the job before left ({ texts, draft, open, out }, see `left`); `yes`: the user's words are their yes to it. */
    begin({ order = '', said = () => [], before = null, yes = false } = {}) { const b = before || {}; s = { ...fresh(), looks: s.looks, order: String(order), said, carry: (b.texts || []).slice(-6), draft: !!b.draft, open: !!b.open, at: b.at || '', button: b.button == null ? null : b.button, sends: !!b.sends, outBefore: !!b.out, yes: !!yes && !!b.open }; },
    wrote(text, at = '') { const t = String(text || '').trim(); if (!t) return; s.own.push(t); if (s.own.length > 6) s.own.shift(); s.at = at; s.pressed = s.sure = false; s.acted = true; s.view = null; },
    /** Something was pressed that could let it go out. `sure`: its name says so. */
    pressed(sure = false) { s.pressed = s.acted = true; if (sure) s.sure = s.out = true; s.view = null; },
    acted() { s.acted = true; s.view = null; },
    /** A press was held back, because the text is a draft or waits for the user's yes. */
    held() { s.held = true; },
    set looks(f) { s.looks = f; }, get looks() { return s.looks; },
    /** Did a job before this one leave a draft open? Asked before anything is read for it. */
    drafts: () => s.draft && s.carry.length > 0,
    /** Is this text one of a job before, which the user wanted to keep back, with something added to it or changed in it? An order that writes a new one, or that says all of its words itself, is none. */
    drafted(text) { if (!s.draft || !s.carry.length || !text) return false; const t = flat(text); return !words().some((w) => sending.anew(w) || (t.length >= 12 && flat(w).includes(t))) && s.carry.some((x) => alike(x, text)); },
    /** Before a job ends with this sentence: '' when it may, or what the AI is told instead. Once in a job, and never about a question. `proof`: the words on the screen that it gives for it. `filed`: the order names a file, and the hands look themselves whether it is there. */
    async doubt(say, proof = '', filed = false) {
      s.verdict = ''; if (sending.asks(sending.unquoted(say))) return ''; const what = claims(say); const yes = s.yes && !s.pressed; if (!what && !yes) { // it tells of a change to the text that was left open, and has done nothing at all
        if (s.acted || !s.open || !s.carry.length || sending.wonders(s.order)) return ''; const said1 = quotes(say); if (!said1.length) return ''; const asked = flat(words().join(' ')); const v1 = await look(); if (standsIn(v1, s.carry) !== true) return '';
        const gone = said1.filter((q) => !v1.fields.some((f) => flat(f).includes(q))); const theirs = gone.some((q) => asked.includes(q)); if (!theirs && !gone.some((q) => s.carry.some((c) => alike(c, q)))) return '';
        if (!s.told) { s.told = true; return TELLS.unwritten; } if (theirs) s.verdict = 'unwritten'; return '';
      }
      if (s.sure) return '';
      const list = known(); const goes = yes || wish() === 'goes'; if (what === 'saved' && !yes && (s.acted || filed)) return ''; // many programs save by themselves
      if (!s.own.length && !yes && sending.wonders(s.order)) return ''; // what others sent, or whether something is out
      // Nothing was written: then only an order to send, or a job in which nothing was done at all, can be told wrong.
      if (!list.length && (s.pressed || s.outBefore || (!goes && (s.acted || sending.lauds(s.order))))) return '';
      let v = await look(); let stands = standsIn(v, list); for (let i = 0; i < 4 && s.pressed && stands === true; i++) { v = await look(true); stands = standsIn(v, list); } // it takes a moment until it has gone
      const p = flat(proof); const shown = !!p && !list.some((t) => flat(t).includes(p) || p.includes(flat(t))) && !(v && (v.names || []).some((n) => flat(n) === p)); const hand = s.pressed || !!(v && v.hand);
      if (stands !== true ? hand || shown : hand && shown) return ''; if (list.length && !goes && s.button === false) return ''; // a letter, a note: nothing there sends, and those are only its words
      const why = hand ? 'stands' : yes ? 'yes' : s.own.length ? 'written' : list.length || goes ? 'open' : 'nothing'; if (!s.told) { s.told = true; return TELLS[why]; }
      s.verdict = why === 'stands' ? 'stands' : list.length && stands !== false ? 'sure' : 'note'; return '';
    },
    /** What the user hears when it says so all the same: { status, message }, or null when nothing has to be put right. */
    truth(message) {
      if (s.verdict === 'unwritten') return { status: 'failed', message: TRUTH.unwritten };
      if (!s.verdict || sending.asks(sending.unquoted(message)) || !claims(message)) return null; const text = String(message || '').trim();
      if (s.verdict === 'sure') { const kept = !s.yes && (wish() === 'stays' || (s.draft && wish() !== 'goes')); return { status: kept ? 'done' : 'failed', message: [without(text), kept ? TRUTH.draft : TRUTH.failed].filter(Boolean).join(' ') }; }
      return { status: 'done', message: `${text} (${s.verdict === 'stands' ? 'Its text still stands in the field, so have a look yourself.' : `Nothing was ${claims(message) === 'saved' ? 'done on the screen in this job' : 'pressed in this job that could send it'}, so have a look yourself.`})` };
    },
    /** The hands end: what they saw last is what is known. */
    async over() { if (known().length) await look(); s.looks = null; },
    /** At the end of a job, for the next one. `waits`: this job itself left a text open that is there to be sent, so a bare yes means that; a note beside a "Share" button is not. `owed`: the yes was there, and it has not been done. */
    async left() {
      const list = known(); if (!list.length) return { texts: s.out ? [] : s.carry, draft: !s.out && s.draft, open: false, waits: false, out: s.out || (!s.acted && s.outBefore), at: s.at, button: s.button };
      const stands = standsIn(await look(), list); const open = !s.sure && (stands === true || (stands === null && !s.pressed));
      return open ? { texts: [...s.carry, ...s.own].slice(-6), draft: s.draft || wish() === 'stays', open, waits: s.held || s.yes || s.verdict === 'sure' || (s.own.length > 0 && s.button !== false && (s.sends || s.draft || wish() !== '')), owed: s.verdict === 'sure', out: false, at: s.at, button: s.button, sends: s.sends } : { texts: [], draft: false, open, waits: false, out: s.pressed, at: '', button: null };
    },
  };
}
/** What a step that was done tells, for a host that hears of the steps only. */
function noteIn(un, s) {
  if (!s) return; if (s.action === 'type') { if (s.password || s.given) { un.acted(); return; } const t = String(s.text || ''); if (/\s\S+\s/.test(t.trim()) || t.trim().length >= 20) un.wrote(t.slice(0, 300)); else un.acted(); if (/\n\s*$/.test(t)) un.pressed(); return; }
  if (['click', 'drag', 'react', 'yours'].includes(s.action) || (s.action === 'key' && /(?:return|enter)$|^(?:cmd|ctrl|primary).*\+/i.test(String(s.combo || '')))) un.pressed(); else if (!['look', 'wait', 'say', 'point'].includes(s.action)) un.acted();
}
module.exports = { createUnsent, noteIn, claims, alike, holds };
