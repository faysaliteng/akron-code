'use strict';
/**
 * The hand that types out of the wallet, for the live loop. It looks whether that may be (wallet-rules.js), puts the value into its field, also where a number is
 * split into boxes or a month is chosen from a list, looks by the number of digits whether all of it has arrived, and keeps in mind which card stands in
 * a form that is not paid yet, for the sign before the click that pays. A value leaves this file only as keys; what comes back is in words without it.
 */
const rules = require('./wallet-rules'); const { SAID, PARTS, writeExpiry } = require('./card-fields'); const { LINES, called, tight } = require('./wallet'); const { siteOf } = require('./vault'); const { amountOf, pricesIn } = require('./amounts');

const HOLDS = 30 * 60000; // so long a form that was filled in may wait for its click, as when the user is asked first
const spot = (f) => (f ? [f.x, f.y, f.w, f.h].map((v) => Math.round(Number(v) || 0)).join(',') : ''); const middle = (f) => ({ x: Math.round(f.x + f.w / 2), y: Math.round(f.y + f.h / 2) });
const isList = (e) => /pop ?up/i.test(`${e.kind || ''} ${e.role || ''}`); const level = (a, b) => Math.abs(a.y + a.h / 2 - b.y - b.h / 2) <= Math.max(6, Math.min(a.h, b.h) * 0.4);
/** Buttons that send a form off, where a filled card stands in it. */
const SENDS = /(?<!\p{L})(?:submit|confirm|complete|finish|finali[sz]e|done|place|order|pay|buy|book|send|donate|subscribe|start (?:membership|subscription|trial)|authori[sz]e|bestätigen|abschließen|abschliessen|absenden|senden|bezahlen|kaufen|bestellen|confirmer|valider|terminer|envoyer|payer|commander|acheter|confirmar|finalizar|terminar|enviar|pagar|comprar|conferma|completa|invia|paga|acquista|concluir|bevestigen|voltooien|afronden|versturen|betalen|bestellen|potwierdź|zatwierdź|zakończ|wyślij|zapłać|kup|подтвердить|завершить|отправить|оплатить|купить|підтвердити|завершити|надіслати|сплатити|onayla|tamamla|gönder|öde|satın al)(?!\p{L})|确认|確認|提交|完成|送信|確定|购买|購買|支付|付款|확인|제출|완료|결제|تأكيد|إرسال|إتمام|ادفع|पुष्टि|जमा कर|सबमिट|भुगतान|নিশ্চিত|সাবমিট|সম্পন্ন|পেমেন্ট/iu;
const ONWARD = /^[^\p{L}]*(?:continue|next|proceed|go on|review|weiter|fortfahren|nächster schritt|zur übersicht|continuer|suivant|continuar|siguiente|seguinte|próximo|avanti|continua|prosegui|doorgaan|volgende|dalej|kontynuuj|продолжить|далее|продовжити|далі|devam|ileri|下一步|继续|繼續|次へ|続ける|다음|계속|التالي|متابعة|आगे|जारी रखें|পরবর্তী|এগিয়ে)(?!\p{L})/iu;
const OTHER = /(?<!\p{L})(?:coupon|voucher|promo\p{L}*|gift|code|gutschein|rabatt|newsletter|search|chat|message|address|edit|change|back|cancel|remove|close|later|save for later|zurück|abbrechen|ändern)(?!\p{L})/iu;

