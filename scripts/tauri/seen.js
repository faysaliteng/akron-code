#!/usr/bin/env node
'use strict';
// Collects what was seen in a running test build into docs/rust-parity-tried.json, from which scripts/tauri/parity.js
// makes docs/RUST-PARITY.md. Nothing is entered by hand.
//   node scripts/tauri/seen.js --system darwin|win32|linux --commit <commit> [--where <words>] <proof>=<output file> … ran=<AKRON_RAN file>
// An output file has lines "ok   <what> (123 ms) …" or "FAIL <what> (…"; the file of AKRON_RAN is written by
// src-tauri/sidecar/ran.js. A folder instead of the pairs: every <proof>.txt in it (GitHub's test-output).
const fs = require('fs');
const path = require('path');

/** The outputs that count; other *.txt files of a folder are left alone. */
const PROOF = /^(tour|tour-atoms|tour-clis|tour-settings|smoke|first-steps-\w+|guest-check|extension-proof|page-proof|window-proof|system-proof|calls-proof|install|over-old|self-update|ran(-[\w-]+)?)$/;
const FILE = path.join(__dirname, '..', '..', 'docs', 'rust-parity-tried.json');

/** The lines of a proof: what -> true or false. */
function lines(text) {
  const out = {};
  for (const l of text.split(/\r?\n/)) { const m = /^(ok {3}|FAIL )(.+?)(?: \(\d+ ms\).*)?$/.exec(l); if (m) { const what = m[2].trim().slice(0, 200); out[what] = m[1] === 'ok   ' && out[what] !== false; } }
  return out;
}
/** What the back end wrote down while it ran. A channel that only ever refused is not entered. */
function ran(text) {
  const by = { channel: new Set(), api: new Set(), event: new Set() };
  for (const l of text.split(/\r?\n/)) { const [k, v] = l.split(' '); if (by[k] && v) by[k].add(v); }
  return { channels: [...by.channel], api: [...by.api, ...by.event] };
}

function add(all, { system, commit, where = '', proofs }) {
  const s = all[system] || (all[system] = { runs: [], lines: {}, channels: [], api: [] });
  const names = [];
  for (const [name, text] of proofs) {
    if (name === 'ran' || name.startsWith('ran-')) { const r = ran(text); for (const k of ['channels', 'api']) s[k] = [...new Set([...s[k], ...r[k]])].sort(); continue; }
    const got = lines(text); if (!Object.keys(got).length) continue; names.push(name);
    for (const l of Object.keys(s.lines)) if (l.startsWith(`${name}/`) && !where.includes('only')) delete s.lines[l]; // a proof that ran anew stands for itself
    for (const [l, ok] of Object.entries(got)) s.lines[`${name}/${l}`] = ok;
  }
  s.lines = Object.fromEntries(Object.entries(s.lines).sort(([a], [b]) => (a < b ? -1 : 1)));
  for (const r of s.runs) r.proofs = r.proofs.filter((n) => !names.includes(n));
  if (names.length) s.runs = [...s.runs.filter((r) => r.proofs.length), { commit, where, proofs: names }];
  return all;
}

module.exports = { lines, ran, add, FILE };
if (require.main === module) {
  const a = process.argv.slice(2); const of = (k) => { const i = a.indexOf(k); return i >= 0 ? a.splice(i, 2)[1] : ''; };
  const [system, commit, where] = [of('--system'), of('--commit'), of('--where')];
  if (!/^(darwin|win32|linux)$/.test(system) || !commit || !a.length) { console.error('usage: seen.js --system darwin|win32|linux --commit <commit> [--where <words>] <proof>=<file> … | <folder>'); process.exit(2); }
  const proofs = a.flatMap((x) => (fs.existsSync(x) && fs.statSync(x).isDirectory() ? fs.readdirSync(x).filter((f) => f.endsWith('.txt') && PROOF.test(f.slice(0, -4))).map((f) => [f.slice(0, -4), path.join(x, f)]) : [x.split(/=(.*)/s).slice(0, 2)])).map(([n, f]) => [n, fs.readFileSync(f, 'utf8')]);
  let all = {}; try { all = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (_) { /* the first run */ }
  add(all, { system, commit, where, proofs }); fs.writeFileSync(FILE, `${JSON.stringify(all, null, 1)}\n`);
  const s = all[system]; const ok = Object.values(s.lines).filter(Boolean).length; console.log(`${system}: ${ok} of ${Object.keys(s.lines).length} lines ok, ${s.channels.length} channels, ${s.api.length} calls and events seen`);
}
