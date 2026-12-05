#!/usr/bin/env node
'use strict';
// Usage: node stats.js FILE...
//
// Each file holds one number per line. Blank lines are skipped and a line
// that is not a number counts as invalid. For every file it prints
//   NAME: count=3 min=1 max=5 mean=3.00 invalid=0
// (min, max and mean are "-" when the file has no numbers).
// A missing file prints "stats: NAME: not found" to standard error, the
// other files are still read, and the exit code is 1. With no files it
// prints the usage line to standard error and exits with 2.
const fs = require('node:fs');

function summarize(text) {
  const values = [];
  let invalid = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const n = Number(line);
    if (Number.isFinite(n)) values.push(n);
    else invalid++;
  }
  if (values.length === 0) return { count: 0, min: null, max: null, mean: null, invalid };
  const sum = values.reduce((a, b) => a + b, 0);
  return { count: values.length, min: Math.min(...values), max: Math.max(...values), mean: sum / values.length, invalid };
}

function formatText(name, s) {
  const show = (v) => (v === null ? '-' : String(v));
  const mean = s.mean === null ? '-' : s.mean.toFixed(2);
  return `${name}: count=${s.count} min=${show(s.min)} max=${show(s.max)} mean=${mean} invalid=${s.invalid}`;
}

function main(argv, out = process.stdout, err = process.stderr) {
  if (argv.length === 0) {
    err.write('usage: node stats.js FILE...\n');
    return 2;
  }
  let code = 0;
  for (const file of argv) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      err.write(`stats: ${file}: not found\n`);
      code = 1;
      continue;
    }
    out.write(formatText(file, summarize(text)) + '\n');
  }
  return code;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { summarize, formatText, main };