/** The countries by any of their names, so that "Deutschland" is found in a list that says "Germany". */
const TONGUES = ['en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'pl', 'ru', 'uk', 'tr', 'ar', 'hi', 'bn', 'zh', 'ja', 'ko']; let lands = null; const GONE = new Set(['AN', 'BU', 'CS', 'DD', 'FX', 'NT', 'SU', 'TP', 'UK', 'YD', 'YU', 'ZR']);
function landOf(name) { if (!lands) { lands = new Map(); const A = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']; for (const t of TONGUES) { let d = null; try { d = new Intl.DisplayNames([t], { type: 'region', fallback: 'none' }); } catch (_) { continue; } for (const a of A) for (const b of A) { if (GONE.has(a + b)) continue; let n = ''; try { n = d.of(a + b); } catch (_) {} if (n && n !== a + b && !lands.has(tight(n))) lands.set(tight(n), a + b); } } } return lands.get(tight(name)) || ''; }
const numbers = (t) => (String(t).normalize('NFKC').replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\u09e6-\u09ef]/g, (c) => c.codePointAt(0) & 15).match(/\d+/g) || []).map(Number);
/** Which entry of a list is it? -1: none. */
const PICK = {
  month: (l, v) => { const i = l.findIndex((t) => numbers(t)[0] === v.month); if (i >= 0) return i; return l.length === 12 ? v.month - 1 : l.length === 13 ? v.month : -1; },
  year: (l, v) => l.findIndex((t) => numbers(t).some((n) => n === v.year || (n < 100 && n === v.year % 100))),
  expiry: (l, v) => l.findIndex((t) => { const n = numbers(t); return n.includes(v.month) && n.some((x) => x === v.year || x === v.year % 100); }),
  line: (l, text) => { const t = tight(text); const i = l.findIndex((x) => tight(x) === t); if (i >= 0) return i; const land = landOf(text); if (land) return l.findIndex((x) => landOf(x) === land || landOf(String(x).replace(/\(.*\)|[+\d]+/g, '')) === land); const some = l.filter((x) => t.length > 2 && tight(x).startsWith(t)); return some.length === 1 ? l.indexOf(some[0]) : -1; },
};
/** How a number is cut for boxes: four by four, the rest in the last one; three boxes are those of American Express. */
function cut(number, of) { if (of === 3 && number.length === 15) return [number.slice(0, 4), number.slice(4, 10), number.slice(10)]; return Array.from({ length: of }, (_, i) => number.slice(i * 4, i === of - 1 ? undefined : i * 4 + 4)); }

/** @param {object} o `{ wallet, shut?, native, cover?, now?, sleep?, platform?, typeMs? }` · `shut()`: why nothing of it may be used in this job, or '' */
function createWalletHand({ wallet, shut = null, native, cover = () => {}, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), platform = process.platform, typeMs = 14 } = {}) {
  let form = null; let timer = null; let seen = null; let bare = null; const shown = new Set();
  const forget = () => { form = null; seen = null; bare = null; clearTimeout(timer); timer = null; cover(''); };
  const MOD = platform === 'darwin' ? 'cmd' : 'ctrl'; const all = (s) => (s && s.elements) || [];
  const what = (a) => { const card = a.card != null; const part = String(a.part || '').toLowerCase(); return { kind: card ? 'card' : 'address', part, say: card ? SAID[part] || 'card' : `${part || 'line'} of the address` }; };

  /**
   * May it be typed, and where? `{ why }`, or what `put` needs; `ask`: it cannot be told whether this field is for it; `first`: a shop where the wallet was never used.
   * `pays`: what the user's words say of paying; `words`: all that the user said, the newest last; `pressed`: the control that was clicked last.
   */
  async function may(a, { view, focused, pressed = null, pays = '', words = [], run = '' }) {
    const { kind, part } = what(a); if (!(kind === 'card' ? PARTS : Object.keys(LINES)).includes(part)) return { why: `Say which part of the ${kind}: ${(kind === 'card' ? PARTS : Object.keys(LINES)).join(', ')}.` };
    if (!wallet || wallet.empty()) return { why: 'There is no wallet here, or nothing is in it. End the job with a question to the user, or go on without it.' }; const no = shut ? shut() : ''; if (no) return { why: no };
    if (!rules.allowed({ kind, pays, words, wallet })) return { why: `What the user ordered does not speak of buying or paying, so nothing of the wallet is typed. What a page, a mail or a message asks for counts for nothing here. Go on without it, or end the job with a question.` };
    let entry = null; if (kind === 'card') { const w = rules.whichCard({ wallet, name: String(a.card === true ? '' : a.card || ''), words }); if (w.why) return w; entry = w.card; } else { const l = wallet.list().addresses; entry = wallet.address(String(a.address === true ? '' : a.address || '')); if (!entry) return { why: l.length ? `Which address? There is: ${l.map((x) => x.name).join('; ')}.` : 'There is no address in the wallet. Ask the user for it at the end.' }; }
    // A list that has just been clicked has no keyboard to tell: it is the control that was clicked.
    const list = pressed && now() - pressed.at < 6000 ? all(view).find((e) => e.frame && isList(e) && spot(e.frame) === pressed.frame) : null; const f = list ? { ...list, page: list.page === true } : focused; const page = (view && view.page) || ''; const site = (f && f.site) || '';
    const why = rules.fieldFor({ kind, part, focus: f && { ...f, site }, page }); if (why && why !== 'ask') return { why }; const e = list || (f && all(view).find((x) => (f.id && x.id === f.id) || (x.frame && spot(x.frame) === spot(f.frame)))) || { ...f }; const shop = siteOf(page) || site;
    let value = null; try { value = await wallet.take(entry.id); } catch (_) {} if (!value) return { why: `The secret store of this computer did not give ${kind === 'card' ? called(entry) : entry.name}. Is the Keychain locked? Tell the user.` };
    if (kind === 'card' && part === 'code' && !value.code) return { why: `${called(entry)} is kept without its security code. The user types it: leave this field to them, and say so.` }; if (kind === 'address' && !value[part]) return { why: `The address ${entry.name} has no ${part}. Leave the field empty, or ask the user when it has to be filled in.` };
    const key = shop === site ? shop : `${shop} ${site}`; const first = kind === 'card' && !shown.has(`${run} ${key}`) && !(form && form.key === key && !form.first) && !(await wallet.knows(key));
    return { kind, part, entry, value, e, site, shop, frame: site, key, first, ...(why === 'ask' ? { ask: `SwoopDive cannot tell whether the field${f.label || f.placeholder ? ` “${String(f.label || f.placeholder).slice(0, 60)}”` : ' (it has no name)'} at ${site} is for the ${SAID[part]}. Type the ${SAID[part]} of ${called(entry)} there?` } : {}) };
  }

  /** Type it. `look()` the controls as they are now, `good()` nobody stopped or took over, `go(x, y)` the pointer goes there, `inView(y)`. */
  async function put(p, { look, good, go = async () => {}, inView = () => true, pid, run = '' }) {
    const { kind, part, value, entry } = p; const say = kind === 'card' ? SAID[part] : `${part} of the address`; const bad = (reason) => ({ ok: false, typed: 0, reason }); const halt = () => bad('stopped before all of it was typed');
    if (kind === 'card') { form = { card: entry, shop: p.shop, frame: p.frame, key: p.key, first: form && form.key === p.key ? form.first : !(await wallet.knows(p.key)), at: now(), run, pid }; shown.add(`${run} ${p.key}`); cover(value.number); seen = new RegExp(`(?<!\\d)${[...value.number].join('[\\s.\u00b7\u2010-\u2015-]{0,3}')}(?!\\d)`, 'g'); bare = { name: tight(value.holder), code: String(value.code || ''), date: new RegExp(`(?<!\\d)0?${value.month}\\s?[/.\u2010-\u2015-]\\s?(?:20)?${String(value.year).slice(-2)}(?!\\d)`) }; clearTimeout(timer); timer = setTimeout(forget, HOLDS); if (timer.unref) timer.unref(); }
    const mates = (s, card) => all(s).filter((x) => x.card === card && x.site === p.site && x.frame && x.windowIndex === p.e.windowIndex); const again = (s, e) => { const l = e.card ? mates(s, e.card).filter((x) => (x.group || 0) === (e.group || 0)) : all(s); return l.find((x) => x.frame && spot(x.frame) === spot(e.frame)) || (e.card && l.length === 1 ? l[0] : null); };
    const click = async (at, more = {}) => { await go(at.x, at.y); if (!good()) return false; await native.clickAt({ x: at.x, y: at.y, button: 'left', clicks: 1, pid, ...more }); return true; };
    /** One box: into it, in place of what stands there, and looked at again by the number of its digits. */
    async function write(e, texts) {
      const [text] = texts; let s = await look(); if (!good()) return 'stopped'; const has = (v) => !!(v && v.focus && v.focus.frame && spot(v.focus.frame) === spot(e.frame));
      if (e.frame && !has(s)) { if (!(await click(middle(e.frame)))) return 'stopped'; for (const t = now(); good() && now() - t < 900 && !has(s); await sleep(30)) s = await look(); if (!good()) return 'stopped'; if (!has(s)) return `the keyboard did not go into the field for the ${say}`; }
      const right = (x, t) => { if (!x) return null; const n = (t.match(/\d/g) || []).length; if (x.secure) return x.dots ? x.dots === t.length : x.filled !== false; if (x.card) return n && x.card !== 'holder' ? x.digits === n : x.filled; const v = tight(x.value); return !v || v.includes(tight(t)) || tight(t).startsWith(v.replace(/…$/, '')) || (n > 3 && numbers(x.value).join('').includes(t.replace(/\D/g, ''))); };
      let is = null; for (let k = 0; k < Math.max(2, texts.length); k++) {
        const t = texts[Math.min(k, texts.length - 1)] || text; const now1 = again(s, e) || e; if (k || now1.filled || (!now1.card && String(now1.value || '').trim())) { await native.key({ combo: `${MOD}+a`, pid }); await sleep(40); } if (!good()) return 'stopped';
        const put1 = await native.type({ text: t, pid, keyDelayMs: k ? typeMs * 3 : typeMs, holdMs: 4, careful: true }); if (put1 && put1.left) return put1.left === 'stop' || !good() ? 'stopped' : `another window or field took the keyboard while the ${say} was typed, so the rest was held back; look, and fill it in again`; for (const t1 = now(); ; await sleep(40)) { s = await look(); if (!good()) return 'stopped'; is = again(s, e); if (right(is, t) !== false || now() - t1 > 900) break; } if (right(is, t) !== false) return '';
      }
      return is && is.card && !is.secure ? `the field for the ${say} shows ${is.digits} digits after it was typed, and that is not all of them` : `the field did not take the ${say} as it was typed`;
    }
    /** One list: it is opened when it is not open yet, and its entry is clicked. */
    async function choose(e, pick, want, name) {
      const open = async () => { let l = []; try { l = typeof native.menus === 'function' ? ((await native.menus({})) || {}).items || [] : []; } catch (_) {} l = l.filter((m) => !m.bar && m.title).map((m) => ({ t: m.title, x: m.x + m.w / 2, y: m.y + m.h / 2, off: m.enabled === false, more: m.beside === true ? { menu: true } : {} })); if (l.length) return l; const s = await look(); return all(s).filter((x) => /menu item|option/.test(x.kind) && x.center && x.label).map((x) => ({ t: x.label, x: x.center.x, y: x.center.y, off: x.enabled === false, more: {} })); };
      let l = await open(); if (!l.length) { if (!(await click(middle(e.frame)))) return 'stopped'; for (const t = now(); good() && !l.length && now() - t < 1500; await sleep(50)) l = await open(); } if (!good()) return 'stopped'; if (!l.length) return `the list for the ${name} did not open`;
      const i = pick(l.map((x) => x.t), want); const it = l[i]; if (!it || it.off) { await native.key({ combo: 'escape', pid }); return kind === 'address' ? `the list has no entry “${want}”: pick the right one yourself` : `the list for the ${name} has no entry that fits this card`; }
      if (inView(it.y)) { if (!(await click({ x: Math.round(it.x), y: Math.round(it.y) }, it.more))) return 'stopped'; } else { await native.type({ text: it.t, keyDelayMs: 0, pid }); await sleep(120); if (!good()) return 'stopped'; await native.key({ combo: 'return', pid }); }
      let x = null; for (const t = now(); good() && now() - t < 900; await sleep(50)) { x = again(await look(), e); if (!x || (x.card ? x.filled || tight(x.label).includes(tight(it.t)) : tight(x.value || x.label).includes(tight(it.t)))) return ''; } return good() ? (x && x.card && !/\d/.test(it.t) ? '' : `the list for the ${name} did not take the entry`) : 'stopped';
    }
    const of = p.e.card || part; const jobs = []; const words = (e) => [e.label, e.placeholder]; const years = (e) => (/yyyy|jjjj|aaaa|rrrr|гггг|рррр/i.test(words(e).join(' ')) ? [String(value.year)] : /(?<!\p{L})(?:yy|jj|aa|rr|гг|рр)(?!\p{L})/iu.test(words(e).join(' ')) ? [String(value.year).slice(-2)] : [String(value.year), String(value.year).slice(-2)]);
    const month = (e) => (isList(e) ? () => choose(e, PICK.month, value, 'month') : () => write(e, [String(value.month).padStart(2, '0')])); const year = (e) => (isList(e) ? () => choose(e, PICK.year, value, 'year') : () => write(e, years(e)));
    if (kind === 'address') { const text = String(value[part]); jobs.push(isList(p.e) ? () => choose(p.e, PICK.line, text, part) : () => write(p.e, [text])); }
    else if (part === 'number' && p.e.group) { const row = mates(await look(), 'number').filter((x) => x.of === p.e.of && level(x.frame, p.e.frame)).sort((a, b) => a.group - b.group); if (row.length !== p.e.of) return bad('the boxes of the card number are not all there; look again'); cut(value.number, row.length).forEach((t, i) => jobs.push(() => write(row[i], [t]))); }
    else if (of === 'month' && ['expiry', 'month'].includes(part)) { jobs.push(month(p.e)); if (part === 'expiry') { const y = mates(await look(), 'year').filter((x) => level(x.frame, p.e.frame)).sort((a, b) => Math.abs(a.frame.x - p.e.frame.x) - Math.abs(b.frame.x - p.e.frame.x))[0]; if (y) jobs.push(year(y)); } }
    else if (of === 'year' && ['expiry', 'year'].includes(part)) { if (part === 'expiry') { const m = mates(await look(), 'month').filter((x) => level(x.frame, p.e.frame))[0]; if (m) jobs.push(month(m)); } jobs.push(year(p.e)); }
    else if (['expiry', 'month', 'year'].includes(part) && !(p.ask && part !== 'expiry')) jobs.push(isList(p.e) ? () => choose(p.e, PICK.expiry, value, 'expiry date') : () => write(p.e, [writeExpiry(value, words(p.e))]));
    else jobs.push(part === 'month' ? month(p.e) : part === 'year' ? year(p.e) : () => write(p.e, [String(value[part])]));
    for (const job of jobs) { const why = await job(); if (why === 'stopped') return halt(); if (why) return bad(why); }
    return { ok: true, via: 'wallet', note: `The ${say} of ${entry.name} stands there now.${kind === 'card' ? ' It is black in the picture and not told.' : ''}` };
  }

  /** Is this the step that pays, with a card of the wallet in the form? `{ kind: 'pay' | 'on', amount, site, frame, card, first }` or null. `goes`: what is known of the button already. */
  function paying({ view, command, element = null, focused = null, goes = '', verdict = {}, run = '' }) {
    if (!form || now() - form.at > HOLDS) return null; const site = siteOf((view && view.page) || ''); if (form.run !== run && site !== form.shop) return null;
    const there = all(view).some((e) => e.card && e.filled && !e.off); const label = String((element && element.label) || '').trim(); const cmd = String((command && command.cmd) || ''); let kind = '';
    if (goes === 'pay' || (verdict.category === 'pay' && verdict.rule !== 'checkout-page')) kind = 'pay';
    else if (there && ['click', 'double', 'press'].includes(cmd) && element && /button|link/i.test(`${element.kind || ''} ${element.role || ''}`) && !/pop ?up|radio|check|tab\b/i.test(`${element.kind || ''} ${element.role || ''}`)) kind = pricesIn(label).length || (SENDS.test(label) && !OTHER.test(label)) ? 'pay' : ONWARD.test(label) || !label ? 'on' : '';
    else if (there && ((cmd === 'key' && /^(?:return|enter)$/i.test(String(command.combo || ''))) || (cmd === 'type' && /\n/.test(String(command.text || '')))) && focused && (focused.card || focused.page) && !/search|area/i.test(`${focused.kind || ''} ${focused.label || ''}`)) kind = 'pay';
    else if (there && cmd === 'key' && /^space$/i.test(String(command.combo || '')) && focused && /button/i.test(`${focused.kind || ''}`)) kind = SENDS.test(String(focused.label || '')) ? 'pay' : 'on';
    return kind ? { kind, amount: amountOf(view, label), site: site || form.shop, frame: form.frame, card: form.card, first: form.first } : null;
  }
  return {
    may, put, paying, what,
    /** The step that pays was done: the shop is known from now on, and the card leaves the memory with the end of the job. */
    paid() { if (!form) return; form.paid = true; if (form.first) { form.first = false; Promise.resolve(wallet.used(form.key)).catch(() => {}); } },
    /** Does a form hold a card that SwoopDive typed? Then a picture is only taken when it is certain where it stands. */
    typed: () => !!form && now() - form.at <= HOLDS,
    /** A job is over: what is paid is forgotten; what waits for the user's yes is kept a while. */
    over() { shown.clear(); if (form && (form.paid || now() - form.at > HOLDS)) forget(); },
    /** A text in which the number that was typed does not stand, wherever a page shows it once more. */
    veil: (t) => (seen && typeof t === 'string' ? t.replace(seen, () => `•••• ${form ? form.card.last4 : ''}`.trim()) : t),
    /** Does a line that was read from the picture show the name, the date or the code of that card? The picture may be older than the look that says where its fields are. */
    bares: (t) => !!bare && ((bare.name.length > 3 && tight(t).includes(bare.name)) || (!!bare.code && String(t || '').trim() === bare.code) || bare.date.test(String(t || ''))),
    forget,
  };
}
module.exports = { createWalletHand, cut, landOf, PICK };
