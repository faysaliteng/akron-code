'use strict';
require('./helpers/no-ai');
/** What the wallet may do: when, into which field, what is asked before paying, how much it costs, and the lines an AI writes for it. */
const test = require('node:test'); const assert = require('node:assert');
const { amountOf, pricesIn } = require('../src/amounts'); const rules = require('../src/wallet-rules'); const { readLine } = require('../src/hand-lines'); const { says, likewise } = require('../src/wallet'); const { lasting } = require('../src/early'); const { createSwoopDiveTools, TOOLS } = require('../src/mcp');
const text = (label, x, y) => ({ kind: 'text', label, value: '', center: { x, y } }); const screen = (...elements) => ({ elements }); const worth = (a) => (a ? a.value : null);
const EVERY = { id: 'a', name: 'Everyday card', brand: 'Visa', last4: '4242', month: 3, year: 2030, expired: false }; const TRAVEL = { id: 'b', name: 'Travel card', brand: 'American Express', last4: '0005', month: 11, year: 2031, expired: false }; const OLD = { id: 'c', name: 'Old card', brand: 'Visa', last4: '1111', month: 1, year: 2024, expired: true };
/** A wallet without a store: only what may be shown. */
const walletOf = (cards, addresses = []) => ({ list: () => ({ cards, addresses }), card: (n) => cards.find((c) => c.name.toLowerCase() === String(n).toLowerCase()) || null, named: (t) => ({ cards: cards.filter((c) => says(t, c.name) || likewise(t, c.name)), addresses: addresses.filter((a) => says(t, a.name)) }) });

test('amounts: what is to be paid is read from the button or from the line of the total, in many languages', () => {
  for (const [t, v, c] of [['Pay €24.90', 24.9, 'EUR'], ['24,90 €', 24.9, 'EUR'], ['1.234,50 EUR', 1234.5, 'EUR'], ['$1,234.50', 1234.5, '$'], ['₹1,29,999', 129999, 'INR'], ['৳ ১,২৫০', 1250, 'BDT'], ["CHF 1'200.00", 1200, 'CHF'], ['¥3000', 3000, '¥']]) assert.deepStrictEqual(pricesIn(t).map((p) => [p.value, p.currency]), [[v, c]], t);
  for (const t of ['3 items', 'Order 1234', 'Pay 24.90']) assert.deepStrictEqual(pricesIn(t), [], t);
  for (const [t, v] of [['Total incl. VAT €24.90', 24.9], ['Gesamt inkl. MwSt. 24,90 €', 24.9], ['Total (3 items): $24.90', 24.9], ['合计（含税） ¥3000', 3000], ['कुल राशि ₹2,490', 2490], ['মোট ৳ ১,২৫০', 1250], ['Order total: $21.50', 21.5], ['Total TTC 24,90 €', 24.9], ['Итого к оплате: 2 490 ₽', 2490], ['Toplam 249,00 TL', 249], ['Total a pagar 24,90 €', 24.9], ['الإجمالي ٢٤٫٩٠ ر.س', 24.9], ['Zwischensumme 20,00 €', null], ['Subtotal $5', null], ['Total before tax: $20.00', null], ['You save €30.00', null]]) assert.strictEqual(worth(amountOf(screen(text(t, 100, 100)), 'Pay')), v, t);
  assert.strictEqual(worth(amountOf(screen(text('Subtotal', 100, 100), text('€20.00', 300, 100), text('Total', 100, 160), text('€24.90', 300, 160)))), 24.9, 'beside it in the same row');
});

test('amounts: what is not clear is no amount', () => {
  assert.strictEqual(amountOf(screen(text('Total €99.90', 100, 160)), 'Pay €24.90'), null, 'the button and the total differ'); assert.strictEqual(amountOf(screen(text('Total €99.90', 100, 160), text('Total $110', 100, 190)), 'Pay'), null, 'two totals'); assert.strictEqual(amountOf(screen(text('Lamp €24.90', 100, 160)), 'Pay now'), null, 'only the price of a thing'); assert.strictEqual(amountOf(screen(), 'Pay €5 or €6'), null); assert.strictEqual(amountOf(null, 'Pay'), null);
});

