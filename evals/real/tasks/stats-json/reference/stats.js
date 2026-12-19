#!/usr/bin/env node
'use strict';
// Usage: node stats.js [--json] FILE...
//
// Each file holds one number per line. Blank lines are skipped and a line
// that is not a number counts as invalid. For every file it prints
//   NAME: count=3 min=1 max=5 mean=3.00 invalid=0
// (min, max and mean are "-" when the file has no numbers).
// A missing file prints "stats: NAME: not found" to standard error, the
// other files are still read, and the exit code is 1. With no files it
// prints the usage line to standard error and exits with 2.
//
// --json (anywhere among the arguments) prints one JSON document instead:
//   { files: [{ file, count, min, max, mean, invalid }], total: {...}, errors: [{ file, error }] }
// Missing files then go to "errors" only, with the exit code still 1.
const fs = require('node:fs');

const USAGE = 'usage: node stats.js [--json] FILE...\n';

function parseNumbers(text) {
  const values = [];
  let invalid = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const n = Number(line);
    if (Number.isFinite(n)) values.push(n);
    else invalid++;
  }
  return { values, invalid };
}

function stats(values, invalid) {
  if (values.length === 0) return { count: 0, min: null, max: null, mean: null, invalid };
  const sum = values.reduce((a, b) => a + b, 0);
  return { count: values.length, min: Math.min(...values), max: Math.max(...values), mean: sum / values.length, invalid };
}

function summarize(text) {
  const { values, invalid } = parseNumbers(text);
  return stats(values, invalid);
}

function formatText(name, s) {
  const show = (v) => (v === null ? '-' : String(v));
  const mean = s.mean === null ? '-' : s.mean.toFixed(2);
  return `${name}: count=${s.count} min=${show(s.min)} max=${show(s.max)} mean=${mean} invalid=${s.invalid}`;
}

function main(argv, out = process.stdout, err = process.stderr) {
  const files = [];
  let json = false;
  for (const arg of argv) {
    if (arg === '--json') json = true;
    else if (arg.startsWith('--')) {
      err.write(`stats: unknown option ${arg}\n`);
      return 2;
    } else files.push(arg);
  }
  if (files.length === 0) {
    err.write(USAGE);
    return 2;
  }

  let code = 0;
  const results = [];
  const errors = [];
  const allValues = [];
  let allInvalid = 0;
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      errors.push({ file, error: 'not found' });
      if (!json) err.write(`stats: ${file}: not found\n`);
      code = 1;
      continue;
    }
    const { values, invalid } = parseNumbers(text);
    const s = stats(values, invalid);
    allValues.push(...values);
    allInvalid += invalid;
    results.push({ file, ...s });
    if (!json) out.write(formatText(file, s) + '\n');
  }
  if (json) out.write(JSON.stringify({ files: results, total: stats(allValues, allInvalid), errors }) + '\n');
  return code;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { summarize, formatText, main };
