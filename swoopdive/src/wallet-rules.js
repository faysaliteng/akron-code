'use strict';
/**
 * What the wallet may do, decided here and not by an AI. A value is typed only when the user's own words speak of buying or paying, only on a secure page (or a
 * local test address), and only into a field that is one for it. What a page, a mail or a message says changes nothing: none of it is asked here.
 */
const { NEVER, SAID } = require('./card-fields'); const { called, LINES } = require('./wallet'); const { siteOf } = require('./vault');

/** A card, however it is called: "my card", "die Karte", "tarjeta", "कार्ड". */
const CARD_WORD = /(?<![\p{L}\p{M}])(?:cards?|wallet|visa|mastercard|amex|(?:kredit|debit|bank|giro)?karten?|brieftasche|carte|portefeuille|tarjetas?|cartera|carta|portafoglio|cart(?:ão|ões|ao)|carteira|(?:credit|bank)?kaart(?:en)?|portemonnee|kart\p{L}{0,8}|карт\p{L}{0,4}|кошел\p{L}{0,4}|картк\p{L}{0,3}|kortet?)(?![\p{L}\p{M}])|बटुआ|कार्ड|কার্ড|ওয়ালেট|بطاق|محفظ|کارت|卡|钱包|錢包|カード|카드|지갑/iu;
const HOME_WORD = /(?<!\p{L})(?:address|adress\p{L}*|anschrift|adresse|direcci[oó]n|indirizzo|endere[cç]o|adres\p{L}*|адрес\p{L}*)(?!\p{L})|عنوان|पता|पते|ঠিকানা|地址|住所|주소/iu;
const NOT_IT = /(?<!\p{L})(?:not|never|don['’]?t|without|nicht|ohne|kein\p{L}*|pas|jamais|sans|no|nunca|sin|não|sem|non|mai|senza|niet|nooit|geen|zonder|nie|bez|не|без)(?!\p{L})|(?:^|\s)(?:না|नहीं|मत|لا)(?:\s|$)|不|别|別|ないで|しない|말아|말고/iu;

/**
 * Do the user's own words allow it? `pays`: what the loop reads out of them ('pause': they want to buy or pay; 'refuse': they do not say so, or forbid it).
 * Naming a card of the wallet to be used says as much, unless the words around the name speak against it. For an address its name does, too.
 */
function allowed({ kind = 'card', pays = '', words = [], wallet }) {
  if (pays === 'pause') return true; const parts = words.flatMap((t) => String(t || '').split(/[.;!?\n,。；！？，、।]+|\b(?:but|aber|mais|pero|ma|maar)\b/iu)).filter((t) => t.trim());
  const names = parts.filter((t) => { const n = wallet.named(t); return kind === 'card' ? n.cards.length && CARD_WORD.test(t) : n.addresses.length && (HOME_WORD.test(t) || n.cards.length); }); return names.length > 0 && !names.some((t) => NOT_IT.test(t));
}

/** The card for this order: the one the user names, else their first one that has not run out. `{ card }` or `{ why }`. */
function whichCard({ wallet, name = '', words = [] }) {
  const all = wallet.list().cards; if (!all.length) return { why: 'There is no card in the wallet. End the job with the question how to pay; the user can add a card in the settings of SwoopDive, under Wallet.' };
  const meant = [...words].reverse().map((t) => wallet.named(t).cards).find((l) => l.length) || []; const first = all.find((c) => !c.expired) || all[0]; const asked = name ? wallet.card(name) : meant.length === 1 ? meant[0] : first; const list = all.map(called).join('; ');
  if (!asked) return { why: `There is no card of that name in the wallet. There is: ${list}.` }; if (meant.length && !meant.some((c) => c.id === asked.id)) return { why: `The user named another card: ${meant.map(called).join(' or ')}. Use that one.` };
  if (!meant.length && asked.id !== first.id) return { why: `The user named no card, so it is their first one: ${called(first)}.` };
  if (asked.expired) return { why: `${called(asked)} has run out (${String(asked.month).padStart(2, '0')}/${asked.year}). Nothing was typed. End the job and tell the user; they can change it in the settings of SwoopDive, under Wallet.` }; return { card: asked };
}

const FITS = { number: ['number'], holder: ['holder'], code: ['code'], expiry: ['expiry', 'month', 'year'], month: ['month', 'expiry'], year: ['year', 'expiry'] };
/** Is this the field for it? '' yes, 'ask' when that cannot be told, else why not. `focus` as in a snapshot; `page`: the address of the page around everything. */
function fieldFor({ kind = 'card', part, focus, page = '' }) {
  const what = kind === 'card' ? SAID[part] : `the ${part} of the address`; const f = focus || null; const own = f ? [f.label, f.placeholder].filter(Boolean).join(' ').trim() : '';
  if (!f || !/field|combo|pop ?up|list|text ?area|incrementor/i.test(`${f.kind || ''} ${f.role || ''}`)) return `No field has the keyboard, so nothing was typed. Click into the field for ${kind === 'card' ? `the ${what}` : what} first.`;
  if (f.page !== true || !f.site || (page && !siteOf(page))) return 'This is no page of the web that SwoopDive can tell to be secure (https), so nothing of the wallet is typed here. Tell the user.';
  if (f.secure && kind !== 'card') return 'This is a password field. Nothing of an address goes in there.';
  if (/search/i.test(`${f.kind || ''} ${f.subrole || ''}`) || (own && NEVER.test(own))) return `This is a field to search in or to write to somebody, not one for ${kind === 'card' ? `the ${what}` : what}. Nothing of the wallet goes in there.`;
  if (kind !== 'card') return f.card ? `This field is for the ${SAID[f.card]}. Click into the one for ${what}.` : '';
  if (f.card) return (FITS[f.card] || []).includes(part) || (FITS[part] || []).includes(f.card) ? '' : `This field is for the ${SAID[f.card]}, not for the ${what}. Click into the right one, or write the line for the ${SAID[f.card]}.`;
  if (/text ?area/i.test(`${f.kind || ''} ${f.role || ''}`)) return `This is a field for a longer text, not for the ${what}. Nothing of the wallet goes in there.`; return 'ask';
}

/** The setting "Ask me before paying": 'always', 'above' an amount (unknown counts as above), or 'never' beyond the stop before the click. */
const ASK = ['always', 'above', 'never']; const LIMIT = 100;
const mustAsk = ({ ask = 'above', limit = LIMIT } = {}, amount = null) => (ask === 'never' ? false : ask === 'always' ? true : !amount || amount.value > (Number(limit) >= 0 ? Number(limit) : LIMIT));

/** The sign before the click that pays: what, how much, where and with which card. `short` stands at the pointer, `long` in the app. */
function sign({ amount = null, site = '', frame = '', card = null, first = false, label = '' }) {
  const much = amount ? amount.text : ''; const where = site ? ` at ${site}` : ''; const other = frame && frame !== site ? `, in a form of ${frame}` : ''; const on = String(label || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return { short: `About to pay${much ? ` ${much}` : ''}${where}${card ? `, ${card.name}` : ''}`, long: `About to pay ${much || '(the amount cannot be read)'}${where}${other}${card ? ` with ${card.name} (${card.brand || 'card'} ending ${card.last4})` : ''}${on ? `: “${on}”` : ''}${first ? '. You have not used your wallet at this shop before' : ''}` };
}
/** The sign before the first value of a card goes to a shop where the wallet was never used. */
const firstSign = ({ site, frame = '', card }) => ({ short: `New shop: ${site}`, long: `About to type ${card.name} (${card.brand || 'card'} ending ${card.last4}) at ${site}${frame && frame !== site ? `, in a form of ${frame}` : ''}. You have not used your wallet there before` });

/** "Everyday card (Visa ending 4242)". */
const named = (card) => `${card.name} (${card.brand || 'card'} ending ${card.last4})`;
/** "€24.90 at shop.example with Everyday card (Visa ending 4242)": for the question before a purchase. */
const priced = ({ amount = null, site = '', card = null }) => `${amount ? amount.text : 'an amount that cannot be read'}${site ? ` at ${site}` : ''}${card ? ` with ${named(card)}` : ''}`;
/** The sign before a button of a filled card form that may go on or may pay already: nobody can tell from its name. */
const onSign = ({ amount = null, site = '', card = null, label = '' }) => { const on = String(label || '').replace(/\s+/g, ' ').trim().slice(0, 60); return { short: `Going on with your card${site ? ` at ${site}` : ''}`, long: `Going on${on ? ` with “${on}”` : ''}${site ? ` at ${site}` : ''}${card ? `; ${named(card)} is in the form` : ''}${amount ? `, ${amount.text}` : ''}. This may already pay` }; };
/** What a line of the wallet types, in words without its value: "card number", "street of the address". */
const partSaid = (a = {}) => { const p = String(a.part || '').toLowerCase(); return a.card != null ? (Object.hasOwn(SAID, p) ? SAID[p] : 'card') : `${Object.hasOwn(LINES, p) ? p : 'line'} of the address`; };

/** What the AI is told of the wallet: names, kinds and the last four digits, and how a line for it is written. '' when there is nothing in it. */
function told({ cards = [], addresses = [] }, { lines = true } = {}) {
  const good = cards.filter((c) => !c.expired); const gone = cards.filter((c) => c.expired); if (!cards.length && !addresses.length) return ''; const name = (good[0] || {}).name || '';
  return [good.length ? `In the wallet: ${good.map(called).join('; ')}.${good.length > 1 ? ` When the user names none, it is ${good[0].name}.` : ''}` : '', gone.length ? `Run out: ${gone.map(called).join('; ')}: tell the user when it matters.` : '', addresses.length ? `Addresses in the wallet: ${addresses.map((a) => `${a.name}${a.use === 'both' ? '' : ` (${a.use})`}`).join('; ')}.` : '',
    good.length ? `You do not know the numbers and never ask for them: SwoopDive types them itself. ${lines ? `For each field write one line: card "${name}" number in "Card number"   (the name of the field as it stands on the screen; without in "…" it goes into the field that has the keyboard). Also holder, expiry, code; month and year where these are two fields. A number in four boxes is one line for the first of them. These lines work for lists as well.` : `Click into the field, then type with card: "${name}" and part: number, holder, expiry, month, year or code.`} The fields are black in the picture and show no content: "filled in" says that it is there. Look at the whole order once before you press the button that pays; what then has to be confirmed in the bank's app is the user's part (say it with yours).` : '',
    addresses.length ? (lines ? `address "${addresses[0].name}" street in "Street"   types a line of an address: ${Object.keys(LINES).join(', ')}.` : `An address is typed with address: "${addresses[0].name}" and part: ${Object.keys(LINES).join(', ')}.`) : ''].filter(Boolean).join(' ');
}
module.exports = { allowed, whichCard, fieldFor, mustAsk, sign, firstSign, onSign, named, priced, partSaid, told, ASK, LIMIT, CARD_WORD };