test('rules: the words of the user open the wallet, in many languages; a ban closes it', () => {
  const wallet = walletOf([EVERY, TRAVEL], [{ id: 'h', name: 'Home', use: 'both' }]); const may = (words, more = {}) => rules.allowed({ wallet, words: [].concat(words), ...more });
  assert.ok(may('look at it', { pays: 'pause' })); for (const t of ['take my everyday card', 'use the Travel card for it', 'nimm die Everyday-Karte', 'avec ma carte Everyday', 'paga con la tarjeta Everyday', 'мою карту Everyday', 'এভরিডে না, Travel কার্ড']) assert.ok(may(t), t);
  for (const t of ['', 'fill in the form', 'do not use my everyday card', 'nimm nicht die Everyday Karte', 'tell me about everyday life', 'without the travel card please']) assert.ok(!may(t), t); assert.ok(may('my home address', { kind: 'address' })); assert.ok(!may('go home', { kind: 'address' }));
});

test('rules: which card it is: the one the user names, else the first; never one that has run out', () => {
  const wallet = walletOf([EVERY, TRAVEL, OLD]); const which = (name, ...words) => { const r = rules.whichCard({ wallet, name, words }); return r.card ? r.card.name : r.why; };
  assert.strictEqual(which('', 'pay with my travel card'), 'Travel card'); assert.strictEqual(which('Travel card', 'pay with my travel card'), 'Travel card'); assert.match(which('Everyday card', 'pay with my travel card'), /named another card: Travel card, American Express ending 0005/); assert.strictEqual(which('Everyday card', 'buy it'), 'Everyday card');
  assert.match(which('Travel card', 'buy it'), /named no card, so it is their first one: Everyday card/, 'an AI cannot choose'); assert.match(which('Old card', 'buy it with the old card'), /has run out \(01\/2024\)/); assert.match(which('Gold card', 'buy it'), /no card of that name/); const late = walletOf([OLD, TRAVEL, EVERY]); assert.strictEqual(rules.whichCard({ wallet: late, name: 'Travel card', words: ['buy it'] }).card.name, 'Travel card', 'the first one that has not run out'); assert.strictEqual(rules.whichCard({ wallet: late, words: ['buy it'] }).card.name, 'Travel card'); assert.match(rules.whichCard({ wallet: walletOf([OLD]), words: ['buy it'] }).why, /has run out/); assert.match(rules.whichCard({ wallet: walletOf([]) }).why, /no card in the wallet/);
});

test('rules: into which field it goes', () => {
  const at = (o, part = 'number', page = 'https://shop.example/pay') => rules.fieldFor({ part, page, focus: { kind: 'field', role: 'AXTextField', label: '', placeholder: '', page: true, site: 'pay.example', ...o } });
  assert.strictEqual(at({ card: 'number', label: 'Card number' }), ''); assert.strictEqual(at({ card: 'month' }, 'expiry'), ''); assert.strictEqual(at({ card: 'expiry' }, 'month'), ''); assert.match(at({ card: 'code' }), /for the security code, not for the card number/); assert.strictEqual(at({ label: 'x7' }), 'ask'); assert.strictEqual(at({}), 'ask');
  for (const label of ['Search', 'Write a message', 'Nachricht schreiben', 'Subject', 'Comment']) assert.match(at({ label }), /search in or to write/, label); assert.match(at({ kind: 'search field' }), /search in or to write/); assert.match(at({ card: 'number', page: false }), /secure \(https\)/); assert.match(at({ card: 'number', site: '' }), /secure \(https\)/); assert.match(at({ card: 'number' }, 'number', 'http://shop.example/pay'), /secure \(https\)/); assert.strictEqual(at({ card: 'number' }, 'number', 'http://127.0.0.1:8080/pay'), '', 'a test address on this computer');
  assert.match(at({ kind: 'button', role: 'AXButton', card: 'number' }), /No field has the keyboard/); assert.match(rules.fieldFor({ part: 'number', focus: null }), /No field has the keyboard/); assert.match(rules.fieldFor({ kind: 'address', part: 'street', focus: { kind: 'password field', role: 'AXTextField', secure: true, page: true, site: 'a.example' }, page: 'https://a.example/' }), /password field/);
});

