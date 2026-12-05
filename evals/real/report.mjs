#!/usr/bin/env node
// Merge scored runs into one report by round (one model per round), so every
// comparison is model to model.
//
//   node evals/real/report.mjs <rounds.json> <out-basename>
//
// rounds.json: { "date": "...", "rounds": [ { "id", "title", "model",
//   "entries": [ { "id", "name", "run", "tool" } ] } ] }
// Each <run> must have been scored (`run.mjs score <run>`). Writes
// <out-basename>.json (rows with the entry id as `tool`) and <out-basename>.md.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [cfgFile, outBase] = process.argv.slice(2);
if (!cfgFile || !outBase) { console.log('usage: report.mjs <rounds.json> <out-basename>'); process.exit(1); }
const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
const ROOT = path.join(os.homedir(), 'akron-evals');
const fmtTok = (n) => (n == null ? '—' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : Math.round(n / 1000) + 'K');

const rows = [];
const md = [`# Real coding evals, ${cfg.date}`, ''];
for (const round of cfg.rounds) {
  const got = [];
  for (const e of round.entries) {
    const f = path.join(ROOT, e.run, 'results.json');
    if (!fs.existsSync(f)) { console.log(`skip ${e.id}: ${e.run} not scored`); continue; }
    const rs = JSON.parse(fs.readFileSync(f, 'utf8')).filter((r) => r.tool === e.tool);
    if (!rs.length) { console.log(`skip ${e.id}: no ${e.tool} rows in ${e.run}`); continue; }
    for (const r of rs) rows.push({ ...r, tool: e.id, cli: e.tool, run: e.run, round: round.id });
    got.push({ e, rs });
  }
  if (!got.length) continue;
  md.push(`## ${round.title}`, '');
  md.push('| Tool | Solved | Hidden tests | Time | Tokens | Model reported |', '|---|---|---|---|---|---|');
  for (const { e, rs } of got) {
    const solved = rs.filter((r) => r.solved).length;
    const pass = rs.reduce((a, r) => a + r.pass, 0); const all = rs.reduce((a, r) => a + r.total, 0);
    const secs = rs.reduce((a, r) => a + (r.seconds || 0), 0); const tok = rs.reduce((a, r) => a + (r.tokens || 0), 0);
    const models = [...new Set(rs.map((r) => r.modelReported || r.model).filter(Boolean))].join(', ');
    md.push(`| ${e.name} | ${solved}/${rs.length} | ${pass}/${all} | ${Math.round(secs)} s | ${fmtTok(tok)} | ${models || '—'} |`);
  }
  md.push('');
  const tasks = [...new Set(got.flatMap(({ rs }) => rs.map((r) => r.task)))].sort();
  md.push('| Task | ' + got.map(({ e }) => e.name).join(' | ') + ' |', '|---|' + got.map(() => '---').join('|') + '|');
  for (const t of tasks) {
    md.push(`| ${t} | ` + got.map(({ rs }) => { const r = rs.find((x) => x.task === t); return r ? `${r.solved ? '✓' : '✗'} ${r.pass}/${r.total} · ${r.seconds ?? '—'} s · ${fmtTok(r.tokens)}` : '—'; }).join(' | ') + ' |');
  }
  md.push('');
}
fs.writeFileSync(outBase + '.json', JSON.stringify(rows, null, 1) + '\n');
fs.writeFileSync(outBase + '.md', md.join('\n'));
console.log(md.join('\n'));
