#!/usr/bin/env node
'use strict';

const fs = require('fs');

function count(buf) {
  let lines = 0, words = 0, inWord = false;
  for (const b of buf) {
    if (b === 10) lines++;
    // space, \t, \n, \v, \f, \r
    const ws = b === 32 || (b >= 9 && b <= 13);
    if (ws) inWord = false;
    else if (!inWord) { inWord = true; words++; }
  }
  return { lines, words, bytes: buf.length };
}

function main(argv) {
  const show = { lines: false, words: false, bytes: false };
  const files = [];
  let endOfFlags = false;

  for (const arg of argv) {
    if (!endOfFlags && arg === '--') { endOfFlags = true; continue; }
    if (!endOfFlags && arg.length > 1 && arg[0] === '-') {
      for (const ch of arg.slice(1)) {
        if (ch === 'l') show.lines = true;
        else if (ch === 'w') show.words = true;
        else if (ch === 'c') show.bytes = true;
        else {
          process.stderr.write(`wc.js: invalid option -- '${ch}'\n`);
          process.stderr.write('usage: node wc.js [-l] [-w] [-c] [files...]\n');
          return 2;
        }
      }
      continue;
    }
    files.push(arg);
  }

  if (!show.lines && !show.words && !show.bytes) {
    show.lines = show.words = show.bytes = true;
  }
  const keys = ['lines', 'words', 'bytes'].filter(k => show[k]);

  const format = (c, name) =>
    keys.map(k => String(c[k]).padStart(8)).join('') +
    (name !== undefined ? ` ${name}` : '');

  const out = [];

  if (files.length === 0) {
    let buf;
    try {
      buf = fs.readFileSync(0);
    } catch (e) {
      if (e.code === 'EAGAIN' || e.code === 'EOF') buf = Buffer.alloc(0);
      else throw e;
    }
    out.push(format(count(buf)));
    process.stdout.write(out.join('\n') + '\n');
    return 0;
  }

  let status = 0;
  const total = { lines: 0, words: 0, bytes: 0 };
  for (const name of files) {
    let buf;
    try {
      buf = fs.readFileSync(name);
    } catch (e) {
      if (e.code === 'ENOENT') {
        process.stderr.write(`wc.js: ${name}: No such file\n`);
      } else {
        process.stderr.write(`wc.js: ${name}: ${e.message}\n`);
      }
      status = 1;
      continue;
    }
    const c = count(buf);
    total.lines += c.lines;
    total.words += c.words;
    total.bytes += c.bytes;
    out.push(format(c, name));
  }
  if (files.length > 1) out.push(format(total, 'total'));

  if (out.length) process.stdout.write(out.join('\n') + '\n');
  return status;
}

process.exitCode = main(process.argv.slice(2));
