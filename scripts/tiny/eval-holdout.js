'use strict';
// Akron Tiny on requests it was never trained or tuned on (evals/tiny/holdout.jsonl,
// written after the thresholds were chosen): the rules alone vs the rules with Tiny.
//   node scripts/tiny/eval-holdout.js [--list]
const fs = require('fs');
const path = require('path');
const { cases, rulesPlan } = require('./eval-cases-lib');
const tr = require('../../electron/tiny-router');
const adv = require('../../electron/tiny-advice');
const hold = fs.readFileSync(path.join(__dirname, '../../evals/tiny/holdout.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const model = tr.train(cases.map((c) => ({ text: c.text, plan: c.plan })));
let rules = 0; let both = 0; let changed = 0; let wrong = 0; const lines = [];
for (const h of hold) {
  const r = rulesPlan(h.text);
  const g = tr.predict(model, h.text);
  const d = adv.advise({ plan: r, reason: '' }, h.text, { swarmOn: true, guess: g, env: {} });
  if (r === h.plan) rules++;
  if (d.plan === h.plan) both++;
  if (d.tiny && d.tiny.acted) { changed++; if (d.plan !== h.plan) wrong++; }
  if (d.plan !== h.plan || r !== h.plan) lines.push(`${h.id}: want ${h.plan}, rules ${r}, final ${d.plan}${d.tiny && d.tiny.acted ? ' (Tiny ' + g.p + ')' : ''} | ${h.text.slice(0, 60)}`);
}
console.log(`held-out ${hold.length}: rules ${rules}, rules + Tiny ${both}; Tiny changed ${changed}, wrong ${wrong}`);
if (process.argv.includes('--list')) console.log(lines.join('\n'));
