'use strict';
/**
 * The wallet: cards and addresses the user keeps for buying. Everything secret (the number, the name on the card, the security code, the lines of an
 * address) lies where the passwords lie, behind the same door as in vault.js: the Mac's Keychain, on Windows sealed for the user. The file beside it holds
 * the names, the kind of card, the last four digits and the month and year. The AI is told no more than that; whoever types a value takes it here.
 */
const fs = require('fs'); const path = require('path'); const { randomBytes, createHash } = require('crypto');
const { storeFor } = require('./vault'); const { luhn } = require('./secrets');

/** The kinds of cards by how their numbers begin. The order counts: a Discover card also begins like some of UnionPay. */
const BRANDS = [['Visa', /^4/, [13, 16, 19]], ['Mastercard', /^(?:5[1-5]|222[1-9]|22[3-9]|2[3-6]|27[01]|2720)/, [16]], ['American Express', /^3[47]/, [15]], ['Diners Club', /^3(?:0[0-5]|095|[689])/, [14, 16, 19]], ['JCB', /^35(?:2[89]|[3-8])/, [16, 17, 18, 19]],
  ['Discover', /^(?:6011|64[4-9]|65)/, [16, 17, 18, 19]], ['RuPay', /^(?:60|81|82|508)/, [16]], ['Mir', /^220[0-4]/, [16, 17, 18, 19]], ['UnionPay', /^62/, [16, 17, 18, 19]], ['Maestro', /^(?:5[0678]|6)/, [12, 13, 14, 15, 16, 17, 18, 19]]];
