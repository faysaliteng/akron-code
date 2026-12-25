require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Settings search: every typed word must appear in a section's name, keywords or line, in any order, and a
// hyphen counts as a space. "OpenAI-compatible" found nothing before (46g window rounds on 1.7.52, 5 Dec).
const app = fs.readFileSync(path.join(__dirname, '..', 'src/App.jsx'), 'utf8');
const body = fs.readFileSync(path.join(__dirname, '..', 'src/components/settings/SettingsModalBody.jsx'), 'utf8');

function sections() {
  const block = app.slice(app.indexOf('const SETTINGS_SECTIONS = ['), app.indexOf('];', app.indexOf('const SETTINGS_SECTIONS = [')) + 2);
  return block.split('\n').filter((l) => l.includes("{ id: '")).map((l) => ({
    id: l.match(/id: '([^']+)'/)[1],
    label: l.match(/label: '([^']+)'/)[1],
    sub: (l.match(/sub: '((?:[^'\\]|\\.)*)'/) || [, ''])[1],
    keys: (l.match(/keys: '((?:[^'\\]|\\.)*)'/) || [, ''])[1],
  }));
}

function search(q, tf = (s) => s) { // tf: the page's translation of a text
  // The same three lines the component runs (read from its source, so this test follows any change there).
  const qq = q.trim().toLowerCase();
  const qWords = eval(body.match(/const qWords = ([^;]+);/)[1].replace(/\bq\b/, 'qq')); // eslint-disable-line no-eval
  const MORE_SEARCH_WORDS = eval('(' + body.match(/const MORE_SEARCH_WORDS = (\{[^;]+\});/)[1] + ')'); // eslint-disable-line no-eval, no-unused-vars
  const hayExpr = body.match(/const hay = ([^;]+);/)[1];
  return sections().filter((s) => { const hay = eval(hayExpr); return qWords.every((w) => hay.includes(w)); }).map((s) => s.id); // eslint-disable-line no-eval
}

test('OpenAI-compatible, in any spelling, finds Models & Accounts', () => {
  for (const q of ['OpenAI-compatible', 'openai compatible', 'compatible openai', 'base url', 'custom endpoint']) {
    assert.ok(search(q).includes('providers'), q);
  }
});

test('single words still match as before, and a word nowhere matches nothing', () => {
  assert.deepEqual(search('usage').includes('providers'), false);
  assert.ok(search('memory').includes('memory'));
  assert.ok(search('provider').includes('providers'));
  assert.deepEqual(search('zzqx'), []);
});

test('a section is found by its translated name too', () => {
  const label = sections().find((s) => s.id === 'memory').label;
  assert.ok(search('erinnerungen', (s) => (s === label ? 'Erinnerungen' : s)).includes('memory'));
  assert.deepEqual(search('erinnerungen'), []);
});

test('SwoopDive is found by its name and by what it is', () => {
  for (const q of ['swoopdive', 'SwoopDive', 'live agent', 'whole screen']) assert.deepEqual(search(q), ['security'], q);
});

test('a result opens its page at the place that holds the words, not at the top', async () => {
  const { findMatch, showMatch } = await import('../src/utils/showMatch.js');
  const text = (t) => ({ nodeType: 3, nodeValue: t });
  const el = (...kids) => ({ nodeType: 1, childNodes: kids, seen: 0, scrollIntoView() { this.seen += 1; } });
  const card = el(text('SwoopDive: live agent'));
  const page = el(el(text('Network & Privacy')), el(el(text('Updates')), card), el(text('swoopdive again')));
  assert.equal(findMatch(page, ' swoopdive '), card);
  assert.equal(findMatch(page, 'zzqx'), null);
  assert.equal(findMatch(page, ''), null);
  const timers = []; let root = el();
  showMatch(() => root, 'swoopdive', { setTimer: (f) => timers.push(f) });
  timers[0](); root = page; timers[1](); // the card came with the second look
  assert.equal(card.seen, 1);
  assert.equal((body.match(/showMatch\(\(\) => bodyRef\.current, q\)/g) || []).length, 2, 'click and Enter both go there');
});
