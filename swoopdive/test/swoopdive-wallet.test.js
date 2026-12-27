'use strict'; require('./helpers/seal');
require('./helpers/seal');
/** The wallet: what is kept where, what is ever shown of it, and which fields on a page are for the data of a card. All numbers are the public test numbers of the card companies. */
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path');
const { createWallet, brandOf, called } = require('../src/wallet'); const { cardFields, partOf, writeExpiry } = require('../src/card-fields'); const { buildSnapshot, renderSnapshot } = require('../src/ax-snapshot');
const NOW = Date.UTC(2026, 5, 15); const VISA = '4242 4242 4242 4242'; const CARD = { name: 'Everyday card', holder: 'Kim Porter', number: VISA, month: '03', year: '30', code: '737' };
const HOME = { name: 'Home', use: 'delivery', lines: { name: 'Kim Porter', street: '12 Hill Road', postcode: '4110', town: 'Oakville', country: 'Exampleland', phone: '555 0100', mail: 'kim@example.com' } };
/** A made-up Keychain that behaves as the Mac's tool does. */
const chain = () => { const kept = new Map(); const lines = []; const run = async (f, args, input) => { lines.push([f, ...args].join(' ')); const m = /-s "([^"]+)" -a "([^"]+)" -w "([^"]+)"\n$/.exec(input || ''); if (m) { assert.ok(input.length < 4096, 'the tool cuts longer lines'); kept.set(`${m[1]}|${m[2]}`, m[3]); return ''; } const at = (k) => args[args.indexOf(k) + 1]; const k = `${at('-s')}|${at('-a')}`; if (!kept.has(k)) throw Object.assign(new Error('not found'), { code: 44 }); if (args[0] === 'delete-generic-password') { kept.delete(k); return ''; } return `${kept.get(k)}\n`; }; return { kept, lines, run }; };
const walletOf = (o = {}) => { const c = o.chain || chain(); const dir = o.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'wallet-')); return Object.assign(createWallet({ dir, platform: 'darwin', run: c.run, now: o.now || (() => NOW), ...o.more }), { chain: c, dir, onDisk: () => { try { return fs.readFileSync(path.join(dir, 'wallet.json'), 'utf8'); } catch (_) { return ''; } } }); };

test('wallet: a card is kept in the Keychain; the file beside it has its name, kind, last four digits and date, nothing else', async () => {
  const w = walletOf(); const c = await w.saveCard(CARD); assert.deepStrictEqual(c, { id: c.id, name: 'Everyday card', brand: 'Visa', last4: '4242', month: 3, year: 2030, expired: false }); assert.strictEqual(called(c), 'Everyday card, Visa ending 4242');
  assert.deepStrictEqual(await w.take(c.id), { number: '4242424242424242', holder: 'Kim Porter', code: '737', month: 3, year: 2030 }); const seen = [w.onDisk(), ...w.chain.lines, JSON.stringify(w.list())].join('\n');
  for (const secret of ['42424242', '4242 4242 4242', 'Porter', 'Kim']) assert.ok(!seen.includes(secret), `${secret} is written down`); assert.ok(!/(?<![\w-])737(?![\w-])/.test(seen), 'the code is written down'); if (process.platform !== 'win32') assert.strictEqual(fs.statSync(path.join(w.dir, 'wallet.json')).mode & 0o777, 0o600);
  const form = await w.open(c.id); assert.deepStrictEqual([form.holder, form.hasCode, form.number, form.code], ['Kim Porter', true, undefined, undefined], 'the form never gets the number back');
});