const brandOf = (digits) => { const d = String(digits || ''); const b = BRANDS.find(([, starts, long]) => starts.test(d) && long.includes(d.length)); return b ? b[0] : ''; };
const plain = (t, most) => String(t == null ? '' : t).normalize('NFC').replace(/[\s\p{C}]+/gu, ' ').trim().slice(0, most + 1);
/** For comparing names as they are said: "every day card" is "Everyday card". */
const tight = (t) => String(t || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
/** Do these words say this name? Whole words, however they are cut ("every day card"), with a short ending behind them ("kartımla"); where a language writes without blanks, anywhere. */
const says = (words, name) => {
  const n = tight(name); if (n.length < 3 && !/[^\x00-\u024f]/.test(n)) return false; if (/[\u0e00-\u0eff\u3040-\u30ff\u3400-\u9fff]/.test(n)) return tight(words).includes(n);
  const w = (String(words || '').normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []); for (let i = 0; i < w.length; i++) for (let t = '', j = i; j < w.length && t.length < n.length; j++) { t += w[j]; if (t === n || (n.length > 3 && t.startsWith(n) && (t.length - n.length <= 4 || /^(?:e?[sn])?(?:karte|kaart|kort(?:et)?)$/.test(t.slice(n.length))) && !/\p{N}/u.test(t.slice(n.length)) && w[j].length > t.length - n.length)) return true; } return false;
};
/** The same name with the word for a card in another language or in front: "die Everyday-Karte", "ma carte Everyday" for "Everyday card". */
const CARDISH = /(?<![\p{L}\p{M}])(?:cards?|karten?|cartes?|cart[ao]|tarjetas?|kaart|kart[aąęyıi]?|kartım(?:la|dan)?|карт(?:а|у|ой|ою|и|ы|е|ка|ку|кою|кой|ки)|cart(?:ão|ao)|kort(?:et)?)(?![\p{L}\p{M}])|कार्ड|কার্ড(?:টা|টি|ে)?|بطاق(?:ة|تي)?|کارت|卡|カード|카드/giu;
const likewise = (words, name) => { const as = (t) => String(t || '').normalize('NFKC').replace(CARDISH, ' card '); const n = as(name); const core = tight(n.replace(/ card /g, ' ')); if (!/ card /.test(n) || core.length < 3) return false; const w = as(words); return says(w, `${core}card`) || says(w, `card${core}`); };
const digitsOf = (t) => String(t == null ? '' : t).normalize('NFKC').replace(/\D/g, '');
const no = (why) => { throw Object.assign(new Error(why), { code: 'wallet' }); };

const LINES = { name: 80, street: 120, postcode: 20, town: 80, region: 60, country: 60, phone: 40, mail: 120 };
const USES = ['delivery', 'billing', 'both']; const MOST = 20; const SHOPS = 250;
/** One line of the Mac's tool holds no more than 4096 signs, its other words included; what is longer would be cut in the middle. */
const ROOM = 3200;
const pack = (x) => { const t = Buffer.from(JSON.stringify(x), 'utf8').toString('base64url'); return t.length > ROOM ? no('This is too long to be saved.') : t; };
const unpack = (t) => { try { const x = JSON.parse(Buffer.from(String(t || ''), 'base64url').toString('utf8')); return x && typeof x === 'object' ? x : null; } catch (_) { return null; } };

/** @param {object} o `{ dir?, platform?, run?, keychain?, now? }` as for the vault; `keychain`: another keychain file, for tests */
function createWallet({ dir = require('./home').folder(), platform = process.platform, run, keychain = '', now = Date.now } = {}) {
  const file = path.join(dir, 'wallet.json'); const store = storeFor({ platform, ...(run ? { run } : {}), keychain });
  const read = () => { let x = null; try { x = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {} const l = (k) => (x && Array.isArray(x[k]) ? x[k].filter((e) => e && e.id && e.name) : []); return { cards: l('cards'), addresses: l('addresses'), shops: x && x.shops && x.shops.id ? x.shops : null }; };
  const write = (all) => { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); const tmp = `${file}.${process.pid}`; fs.writeFileSync(tmp, JSON.stringify(all, null, 1), { mode: 0o600 }); fs.renameSync(tmp, file); };
  const at = (e) => Object.defineProperty({ site: 'wallet', user: e.id, sealed: e.sealed }, 'entry', { value: e, enumerable: false });
  const put = async (e, x) => { const key = at(e); const t = pack(x); await store.put(key, t); if (key.sealed) e.sealed = key.sealed; let back = ''; try { back = await store.get(at(e)); } catch (_) {} if (back !== t) { await drop(e).catch(() => {}); no('The secret store of this computer did not keep it, so nothing was saved.'); } };
  const get = async (e) => unpack(await store.get(at(e)));
  /** 44: the Keychain has no such entry any more, so there is nothing left of it. */
  const drop = async (e) => { try { await store.drop(at(e)); } catch (err) { if (err && err.code !== 44) no('The secret store of this computer did not delete it. Is the Keychain locked?'); } };
  let queue = Promise.resolve(); const turn = (f) => { const p = queue.then(f, f); queue = p.catch(() => {}); return p; }; // one change after the other
  const fresh = (kind) => `${kind}-${randomBytes(9).toString('hex')}`;
  const over = (e) => { const d = new Date(now()); return e.year * 12 + e.month < d.getFullYear() * 12 + d.getMonth() + 1; };
  const shown = (e) => ({ id: e.id, name: e.name, brand: e.brand || '', last4: e.last4, month: e.month, year: e.year, expired: over(e) });
  const titled = (t, list, id, what) => {
    const name = plain(t, 40); if (!name) no(`Give the ${what} a name, such as “${what === 'card' ? 'Everyday card' : 'Home'}”.`); if (name.length > 40) no('This name is too long.');
    if (/["“”\\<>]/.test(name)) no('A name has no quotation marks.'); if (digitsOf(name).length > 6) no('That looks like a number. Write a name for it: the AI sees the name.');
    if (!/\p{L}/u.test(name)) no('A name has letters, so that you can say it.'); if (list.some((e) => e.id !== id && tight(e.name) === tight(name))) no(`There is a${what === 'card' ? ' card' : 'n address'} of this name already.`); return name;
  };
  /** Look at what was put into the form, against what was there before. Nothing of it is repeated in an error. */
  function card(p, was, before) {
    const number = digitsOf(p.number) || (before ? before.number : ''); if (!number) no('Write the number of the card.');
    if (/\p{L}/u.test(String(p.number || ''))) no('A card number has only digits.'); if (number.length < 12 || number.length > 19 || /^(\d)\1+$/.test(number) || !luhn(number)) no('This card number is not right: its check digit does not fit. Look at it once more.');
    const y = Number(digitsOf(p.year)); const month = Number(digitsOf(p.month)); const year = y && y < 100 ? 2000 + y : y; if (!(month >= 1 && month <= 12) || !(year >= 2000 && year <= 2099)) no('Write the month and the year until which the card is valid.');
    if (over({ month, year }) && !(was && was.month === month && was.year === year)) no('This card has run out already.'); if (year > new Date(now()).getFullYear() + 20) no('This year is too far away.');
    const holder = plain(p.holder, 60); if (holder.length > 60) no('The name on the card is too long.'); if (!holder) no('Write the name on the card.'); if (digitsOf(holder).length > 5) no('The name on the card has no number in it.');
    const brand = brandOf(number); const code = p.noCode ? '' : digitsOf(p.code) || (before && before.number === number ? before.code : '') || ''; if (String(p.code || '').trim() && !/^\d{3,4}$/.test(code)) no('A security code has three digits, on American Express four.');
    if (code && code.length !== (brand === 'American Express' ? 4 : 3)) no(brand === 'American Express' ? 'The security code of an American Express card has four digits, on its front.' : 'The security code has three digits, on the back of the card.');
    return { open: { brand, last4: number.slice(-4), month, year }, secret: { number, holder, code, month, year } };
  }
  function address(p) {
    const l = p.lines && typeof p.lines === 'object' ? p.lines : {}; const secret = {}; for (const [k, most] of Object.entries(LINES)) { const v = plain(l[k], most); if (v.length > most) no(`This is too long: ${k === 'mail' ? 'e-mail' : k}.`); if (v) secret[k] = v; }
    if (!secret.name || !secret.street || !secret.town) no('Write at least a name, a street and a town.'); if (secret.mail && !/^\S+@\S+\.\S+$/.test(secret.mail)) no('This is not an e-mail address.');
    return { open: { use: USES.includes(p.use) ? p.use : 'both' }, secret };
  }
  const LISTS = { card: 'cards', address: 'addresses' };
  const save = (kind, p = {}) => turn(async () => {
    const all = read(); const list = all[LISTS[kind]]; const i = p.id ? list.findIndex((e) => e.id === p.id) : -1; if (p.id && i < 0) no('It is not there any more.'); if (i < 0 && list.length >= MOST) no(`There are ${MOST} already. Delete one first.`);
    const was = i < 0 ? null : list[i]; const name = titled(p.name, list, p.id, kind); let before = null; if (was && kind === 'card') { try { before = await get(was); } catch (_) {} }
    const { open, secret } = kind === 'card' ? card(p, was, before) : address(p); const e = { id: fresh(kind), name, ...open, at: now() }; await put(e, secret);
    if (was) list[i] = e; else list.push(e); try { write(all); } catch (err) { await drop(e).catch(() => {}); throw err; } if (was) await drop(was).catch(() => {}); return kind === 'card' ? shown(e) : { id: e.id, name, use: e.use };
  });
  const hashed = (site) => createHash('sha256').update(`shop ${site}`).digest('base64url').slice(0, 8);
  const shops = async (all) => { try { const x = all.shops && await get(all.shops); return x && Array.isArray(x.l) ? x.l : []; } catch (_) { return []; } };
  const list = () => { const { cards, addresses } = read(); return { cards: cards.map(shown), addresses: addresses.map(({ id, name, use }) => ({ id, name, use })) }; };
  const one = (l, name) => { const t = tight(name); if (!t) return l.length === 1 ? l[0] : null; return l.find((e) => tight(e.name) === t) || ((some) => (some.length === 1 ? some[0] : null))(l.filter((e) => t.includes(tight(e.name)) || (tight(e.name).includes(t) && t.length > 2) || (e.last4 && t.endsWith(e.last4)))); };
  return {
    /** Names, kinds, last four digits, month and year. This is all that anybody may show. */
    list, empty: () => { const l = read(); return !l.cards.length && !l.addresses.length; },
    saveCard: (p) => save('card', p), saveAddress: (p) => save('address', p),
    /** For the form in which the user changes it: never the number and never the code, only whether there is one. */
    open: async (id) => { const all = read(); const c = all.cards.find((e) => e.id === id); if (c) { const x = await get(c); if (!x) no('The secret store of this computer has it no longer. Write it anew.'); return { kind: 'card', ...shown(c), holder: x.holder, hasCode: !!x.code }; } const a = all.addresses.find((e) => e.id === id); if (!a) no('It is not there any more.'); return { kind: 'address', id, name: a.name, use: a.use, lines: await get(a) || {} }; },
    remove: (id) => turn(async () => { const all = read(); for (const k of Object.values(LISTS)) { const i = all[k].findIndex((e) => e.id === id); if (i < 0) continue; await drop(all[k][i]); all[k].splice(i, 1); write(all); return true; } return false; }),
    /** The first card is the one that is taken when nobody names another. */
    first: (id) => turn(async () => { const all = read(); const i = all.cards.findIndex((e) => e.id === id); if (i < 0) return false; all.cards.unshift(...all.cards.splice(i, 1)); write(all); return true; }),
    /** Everything, at once: cards, addresses and the shops it was used in. What could not be deleted stays in the list, so that nobody believes it is gone. */
    clear: () => turn(async () => { const all = read(); const left = { cards: [], addresses: [], shops: null }; let why = null; for (const k of Object.values(LISTS)) for (const e of all[k]) { try { await drop(e); } catch (err) { why = err; left[k].push(e); } } if (all.shops) { try { await drop(all.shops); } catch (err) { why = err; left.shops = all.shops; } } if (why) { write(left); throw why; } fs.rmSync(file, { force: true }); return true; }),
    /** Which card or address is meant by a name, as it is written or said; without a name the only one there is. */
    card: (name) => { const e = one(read().cards, name); return e && shown(e); }, address: (name) => { const e = one(read().addresses, name); return e && { id: e.id, name: e.name, use: e.use }; },
    /** The cards and addresses that these words of the user name: by their name, by the last four digits, or by a kind of which there is only one. */
    named: (words) => {
      const { cards, addresses } = read(); const by = (l) => { const hit = l.filter((e) => says(words, e.name)); return hit.filter((e) => !hit.some((x) => x !== e && tight(x.name).includes(tight(e.name)))); };
      let c = by(cards); if (!c.length) c = cards.filter((e) => likewise(words, e.name)); if (!c.length) c = cards.filter((e) => new RegExp(`(?<!\\d)${e.last4}(?!\\d)`).test(String(words || ''))); if (!c.length) c = cards.filter((e) => e.brand && says(words, e.brand) && cards.filter((x) => x.brand === e.brand).length === 1);
      return { cards: c.map(shown), addresses: by(addresses).map((e) => ({ id: e.id, name: e.name, use: e.use })) };
    },
    /** The values themselves, only for the hand that types them. */
    take: async (id) => { const all = read(); const e = [...all.cards, ...all.addresses].find((x) => x.id === id); return e ? get(e) : null; },
    /** Was a card of the wallet used at this shop before? Kept as marks from which the shop cannot be read, and these in the secret store. */
    knows: async (site) => (await shops(read())).includes(hashed(site)),
    used: (site) => turn(async () => { const all = read(); const l = await shops(all); const h = hashed(site); if (l.includes(h)) return; const e = { id: fresh('shops') }; await put(e, { l: [...l, h].slice(-SHOPS) }); const was = all.shops; all.shops = e; write(all); if (was) await drop(was).catch(() => {}); }),
  };
}
/** What is said of a card: "Everyday card, Visa ending 4242". */
const called = (c) => `${c.name}, ${c.brand || 'a card'} ending ${c.last4}`;
module.exports = { createWallet, brandOf, called, tight, says, likewise, LINES, USES };
