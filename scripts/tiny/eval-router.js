'use strict';
// Akron Tiny's router on the 200 hand-checked cases, by 10-fold cross-validation:
// alone, and as a gate over the rule dispatcher (Tiny's plan replaces the rules'
// only when its probability is at least the threshold).
//   node scripts/tiny/eval-router.js [--list] [--epochs N]
const { cases, rulesPlan } = require('./eval-cases-lib');
const tr = require('../../electron/tiny-router');

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? Number(process.argv[i + 1]) : d; };
const opts = { folds: 10, epochs: arg('--epochs', 60), lr: arg('--lr', 0.5), l2: arg('--l2', 1e-4) };
const oof = tr.crossValidate(cases, opts);
const rows = cases.map((c, i) => ({ c, t: oof[i], r: rulesPlan(c.text) }));
const alone = rows.filter((x) => x.t.plan === x.c.plan).length;
const rules = rows.filter((x) => x.r === x.c.plan).length;
console.log(`rules ${rules}/200 · tiny alone (10-fold) ${alone}/200`);
console.log('threshold -> right, changed, changed wrongly, fixed, broke');
const res = [];
for (const th of [0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95]) {
  let ok = 0, ch = 0, wr = 0, fx = 0, br = 0;
  for (const x of rows) {
    const act = x.t.p >= th && x.t.plan !== x.r;
    const fin = act ? x.t.plan : x.r;
    if (act) { ch++; if (x.t.plan !== x.c.plan) wr++; if (x.r !== x.c.plan && x.t.plan === x.c.plan) fx++; if (x.r === x.c.plan) br++; }
    if (fin === x.c.plan) ok++;
  }
  res.push({ th, ok, ch, wr, fx, br });
  console.log(`  ${th} -> ${ok}/200, changed ${ch}, wrong ${wr}, fixed ${fx}, broke ${br}`);
}
if (process.argv.includes('--list')) for (const x of rows) if (x.t.plan !== x.c.plan) console.log(`${x.c.id}: want ${x.c.plan}, tiny ${x.t.plan} ${x.t.p}, rules ${x.r} | ${x.c.text.slice(0, 60).replace(/\n/g, ' ')}`);
module.exports = { res };

// The acting policy itself (electron/tiny-advice.js) on the same out-of-fold guesses.
{
  const adv = require('../../electron/tiny-advice');
  let ok = 0, ch = 0, wr = 0;
  const lines = [];
  for (const x of rows) {
    const d = adv.advise({ plan: x.r, reason: '' }, x.c.text, { swarmOn: true, guess: x.t, env: {} });
    if (d.tiny && d.tiny.acted) { ch++; if (d.plan !== x.c.plan) { wr++; lines.push(`  WRONG ${x.r} -> ${d.plan} (${x.t.p}) want ${x.c.plan} | ${x.c.text.slice(0, 60).replace(/\n/g, ' ')}`); } }
    if (d.plan === x.c.plan) ok++;
  }
  console.log(`policy: ${ok}/200 right (rules alone ${rules}), Tiny changed ${ch}, of which wrong ${wr}`);
  if (lines.length) console.log(lines.join('\n'));
}