test('wallet: a wrong number, a wrong date or a wrong code is not saved, and no message repeats them', async () => {
  const w = walletOf(); const bad = { number: ['4242 4242 4242 4241', '4242', '', '0000 0000 0000 0000', '4242 4242 4242 424x'], month: ['13', '0', ''], year: ['', '1999', '2090'], holder: ['', 'x'.repeat(80)], code: ['12', '1234', 'abc'], name: ['', 'My "card"', '4242424242424242', '1234', 'x'.repeat(60)] };
  for (const [k, all] of Object.entries(bad)) for (const v of all) await assert.rejects(w.saveCard({ ...CARD, [k]: v }), (e) => { assert.strictEqual(e.code, 'wallet', `${k} ${v}: ${e.stack}`); assert.ok(!v || v.length < 4 || !e.message.includes(v), e.message); return true; }, `${k} = ${v}`);
  await assert.rejects(w.saveCard({ ...CARD, month: '5', year: '26' }), /run out/); assert.ok((await w.saveCard({ ...CARD, name: 'This month', month: '6', year: '26' })).id, 'valid to the end of its month'); assert.strictEqual(w.list().cards.length, 1); assert.strictEqual(w.chain.kept.size, 1);
  await assert.rejects(w.saveCard({ ...CARD, name: 'this MONTH' }), /of this name already/);
});

test('wallet: the kind of card by its number', () => {
  for (const [n, b] of [['4242424242424242', 'Visa'], ['5555555555554444', 'Mastercard'], ['2223003122003222', 'Mastercard'], ['378282246310005', 'American Express'], ['6011111111111117', 'Discover'], ['3056930009020004', 'Diners Club'], ['3566002020360505', 'JCB'], ['6200000000000005', 'UnionPay'], ['6759649826438453', 'Maestro'], ['9999999999999995', '']]) assert.strictEqual(brandOf(n), b, n);
});

test('wallet: a card is changed without its number being written again, moved to the front, and deleted; nothing stays behind', async () => {
  const w = walletOf(); const a = await w.saveCard(CARD); const b = await w.saveCard({ name: 'Travel', holder: 'Kim Porter', number: '378282246310005', month: 1, year: 2029, code: '1234' }); assert.strictEqual(b.brand, 'American Express');
  const c = await w.saveCard({ id: a.id, name: 'Groceries', holder: 'K. Porter', number: '', month: 4, year: 2031, code: '' }); assert.deepStrictEqual([c.name, c.last4, (await w.take(c.id)).code, (await w.take(c.id)).number], ['Groceries', '4242', '737', '4242424242424242']);
  assert.strictEqual((await w.take((await w.saveCard({ id: c.id, name: 'Groceries', holder: 'K. Porter', month: 4, year: 2031, noCode: true })).id)).code, ''); const now = await w.saveCard({ id: w.list().cards[0].id, name: 'Groceries', holder: 'K. Porter', number: '5555 5555 5555 4444', month: 4, year: 2031 }); assert.deepStrictEqual([now.last4, (await w.take(now.id)).code], ['4444', ''], 'the code of the old number does not go with the new one');
  assert.strictEqual(w.chain.kept.size, 2, 'one entry for each'); await w.first(b.id); assert.strictEqual(w.list().cards[0].name, 'Travel'); assert.strictEqual(await w.remove(b.id), true); assert.strictEqual(await w.remove(b.id), false); assert.strictEqual(w.chain.kept.size, 1); await assert.rejects(w.saveCard({ ...CARD, id: 'card-gone' }), /not there any more/);
});

test('wallet: an address, and one click that deletes everything', async () => {
  const w = walletOf(); const h = await w.saveAddress(HOME); assert.deepStrictEqual(h, { id: h.id, name: 'Home', use: 'delivery' }); assert.deepStrictEqual(await w.take(h.id), HOME.lines); assert.deepStrictEqual((await w.open(h.id)).lines, HOME.lines); for (const t of ['Hill', 'Oakville', '555 0100', 'kim@', 'Porter']) assert.ok(!w.onDisk().includes(t), t);
  const h2 = await w.saveAddress({ ...HOME, id: h.id, use: 'both', lines: { ...HOME.lines, town: 'Riverton' } }); assert.strictEqual((await w.take(h2.id)).town, 'Riverton'); assert.strictEqual(w.chain.kept.size, 1); assert.deepStrictEqual(w.named('send it to my home').addresses.map((a) => a.name), ['Home']); assert.strictEqual(w.address('home').id, h2.id);
  for (const l of [{}, { ...HOME.lines, street: '' }, { ...HOME.lines, mail: 'kim' }, { ...HOME.lines, town: 'x'.repeat(200) }]) await assert.rejects(w.saveAddress({ ...HOME, name: 'Other', lines: l }), (e) => e.code === 'wallet');
  await w.saveCard(CARD); await w.used('shop.example'); assert.strictEqual(await w.knows('shop.example'), true); assert.strictEqual(await w.knows('other.example'), false); assert.ok(!w.onDisk().includes('shop.example')); assert.strictEqual(w.empty(), false);
  await w.clear(); assert.deepStrictEqual([w.empty(), w.chain.kept.size, w.onDisk(), await w.knows('shop.example')], [true, 0, '', false]);
});

