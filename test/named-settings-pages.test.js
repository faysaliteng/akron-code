'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A text that sends the reader to a settings page names one that exists ("Settings › Account", "Settings → Commands"
// and "Settings → Models & Providers" did not).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const pages = [...fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8').split('const SETTINGS_SECTIONS = [')[1].split('\n];')[0]
  .matchAll(/\blabel: '([^']+)'/g)].map((m) => m[1]);
const cards = ['Network & Privacy', 'Sub-agent models']; // cards with a heading of their own on a page
const elsewhere = /System Settings|Windows Settings|Figma|GitHub|Linear \(|Copilot|cursor\.com|Webhooks|Privacy & Security ›/; // another program's own settings

function files(dir, out = []) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.name === 'node_modules' || f.name === 'locales') continue;
    const p = path.join(dir, f.name);
    if (f.isDirectory()) files(p, out); else if (/\.(js|jsx|cjs|mjs)$/.test(f.name)) out.push(p);
  }
  return out;
}

const known = (named) => [...pages, ...cards].some((k) => named.startsWith(k)
  || (!named.includes(' & ') && k.split(' ')[0] === named.split(' ')[0]));

test('every settings page a text names exists', () => {
  assert.ok(pages.includes('Models & Accounts') && pages.length > 20, 'the list of pages was read');
  assert.equal(known('Models & Providers to sign in'), false);
  assert.equal(known('Account'), false);
  const wrong = [];
  for (const f of [...files(path.join(ROOT, 'src')), ...files(path.join(ROOT, 'electron'))]) {
    fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line) || elsewhere.test(line)) return;
      const text = line.replace(/(^|\s)\/\/ .*$/, '').replace(/&amp;/g, '&');
      for (const m of text.matchAll(/Settings [→›] ([A-Z][A-Za-z.-]*(?: (?:& )?[A-Za-z.-]+)*)/g)) {
        if (!known(m[1].replace(/\.$/, ''))) wrong.push(`${path.relative(ROOT, f)}:${i + 1} ${m[0]}`);
      }
    });
  }
  assert.deepEqual(wrong, []);
});

test('SwoopDive\'s page does not say that SwoopDive as a whole needs a live-video key: a chat uses its own model', () => {
  const s = fs.readFileSync(path.join(ROOT, 'src/components/swoopdive/SwoopDivePanel.jsx'), 'utf8');
  assert.match(s, /A run from this page needs a live-video model: [^<]*In a chat, SwoopDive works with the model you picked there\./);
});
