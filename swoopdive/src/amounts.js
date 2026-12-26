'use strict';
/**
 * How much is to be paid, as it stands on the screen: on the button itself, or behind a word such as "Total". Read by this computer, not by the AI, for the sign
 * before paying and for the setting "Ask me before paying". What is not clear is no amount: then the user is asked.
 */
const L = '\\p{L}\\p{M}'; const word = (...p) => `(?<![${L}])(?:${p.join('|')})(?![${L}])`;
const SIGN = '(?:US|CA|AU|NZ|HK|SG|C|A|R|NT)?\\$|[€£¥₹৳₽₺₴₩₪₫฿₱₦₨﷼]'; const CODE = '(?:USD|EUR|GBP|CHF|INR|BDT|JPY|CNY|RMB|AUD|CAD|NZD|SGD|HKD|SEK|NOK|DKK|PLN|CZK|HUF|RON|TRY|RUB|UAH|BRL|MXN|ARS|CLP|COP|ZAR|AED|SAR|EGP|QAR|KWD|ILS|KRW|IDR|MYR|THB|PHP|VND|PKR|LKR|NPR|NGN|KES)';
const NAME = `(?:Tk\\.?|Rs\\.?|kr\\.?|zł|Kč|Ft|lei|лв\\.?|руб\\.?|р\\.|грн\\.?|TL|euros?|dollars?|pounds?|rupees?|taka|тг|元|円|圆|圓|원|टका|रुपये|रुपए|रु\\.?|টাকা|د\\.إ|ر\\.س|ريال|درهم|جنيه|تومان|ریال)`;
const MONEY = `(?:${SIGN}|(?<![${L}])${CODE}(?![${L}])|(?<![${L}])${NAME}(?![${L}]))`; const NUMBER = "\\d{1,3}(?:[ .,'’\\u00a0\\u202f]\\d{2,3})+(?:[.,]\\d{1,2})?(?!\\d)|\\d+(?:[.,]\\d{1,2})?(?!\\d)";
const PRICE = new RegExp(`(${MONEY})\\s?(${NUMBER})|(?<![\\d.,])(${NUMBER})(?:,-|\\.-)?\\s?(${MONEY})`, 'giu');
const DIGITS = /[\p{Nd}]/gu; const ascii = (t) => String(t || '').normalize('NFKC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\u066b/g, '.').replace(/\u066c/g, ',').replace(DIGITS, (c) => { if (c <= '9') return c; let n = 0; let k = c.codePointAt(0); while (n < 10 && /\p{Nd}/u.test(String.fromCodePoint(k - 1)) && n < 9) { k--; n++; } return String(n); });
/** "1.234,50", "1,234.50", "1 234,50", "1,29,999": what number is meant. The last sign with one or two digits behind it is the decimal one. */
function toNumber(t) { const s = String(t).replace(/[\s'’\u00a0\u202f]/g, ''); const m = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(s); const whole = m[1].replace(/[.,]/g, ''); return /^\d+$/.test(whole) ? Number(`${whole}.${m[2] || 0}`) : NaN; }
const COINS = { '€': 'EUR', '£': 'GBP', '₹': 'INR', '৳': 'BDT', '₽': 'RUB', '₺': 'TRY', '₴': 'UAH', '₩': 'KRW' };
function pricesIn(text) {
  const out = []; for (const m of ascii(text).matchAll(PRICE)) { const n = m[2] || m[3]; const c = (m[1] || m[4]).trim(); const value = toNumber(n); if (!Number.isFinite(value)) continue; out.push({ value, currency: COINS[c] || c.replace(/\.$/, ''), text: m[0].replace(/\s+/g, ' ').trim() }); } return out;
}

/** What is not the whole: parts of the sum, and what was saved. */
const PART = new RegExp(`${word('sub ?-?totals?', '^items?', 'items? total', 'shipping', 'delivery', 'tax(?:es)?', 'vat', 'discount', 'savings?', 'saved?', 'you save', 'was', 'before', 'zwischensumme', 'warenwert', 'versand(?:kosten)?', 'lieferung', 'mwst\\.?', 'steuern?', 'rabatt', 'ersparnis', 'gespart', 'sous-total', 'livraison', 'tva', 'remise', 'économi[es]\\p{L}*', 'subtotale?', 'envío', 'iva', 'descuento', 'ahorr\\p{L}*', 'spedizione', 'sconto', 'frete', 'desconto', 'subtotaal', 'verzend\\p{L}*', 'btw', 'korting', 'suma częściowa', 'dostawa', 'rabat', 'промежуточный итог', 'доставка', 'скидка', 'ндс', 'проміжний підсумок', 'знижка', 'ara toplam', 'kargo', 'kdv', 'indirim', 'points?')}|उप-?योग|उपयोग|शिपिंग|डिलीवरी|छूट|बचत|উপমোট|সাবটোটাল|ডেলিভারি|ছাড়|সাশ্রয়|小计|小計|运费|運費|优惠|折扣|税|送料|割引|배송|할인|소계|المجموع الفرعي|الشحن|التوصيل|خصم|ضريبة`, 'iu');
/** The whole, said without a doubt. */
const DUE = new RegExp(`${word('grand total', 'order total', 'total due', 'amount due', 'due (?:today|now)', 'total to pay', '(?:amount )?to pay', 'total (?:amount|price|cost)', 'you(?:[’\']ll)? pay', 'pay(?:ment)? (?:amount|total)', 'gesamt(?:betrag|summe|preis)', 'zu zahlen(?:der betrag)?', 'zahlbetrag', 'rechnungsbetrag', 'endbetrag', 'summe inkl\\.?.*', 'total ttc', 'montant total', '(?:total |montant )?[àa] (?:payer|régler)', '(?:importe |monto )?total a pagar', 'importe total', 'totale (?:ordine|da pagare|complessivo)', 'importo totale', '(?:valor )?total a pagar', 'valor total', 'total(?:e)? do pedido', 'total del pedido', 'te betalen', 'totaalbedrag', 'do zapłaty', 'razem do zapłaty', 'łącznie', '(?:итого |всего )?к оплате', 'сумма заказа', 'до сплати', 'сума замовлення', 'ödenecek(?: tutar)?', 'genel toplam', 'toplam tutar')}|कुल (?:राशि|भुगतान|मूल्य)|देय राशि|সর্বমোট|মোট (?:পরিশোধ|মূল্য|টাকা)|应付|應付|实付|實付|订单总额|訂單總額|合计金额|お支払い(?:金額|合計)|ご請求(?:額|金額)|결제 ?금액|총 ?결제|المبلغ (?:الإجمالي|المستحق)|الإجمالي (?:الكلي|المستحق)`, 'iu');
const TOTAL = new RegExp(`${word('total', 'totals', 'gesamt', 'summe', 'totale', 'totaal', 'suma', 'razem', 'итого', 'всего', 'разом', 'усього', 'всього', 'toplam', 'tutar', 'sum', 'totalt', 'summa', 'yhteensä', 'celkem', 'összesen')}|कुल|योग|মোট|总计|總計|合计|合計|总额|總額|합계|총액|الإجمالي|المجموع|جمع کل`, 'iu');
/** "Total incl. VAT", "Gesamt inkl. MwSt.": what is in it does not make it a part. */
const WITHIN = /(?:税込(?:み)?|含税|含稅|稅込|부가세 포함|(?:tax(?:es)?|vat|gst|shipping|delivery) included|(?:mwst\.?|steuern?) enthalten|(?:iva|envío|frete|spedizione) inclu[ist]\p{L}*|tva incluse|livraison incluse|btw inbegrepen|kdv dahil)/giu; const INCL = /[(\s,]+(?:incl\p{L}*|inkl\p{L}*|einschl\p{L}*|y compris|with|mit|avec|con|com|met|z|включая|вкл\p{L}*|с учетом|в т\. ?ч)\.?(?=\s).*$/iu;
const core = (t) => { const s = t.replace(WITHIN, ' '); const m = INCL.exec(s); return !m ? s : m.index > 3 && (pricesIn(s.slice(0, m.index)).length || pricesIn(s).length < 2) ? `${s.slice(0, m.index)} ${pricesIn(s.slice(0, m.index)).length ? '' : pricesIn(s).map((p) => p.text).join(' ')}` : s; };
const same = (a, b) => Math.abs(a.value - b.value) < 0.005;
const one = (l) => (l.length && l.every((p) => same(p, l[0])) ? l[0] : null);

/**
 * @param {object} snap   what the front window shows (ax-snapshot.js)
 * @param {string} label  the button that is about to be pressed
 * @returns {{ value: number, currency: string, text: string } | null} null: it cannot be told
 */
function amountOf(snap, label = '') {
  const own = pricesIn(label); const onIt = one(own); if (own.length && !onIt) return null;
  const all = [...((snap && snap.elements) || []), ...((snap && snap.away) || [])].filter((e) => e && !e.secure && !e.card && !/field|text area|button|link|window|web area/.test(String(e.kind || ''))).map((e) => ({ t: String(e.value && e.value !== e.label ? `${e.label || ''} ${e.value}` : e.label || e.value || '').replace(/\s+/g, ' ').trim(), c: e.center || null })).filter((e) => e.t && e.t.length < 200).map((e) => ({ ...e, t: core(e.t).trim() }));
  const rank = (t) => (PART.test(t) && !DUE.test(t) ? 0 : DUE.test(t) ? 2 : TOTAL.test(t) ? 1 : 0); const found = [[], [], []]; const bare = all.map((e) => ({ ...e, p: pricesIn(e.t) }));
  for (const [i, e] of bare.entries()) {
    const k = rank(e.t); if (!k) continue; if (e.p.length) { const p = e.p.length === 1 ? e.p[0] : one(e.p); if (p) found[k].push(p); else found[k].push(...e.p); continue; } if (e.t.length > 60) continue;
    // Beside it in the same row, or right below it; without places, the next words.
    const near = e.c ? bare.filter((x) => x.p.length && x.c && !rank(x.t) && Math.abs(x.c.y - e.c.y) <= 14 && x.c.x > e.c.x).sort((a, b) => b.c.x - a.c.x) : []; const under = !near.length && e.c ? bare.filter((x) => x.p.length && x.c && !PART.test(x.t) && x.c.y > e.c.y && x.c.y - e.c.y < 44 && Math.abs(x.c.x - e.c.x) < 120).sort((a, b) => a.c.y - b.c.y) : []; const next = !e.c && bare[i + 1] && bare[i + 1].p.length ? [bare[i + 1]] : []; const x = near[0] || under[0] || next[0]; if (x) found[k].push(...(x.p.length === 1 ? x.p : [x.p[x.p.length - 1]]));
  }
  const listed = found[2].length ? found[2] : found[1]; const total = one(listed); if (onIt) return listed.length && !(total && same(total, onIt)) && !listed.some((p) => same(p, onIt)) ? null : onIt; return total;
}
module.exports = { amountOf, pricesIn };
