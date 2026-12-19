'use strict';
// Akron Tiny's fixed test set (electron/tiny-cases.jsonl, 200 hand-labelled requests):
// how often the rule dispatcher, Tiny's example memory, and the two together choose
// the right plan. Reads no user data unless --real is given (then ~/.autobot's turn
// samples join the memory, read only).
//   node scripts/tiny/eval-cases.js [--real] [--list]
const path = require('path');
const fs = require('fs');
const dsp = require('../../electron/dispatch');
const swarm = require('../../electron/swarm');
const router = require('../../electron/task-router');
const mem = require('../../electron/tiny-memory');

const cases = fs.readFileSync(path.join(__dirname, '../../electron/tiny-cases.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const rulesPlan = (text) => dsp.decide({
  text,
  score: router.scorePromptComplexity(text, [{ role: 'user', content: text }]),
  swarmOn: true,
  trivial: swarm.isTrivialConversationalPrompt(text),
  smallTeamGoal: text.length < 600 && swarm.isSmallTeamGoal(text, { maxFiles: 4 }),
  planMode: false,
}).plan;

const out = { n: cases.length, rules: 0, byPlan: {}, wrong: [] };
for (const c of cases) {
  const p = rulesPlan(c.text);
  const ok = p === c.plan;
  if (ok) out.rules += 1; else out.wrong.push(`${c.id}: want ${c.plan}, rules ${p} | ${c.text.slice(0, 70).replace(/\n/g, ' ')}`);
  const b = out.byPlan[c.plan] || (out.byPlan[c.plan] = { n: 0, ok: 0 });
  b.n += 1; if (ok) b.ok += 1;
}
console.log(`rules: ${out.rules}/${out.n} (${(100 * out.rules / out.n).toFixed(1)}%)`);
for (const [k, v] of Object.entries(out.byPlan)) console.log(`  ${k}: ${v.ok}/${v.n}`);
if (process.argv.includes('--list')) console.log(out.wrong.join('\n'));
module.exports = { cases, rulesPlan };

// Tiny alone, leave-one-out: each case predicted from the other 199 (and, with --real,
// from this computer's recorded turns too).
if (require.main === module) {
  let samples = [];
  if (process.argv.includes('--real')) { try { samples = require('../../electron/tiny-dataset').readAll(); } catch (_) { samples = []; } }
  const index = mem.buildIndex(samples, { seed: cases });
  const preds = cases.map((c) => ({ c, p: mem.predict(index, c.text, { k: Number(process.env.K || 7), exclude: (d) => d.seed && d.id === c.id }), r: rulesPlan(c.text) }));
  const tinyOk = preds.filter((x) => x.p && x.p.plan === x.c.plan).length;
  console.log(`tiny alone: ${tinyOk}/${cases.length} (answered ${preds.filter((x) => x.p).length})`);
  // The gate: Tiny's plan replaces the rules' only when it is sure.
  const grid = [];
  for (const share of [0.5, 0.6, 0.7, 0.8, 0.9, 1.0]) {
    for (const sim of [0.1, 0.15, 0.2, 0.25, 0.3, 0.4]) {
      let ok = 0; let acted = 0; let actedWrong = 0; let fixed = 0; let broke = 0;
      for (const x of preds) {
        const sure = x.p && x.p.planShare >= share && x.p.sim >= sim && x.p.from >= 3;
        const final = sure && x.r !== 'solo-strong' ? x.p.plan : x.r;
        if (sure && x.p.plan !== x.r && x.r !== 'solo-strong') { acted += 1; if (x.p.plan !== x.c.plan) actedWrong += 1; if (x.r !== x.c.plan && x.p.plan === x.c.plan) fixed += 1; if (x.r === x.c.plan) broke += 1; }
        if (final === x.c.plan) ok += 1;
      }
      grid.push({ share, sim, ok, acted, actedWrong, fixed, broke });
    }
  }
  grid.sort((a, b) => (a.actedWrong - b.actedWrong) || (b.ok - a.ok));
  console.log('gate (share, sim) -> right, changed, changed wrongly, fixed, broke');
  for (const g of grid.slice(0, 12)) console.log(`  ${g.share} ${g.sim} -> ${g.ok}/${cases.length}, changed ${g.acted}, wrong ${g.actedWrong}, fixed ${g.fixed}, broke ${g.broke}`);
}