test('rules: "Ask me before paying"', () => {
  const eur = (value) => ({ value, currency: 'EUR', text: `€${value}` }); const ask = (o, a) => rules.mustAsk(o, a); assert.deepStrictEqual([ask({}, eur(99)), ask({}, eur(100)), ask({}, eur(100.01)), ask({}, null)], [false, false, true, true], '100 is the default, and what cannot be read is asked about'); assert.deepStrictEqual([ask({ ask: 'above', limit: 20 }, eur(24.9)), ask({ ask: 'above', limit: 0 }, eur(1)), ask({ ask: 'always' }, eur(1)), ask({ ask: 'never' }, eur(5000)), ask({ ask: 'never' }, null)], [true, true, true, false, false]);
});

test('rules: the sign says what, how much, where and with which card; the AI is told names and the last four digits', () => {
  const s = rules.sign({ amount: { value: 24.9, text: '€24.90' }, site: 'shop.example', frame: 'pay.example', card: EVERY, first: true, label: 'Place order' }); assert.strictEqual(s.short, 'About to pay €24.90 at shop.example, Everyday card'); assert.strictEqual(s.long, 'About to pay €24.90 at shop.example, in a form of pay.example with Everyday card (Visa ending 4242): “Place order”. You have not used your wallet at this shop before'); assert.match(rules.sign({ site: 'shop.example' }).long, /the amount cannot be read/);
  const t = rules.told({ cards: [EVERY, OLD], addresses: [{ name: 'Home', use: 'delivery' }] }); assert.match(t, /^In the wallet: Everyday card, Visa ending 4242\./); assert.match(t, /Run out: Old card/); assert.match(t, /card "Everyday card" number in "Card number"/); assert.match(t, /address "Home" street/); assert.strictEqual(rules.told({}), '');
  assert.deepStrictEqual([rules.partSaid({ card: 'x', part: 'number' }), rules.partSaid({ address: 'x', part: 'street' }), rules.partSaid({ card: 'x', part: 'constructor' })], ['card number', 'street of the address', 'card']);
});

test('lines: what an AI writes for the wallet, with a field or without', () => {
  const step = (l) => { const r = readLine(l); return r && r.steps.map(({ fill, ...s }) => s); }; assert.deepStrictEqual(step('card "Everyday card" number'), [{ action: 'type', card: 'Everyday card', part: 'number', text: '' }]); assert.deepStrictEqual(step('card "Everyday card" number in "Card number"'), [{ action: 'click', name: 'Card number' }, { action: 'type', card: 'Everyday card', part: 'number', text: '' }]);
  for (const [l, part] of [['card "E" holder', 'holder'], ['card "E" expiry', 'expiry'], ['card "E" security code', 'code'], ['card “E” CVC', 'code'], ['card "E" month', 'month'], ['card "E" name on card', 'holder']]) assert.strictEqual(step(l)[0].part, part, l); assert.deepStrictEqual(step('address "Home" postal code in ZIP'), [{ action: 'click', name: 'ZIP' }, { action: 'type', address: 'Home', part: 'postcode', text: '' }]); assert.deepStrictEqual(step('card "E" number in 511 413')[0], { action: 'click', x: 511, y: 413 });
  for (const l of ['card "Everyday card"', 'card is in the form', 'address the problem']) assert.strictEqual(readLine(l), null, l); const two = readLine('card "E" number in "Card number"').steps; assert.ok(two[0].fill && two[0].fill === two[1].fill, 'one deed: the keyboard has to be in the field that was clicked'); assert.strictEqual(lasting(two[1]), true, 'nothing of the wallet is typed before the whole answer is there');
});

test('MCP: an AI from outside gets nothing out of the wallet', async () => {
  assert.ok(!/"(?:card|address|part|wallet)"/.test(JSON.stringify(TOOLS)), 'its tools do not know of one'); const seen = []; const t = createSwoopDiveTools({ createAgent: (o) => { seen.push(o); return require('..').createAgent(o); } }); const r = await t.call('swoopdive_step', { action: 'type', card: 'Everyday card', part: 'number' }); assert.strictEqual(r.isError, true); assert.match(r.content[0].text, /no wallet|No job/); assert.ok(seen.every((o) => !o.wallet)); if (t.close) await t.close();
  assert.ok(!/wallet/i.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'bin', 'swoopdive.js'), 'utf8')), 'the command line and the MCP server hand none over');
});