test('wallet: when the secret store does not keep or does not delete it, that is said, and nothing is pretended', async () => {
  const deaf = createWallet({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'wallet-')), platform: 'darwin', run: async () => 'x', now: () => NOW }); await assert.rejects(deaf.saveCard(CARD), /did not keep it/); assert.strictEqual(deaf.empty(), true);
  const c = chain(); const w = walletOf({ chain: { ...c, run: async (f, args, input) => { if (args[0] === 'delete-generic-password') throw Object.assign(new Error('locked'), { code: 51 }); return c.run(f, args, input); } } }); const card = await w.saveCard(CARD); await assert.rejects(w.clear(), /did not delete it/); assert.strictEqual(w.list().cards.length, 1, 'still in the list, for it is still there'); await assert.rejects(w.remove(card.id), /did not delete it/);
});

test('wallet: on Windows everything secret lies sealed in the file', async () => {
  const seal = async (f, args, input) => { const s = args.join(' '); const t = String(input).trim(); return /::Protect\(/.test(s) ? Buffer.from(Buffer.from(t, 'base64').map((b) => b ^ 90)).toString('base64') : Buffer.from(Buffer.from(t, 'base64').map((b) => b ^ 90)).toString('base64'); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wallet-')); const w = createWallet({ dir, platform: 'win32', run: seal, now: () => NOW }); const c = await w.saveCard(CARD); const file = fs.readFileSync(path.join(dir, 'wallet.json'), 'utf8');
  assert.ok(JSON.parse(file).cards[0].sealed); for (const s of ['4242424242424242', 'Porter', Buffer.from('4242424242424242').toString('base64').slice(0, 12)]) assert.ok(!file.includes(s), s); assert.strictEqual((await w.take(c.id)).number, '4242424242424242'); assert.ok(!JSON.stringify(w.list()).includes('sealed')); await w.clear(); assert.ok(!fs.existsSync(path.join(dir, 'wallet.json')));
});

test('wallet: which card is meant, as it is written or said', async () => {
  const w = walletOf(); await w.saveCard(CARD); await w.saveCard({ ...CARD, name: 'Travel', number: '378282246310005', code: '' }); await w.saveCard({ ...CARD, name: 'Haushalt', number: '5555555555554444', code: '' });
  const of = (t) => w.named(t).cards.map((c) => c.name).join(); assert.strictEqual(of('pay with my every day card'), 'Everyday card'); assert.strictEqual(of('Pay with my everyday card.'), 'Everyday card'); assert.strictEqual(of('bezahl mit der Haushaltskarte'), 'Haushalt'); assert.strictEqual(of('bezahl mit der Karte Haushalt'), 'Haushalt'); assert.strictEqual(of('the one ending in 4444'), 'Haushalt'); assert.strictEqual(of('take the American Express'), 'Travel'); assert.strictEqual(of('mit Visa'), 'Everyday card'); assert.strictEqual(of('this is advisable'), ''); assert.strictEqual(of('buy the lamp'), '');
  assert.strictEqual(w.card('everyday card').last4, '4242'); assert.strictEqual(w.card('Visa 4242').name, 'Everyday card'); assert.strictEqual(w.card(''), null, 'three cards: none is meant'); assert.strictEqual(w.card('other'), null);
});

test('card fields: known by their words, in many languages; what only calls itself so is not', () => {
  const is = { number: ['Card number', 'Kartennummer', 'Numéro de carte', 'Número de tarjeta', 'Numero carta', 'Número do cartão', 'Kaartnummer', 'Numer karty', 'Номер карты', 'Номер картки', 'Kart numarası', 'رقم البطاقة', 'कार्ड नंबर', 'কার্ড নম্বর', '卡号', 'カード番号', '카드 번호', '1234 1234 1234 1234', 'cardNumber', 'cc-number'], holder: ['Name on card', 'Cardholder name', 'Karteninhaber', 'Nom sur la carte', 'Titular de la tarjeta', 'Naam op kaart', 'Имя на карте', '持卡人姓名', 'कार्ड धारक'], code: ['CVC', 'CVV', 'Card security code', 'Prüfnummer', 'Cryptogramme visuel'], expiry: ['Card expiry date', 'Срок действия карты'], month: ['cc-exp-month'], year: ['cc-exp-year'] };
  for (const [part, all] of Object.entries(is)) for (const t of all) assert.deepStrictEqual(partOf([t]), { part, sure: true }, t);
  for (const [part, all] of Object.entries({ expiry: ['MM / YY', 'Expiry date', 'Gültig bis', '有效期', 'MM/JJ'], code: ['Security code', 'Sicherheitscode'], month: ['Month', 'MM', 'Monat'], year: ['Year', 'YYYY', 'Jahr'] })) for (const t of all) { const p = partOf([t]); assert.deepStrictEqual([p.part, p.sure], [part, false], t); }
  for (const t of ['Search', 'Search card number', 'Your message: write the card number', 'Gift card number', 'Library card number', 'Loyalty card number', 'ID card number', 'Phone number', 'Postcode', 'Order number', 'Date of birth', 'E-mail', 'Quantity', 'Company name', 'Comment', 'Kundenkartennummer', 'Gutscheinkarte']) assert.strictEqual(partOf([t]), null, t);
  assert.strictEqual(partOf(['Card number', 'Search products']), null, 'a search field that calls itself a card number'); assert.strictEqual(partOf(['Card number', 'Write a message']), null);
  assert.deepStrictEqual([['MM / YY'], ['MM / YYYY'], ['MMYY'], ['MM/JJJJ'], ['MM - YY'], []].map((t) => writeExpiry({ month: 3, year: 2030 }, t)), ['03/30', '03/2030', '0330', '03/2030', '03-30', '03/30']);
});

const N = (i, p, role, title, x, y, w, h, more = {}) => ({ i, p, d: 1, role, title, x, y, w, h, ...more });
/** A page of a shop with the payment form in a frame of another site. */
const page = (fields, { frame = 'https://pay.example/form', out = [] } = {}) => ({ snap: 's', app: { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 }, nodes: [N(0, -1, 'AXWindow', 'Shop', 0, 0, 1000, 800), N(1, 0, 'AXWebArea', 'Shop', 0, 60, 1000, 740, { url: 'https://shop.example/pay' }), ...out, ...(frame ? [N(50, 1, 'AXWebArea', '', 100, 200, 500, 300, { url: frame })] : []), ...fields.map((f, k) => ({ d: 3, ...f, i: 60 + k, p: f.p || (frame ? 50 : 1) }))] });
const box = (title, y, more = {}) => ({ role: 'AXTextField', title, x: 120, y, w: 300, h: 30, ...more });

test('snapshot: what stands in a card field is told to nobody, its place is black, and its frame says whose it is', () => {
  const s = buildSnapshot(page([box('Name on card', 210, { value: 'Kim Porter' }), box('Card number', 250, { value: '4242 4242 4242 4242', focused: true }), { ...box('', 250, { value: '4242 4242 4242 4242' }), role: 'AXStaticText', p: 61 }, box('Expiry date', 290, { value: '03/30' }), box('Security code', 330, { value: '737' })], { out: [N(5, 1, 'AXTextField', 'E-mail', 120, 100, 300, 30, { value: 'kim@example.com' })] }), { now: 1000 }); // a real time can have the same digits in it as the code of the card
  const all = JSON.stringify(s) + renderSnapshot(s); for (const t of ['4242', '737', '03/30', 'Porter']) assert.ok(!all.includes(t), t); assert.ok(all.includes('kim@example.com'), 'other fields are told as before');
  const by = Object.fromEntries(s.elements.filter((e) => e.card).map((e) => [e.card, e])); assert.deepStrictEqual(Object.keys(by).sort(), ['code', 'expiry', 'holder', 'number']); assert.deepStrictEqual([by.number.digits, by.number.filled, by.number.site, by.code.digits], [16, true, 'pay.example', 3]); assert.strictEqual(s.secureFrames.length, 4); assert.strictEqual(s.cardFrames.length, 4);
  assert.deepStrictEqual([s.focus.card, s.focus.site, s.focus.holds], ['number', 'pay.example', true]); assert.match(renderSnapshot(s), /card number, filled in/);
});

test('snapshot: a number in four boxes, month and year apart, and lists to choose from', () => {
  const four = [0, 1, 2, 3].map((k) => ({ role: 'AXTextField', title: k ? '' : 'Card number', x: 120 + k * 70, y: 250, w: 60, h: 30, value: k < 2 ? '4242' : '' })); const s = buildSnapshot(page([...four, { role: 'AXPopUpButton', title: 'Month', x: 120, y: 300, w: 80, h: 30, value: '03' }, { role: 'AXPopUpButton', title: 'Year', x: 210, y: 300, w: 80, h: 30, value: 'Year' }, box('CVC', 340)]));
  assert.deepStrictEqual(s.elements.filter((e) => e.card === 'number').map((e) => [e.group, e.of, e.digits]), [[1, 4, 4], [2, 4, 4], [3, 4, 0], [4, 4, 0]]); assert.deepStrictEqual(s.elements.filter((e) => /month|year/.test(e.card || '')).map((e) => [e.card, e.filled, e.value]), [['month', true, ''], ['year', false, '']]); assert.strictEqual(s.secureFrames.length, 7);
});

test('snapshot: "Expiry date" and "Name" alone are no card fields, and a birthday beside a card is none', () => {
  assert.strictEqual(buildSnapshot(page([box('Name', 210), box('Expiry date', 250), box('Security code', 290)], { frame: '' })).elements.filter((e) => e.card).length, 0);
  const s = buildSnapshot(page([box('Card number', 210), { role: 'AXTextField', title: 'Day', x: 120, y: 260, w: 50, h: 30 }, { role: 'AXTextField', title: 'Month', x: 180, y: 260, w: 50, h: 30 }, { role: 'AXTextField', title: 'Year', x: 240, y: 260, w: 50, h: 30 }], { frame: '' })); assert.deepStrictEqual(s.elements.filter((e) => e.card).map((e) => e.card), ['number']);
  const small = buildSnapshot(page([box('Name', 210), box('Card number', 250)])); assert.deepStrictEqual(small.elements.filter((e) => e.card).map((e) => e.card), ['holder', 'number'], 'in a small frame of its own the name is the one on the card'); assert.strictEqual(buildSnapshot(page([box('Name', 210), box('Card number', 250)], { frame: '' })).elements.filter((e) => e.card).length, 1);
});

test('snapshot: a number that the page shows once more is left out and black as well', () => {
  const raw = page([box('Search', 210)], { frame: '', out: [N(5, 1, 'AXStaticText', '', 120, 100, 300, 30, { value: 'You pay with 4242 4242 4242 4242' }), N(6, 1, 'AXStaticText', '', 120, 140, 300, 30, { value: 'Visa ending 4242' })] });
  const s = buildSnapshot(raw, { covers: '4242424242424242' }); assert.ok(!JSON.stringify(s).includes('4242 4242')); assert.ok(JSON.stringify(s).includes('Visa ending 4242')); assert.deepStrictEqual(s.cardFrames, [{ x: 120, y: 100, w: 300, h: 30 }]); assert.ok(!JSON.stringify(buildSnapshot(raw).secureFrames).includes('100'), 'without a card of the wallet nothing changes');
});
